import { personRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerCollectiveMemberships } from "#outer/database/collective-context-schema"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"

export const COLLECTIVE_SPACE_MOUNTS_COMMAND = "collective.space-mounts"

const CollectiveSpaceMountsPayloadSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("mount"),
    collectiveContextId: Schema.NonEmptyString,
    spaceId: Schema.NonEmptyString,
    createdAt: Schema.NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("mount_member"),
    collectiveContextId: Schema.NonEmptyString,
    personId: Schema.NonEmptyString,
    createdAt: Schema.NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("unmount"),
    collectiveContextId: Schema.NonEmptyString,
    personId: Schema.NonEmptyString,
  }),
])

const decodePayload = Schema.decodeUnknownOption(
  CollectiveSpaceMountsPayloadSchema,
)

export function deliverCollectiveSpaceMounts() {
  return Effect.gen(function* () {
    const mounts = yield* Effect.serviceOption(SpaceMountRepository)
    if (Option.isNone(mounts)) return 0
    const { db } = yield* SqliteGatewayDatabase
    const collectiveSpaceIds = (collectiveContextId: string) =>
      db
        .select({ id: outerUserSpaces.id })
        .from(outerUserSpaces)
        .where(
          and(
            eq(outerUserSpaces.ownerPrincipalKind, "collective"),
            eq(outerUserSpaces.ownerPrincipalId, collectiveContextId),
          ),
        )
        .all()
        .pipe(Effect.map((rows) => rows.map((row) => row.id)))
    const spaceMissingLocally = (spaceId: string) =>
      db
        .select({ id: outerUserSpaces.id })
        .from(outerUserSpaces)
        .where(eq(outerUserSpaces.id, spaceId))
        .get()
        .pipe(Effect.map((row) => row === undefined))
    return yield* dispatchOutbox({
      kind: COLLECTIVE_SPACE_MOUNTS_COMMAND,
      deliver: (command) =>
        Effect.gen(function* () {
          const parsed = decodePayload(command.payload)
          if (Option.isNone(parsed)) return "placed" as const
          const payload = parsed.value
          if (payload.action === "unmount") {
            const localAccount = yield* db
              .select({ id: outerLocalAuthContextBindings.contextIdentityId })
              .from(outerLocalAuthContextBindings)
              .where(
                and(
                  eq(
                    outerLocalAuthContextBindings.contextIdentityId,
                    payload.personId,
                  ),
                  eq(outerLocalAuthContextBindings.status, "active"),
                ),
              )
              .get()
            if (localAccount === undefined) return "placed" as const
            const rejoined = yield* db
              .select({
                memberId: outerCollectiveMemberships.memberContextIdentityId,
              })
              .from(outerCollectiveMemberships)
              .where(
                and(
                  eq(
                    outerCollectiveMemberships.collectiveContextId,
                    payload.collectiveContextId,
                  ),
                  eq(
                    outerCollectiveMemberships.memberContextIdentityId,
                    payload.personId,
                  ),
                  eq(outerCollectiveMemberships.status, "joined"),
                ),
              )
              .get()
            if (rejoined !== undefined) return "placed" as const
            for (const spaceId of yield* collectiveSpaceIds(
              payload.collectiveContextId,
            ))
              yield* mounts.value.unmountFromViewer({
                viewer: personRef(payload.personId),
                spaceId,
              })
            return "placed" as const
          }
          if (payload.action === "mount_member") {
            const localMember = yield* db
              .select({
                memberId: outerCollectiveMemberships.memberContextIdentityId,
              })
              .from(outerCollectiveMemberships)
              .innerJoin(
                outerLocalAuthContextBindings,
                and(
                  eq(
                    outerLocalAuthContextBindings.contextIdentityId,
                    outerCollectiveMemberships.memberContextIdentityId,
                  ),
                  eq(outerLocalAuthContextBindings.status, "active"),
                ),
              )
              .where(
                and(
                  eq(
                    outerCollectiveMemberships.collectiveContextId,
                    payload.collectiveContextId,
                  ),
                  eq(
                    outerCollectiveMemberships.memberContextIdentityId,
                    payload.personId,
                  ),
                  eq(outerCollectiveMemberships.status, "joined"),
                ),
              )
              .get()
            if (localMember === undefined) return "placed" as const
            for (const spaceId of yield* collectiveSpaceIds(
              payload.collectiveContextId,
            ))
              yield* mounts.value.mountUnderMain({
                viewer: personRef(payload.personId),
                spaceId,
                createdAt: payload.createdAt,
              })
            return "placed" as const
          }
          const localMembers = yield* db
            .select({
              memberId: outerCollectiveMemberships.memberContextIdentityId,
            })
            .from(outerCollectiveMemberships)
            .innerJoin(
              outerLocalAuthContextBindings,
              and(
                eq(
                  outerLocalAuthContextBindings.contextIdentityId,
                  outerCollectiveMemberships.memberContextIdentityId,
                ),
                eq(outerLocalAuthContextBindings.status, "active"),
              ),
            )
            .where(
              and(
                eq(
                  outerCollectiveMemberships.collectiveContextId,
                  payload.collectiveContextId,
                ),
                eq(outerCollectiveMemberships.status, "joined"),
              ),
            )
            .all()
          if (localMembers.length === 0) return "placed" as const
          if (yield* spaceMissingLocally(payload.spaceId))
            return "waits_for_space" as const
          for (const member of localMembers)
            yield* mounts.value.mountUnderMain({
              viewer: personRef(member.memberId),
              spaceId: payload.spaceId,
              createdAt: payload.createdAt,
            })
          return "placed" as const
        }),
      isDelivered: (outcome) => outcome === "placed",
      heldUntilMadeDue: (outcome) => outcome === "waits_for_space",
      holdStillStands: (command) => {
        const parsed = decodePayload(command.payload)
        return Option.isSome(parsed) && parsed.value.action === "mount"
          ? spaceMissingLocally(parsed.value.spaceId)
          : Effect.succeed(false)
      },
      recordOutcome: () => Effect.void,
    })
  })
}
