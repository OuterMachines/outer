import {
  decodeAttemptResourceExhaustion,
  decodeAttemptResourceExhaustionBinding,
  decodeAttemptResourceGrantNarrowing,
  decodeAttemptResourceReconciliation,
  decodeAttemptResourceReconciliationBinding,
  ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
  type AttemptResourceDimension,
  type AttemptResourceExhaustion,
  type AttemptResourceGrant,
  type AttemptResourceReconciliation,
  attemptResourceCeilingFor,
  attemptResourceDebitSubject,
  attemptResourceGrantRef,
} from "@outer/gate/contracts/invocation-resource-grant"
import type { TaskEvidenceRef } from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, eq, sql } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "../../database/sqlite-transaction.js"
import { taskShellError } from "../errors.js"
import { TaskCommandService } from "../commands/service.js"
import { TaskQueryService } from "../queries/service.js"
import { BudgetNotificationService } from "./budget-notification.js"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  outerTaskResourceLedger,
  outerTaskResourceTotals,
} from "#outer/database/task-resource-meter-schema"

/** Identifies the Task-rooted actor whose resource usage is being metered. */
export type ResourceSubject =
  | { readonly kind: "task"; readonly taskId: string }
  | {
      readonly kind: "attempt"
      readonly taskId: string
      readonly attemptId: string
      /** Exact host grant that authorized this debit, when grant-bound. */
      readonly resourceGrantId?: string
    }
  | {
      readonly kind: "runtime_operation"
      readonly taskId: string
      readonly operationId: string
    }

/** Append-only receipt trail entry for one reserve/spend/refund decision. */
export type ResourceLedgerEntry = {
  readonly entryId: string
  readonly debitId: string
  readonly taskId: string
  readonly subject: ResourceSubject
  /** Closed resource dimension; descriptive meters never define authority. */
  readonly dimension: string
  /** Canonical totals-row key shared by one persisted grant lineage. */
  readonly authorityKey: string
  /** Persisted Task/root-grant identity from which authority was resolved. */
  readonly resourceRootKey: string
  readonly meter: string
  readonly operation: "reserve" | "spend" | "refund" | "budget_exhausted"
  readonly requestedAmount: number
  readonly amount: number
  readonly limit: number | null
  readonly usedAfter: number
  /** Exact reserve entry released by this refund. */
  readonly reservationRef?: string
  readonly createdAt: string
  readonly metadata?: ResourceMeterMetadata
}

export type AttemptResourceRelease = {
  readonly status: "released"
  readonly resourceReleaseRef: string
  readonly reservationRefs: ReadonlyArray<string>
  readonly refundRefs: ReadonlyArray<string>
}

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const ResourceMeterMetadataSchema = Schema.Record(Schema.String, Schema.Unknown)
type ResourceMeterMetadata = Schema.Schema.Type<
  typeof ResourceMeterMetadataSchema
>
const ResourceSubjectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("attempt"),
    taskId: NonEmptyStringSchema,
    attemptId: NonEmptyStringSchema,
    resourceGrantId: Schema.optional(NonEmptyStringSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("runtime_operation"),
    taskId: NonEmptyStringSchema,
    operationId: NonEmptyStringSchema,
  }),
])

export const ResourceLedgerEntrySchema = Schema.Struct({
  entryId: NonEmptyStringSchema,
  debitId: NonEmptyStringSchema,
  taskId: NonEmptyStringSchema,
  subject: ResourceSubjectSchema,
  dimension: NonEmptyStringSchema,
  authorityKey: NonEmptyStringSchema,
  resourceRootKey: NonEmptyStringSchema,
  meter: NonEmptyStringSchema,
  operation: Schema.Literals([
    "reserve",
    "spend",
    "refund",
    "budget_exhausted",
  ]),
  requestedAmount: Schema.Number.check(Schema.isFinite()),
  amount: Schema.Number.check(Schema.isFinite()),
  limit: Schema.NullOr(Schema.Number.check(Schema.isFinite())),
  usedAfter: Schema.Number.check(Schema.isFinite()),
  reservationRef: Schema.optional(NonEmptyStringSchema),
  createdAt: NonEmptyStringSchema,
  metadata: Schema.optional(ResourceMeterMetadataSchema),
})

/** Result returned after the atomic admission guard and ledger write complete. */
export type ResourceMeterResult = {
  readonly status: "recorded" | "budget_exhausted"
  readonly entry: ResourceLedgerEntry
}

export type AttemptResourceMeterResult = ResourceMeterResult & {
  readonly exhaustion: AttemptResourceExhaustion | null
}

export type AttemptResourceMeterAttemptRef = {
  readonly kind: "attempt"
  readonly taskId: string
  readonly attemptId: string
}

/** Task-scoped resource meter API used by admission, scheduling, and runtime calls. */
export type ResourceMeterServiceApi = {
  readonly reserve: (input: {
    readonly debitId: string
    readonly subject: ResourceSubject
    readonly meter: string
    readonly amount: number
    readonly limit: number | null
    readonly metadata?: ResourceMeterMetadata
  }) => Effect.Effect<
    ResourceMeterResult,
    import("../errors.js").TaskShellError
  >
  readonly spend: (input: {
    readonly debitId: string
    readonly subject: ResourceSubject
    readonly meter: string
    readonly amount: number
    readonly limit: number | null
    readonly metadata?: ResourceMeterMetadata
  }) => Effect.Effect<
    ResourceMeterResult,
    import("../errors.js").TaskShellError
  >
  readonly refund: (input: {
    readonly debitId: string
    readonly subject: ResourceSubject
    readonly meter: string
    readonly amount: number
    readonly limit: number | null
    readonly reservationRef: string
    readonly metadata?: ResourceMeterMetadata
  }) => Effect.Effect<
    ResourceMeterResult,
    import("../errors.js").TaskShellError
  >
  readonly used: (input: {
    readonly taskId: string
    readonly meter: string
  }) => Effect.Effect<number, import("../errors.js").TaskShellError>
  /** Reads the append-only authority ledger for exact receipt reconciliation. */
  readonly entries: (input: {
    readonly taskId: string
  }) => Effect.Effect<
    ReadonlyArray<ResourceLedgerEntry>,
    import("../errors.js").TaskShellError
  >
  readonly reserveAttempt: (input: {
    readonly debitId: string
    readonly grant: AttemptResourceGrant
    readonly attemptRef: AttemptResourceMeterAttemptRef
    readonly dimension: AttemptResourceDimension
    readonly meter: string
    readonly amount: number
    readonly metadata?: ResourceMeterMetadata
  }) => Effect.Effect<
    AttemptResourceMeterResult,
    import("../errors.js").TaskShellError
  >
  readonly spendAttempt: (input: {
    readonly debitId: string
    readonly grant: AttemptResourceGrant
    readonly attemptRef: AttemptResourceMeterAttemptRef
    readonly dimension: AttemptResourceDimension
    readonly meter: string
    readonly amount: number
    readonly metadata?: ResourceMeterMetadata
  }) => Effect.Effect<
    AttemptResourceMeterResult,
    import("../errors.js").TaskShellError
  >
  readonly refundAttempt: (input: {
    readonly debitId: string
    readonly grant: AttemptResourceGrant
    readonly attemptRef: AttemptResourceMeterAttemptRef
    readonly dimension: AttemptResourceDimension
    readonly meter: string
    readonly amount: number
    readonly reservationRef: string
    readonly metadata?: ResourceMeterMetadata
  }) => Effect.Effect<
    AttemptResourceMeterResult,
    import("../errors.js").TaskShellError
  >
  readonly reconcileAttempt: (input: {
    readonly grant: AttemptResourceGrant
    readonly attemptRef: AttemptResourceMeterAttemptRef
    readonly entries: ReadonlyArray<{
      readonly dimension: AttemptResourceDimension
      readonly reserved: number
      readonly debited: number
      readonly released: number
      readonly observed: number
    }>
    readonly reservationRefs: ReadonlyArray<string>
    readonly debitRefs: ReadonlyArray<string>
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    readonly reconciledAt: string
  }) => Effect.Effect<
    AttemptResourceReconciliation,
    import("../errors.js").TaskShellError
  >
  /** Releases Attempt-scoped lease reservations before final accounting. */
  readonly releaseAttemptReservations: (input: {
    readonly grant: AttemptResourceGrant
    readonly attemptRef: AttemptResourceMeterAttemptRef
  }) => Effect.Effect<
    AttemptResourceRelease,
    import("../errors.js").TaskShellError
  >
  /** Reconciles one exact Attempt from the host-owned append-only ledger. */
  readonly reconcileAttemptFromLedger: (input: {
    readonly grant: AttemptResourceGrant
    readonly attemptRef: AttemptResourceMeterAttemptRef
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
  }) => Effect.Effect<
    AttemptResourceReconciliation,
    import("../errors.js").TaskShellError
  >
  readonly usedAttempt: (input: {
    readonly grant: AttemptResourceGrant
    readonly attemptRef: AttemptResourceMeterAttemptRef
    readonly dimension: AttemptResourceDimension
  }) => Effect.Effect<number, import("../errors.js").TaskShellError>
}

/** Effect service tag for Task/meter budget accounting. */
export class ResourceMeterService extends EffectContext.Service<
  ResourceMeterService,
  ResourceMeterServiceApi
>()("@outer/distro/ResourceMeterService") {}

export { outerTaskResourceLedger, outerTaskResourceTotals }

function nowIso() {
  return new Date().toISOString()
}

function assertLedgerTables(db: SqliteGatewayDatabaseService["db"]) {
  return Effect.gen(function* () {
    const rows = yield* db.all<{ name: string }>(sql`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name IN (
          ${"outer_task_resource_ledger"},
          ${"outer_task_resource_totals"}
        )
    `)
    const names = new Set(rows.map((row) => row.name))
    const missing = [
      "outer_task_resource_ledger",
      "outer_task_resource_totals",
    ].filter((name) => !names.has(name))
    if (missing.length > 0) {
      yield* Effect.fail(
        new Error(
          `Task resource meter tables are missing (${missing.join(
            ", ",
          )}); declare the current product schema before using ResourceMeterService.`,
        ),
      )
    }
  })
}

const ATTEMPT_METERS_BY_DIMENSION = {
  model_tokens: new Set(["model.tokens"]),
  model_turns: new Set(["runtime.kernel_turns"]),
  model_provider_attempts: new Set(["model.provider_attempts"]),
  tool_calls: new Set(["runtime.tool_calls"]),
  wall_clock_ms: new Set<string>(),
  concurrent_attempts: new Set(["provider_processes"]),
  structural_changes: new Set<string>(),
} as const satisfies Record<AttemptResourceDimension, ReadonlySet<string>>

const RESERVED_ATTEMPT_METERS = new Set(
  Object.values(ATTEMPT_METERS_BY_DIMENSION).flatMap((meters) => [...meters]),
)

const ATTEMPT_RESOURCE_DIMENSIONS: ReadonlyArray<AttemptResourceDimension> = [
  "model_tokens",
  "model_turns",
  "model_provider_attempts",
  "tool_calls",
  "wall_clock_ms",
  "concurrent_attempts",
  "structural_changes",
]

function attemptMeterMatchesDimension(input: {
  readonly dimension: AttemptResourceDimension
  readonly meter: string
}) {
  return ATTEMPT_METERS_BY_DIMENSION[input.dimension].has(input.meter)
}

/** Resolves only the closed host-owned Invocation meter vocabulary. */
export function attemptResourceDimensionForMeter(
  meter: string,
): AttemptResourceDimension | undefined {
  for (const dimension of ATTEMPT_RESOURCE_DIMENSIONS) {
    if (ATTEMPT_METERS_BY_DIMENSION[dimension].has(meter)) return dimension
  }
  return undefined
}

function rawResourceRootKey(subject: ResourceSubject) {
  return `task:${subject.taskId}:raw`
}

function rawAuthorityKey(input: {
  readonly subject: ResourceSubject
  readonly meter: string
}) {
  return `${rawResourceRootKey(input.subject)}:meter:${input.meter}`
}

function attemptResourceRootKey(input: {
  readonly taskId: string
  readonly rootGrantId: string
}) {
  return `task:${input.taskId}:grant:${input.rootGrantId}`
}

function attemptAuthorityKey(input: {
  readonly resourceRootKey: string
  readonly dimension: AttemptResourceDimension
}) {
  return `${input.resourceRootKey}:dimension:${input.dimension}`
}

const keptLedgerRows =
  tableReadFamily<ReadonlyArray<{ readonly recordJson: string }>>(64)

/** Drizzle-backed meter layer with a totals guard row and receipt ledger. */
export const resourceMeterServiceLayerBase = Layer.effect(
  ResourceMeterService,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    const taskQueries = yield* TaskQueryService
    const taskCommands = yield* TaskCommandService
    let ledgerTablesAsserted = false

    const ensureLedgerTables = Effect.gen(function* () {
      if (ledgerTablesAsserted) return
      yield* assertLedgerTables(db)
      ledgerTablesAsserted = true
    })

    const readAuthorityTotal = (input: {
      readonly taskId: string
      readonly authorityKey: string
    }) =>
      Effect.gen(function* () {
        yield* ensureLedgerTables
        const row = yield* db
          .select()
          .from(outerTaskResourceTotals)
          .where(
            and(
              eq(outerTaskResourceTotals.taskId, input.taskId),
              eq(outerTaskResourceTotals.authorityKey, input.authorityKey),
            ),
          )
          .get()
        return row?.used ?? 0
      })

    const resolvePersistedAttemptGrant = (input: {
      readonly grant: AttemptResourceGrant
      readonly attemptRef: AttemptResourceMeterAttemptRef
    }) =>
      Effect.gen(function* () {
        const taskId = input.grant.taskResourceRoot.taskRef.taskId
        const task = yield* taskQueries.getTaskRecord(taskId).pipe(
          Effect.mapError((cause) =>
            taskShellError({
              message:
                "Persisted Task could not be read for resource metering.",
              module: "task.resource-meter",
              cause,
            }),
          ),
        )
        if (Option.isNone(task)) {
          return yield* Effect.fail(
            taskShellError({
              message: `Resource-meter Task "${taskId}" was not found.`,
              module: "task.resource-meter",
            }),
          )
        }
        const matches = task.value.attempts.filter(
          (attempt) =>
            attempt.taskId === input.attemptRef.taskId &&
            attempt.execution.attemptRef.attemptId ===
              input.attemptRef.attemptId &&
            attempt.attemptId === input.attemptRef.attemptId &&
            attempt.execution.attemptGrant.grantId === input.grant.grantId &&
            attempt.execution.attemptGrant.subleaseId ===
              input.grant.subleaseId,
        )
        const persistedAttempt = matches[0]
        if (
          matches.length !== 1 ||
          !persistedAttempt ||
          canonicalJson(persistedAttempt.execution.attemptGrant) !==
            canonicalJson(input.grant)
        ) {
          return yield* Effect.fail(
            taskShellError({
              message:
                "Invocation resource debit requires the exact persisted Attempt grant.",
              module: "task.resource-meter",
              cause: {
                attemptRef: input.attemptRef,
                grantId: input.grant.grantId,
              },
            }),
          )
        }

        let current = persistedAttempt.execution.attemptGrant
        const visited = new Set<string>()
        while (current.parentGrantRef) {
          if (visited.has(current.grantId)) {
            return yield* Effect.fail(
              taskShellError({
                message: "Invocation resource grant lineage contains a cycle.",
                module: "task.resource-meter",
                cause: { grantId: current.grantId },
              }),
            )
          }
          visited.add(current.grantId)
          const parentRef = current.parentGrantRef
          const parents = task.value.attempts.filter(
            (attempt) =>
              attempt.taskId === parentRef.taskRef.taskId &&
              attempt.execution.attemptRef.attemptId ===
                parentRef.attemptRef.attemptId &&
              attempt.execution.attemptGrant.grantId === parentRef.grantId &&
              attempt.execution.attemptGrant.subleaseId ===
                parentRef.subleaseId,
          )
          const parent = parents[0]?.execution.attemptGrant
          if (parents.length !== 1 || !parent) {
            return yield* Effect.fail(
              taskShellError({
                message:
                  "Invocation resource child grant has no exact persisted parent Attempt.",
                module: "task.resource-meter",
                cause: { parentGrantRef: parentRef },
              }),
            )
          }
          yield* Effect.try({
            try: () =>
              decodeAttemptResourceGrantNarrowing({
                parent,
                child: current,
              }),
            catch: (cause) =>
              taskShellError({
                message:
                  "Invocation resource child grant does not durably narrow its persisted parent.",
                module: "task.resource-meter",
                cause,
              }),
          })
          current = parent
        }
        const resourceRootKey = attemptResourceRootKey({
          taskId,
          rootGrantId: current.grantId,
        })
        return {
          task: task.value,
          persistedAttempt,
          persistedGrant: persistedAttempt.execution.attemptGrant,
          rootGrant: current,
          resourceRootKey,
        }
      })

    const used: ResourceMeterServiceApi["used"] = (input) =>
      RESERVED_ATTEMPT_METERS.has(input.meter)
        ? Effect.fail(
            taskShellError({
              message:
                "Invocation resource totals must be read by persisted grant and dimension.",
              module: "task.resource-meter",
              cause: { meter: input.meter },
            }),
          )
        : readAuthorityTotal({
            taskId: input.taskId,
            authorityKey: rawAuthorityKey({
              subject: { kind: "task", taskId: input.taskId },
              meter: input.meter,
            }),
          })

    const usedAttempt: ResourceMeterServiceApi["usedAttempt"] = (input) =>
      Effect.gen(function* () {
        const resolved = yield* resolvePersistedAttemptGrant(input)
        return yield* readAuthorityTotal({
          taskId: input.grant.taskResourceRoot.taskRef.taskId,
          authorityKey: attemptAuthorityKey({
            resourceRootKey: resolved.resourceRootKey,
            dimension: input.dimension,
          }),
        })
      })

    const entries: ResourceMeterServiceApi["entries"] = (input) =>
      Effect.gen(function* () {
        yield* ensureLedgerTables
        const rows = yield* keptLedgerRows(sqlite).read(
          input.taskId,
          "",
          db
            .select({ recordJson: outerTaskResourceLedger.recordJson })
            .from(outerTaskResourceLedger)
            .where(eq(outerTaskResourceLedger.taskId, input.taskId))
            .orderBy(
              asc(outerTaskResourceLedger.createdAt),
              asc(outerTaskResourceLedger.entryId),
            )
            .all(),
        )
        return yield* Effect.forEach(rows, (row) =>
          Effect.try({
            try: () => JSON.parse(row.recordJson),
            catch: (cause) =>
              taskShellError({
                message: "Task resource ledger entry JSON is invalid.",
                module: "task.resource-meter",
                cause,
              }),
          }).pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(ResourceLedgerEntrySchema),
            ),
            Effect.mapError((cause) =>
              taskShellError({
                message: "Task resource ledger entry failed validation.",
                module: "task.resource-meter",
                cause,
              }),
            ),
          ),
        )
      })

    const applyAtomicUsage = (input: {
      readonly taskId: string
      readonly authorityKey: string
      readonly signedAmount: number
      readonly limit: number | null
      readonly updatedAt: string
    }) =>
      Effect.gen(function* () {
        if (input.signedAmount < 0) {
          const rows = yield* db
            .update(outerTaskResourceTotals)
            .set({
              used: sql<number>`${outerTaskResourceTotals.used} + ${input.signedAmount}`,
              updatedAt: input.updatedAt,
            })
            .where(
              and(
                eq(outerTaskResourceTotals.taskId, input.taskId),
                eq(outerTaskResourceTotals.authorityKey, input.authorityKey),
                sql`${outerTaskResourceTotals.used} + ${input.signedAmount} >= 0`,
              ),
            )
            .returning({ used: outerTaskResourceTotals.used })
          return rows[0]?.used ?? null
        }

        // The conflict predicate below guards cumulative usage after a total
        // row exists. Reject an oversized first debit before the insert so the
        // empty-row path enforces the same ceiling.
        if (input.limit !== null && input.signedAmount > input.limit)
          return null

        // The Task/meter total row is the admission guard: SQLite applies the
        // conflict update as a single write, and an empty RETURNING result means
        // the limit predicate lost under the current committed total.
        const rows = yield* db
          .insert(outerTaskResourceTotals)
          .values({
            taskId: input.taskId,
            authorityKey: input.authorityKey,
            used: input.signedAmount,
            updatedAt: input.updatedAt,
          })
          .onConflictDoUpdate({
            target: [
              outerTaskResourceTotals.taskId,
              outerTaskResourceTotals.authorityKey,
            ],
            set: {
              used: sql<number>`${outerTaskResourceTotals.used} + ${input.signedAmount}`,
              updatedAt: input.updatedAt,
            },
            where:
              input.limit === null
                ? undefined
                : sql`${outerTaskResourceTotals.used} + ${input.signedAmount} <= ${input.limit}`,
          })
          .returning({ used: outerTaskResourceTotals.used })
        return rows[0]?.used ?? null
      })

    const record = (input: {
      readonly debitId: string
      readonly subject: ResourceSubject
      readonly dimension: string
      readonly authorityKey: string
      readonly resourceRootKey: string
      readonly meter: string
      readonly amount: number
      readonly limit: number | null
      readonly operation: "reserve" | "spend" | "refund"
      readonly reservationRef?: string
      readonly metadata?: ResourceMeterMetadata
      readonly attachToTask?: boolean
    }) => {
      const entryId = `resource-debit:${input.debitId}`
      const program = Effect.gen(function* () {
        if (
          input.debitId.trim().length === 0 ||
          !Number.isSafeInteger(input.amount) ||
          input.amount < 0 ||
          (input.limit !== null &&
            (!Number.isSafeInteger(input.limit) || input.limit < 0))
        ) {
          return yield* Effect.fail(
            taskShellError({
              message:
                "Resource meter debit identity, amount, and limit must be valid non-negative values.",
              module: "task.resource-meter",
              cause: {
                debitId: input.debitId,
                amount: input.amount,
                limit: input.limit,
                meter: input.meter,
                operation: input.operation,
              },
            }),
          )
        }
        yield* ensureLedgerTables
        const replayRow = yield* db
          .select({ recordJson: outerTaskResourceLedger.recordJson })
          .from(outerTaskResourceLedger)
          .where(eq(outerTaskResourceLedger.entryId, entryId))
          .get()
        if (replayRow) {
          const replayed = yield* Effect.try({
            try: () => JSON.parse(replayRow.recordJson),
            catch: (cause) =>
              taskShellError({
                message: "Replayed Task resource debit JSON is invalid.",
                module: "task.resource-meter",
                cause,
              }),
          }).pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(ResourceLedgerEntrySchema),
            ),
            Effect.mapError((cause) =>
              taskShellError({
                message: "Replayed Task resource debit failed validation.",
                module: "task.resource-meter",
                cause,
              }),
            ),
          )
          const identityMatches =
            replayed.debitId === input.debitId &&
            replayed.taskId === input.subject.taskId &&
            replayed.dimension === input.dimension &&
            replayed.authorityKey === input.authorityKey &&
            replayed.resourceRootKey === input.resourceRootKey &&
            replayed.meter === input.meter &&
            replayed.requestedAmount === input.amount &&
            replayed.limit === input.limit &&
            replayed.reservationRef === input.reservationRef &&
            canonicalJson(replayed.subject) === canonicalJson(input.subject) &&
            canonicalJson(replayed.metadata) === canonicalJson(input.metadata)
          const expectedOperation =
            replayed.operation === "budget_exhausted"
              ? "budget_exhausted"
              : input.operation
          if (!identityMatches || replayed.operation !== expectedOperation) {
            return yield* Effect.fail(
              taskShellError({
                message:
                  "A semantic resource debit ID cannot be reused with different authority or payload.",
                module: "task.resource-meter",
                cause: { debitId: input.debitId, entryId },
              }),
            )
          }
          return {
            status:
              replayed.operation === "budget_exhausted"
                ? "budget_exhausted"
                : "recorded",
            entry: replayed,
          } satisfies ResourceMeterResult
        }

        if (input.operation === "refund") {
          if (!input.reservationRef) {
            return yield* Effect.fail(
              taskShellError({
                message: "Resource refunds require an exact reservation ref.",
                module: "task.resource-meter",
                cause: { debitId: input.debitId },
              }),
            )
          }
          const reservationRow = yield* db
            .select({ recordJson: outerTaskResourceLedger.recordJson })
            .from(outerTaskResourceLedger)
            .where(eq(outerTaskResourceLedger.entryId, input.reservationRef))
            .get()
          const reservation = reservationRow
            ? yield* Effect.try({
                try: () => JSON.parse(reservationRow.recordJson),
                catch: (cause) =>
                  taskShellError({
                    message: "Resource reservation JSON is invalid.",
                    module: "task.resource-meter",
                    cause,
                  }),
              }).pipe(
                Effect.flatMap(
                  Schema.decodeUnknownEffect(ResourceLedgerEntrySchema),
                ),
                Effect.mapError((cause) =>
                  taskShellError({
                    message: "Resource reservation failed validation.",
                    module: "task.resource-meter",
                    cause,
                  }),
                ),
              )
            : undefined
          if (
            !reservation ||
            reservation.operation !== "reserve" ||
            reservation.taskId !== input.subject.taskId ||
            reservation.dimension !== input.dimension ||
            reservation.authorityKey !== input.authorityKey ||
            reservation.resourceRootKey !== input.resourceRootKey ||
            canonicalJson(reservation.subject) !== canonicalJson(input.subject)
          ) {
            return yield* Effect.fail(
              taskShellError({
                message:
                  "Resource refund does not bind to an exact reservation owned by this grant subject.",
                module: "task.resource-meter",
                cause: {
                  debitId: input.debitId,
                  reservationRef: input.reservationRef,
                },
              }),
            )
          }
          const refundRows = yield* db
            .select({ recordJson: outerTaskResourceLedger.recordJson })
            .from(outerTaskResourceLedger)
            .where(
              eq(outerTaskResourceLedger.reservationRef, input.reservationRef),
            )
            .all()
          let released = 0
          for (const row of refundRows) {
            const refund = yield* Effect.try({
              try: () => JSON.parse(row.recordJson),
              catch: (cause) =>
                taskShellError({
                  message: "Resource refund JSON is invalid.",
                  module: "task.resource-meter",
                  cause,
                }),
            }).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(ResourceLedgerEntrySchema),
              ),
              Effect.mapError((cause) =>
                taskShellError({
                  message: "Resource refund failed validation.",
                  module: "task.resource-meter",
                  cause,
                }),
              ),
            )
            released += Math.abs(refund.amount)
          }
          if (released + input.amount > reservation.amount) {
            return yield* Effect.fail(
              taskShellError({
                message:
                  "Resource refund exceeds the remaining exact reservation.",
                module: "task.resource-meter",
                cause: {
                  reservationRef: input.reservationRef,
                  reserved: reservation.amount,
                  released,
                  requested: input.amount,
                },
              }),
            )
          }
        }

        const signedAmount =
          input.operation === "refund" ? -Math.abs(input.amount) : input.amount
        const now = nowIso()
        const appliedUsed = yield* applyAtomicUsage({
          taskId: input.subject.taskId,
          authorityKey: input.authorityKey,
          signedAmount,
          limit: input.limit,
          updatedAt: now,
        })
        if (input.operation === "refund" && appliedUsed === null) {
          return yield* Effect.fail(
            taskShellError({
              message: "Resource refund could not release its reservation.",
              module: "task.resource-meter",
              cause: {
                debitId: input.debitId,
                reservationRef: input.reservationRef,
              },
            }),
          )
        }
        const exhausted = appliedUsed === null
        const usedAfter = exhausted
          ? yield* readAuthorityTotal({
              taskId: input.subject.taskId,
              authorityKey: input.authorityKey,
            })
          : appliedUsed
        const operation = exhausted ? "budget_exhausted" : input.operation
        const entryBase = {
          entryId,
          debitId: input.debitId,
          taskId: input.subject.taskId,
          subject: input.subject,
          dimension: input.dimension,
          authorityKey: input.authorityKey,
          resourceRootKey: input.resourceRootKey,
          meter: input.meter,
          operation,
          requestedAmount: input.amount,
          amount: exhausted ? 0 : signedAmount,
          limit: input.limit,
          usedAfter,
          createdAt: now,
        } satisfies Omit<ResourceLedgerEntry, "metadata" | "reservationRef">
        const entryWithReservation = input.reservationRef
          ? { ...entryBase, reservationRef: input.reservationRef }
          : entryBase
        const entry: ResourceLedgerEntry = input.metadata
          ? { ...entryWithReservation, metadata: input.metadata }
          : entryWithReservation
        yield* db.insert(outerTaskResourceLedger).values({
          entryId: entry.entryId,
          debitId: entry.debitId,
          taskId: entry.taskId,
          dimension: entry.dimension,
          authorityKey: entry.authorityKey,
          resourceRootKey: entry.resourceRootKey,
          meter: entry.meter,
          operation: entry.operation,
          amount: entry.amount,
          limit: entry.limit,
          usedAfter: entry.usedAfter,
          subjectJson: JSON.stringify(entry.subject),
          reservationRef: entry.reservationRef ?? null,
          recordJson: JSON.stringify(entry),
          createdAt: entry.createdAt,
        })
        if (exhausted && input.limit !== null) {
          const notifications = yield* Effect.serviceOption(
            BudgetNotificationService,
          )
          if (Option.isSome(notifications)) {
            yield* afterSqliteTransactionCommit(
              notifications.value
                .publishBudgetExhausted({
                  taskId: input.subject.taskId,
                  meter: input.meter,
                  limit: input.limit,
                  used: usedAfter,
                  source: "task_resource_meter",
                })
                .pipe(Effect.ignore),
              sqlite,
              `task-resource-budget-exhausted:${entry.entryId}`,
            )
          }
        }
        return {
          status: exhausted ? "budget_exhausted" : "recorded",
          entry,
        } satisfies ResourceMeterResult
      })
      return input.attachToTask === false
        ? withSqliteTransaction(program, sqlite)
        : taskCommands.withTaskTransaction(input.subject.taskId, program)
    }

    const recordAttempt = (input: {
      readonly debitId: string
      readonly grant: AttemptResourceGrant
      readonly attemptRef: AttemptResourceMeterAttemptRef
      readonly dimension: AttemptResourceDimension
      readonly meter: string
      readonly amount: number
      readonly operation: "reserve" | "spend" | "refund"
      readonly reservationRef?: string
      readonly metadata?: ResourceMeterMetadata
    }) => {
      const program = Effect.gen(function* () {
        if (
          !attemptMeterMatchesDimension({
            dimension: input.dimension,
            meter: input.meter,
          })
        ) {
          return yield* Effect.fail(
            taskShellError({
              message:
                "Invocation resource meter label is not registered for its authority dimension.",
              module: "task.resource-meter",
              cause: {
                dimension: input.dimension,
                meter: input.meter,
              },
            }),
          )
        }
        const resolved = yield* resolvePersistedAttemptGrant(input)
        const limit = attemptResourceCeilingFor(
          resolved.persistedGrant.ceilings,
          input.dimension,
        )
        const authorityKey = attemptAuthorityKey({
          resourceRootKey: resolved.resourceRootKey,
          dimension: input.dimension,
        })
        const attemptMetadata: ResourceMeterMetadata = {
          ...input.metadata,
          attemptRef: input.attemptRef,
          rootGrantRef: attemptResourceGrantRef(resolved.rootGrant),
        }
        const recordInput = {
          debitId: input.debitId,
          subject: attemptResourceDebitSubject(resolved.persistedGrant),
          dimension: input.dimension,
          authorityKey,
          resourceRootKey: resolved.resourceRootKey,
          meter: input.meter,
          amount: input.amount,
          limit: limit ?? null,
          operation: input.operation,
          // Invocation metering runs inside provider execution while the
          // scheduler coordinates the same Task. Return these durable receipt
          // refs to settlement instead of synchronously re-entering Task
          // attachment from the resource transaction's post-commit hook.
          attachToTask: false,
          metadata: attemptMetadata,
        }
        if (input.reservationRef) {
          Object.assign(recordInput, {
            reservationRef: input.reservationRef,
          })
        }
        const result = yield* record(recordInput)
        const exhaustion =
          result.status === "budget_exhausted" && limit !== undefined
            ? decodeAttemptResourceExhaustionBinding({
                grant: resolved.persistedGrant,
                record: decodeAttemptResourceExhaustion({
                  schemaVersion: ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
                  kind: "attempt_resource_exhaustion",
                  exhaustionId: `invocation-resource-exhaustion:${input.debitId}`,
                  grantRef: attemptResourceGrantRef(resolved.persistedGrant),
                  subject: attemptResourceDebitSubject(resolved.persistedGrant),
                  dimension: input.dimension,
                  limit,
                  observed: result.entry.usedAfter,
                  requested: input.amount,
                  reservationRefs: [
                    ...resolved.persistedGrant.reservationRefs,
                    ...(input.reservationRef ? [input.reservationRef] : []),
                  ],
                  debitRefs: [
                    ...resolved.persistedGrant.debitRefs,
                    result.entry.entryId,
                  ],
                  evidenceRefs: [],
                  occurredAt: result.entry.createdAt,
                }),
              }).record
            : null
        return { ...result, exhaustion }
      })
      return withSqliteTransaction(program, sqlite)
    }

    const reconcileAttempt: ResourceMeterServiceApi["reconcileAttempt"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const resolved = yield* resolvePersistedAttemptGrant(input)
        const hasMismatch = input.entries.some(
          (entry) => entry.observed !== entry.debited,
        )
        const hasOutstanding = input.entries.some(
          (entry) => entry.reserved - entry.released - entry.debited > 0,
        )
        const record = decodeAttemptResourceReconciliation({
          schemaVersion: ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
          kind: "attempt_resource_reconciliation",
          reconciliationId: `invocation-resource-reconciliation:${input.attemptRef.attemptId}`,
          grantRef: attemptResourceGrantRef(resolved.persistedGrant),
          subject: attemptResourceDebitSubject(resolved.persistedGrant),
          status: hasMismatch
            ? "debit_mismatch"
            : hasOutstanding
              ? "reservation_outstanding"
              : "balanced",
          entries: input.entries,
          reservationRefs: input.reservationRefs,
          debitRefs: input.debitRefs,
          evidenceRefs: input.evidenceRefs ?? [],
          reconciledAt: input.reconciledAt,
        })
        return decodeAttemptResourceReconciliationBinding({
          grant: resolved.persistedGrant,
          record,
        }).record
      })

    const reconcileAttemptFromLedger: ResourceMeterServiceApi["reconcileAttemptFromLedger"] =
      (input) =>
        Effect.gen(function* () {
          const ledger = yield* entries({
            taskId: input.attemptRef.taskId,
          })
          const exactEntries = ledger.filter((entry) => {
            if (
              entry.subject.kind !== "attempt" ||
              entry.subject.taskId !== input.attemptRef.taskId ||
              entry.subject.attemptId !== input.attemptRef.attemptId ||
              entry.subject.resourceGrantId !== input.grant.grantId
            ) {
              return false
            }
            return (
              canonicalJson(entry.metadata?.attemptRef) ===
              canonicalJson(input.attemptRef)
            )
          })
          const dimensions = new Map<
            AttemptResourceDimension,
            {
              reserved: number
              spent: number
              released: number
            }
          >()
          for (const entry of exactEntries) {
            const dimension = attemptResourceDimensionForMeter(entry.meter)
            if (!dimension || entry.dimension !== dimension) {
              return yield* Effect.fail(
                taskShellError({
                  message:
                    "Invocation resource ledger entry is not bound to one registered authority dimension.",
                  module: "task.resource-meter",
                  cause: {
                    entryId: entry.entryId,
                    meter: entry.meter,
                    dimension: entry.dimension,
                  },
                }),
              )
            }
            const current = dimensions.get(dimension) ?? {
              reserved: 0,
              spent: 0,
              released: 0,
            }
            if (entry.operation === "reserve") {
              current.reserved += entry.amount
            } else if (entry.operation === "spend") {
              current.spent += entry.amount
            } else if (entry.operation === "refund") {
              current.released += Math.abs(entry.amount)
            }
            dimensions.set(dimension, current)
          }
          const reconciliationEntries = [...dimensions.entries()].map(
            ([dimension, totals]) => {
              // A direct spend is an atomic reservation+debit. A retained
              // reserve is consumed when the Attempt reaches reconciliation;
              // exact refunds remain releases against their cited reserve.
              const reserved = totals.reserved + totals.spent
              const released = totals.released
              const debited = totals.spent + totals.reserved - released
              return {
                dimension,
                reserved,
                debited,
                released,
                observed: debited,
              }
            },
          )
          return yield* reconcileAttempt({
            grant: input.grant,
            attemptRef: input.attemptRef,
            entries: reconciliationEntries,
            reservationRefs: exactEntries
              .filter((entry) => entry.operation === "reserve")
              .map((entry) => entry.entryId),
            debitRefs: exactEntries
              .filter((entry) => entry.operation === "spend")
              .map((entry) => entry.entryId),
            evidenceRefs: input.evidenceRefs ?? [],
            reconciledAt: exactEntries.reduce(
              (latest, entry) =>
                entry.createdAt > latest ? entry.createdAt : latest,
              input.grant.issuedAt,
            ),
          })
        })

    const releaseAttemptReservations: ResourceMeterServiceApi["releaseAttemptReservations"] =
      (input) =>
        Effect.gen(function* () {
          const ledger = yield* entries({ taskId: input.attemptRef.taskId })
          const exactEntries = ledger.filter(
            (entry) =>
              entry.subject.kind === "attempt" &&
              entry.subject.taskId === input.attemptRef.taskId &&
              entry.subject.attemptId === input.attemptRef.attemptId &&
              entry.subject.resourceGrantId === input.grant.grantId &&
              canonicalJson(entry.metadata?.attemptRef) ===
                canonicalJson(input.attemptRef),
          )
          const releasable = exactEntries.filter(
            (entry) =>
              entry.operation === "reserve" &&
              entry.metadata?.releaseAtAttemptSettlement === true,
          )
          for (const reservation of releasable) {
            const dimension = attemptResourceDimensionForMeter(
              reservation.meter,
            )
            if (!dimension || dimension !== reservation.dimension) {
              return yield* Effect.fail(
                taskShellError({
                  message:
                    "Invocation resource release found a reservation outside its registered authority dimension.",
                  module: "task.resource-meter",
                  cause: { reservationRef: reservation.entryId },
                }),
              )
            }
            const released = exactEntries
              .filter(
                (entry) =>
                  entry.operation === "refund" &&
                  entry.reservationRef === reservation.entryId,
              )
              .reduce((total, entry) => total + Math.abs(entry.amount), 0)
            const remaining = reservation.amount - released
            if (remaining <= 0) continue
            yield* recordAttempt({
              debitId: `${input.attemptRef.attemptId}:terminal-release:${reservation.entryId}`,
              grant: input.grant,
              attemptRef: input.attemptRef,
              dimension,
              meter: reservation.meter,
              amount: remaining,
              operation: "refund",
              reservationRef: reservation.entryId,
              metadata: { releaseAtAttemptSettlement: true },
            })
          }
          const releasedLedger = yield* entries({
            taskId: input.attemptRef.taskId,
          })
          const reservationIds = new Set(
            releasable.map((entry) => entry.entryId),
          )
          const refunds = releasedLedger.filter(
            (entry) =>
              entry.subject.kind === "attempt" &&
              entry.subject.taskId === input.attemptRef.taskId &&
              entry.subject.attemptId === input.attemptRef.attemptId &&
              entry.subject.resourceGrantId === input.grant.grantId &&
              entry.operation === "refund" &&
              entry.reservationRef !== undefined &&
              reservationIds.has(entry.reservationRef) &&
              canonicalJson(entry.metadata?.attemptRef) ===
                canonicalJson(input.attemptRef),
          )
          return {
            status: "released" as const,
            resourceReleaseRef: `invocation-resource-release:${input.attemptRef.attemptId}`,
            reservationRefs: [...reservationIds].sort(),
            refundRefs: refunds.map((entry) => entry.entryId).sort(),
          }
        })

    const recordRaw = (input: {
      readonly debitId: string
      readonly subject: ResourceSubject
      readonly meter: string
      readonly amount: number
      readonly limit: number | null
      readonly operation: "reserve" | "spend" | "refund"
      readonly reservationRef?: string
      readonly metadata?: ResourceMeterMetadata
    }) => {
      if (
        input.subject.kind === "attempt" ||
        RESERVED_ATTEMPT_METERS.has(input.meter)
      ) {
        return Effect.fail(
          taskShellError({
            message:
              "Raw resource operations cannot use Attempt subjects or reserved canonical meter labels.",
            module: "task.resource-meter",
            cause: { subject: input.subject, meter: input.meter },
          }),
        )
      }
      const resourceRootKey = rawResourceRootKey(input.subject)
      return record({
        ...input,
        dimension: `meter:${input.meter}`,
        authorityKey: rawAuthorityKey({
          subject: input.subject,
          meter: input.meter,
        }),
        resourceRootKey,
      })
    }

    return ResourceMeterService.of({
      reserve: (input) => recordRaw({ ...input, operation: "reserve" }),
      spend: (input) => recordRaw({ ...input, operation: "spend" }),
      refund: (input) => recordRaw({ ...input, operation: "refund" }),
      used,
      usedAttempt,
      entries,
      reserveAttempt: (input) =>
        recordAttempt({ ...input, operation: "reserve" }),
      spendAttempt: (input) => recordAttempt({ ...input, operation: "spend" }),
      refundAttempt: (input) =>
        recordAttempt({ ...input, operation: "refund" }),
      reconcileAttempt,
      releaseAttemptReservations,
      reconcileAttemptFromLedger,
    })
  }),
)

export const resourceMeterServiceLayer = resourceMeterServiceLayerBase
