import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, PubSub, Schema } from "effect"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import {
  outerSpaceCurrentMemberships,
  outerSpaceMembershipRevisions,
} from "#outer/database/space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import {
  journalPersistence,
  journalRefusal,
  journalSpaceScope,
  rejectedJournalEntry,
} from "#outer/journal/entry"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { Journal } from "#outer/journal/journal"
import { mergeableSettingOutranks } from "#outer/journal/mergeable-setting"
import { defineJournalKind } from "#outer/journal/registry"
import { readJournalEntries } from "#outer/journal/record-reads"

const SPACE_MEMBER_ACCESS_SET = "space.member.access.set"

export const MEMBER_ACCESS_REVOKED =
  "This person's access to this Space was revoked by its owner, so nothing is sent or run for them here until it is restored."

export const MEMBER_REMOVED =
  "The owner of this Space removed this person from the computer it is shared from, so nothing is sent or run for them in the owner's Spaces."

const SpaceMemberAccessSetSchema = Schema.Struct({
  spaceId: Schema.NonEmptyString,
  member: ContextIdentityRefSchema,
  paused: Schema.Boolean,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})
type SpaceMemberAccessSet = Schema.Schema.Type<
  typeof SpaceMemberAccessSetSchema
>

const memberAccessSubject = (memberId: string) =>
  `space-member-access:${memberId}`

type SpaceMemberAccessChange = {
  readonly spaceId: string
  readonly memberId: string
  readonly paused: boolean
}

const accessChangeHubs = new WeakMap<
  object,
  PubSub.PubSub<SpaceMemberAccessChange>
>()

export function openMemberAccessChanges(
  database: SqliteGatewayDatabaseService,
) {
  return Effect.gen(function* () {
    const held = accessChangeHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<SpaceMemberAccessChange>()
    const raced = accessChangeHubs.get(database.db)
    if (raced !== undefined) return raced
    accessChangeHubs.set(database.db, hub)
    return hub
  })
}

export const spaceMemberAccessSetKind = defineJournalKind({
  kind: SPACE_MEMBER_ACCESS_SET,
  version: 1,
  group: "configuration",
  scope: "space",
  disclosure: "private",
  consumer:
    "The access check of a Space its owner shares: while a member's access is revoked, no computer holding the Space runs, steers or starts work for that member there, and each stops the member's running Tasks it holds; the owner reads when access was revoked and restored.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding a shared Space stops a revoked member's work there and refuses new turns for them while the computer the access was revoked on is away.",
  },
  schema: SpaceMemberAccessSetSchema,
  subject: (value) =>
    Effect.succeed(memberAccessSubject(value.member.contextIdentityId)),
  validate: ({ entry, value }) => {
    const owner = entry.writtenBy.owner
    const byOwner =
      owner.kind === "context_identity" &&
      ((entry.author.kind === "person" &&
        entry.author.person.contextIdentityId === owner.contextIdentityId) ||
        (entry.author.kind === "runtime" &&
          entry.author.for.kind === "context_identity" &&
          entry.author.for.contextIdentityId === owner.contextIdentityId))
    return byOwner &&
      entry.scope.kind === "space" &&
      entry.scope.space.spaceId === value.spaceId &&
      owner.kind === "context_identity" &&
      owner.contextIdentityId !== value.member.contextIdentityId &&
      entry.changes.length === 0 &&
      entry.content.length === 0 &&
      entry.stream === null
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "domain_refused",
            "Only a Space's owner revokes or restores another person's access to it.",
          ),
        )
  },
  summary: ({ value }) =>
    value.paused
      ? `Revoked ${value.member.contextIdentityId}'s access to the Space.`
      : `Restored ${value.member.contextIdentityId}'s access to the Space.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const space = yield* readSpaceIdentity(database, value.spaceId).pipe(
        Effect.mapError(
          journalPersistence("The Space could not be read for member access."),
        ),
      )
      if (space === undefined)
        return yield* journalRefusal(
          "awaits_record",
          "The member access entry's Space has not reached this computer.",
        )
      if (
        space.ownerKind !== "context_identity" ||
        entry.writtenBy.owner.kind !== "context_identity" ||
        entry.writtenBy.owner.contextIdentityId !== space.ownerId
      )
        return yield* rejectedJournalEntry(
          entry.entryId,
          "Only a Space's owner revokes or restores another person's access to it.",
        )
      return yield* afterSqliteTransactionCommit(
        openMemberAccessChanges(database).pipe(
          Effect.flatMap((hub) =>
            PubSub.publish(hub, {
              spaceId: value.spaceId,
              memberId: value.member.contextIdentityId,
              paused: value.paused,
            }),
          ),
          Effect.asVoid,
        ),
        database,
        `member-access:${value.spaceId}:${value.member.contextIdentityId}:${value.revision}`,
      )
    }),
  resetFold: () => Effect.void,
})

export function keptAccess(
  database: SqliteGatewayDatabaseService,
  input: { readonly spaceId: string; readonly memberId: string },
) {
  return Effect.gen(function* () {
    const space = yield* readSpaceIdentity(database, input.spaceId).pipe(
      Effect.mapError(
        journalPersistence("The Space could not be read for member access."),
      ),
    )
    if (space === undefined || space.ownerKind !== "context_identity") {
      return undefined
    }
    const entries = yield* readJournalEntries({
      database,
      scope: journalSpaceScope(input.spaceId),
      groups: ["configuration"],
      subject: memberAccessSubject(input.memberId),
    })
    let kept:
      | { readonly value: SpaceMemberAccessSet; readonly entryId: string }
      | undefined
    for (const entry of entries) {
      if (entry.kind !== SPACE_MEMBER_ACCESS_SET) continue
      if (
        entry.writtenBy.owner.kind !== "context_identity" ||
        entry.writtenBy.owner.contextIdentityId !== space.ownerId
      )
        continue
      const value = yield* Schema.decodeUnknownEffect(
        SpaceMemberAccessSetSchema,
      )(entry.value).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A stored member access entry is invalid.",
            cause,
          ),
        ),
      )
      if (
        kept === undefined ||
        mergeableSettingOutranks(
          { revision: value.revision, entryId: entry.entryId },
          { revision: kept.value.revision, entryId: kept.entryId },
        )
      )
        kept = { value, entryId: entry.entryId }
    }
    return kept?.value
  })
}

export function memberAccessRevoked(
  database: SqliteGatewayDatabaseService,
  input: { readonly spaceId: string; readonly memberId: string },
) {
  return keptAccess(database, input).pipe(
    Effect.map((kept) => kept?.paused === true),
  )
}

export function recordSpaceMemberAccess(input: {
  readonly ownerId: string
  readonly spaceId: string
  readonly memberId: string
  readonly paused: boolean
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const journal = yield* Journal
    const prior = yield* keptAccess(database, {
      spaceId: input.spaceId,
      memberId: input.memberId,
    })
    if ((prior?.paused ?? false) === input.paused) return
    const nextRevision = (prior?.revision ?? 0) + 1
    const value = yield* spaceMemberAccessSetKind.encode({
      spaceId: input.spaceId,
      member: { kind: "context_identity", contextIdentityId: input.memberId },
      paused: input.paused,
      revision: nextRevision,
    })
    yield* journal.commit({
      owner: { kind: "context_identity", contextIdentityId: input.ownerId },
      spaceId: input.spaceId,
      kind: SPACE_MEMBER_ACCESS_SET,
      subject: memberAccessSubject(input.memberId),
      idempotencyKey: `revision:${nextRevision}`,
      input: value,
      author: { kind: "runtime", personId: input.ownerId },
      decide: Effect.succeed([
        {
          kind: spaceMemberAccessSetKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  }).pipe(
    Effect.mapError(
      journalPersistence(
        "The member's access could not be told to the Space's computers.",
      ),
    ),
  )
}

export function recordMemberAccess(input: {
  readonly memberId: string
  readonly paused: boolean
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const spaces = yield* database.db
      .select({
        spaceId: outerSpaceCurrentMemberships.spaceId,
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
      .where(
        and(
          eq(outerSpaceCurrentMemberships.principalId, input.memberId),
          eq(outerSpaceMembershipRevisions.status, "active"),
          eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
        ),
      )
      .all()
    const journal = yield* Journal
    for (const space of spaces) {
      const prior = yield* keptAccess(database, {
        spaceId: space.spaceId,
        memberId: input.memberId,
      })
      if ((prior?.paused ?? false) === input.paused) continue
      const value = yield* spaceMemberAccessSetKind.encode({
        spaceId: space.spaceId,
        member: { kind: "context_identity", contextIdentityId: input.memberId },
        paused: input.paused,
        revision: (prior?.revision ?? 0) + 1,
      })
      yield* journal.commit({
        owner: { kind: "context_identity", contextIdentityId: space.ownerId },
        spaceId: space.spaceId,
        kind: SPACE_MEMBER_ACCESS_SET,
        subject: memberAccessSubject(input.memberId),
        idempotencyKey: `revision:${(prior?.revision ?? 0) + 1}`,
        input: value,
        author: { kind: "runtime", personId: space.ownerId },
        decide: Effect.succeed([
          {
            kind: spaceMemberAccessSetKind,
            value,
            changes: [],
            causes: [],
            content: [],
          },
        ]),
      })
    }
  }).pipe(
    Effect.mapError(
      journalPersistence(
        "The member's access could not be told to the Space's computers.",
      ),
    ),
  )
}
