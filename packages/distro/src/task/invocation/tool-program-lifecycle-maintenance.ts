import { Clock, Effect, Context as EffectContext, Layer } from "effect"
import { getTableName } from "drizzle-orm"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import type { RunnerToolProgramLifecycleFrame } from "@outer/invocation-runtime-protocol"
import type { ToolProgramLifecycleLedgerRecord } from "@outer/services/execution-surface"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { outerToolProgramExecutions } from "#outer/database/tool-program-lifecycle-schema"
import { NO_DUE_TIME, roundsOnTableWrites } from "#outer/database/table-writes"
import {
  ToolProgramLifecycleRepository,
  type ToolProgramLifecycleRepositoryApi,
  ToolProgramLifecycleRepositoryError,
  type ToolProgramMaintenanceDue,
} from "#outer/task/invocation/tool-program-lifecycle-repository"
import {
  ToolProgramRunnerLifecycleService,
  type ToolProgramRunnerLifecycleServiceApi,
} from "#outer/task/invocation/tool-program-runner-lifecycle"
import { survivingARound } from "#outer/effect/surviving-round"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { TOOL_PROGRAM_RUNNER_LIFECYCLE_SCHEMA_VERSION } from "@outer/invocation-runtime-protocol"
import * as Crypto from "@outer/utils/crypto"

const TOOL_PROGRAM_TERMINAL_RETENTION_MS = 24 * 60 * 60_000
const TOOL_PROGRAM_PUBLIC_TRACE_REDRIVE_MS = 60_000
const TOOL_PROGRAM_MAINTENANCE_RETRY_MS = 60_000
const TOOL_PROGRAM_MAINTENANCE_SPACING_MS = 5_000
const TOOL_PROGRAM_COLLECTION_BATCH = 500
const TOOL_PROGRAM_DUE_TIME_WRITES = [
  `${getTableName(outerToolProgramExecutions)}:update:pause_lease_expires_at`,
  `${getTableName(outerToolProgramExecutions)}:update:retention_expires_at`,
]

type ToolProgramLifecycleMaintenanceServiceApi = {
  readonly deliverPublicTraceFrame: (
    frame: RunnerToolProgramLifecycleFrame,
  ) => Effect.Effect<void, ToolProgramLifecycleRepositoryError>
}

export class ToolProgramLifecycleMaintenanceService extends EffectContext.Service<
  ToolProgramLifecycleMaintenanceService,
  ToolProgramLifecycleMaintenanceServiceApi
>()("@outer/distro/ToolProgramLifecycleMaintenanceService") {}

type ToolProgramLifecycleMaintenanceRepositoryApi = Pick<
  ToolProgramLifecycleRepositoryApi,
  | "admitPublicTraceIntent"
  | "collectExpired"
  | "expirePaused"
  | "listForAttempt"
  | "listPendingPublicTraceIntents"
  | "maintenanceDue"
  | "markPublicTraceIntentApplied"
  | "reconcileProcessBoundaryLoss"
>

function isoAt(epochMs: number) {
  return new Date(epochMs).toISOString()
}

function maintenanceDueAt(due: ToolProgramMaintenanceDue) {
  return Math.min(
    NO_DUE_TIME,
    ...[due.pauseLeaseExpiresAt, due.retentionExpiresAt].flatMap((at) =>
      at === null ? [] : [Date.parse(at)],
    ),
    ...(due.pendingPublicTraceAdmittedAt === null
      ? []
      : [
          Date.parse(due.pendingPublicTraceAdmittedAt) +
            TOOL_PROGRAM_PUBLIC_TRACE_REDRIVE_MS,
        ]),
  )
}

function reconciledTerminalPublicTrace(input: {
  readonly execution: ToolProgramLifecycleLedgerRecord
}): RunnerToolProgramLifecycleFrame | null {
  const { execution } = input
  if (
    (execution.status !== "lost" && execution.status !== "terminated") ||
    !execution.runtimeLease ||
    !execution.terminalAt ||
    !execution.retentionExpiresAt
  ) {
    return null
  }
  const reason =
    execution.status === "terminated" ? "task-canceled" : "runtime-lease-lost"
  return {
    schemaVersion: TOOL_PROGRAM_RUNNER_LIFECYCLE_SCHEMA_VERSION,
    kind: "terminal",
    eventId: `tool-program-event:${execution.executionId}:${reason}`,
    sequence: 0,
    executionId: execution.executionId,
    owner: {
      ...execution.owner,
    },
    runtimeAbi: execution.runtimeAbi,
    manifestFingerprint: execution.manifestFingerprint,
    runtimeLease: execution.runtimeLease,
    occurredAt: execution.terminalAt,
    status: execution.status === "terminated" ? "terminated" : "failed",
    publicTraceRef: `tool-program-trace:${execution.executionId}:${reason}`,
    retentionExpiresAt: execution.retentionExpiresAt,
  }
}

function makeToolProgramLifecycleMaintenanceService(input: {
  readonly repository: ToolProgramLifecycleMaintenanceRepositoryApi
  readonly lifecycle: Pick<ToolProgramRunnerLifecycleServiceApi, "apply">
  readonly database: SqliteGatewayDatabaseService
}) {
  return Effect.gen(function* () {
    const repository = input.repository
    const selectedCrypto = yield* Crypto.Crypto

    const observeFailure = (error: ToolProgramLifecycleRepositoryError) =>
      Effect.logError("Tool Program lifecycle maintenance failed.", {
        code: error.code,
        message: error.message,
      })

    const isReconciledPublicTrace = (frame: RunnerToolProgramLifecycleFrame) =>
      Effect.gen(function* () {
        if (frame.kind !== "terminal") return false
        const executions = yield* repository.listForAttempt(frame.owner)
        const execution = executions.find(
          (record) => record.executionId === frame.executionId,
        )
        if (
          !execution ||
          (execution.status !== "lost" && execution.status !== "terminated")
        )
          return false
        const expected = reconciledTerminalPublicTrace({
          execution,
        })
        if (!expected || expected.eventId !== frame.eventId) return false
        if (canonicalJson(expected) !== canonicalJson(frame)) {
          return yield* Effect.fail(
            new ToolProgramLifecycleRepositoryError({
              code: "transition_refused",
              message: `Reconciled public trace ${frame.eventId} differs from its durable terminal execution.`,
            }),
          )
        }
        return true
      })

    const deliverAdmittedPublicTrace = (
      frame: RunnerToolProgramLifecycleFrame,
    ) =>
      isReconciledPublicTrace(frame).pipe(
        Effect.flatMap((reconciled) =>
          reconciled ? Effect.void : input.lifecycle.apply(frame),
        ),
        Effect.andThen(
          repository.markPublicTraceIntentApplied({
            eventId: frame.eventId,
            appliedAt: frame.occurredAt,
          }),
        ),
        Effect.asVoid,
        Effect.mapError((error) =>
          error instanceof ToolProgramLifecycleRepositoryError
            ? error
            : new ToolProgramLifecycleRepositoryError({
                code: "storage_failed",
                message: `Tool Program public-trace delivery failed: ${error.message}`,
              }),
        ),
      )

    const deliverReconciledLossPublicTrace = (
      frame: RunnerToolProgramLifecycleFrame,
    ) =>
      repository.admitPublicTraceIntent(frame).pipe(
        Effect.flatMap((admitted) =>
          repository.markPublicTraceIntentApplied({
            eventId: admitted.eventId,
            appliedAt: admitted.occurredAt,
          }),
        ),
      )

    const deliverPublicTraceFrame = (frame: RunnerToolProgramLifecycleFrame) =>
      repository
        .admitPublicTraceIntent(frame)
        .pipe(
          Effect.flatMap(deliverAdmittedPublicTrace),
          Effect.tapError(observeFailure),
        )

    const redrivePublicTraces = (admittedAtOrBefore?: string) =>
      repository
        .listPendingPublicTraceIntents(
          admittedAtOrBefore === undefined ? {} : { admittedAtOrBefore },
        )
        .pipe(
          Effect.flatMap((pending) =>
            Effect.forEach(
              pending,
              (intent) =>
                deliverAdmittedPublicTrace(intent).pipe(
                  Effect.catch(observeFailure),
                ),
              {
                concurrency: 1,
                discard: true,
              },
            ),
          ),
        )

    const collectExpired = (now: string) =>
      Effect.gen(function* () {
        while (true) {
          const removed = yield* repository.collectExpired({
            now,
            limit: TOOL_PROGRAM_COLLECTION_BATCH,
          })
          if (removed < TOOL_PROGRAM_COLLECTION_BATCH) return
        }
      })

    const maintainDue = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const due = yield* repository.maintenanceDue()
      const redriveBefore = nowMs - TOOL_PROGRAM_PUBLIC_TRACE_REDRIVE_MS
      const redrive =
        due.pendingPublicTraceAdmittedAt !== null &&
        Date.parse(due.pendingPublicTraceAdmittedAt) <= redriveBefore
      const expire =
        due.pauseLeaseExpiresAt !== null &&
        Date.parse(due.pauseLeaseExpiresAt) <= nowMs
      const collect =
        due.retentionExpiresAt !== null &&
        Date.parse(due.retentionExpiresAt) < nowMs
      if (!redrive && !expire && !collect) return maintenanceDueAt(due)
      if (redrive) yield* redrivePublicTraces(isoAt(redriveBefore))
      if (expire)
        yield* repository.expirePaused({
          now: isoAt(nowMs),
          retentionExpiresAt: isoAt(nowMs + TOOL_PROGRAM_TERMINAL_RETENTION_MS),
        })
      if (collect) yield* collectExpired(isoAt(nowMs))
      return maintenanceDueAt(yield* repository.maintenanceDue())
    })

    const startupAtMillis = yield* Clock.currentTimeMillis
    const reconciled = yield* repository.reconcileProcessBoundaryLoss({
      now: isoAt(startupAtMillis),
      retentionExpiresAt: isoAt(
        startupAtMillis + TOOL_PROGRAM_TERMINAL_RETENTION_MS,
      ),
    })
    yield* Effect.forEach(
      reconciled.reconciled.flatMap((execution) => {
        const frame = reconciledTerminalPublicTrace({ execution })
        return frame === null ? [] : [frame]
      }),
      deliverReconciledLossPublicTrace,
      { concurrency: 1, discard: true },
    )
    yield* redrivePublicTraces().pipe(Effect.tapError(observeFailure))

    const retryAt = Clock.currentTimeMillis.pipe(
      Effect.map((now) => now + TOOL_PROGRAM_MAINTENANCE_RETRY_MS),
    )
    yield* afterGatewayStarted(
      roundsOnTableWrites({
        database: input.database,
        tables: TOOL_PROGRAM_DUE_TIME_WRITES,
        round: maintainDue.pipe(
          Effect.catch((error) =>
            observeFailure(error).pipe(Effect.andThen(retryAt)),
          ),
          survivingARound(
            "tool_program_maintenance_died",
            "A Tool Program maintenance pass died; the next pass runs in one minute.",
          ),
          Effect.flatMap((dueAt) =>
            typeof dueAt === "number" ? Effect.succeed(dueAt) : retryAt,
          ),
        ),
        spacingMillis: TOOL_PROGRAM_MAINTENANCE_SPACING_MS,
      }),
    ).pipe(Effect.forkScoped)

    return ToolProgramLifecycleMaintenanceService.of({
      deliverPublicTraceFrame: (frame) =>
        deliverPublicTraceFrame(frame).pipe(
          Effect.provideService(Crypto.Crypto, selectedCrypto),
        ),
    })
  })
}

export const toolProgramLifecycleStartupMaintenanceServiceLayer = Layer.effect(
  ToolProgramLifecycleMaintenanceService,
  Effect.gen(function* () {
    return yield* makeToolProgramLifecycleMaintenanceService({
      repository: yield* ToolProgramLifecycleRepository,
      lifecycle: yield* ToolProgramRunnerLifecycleService,
      database: yield* SqliteGatewayDatabase,
    })
  }),
)
