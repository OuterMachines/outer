import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, max } from "drizzle-orm"
import { Clock, Effect, Fiber, Option, PubSub } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { pullSpacesFirst } from "#outer/fleet/fleet-changes"
import { PeerSyncRounds } from "#outer/fleet/peer-sync-rounds"
import { factScopesAdmittedHubOf } from "#outer/journal/records-admitted"

type FedStreamHead = {
  readonly recordFamily: string
  readonly streamId: string
  readonly sequence: number
  readonly authorComputerId: string
}

type FedRecords = {
  readonly admitted: number
  readonly complete: boolean
}

const FED_RECORDS_WAIT = "15 seconds"

const headsHeld = (heads: ReadonlyArray<FedStreamHead>) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    for (const head of heads) {
      const row = yield* database.db
        .select({ sequence: max(outerFleetFacts.streamSequence) })
        .from(outerFleetFacts)
        .where(
          and(
            eq(outerFleetFacts.authorComputerId, head.authorComputerId),
            eq(outerFleetFacts.streamId, head.streamId),
          ),
        )
        .get()
      if ((row?.sequence ?? 0) < head.sequence) return false
    }
    return true
  })

export function awaitFedRecords(input: {
  readonly spaceId: string
  readonly computerId: string
  readonly recordRefs: ReadonlyArray<string>
  readonly fromComputerIds?: ReadonlyArray<string>
  readonly rounds?: number
  readonly families?: ReadonlyArray<string>
  readonly heads?: ReadonlyArray<FedStreamHead>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const heads = input.heads ?? []
    if (heads.length > 0 && (yield* headsHeld(heads)))
      return { admitted: 0, complete: true } satisfies FedRecords
    const since = yield* Clock.currentTimeMillis
    const rounds = yield* Effect.serviceOption(PeerSyncRounds)
    const admitted = yield* factScopesAdmittedHubOf(database)
    const arrived = yield* Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* PubSub.subscribe(admitted)
        if (heads.length === 0) {
          if (Option.isSome(rounds))
            yield* rounds.value.heard(input.spaceId, since, "task")
          return true
        }
        for (;;) {
          if (yield* headsHeld(heads)) return true
          const change = yield* PubSub.take(changes)
          if (
            change.scopeKind !== "space" ||
            change.scopeIdentityId !== input.spaceId
          )
            continue
        }
      }),
    ).pipe(Effect.forkChild({ startImmediately: true }))
    yield* pullSpacesFirst(database, [input.spaceId])
    const complete = yield* Fiber.join(arrived).pipe(
      Effect.timeoutOption(FED_RECORDS_WAIT),
      Effect.map(Option.getOrElse(() => false)),
    )
    if (complete) return { admitted: 0, complete } satisfies FedRecords
    return { admitted: 0, complete } satisfies FedRecords
  })
}
