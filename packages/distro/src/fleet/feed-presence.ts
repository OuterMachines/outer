import type {
  FleetGatewayInstance,
  FleetInstancePresence,
} from "@outer/gate/contracts/fleet-fact-sync"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option } from "effect"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  heardLeadReport,
  leadReportFor,
} from "#outer/fleet/computer-lead-state"
import {
  gatewayInstanceWatchOf,
  gatewayTwinsOf,
  heardGatewayInstance,
  ownGatewayInstance,
  toldGatewayTwins,
  watchedByPeer,
} from "#outer/fleet/gateway-instance"

type FeedPair = {
  readonly pairId: string
  readonly personId: string
  readonly peer: { readonly computerId: string; readonly displayName: string }
}

const exchanged = new WeakMap<object, Map<string, number>>()
const foldersLooked = new WeakMap<object, number>()
const FOLDERS_LOOKED_WITHIN_MILLIS = 20_000

const lookAtFoldersHere = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const looked = foldersLooked.get(database.db)
    if (looked !== undefined && now - looked < FOLDERS_LOOKED_WITHIN_MILLIS)
      return
    foldersLooked.set(database.db, now)
    const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
    if (Option.isNone(folders)) return
    yield* (yield* ComputerAvailability).notOnDiskHere(
      yield* folders.value.foldersNotOnDisk,
    )
  })

const exchangedOn = (database: SqliteGatewayDatabaseService) => {
  const known = exchanged.get(database.db)
  if (known !== undefined) return known
  const created = new Map<string, number>()
  exchanged.set(database.db, created)
  return created
}

const noteExchange = (
  database: SqliteGatewayDatabaseService,
  computerId: string,
) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((at) => {
      exchangedOn(database).set(computerId, at)
    }),
  )

export const feedPresenceWithin = (
  database: SqliteGatewayDatabaseService,
  computerId: string,
  millis: number,
) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const at = exchangedOn(database).get(computerId)
      return at !== undefined && now - at <= millis ? at : null
    }),
  )

export const feedPresenceOf = (
  database: SqliteGatewayDatabaseService,
  pair: FeedPair,
) =>
  Effect.gen(function* () {
    const availability = yield* ComputerAvailability
    yield* lookAtFoldersHere(database)
    const own = yield* availability.presenceFor(pair.peer.computerId)
    return {
      reachableMillis: own.reachableMillis,
      foldersNotOnDisk: own.foldersNotOnDisk,
      instance: yield* ownGatewayInstance,
      twins: yield* gatewayTwinsOf(pair.peer.computerId),
      watch: yield* gatewayInstanceWatchOf(pair.peer.computerId),
      ...(yield* leadReportFor(pair)),
    } satisfies FleetInstancePresence
  })

export const heardFeedPing = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly pair: FeedPair
    readonly presence: FleetInstancePresence
  },
) =>
  Effect.gen(function* () {
    const { pair, presence } = input
    if (presence.lead !== undefined)
      yield* heardLeadReport(pair.personId, pair.peer.computerId, presence.lead)
    yield* watchedByPeer(pair.peer.computerId, presence.watch)
    yield* heardGatewayInstance({
      computerId: pair.peer.computerId,
      name: pair.peer.displayName,
      instance: presence.instance,
    })
    yield* toldGatewayTwins(database, {
      pairId: pair.pairId,
      witness: pair.peer.displayName,
      twins: presence.twins,
    })
    yield* noteExchange(database, pair.peer.computerId)
    yield* (yield* ComputerAvailability).heardOnSocket(pair.peer.computerId, {
      reachableMillis: presence.reachableMillis,
      foldersNotOnDisk: presence.foldersNotOnDisk,
    })
  })

export const heardFeedPong = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly pair: FeedPair
    readonly instance: FleetGatewayInstance
    readonly pingedAt: number
    readonly sentFolders: ReadonlyArray<string>
  },
) =>
  Effect.gen(function* () {
    yield* heardGatewayInstance({
      computerId: input.pair.peer.computerId,
      name: input.pair.peer.displayName,
      instance: input.instance,
      answeringCallFrom: input.pingedAt,
    })
    yield* noteExchange(database, input.pair.peer.computerId)
    yield* (yield* ComputerAvailability).told(
      input.pair.peer.computerId,
      input.sentFolders,
    )
  })
