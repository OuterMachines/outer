import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { asc, eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import { outerFleetReplicaBootstraps } from "#outer/database/fleet-fact-schema"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

export function reachableHolder(input: {
  readonly holderComputerId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    if (Option.isNone(pairings)) return input.holderComputerId
    const pairs = yield* pairings.value.listActivePairedComputers()
    if (pairs.some((pair) => pair.peer.computerId === input.holderComputerId))
      return input.holderComputerId
    const issuers = yield* (yield* SqliteGatewayDatabase).db
      .select({ computerId: outerFleetReplicaBootstraps.issuerComputerId })
      .from(outerFleetReplicaBootstraps)
      .where(eq(outerFleetReplicaBootstraps.spaceId, input.spaceId))
      .orderBy(asc(outerFleetReplicaBootstraps.issuerComputerId))
    return (
      issuers.find((issuer) =>
        pairs.some((pair) => pair.peer.computerId === issuer.computerId),
      )?.computerId ?? input.holderComputerId
    )
  })
}
