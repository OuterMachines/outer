import {
  ContextIdentitySchema,
  type ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import { webCryptoFleetEd25519Verifier } from "@outer/gate/gateway-registry-crypto"
import {
  SpaceMembershipSchema,
  type SpaceMembership,
} from "@outer/gate/contracts/space"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq, isNull } from "drizzle-orm"
import { Effect, Schedule, Schema } from "effect"
import { followContextIdentity } from "#outer/database/context-identity-repository"
import {
  outerContextIdentities,
  outerLocalAuthContextBindings,
} from "#outer/database/context-identity-schema"
import { outerRecords } from "#outer/lead/records-schema"
import {
  outerSpaceCurrentMemberships,
  outerSpaceMembershipRevisions,
} from "#outer/database/space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  journalPersistence,
  journalRefusal,
  rejectedJournalEntry,
} from "#outer/journal/entry"
import { enqueueCommand } from "#outer/journal/command-outbox"
import { Journal } from "#outer/journal/journal"
import { defineJournalKind } from "#outer/journal/registry"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { SPACE_RULES_SYNC_COMMAND } from "#outer/spaces/space-rules-object"

const SPACE_MEMBERSHIP_RECORDED = "space.membership.recorded"

const SpaceMembershipRecordedSchema = Schema.Struct({
  membership: SpaceMembershipSchema,
  member: ContextIdentitySchema,
})

const membershipRevisionId = (membership: SpaceMembership) =>
  `${membership.membershipId}:${membership.revision}`

function keepSpaceMembership(
  database: SqliteGatewayDatabaseService,
  membership: SpaceMembership,
) {
  return Effect.gen(function* () {
    const current = yield* database.db
      .select({
        revision: outerSpaceCurrentMemberships.revision,
        fence: outerSpaceCurrentMemberships.fence,
        status: outerSpaceMembershipRevisions.status,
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
        eq(outerSpaceCurrentMemberships.membershipId, membership.membershipId),
      )
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("The Space's held membership could not be read."),
        ),
      )
    if (current !== undefined && current.revision >= membership.revision)
      return yield* Effect.void
    if (current?.status === "revoked" && membership.status === "active")
      return yield* journalRefusal(
        "domain_refused",
        "A membership of a Space that has ended is not made active again.",
      )
    const revisionId = membershipRevisionId(membership)
    yield* database.db
      .insert(outerSpaceMembershipRevisions)
      .values({
        membershipRevisionId: revisionId,
        schemaVersion: membership.schemaVersion,
        membershipId: membership.membershipId,
        spaceId: membership.space.spaceId,
        principalKind: membership.principal.kind,
        principalId: membership.principal.contextIdentityId,
        revision: membership.revision,
        status: membership.status,
        createdAt: membership.createdAt,
        updatedAt: membership.updatedAt,
        revokedAt: membership.revokedAt,
      })
      .onConflictDoNothing()
      .pipe(
        Effect.mapError(
          journalPersistence("The Space membership could not be kept."),
        ),
      )
    return yield* (
      current === undefined
        ? database.db.insert(outerSpaceCurrentMemberships).values({
            membershipId: membership.membershipId,
            membershipRevisionId: revisionId,
            spaceId: membership.space.spaceId,
            principalKind: membership.principal.kind,
            principalId: membership.principal.contextIdentityId,
            revision: membership.revision,
            fence: 1,
            updatedAt: membership.updatedAt,
          })
        : database.db
            .update(outerSpaceCurrentMemberships)
            .set({
              membershipRevisionId: revisionId,
              revision: membership.revision,
              fence: current.fence + 1,
              updatedAt: membership.updatedAt,
            })
            .where(
              eq(
                outerSpaceCurrentMemberships.membershipId,
                membership.membershipId,
              ),
            )
    ).pipe(
      Effect.asVoid,
      Effect.mapError(
        journalPersistence("The Space's current membership could not be kept."),
      ),
    )
  })
}

export const spaceMembershipRecordedKind = defineJournalKind({
  kind: SPACE_MEMBERSHIP_RECORDED,
  version: 1,
  group: "configuration",
  scope: "space",
  disclosure: "private",
  consumer:
    "The standing check of a Space its owner shares: a member's Task in it is admitted, placed, run, asked, answered and read on a computer only while that member stands in the Space there, the member's own signed list of computers lets that computer check what the member signs and which computers are the member's, and the owner and members read who is in the Space.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding a shared Space runs, answers and shows a member's work in it, takes the member's commands and gives the member's computers the member's questions, and lists the member among the Space's people, while the computer the member was added on is away.",
  },
  schema: SpaceMembershipRecordedSchema,
  subject: (value) => Effect.succeed(value.membership.membershipId),
  validate: ({ entry, value }) =>
    Effect.gen(function* () {
      if (
        entry.author.kind !== "person" ||
        entry.writtenBy.owner.kind !== "context_identity" ||
        entry.author.person.contextIdentityId !==
          entry.writtenBy.owner.contextIdentityId
      )
        return yield* journalRefusal(
          "domain_refused",
          "Only a Space's owner adds someone else to it as a member.",
        )
      if (
        entry.scope.kind !== "space" ||
        entry.scope.space.spaceId !== value.membership.space.spaceId ||
        value.member.contextIdentityId !==
          value.membership.principal.contextIdentityId ||
        entry.changes.length !== 0 ||
        entry.content.length !== 0 ||
        entry.stream !== null
      )
        return yield* journalRefusal(
          "invalid_entry",
          "A Space membership is recorded by a person in that Space's own scope, with the member's own identity, and carries nothing else.",
        )
      return yield* contextMemberView(value.member).pipe(
        Effect.asVoid,
        Effect.mapError((cause) =>
          journalRefusal(
            "domain_refused",
            "The member's identity is not signed from the member's own first computer.",
            cause,
          ),
        ),
      )
    }),
  summary: ({ value }) =>
    value.membership.status === "active"
      ? `Added ${value.membership.principal.contextIdentityId} to the Space as a member.`
      : `Ended ${value.membership.principal.contextIdentityId}'s membership of the Space.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const membership = value.membership
      const space = yield* readSpaceIdentity(
        database,
        membership.space.spaceId,
      ).pipe(
        Effect.mapError(
          journalPersistence("The member's Space could not be read."),
        ),
      )
      if (space === undefined)
        return yield* journalRefusal(
          "awaits_record",
          "The member's Space has not reached this computer.",
        )
      if (
        space.ownerKind !== "context_identity" ||
        entry.writtenBy.owner.kind !== "context_identity" ||
        entry.writtenBy.owner.contextIdentityId !== space.ownerId ||
        entry.author.kind !== "person" ||
        space.ownerId !== entry.author.person.contextIdentityId ||
        space.ownerId === membership.principal.contextIdentityId
      )
        return yield* rejectedJournalEntry(
          entry.entryId,
          "Only a Space's owner adds someone else to it as a member.",
        )
      yield* followContextIdentity(
        database,
        webCryptoFleetEd25519Verifier,
        value.member,
      ).pipe(
        Effect.mapError(
          journalPersistence("The member's identity could not be kept."),
        ),
      )
      return yield* keepSpaceMembership(database, membership)
    }),
  admitted: ({ entry, value, database }) =>
    enqueueCommand(database, {
      commandId: `${SPACE_RULES_SYNC_COMMAND}:${entry.entryId}`,
      kind: SPACE_RULES_SYNC_COMMAND,
      sourceEntryId: entry.entryId,
      sourceTaskId: null,
      target: value.membership.space.spaceId,
      payload: { spaceId: value.membership.space.spaceId },
    }).pipe(
      Effect.mapError(
        journalPersistence(
          "Refreshing the Space's lead rules object after a membership change could not be queued.",
        ),
      ),
    ),
  resetFold: () => Effect.void,
})

export function recordSpaceMembership(input: {
  readonly owner: ContextIdentityRef
  readonly membership: SpaceMembership
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const held = yield* database.db
      .select({ identityJson: outerContextIdentities.identityJson })
      .from(outerContextIdentities)
      .where(
        eq(
          outerContextIdentities.contextIdentityId,
          input.membership.principal.contextIdentityId,
        ),
      )
      .get()
    if (held === undefined)
      return yield* Effect.fail(
        journalRefusal(
          "domain_refused",
          "A member is recorded only by a computer that holds the member's own identity.",
        ),
      )
    const member = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(ContextIdentitySchema),
    )(held.identityJson)
    const value = yield* spaceMembershipRecordedKind.encode({
      membership: input.membership,
      member,
    })
    return yield* (yield* Journal).commit({
      owner: input.owner,
      spaceId: input.membership.space.spaceId,
      kind: SPACE_MEMBERSHIP_RECORDED,
      subject: input.membership.membershipId,
      idempotencyKey: `revision:${input.membership.revision}`,
      input: value,
      author: { kind: "person", personId: input.owner.contextIdentityId },
      decide: Effect.succeed([
        {
          kind: spaceMembershipRecordedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}

const HeldMembershipSchema = Schema.Struct({
  schemaVersion: Schema.String,
  membershipId: Schema.String,
  spaceId: Schema.String,
  principalKind: Schema.String,
  principalId: Schema.String,
  revision: Schema.Number,
  status: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
  ownerId: Schema.String,
})

export const publishHeldSpaceMemberships = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const unrecorded = yield* database.db
    .select({
      schemaVersion: outerSpaceMembershipRevisions.schemaVersion,
      membershipId: outerSpaceMembershipRevisions.membershipId,
      spaceId: outerSpaceMembershipRevisions.spaceId,
      principalKind: outerSpaceMembershipRevisions.principalKind,
      principalId: outerSpaceMembershipRevisions.principalId,
      revision: outerSpaceMembershipRevisions.revision,
      status: outerSpaceMembershipRevisions.status,
      createdAt: outerSpaceMembershipRevisions.createdAt,
      updatedAt: outerSpaceMembershipRevisions.updatedAt,
      revokedAt: outerSpaceMembershipRevisions.revokedAt,
      ownerId: outerUserSpaces.ownerPrincipalId,
    })
    .from(outerSpaceCurrentMemberships)
    .innerJoin(
      outerSpaceMembershipRevisions,
      eq(
        outerSpaceMembershipRevisions.membershipRevisionId,
        outerSpaceCurrentMemberships.membershipRevisionId,
      ),
    )
    .innerJoin(
      outerUserSpaces,
      eq(outerUserSpaces.id, outerSpaceCurrentMemberships.spaceId),
    )
    .innerJoin(
      outerLocalAuthContextBindings,
      and(
        eq(
          outerLocalAuthContextBindings.contextIdentityId,
          outerUserSpaces.ownerPrincipalId,
        ),
        eq(outerLocalAuthContextBindings.status, "active"),
      ),
    )
    .innerJoin(
      outerContextIdentities,
      eq(
        outerContextIdentities.contextIdentityId,
        outerSpaceCurrentMemberships.principalId,
      ),
    )
    .leftJoin(
      outerRecords,
      and(
        eq(outerRecords.scopeKind, "space"),
        eq(outerRecords.scopeIdentityId, outerSpaceCurrentMemberships.spaceId),
        eq(outerRecords.recordFamily, spaceMembershipRecordedKind.group),
        eq(
          outerRecords.recordSchemaVersion,
          spaceMembershipRecordedKind.recordSchemaVersion,
        ),
        eq(outerRecords.recordRef, outerSpaceCurrentMemberships.membershipId),
      ),
    )
    .where(
      and(
        eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
        isNull(outerRecords.recordId),
      ),
    )
    .all()
  for (const row of unrecorded) {
    const kept = yield* Schema.decodeUnknownEffect(HeldMembershipSchema)(row)
    const membership = yield* Schema.decodeUnknownEffect(SpaceMembershipSchema)(
      {
        schemaVersion: kept.schemaVersion,
        membershipId: kept.membershipId,
        space: { spaceId: kept.spaceId },
        principal: {
          kind: kept.principalKind,
          contextIdentityId: kept.principalId,
        },
        revision: kept.revision,
        status: kept.status,
        createdAt: kept.createdAt,
        updatedAt: kept.updatedAt,
        revokedAt: kept.revokedAt,
      },
    )
    yield* recordSpaceMembership({
      owner: { kind: "context_identity", contextIdentityId: kept.ownerId },
      membership,
    })
  }
}).pipe(
  Effect.retry({ schedule: Schedule.spaced("30 seconds"), times: 10 }),
  Effect.catch((cause) =>
    Effect.logWarning(
      "A Space's members could not all be told to the other computers holding it; they are told again at the next start.",
      cause,
    ),
  ),
)
