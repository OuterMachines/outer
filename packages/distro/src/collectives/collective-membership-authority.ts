import type {
  CollectiveContextRef,
  CollectiveMembership,
} from "@outer/gate/contracts/collective-context"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Context, Data, Effect, Layer } from "effect"
import {
  CollectiveIdentityLifecycle,
  CollectiveIdentityLifecycleError,
  type CollectiveState,
} from "#outer/collectives/collective-identity-lifecycle"
import { collectiveStanding } from "#outer/collectives/collective-standing"
import { CollectiveContextPersistenceRepository } from "#outer/database/collective-context-repository"

export class CollectiveMembershipAuthorityError extends Data.TaggedError(
  "CollectiveMembershipAuthorityError",
)<{
  readonly code: "refused" | "unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

type CollectiveMemberAuthority = {
  readonly state: CollectiveState
  readonly member: CollectiveMembership
}

export class CollectiveMembershipAuthority extends Context.Service<
  CollectiveMembershipAuthority,
  {
    readonly current: (input: {
      readonly owner: CollectiveContextRef
      readonly actor: ContextIdentityRef
    }) => Effect.Effect<
      CollectiveMemberAuthority,
      CollectiveMembershipAuthorityError
    >
    readonly administer: (input: {
      readonly owner: CollectiveContextRef
      readonly actor: ContextIdentityRef
    }) => Effect.Effect<
      CollectiveMemberAuthority,
      CollectiveMembershipAuthorityError
    >
  }
>()("@outer/distro/CollectiveMembershipAuthority") {}

export const collectiveMembershipAuthorityLayer = Layer.effect(
  CollectiveMembershipAuthority,
  Effect.gen(function* () {
    const identities = yield* CollectiveIdentityLifecycle
    const memberships = yield* CollectiveContextPersistenceRepository
    const database = yield* SqliteGatewayDatabase
    const refused = (message: string) =>
      Effect.fail(
        new CollectiveMembershipAuthorityError({ code: "refused", message }),
      )
    const current = (input: {
      readonly owner: CollectiveContextRef
      readonly actor: ContextIdentityRef
    }) =>
      Effect.gen(function* () {
        const state = yield* identities.load(input.owner)
        const standing = yield* collectiveStanding(database, {
          collectiveContextId: input.owner.collectiveContextId,
          contextIdentityId: input.actor.contextIdentityId,
        })
        const member =
          standing === null
            ? null
            : yield* memberships.getMembership(standing.membershipId)
        if (member === null)
          return yield* refused(
            "The person is not a current member of the collective.",
          )
        return { state, member }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof CollectiveMembershipAuthorityError
            ? cause
            : new CollectiveMembershipAuthorityError({
                code:
                  cause instanceof CollectiveIdentityLifecycleError &&
                  cause.code === "refused"
                    ? "refused"
                    : "unavailable",
                message: "The collective membership could not be read.",
                cause,
              }),
        ),
      )
    return CollectiveMembershipAuthority.of({
      current,
      administer: (input) =>
        current(input).pipe(
          Effect.flatMap((authority) =>
            authority.member.admin
              ? Effect.succeed(authority)
              : refused("Only an admin of the collective may do this."),
          ),
        ),
    })
  }),
)
