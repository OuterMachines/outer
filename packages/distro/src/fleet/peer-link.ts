import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Clock, Deferred, Duration, Effect } from "effect"
import {
  PEER_LINK_ANSWERS_WITHIN_MILLIS,
  type PeerLinkAnswer,
} from "#outer/fleet/peer-call-watch"

const PING_SHARED_FOR_MILLIS = 1_000

export type PeerLink = {
  readonly route: string | null
  readonly ping: Effect.Effect<void>
  readonly closed: Effect.Effect<void>
}

type OfferedLink = {
  readonly link: PeerLink
  pingedAt: number
  heardAt: number
}

type PeerLinks = {
  readonly offered: Map<string, OfferedLink>
  readonly waiting: Map<string, Set<Deferred.Deferred<void>>>
}

const links = new WeakMap<object, PeerLinks>()

const linksOf = (database: SqliteGatewayDatabaseService) => {
  const known = links.get(database.db)
  if (known !== undefined) return known
  const made: PeerLinks = { offered: new Map(), waiting: new Map() }
  links.set(database.db, made)
  return made
}

export const offerPeerLink = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
  link: PeerLink,
) =>
  Effect.sync(() => {
    linksOf(database).offered.set(peerComputerId, {
      link,
      pingedAt: Number.NEGATIVE_INFINITY,
      heardAt: Number.NEGATIVE_INFINITY,
    })
  })

export const withdrawPeerLink = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
  link: PeerLink,
) =>
  Effect.sync(() => {
    const { offered } = linksOf(database)
    if (offered.get(peerComputerId)?.link === link)
      offered.delete(peerComputerId)
  })

export const heardOnPeerLink = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
) =>
  Effect.gen(function* () {
    const { offered, waiting } = linksOf(database)
    const link = offered.get(peerComputerId)
    if (link !== undefined) link.heardAt = yield* Clock.currentTimeMillis
    const waiters = waiting.get(peerComputerId)
    if (waiters === undefined) return
    waiting.delete(peerComputerId)
    for (const waiter of waiters) yield* Deferred.succeed(waiter, undefined)
  })

export const nextHeardOnPeerLink = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
) =>
  Effect.gen(function* () {
    const { waiting } = linksOf(database)
    const heard = yield* Deferred.make<void>()
    const waiters = waiting.get(peerComputerId) ?? new Set()
    waiting.set(peerComputerId, waiters.add(heard))
    return yield* Deferred.await(heard).pipe(
      Effect.ensuring(Effect.sync(() => waiters.delete(heard))),
    )
  })

const pinged = (offered: OfferedLink) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    if (now - offered.pingedAt < PING_SHARED_FOR_MILLIS) return offered.pingedAt
    offered.pingedAt = now
    yield* offered.link.ping
    return now
  })

export const pingPeerLink = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
) =>
  Effect.suspend(() => {
    const offered = linksOf(database).offered.get(peerComputerId)
    return offered === undefined
      ? Effect.void
      : pinged(offered).pipe(Effect.asVoid)
  })

export const peerLinkHeardWithin = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
  millis: number,
) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const offered = linksOf(database).offered.get(peerComputerId)
      return offered !== undefined && now - offered.heardAt <= millis
    }),
  )

export const askPeerLink = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
) =>
  Effect.gen(function* () {
    const offered = linksOf(database).offered.get(peerComputerId)
    const noLink: PeerLinkAnswer = { kind: "no-link" }
    if (offered === undefined) return noLink
    const answered: PeerLinkAnswer = {
      kind: "answered",
      route: offered.link.route,
    }
    const heard = nextHeardOnPeerLink(database, peerComputerId).pipe(
      Effect.as(answered),
    )
    return yield* Effect.raceFirst(
      Effect.raceFirst(heard, offered.link.closed.pipe(Effect.as(noLink))),
      pinged(offered).pipe(
        Effect.flatMap((pingedAt) =>
          offered.heardAt > pingedAt
            ? Effect.succeed(answered)
            : Effect.sleep(
                Duration.millis(PEER_LINK_ANSWERS_WITHIN_MILLIS),
              ).pipe(Effect.as<PeerLinkAnswer>({ kind: "silent" })),
        ),
      ),
    )
  })
