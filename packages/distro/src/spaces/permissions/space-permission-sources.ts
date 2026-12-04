import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, isNull, or } from "drizzle-orm"
import { Effect } from "effect"
import { OuterUsersRepository } from "#outer/users/repository"
import {
  outerSpaceCurrentMemberships,
  outerSpaceMembershipRevisions,
} from "#outer/database/space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  outerSpaceFolderCredentialBindings,
  outerSpaceFolders,
} from "#outer/database/space-folder-schema"

export type SpacePermissionSpaceRow = typeof outerUserSpaces.$inferSelect

export function principalIdOf(principal: OwnerPrincipalRef) {
  return principal.kind === "context_identity"
    ? principal.contextIdentityId
    : principal.collectiveContextId
}

export function principalOfRow(kind: string, id: string): OwnerPrincipalRef {
  return kind === "collective"
    ? { kind: "collective", collectiveContextId: id }
    : { kind: "context_identity", contextIdentityId: id }
}

export function spacesMatchingRef(spaceRef: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select()
      .from(outerUserSpaces)
      .where(
        or(
          eq(outerUserSpaces.slug, spaceRef),
          eq(outerUserSpaces.id, spaceRef),
        ),
      )
      .all()
  })
}

export function activeSpaceMemberships(spaceId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select({
        membershipId: outerSpaceMembershipRevisions.membershipId,
        membershipRevisionId:
          outerSpaceMembershipRevisions.membershipRevisionId,
        principalKind: outerSpaceMembershipRevisions.principalKind,
        principalId: outerSpaceMembershipRevisions.principalId,
        revision: outerSpaceMembershipRevisions.revision,
        createdAt: outerSpaceMembershipRevisions.createdAt,
      })
      .from(outerSpaceCurrentMemberships)
      .innerJoin(
        outerSpaceMembershipRevisions,
        and(
          eq(
            outerSpaceMembershipRevisions.membershipRevisionId,
            outerSpaceCurrentMemberships.membershipRevisionId,
          ),
          eq(
            outerSpaceMembershipRevisions.membershipId,
            outerSpaceCurrentMemberships.membershipId,
          ),
          eq(
            outerSpaceMembershipRevisions.spaceId,
            outerSpaceCurrentMemberships.spaceId,
          ),
        ),
      )
      .where(
        and(
          eq(outerSpaceCurrentMemberships.spaceId, spaceId),
          eq(outerSpaceMembershipRevisions.status, "active"),
        ),
      )
      .orderBy(
        asc(outerSpaceMembershipRevisions.createdAt),
        asc(outerSpaceMembershipRevisions.membershipId),
      )
      .all()
  })
}

export function connectedProviderAccounts(personId: string) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    return (yield* users.listProviderAuth(personId))
      .filter((record) => record.connected)
      .map((record) => ({
        providerId: record.providerId,
        credentialType: record.credentialType,
        createdAt: record.updatedAt ?? "",
        updatedAt: record.updatedAt,
      }))
      .sort((a, b) => a.providerId.localeCompare(b.providerId))
  })
}

export function spaceFolderAccounts(spaceId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select({
        bindingId: outerSpaceFolderCredentialBindings.bindingId,
        folderId: outerSpaceFolderCredentialBindings.folderId,
        bindingKind: outerSpaceFolderCredentialBindings.bindingKind,
        generation: outerSpaceFolders.generation,
        createdAt: outerSpaceFolderCredentialBindings.createdAt,
        folderDisplayName: outerSpaceFolders.displayName,
      })
      .from(outerSpaceFolderCredentialBindings)
      .innerJoin(
        outerSpaceFolders,
        eq(
          outerSpaceFolders.folderId,
          outerSpaceFolderCredentialBindings.folderId,
        ),
      )
      .where(
        and(
          eq(outerSpaceFolderCredentialBindings.spaceId, spaceId),
          eq(outerSpaceFolderCredentialBindings.status, "active"),
          isNull(outerSpaceFolders.revokedAt),
        ),
      )
      .orderBy(asc(outerSpaceFolderCredentialBindings.bindingId))
      .all()
  })
}
