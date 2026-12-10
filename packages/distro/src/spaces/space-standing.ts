import { readSpaceIdentity } from "#outer/spaces/space-identity"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, isNull, ne, notExists } from "drizzle-orm"
import { Clock, Effect } from "effect"
import { readCollectiveHomes } from "#outer/collectives/collective-homes"
import {
  currentCollectiveMembers,
  joinedCollectives,
} from "#outer/collectives/collective-standing"
import {
  outerSpaceCurrentMemberships,
  outerSpaceMembershipRevisions,
} from "#outer/database/space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerSpaceMounts } from "#outer/database/space-mount-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"

type SpaceStanding =
  | { readonly kind: "owner"; readonly administers: true }
  | {
      readonly kind: "collective"
      readonly administers: boolean
      readonly collectiveContextId: string
    }
  | {
      readonly kind: "member"
      readonly administers: false
      readonly membershipId: string
      readonly revision: number
    }

type ActiveMembership = {
  readonly spaceId: string
  readonly contextIdentityId: string
  readonly membershipId: string
  readonly revision: number
}

const keptMemberships = tableReadFamily<ReadonlyArray<ActiveMembership>>()

function activeMemberships(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly spaceId?: string
    readonly contextIdentityId?: string
  },
) {
  return keptMemberships(database).read(
    JSON.stringify([input.spaceId ?? null, input.contextIdentityId ?? null]),
    "",
    database.db
      .select({
        spaceId: outerSpaceCurrentMemberships.spaceId,
        contextIdentityId: outerSpaceCurrentMemberships.principalId,
        membershipId: outerSpaceCurrentMemberships.membershipId,
        revision: outerSpaceCurrentMemberships.revision,
      })
      .from(outerSpaceCurrentMemberships)
      .innerJoin(
        outerSpaceMembershipRevisions,
        eq(
          outerSpaceMembershipRevisions.membershipRevisionId,
          outerSpaceCurrentMemberships.membershipRevisionId,
        ),
      )
      .where(
        and(
          input.spaceId === undefined
            ? undefined
            : eq(outerSpaceCurrentMemberships.spaceId, input.spaceId),
          input.contextIdentityId === undefined
            ? undefined
            : eq(
                outerSpaceCurrentMemberships.principalId,
                input.contextIdentityId,
              ),
          eq(outerSpaceCurrentMemberships.principalKind, "context_identity"),
          eq(outerSpaceMembershipRevisions.status, "active"),
          isNull(outerSpaceMembershipRevisions.revokedAt),
        ),
      )
      .all(),
  )
}

export function activeSpaceMembers(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return database.db
    .select({
      principalKind: outerSpaceCurrentMemberships.principalKind,
      principalId: outerSpaceCurrentMemberships.principalId,
    })
    .from(outerSpaceCurrentMemberships)
    .innerJoin(
      outerSpaceMembershipRevisions,
      eq(
        outerSpaceMembershipRevisions.membershipRevisionId,
        outerSpaceCurrentMemberships.membershipRevisionId,
      ),
    )
    .where(
      and(
        eq(outerSpaceCurrentMemberships.spaceId, spaceId),
        eq(outerSpaceMembershipRevisions.status, "active"),
        isNull(outerSpaceMembershipRevisions.revokedAt),
      ),
    )
    .orderBy(
      outerSpaceCurrentMemberships.principalKind,
      outerSpaceCurrentMemberships.principalId,
    )
    .all()
}

export function spaceOwnerOf(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return readSpaceIdentity(database, spaceId).pipe(
    Effect.map((row) =>
      row === undefined ? undefined : { kind: row.ownerKind, id: row.ownerId },
    ),
  )
}

function readPersonSpaces(
  database: SqliteGatewayDatabaseService,
  input: { readonly contextIdentityId: string; readonly spaceId?: string },
) {
  return database.db
    .select({ spaceId: outerSpaceMounts.spaceId })
    .from(outerSpaceMounts)
    .innerJoin(
      outerUserSpaces,
      eq(outerUserSpaces.id, outerSpaceMounts.spaceId),
    )
    .where(
      and(
        input.spaceId === undefined
          ? undefined
          : eq(outerSpaceMounts.spaceId, input.spaceId),
        eq(outerSpaceMounts.viewerPrincipalKind, "context_identity"),
        eq(outerSpaceMounts.viewerPrincipalId, input.contextIdentityId),
        eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
        ne(outerUserSpaces.ownerPrincipalId, input.contextIdentityId),
        notExists(
          database.db
            .select({ id: outerLocalAuthContextBindings.contextIdentityId })
            .from(outerLocalAuthContextBindings)
            .where(
              and(
                eq(
                  outerLocalAuthContextBindings.contextIdentityId,
                  outerUserSpaces.ownerPrincipalId,
                ),
                eq(outerLocalAuthContextBindings.status, "active"),
              ),
            ),
        ),
      ),
    )
    .all()
}

export function readsAsMember(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly spaceId: string
    readonly contextIdentityId: string
    readonly localComputerId?: string | undefined
  },
) {
  return Effect.gen(function* () {
    const owner = yield* spaceOwnerOf(database, input.spaceId)
    if (owner === undefined) return false
    if (owner.kind === "context_identity")
      return owner.id === input.contextIdentityId
        ? false
        : (yield* readPersonSpaces(database, input)).length > 0
    if (input.localComputerId === undefined) return false
    const joined = (yield* currentCollectiveMembers(database, owner.id)).some(
      (member) => member.contextIdentityId === input.contextIdentityId,
    )
    if (!joined) return false
    const held = yield* readCollectiveHomes({
      database,
      collectiveContextId: owner.id,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    return held !== null && !held.homes.includes(input.localComputerId)
  })
}

export function joinedSpaceIds(
  database: SqliteGatewayDatabaseService,
  contextIdentityId: string,
) {
  return Effect.gen(function* () {
    const memberships = yield* activeMemberships(database, {
      contextIdentityId,
    })
    const collectives = yield* joinedCollectives(database, contextIdentityId)
    const ofCollectives =
      collectives.length === 0
        ? []
        : yield* database.db
            .select({ spaceId: outerUserSpaces.id })
            .from(outerUserSpaces)
            .where(
              and(
                eq(outerUserSpaces.ownerPrincipalKind, "collective"),
                inArray(
                  outerUserSpaces.ownerPrincipalId,
                  collectives.map((row) => row.collectiveContextId),
                ),
              ),
            )
            .all()
    return [
      ...new Set([...memberships, ...ofCollectives].map((row) => row.spaceId)),
    ]
  })
}

export function standsInSpace(
  database: SqliteGatewayDatabaseService,
  input: { readonly spaceId: string; readonly contextIdentityId: string },
) {
  return Effect.gen(function* () {
    if ((yield* spaceStanding(database, input)) !== null) return true
    return (yield* readPersonSpaces(database, input)).length > 0
  })
}

export function spaceStanding(
  database: SqliteGatewayDatabaseService,
  input: { readonly spaceId: string; readonly contextIdentityId: string },
) {
  return Effect.gen(function* () {
    const owner = yield* spaceOwnerOf(database, input.spaceId)
    if (owner === undefined) return null
    if (
      owner.kind === "context_identity" &&
      owner.id === input.contextIdentityId
    )
      return { kind: "owner", administers: true } satisfies SpaceStanding
    if (owner.kind === "collective") {
      const joined = (yield* currentCollectiveMembers(database, owner.id)).find(
        (member) => member.contextIdentityId === input.contextIdentityId,
      )
      if (joined !== undefined)
        return {
          kind: "collective",
          administers: joined.admin,
          collectiveContextId: owner.id,
        } satisfies SpaceStanding
    }
    const [membership] = yield* activeMemberships(database, input)
    return membership === undefined
      ? null
      : ({
          kind: "member",
          administers: false,
          membershipId: membership.membershipId,
          revision: membership.revision,
        } satisfies SpaceStanding)
  })
}

export function spaceStanders(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return Effect.gen(function* () {
    const owner = yield* spaceOwnerOf(database, spaceId)
    if (owner === undefined) return []
    const owning =
      owner.kind === "collective"
        ? (yield* currentCollectiveMembers(database, owner.id)).map(
            (member) => member.contextIdentityId,
          )
        : [owner.id]
    if (owning.length === 0) return []
    const members = (yield* activeMemberships(database, { spaceId })).map(
      (membership) => membership.contextIdentityId,
    )
    return [...new Set([...owning, ...members])].map(
      (contextIdentityId): ContextIdentityRef => ({
        kind: "context_identity",
        contextIdentityId,
      }),
    )
  })
}

export function spacesStoodIn(
  database: SqliteGatewayDatabaseService,
  contextIdentityId: string,
) {
  return Effect.gen(function* () {
    const collectiveIds = (yield* joinedCollectives(
      database,
      contextIdentityId,
    )).map((joined) => joined.collectiveContextId)
    const owned = yield* database.db
      .select({ spaceId: outerUserSpaces.id })
      .from(outerUserSpaces)
      .where(
        and(
          eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
          eq(outerUserSpaces.ownerPrincipalId, contextIdentityId),
        ),
      )
      .all()
    const collective =
      collectiveIds.length === 0
        ? []
        : yield* database.db
            .select({ spaceId: outerUserSpaces.id })
            .from(outerUserSpaces)
            .where(
              and(
                eq(outerUserSpaces.ownerPrincipalKind, "collective"),
                inArray(outerUserSpaces.ownerPrincipalId, collectiveIds),
              ),
            )
            .all()
    const members = yield* activeMemberships(database, { contextIdentityId })
    const read = yield* readPersonSpaces(database, { contextIdentityId })
    return new Set(
      [...owned, ...collective, ...members, ...read].map((row) => row.spaceId),
    )
  })
}

export function spaceAdministrator(
  database: SqliteGatewayDatabaseService,
  owner: { readonly kind: string; readonly id: string },
) {
  return owner.kind === "context_identity"
    ? Effect.succeed<string | undefined>(owner.id)
    : currentCollectiveMembers(database, owner.id).pipe(
        Effect.map(
          (members) =>
            members
              .filter((member) => member.admin)
              .map((member) => member.contextIdentityId)
              .sort()[0],
        ),
      )
}
