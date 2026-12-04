import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Clock, Data, Deferred, Effect, Option } from "effect"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"

export const OWN_STREAM_CHECK_WAIT_MILLIS = 5_000
const OWN_STREAM_CATCH_UP_WAIT_MILLIS = 15_000

export class OwnStreamHeldAhead extends Data.TaggedError("OwnStreamHeldAhead")<{
  readonly message: string
  readonly key: string
  readonly sequence: number
  readonly heldThrough: number
}> {}

export class OwnSigningStoodDown extends Data.TaggedError(
  "OwnSigningStoodDown",
)<{
  readonly message: string
}> {}

type BehindStream = {
  readonly heldThrough: number
  readonly caughtUp: Deferred.Deferred<void>
}

type OwnStreamGate = {
  checking: Deferred.Deferred<void> | undefined
  checkUntil: number
  allCaughtUp: Deferred.Deferred<void> | undefined
  catchUpUntil: number
  readonly behind: Map<string, BehindStream>
  stoodDown: string | undefined
}

const gates = new WeakMap<object, OwnStreamGate>()

function gateOn(database: SqliteGatewayDatabaseService) {
  const known = gates.get(database.db)
  if (known !== undefined) return known
  const created: OwnStreamGate = {
    checking: undefined,
    checkUntil: 0,
    allCaughtUp: undefined,
    catchUpUntil: 0,
    behind: new Map(),
    stoodDown: undefined,
  }
  gates.set(database.db, created)
  return created
}

export function ownStreamKey(contextIdentityId: string, streamId: string) {
  return JSON.stringify([contextIdentityId, streamId])
}

const outsideTransaction = Effect.map(SqliteTransactionContext, Option.isNone)

const awaitWithin = (
  deferred: Deferred.Deferred<void> | undefined,
  until: number,
) =>
  deferred === undefined
    ? Effect.succeed(true)
    : Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          Deferred.await(deferred).pipe(
            Effect.timeoutOption(Math.max(0, until - now)),
            Effect.map(Option.isSome),
          ),
        ),
      )

export const openOwnStreamCheck = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const gate = gateOn(database)
    gate.checkUntil =
      (yield* Clock.currentTimeMillis) + OWN_STREAM_CHECK_WAIT_MILLIS
    gate.checking = yield* Deferred.make<void>()
  })

export const settleOwnStreamCheck = (database: SqliteGatewayDatabaseService) =>
  Effect.suspend(() => {
    const gate = gateOn(database)
    const checking = gate.checking
    gate.checking = undefined
    return checking === undefined
      ? Effect.void
      : Deferred.succeed(checking, undefined).pipe(Effect.asVoid)
  })

const awaitCheck = (database: SqliteGatewayDatabaseService) =>
  Effect.suspend(() => {
    const gate = gates.get(database.db)
    return gate === undefined
      ? Effect.void
      : awaitWithin(gate.checking, gate.checkUntil).pipe(Effect.asVoid)
  })

export const awaitOwnStreamsSettled = (
  database: SqliteGatewayDatabaseService,
) =>
  outsideTransaction.pipe(
    Effect.flatMap((outside) =>
      !outside
        ? Effect.void
        : awaitCheck(database).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                const gate = gates.get(database.db)
                return gate === undefined
                  ? Effect.void
                  : awaitWithin(gate.allCaughtUp, gate.catchUpUntil).pipe(
                      Effect.asVoid,
                    )
              }),
            ),
          ),
    ),
  )

export const standDownOwnSigning = (
  database: SqliteGatewayDatabaseService,
  sentence: string,
) =>
  Effect.sync(() => {
    gateOn(database).stoodDown = sentence
  })

export function ownSigningStoodDown(database: SqliteGatewayDatabaseService) {
  return Option.fromNullishOr(gates.get(database.db)?.stoodDown)
}

const refuseOwnSigningStoodDown = (database: SqliteGatewayDatabaseService) =>
  Effect.suspend(() => {
    const sentence = gates.get(database.db)?.stoodDown
    return sentence === undefined
      ? Effect.void
      : Effect.fail(new OwnSigningStoodDown({ message: sentence }))
  })

export const markOwnStreamBehind = (
  database: SqliteGatewayDatabaseService,
  key: string,
  heldThrough: number,
) =>
  Effect.gen(function* () {
    const gate = gateOn(database)
    const prior = gate.behind.get(key)
    if (prior !== undefined && prior.heldThrough >= heldThrough) return false
    if (gate.allCaughtUp === undefined) {
      gate.allCaughtUp = yield* Deferred.make<void>()
      gate.catchUpUntil =
        (yield* Clock.currentTimeMillis) + OWN_STREAM_CATCH_UP_WAIT_MILLIS
    }
    gate.behind.set(key, {
      heldThrough,
      caughtUp: prior?.caughtUp ?? (yield* Deferred.make<void>()),
    })
    return prior === undefined
  })

export const ownStreamCaughtUp = (
  database: SqliteGatewayDatabaseService,
  key: string,
) =>
  Effect.gen(function* () {
    const gate = gates.get(database.db)
    const prior = gate?.behind.get(key)
    if (gate === undefined || prior === undefined) return
    gate.behind.delete(key)
    yield* Deferred.succeed(prior.caughtUp, undefined)
    const allCaughtUp = gate.allCaughtUp
    if (gate.behind.size > 0 || allCaughtUp === undefined) return
    gate.allCaughtUp = undefined
    yield* Deferred.succeed(allCaughtUp, undefined)
  })

export const refuseOwnStreamHeldAhead = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly contextIdentityId: string
    readonly streamId: string
    readonly sequence: number
  },
) =>
  refuseOwnSigningStoodDown(database).pipe(
    Effect.andThen(outsideTransaction),
    Effect.flatMap((outside) => (outside ? awaitCheck(database) : Effect.void)),
    Effect.flatMap(() => {
      const key = ownStreamKey(input.contextIdentityId, input.streamId)
      const behind = gates.get(database.db)?.behind.get(key)
      return behind === undefined || input.sequence > behind.heldThrough
        ? Effect.void
        : Effect.fail(
            new OwnStreamHeldAhead({
              message: `A paired computer holds this computer's own stream ${input.streamId} through ${behind.heldThrough}, so this computer takes those entries back before it signs at ${input.sequence}.`,
              key,
              sequence: input.sequence,
              heldThrough: behind.heldThrough,
            }),
          )
    }),
  )

export const awaitOwnStreamCaughtUp = (
  database: SqliteGatewayDatabaseService,
  key: string,
) =>
  outsideTransaction.pipe(
    Effect.flatMap((outside) => {
      const gate = gates.get(database.db)
      const behind = gate?.behind.get(key)
      if (behind === undefined) return Effect.succeed(true)
      if (gate === undefined || !outside) return Effect.succeed(false)
      return awaitWithin(behind.caughtUp, gate.catchUpUntil)
    }),
  )

export function ownStreamHeldAheadInCause(cause: unknown) {
  let current = cause
  for (let depth = 0; depth < 8; depth++) {
    if (current instanceof OwnStreamHeldAhead) return Option.some(current)
    if (!(current instanceof Error)) break
    current = current.cause
  }
  return Option.none<OwnStreamHeldAhead>()
}
