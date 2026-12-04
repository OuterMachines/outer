import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  SqliteReadOnlyTransaction,
  SqliteReadOnlyWork,
  SqliteReadSnapshot,
  SqliteReadSnapshotMutationError,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  Cause,
  Data,
  Effect,
  Context as EffectContext,
  Exit,
  Option,
} from "effect"
import { isSqlError } from "effect/sql/SqlError"
import { writeClockOf } from "#outer/database/write-clock"

export class SqliteTransactionDatabaseRequiredDefect extends Data.TaggedError(
  "SqliteTransactionDatabaseRequiredDefect",
)<{
  readonly message: string
}> {}

export class SqliteTransactionConnectionMismatchDefect extends Data.TaggedError(
  "SqliteTransactionConnectionMismatchDefect",
)<{
  readonly databasePath: string
  readonly message: string
}> {}

class SqliteTransactionBodyFailure<E> extends Data.TaggedError(
  "SqliteTransactionBodyFailure",
)<{
  readonly error: E
}> {
  constructor(error: E) {
    super({ error })
  }
}

export type SqliteTransactionBatchMetrics = {
  enqueued: number
  flushed: number
}

export type SqliteTransactionState = {
  readonly readOnly?: boolean
  openedAt?: number
  readonly database: object
  readonly databasePath: string
  batches: EffectContext.Context<never>
  readonly flushers: Map<string, () => Effect.Effect<void>>
  readonly metrics: Map<string, SqliteTransactionBatchMetrics>
  readonly afterCommit: Map<string, () => Effect.Effect<void>>
  afterAllCommitHooks: (() => Effect.Effect<void>) | undefined
  readonly afterRollback: Map<string, () => Effect.Effect<void>>
  ended: boolean
}

type SqliteTransactionSummary = {
  readonly batches: ReadonlyArray<
    SqliteTransactionBatchMetrics & {
      readonly key: string
    }
  >
}

type SqliteTransactionObserver = {
  readonly onBegin?: () => Effect.Effect<void>
  readonly onCommit?: (summary: SqliteTransactionSummary) => Effect.Effect<void>
  readonly onRollback?: (
    summary: SqliteTransactionSummary,
  ) => Effect.Effect<void>
}

const SqliteTransactionMarker = EffectContext.Reference<
  Option.Option<SqliteTransactionState>
>("@outer/distro/SqliteTransactionContext", {
  defaultValue: () => Option.none(),
})

export const SqliteTransactionContext = Effect.map(
  SqliteTransactionMarker,
  Option.filter((state: SqliteTransactionState) => !state.ended),
)

export function withoutSqliteTransaction<Services>(
  context: EffectContext.Context<Services>,
  database: SqliteGatewayDatabaseService,
) {
  const kept = new Map(context.mapUnsafe)
  kept.delete(SqliteTransactionMarker.key)
  kept.delete(database.client.transactionService.key)
  return EffectContext.makeUnsafe<Services>(kept)
}

const OutsideSqliteTransactionMarker = EffectContext.Reference<
  Option.Option<SqliteTransactionState>
>("@outer/distro/OutsideSqliteTransactionContext", {
  defaultValue: () => Option.none(),
})

export const SqliteTransactionStillOpenOutside = Effect.map(
  OutsideSqliteTransactionMarker,
  Option.filter((state: SqliteTransactionState) => !state.ended),
)

export function outsideSqliteTransaction<A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  return Effect.flatMap(SqliteTransactionMarker, (current) => {
    const outside = effect.pipe(
      Effect.provideService(SqliteTransactionMarker, Option.none()),
    )
    return Option.isSome(current)
      ? outside.pipe(
          Effect.provideService(OutsideSqliteTransactionMarker, current),
        )
      : outside
  })
}

const SqliteTransactionObserverContext = EffectContext.Reference<
  Option.Option<SqliteTransactionObserver>
>("@outer/distro/SqliteTransactionObserverContext", {
  defaultValue: () => Option.none(),
})

const rootTransactionPermits = makeKeyedPermits()

function makeSqliteTransactionState(
  database: SqliteGatewayDatabaseService,
): SqliteTransactionState {
  return {
    database: database.db,
    databasePath: database.path,
    batches: EffectContext.empty(),
    flushers: new Map(),
    metrics: new Map(),
    afterCommit: new Map(),
    afterAllCommitHooks: undefined,
    afterRollback: new Map(),
    ended: false,
  }
}

/**
 * Runs an observer effect immediately outside a transaction and defers it until
 * the exact shared SQLite transaction commits otherwise. Stable keys coalesce
 * duplicate projections within one transaction. Deferred failures happen
 * after commit and therefore cannot manufacture a rollback notification.
 */
export function afterSqliteTransactionCommit<E>(
  effect: Effect.Effect<void, E>,
  database: SqliteGatewayDatabaseService,
  key: string,
): Effect.Effect<void, E> {
  return registerAfterCommit(effect, database, key, "after")
}

export class SqliteTransactionFinalHookTakenDefect extends Data.TaggedError(
  "SqliteTransactionFinalHookTakenDefect",
)<{
  readonly message: string
}> {}

export function afterAllSqliteTransactionCommitHooks<E>(
  effect: Effect.Effect<void, E>,
  database: SqliteGatewayDatabaseService,
): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    if (Option.isNone(active) || active.value.readOnly === true)
      return yield* effect
    if (active.value.database === database.db) {
      if (active.value.afterAllCommitHooks !== undefined)
        return yield* Effect.die(
          new SqliteTransactionFinalHookTakenDefect({
            message:
              "A SQLite transaction runs one effect after all its commit hooks, and it is taken.",
          }),
        )
      active.value.afterAllCommitHooks = () => effect.pipe(Effect.orDie)
      return yield* Effect.void
    }
    if (active.value.databasePath === database.path)
      return yield* Effect.die(
        new SqliteTransactionConnectionMismatchDefect({
          databasePath: database.path,
          message:
            "An after-commit observer cannot switch connections for the active database file.",
        }),
      )
    return yield* effect
  })
}

export function beforeOtherSqliteCommitHooks<E>(
  effect: Effect.Effect<void, E>,
  database: SqliteGatewayDatabaseService,
  key: string,
): Effect.Effect<void, E> {
  return registerAfterCommit(effect, database, key, "first")
}

function registerAfterCommit<E>(
  effect: Effect.Effect<void, E>,
  database: SqliteGatewayDatabaseService,
  key: string,
  place: "after" | "first",
): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    if (Option.isNone(active) || active.value.readOnly === true)
      return yield* effect
    if (active.value.database === database.db) {
      const hooks = active.value.afterCommit
      const later = place === "first" ? [...hooks] : []
      if (place === "first") hooks.clear()
      hooks.set(key, () => effect.pipe(Effect.orDie))
      for (const [laterKey, run] of later)
        if (laterKey !== key) hooks.set(laterKey, run)
      return yield* Effect.void
    }
    if (active.value.databasePath === database.path) {
      return yield* Effect.die(
        new SqliteTransactionConnectionMismatchDefect({
          databasePath: database.path,
          message:
            "An after-commit observer cannot switch connections for the active database file.",
        }),
      )
    }
    return yield* effect
  })
}

export function afterSqliteTransactionRollback<E>(
  effect: Effect.Effect<void, E>,
  database: SqliteGatewayDatabaseService,
  key: string,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    if (Option.isNone(active))
      return yield* Effect.die(
        new SqliteTransactionDatabaseRequiredDefect({
          message: "Rollback cleanup requires an active SQLite transaction.",
        }),
      )
    if (active.value.database !== database.db)
      return yield* Effect.die(
        new SqliteTransactionConnectionMismatchDefect({
          databasePath: database.path,
          message:
            "Rollback cleanup must use the active transaction connection.",
        }),
      )
    if (active.value.readOnly)
      return yield* Effect.die(
        new SqliteReadSnapshotMutationError({
          message: "Rollback cleanup cannot join a read snapshot.",
        }),
      )
    active.value.afterRollback.set(key, () => effect.pipe(Effect.orDie))
    return yield* Effect.void
  })
}

function runSqliteRollbackCleanup(state: SqliteTransactionState) {
  return Effect.gen(function* () {
    const exits = yield* Effect.forEach(
      state.afterRollback.values(),
      (run) => Effect.exit(run()),
      { concurrency: 1 },
    )
    const failures = exits.filter(Exit.isFailure)
    const first = failures[0]
    if (first)
      return yield* Effect.failCause(
        failures
          .slice(1)
          .reduce(
            (cause, failure) => Cause.combine(cause, failure.cause),
            first.cause,
          ),
      )
    return yield* Effect.void
  })
}

export function sqliteTransactionBatch<I, A>(
  state: SqliteTransactionState,
  key: EffectContext.Key<I, Map<string, A>>,
): Effect.Effect<Map<string, A>> {
  return Effect.sync(() => {
    const existing = EffectContext.getOption(state.batches, key)
    if (Option.isSome(existing)) return existing.value
    const batch = new Map<string, A>()
    state.batches = EffectContext.add(state.batches, key, batch)
    return batch
  })
}

export function registerSqliteTransactionFlusher(
  state: SqliteTransactionState,
  key: string,
  flush: () => Effect.Effect<void>,
) {
  state.flushers.set(key, flush)
}

export function recordSqliteTransactionBatchEnqueue(
  state: SqliteTransactionState,
  key: string,
) {
  const current = state.metrics.get(key) ?? { enqueued: 0, flushed: 0 }
  state.metrics.set(key, { ...current, enqueued: current.enqueued + 1 })
}

export function recordSqliteTransactionBatchFlush(
  state: SqliteTransactionState,
  key: string,
  count: number,
) {
  const current = state.metrics.get(key) ?? { enqueued: 0, flushed: 0 }
  state.metrics.set(key, { ...current, flushed: current.flushed + count })
}

function sqliteTransactionSummary(
  state: SqliteTransactionState,
): SqliteTransactionSummary {
  return {
    batches: [...state.metrics.entries()].map(([key, metrics]) => ({
      key,
      ...metrics,
    })),
  }
}

const flushesUnderway = new WeakMap<SqliteTransactionState, Set<string>>()

function flushNotYetStarted(
  state: SqliteTransactionState,
  started: Set<string>,
): Effect.Effect<void> {
  return Effect.suspend(() => {
    const next = [...state.flushers].find(([key]) => !started.has(key))
    if (next === undefined) return Effect.void
    started.add(next[0])
    return next[1]().pipe(Effect.andThen(flushNotYetStarted(state, started)))
  })
}

export function flushSqliteTransactionBatches() {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    if (Option.isNone(active)) return
    const state = active.value
    const underway = flushesUnderway.get(state)
    if (underway !== undefined) {
      yield* flushNotYetStarted(state, underway)
      return
    }
    if (state.flushers.size === 0) return
    const started = new Set<string>()
    flushesUnderway.set(state, started)
    yield* flushNotYetStarted(state, started).pipe(
      Effect.ensuring(Effect.sync(() => flushesUnderway.delete(state))),
    )
    state.flushers.clear()
    state.batches = EffectContext.empty()
  })
}

/**
 * Owns the one root transaction for an exact gateway database. Repository
 * services and cross-service programs pass their captured database explicitly.
 * Nested calls join only when that exact database object is the active root's
 * database.
 */
export function withSqliteReadSnapshot<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  database: SqliteGatewayDatabaseService,
): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    const current = yield* SqliteTransactionContext
    if (Option.isSome(current) && current.value.database === database.db)
      return yield* effect
    if (Option.isSome(current) && current.value.databasePath === database.path)
      return yield* Effect.die(
        new SqliteTransactionConnectionMismatchDefect({
          databasePath: database.path,
          message:
            "A SQLite read snapshot cannot switch connections for the active database file.",
        }),
      )
    const state = {
      ...makeSqliteTransactionState(database),
      readOnly: true,
      openedAt: writeClockOf(database).generation,
    }
    return yield* database.db
      .transaction(
        () =>
          Effect.suspend(() => {
            state.openedAt = writeClockOf(database).generation
            return effect
          }).pipe(
            Effect.mapError((error) => new SqliteTransactionBodyFailure(error)),
            Effect.provideService(SqliteTransactionMarker, Option.some(state)),
            Effect.provideService(SqliteReadOnlyTransaction, false),
          ),
        { behavior: "deferred" },
      )
      .pipe(
        Effect.provideService(SqliteReadSnapshot, true),
        Effect.provideService(SqliteReadOnlyTransaction, true),
        Effect.catchIf(isSqlError, Effect.die),
        Effect.mapError((failure) => failure.error),
        Effect.ensuring(
          Effect.sync(() => {
            state.ended = true
          }),
        ),
      )
  })
}

export function asReadOnlySqliteWork<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return effect.pipe(Effect.provideService(SqliteReadOnlyWork, true))
}

export function asWriterSqliteWork<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return effect.pipe(Effect.provideService(SqliteReadOnlyWork, false))
}

type SqliteTransactionHold = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>

export function withSqliteTransaction<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  database: SqliteGatewayDatabaseService | undefined,
  holdingOnlyTheCommit: SqliteTransactionHold = (commit) => commit,
): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    if (!database) {
      return yield* Effect.die(
        new SqliteTransactionDatabaseRequiredDefect({
          message:
            "withSqliteTransaction requires the exact gateway database service.",
        }),
      )
    }
    const current = yield* SqliteTransactionContext
    if (Option.isSome(current) && current.value.database === database.db) {
      if (current.value.readOnly)
        return yield* Effect.die(
          new SqliteReadSnapshotMutationError({
            message: "A SQLite write transaction cannot join a read snapshot.",
          }),
        )
      return yield* holdingOnlyTheCommit(effect)
    }
    if (
      Option.isSome(current) &&
      current.value.databasePath === database.path
    ) {
      return yield* Effect.die(
        new SqliteTransactionConnectionMismatchDefect({
          databasePath: database.path,
          message:
            "A nested SQLite transaction cannot switch connections for the active database file.",
        }),
      )
    }

    const transactionState = makeSqliteTransactionState(database)
    const observer = yield* SqliteTransactionObserverContext
    let began = false
    const value = yield* holdingOnlyTheCommit(
      rootTransactionPermits.withPermit(
        database.path,
        Effect.gen(function* () {
          return yield* database.db
            .transaction(
              () =>
                Effect.gen(function* () {
                  began = true
                  if (Option.isSome(observer) && observer.value.onBegin) {
                    yield* observer.value.onBegin()
                  }
                  const value = yield* effect.pipe(
                    Effect.mapError(
                      (error) => new SqliteTransactionBodyFailure(error),
                    ),
                  )
                  yield* flushSqliteTransactionBatches()
                  return value
                }).pipe(
                  Effect.provideService(
                    SqliteTransactionMarker,
                    Option.some(transactionState),
                  ),
                ),
              { behavior: "immediate" },
            )
            .pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  transactionState.ended = true
                }),
              ),
              Effect.catchIf(isSqlError, Effect.die),
              Effect.mapError((failure) => failure.error),
              Effect.onExit((exit) => {
                if (exit._tag === "Success" || !began) {
                  return Effect.void
                }
                return runSqliteRollbackCleanup(transactionState).pipe(
                  Effect.ensuring(
                    Option.isSome(observer) && observer.value.onRollback
                      ? Effect.exit(
                          observer.value.onRollback(
                            sqliteTransactionSummary(transactionState),
                          ),
                        ).pipe(Effect.asVoid)
                      : Effect.void,
                  ),
                )
              }),
            )
        }),
      ),
    )
    // Once SQLite has committed, every registered local publication is part of
    // that durable transition. Mask fiber interruption until the bounded hooks
    // and commit observer have run so a caller cancellation cannot strand
    // committed state between persistence and its live coordinator projection.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const hookExits = yield* Effect.forEach(
          transactionState.afterCommit.values(),
          (run) => Effect.exit(run()),
          { concurrency: 1 },
        )
        const exits = [...hookExits]
        const afterAll = transactionState.afterAllCommitHooks
        if (afterAll !== undefined) exits.push(yield* Effect.exit(afterAll()))
        if (Option.isSome(observer) && observer.value.onCommit) {
          exits.push(
            yield* Effect.exit(
              observer.value.onCommit(
                sqliteTransactionSummary(transactionState),
              ),
            ),
          )
        }
        const failures = exits.filter(Exit.isFailure)
        const firstFailure = failures[0]
        if (firstFailure) {
          const combined = failures
            .slice(1)
            .reduce(
              (cause, failure) => Cause.combine(cause, failure.cause),
              firstFailure.cause,
            )
          yield* Effect.failCause(combined)
        }
      }),
    )
    return value
  })
}
