import { DISK_FULL_DETAIL, diskIsFull } from "#outer/database/disk-full"
import {
  type LoadedPlugin,
  LoadedPluginsListeners,
  LoadedPluginsSnapshot,
} from "#outer/plugins/loaded-plugins-service"
import {
  GatewayRecordSchema,
  type GatewayRecord,
} from "@outer/gate/contracts/common"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  RESOURCE_ACCOUNTING_SCHEMA_VERSION,
  type ResourceMeterCostRollup,
  ResourceMeterDebit,
  ResourceMeterRollup,
  type ResourceMeterRollupScope,
  ResourceMeterService,
  type ResourceMeterTotals,
  type ResourceUsageProjectionRequest,
} from "@outer/services/resource-accounting"
import { decodeUnknownEffectWithVersionGuard } from "@outer/utils/schema-version"
import { and, asc, eq, gte, lt, sql } from "drizzle-orm"
import type { SQL } from "drizzle-orm/sql/sql"
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schema,
  Semaphore,
} from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
} from "#outer/database/sqlite-transaction"
import { Journal } from "#outer/journal/journal-service"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { commitUsageDebitEntry } from "#outer/task/resources/usage-debit-entry"
import type { RootUsageMetadata } from "#outer/roots/authority-query-service"
import type { AttemptUsageMetrics } from "#outer/task/persistence/task-attempts"
import { type RootQueryApi, TaskService } from "#outer/roots/service"
import {
  type TaskQueryApi,
  TaskQueryService,
  type TaskUsageMetadata,
} from "#outer/task/queries/service"
import {
  type OuterResourceDebitRow,
  outerResourceDebits,
  resourceMeterAttributionRollup,
  resourceMeterDebitFromRow,
  resourceMeterDebitToRow,
} from "#outer/task/resources/resource-debits"
import {
  assertResourcePricingTables,
  costResourceMeterDebits,
} from "#outer/runtime/services/resource-costing"
import { importInstalledPriceTables } from "#outer/runtime/services/resource-pricing-config"
import {
  buildUsageProjection,
  type UsageProjectionAttemptMetrics,
  type UsageProjectionModelIdentity,
  UsageProjectionRequestError,
  type UsageProjectionRootMetadata,
  type UsageProjectionTaskMetadata,
} from "#outer/runtime/services/usage-projection"

const decodeDebit = decodeUnknownEffectWithVersionGuard({
  schemaName: "ResourceMeterDebit",
  supportedVersion: RESOURCE_ACCOUNTING_SCHEMA_VERSION,
  schema: ResourceMeterDebit,
})
const decodeRollup = decodeUnknownEffectWithVersionGuard({
  schemaName: "ResourceMeterRollup",
  supportedVersion: RESOURCE_ACCOUNTING_SCHEMA_VERSION,
  schema: ResourceMeterRollup,
})
type ResourceMeterTotalsType = Schema.Schema.Type<typeof ResourceMeterTotals>

const ResourceMeterErrorSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  details: Schema.optional(GatewayRecordSchema),
})

function resourceMeterError(input: {
  readonly code: string
  readonly message: string
  readonly details?: GatewayRecord
}) {
  return {
    code: input.code,
    message: input.message,
    ...(input.details ? { details: input.details } : {}),
  }
}

function whereAll(conditions: ReadonlyArray<SQL | undefined>) {
  const filtered = conditions.filter(
    (condition): condition is SQL => condition !== undefined,
  )
  if (filtered.length === 0) return undefined
  if (filtered.length === 1) return filtered[0]
  return and(...filtered)
}

function rollupWhere(scope: ResourceMeterRollupScope) {
  return whereAll([
    scope.personId
      ? eq(outerResourceDebits.personId, scope.personId)
      : undefined,
    scope.spaceId ? eq(outerResourceDebits.spaceId, scope.spaceId) : undefined,
    scope.threadId
      ? eq(outerResourceDebits.threadId, scope.threadId)
      : undefined,
    scope.runId ? eq(outerResourceDebits.runId, scope.runId) : undefined,
    scope.rootId ? eq(outerResourceDebits.rootId, scope.rootId) : undefined,
    scope.taskId ? eq(outerResourceDebits.taskId, scope.taskId) : undefined,
    scope.attemptId
      ? eq(outerResourceDebits.attemptId, scope.attemptId)
      : undefined,
    scope.orchestrationRunId
      ? eq(outerResourceDebits.orchestrationRunId, scope.orchestrationRunId)
      : undefined,
    scope.computerId
      ? eq(outerResourceDebits.computerId, scope.computerId)
      : undefined,
    scope.occurredAtFrom
      ? gte(outerResourceDebits.occurredAt, scope.occurredAtFrom)
      : undefined,
    scope.occurredAtBefore
      ? lt(outerResourceDebits.occurredAt, scope.occurredAtBefore)
      : undefined,
  ])
}

function totalsFromDebitRows(
  rows: ReadonlyArray<OuterResourceDebitRow>,
): ResourceMeterTotalsType {
  let tokens = 0
  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let freshTokens = 0
  let reusedTokens = 0
  let cacheWriteTokens = 0
  let engineTokens = 0
  let wallClockMs = 0
  let childRuns = 0
  let iterations = 0
  for (const row of rows) {
    tokens += row.tokens ?? 0
    inputTokens += row.inputTokens ?? 0
    outputTokens += row.outputTokens ?? 0
    reasoningTokens += row.reasoningTokens ?? 0
    freshTokens += row.freshTokens ?? 0
    reusedTokens += row.reusedTokens ?? 0
    cacheWriteTokens += row.cacheWriteTokens ?? 0
    engineTokens += row.engineTokens ?? 0
    wallClockMs += row.wallClockMs ?? 0
    childRuns += row.childRuns ?? 0
    iterations += row.iterations ?? 0
  }
  return {
    debits: rows.length,
    tokens,
    inputTokens,
    outputTokens,
    reasoningTokens,
    freshTokens,
    reusedTokens,
    cacheWriteTokens,
    engineTokens,
    wallClockMs,
    childRuns,
    iterations,
  }
}

function assertResourceDebitTables(db: SqliteGatewayDatabaseService["db"]) {
  return Effect.gen(function* () {
    const rows = yield* db.all<{ name: string }>(sql`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name = ${"outer_resource_debits"}
    `)
    if (rows.length === 0) {
      return yield* Effect.fail(
        new Error(
          "Resource meter debit table is missing; declare the current product schema before using ResourceMeterService.",
        ),
      )
    }
    return yield* Effect.void
  })
}

function optionalText(value: string | null | undefined) {
  const trimmed = typeof value === "string" ? value.trim() : ""
  return trimmed ? trimmed : undefined
}

function readTaskMetadataFromRows(rows: ReadonlyArray<TaskUsageMetadata>) {
  const metadata = new Map<string, UsageProjectionTaskMetadata>()
  for (const task of rows) {
    metadata.set(task.taskId, {
      rootId: task.rootId,
      ...(optionalText(task.title) ? { taskTitle: task.title } : {}),
      taskStatus: task.status,
    })
  }
  return metadata
}

function enrichTaskRootMetadata(input: {
  readonly task: Map<string, UsageProjectionTaskMetadata>
  readonly taskTrees: ReadonlyMap<string, UsageProjectionRootMetadata>
}) {
  for (const [taskId, metadata] of input.task) {
    const taskTree = metadata.rootId
      ? input.taskTrees.get(metadata.rootId)
      : undefined
    if (!taskTree) continue
    input.task.set(taskId, { ...metadata, ...taskTree })
  }
  return input.task
}

function readAttemptMetricsFromRows(rows: ReadonlyArray<AttemptUsageMetrics>) {
  const metrics = new Map<string, UsageProjectionAttemptMetrics>()
  for (const attempt of rows) {
    metrics.set(attempt.attemptId, {
      taskId: attempt.taskId,
      label: attempt.label,
      status: attempt.status,
      toolCalls: { ...attempt.toolCalls },
      durationMs: attempt.durationMs,
      startedAt: attempt.startedAt,
      completedAt: attempt.completedAt,
    })
  }
  return metrics
}

function readRootMetadataFromRows(rows: ReadonlyArray<RootUsageMetadata>) {
  const metadata = new Map<string, UsageProjectionRootMetadata>()
  for (const root of rows) {
    metadata.set(root.rootId, {
      ...(optionalText(root.rootTitle) ? { rootTitle: root.rootTitle } : {}),
      rootStatus: root.rootStatus,
    })
  }
  return metadata
}

function assertResourceMeterTables(db: SqliteGatewayDatabaseService["db"]) {
  return Effect.gen(function* () {
    yield* assertResourceDebitTables(db)
    yield* assertResourcePricingTables(db)
  })
}

/**
 * Joins the Usage projection onto a rollup that has already been read.
 *
 * It runs off the same `debitRows` and `cost` the rollup computed, so the
 * summary, the buckets and the rows are three counts of one row set and cannot
 * disagree with the totals beside them. The only extra reads are the two bounded
 * metadata lookups.
 */
function buildRollupProjection(input: {
  readonly db: SqliteGatewayDatabaseService["db"]
  readonly taskQueries?: TaskQueryApi
  readonly rootQueries?: RootQueryApi
  readonly rows: ReadonlyArray<OuterResourceDebitRow>
  readonly debits: ReadonlyArray<Schema.Schema.Type<typeof ResourceMeterDebit>>
  readonly cost: Schema.Schema.Type<typeof ResourceMeterCostRollup>
  readonly scope: ResourceMeterRollupScope
  readonly request: ResourceUsageProjectionRequest
}) {
  return Effect.gen(function* () {
    const identities = new Map<string, UsageProjectionModelIdentity>()
    for (const priced of input.cost.pricedDebits)
      identities.set(priced.debitId, {
        providerId: priced.providerId,
        modelId: priced.modelId,
      })
    for (const unpriced of input.cost.unpricedDebits)
      if (unpriced.providerId !== undefined && unpriced.modelId !== undefined)
        identities.set(unpriced.debitId, {
          providerId: unpriced.providerId,
          modelId: unpriced.modelId,
        })
    const groupKey = input.request.groupKey ?? "task"
    const taskIds =
      groupKey === "task"
        ? [
            ...new Set(
              input.rows.flatMap((row) => (row.taskId ? [row.taskId] : [])),
            ),
          ]
        : []
    const rootIds =
      groupKey === "root"
        ? [
            ...new Set(
              input.rows.flatMap((row) => (row.rootId ? [row.rootId] : [])),
            ),
          ]
        : []
    // Every facet's rows count invocations, so the tool and duration join is
    // read once for the window rather than being made a privilege of the Task
    // key. The id set is the window's distinct invocations, read in bounded
    // batches — never one lookup per row.
    const attemptIds = [
      ...new Set(
        input.rows.flatMap((row) => (row.attemptId ? [row.attemptId] : [])),
      ),
    ]
    const taskRows =
      taskIds.length > 0 && input.taskQueries
        ? yield* input.taskQueries.listTaskUsageMetadata(taskIds)
        : []
    const neededRootIds = [
      ...new Set([...rootIds, ...taskRows.map((entry) => entry.rootId)]),
    ]
    const rootRows =
      neededRootIds.length > 0 && input.rootQueries
        ? yield* input.rootQueries.listRootUsageMetadata(neededRootIds)
        : []
    const attemptRows =
      attemptIds.length > 0 && input.taskQueries
        ? yield* input.taskQueries.listAttemptUsageMetrics(attemptIds)
        : []
    const taskTrees = readRootMetadataFromRows(rootRows)
    const task = enrichTaskRootMetadata({
      task: readTaskMetadataFromRows(taskRows),
      taskTrees,
    })
    const attemptMetrics = readAttemptMetricsFromRows(attemptRows)
    return yield* Effect.try({
      try: () =>
        buildUsageProjection({
          rows: input.rows,
          cost: input.cost,
          identities,
          task,
          taskTrees,
          attemptMetrics,
          request: {
            ...input.request,
            occurredAtFrom:
              input.scope.occurredAtFrom ?? input.request.occurredAtFrom,
            occurredAtBefore:
              input.scope.occurredAtBefore ?? input.request.occurredAtBefore,
          },
        }),
      catch: (error) =>
        resourceMeterError({
          code:
            error instanceof UsageProjectionRequestError
              ? "resource_meter_projection_request_invalid"
              : "resource_meter_rollup_invalid",
          message:
            error instanceof UsageProjectionRequestError
              ? error.message
              : "Unable to project resource usage.",
          details: { error: String(error) },
        }),
    })
  })
}

export const outerResourceMeterLayer = Layer.effect(
  ResourceMeterService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const db = database.db
    const taskQueries = yield* Effect.serviceOption(TaskQueryService)
    const rootQueries = yield* Effect.serviceOption(TaskService)
    const plugins = yield* Effect.serviceOption(LoadedPluginsSnapshot)
    const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem)
    const path = yield* Effect.serviceOption(Path.Path)
    const listeners = yield* Effect.serviceOption(LoadedPluginsListeners)
    const journal = yield* Effect.serviceOption(Journal)
    const spaceRepository = yield* Effect.serviceOption(SpaceRepository)
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    const runOutsideCommits = Effect.runForkWith(yield* Effect.context())
    const replicate = (debit: Schema.Schema.Type<typeof ResourceMeterDebit>) =>
      Effect.gen(function* () {
        const spaceId = debit.subject.spaceId
        if (
          spaceId === undefined ||
          Option.isNone(journal) ||
          Option.isNone(spaceRepository) ||
          Option.isNone(pairings) ||
          (yield* pairings.value.listActivePairedComputers()).length === 0
        )
          return
        yield* commitUsageDebitEntry(debit, spaceId).pipe(
          Effect.provideService(Journal, journal.value),
          Effect.provideService(SpaceRepository, spaceRepository.value),
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A usage debit could not be recorded for the person's other computers.",
                { debitId: debit.debitId, cause },
              ),
        ),
      )
    const startedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    let tableAsserted = false
    let imported = false
    const importedTables = new Set<string>()
    const importing = yield* Semaphore.make(1)
    let priceTables:
      | {
          readonly plugins: ReadonlyArray<LoadedPlugin>
          readonly ready: Deferred.Deferred<boolean>
          readonly work: Fiber.Fiber<boolean>
        }
      | undefined
    const importPriceTables = (installed: ReadonlyArray<LoadedPlugin>) =>
      Effect.gen(function* () {
        if (Option.isNone(fileSystem) || Option.isNone(path)) return
        const started = yield* Clock.currentTimeMillis
        const result = yield* importInstalledPriceTables({
          db,
          plugins: installed,
          observedAt: imported ? new Date(started).toISOString() : startedAt,
          known: importedTables,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem.value),
          Effect.provideService(Path.Path, path.value),
        )
        imported = true
        yield* Effect.annotateCurrentSpan({
          imported: result.imported,
          alreadyHeld: result.held,
        })
        if (result.imported === 0) return
        yield* Effect.logInfo("Price tables were imported").pipe(
          Effect.annotateLogs({
            imported: result.imported,
            alreadyHeld: result.held,
            milliseconds: (yield* Clock.currentTimeMillis) - started,
          }),
        )
      }).pipe(
        importing.withPermits(1),
        Effect.withSpan("resource-meter.price-tables.import"),
      )
    const priceTablesFor = (installed: ReadonlyArray<LoadedPlugin>) => {
      if (priceTables?.plugins === installed) return priceTables.ready
      const ready = Deferred.makeUnsafe<boolean>()
      const work = runOutsideCommits(
        Effect.yieldNow.pipe(
          Effect.andThen(importPriceTables(installed)),
          Effect.matchCauseEffect({
            onFailure: (cause) =>
              Effect.logWarning("Price tables were not imported", cause).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    if (priceTables?.ready === ready) priceTables = undefined
                  }),
                ),
                Effect.andThen(Deferred.succeed(ready, false)),
              ),
            onSuccess: () => Deferred.succeed(ready, true),
          }),
        ),
      )
      priceTables = { plugins: installed, ready, work }
      return ready
    }
    yield* Effect.addFinalizer(() =>
      priceTables === undefined
        ? Effect.void
        : Fiber.interrupt(priceTables.work),
    )
    const installedPlugins = Option.isSome(plugins)
      ? Ref.get(plugins.value)
      : Effect.succeed<ReadonlyArray<LoadedPlugin>>([])
    if (Option.isSome(listeners))
      yield* listeners.value.add((installed) =>
        Effect.sync(() => {
          priceTablesFor(installed)
        }),
      )
    priceTablesFor(yield* installedPlugins)
    const ensureTables = Effect.gen(function* () {
      if (!tableAsserted) {
        yield* assertResourceMeterTables(db)
        tableAsserted = true
      }
      const ready = priceTablesFor(yield* installedPlugins)
      if (Deferred.isDoneUnsafe(ready)) return
      if (Option.isSome(yield* SqliteTransactionContext)) return
      yield* Deferred.await(ready).pipe(
        Effect.withSpan("resource-meter.price-tables.wait"),
      )
    })

    const readDebitRows = (scope: ResourceMeterRollupScope) =>
      Effect.gen(function* () {
        const where = rollupWhere(scope)
        const query = db.select().from(outerResourceDebits)
        const filtered = where ? query.where(where) : query
        return yield* filtered
          .orderBy(
            asc(outerResourceDebits.createdAt),
            asc(outerResourceDebits.debitId),
          )
          .all()
      })

    return ResourceMeterService.of({
      debit: (input) =>
        Effect.gen(function* () {
          const debit = yield* decodeDebit(input).pipe(
            Effect.mapError((error) =>
              resourceMeterError({
                code: "resource_meter_debit_invalid",
                message: "Invalid resource meter debit.",
                details: { error: String(error) },
              }),
            ),
          )
          yield* ensureTables
          yield* db
            .insert(outerResourceDebits)
            .values(resourceMeterDebitToRow(debit))
            .onConflictDoNothing({ target: outerResourceDebits.debitId })
          yield* afterSqliteTransactionCommit(
            Effect.sync(() => {
              runOutsideCommits(replicate(debit))
            }),
            database,
            `usage-debit:${debit.debitId}`,
          )
          return debit
        }).pipe(
          Effect.mapError((error) => {
            if (
              Schema.is(ResourceMeterErrorSchema)(error) &&
              error.code.startsWith("resource_meter_")
            )
              return error
            return resourceMeterError({
              code: "resource_meter_debit_invalid",
              message: "Invalid resource meter debit.",
              details: {
                error:
                  error instanceof Error
                    ? String(error)
                    : messageFromUnknown(error),
                ...(diskIsFull(error) ? DISK_FULL_DETAIL : {}),
              },
            })
          }),
        ),
      rollup: (input) =>
        Effect.gen(function* () {
          yield* ensureTables
          const debitRows = yield* readDebitRows(input.scope)
          const totals = totalsFromDebitRows(debitRows)
          const debitIds = debitRows.map((row) => row.debitId)
          const debits = yield* Effect.forEach(
            debitRows,
            resourceMeterDebitFromRow,
          )
          const cost = yield* costResourceMeterDebits({ db, debits })
          const projection = input.projection
            ? yield* buildRollupProjection({
                db,
                taskQueries: Option.getOrUndefined(taskQueries),
                rootQueries: Option.getOrUndefined(rootQueries),
                rows: debitRows,
                debits,
                cost,
                scope: input.scope,
                request: input.projection,
              })
            : undefined
          return yield* decodeRollup({
            schemaVersion: RESOURCE_ACCOUNTING_SCHEMA_VERSION,
            scope: input.scope,
            totals,
            debitIds,
            cost,
            attribution: resourceMeterAttributionRollup(debitRows),
            ...(projection ? { projection } : {}),
          })
        }).pipe(
          Effect.mapError((error) => {
            // A malformed projection request is the caller's mistake, not a
            // broken rollup, and the route has to be able to tell them apart to
            // answer 400 instead of 500.
            if (
              Schema.is(ResourceMeterErrorSchema)(error) &&
              error.code.startsWith("resource_meter_")
            )
              return error
            return resourceMeterError({
              code: "resource_meter_rollup_invalid",
              message: "Invalid resource meter rollup.",
              details: {
                error:
                  error instanceof Error
                    ? String(error)
                    : messageFromUnknown(error),
              },
            })
          }),
        ),
    })
  }),
)
