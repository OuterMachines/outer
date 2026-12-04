import {
  COLLECTIVE_INVITE_SCHEMA_VERSION,
  COLLECTIVE_MEMBERSHIP_SCHEMA_VERSION,
  type CollectiveContext,
  type CollectiveContextRef,
  type CollectiveInvite,
  type CollectiveMembership,
  CollectivePersonRecordSchema,
  type CollectivePersonRecord,
  decodeCollectiveContext,
  decodeCollectiveContextRef,
  decodeCollectiveInvite,
  decodeCollectiveMembership,
} from "@outer/gate/contracts/collective-context"
import {
  mergeCollectivePeople,
  type CollectivePeopleView,
} from "@outer/gate/contracts/collective-authority"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, eq } from "drizzle-orm"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { announceFleetChange } from "#outer/fleet/fleet-changes"
import {
  outerCollectiveContexts,
  outerCollectiveInvites,
  outerCollectiveMemberships,
} from "#outer/database/collective-context-schema"

const decodeStoredJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
)
const CollectiveContextPersistenceFailureCodeSchema = Schema.Literals([
  "schema_refused",
  "collective_context_conflict",
  "persistence_failure",
])
type CollectiveContextPersistenceFailureCode = Schema.Schema.Type<
  typeof CollectiveContextPersistenceFailureCodeSchema
>

export class CollectiveContextPersistenceError extends Data.TaggedError(
  "CollectiveContextPersistenceError",
)<{
  readonly code: CollectiveContextPersistenceFailureCode
  readonly message: string
  readonly collectiveContextId?: string
  readonly cause?: unknown
}> {}

export type CollectiveContextPersistenceRepositoryApi = {
  readonly followCollective: (
    collective: CollectiveContext,
  ) => Effect.Effect<CollectiveContext, CollectiveContextPersistenceError>
  readonly getCollective: (
    collective: CollectiveContextRef,
  ) => Effect.Effect<
    CollectiveContext | null,
    CollectiveContextPersistenceError
  >
  readonly getMembership: (
    membershipId: string,
  ) => Effect.Effect<
    CollectiveMembership | null,
    CollectiveContextPersistenceError
  >
  readonly listMembershipsForContext: (input: {
    readonly collective: CollectiveContextRef
    readonly memberContextIdentityId: string
  }) => Effect.Effect<
    ReadonlyArray<CollectiveMembership>,
    CollectiveContextPersistenceError
  >
  readonly listMembershipsForMemberContext: (
    memberContextIdentityId: string,
  ) => Effect.Effect<
    ReadonlyArray<CollectiveMembership>,
    CollectiveContextPersistenceError
  >
  readonly listMembers: (
    collective: CollectiveContextRef,
  ) => Effect.Effect<
    ReadonlyArray<CollectiveMembership>,
    CollectiveContextPersistenceError
  >
  readonly getInvite: (
    inviteId: string,
  ) => Effect.Effect<CollectiveInvite | null, CollectiveContextPersistenceError>
  readonly getInviteRecord: (
    inviteId: string,
  ) => Effect.Effect<
    CollectivePersonRecord | null,
    CollectiveContextPersistenceError
  >
  readonly listInvites: (
    collective: CollectiveContextRef,
  ) => Effect.Effect<
    ReadonlyArray<CollectiveInvite>,
    CollectiveContextPersistenceError
  >
  readonly listInvitesForInvitee: (
    inviteeContextIdentityId: string,
  ) => Effect.Effect<
    ReadonlyArray<CollectiveInvite>,
    CollectiveContextPersistenceError
  >
}

export class CollectiveContextPersistenceRepository extends EffectContext.Service<
  CollectiveContextPersistenceRepository,
  CollectiveContextPersistenceRepositoryApi
>()("@outer/distro/CollectiveContextPersistenceRepository") {}

function persistenceError(input: {
  readonly code: CollectiveContextPersistenceFailureCode
  readonly message: string
  readonly collectiveContextId?: string
  readonly cause?: unknown
}) {
  return new CollectiveContextPersistenceError(input)
}

function storedContext(row: typeof outerCollectiveContexts.$inferSelect) {
  const context = decodeCollectiveContext(decodeStoredJson(row.contextJson))
  if (
    context.identity.collectiveContextId !== row.collectiveContextId ||
    context.schemaVersion !== row.schemaVersion ||
    context.status !== row.status ||
    context.createdAt !== row.createdAt ||
    context.updatedAt !== row.updatedAt
  ) {
    throw persistenceError({
      code: "collective_context_conflict",
      message:
        "Stored collective JSON disagrees with its normalized lifecycle columns.",
      collectiveContextId: row.collectiveContextId,
    })
  }
  return context
}

function storedMembership(row: typeof outerCollectiveMemberships.$inferSelect) {
  return decodeCollectiveMembership({
    schemaVersion: COLLECTIVE_MEMBERSHIP_SCHEMA_VERSION,
    membershipId: row.membershipId,
    collective: {
      kind: "collective",
      collectiveContextId: row.collectiveContextId,
    },
    memberContext: {
      kind: "context_identity",
      contextIdentityId: row.memberContextIdentityId,
    },
    status: row.status,
    admin: row.admin,
    joinedAt: row.joinedAt,
    leftAt: row.leftAt,
  })
}

function storedInvite(row: typeof outerCollectiveInvites.$inferSelect) {
  return decodeCollectiveInvite({
    schemaVersion: COLLECTIVE_INVITE_SCHEMA_VERSION,
    inviteId: row.inviteId,
    collective: {
      kind: "collective",
      collectiveContextId: row.collectiveContextId,
    },
    invitee: {
      kind: "context_identity",
      contextIdentityId: row.inviteeContextIdentityId,
    },
    inviter: {
      kind: "context_identity",
      contextIdentityId: row.inviterContextIdentityId,
    },
    invitedAt: row.invitedAt,
    issuedEntryId: row.issuedEntryId,
  })
}

const boundary = <A, E>(operation: string, effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.catch((cause) =>
      Effect.fail(
        cause instanceof CollectiveContextPersistenceError
          ? cause
          : persistenceError({
              code: "persistence_failure",
              message: `Failed to ${operation}.`,
              cause,
            }),
      ),
    ),
  )

const readCollective = (
  database: SqliteGatewayDatabaseService,
  collectiveContextId: string,
) =>
  database.db
    .select()
    .from(outerCollectiveContexts)
    .where(eq(outerCollectiveContexts.collectiveContextId, collectiveContextId))
    .get()
    .pipe(Effect.map((row) => (row ? storedContext(row) : null)))

export function followCollectiveIn(
  database: SqliteGatewayDatabaseService,
  heard: CollectiveContext,
  records: ReadonlyArray<CollectivePersonRecord>,
) {
  return boundary(
    "follow the collective's people",
    Effect.gen(function* () {
      const collectiveContextId = heard.identity.collectiveContextId
      const held = yield* readCollective(database, collectiveContextId)
      if (
        held !== null &&
        canonicalJson(held.identity.people[0]) !==
          canonicalJson(heard.identity.people[0])
      )
        return yield* persistenceError({
          code: "collective_context_conflict",
          message:
            "The collective's id is already bound to a different first record.",
          collectiveContextId,
        })
      const base = held ?? heard
      const identity = mergeCollectivePeople(base.identity, [
        ...heard.identity.people,
        ...records,
      ])
      const updatedAt = identity.people.reduce(
        (latest, record) =>
          record.signedAt > latest ? record.signedAt : latest,
        base.updatedAt,
      )
      const next = decodeCollectiveContext({ ...base, identity, updatedAt })
      const row = {
        schemaVersion: next.schemaVersion,
        status: next.status,
        contextJson: canonicalJson(next),
        createdAt: next.createdAt,
        updatedAt: next.updatedAt,
      }
      yield* database.db
        .insert(outerCollectiveContexts)
        .values({ collectiveContextId, ...row })
        .onConflictDoUpdate({
          target: outerCollectiveContexts.collectiveContextId,
          set: row,
        })
        .run()
      if (held === null || canonicalJson(held) !== row.contextJson)
        yield* announceFleetChange(database, "owner-members")
      return next
    }),
  )
}

export function writeCollectiveMembershipsIn(
  database: SqliteGatewayDatabaseService,
  view: CollectivePeopleView,
) {
  return boundary(
    "write the collective's memberships",
    Effect.gen(function* () {
      const memberships = new Map<
        string,
        typeof outerCollectiveMemberships.$inferInsert
      >()
      for (const standing of view.standings.toSorted((left, right) =>
        left.since < right.since ? -1 : left.since > right.since ? 1 : 0,
      )) {
        const known = memberships.get(standing.membershipId)
        memberships.set(standing.membershipId, {
          membershipId: standing.membershipId,
          collectiveContextId: view.collectiveContextId,
          memberContextIdentityId: standing.person.contextIdentityId,
          status: standing.until === null ? "joined" : "left",
          admin: standing.until === null && standing.role === "admin",
          joinedAt: known?.joinedAt ?? standing.since,
          leftAt: standing.until,
        })
      }
      yield* database.db
        .delete(outerCollectiveMemberships)
        .where(
          eq(
            outerCollectiveMemberships.collectiveContextId,
            view.collectiveContextId,
          ),
        )
        .run()
      if (memberships.size > 0)
        yield* database.db
          .insert(outerCollectiveMemberships)
          .values([...memberships.values()])
          .run()
    }),
  )
}

function makeRepository(
  database: SqliteGatewayDatabaseService,
): CollectiveContextPersistenceRepositoryApi {
  const db = database.db
  return {
    followCollective: (collective) =>
      followCollectiveIn(database, collective, []),
    getCollective: (input) =>
      boundary(
        "get collective context",
        Effect.suspend(() =>
          readCollective(
            database,
            decodeCollectiveContextRef(input).collectiveContextId,
          ),
        ),
      ),
    getMembership: (membershipId) =>
      boundary(
        "get collective membership",
        db
          .select()
          .from(outerCollectiveMemberships)
          .where(eq(outerCollectiveMemberships.membershipId, membershipId))
          .get()
          .pipe(Effect.map((row) => (row ? storedMembership(row) : null))),
      ),
    listMembershipsForContext: (input) =>
      boundary(
        "list collective memberships for context",
        Effect.suspend(() =>
          db
            .select()
            .from(outerCollectiveMemberships)
            .where(
              and(
                eq(
                  outerCollectiveMemberships.collectiveContextId,
                  decodeCollectiveContextRef(input.collective)
                    .collectiveContextId,
                ),
                eq(
                  outerCollectiveMemberships.memberContextIdentityId,
                  input.memberContextIdentityId,
                ),
              ),
            )
            .orderBy(
              asc(outerCollectiveMemberships.joinedAt),
              asc(outerCollectiveMemberships.membershipId),
            )
            .all(),
        ).pipe(Effect.map((rows) => rows.map(storedMembership))),
      ),
    listMembershipsForMemberContext: (memberContextIdentityId) =>
      boundary(
        "list collective memberships for member context",
        db
          .select()
          .from(outerCollectiveMemberships)
          .where(
            eq(
              outerCollectiveMemberships.memberContextIdentityId,
              memberContextIdentityId,
            ),
          )
          .orderBy(
            asc(outerCollectiveMemberships.joinedAt),
            asc(outerCollectiveMemberships.membershipId),
          )
          .all()
          .pipe(Effect.map((rows) => rows.map(storedMembership))),
      ),
    listMembers: (input) =>
      boundary(
        "list collective members",
        Effect.suspend(() =>
          db
            .select()
            .from(outerCollectiveMemberships)
            .where(
              and(
                eq(
                  outerCollectiveMemberships.collectiveContextId,
                  decodeCollectiveContextRef(input).collectiveContextId,
                ),
                eq(outerCollectiveMemberships.status, "joined"),
              ),
            )
            .orderBy(
              asc(outerCollectiveMemberships.joinedAt),
              asc(outerCollectiveMemberships.membershipId),
            )
            .all(),
        ).pipe(Effect.map((rows) => rows.map(storedMembership))),
      ),
    getInvite: (inviteId) =>
      boundary(
        "get collective invite",
        db
          .select()
          .from(outerCollectiveInvites)
          .where(eq(outerCollectiveInvites.inviteId, inviteId))
          .get()
          .pipe(Effect.map((row) => (row ? storedInvite(row) : null))),
      ),
    getInviteRecord: (inviteId) =>
      boundary(
        "get collective invite record",
        db
          .select({ recordJson: outerCollectiveInvites.recordJson })
          .from(outerCollectiveInvites)
          .where(eq(outerCollectiveInvites.inviteId, inviteId))
          .get()
          .pipe(
            Effect.flatMap((row) =>
              row === undefined
                ? Effect.succeed(null)
                : Schema.decodeUnknownEffect(
                    Schema.fromJsonString(CollectivePersonRecordSchema),
                  )(row.recordJson),
            ),
          ),
      ),
    listInvites: (input) =>
      boundary(
        "list collective invites",
        Effect.suspend(() =>
          db
            .select()
            .from(outerCollectiveInvites)
            .where(
              eq(
                outerCollectiveInvites.collectiveContextId,
                decodeCollectiveContextRef(input).collectiveContextId,
              ),
            )
            .orderBy(
              asc(outerCollectiveInvites.invitedAt),
              asc(outerCollectiveInvites.inviteId),
            )
            .all(),
        ).pipe(Effect.map((rows) => rows.map(storedInvite))),
      ),
    listInvitesForInvitee: (inviteeContextIdentityId) =>
      boundary(
        "list collective invites for invitee",
        db
          .select()
          .from(outerCollectiveInvites)
          .where(
            eq(
              outerCollectiveInvites.inviteeContextIdentityId,
              inviteeContextIdentityId,
            ),
          )
          .orderBy(
            asc(outerCollectiveInvites.invitedAt),
            asc(outerCollectiveInvites.inviteId),
          )
          .all()
          .pipe(Effect.map((rows) => rows.map(storedInvite))),
      ),
  }
}

export const collectiveContextPersistenceRepositoryLayer = Layer.effect(
  CollectiveContextPersistenceRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return CollectiveContextPersistenceRepository.of(makeRepository(database))
  }),
)
