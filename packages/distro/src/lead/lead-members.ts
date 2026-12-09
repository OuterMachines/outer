import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import { Context, Effect, Layer, Option } from "effect"
import { LeadFeedMembers } from "#outer/lead/lead-feed-members"
import {
  type LeadHereError,
  LeadIdentitiesHere,
  LeadOwnersHere,
} from "#outer/lead/lead-ports"

export type LeadMemberKey = {
  readonly keyId: string
  readonly publicKeyMultibase: string
}

type LeadMembersApi = {
  readonly self: Effect.Effect<string, LeadHereError>
  readonly keyOf: (input: {
    readonly computer: string
    readonly owner: LeadOwner
  }) => Effect.Effect<Option.Option<LeadMemberKey>>
  readonly removed: (input: {
    readonly computer: string
    readonly owner: LeadOwner
  }) => Effect.Effect<boolean>
  readonly removedComputers: (
    owner: LeadOwner,
  ) => Effect.Effect<ReadonlyArray<string>>
}

export class LeadMembers extends Context.Service<LeadMembers, LeadMembersApi>()(
  "@outer/distro/LeadMembers",
) {}

export const leadMembersLayer = Layer.effect(
  LeadMembers,
  Effect.gen(function* () {
    const here = yield* LeadOwnersHere
    const feedMembers = yield* LeadFeedMembers
    const identities = yield* Effect.serviceOption(LeadIdentitiesHere)
    return LeadMembers.of({
      self: here.ownKey.pipe(Effect.map((key) => key.computer)),
      removedComputers: here.removedComputers,
      removed: ({ computer, owner }) =>
        here
          .removedComputers(owner)
          .pipe(Effect.map((removed) => removed.includes(computer))),
      keyOf: ({ computer, owner }) =>
        Effect.gen(function* () {
          const current = yield* here.ownKey.pipe(Effect.option)
          if (Option.isNone(current) || !(yield* here.holds(owner)))
            return Option.none()
          if (current.value.computer === computer)
            return Option.some({
              keyId: current.value.keyId,
              publicKeyMultibase: current.value.publicKeyMultibase,
            })
          if (owner.kind !== "context_identity") return Option.none()
          const fromFeed = yield* feedMembers.now(owner).pipe(
            Effect.map(Option.some),
            Effect.catch((cause) =>
              Effect.logWarning(
                "This computer could not read the person's members in its copy of the feed, so it does not take the computer as one of theirs.",
                { computer, owner: leadOwnerId(owner), cause: cause.message },
              ).pipe(Effect.as(Option.none())),
            ),
          )
          if (Option.isNone(fromFeed)) return Option.none()
          const live = fromFeed.value.live.get(computer)
          if (live !== undefined) return Option.some(live)
          if (fromFeed.value.records.length > 0 || Option.isNone(identities))
            return Option.none()
          return yield* identities.value
            .verifiedMemberKey(owner.contextIdentityId, computer)
            .pipe(Effect.orElseSucceed(() => Option.none<LeadMemberKey>()))
        }),
    })
  }),
)
