import { leaseHeldAt } from "@outer/fencing/lease"
import {
  fleetSeatActedOnBy,
  fleetSeatLease,
  type FleetSeatEnvelope,
} from "@outer/gate/contracts/fleet-seat"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Context, Effect, Layer, Option } from "effect"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { LEAD_ROUND_EVERY_MILLIS } from "#outer/fleet/computer-lead"
import { heldLeadGrant } from "#outer/fleet/computer-lead-state"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { pairedComputersHeard } from "#outer/fleet/paired-computers-heard"
import { seatDecisionFor } from "#outer/fleet/seat-decider"
import { lawEntitles } from "#outer/fleet/seat-law"
import { holderSilence } from "#outer/fleet/unattended-hold"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { makeSpaceLawReader } from "#outer/spaces/space-law"

type SeatClaim =
  | { readonly kind: "silent"; readonly heardAt: number | undefined }
  | { readonly kind: "heard"; readonly possibleAt: string }
  | {
      readonly kind: "led"
      readonly decider: string | null
      readonly possibleAt: string
    }

const makeSeatLiveness = Effect.gen(function* () {
  const availability = yield* ComputerAvailability
  const pairings = yield* OuterComputerPairingRepository
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const local = yield* LocalComputerIdentity
  const laws = yield* makeSpaceLawReader
  const renewalsRead = pairedComputersHeard(pairings, database).pipe(
    Effect.map((all) => !all),
  )

  const claimants = (seat: FleetSeatEnvelope) =>
    Effect.gen(function* () {
      const peers = (yield* pairings.listActivePairedComputers())
        .filter((pair) => pair.status === "active" && pair.revokedAt === null)
        .map((pair) => pair.peer.computerId)
      const scope = seat.object.scope
      if (scope.kind !== "space") return peers
      const law = yield* Effect.option(laws.current(scope.space.spaceId))
      if (Option.isNone(law)) return peers
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      return peers.filter((computerId) =>
        lawEntitles({
          family: seat.object.family,
          law: law.value,
          computerId,
          owner: seat.recoveryAuthority.owner,
          at,
        }),
      )
    })

  const holdsHere = (seat: FleetSeatEnvelope) =>
    Effect.gen(function* () {
      if (yield* renewalsRead)
        return leaseHeldAt(fleetSeatLease(seat), yield* Clock.currentTimeMillis)
      const scope = seat.object.scope
      if (scope.kind !== "space") return true
      return yield* availability.holds({
        spaceId: scope.space.spaceId,
        peers: yield* claimants(seat),
        since: Date.parse(seat.updatedAt),
      })
    })

  const caughtUp = (seat: FleetSeatEnvelope, since: number) =>
    Effect.gen(function* () {
      const scope = seat.object.scope
      if (scope.kind !== "space") return true
      return yield* availability.caughtUp({
        spaceId: scope.space.spaceId,
        peers: yield* claimants(seat),
        since,
      })
    })

  const led = (decider: string | null) =>
    Clock.currentTimeMillis.pipe(
      Effect.map(
        (now): SeatClaim => ({
          kind: "led",
          decider,
          possibleAt: new Date(now + LEAD_ROUND_EVERY_MILLIS).toISOString(),
        }),
      ),
    )

  const decisionOf = (seat: FleetSeatEnvelope) =>
    seatDecisionFor({
      owner: seat.recoveryAuthority.owner,
      spaceId:
        seat.object.scope.kind === "space"
          ? seat.object.scope.space.spaceId
          : undefined,
      family: seat.object.family,
    }).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.provideService(FleetFactRepository, facts),
      Effect.provideService(LocalComputerIdentity, local),
      Effect.provideService(ComputerAvailability, availability),
      Effect.provideService(OuterComputerPairingRepository, pairings),
    )

  const claim = (seat: FleetSeatEnvelope) =>
    Effect.gen(function* () {
      const holder = fleetSeatActedOnBy(seat)
      const decision = yield* decisionOf(seat)
      if (decision.kind === "undecided") return yield* led(null)
      if (decision.kind === "follows") {
        const granted =
          decision.personId !== null &&
          Option.isSome(
            yield* heldLeadGrant({
              family: seat.object.family,
              objectId: seat.object.objectId,
              holder,
            }),
          )
        if (!granted) return yield* led(decision.lead)
        return {
          kind: "silent",
          heardAt: yield* availability.lastHeardAt(holder),
        } satisfies SeatClaim
      }
      const { silent, needed } = yield* holderSilence(holder).pipe(
        Effect.provideService(ComputerAvailability, availability),
      )
      if (silent >= needed)
        return {
          kind: "silent",
          heardAt: yield* availability.lastHeardAt(holder),
        } satisfies SeatClaim
      return {
        kind: "heard",
        possibleAt: new Date(
          (yield* Clock.currentTimeMillis) + needed - silent,
        ).toISOString(),
      } satisfies SeatClaim
    })

  return {
    renewalsRead,
    holdsHere,
    caughtUp,
    decisionOf,
    claim,
    claimants,
    untilHeld: availability.untilCaughtUp,
  }
})

export class SeatLiveness extends Context.Service<
  SeatLiveness,
  Effect.Success<typeof makeSeatLiveness>
>()("@outer/distro/SeatLiveness") {}

export const seatLivenessLayer = Layer.effect(SeatLiveness, makeSeatLiveness)
