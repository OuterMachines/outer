import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Clock, Data, Duration, Effect, Option, PubSub, Result } from "effect"
import {
  afterAllSqliteTransactionCommitHooks,
  SqliteTransactionContext,
  SqliteTransactionStillOpenOutside,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"

export class RecordsAnnouncedBeforeCommitDefect extends Data.TaggedError(
  "RecordsAnnouncedBeforeCommitDefect",
)<{
  readonly message: string
}> {}

export type RecordsChange =
  | {
      readonly scope: "person" | "space"
      readonly id: string
      readonly subject: string | undefined
    }
  | { readonly scope: "computers" }

const SUBJECT_CHANNEL_SEPARATOR = "\u0000"

type RecordsChangeBatch = ReadonlyArray<RecordsChange>

const hubs = new WeakMap<object, PubSub.PubSub<RecordsChangeBatch>>()
const transactionBatches = new WeakMap<
  SqliteTransactionState,
  Array<RecordsChange>
>()

export type FactScopeAdmitted = {
  readonly scopeKind: string
  readonly scopeIdentityId: string
}

const factScopeHubs = new WeakMap<object, PubSub.PubSub<FactScopeAdmitted>>()

export const factScopesAdmittedHubOf = (
  database: SqliteGatewayDatabaseService,
) =>
  Effect.gen(function* () {
    const held = factScopeHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.sliding<FactScopeAdmitted>(1024)
    const raced = factScopeHubs.get(database.db)
    if (raced !== undefined) return raced
    factScopeHubs.set(database.db, hub)
    return hub
  })

export const recordsChangedHubOf = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const held = hubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<RecordsChangeBatch>()
    const raced = hubs.get(database.db)
    if (raced !== undefined) return raced
    hubs.set(database.db, hub)
    return hub
  })

const publishRecordsBatch = (
  database: SqliteGatewayDatabaseService,
  batch: RecordsChangeBatch,
) =>
  recordsChangedHubOf(database).pipe(
    Effect.flatMap((hub) => PubSub.publish(hub, batch)),
    Effect.asVoid,
  )

export const publishRecordsChanges = (
  database: SqliteGatewayDatabaseService,
  changes: RecordsChangeBatch,
) =>
  Effect.gen(function* () {
    if (changes.length === 0) return
    const active = yield* SqliteTransactionContext
    if (
      Option.isNone(active) ||
      active.value.database !== database.db ||
      active.value.readOnly
    ) {
      const stillOpen = yield* SqliteTransactionStillOpenOutside
      if (
        Option.isSome(stillOpen) &&
        stillOpen.value.database === database.db &&
        Option.isSome(
          yield* Effect.serviceOption(database.client.transactionService),
        )
      )
        yield* Effect.die(
          new RecordsAnnouncedBeforeCommitDefect({
            message:
              "Records announced inside outsideSqliteTransaction while the transaction it masks is still open would reach the app before that transaction commits.",
          }),
        )
      yield* publishRecordsBatch(database, changes)
      return
    }
    const held = transactionBatches.get(active.value)
    if (held !== undefined) {
      held.push(...changes)
      return
    }
    const batch = [...changes]
    transactionBatches.set(active.value, batch)
    yield* afterAllSqliteTransactionCommitHooks(
      publishRecordsBatch(database, batch),
      database,
    )
  })

export const recordsChangeOf = (
  scopeKind: string,
  scopeIdentityId: string,
  subject: string | undefined,
): RecordsChange | undefined => {
  const scope =
    scopeKind === "context"
      ? "person"
      : scopeKind === "space"
        ? "space"
        : undefined
  return scope === undefined ||
    scopeIdentityId === "" ||
    subject === undefined ||
    subject.includes(SUBJECT_CHANNEL_SEPARATOR)
    ? undefined
    : { scope, id: scopeIdentityId, subject }
}

export const factScopeAdmitted = (
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
) =>
  factScopesAdmittedHubOf(database).pipe(
    Effect.flatMap((hub) =>
      PubSub.publish(hub, { scopeKind, scopeIdentityId }),
    ),
    Effect.asVoid,
  )

type ShownChange = {
  readonly scope: "person" | "space"
  readonly id: string
  readonly subject: string
}

const publishShownChange = (
  database: SqliteGatewayDatabaseService,
  change: ShownChange,
) =>
  change.id === "" ? Effect.void : publishRecordsChanges(database, [change])

export const announceShownChange = (change: ShownChange) =>
  Effect.serviceOption(SqliteGatewayDatabase).pipe(
    Effect.flatMap((database) =>
      Option.isSome(database)
        ? publishShownChange(database.value, change)
        : Effect.void,
    ),
  )

export const shownChangeAnnouncer = Effect.serviceOption(
  SqliteGatewayDatabase,
).pipe(
  Effect.map(
    (held) => (change: ShownChange) =>
      Option.isSome(held)
        ? publishShownChange(held.value, change)
        : announceShownChange(change),
  ),
)

export const retryOnAdmission = <A, E, R>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly attempt: Effect.Effect<A, E, R>
  readonly while: (cause: E) => boolean
  readonly wakes: (admitted: FactScopeAdmitted) => boolean
  readonly within: Duration.Input
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* PubSub.subscribe(
        yield* factScopesAdmittedHubOf(input.database),
      )
      const until =
        (yield* Clock.currentTimeMillis) + Duration.toMillis(input.within)
      const admitted = Effect.gen(function* () {
        for (;;) {
          const change = yield* PubSub.take(changes)
          if (!input.wakes(change)) continue
          yield* PubSub.takeUpTo(changes, yield* PubSub.remaining(changes))
          return
        }
      })
      for (;;) {
        const tried = yield* Effect.result(input.attempt)
        if (Result.isSuccess(tried)) return tried.success
        const left = until - (yield* Clock.currentTimeMillis)
        if (!input.while(tried.failure) || left <= 0)
          return yield* Effect.fail(tried.failure)
        yield* admitted.pipe(Effect.timeoutOption(left))
      }
    }),
  )

export const admittedInSpace =
  (spaceId: string) => (admitted: FactScopeAdmitted) =>
    admitted.scopeKind === "space" && admitted.scopeIdentityId === spaceId
