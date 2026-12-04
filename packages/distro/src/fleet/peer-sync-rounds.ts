import { Context, Effect, Layer, PubSub, Stream } from "effect"
import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import type { FleetPeerSyncSpaceResult } from "#outer/fleet/peer-sync-lifecycle"

type PeerSyncRound = {
  readonly results: ReadonlyArray<FleetPeerSyncSpaceResult>
  readonly startedAt: number
}

function heardFrom(
  spaceId: string,
  since: number,
  family: FleetSpaceReplicationRule["recordFamily"],
) {
  return ({ results, startedAt }: PeerSyncRound) =>
    startedAt >= since &&
    results.some(
      (result) =>
        result.spaceId === spaceId &&
        (result.status === "not_entitled" ||
          (result.status === "checked" &&
            result.peers.every(
              (peer) =>
                peer.recordFamily !== family || peer.status === "converged",
            ))),
    )
}

const spacePeerKey = (spaceId: string, computerId: string) =>
  `${spaceId}\u0000${computerId}`

export class PeerSyncRounds extends Context.Service<
  PeerSyncRounds,
  {
    readonly ended: (round: PeerSyncRound) => Effect.Effect<void>
    readonly rounds: Stream.Stream<PeerSyncRound>
    readonly heard: (
      spaceId: string,
      since?: number,
      family?: FleetSpaceReplicationRule["recordFamily"],
    ) => Effect.Effect<void>
    readonly heardSinceLinkUp: (
      spaceId: string,
      computerId: string,
    ) => Effect.Effect<boolean>
  }
>()("@outer/distro/PeerSyncRounds") {}

export const peerSyncRoundsLayer = Layer.effect(
  PeerSyncRounds,
  Effect.gen(function* () {
    const rounds = yield* PubSub.unbounded<PeerSyncRound>()
    const linked = new Set<string>()
    const remember = ({ results }: PeerSyncRound) =>
      Effect.sync(() => {
        for (const result of results) {
          if (result.status !== "checked") continue
          for (const computerId of new Set(
            result.peers.map((peer) => peer.computerId),
          )) {
            const peers = result.peers.filter(
              (peer) => peer.computerId === computerId,
            )
            const key = spacePeerKey(result.spaceId, computerId)
            if (
              peers.some(
                (peer) =>
                  peer.status === "unavailable" || peer.status === "unpaired",
              )
            )
              linked.delete(key)
            else if (
              peers.some(
                (peer) =>
                  peer.recordFamily === "folder" && peer.status === "converged",
              )
            )
              linked.add(key)
          }
        }
      })
    return PeerSyncRounds.of({
      ended: (round) =>
        remember(round).pipe(
          Effect.andThen(PubSub.publish(rounds, round)),
          Effect.asVoid,
        ),
      rounds: Stream.fromPubSub(rounds),
      heard: (spaceId, since = 0, family = "seat") =>
        Stream.fromPubSub(rounds).pipe(
          Stream.filter(heardFrom(spaceId, since, family)),
          Stream.runHead,
          Effect.asVoid,
        ),
      heardSinceLinkUp: (spaceId, computerId) =>
        Effect.sync(() => linked.has(spacePeerKey(spaceId, computerId))),
    })
  }),
)
