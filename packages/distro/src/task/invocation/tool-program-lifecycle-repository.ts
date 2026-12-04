import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type RunnerToolProgramLifecycleFrame,
  RunnerToolProgramLifecycleFrameSchema,
} from "@outer/invocation-runtime-protocol"
import {
  GatewayJsonObjectSchema,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  type ToolProgramLifecycleLedgerRecord,
  ToolProgramLifecycleLedgerRecord as ToolProgramLifecycleLedgerRecordSchema,
} from "@outer/services/execution-surface"
import { and, asc, count, eq, inArray, lt, lte, min, or } from "drizzle-orm"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { executionAttempts } from "#outer/execution-core/schema"
import {
  outerToolProgramExecutions,
  outerToolProgramPublicTraceIntents,
} from "#outer/database/tool-program-lifecycle-schema"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import * as Crypto from "@outer/utils/crypto"

const LIVE_STATUSES = ["pending", "running", "paused"] as const
const TERMINAL_STATUSES = [
  "completed",
  "failed",
  "terminated",
  "lost",
  "expired",
] as const
const MAX_PENDING_PUBLIC_TRACE_INTENTS = 10_000

type ExecutionRow = typeof outerToolProgramExecutions.$inferSelect

export class ToolProgramLifecycleRepositoryError extends Data.TaggedError(
  "ToolProgramLifecycleRepositoryError",
)<{
  readonly code:
    | "invalid_record"
    | "not_found"
    | "transition_refused"
    | "storage_failed"
  readonly message: string
}> {}

export type StartToolProgramExecutionInput = {
  readonly record: ToolProgramLifecycleLedgerRecord
  readonly limits: GatewayUnknownValue
}

export type PauseToolProgramExecutionInput = {
  readonly executionId: string
  readonly ownerAddress: string
  readonly leaseId: string
  readonly leaseEpoch: number
  readonly pauseId: string
  readonly pauseLeaseExpiresAt: string
  readonly childToolCallId: string
  readonly toolPath: string
  readonly requestedActionDigest: string
  readonly publicTraceRef?: string
  readonly now: string
}

export type ResumeToolProgramExecutionInput = {
  readonly executionId: string
  readonly ownerAddress: string
  readonly leaseId: string
  readonly leaseEpoch: number
  readonly pauseId: string
  readonly now: string
}

export type TerminalizeToolProgramExecutionInput = {
  readonly executionId: string
  readonly ownerAddress: string
  readonly leaseId: string
  readonly leaseEpoch: number
  readonly status: "completed" | "failed" | "terminated" | "expired"
  readonly publicTraceRef?: string
  readonly retentionExpiresAt: string
  readonly now: string
}

export type HeartbeatToolProgramExecutionInput = {
  readonly executionId: string
  readonly ownerAddress: string
  readonly leaseId: string
  readonly leaseEpoch: number
  readonly activeTimeMs: number
  readonly renewedAt: string
  readonly expiresAt: string
}

export type ToolProgramMaintenanceDue = {
  readonly pauseLeaseExpiresAt: string | null
  readonly retentionExpiresAt: string | null
  readonly pendingPublicTraceAdmittedAt: string | null
}

export type ToolProgramLifecycleRepositoryApi = {
  readonly start: (
    input: StartToolProgramExecutionInput,
  ) => Effect.Effect<
    ToolProgramLifecycleLedgerRecord,
    ToolProgramLifecycleRepositoryError
  >
  readonly get: (
    executionId: string,
  ) => Effect.Effect<
    ToolProgramLifecycleLedgerRecord | null,
    ToolProgramLifecycleRepositoryError
  >
  readonly listForAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) => Effect.Effect<
    ReadonlyArray<ToolProgramLifecycleLedgerRecord>,
    ToolProgramLifecycleRepositoryError
  >
  readonly listForTask: (
    taskId: string,
  ) => Effect.Effect<
    ReadonlyArray<ToolProgramLifecycleLedgerRecord>,
    ToolProgramLifecycleRepositoryError
  >
  readonly pause: (
    input: PauseToolProgramExecutionInput,
  ) => Effect.Effect<
    ToolProgramLifecycleLedgerRecord,
    ToolProgramLifecycleRepositoryError
  >
  readonly heartbeat: (
    input: HeartbeatToolProgramExecutionInput,
  ) => Effect.Effect<
    ToolProgramLifecycleLedgerRecord,
    ToolProgramLifecycleRepositoryError
  >
  readonly resume: (
    input: ResumeToolProgramExecutionInput,
  ) => Effect.Effect<
    ToolProgramLifecycleLedgerRecord,
    ToolProgramLifecycleRepositoryError
  >
  readonly terminalize: (
    input: TerminalizeToolProgramExecutionInput,
  ) => Effect.Effect<
    ToolProgramLifecycleLedgerRecord,
    ToolProgramLifecycleRepositoryError
  >
  readonly reconcileLost: (input: {
    readonly ownerAddress: string
    readonly liveLeaseIds: ReadonlyArray<string>
    readonly now: string
    readonly retentionExpiresAt: string
  }) => Effect.Effect<
    ReadonlyArray<ToolProgramLifecycleLedgerRecord>,
    ToolProgramLifecycleRepositoryError
  >
  readonly reconcileAllLost: (input: {
    readonly now: string
    readonly retentionExpiresAt: string
  }) => Effect.Effect<
    ReadonlyArray<ToolProgramLifecycleLedgerRecord>,
    ToolProgramLifecycleRepositoryError
  >
  readonly reconcileProcessBoundaryLoss: (input: {
    readonly now: string
    readonly retentionExpiresAt: string
  }) => Effect.Effect<
    {
      readonly reconciled: ReadonlyArray<ToolProgramLifecycleLedgerRecord>
    },
    ToolProgramLifecycleRepositoryError,
    Crypto.Crypto
  >
  readonly expirePaused: (input: {
    readonly now: string
    readonly retentionExpiresAt: string
  }) => Effect.Effect<
    ReadonlyArray<ToolProgramLifecycleLedgerRecord>,
    ToolProgramLifecycleRepositoryError
  >
  readonly collectExpired: (input: {
    readonly now: string
    readonly limit: number
  }) => Effect.Effect<number, ToolProgramLifecycleRepositoryError>
  readonly maintenanceDue: () => Effect.Effect<
    ToolProgramMaintenanceDue,
    ToolProgramLifecycleRepositoryError
  >
  readonly admitPublicTraceIntent: (
    frame: RunnerToolProgramLifecycleFrame,
  ) => Effect.Effect<
    RunnerToolProgramLifecycleFrame,
    ToolProgramLifecycleRepositoryError,
    Crypto.Crypto
  >
  readonly listPendingPublicTraceIntents: (input?: {
    readonly limit?: number
    readonly admittedAtOrBefore?: string
  }) => Effect.Effect<
    ReadonlyArray<RunnerToolProgramLifecycleFrame>,
    ToolProgramLifecycleRepositoryError
  >
  readonly markPublicTraceIntentApplied: (input: {
    readonly eventId: string
    readonly appliedAt: string
  }) => Effect.Effect<void, ToolProgramLifecycleRepositoryError>
}

export class ToolProgramLifecycleRepository extends EffectContext.Service<
  ToolProgramLifecycleRepository,
  ToolProgramLifecycleRepositoryApi
>()("@outer/distro/ToolProgramLifecycleRepository") {}

function repositoryError(
  code: ToolProgramLifecycleRepositoryError["code"],
  message: string,
) {
  return new ToolProgramLifecycleRepositoryError({ code, message })
}

function activeTimeAt(row: ExecutionRow, now: string) {
  if (!row.activeStartedAt) return row.activeTimeMs
  return (
    row.activeTimeMs +
    Math.max(0, Date.parse(now) - Date.parse(row.activeStartedAt))
  )
}

function rowToRecord(row: ExecutionRow) {
  const encoded = {
    executionId: row.executionId,
    owner: {
      taskId: row.taskId,
      attemptId: row.attemptId,
      controllerToolCallId: row.controllerToolCallId,
      surfaceId: row.surfaceId,
      runtimeManifestFingerprint: row.manifestFingerprint,
    },
    status: row.status,
    activeTimeMs: row.activeTimeMs,
    runtimeAbi: row.runtimeAbi,
    manifestFingerprint: row.manifestFingerprint,
    startedAt: row.startedAt,
    updatedAt: row.updatedAt,
  }
  if (row.activeStartedAt) {
    Object.assign(encoded, { activeStartedAt: row.activeStartedAt })
  }
  if (row.pauseId) Object.assign(encoded, { pauseId: row.pauseId })
  if (row.pauseLeaseExpiresAt) {
    Object.assign(encoded, { pauseLeaseExpiresAt: row.pauseLeaseExpiresAt })
  }
  if (row.pausedChildToolCallId) {
    Object.assign(encoded, {
      pausedChildToolCallId: row.pausedChildToolCallId,
    })
  }
  if (row.pausedToolPath) {
    Object.assign(encoded, { pausedToolPath: row.pausedToolPath })
  }
  if (row.pausedActionDigest) {
    Object.assign(encoded, { pausedActionDigest: row.pausedActionDigest })
  }
  if (
    row.runtimeLeaseId &&
    row.runtimeLeaseEpoch &&
    row.runtimeLeaseAcquiredAt &&
    row.runtimeLeaseRenewedAt &&
    row.runtimeLeaseExpiresAt
  ) {
    Object.assign(encoded, {
      runtimeLease: {
        leaseId: row.runtimeLeaseId,
        epoch: row.runtimeLeaseEpoch,
        ownerAddress: row.ownerAddress,
        acquiredAt: row.runtimeLeaseAcquiredAt,
        renewedAt: row.runtimeLeaseRenewedAt,
        expiresAt: row.runtimeLeaseExpiresAt,
      },
    })
  }
  if (row.publicTraceRef) {
    Object.assign(encoded, { publicTraceRef: row.publicTraceRef })
  }
  if (row.reconciliationReason) {
    Object.assign(encoded, {
      reconciliationReason: row.reconciliationReason,
    })
  }
  if (row.terminalAt) Object.assign(encoded, { terminalAt: row.terminalAt })
  if (row.retentionExpiresAt) {
    Object.assign(encoded, { retentionExpiresAt: row.retentionExpiresAt })
  }
  return Schema.decodeUnknownSync(ToolProgramLifecycleLedgerRecordSchema)(
    encoded,
    { onExcessProperty: "error" },
  )
}

function recordToInsert(input: {
  readonly record: ToolProgramLifecycleLedgerRecord
  readonly limitsJson: string
}) {
  const { record } = input
  return {
    executionId: record.executionId,
    taskId: record.owner.taskId,
    attemptId: record.owner.attemptId,
    controllerToolCallId: record.owner.controllerToolCallId,
    surfaceId: record.owner.surfaceId,
    status: record.status,
    runtimeAbi: record.runtimeAbi,
    manifestFingerprint: record.manifestFingerprint,
    activeTimeMs: record.activeTimeMs,
    activeStartedAt: record.activeStartedAt ?? null,
    pauseId: record.pauseId ?? null,
    pauseLeaseExpiresAt: record.pauseLeaseExpiresAt ?? null,
    pausedChildToolCallId: null,
    pausedToolPath: null,
    pausedActionDigest: null,
    ownerAddress: record.runtimeLease?.ownerAddress ?? "unleased",
    runtimeLeaseId: record.runtimeLease?.leaseId ?? null,
    runtimeLeaseEpoch: record.runtimeLease?.epoch ?? null,
    runtimeLeaseAcquiredAt: record.runtimeLease?.acquiredAt ?? null,
    runtimeLeaseRenewedAt: record.runtimeLease?.renewedAt ?? null,
    runtimeLeaseExpiresAt: record.runtimeLease?.expiresAt ?? null,
    publicTraceRef: record.publicTraceRef ?? null,
    reconciliationReason: record.reconciliationReason ?? null,
    limitsJson: input.limitsJson,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    terminalAt: record.terminalAt ?? null,
    retentionExpiresAt: record.retentionExpiresAt ?? null,
  } satisfies typeof outerToolProgramExecutions.$inferInsert
}

export const toolProgramLifecycleRepositoryLayer = Layer.effect(
  ToolProgramLifecycleRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase

    const findRow = (executionId: string) =>
      database.db
        .select()
        .from(outerToolProgramExecutions)
        .where(eq(outerToolProgramExecutions.executionId, executionId))
        .limit(1)
        .pipe(
          Effect.map((rows) => rows[0] ?? null),
          Effect.mapError(() =>
            repositoryError("storage_failed", "Lifecycle lookup failed."),
          ),
        )

    const requireRow = (executionId: string) =>
      findRow(executionId).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(row)
            : Effect.fail(
                repositoryError(
                  "not_found",
                  `Unknown Tool Program execution ${executionId}.`,
                ),
              ),
        ),
      )

    const updateAndRead = (input: {
      readonly executionId: string
      readonly where: ReturnType<typeof and>
      readonly values: Partial<typeof outerToolProgramExecutions.$inferInsert>
    }) =>
      Effect.gen(function* () {
        const changed = yield* database.db
          .update(outerToolProgramExecutions)
          .set(input.values)
          .where(input.where)
          .returning()
          .pipe(
            Effect.mapError(() =>
              repositoryError("storage_failed", "Lifecycle update failed."),
            ),
          )
        const row = changed[0]
        if (!row) {
          return yield* Effect.fail(
            repositoryError(
              "transition_refused",
              `Lifecycle transition for ${input.executionId} was refused.`,
            ),
          )
        }
        return rowToRecord(row)
      })

    const decodePublicTraceFrame = (frameJson: string) =>
      Effect.try({
        try: () =>
          Schema.decodeUnknownSync(RunnerToolProgramLifecycleFrameSchema)(
            JSON.parse(frameJson),
            { onExcessProperty: "error" },
          ),
        catch: () =>
          repositoryError(
            "invalid_record",
            "A durable Tool Program public-trace intent is corrupt.",
          ),
      })

    const decodeStart = (input: StartToolProgramExecutionInput) =>
      Effect.gen(function* () {
        const record = yield* Effect.try({
          try: () =>
            Schema.decodeUnknownSync(ToolProgramLifecycleLedgerRecordSchema)(
              input.record,
              { onExcessProperty: "error" },
            ),
          catch: () =>
            repositoryError(
              "invalid_record",
              "Tool Program lifecycle start record is invalid.",
            ),
        })
        if (
          record.owner.runtimeManifestFingerprint !== record.manifestFingerprint
        ) {
          return yield* Effect.fail(
            repositoryError(
              "invalid_record",
              "Tool Program lifecycle owner manifest fingerprint does not match the execution manifest.",
            ),
          )
        }
        const limits = yield* Effect.try({
          try: () =>
            Schema.decodeUnknownSync(GatewayJsonObjectSchema)(input.limits, {
              onExcessProperty: "error",
            }),
          catch: () =>
            repositoryError(
              "invalid_record",
              "Tool Program lifecycle limits are not a valid JSON object.",
            ),
        })
        return { record, limitsJson: canonicalJson(limits) } as const
      })

    const matchesPersistedStart = (input: {
      readonly existing: ExecutionRow
      readonly record: ToolProgramLifecycleLedgerRecord
      readonly limitsJson: string
    }) => {
      const lease = input.record.runtimeLease
      return (
        input.existing.taskId === input.record.owner.taskId &&
        input.existing.attemptId === input.record.owner.attemptId &&
        input.existing.controllerToolCallId ===
          input.record.owner.controllerToolCallId &&
        input.existing.surfaceId === input.record.owner.surfaceId &&
        input.existing.runtimeAbi === input.record.runtimeAbi &&
        input.existing.manifestFingerprint ===
          input.record.manifestFingerprint &&
        input.existing.runtimeLeaseId === (lease?.leaseId ?? null) &&
        input.existing.runtimeLeaseEpoch === (lease?.epoch ?? null) &&
        input.existing.ownerAddress === (lease?.ownerAddress ?? "unleased") &&
        input.existing.runtimeLeaseAcquiredAt === (lease?.acquiredAt ?? null) &&
        input.existing.startedAt === input.record.startedAt &&
        input.existing.limitsJson === input.limitsJson
      )
    }

    const reconcileProcessBoundaryLoss: ToolProgramLifecycleRepositoryApi["reconcileProcessBoundaryLoss"] =
      (input) =>
        Effect.gen(function* () {
          const candidates = yield* database.db
            .select()
            .from(outerToolProgramExecutions)
            .where(
              and(
                inArray(outerToolProgramExecutions.status, LIVE_STATUSES),
                lte(outerToolProgramExecutions.startedAt, input.now),
              ),
            )
          if (candidates.length === 0) return { reconciled: [] }

          const attemptIds = [
            ...new Set(candidates.map((row) => row.attemptId)),
          ]
          const canceledAttempts = new Set(
            (yield* database.db
              .select({ attemptId: executionAttempts.attemptId })
              .from(executionAttempts)
              .where(
                and(
                  inArray(executionAttempts.attemptId, attemptIds),
                  eq(executionAttempts.outcome, "canceled"),
                ),
              )).map((row) => row.attemptId),
          )
          const protection = {
            canceledExecutionIds: new Set(
              candidates
                .filter((row) => canceledAttempts.has(row.attemptId))
                .map((row) => row.executionId),
            ),
          }

          const reconciled: ToolProgramLifecycleLedgerRecord[] = []
          for (const row of candidates) {
            const cancellationWon = protection.canceledExecutionIds.has(
              row.executionId,
            )
            const changed = yield* database.db
              .update(outerToolProgramExecutions)
              .set({
                status: cancellationWon ? "terminated" : "lost",
                activeTimeMs: activeTimeAt(row, input.now),
                activeStartedAt: null,
                pauseId: null,
                pauseLeaseExpiresAt: null,
                pausedChildToolCallId: null,
                pausedToolPath: null,
                pausedActionDigest: null,
                reconciliationReason: cancellationWon
                  ? "explicit_termination"
                  : "runtime_lease_lost",
                updatedAt: input.now,
                terminalAt: input.now,
                retentionExpiresAt: input.retentionExpiresAt,
              })
              .where(
                and(
                  eq(outerToolProgramExecutions.executionId, row.executionId),
                  inArray(outerToolProgramExecutions.status, LIVE_STATUSES),
                ),
              )
              .returning()
            if (changed[0]) reconciled.push(rowToRecord(changed[0]))
          }
          return { reconciled }
        }).pipe(
          Effect.mapError((error) =>
            error instanceof ToolProgramLifecycleRepositoryError
              ? error
              : repositoryError(
                  "storage_failed",
                  "Process-boundary Tool Program reconciliation failed.",
                ),
          ),
        )

    return ToolProgramLifecycleRepository.of({
      start: (input) =>
        Effect.gen(function* () {
          const { record, limitsJson } = yield* decodeStart(input)
          const inserted = yield* database.db
            .insert(outerToolProgramExecutions)
            .values(recordToInsert({ record, limitsJson }))
            .onConflictDoNothing({
              target: outerToolProgramExecutions.executionId,
            })
            .returning()
            .pipe(
              Effect.mapError(() =>
                repositoryError("storage_failed", "Lifecycle start failed."),
              ),
            )
          if (inserted[0]) return rowToRecord(inserted[0])
          const existing = yield* requireRow(record.executionId)
          if (!matchesPersistedStart({ existing, record, limitsJson })) {
            return yield* Effect.fail(
              repositoryError(
                "transition_refused",
                "Execution id is already bound to a different immutable start identity.",
              ),
            )
          }
          return rowToRecord(existing)
        }),
      get: (executionId) =>
        findRow(executionId).pipe(
          Effect.map((row) => (row ? rowToRecord(row) : null)),
        ),
      listForAttempt: (input) =>
        database.db
          .select()
          .from(outerToolProgramExecutions)
          .where(
            and(
              eq(outerToolProgramExecutions.taskId, input.taskId),
              eq(outerToolProgramExecutions.attemptId, input.attemptId),
            ),
          )
          .pipe(
            Effect.map((rows) =>
              rows
                .map(rowToRecord)
                .sort(
                  (left, right) =>
                    left.startedAt.localeCompare(right.startedAt) ||
                    left.executionId.localeCompare(right.executionId),
                ),
            ),
            Effect.mapError(() =>
              repositoryError(
                "storage_failed",
                "Invocation lifecycle projection failed.",
              ),
            ),
          ),
      listForTask: (taskId) =>
        database.db
          .select()
          .from(outerToolProgramExecutions)
          .where(eq(outerToolProgramExecutions.taskId, taskId))
          .pipe(
            Effect.map((rows) =>
              rows
                .map(rowToRecord)
                .sort(
                  (left, right) =>
                    left.startedAt.localeCompare(right.startedAt) ||
                    left.executionId.localeCompare(right.executionId),
                ),
            ),
            Effect.mapError(() =>
              repositoryError(
                "storage_failed",
                "Task lifecycle projection failed.",
              ),
            ),
          ),
      heartbeat: (input) =>
        Effect.gen(function* () {
          const row = yield* requireRow(input.executionId)
          if (
            !(
              row.status === "pending" ||
              row.status === "running" ||
              row.status === "paused"
            ) ||
            row.ownerAddress !== input.ownerAddress ||
            row.runtimeLeaseId !== input.leaseId ||
            row.runtimeLeaseEpoch !== input.leaseEpoch
          ) {
            return yield* Effect.fail(
              repositoryError(
                "transition_refused",
                `Lifecycle heartbeat for ${input.executionId} was refused.`,
              ),
            )
          }
          if (
            row.runtimeLeaseRenewedAt &&
            Date.parse(input.renewedAt) <= Date.parse(row.runtimeLeaseRenewedAt)
          ) {
            return rowToRecord(row)
          }
          return yield* updateAndRead({
            executionId: input.executionId,
            where: and(
              eq(outerToolProgramExecutions.executionId, input.executionId),
              inArray(outerToolProgramExecutions.status, LIVE_STATUSES),
              eq(outerToolProgramExecutions.ownerAddress, input.ownerAddress),
              eq(outerToolProgramExecutions.runtimeLeaseId, input.leaseId),
              eq(
                outerToolProgramExecutions.runtimeLeaseEpoch,
                input.leaseEpoch,
              ),
            ),
            values: {
              activeTimeMs: Math.max(row.activeTimeMs, input.activeTimeMs),
              activeStartedAt:
                row.status === "running" ? input.renewedAt : null,
              runtimeLeaseRenewedAt: input.renewedAt,
              runtimeLeaseExpiresAt: input.expiresAt,
              updatedAt: input.renewedAt,
            },
          })
        }),
      pause: (input) =>
        Effect.gen(function* () {
          const row = yield* requireRow(input.executionId)
          if (
            row.status === "paused" &&
            row.pauseId === input.pauseId &&
            row.ownerAddress === input.ownerAddress &&
            row.runtimeLeaseId === input.leaseId &&
            row.runtimeLeaseEpoch === input.leaseEpoch
          ) {
            return rowToRecord(row)
          }
          return yield* updateAndRead({
            executionId: input.executionId,
            where: and(
              eq(outerToolProgramExecutions.executionId, input.executionId),
              inArray(outerToolProgramExecutions.status, [
                "pending",
                "running",
              ]),
              eq(outerToolProgramExecutions.ownerAddress, input.ownerAddress),
              eq(outerToolProgramExecutions.runtimeLeaseId, input.leaseId),
              eq(
                outerToolProgramExecutions.runtimeLeaseEpoch,
                input.leaseEpoch,
              ),
            ),
            values: {
              status: "paused",
              activeTimeMs: activeTimeAt(row, input.now),
              activeStartedAt: null,
              pauseId: input.pauseId,
              pauseLeaseExpiresAt: input.pauseLeaseExpiresAt,
              pausedChildToolCallId: input.childToolCallId,
              pausedToolPath: input.toolPath,
              pausedActionDigest: input.requestedActionDigest,
              publicTraceRef: input.publicTraceRef ?? row.publicTraceRef,
              updatedAt: input.now,
            },
          })
        }),
      resume: (input) =>
        Effect.gen(function* () {
          const row = yield* requireRow(input.executionId)
          if (
            row.status === "running" &&
            row.ownerAddress === input.ownerAddress &&
            row.runtimeLeaseId === input.leaseId &&
            row.runtimeLeaseEpoch === input.leaseEpoch
          ) {
            return rowToRecord(row)
          }
          return yield* updateAndRead({
            executionId: input.executionId,
            where: and(
              eq(outerToolProgramExecutions.executionId, input.executionId),
              eq(outerToolProgramExecutions.status, "paused"),
              eq(outerToolProgramExecutions.pauseId, input.pauseId),
              eq(outerToolProgramExecutions.ownerAddress, input.ownerAddress),
              eq(outerToolProgramExecutions.runtimeLeaseId, input.leaseId),
              eq(
                outerToolProgramExecutions.runtimeLeaseEpoch,
                input.leaseEpoch,
              ),
            ),
            values: {
              status: "running",
              activeStartedAt: input.now,
              pauseId: null,
              pauseLeaseExpiresAt: null,
              pausedChildToolCallId: null,
              pausedToolPath: null,
              pausedActionDigest: null,
              updatedAt: input.now,
            },
          })
        }),
      terminalize: (input) =>
        Effect.gen(function* () {
          const row = yield* requireRow(input.executionId)
          if (
            row.status === input.status &&
            row.ownerAddress === input.ownerAddress &&
            row.runtimeLeaseId === input.leaseId &&
            row.runtimeLeaseEpoch === input.leaseEpoch
          ) {
            return rowToRecord(row)
          }
          return yield* updateAndRead({
            executionId: input.executionId,
            where: and(
              eq(outerToolProgramExecutions.executionId, input.executionId),
              inArray(outerToolProgramExecutions.status, LIVE_STATUSES),
              eq(outerToolProgramExecutions.ownerAddress, input.ownerAddress),
              eq(outerToolProgramExecutions.runtimeLeaseId, input.leaseId),
              eq(
                outerToolProgramExecutions.runtimeLeaseEpoch,
                input.leaseEpoch,
              ),
            ),
            values: {
              status: input.status,
              activeTimeMs: activeTimeAt(row, input.now),
              activeStartedAt: null,
              pauseId: null,
              pauseLeaseExpiresAt: null,
              pausedChildToolCallId: null,
              pausedToolPath: null,
              pausedActionDigest: null,
              publicTraceRef: input.publicTraceRef ?? row.publicTraceRef,
              reconciliationReason:
                input.status === "terminated"
                  ? "explicit_termination"
                  : input.status === "expired"
                    ? "pause_lease_expired"
                    : null,
              updatedAt: input.now,
              terminalAt: input.now,
              retentionExpiresAt: input.retentionExpiresAt,
            },
          })
        }),
      reconcileLost: (input) =>
        Effect.gen(function* () {
          const candidates = yield* database.db
            .select()
            .from(outerToolProgramExecutions)
            .where(
              and(
                eq(outerToolProgramExecutions.ownerAddress, input.ownerAddress),
                inArray(outerToolProgramExecutions.status, LIVE_STATUSES),
              ),
            )
          const live = new Set(input.liveLeaseIds)
          const reconciled: ToolProgramLifecycleLedgerRecord[] = []
          for (const row of candidates) {
            if (row.runtimeLeaseId && live.has(row.runtimeLeaseId)) continue
            const changed = yield* database.db
              .update(outerToolProgramExecutions)
              .set({
                status: "lost",
                activeTimeMs: activeTimeAt(row, input.now),
                activeStartedAt: null,
                pauseId: null,
                pauseLeaseExpiresAt: null,
                pausedChildToolCallId: null,
                pausedToolPath: null,
                pausedActionDigest: null,
                reconciliationReason: "runtime_lease_lost",
                updatedAt: input.now,
                terminalAt: input.now,
                retentionExpiresAt: input.retentionExpiresAt,
              })
              .where(
                and(
                  eq(outerToolProgramExecutions.executionId, row.executionId),
                  inArray(outerToolProgramExecutions.status, LIVE_STATUSES),
                ),
              )
              .returning()
            if (changed[0]) reconciled.push(rowToRecord(changed[0]))
          }
          return reconciled
        }).pipe(
          Effect.mapError((error) =>
            error instanceof ToolProgramLifecycleRepositoryError
              ? error
              : repositoryError(
                  "storage_failed",
                  "Loss reconciliation failed.",
                ),
          ),
        ),
      reconcileAllLost: (input) =>
        Effect.gen(function* () {
          const candidates = yield* database.db
            .select()
            .from(outerToolProgramExecutions)
            .where(
              and(
                inArray(outerToolProgramExecutions.status, LIVE_STATUSES),
                lte(outerToolProgramExecutions.startedAt, input.now),
              ),
            )
          const reconciled: ToolProgramLifecycleLedgerRecord[] = []
          for (const row of candidates) {
            const changed = yield* database.db
              .update(outerToolProgramExecutions)
              .set({
                status: "lost",
                activeTimeMs: activeTimeAt(row, input.now),
                activeStartedAt: null,
                pauseId: null,
                pauseLeaseExpiresAt: null,
                pausedChildToolCallId: null,
                pausedToolPath: null,
                pausedActionDigest: null,
                reconciliationReason: "runtime_lease_lost",
                updatedAt: input.now,
                terminalAt: input.now,
                retentionExpiresAt: input.retentionExpiresAt,
              })
              .where(
                and(
                  eq(outerToolProgramExecutions.executionId, row.executionId),
                  inArray(outerToolProgramExecutions.status, LIVE_STATUSES),
                  lte(outerToolProgramExecutions.startedAt, input.now),
                ),
              )
              .returning()
            if (changed[0]) reconciled.push(rowToRecord(changed[0]))
          }
          return reconciled
        }).pipe(
          Effect.mapError((error) =>
            error instanceof ToolProgramLifecycleRepositoryError
              ? error
              : repositoryError(
                  "storage_failed",
                  "Startup loss reconciliation failed.",
                ),
          ),
        ),
      reconcileProcessBoundaryLoss,
      expirePaused: (input) =>
        database.db
          .update(outerToolProgramExecutions)
          .set({
            status: "expired",
            activeStartedAt: null,
            pauseId: null,
            pauseLeaseExpiresAt: null,
            pausedChildToolCallId: null,
            pausedToolPath: null,
            pausedActionDigest: null,
            reconciliationReason: "pause_lease_expired",
            updatedAt: input.now,
            terminalAt: input.now,
            retentionExpiresAt: input.retentionExpiresAt,
          })
          .where(
            and(
              eq(outerToolProgramExecutions.status, "paused"),
              lte(outerToolProgramExecutions.pauseLeaseExpiresAt, input.now),
            ),
          )
          .returning()
          .pipe(
            Effect.map((rows) => rows.map(rowToRecord)),
            Effect.mapError(() =>
              repositoryError("storage_failed", "Pause expiry failed."),
            ),
          ),
      collectExpired: ({ now, limit }) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const eligible = yield* database.db
              .select({ executionId: outerToolProgramExecutions.executionId })
              .from(outerToolProgramExecutions)
              .where(
                and(
                  lt(outerToolProgramExecutions.retentionExpiresAt, now),
                  inArray(outerToolProgramExecutions.status, TERMINAL_STATUSES),
                ),
              )
              .orderBy(
                asc(outerToolProgramExecutions.retentionExpiresAt),
                asc(outerToolProgramExecutions.executionId),
              )
              .limit(limit)
            const executionIds = eligible.map(({ executionId }) => executionId)
            if (executionIds.length === 0) return 0
            yield* database.db
              .delete(outerToolProgramPublicTraceIntents)
              .where(
                and(
                  inArray(
                    outerToolProgramPublicTraceIntents.executionId,
                    executionIds,
                  ),
                  eq(
                    outerToolProgramPublicTraceIntents.deliveryState,
                    "applied",
                  ),
                ),
              )
            const removed = yield* database.db
              .delete(outerToolProgramExecutions)
              .where(
                and(
                  inArray(outerToolProgramExecutions.executionId, executionIds),
                  inArray(outerToolProgramExecutions.status, TERMINAL_STATUSES),
                  lt(outerToolProgramExecutions.retentionExpiresAt, now),
                ),
              )
              .returning({
                executionId: outerToolProgramExecutions.executionId,
              })
            return removed.length
          }),
          database,
        ).pipe(
          Effect.mapError(() =>
            repositoryError("storage_failed", "Lifecycle retention failed."),
          ),
        ),
      maintenanceDue: () =>
        Effect.gen(function* () {
          const paused = yield* database.db
            .select({ at: min(outerToolProgramExecutions.pauseLeaseExpiresAt) })
            .from(outerToolProgramExecutions)
            .where(eq(outerToolProgramExecutions.status, "paused"))
            .get()
          const retained = yield* database.db
            .select({ at: min(outerToolProgramExecutions.retentionExpiresAt) })
            .from(outerToolProgramExecutions)
            .where(
              inArray(outerToolProgramExecutions.status, TERMINAL_STATUSES),
            )
            .get()
          const pending = yield* database.db
            .select({
              at: min(outerToolProgramPublicTraceIntents.admittedAt),
            })
            .from(outerToolProgramPublicTraceIntents)
            .where(
              eq(outerToolProgramPublicTraceIntents.deliveryState, "pending"),
            )
            .get()
          return {
            pauseLeaseExpiresAt: paused?.at ?? null,
            retentionExpiresAt: retained?.at ?? null,
            pendingPublicTraceAdmittedAt: pending?.at ?? null,
          }
        }).pipe(
          Effect.mapError(() =>
            repositoryError(
              "storage_failed",
              "Tool Program maintenance due-time read failed.",
            ),
          ),
        ),
      admitPublicTraceIntent: (inputFrame) =>
        Effect.gen(function* () {
          const frame = Schema.decodeUnknownSync(
            RunnerToolProgramLifecycleFrameSchema,
          )(inputFrame, { onExcessProperty: "error" })
          if (
            (frame.kind !== "paused" && frame.kind !== "terminal") ||
            !frame.publicTraceRef
          ) {
            return yield* Effect.fail(
              repositoryError(
                "transition_refused",
                `Lifecycle frame ${frame.eventId} is not a public-trace publication frame.`,
              ),
            )
          }
          const execution = yield* requireRow(frame.executionId)
          if (
            execution.taskId !== frame.owner.taskId ||
            execution.attemptId !== frame.owner.attemptId ||
            execution.controllerToolCallId !==
              frame.owner.controllerToolCallId ||
            execution.surfaceId !== frame.owner.surfaceId ||
            execution.manifestFingerprint !== frame.manifestFingerprint ||
            frame.owner.runtimeManifestFingerprint !==
              frame.manifestFingerprint ||
            execution.runtimeLeaseId !== frame.runtimeLease.leaseId ||
            execution.runtimeLeaseEpoch !== frame.runtimeLease.epoch ||
            execution.ownerAddress !== frame.runtimeLease.ownerAddress
          ) {
            return yield* Effect.fail(
              repositoryError(
                "transition_refused",
                `Public-trace frame ${frame.eventId} does not match its durable execution.`,
              ),
            )
          }
          const publicTraceRef = frame.publicTraceRef
          const frameJson = canonicalJson(frame)
          const frameDigest = `sha256:${yield* durableIdentityDigest(
            "tool-program-public-trace-frame.v1",
            [frameJson],
          )}`
          return yield* withSqliteTransaction(
            Effect.gen(function* () {
              const existing = (yield* database.db
                .select()
                .from(outerToolProgramPublicTraceIntents)
                .where(
                  or(
                    eq(
                      outerToolProgramPublicTraceIntents.eventId,
                      frame.eventId,
                    ),
                    eq(
                      outerToolProgramPublicTraceIntents.publicTraceRef,
                      publicTraceRef,
                    ),
                  ),
                )
                .limit(1))[0]
              if (existing) {
                if (
                  existing.eventId !== frame.eventId ||
                  existing.publicTraceRef !== publicTraceRef ||
                  existing.frameDigest !== frameDigest
                ) {
                  return yield* Effect.fail(
                    repositoryError(
                      "transition_refused",
                      `Public trace ${publicTraceRef} is already bound to different lifecycle content.`,
                    ),
                  )
                }
                return yield* decodePublicTraceFrame(existing.frameJson)
              }
              const pendingCount = (yield* database.db
                .select({ value: count() })
                .from(outerToolProgramPublicTraceIntents)
                .where(
                  eq(
                    outerToolProgramPublicTraceIntents.deliveryState,
                    "pending",
                  ),
                ))[0]?.value
              if (
                pendingCount === undefined ||
                pendingCount >= MAX_PENDING_PUBLIC_TRACE_INTENTS
              ) {
                return yield* Effect.fail(
                  repositoryError(
                    "transition_refused",
                    "The Tool Program public-trace delivery inbox is saturated.",
                  ),
                )
              }
              yield* database.db
                .insert(outerToolProgramPublicTraceIntents)
                .values({
                  eventId: frame.eventId,
                  executionId: frame.executionId,
                  publicTraceRef,
                  frameDigest,
                  frameJson,
                  deliveryState: "pending",
                  admittedAt: frame.occurredAt,
                  appliedAt: null,
                })
              return frame
            }),
            database,
          )
        }).pipe(
          Effect.mapError((error) =>
            error instanceof ToolProgramLifecycleRepositoryError
              ? error
              : repositoryError(
                  "storage_failed",
                  "Public-trace intent admission failed.",
                ),
          ),
        ),
      listPendingPublicTraceIntents: (input = {}) =>
        Effect.gen(function* () {
          const rows = yield* database.db
            .select({ frameJson: outerToolProgramPublicTraceIntents.frameJson })
            .from(outerToolProgramPublicTraceIntents)
            .where(
              and(
                eq(outerToolProgramPublicTraceIntents.deliveryState, "pending"),
                input.admittedAtOrBefore === undefined
                  ? undefined
                  : lte(
                      outerToolProgramPublicTraceIntents.admittedAt,
                      input.admittedAtOrBefore,
                    ),
              ),
            )
            .orderBy(
              asc(outerToolProgramPublicTraceIntents.admittedAt),
              asc(outerToolProgramPublicTraceIntents.eventId),
            )
            .limit(Math.max(1, Math.min(input.limit ?? 100, 1_000)))
          return yield* Effect.forEach(
            rows,
            ({ frameJson }) => decodePublicTraceFrame(frameJson),
            { concurrency: 1 },
          )
        }).pipe(
          Effect.mapError((error) =>
            error instanceof ToolProgramLifecycleRepositoryError
              ? error
              : repositoryError(
                  "storage_failed",
                  "Public-trace intent scan failed.",
                ),
          ),
        ),
      markPublicTraceIntentApplied: ({ eventId, appliedAt }) =>
        database.db
          .update(outerToolProgramPublicTraceIntents)
          .set({ deliveryState: "applied", appliedAt })
          .where(
            and(
              eq(outerToolProgramPublicTraceIntents.eventId, eventId),
              eq(outerToolProgramPublicTraceIntents.deliveryState, "pending"),
            ),
          )
          .pipe(
            Effect.asVoid,
            Effect.mapError(() =>
              repositoryError(
                "storage_failed",
                `Public-trace intent ${eventId} acknowledgement failed.`,
              ),
            ),
          ),
    })
  }),
)
