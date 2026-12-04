import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { decodeSpaceRef } from "@outer/gate/contracts/space-refs"
import { Clock, Context, Data, Effect, Layer } from "effect"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { FleetReplicaBootstrapClient } from "#outer/fleet/replica-bootstrap-client"
import { fleetRuleId } from "#outer/spaces/space-fleet-rules"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { FLEET_SEAT_ENVELOPE_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-seat"

export class FleetReplicaPolicyRefreshError extends Data.TaggedError(
  "FleetReplicaPolicyRefreshError",
)<{ readonly message: string; readonly cause?: unknown }> {}

const makeFleetReplicaPolicyRefresh = Effect.gen(function* () {
  const bootstrap = yield* FleetReplicaBootstrapClient
  const policies = yield* SpaceRepository
  const local = yield* LocalComputerIdentity
  const pairs = yield* OuterComputerPairingRepository
  const bringing = makeKeyedPermits()
  const ensure = (input: {
    readonly pairId: string
    readonly owner: FleetOwnerRef
    readonly spaceId: string
    readonly needed: (current: number) => boolean
  }) =>
    Effect.gen(function* () {
      const policy = yield* policies.loadCurrentLaw(input.spaceId)
      if (!input.needed(policy.revision))
        return { status: "unchanged" as const }
      const pair = yield* pairs.getPairedComputerByPairId(input.pairId)
      const computer = yield* local.current()
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const rule = [...policy.replication]
        .filter(
          (candidate) =>
            candidate.subject.computer.computerId === computer.computerId &&
            ownerPrincipalRefsEqual(candidate.subject.owner, input.owner) &&
            candidate.actions.includes("read") &&
            candidate.expiresAt > at,
        )
        .sort((left, right) => left.ruleId.localeCompare(right.ruleId))[0]
      if (
        pair === null ||
        pair.status !== "active" ||
        pair.revokedAt !== null ||
        pair.peer.computerId === computer.computerId ||
        rule === undefined
      )
        return yield* Effect.fail(
          new FleetReplicaPolicyRefreshError({
            message:
              "Policy refresh requires an acknowledged peer and explicit local read entitlement.",
          }),
        )
      const accepted = yield* bringing.withPermit(
        input.spaceId,
        bootstrap.ensure({
          pairId: pair.pairId,
          owner: input.owner,
          space: decodeSpaceRef({ spaceId: input.spaceId }),
          ruleId: rule.ruleId,
        }),
      )
      return {
        status: "refreshed" as const,
        policyRevision: accepted.lawRevision,
      }
    }).pipe(
      Effect.timeout("8 seconds"),
      Effect.mapError((cause) =>
        cause instanceof FleetReplicaPolicyRefreshError
          ? cause
          : new FleetReplicaPolicyRefreshError({
              message:
                "The peer's refresh hint could not establish a verified original policy or owner root advance.",
              cause,
            }),
      ),
    )
  const hold = (input: {
    readonly pairId: string
    readonly owner: FleetOwnerRef
    readonly spaceId: string
  }) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const accepted = yield* bringing.withPermit(
        input.spaceId,
        bootstrap.ensure({
          pairId: input.pairId,
          owner: input.owner,
          space: decodeSpaceRef({ spaceId: input.spaceId }),
          ruleId: fleetRuleId(
            computer.computerId,
            FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
          ),
        }),
      )
      return { policyRevision: accepted.lawRevision }
    }).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError(
        (cause) =>
          new FleetReplicaPolicyRefreshError({
            message:
              "A Space of this computer's person could not be brought here from a paired computer.",
            cause,
          }),
      ),
    )
  return {
    hold,
    refresh: (input: {
      readonly pairId: string
      readonly owner: FleetOwnerRef
      readonly spaceId: string
      readonly currentPolicyRevision: number
    }) =>
      ensure({
        ...input,
        needed: (current) =>
          Number.isSafeInteger(input.currentPolicyRevision) &&
          input.currentPolicyRevision > current,
      }),
  }
})

export class FleetReplicaPolicyRefresh extends Context.Service<
  FleetReplicaPolicyRefresh,
  Effect.Success<typeof makeFleetReplicaPolicyRefresh>
>()("@outer/distro/FleetReplicaPolicyRefresh") {}

export const fleetReplicaPolicyRefreshLayer = Layer.effect(
  FleetReplicaPolicyRefresh,
  makeFleetReplicaPolicyRefresh,
)
