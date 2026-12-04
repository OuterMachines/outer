import { currentContextMembers } from "@outer/gate/contracts/context-identity"
import {
  FleetEd25519Verifier,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import { fleetOwnerMemberView } from "@outer/gate/contracts/fleet-owner-public-authority"
import { Clock, Effect, Option } from "effect"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"

export function unpairedOwnerComputers(input: {
  readonly replication: ReadonlyArray<FleetSpaceReplicationRule>
  readonly localRules: ReadonlyArray<FleetSpaceReplicationRule>
  readonly computerId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const none: ReadonlyArray<string> = []
    const [first] = input.localRules
    if (first === undefined) return none
    const owner: FleetOwnerRef = first.subject.owner
    if (
      owner.kind !== "context_identity" ||
      input.localRules.some((rule) => rule.actions.includes("author"))
    )
      return none
    const authority = yield* Effect.serviceOption(FleetOwnerPublicAuthority)
    const verifier = yield* Effect.serviceOption(FleetEd25519Verifier)
    if (Option.isNone(authority) || Option.isNone(verifier)) return none
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const { identity } = yield* authority.value.resolve({
      owner,
      spaceId: input.spaceId,
      at,
    })
    if (identity === null) return none
    const view = yield* fleetOwnerMemberView(identity).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier.value),
    )
    const lawful = new Set(
      input.replication.map((rule) => rule.subject.computer.computerId),
    )
    return currentContextMembers(view)
      .flatMap((standing) =>
        standing.member.kind === "computer" ? [standing.member.computerId] : [],
      )
      .filter(
        (computerId) =>
          computerId !== input.computerId && !lawful.has(computerId),
      )
      .sort()
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
}
