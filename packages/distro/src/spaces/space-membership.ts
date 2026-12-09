import { managedSharingDenial } from "@outer/gate/contracts/managed-policy"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  SPACE_MEMBERSHIP_SCHEMA_VERSION,
  SpaceMembershipSchema,
} from "@outer/gate/contracts/space"
import type { SpaceMember } from "@outer/gate/contracts/space-permissions"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerSpaceCurrentMemberships } from "#outer/database/space-schema"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { convergeDeclarations } from "#outer/spaces/services/space-rules-service"
import { spacesMatchingRef } from "#outer/spaces/permissions/space-permission-sources"
import { recordSpaceMembership } from "#outer/spaces/space-membership-stream"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"

export class SpaceMemberAddError extends Data.TaggedError(
  "SpaceMemberAddError",
)<{
  readonly code: "not_found" | "conflict" | "managed_policy"
  readonly message: string
  readonly cause?: unknown
}> {}

function refused(code: SpaceMemberAddError["code"], message: string) {
  return new SpaceMemberAddError({ code, message })
}

export function addSpaceMember(input: {
  readonly owner: ContextIdentityRef
  readonly spaceRef: string
  readonly member: ContextIdentityRef
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const owned = (yield* spacesMatchingRef(input.spaceRef)).filter(
      (space) =>
        space.ownerPrincipalKind === "context_identity" &&
        space.ownerPrincipalId === input.owner.contextIdentityId,
    )
    const space =
      owned.find((candidate) => candidate.slug === input.spaceRef) ??
      owned.find((candidate) => candidate.id === input.spaceRef)
    if (space === undefined)
      return yield* refused(
        "not_found",
        `Space ${input.spaceRef} is not a Space you own.`,
      )
    if (input.member.contextIdentityId === input.owner.contextIdentityId)
      return yield* refused(
        "conflict",
        "The owner already stands in their own Space.",
      )
    const managed = yield* Effect.serviceOption(ManagedPolicy)
    if (Option.isSome(managed)) {
      const { policy } = yield* managed.value.forSpaceId(space.id)
      const denied =
        policy === null
          ? undefined
          : managedSharingDenial(
              policy,
              yield* managed.value.isOrganizationMember(
                input.member.contextIdentityId,
              ),
            )
      if (denied !== undefined) return yield* refused("managed_policy", denied)
    }
    const account = yield* db
      .select({ id: outerLocalAuthContextBindings.contextIdentityId })
      .from(outerLocalAuthContextBindings)
      .where(
        and(
          eq(
            outerLocalAuthContextBindings.contextIdentityId,
            input.member.contextIdentityId,
          ),
          eq(outerLocalAuthContextBindings.status, "active"),
        ),
      )
      .get()
    if (account === undefined)
      return yield* refused(
        "not_found",
        "No person with that identity has an account on this computer.",
      )
    const spaceRepository = yield* SpaceRepository
    const current = yield* db
      .select({
        membershipId: outerSpaceCurrentMemberships.membershipId,
      })
      .from(outerSpaceCurrentMemberships)
      .where(
        and(
          eq(outerSpaceCurrentMemberships.spaceId, space.id),
          eq(outerSpaceCurrentMemberships.principalKind, "context_identity"),
          eq(
            outerSpaceCurrentMemberships.principalId,
            input.member.contextIdentityId,
          ),
        ),
      )
      .get()
    if (current !== undefined) {
      const membership = yield* spaceRepository.loadCurrentMembership(
        current.membershipId,
      )
      if (membership.status !== "active")
        return yield* refused(
          "conflict",
          "This person's membership of the Space has ended and cannot be made again.",
        )
      yield* recordSpaceMembership({ owner: input.owner, membership })
      return {
        spaceId: space.id,
        member: input.member,
        membershipId: membership.membershipId,
        joinedAt: membership.createdAt,
      } satisfies SpaceMember
    }
    const joinedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const membershipId = `space-membership:${space.id}:${input.member.contextIdentityId}`
    const membership = yield* Schema.decodeUnknownEffect(SpaceMembershipSchema)(
      {
        schemaVersion: SPACE_MEMBERSHIP_SCHEMA_VERSION,
        membershipId,
        space: { spaceId: space.id },
        principal: input.member,
        revision: 1,
        status: "active",
        createdAt: joinedAt,
        updatedAt: joinedAt,
        revokedAt: null,
      },
      { onExcessProperty: "error" },
    )
    yield* withSqliteTransaction(
      Effect.gen(function* () {
        yield* spaceRepository.appendMembership(membership, 0).pipe(
          Effect.mapError((cause) =>
            cause.code === "conflict" || cause.code === "stale_fence"
              ? new SpaceMemberAddError({
                  code: "conflict",
                  message: cause.message,
                  cause,
                })
              : cause,
          ),
        )
        yield* recordSpaceMembership({ owner: input.owner, membership })
      }),
      yield* SqliteGatewayDatabase,
    )
    yield* convergeDeclarations(space.id)
    return {
      spaceId: space.id,
      member: input.member,
      membershipId,
      joinedAt,
    } satisfies SpaceMember
  })
}
