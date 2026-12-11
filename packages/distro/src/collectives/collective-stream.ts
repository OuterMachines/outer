import {
  collectiveAdminAt,
  collectivePeopleRoles,
  collectivePeopleView,
  mergeCollectivePeople,
  verifyCollectiveGatewayRecord,
  verifyCollectivePersonRecord,
} from "@outer/gate/contracts/collective-authority"
import {
  CollectiveContextSchema,
  CollectiveGatewayRecordSchema,
  CollectiveMembershipIdSchema,
  CollectivePersonRecordSchema,
  type CollectiveContextRef,
  type CollectiveGatewayRecord,
  type CollectivePersonRecord,
} from "@outer/gate/contracts/collective-context"
import { CollectiveSpaceCreationSchema } from "@outer/gate/contracts/collective-space-commands"
import {
  computerOfMemberKey,
  ContextIdentitySchema,
  type ContextIdentity,
} from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import {
  CollectivePolicyRecordSchema,
  verifyCollectivePolicyRecord,
  type CollectivePolicyRecord,
} from "@outer/gate/contracts/managed-policy"
import {
  FleetEd25519Verifier,
  FleetFactJsonValueSchema,
} from "@outer/gate/contracts/fleet-fact"
import { webCryptoFleetEd25519Verifier } from "@outer/gate/gateway-registry-crypto"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import {
  followCollectiveIn,
  writeCollectiveMembershipsIn,
} from "#outer/database/collective-context-repository"
import {
  outerCollectiveContexts,
  outerCollectiveGateways,
  outerCollectiveInvites,
  outerCollectiveMemberships,
  outerCollectivePolicies,
} from "#outer/database/collective-context-schema"
import { readContextIdentity } from "#outer/database/context-identity-repository"
import { COLLECTIVE_SPACE_MOUNTS_COMMAND } from "#outer/collectives/collective-space-mounts"
import { enqueueCommand } from "#outer/journal/command-outbox"
import {
  journalPersistence,
  journalRefusal,
  type JournalEntry,
} from "#outer/journal/entry"
import { bumpManagedPolicyRevision } from "#outer/managed-policy/policy-revision"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import { collectiveRecordOrder } from "./collective-replay"
import { defineJournalKind } from "#outer/journal/registry"

export const COLLECTIVE_STREAM_SUBJECT = "collective"
export const COLLECTIVE_KIND_VERSION = 1

const COLLECTIVE_CREATED = "collective.created"
const COLLECTIVE_INVITE_ISSUED = "collective.invite.issued"
const COLLECTIVE_INVITE_ANSWERED = "collective.invite.answered"
const COLLECTIVE_PERSON_SET = "collective.person.set"
export const COLLECTIVE_SPACE_CREATED = "collective.space.created"
const COLLECTIVE_GATEWAY_ENROLLED = "collective.gateway.enrolled"
const COLLECTIVE_POLICY_SET = "collective.policy.set"

const CollectiveCreatedSchema = Schema.Struct({
  collective: CollectiveContextSchema,
  founder: ContextIdentitySchema,
})
const CollectiveInviteIssuedSchema = Schema.Struct({
  record: CollectivePersonRecordSchema,
  signer: ContextIdentitySchema,
})
const CollectiveInviteAnsweredSchema = Schema.Struct({
  inviteId: CollectiveMembershipIdSchema,
  answer: Schema.Literals(["accepted", "declined"]),
  record: Schema.NullOr(CollectivePersonRecordSchema),
  invitee: ContextIdentitySchema,
})
const CollectivePersonSetSchema = Schema.Struct({
  record: CollectivePersonRecordSchema,
  signer: ContextIdentitySchema,
})
export const CollectiveSpaceCreatedSchema = Schema.Struct({
  spaceId: Schema.NonEmptyString,
  creation: FleetFactJsonValueSchema,
})

const CollectiveGatewayEnrolledSchema = Schema.Struct({
  record: CollectiveGatewayRecordSchema,
  signer: ContextIdentitySchema,
})

const CollectivePolicySetSchema = Schema.Struct({
  record: CollectivePolicyRecordSchema,
  signer: ContextIdentitySchema,
})

export const decodeCollectiveSpaceCreation = Schema.decodeUnknownEffect(
  CollectiveSpaceCreationSchema,
  { onExcessProperty: "error" },
)

const refuse = (message: string) =>
  Effect.fail(journalRefusal("domain_refused", message))

const collectiveOf = (entry: JournalEntry) =>
  entry.scope.kind === "collective"
    ? Effect.succeed(entry.scope.collective)
    : refuse("A collective entry belongs to its collective's stream.")

const inCollectiveOrder = collectiveRecordOrder()
const defineCollectiveKind: typeof defineJournalKind = (definition) =>
  inCollectiveOrder(defineJournalKind(definition))

const collectiveKind = {
  version: COLLECTIVE_KIND_VERSION,
  group: "configuration",
  scope: "collective",
  disclosure: "private",
  subject: () => Effect.succeed(COLLECTIVE_STREAM_SUBJECT),
} as const

const entryPerson = (entry: JournalEntry) =>
  entry.author.kind === "person"
    ? Effect.succeed(entry.author.person)
    : refuse("A person acts for a collective, never the runtime.")

const signedBy = (input: {
  readonly entry: JournalEntry
  readonly record: CollectivePersonRecord
  readonly signer: ContextIdentity
}) =>
  Effect.gen(function* () {
    const collective = yield* collectiveOf(input.entry)
    const actor = yield* entryPerson(input.entry)
    const signer = yield* contextMemberView(input.signer).pipe(Effect.option)
    if (
      actor.contextIdentityId !== input.record.signer.contextIdentityId ||
      input.signer.contextIdentityId !==
        input.record.signer.contextIdentityId ||
      !(yield* verifyCollectivePersonRecord({
        collectiveContextId: collective.collectiveContextId,
        record: input.record,
        signer: Option.getOrNull(signer),
      }).pipe(Effect.orElseSucceed(() => false)))
    )
      return yield* refuse(
        `The record is not signed by a device that was one of ${input.record.signer.contextIdentityId}'s members when it was signed.`,
      )
    return collective
  })

const decodeHeld = Schema.decodeUnknownEffect(
  Schema.fromJsonString(CollectiveContextSchema),
)

const heldCollective = (
  database: SqliteGatewayDatabaseService,
  collective: CollectiveContextRef,
) =>
  Effect.gen(function* () {
    const row = yield* database.db
      .select({ contextJson: outerCollectiveContexts.contextJson })
      .from(outerCollectiveContexts)
      .where(
        eq(
          outerCollectiveContexts.collectiveContextId,
          collective.collectiveContextId,
        ),
      )
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("The collective could not be read."),
        ),
      )
    if (row === undefined)
      return yield* journalRefusal(
        "awaits_record",
        "This computer does not hold the collective yet.",
      )
    return yield* decodeHeld(row.contextJson).pipe(
      Effect.mapError(
        journalPersistence("The held collective could not be decoded."),
      ),
    )
  })

const excludedBefore = (
  database: SqliteGatewayDatabaseService,
  record: Pick<CollectivePersonRecord, "signer" | "signerKeyId" | "signedAt">,
) =>
  readContextIdentity(database, record.signer.contextIdentityId).pipe(
    Effect.mapError(
      journalPersistence(
        "The signer's members could not be read on this computer.",
      ),
    ),
    Effect.map(
      (held) =>
        held !== null &&
        held.members.some(
          (member) =>
            member.kind === "exclusion" &&
            member.keyId === record.signerKeyId &&
            member.signedAt <= record.signedAt,
        ),
    ),
  )

const applyRecord = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly collective: CollectiveContextRef
  readonly record: CollectivePersonRecord
  readonly keep: boolean
}) =>
  Effect.gen(function* () {
    if (yield* excludedBefore(input.database, input.record))
      return yield* refuse(
        `The device that signed it had been removed from ${input.record.signer.contextIdentityId}'s members before it signed.`,
      )
    const held = yield* heldCollective(input.database, input.collective)
    const identity = mergeCollectivePeople(held.identity, [input.record])
    const view = collectivePeopleRoles({ identity })
    const refused = view.refused.find(
      (entry) => entry.record.signature === input.record.signature,
    )
    if (refused !== undefined) return yield* refuse(refused.reason)
    if (!input.keep) return yield* Effect.void
    yield* followCollectiveIn(input.database, held, [input.record]).pipe(
      Effect.mapError(
        journalPersistence("The collective's people could not be written."),
      ),
    )
    return yield* writeCollectiveMembershipsIn(input.database, view).pipe(
      Effect.mapError(
        journalPersistence(
          "The collective's memberships could not be written.",
        ),
      ),
    )
  })

export const checkCollectiveRecord = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly collective: CollectiveContextRef
  readonly record: CollectivePersonRecord
}) => applyRecord({ ...input, keep: false })

const resetCollectiveFolds = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    yield* database.db.delete(outerCollectiveInvites).run()
  }).pipe(
    Effect.mapError(
      journalPersistence("The collective invite folds could not be reset."),
    ),
  )

export const collectiveCreatedKind = defineCollectiveKind({
  ...collectiveKind,
  kind: COLLECTIVE_CREATED,
  opensScope: true,
  consumer:
    "Every computer that holds the collective folds its first admin's signed record and its name from this entry; a person asks who founded the collective and when.",
  continuity: {
    reader: "collective-computers",
    why: "The computers of the collective's members fold its name and first admin from this entry while the computer that founded it is asleep.",
  },
  schema: CollectiveCreatedSchema,
  validate: ({ entry, value }) =>
    Effect.gen(function* () {
      const collective = yield* collectiveOf(entry)
      const actor = yield* entryPerson(entry)
      const identity = value.collective.identity
      const founded = yield* collectivePeopleView({
        identity,
        persons: (id) =>
          id === value.founder.contextIdentityId ? value.founder : undefined,
      }).pipe(Effect.option)
      if (
        identity.collectiveContextId !== collective.collectiveContextId ||
        identity.people.length !== 1 ||
        identity.people[0]?.signer.contextIdentityId !==
          actor.contextIdentityId ||
        Option.isNone(founded)
      )
        return yield* refuse(
          "A collective begins with its founder adding themself as its first admin, signed by one of the founder's own devices.",
        )
      return yield* Effect.void
    }),
  summary: () => "Created the collective and became its first admin.",
  fold: ({ value, database }) =>
    Effect.gen(function* () {
      const held = yield* followCollectiveIn(database, value.collective, [])
      yield* writeCollectiveMembershipsIn(
        database,
        collectivePeopleRoles({ identity: held.identity }),
      )
    }).pipe(
      Effect.mapError(
        journalPersistence(
          "The collective's first admin could not be written.",
        ),
      ),
    ),
  resetFold: resetCollectiveFolds,
})

export const collectiveInviteIssuedKind = defineCollectiveKind({
  ...collectiveKind,
  kind: COLLECTIVE_INVITE_ISSUED,
  consumer:
    "The collective's pending invites fold, which the invitee answers from; the admin-signed record it carries joins the collective's people once the invitee accepts. A person asks who invited whom and when.",
  continuity: {
    reader: "collective-computers",
    why: "The invitee answers the invite from this entry, and the members' computers show it pending, while the computer of the admin who issued it is asleep.",
  },
  schema: CollectiveInviteIssuedSchema,
  validate: ({ entry, value }) =>
    Effect.gen(function* () {
      yield* signedBy({ entry, record: value.record, signer: value.signer })
      if (value.record.role !== "member")
        return yield* refuse("An invite adds its invitee as a member.")
      return yield* Effect.void
    }),
  summary: ({ value }) =>
    `Invited ${value.record.person.contextIdentityId} to the collective.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const collective = yield* collectiveOf(entry)
      yield* applyRecord({
        database,
        collective,
        record: value.record,
        keep: false,
      })
      const pending = yield* database.db
        .select({ inviteId: outerCollectiveInvites.inviteId })
        .from(outerCollectiveInvites)
        .where(
          and(
            eq(
              outerCollectiveInvites.collectiveContextId,
              collective.collectiveContextId,
            ),
            eq(
              outerCollectiveInvites.inviteeContextIdentityId,
              value.record.person.contextIdentityId,
            ),
          ),
        )
        .get()
        .pipe(
          Effect.mapError(
            journalPersistence("The collective invite fold is unreadable."),
          ),
        )
      if (pending !== undefined)
        return yield* refuse("A person holds one pending invite at a time.")
      const member = yield* database.db
        .select({ membershipId: outerCollectiveMemberships.membershipId })
        .from(outerCollectiveMemberships)
        .where(
          and(
            eq(
              outerCollectiveMemberships.collectiveContextId,
              collective.collectiveContextId,
            ),
            eq(
              outerCollectiveMemberships.memberContextIdentityId,
              value.record.person.contextIdentityId,
            ),
            eq(outerCollectiveMemberships.status, "joined"),
          ),
        )
        .get()
        .pipe(
          Effect.mapError(
            journalPersistence("The collective membership fold is unreadable."),
          ),
        )
      if (member !== undefined)
        return yield* refuse("A current member is not invited again.")
      return yield* database.db
        .insert(outerCollectiveInvites)
        .values({
          inviteId: value.record.recordId,
          collectiveContextId: collective.collectiveContextId,
          inviteeContextIdentityId: value.record.person.contextIdentityId,
          inviterContextIdentityId: value.record.signer.contextIdentityId,
          recordJson: canonicalJson(value.record),
          invitedAt: entry.authoredAt,
          issuedEntryId: entry.entryId,
        })
        .onConflictDoNothing()
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "The collective invite fold could not be written.",
            ),
          ),
        )
    }),
  resetFold: resetCollectiveFolds,
})

const decodeIssued = Schema.decodeUnknownEffect(CollectiveInviteIssuedSchema, {
  onExcessProperty: "error",
})

export const collectiveInviteAnsweredKind = defineCollectiveKind({
  ...collectiveKind,
  kind: COLLECTIVE_INVITE_ANSWERED,
  consumer:
    "The collective's people (an accepted invite adds the invitee with the admin-signed record the invite carried) and its pending invites fold; a person asks when someone joined or declined.",
  continuity: {
    reader: "collective-computers",
    why: "The members' computers add the invitee to the collective's people, or drop the invite, while the computer that answered it is asleep.",
  },
  schema: CollectiveInviteAnsweredSchema,
  validate: ({ entry, value }) =>
    Effect.gen(function* () {
      yield* collectiveOf(entry)
      const actor = yield* entryPerson(entry)
      if (
        value.invitee.contextIdentityId !== actor.contextIdentityId ||
        (value.answer === "accepted") !== (value.record !== null) ||
        (value.record !== null &&
          (value.record.recordId !== value.inviteId ||
            value.record.person.contextIdentityId !== actor.contextIdentityId))
      )
        return yield* refuse(
          "An invite is answered by its invitee, and an accepted answer carries the invite's own record.",
        )
      return yield* contextMemberView(value.invitee).pipe(
        Effect.mapError(() =>
          journalRefusal(
            "domain_refused",
            "The invitee's members could not be verified.",
          ),
        ),
        Effect.asVoid,
      )
    }),
  summary: ({ value }) =>
    value.answer === "accepted"
      ? "Accepted the invite and joined the collective."
      : "Declined the invite.",
  fold: ({ entry, value, causes, database }) =>
    Effect.gen(function* () {
      const actor = yield* entryPerson(entry)
      const collective = yield* collectiveOf(entry)
      let issued: CollectivePersonRecord | null = null
      for (const cause of causes) {
        if (
          cause.kind !== COLLECTIVE_INVITE_ISSUED ||
          canonicalJson(cause.scope) !== canonicalJson(entry.scope)
        )
          continue
        const decoded = yield* decodeIssued(cause.value).pipe(
          Effect.mapError((failure) =>
            journalRefusal(
              "invalid_entry",
              "The answered invite is not an exact invite entry.",
              failure,
            ),
          ),
        )
        if (decoded.record.recordId === value.inviteId) issued = decoded.record
      }
      if (
        issued === null &&
        entry.causes.some(
          (ref) => !causes.some((cause) => cause.entryId === ref.factId),
        )
      )
        return yield* journalRefusal(
          "awaits_record",
          "The collective invite this answer cites has not reached this computer.",
        )
      if (
        issued === null ||
        issued.person.contextIdentityId !== actor.contextIdentityId ||
        (value.record !== null &&
          canonicalJson(value.record) !== canonicalJson(issued))
      )
        return yield* refuse(
          "An invite is answered by its invitee, citing the invite it answers.",
        )
      const pendingInvite = and(
        eq(outerCollectiveInvites.inviteId, value.inviteId),
        eq(
          outerCollectiveInvites.collectiveContextId,
          collective.collectiveContextId,
        ),
      )
      const pending = yield* database.db
        .select({ inviteId: outerCollectiveInvites.inviteId })
        .from(outerCollectiveInvites)
        .where(pendingInvite)
        .get()
        .pipe(
          Effect.mapError(
            journalPersistence("The collective invite could not be read."),
          ),
        )
      if (pending === undefined)
        return yield* refuse("An invite is answered once, while it is pending.")
      if (value.answer === "accepted")
        yield* applyRecord({
          database,
          collective,
          record: issued,
          keep: true,
        })
      yield* database.db
        .delete(outerCollectiveInvites)
        .where(pendingInvite)
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "The answered collective invite could not be removed.",
            ),
          ),
        )
      return yield* Effect.void
    }),
  admitted: ({ entry, value, database }) =>
    Effect.gen(function* () {
      if (value.answer !== "accepted") return
      const collective = yield* collectiveOf(entry)
      const actor = yield* entryPerson(entry)
      yield* enqueueCommand(database, {
        commandId: `${COLLECTIVE_SPACE_MOUNTS_COMMAND}:${entry.entryId}`,
        kind: COLLECTIVE_SPACE_MOUNTS_COMMAND,
        sourceEntryId: entry.entryId,
        sourceTaskId: null,
        target: `${collective.collectiveContextId}:${actor.contextIdentityId}`,
        payload: {
          action: "mount_member",
          collectiveContextId: collective.collectiveContextId,
          personId: actor.contextIdentityId,
          createdAt: entry.authoredAt,
        },
      }).pipe(
        Effect.mapError(
          journalPersistence(
            "Mounting the collective's Spaces for its accepted member could not be queued.",
          ),
        ),
      )
    }),
  resetFold: resetCollectiveFolds,
})

export const collectivePersonSetKind = defineCollectiveKind({
  ...collectiveKind,
  kind: COLLECTIVE_PERSON_SET,
  consumer:
    "The collective's people: an admin's device-signed record removes a person or changes their role, and a person's own signed record removes themself; every computer follows the newest list, ordered by signed time. A person asks who changed whose role, and when.",
  continuity: {
    reader: "collective-computers",
    why: "The members' computers follow the newest list of the collective's people and their roles while the computer that changed it is asleep.",
  },
  schema: CollectivePersonSetSchema,
  validate: ({ entry, value }) =>
    signedBy({ entry, record: value.record, signer: value.signer }).pipe(
      Effect.asVoid,
    ),
  summary: ({ value }) =>
    value.record.role === null
      ? value.record.person.contextIdentityId ===
        value.record.signer.contextIdentityId
        ? `${value.record.person.contextIdentityId} left the collective.`
        : `Removed ${value.record.person.contextIdentityId} from the collective.`
      : `Made ${value.record.person.contextIdentityId} ${value.record.role === "admin" ? "an admin" : "a member"}.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const collective = yield* collectiveOf(entry)
      yield* applyRecord({
        database,
        collective,
        record: value.record,
        keep: true,
      })
    }),
  admitted: ({ entry, value, database }) =>
    Effect.gen(function* () {
      if (value.record.role !== null) return
      const collective = yield* collectiveOf(entry)
      yield* enqueueCommand(database, {
        commandId: `${COLLECTIVE_SPACE_MOUNTS_COMMAND}:${entry.entryId}`,
        kind: COLLECTIVE_SPACE_MOUNTS_COMMAND,
        sourceEntryId: entry.entryId,
        sourceTaskId: null,
        target: `${collective.collectiveContextId}:${value.record.person.contextIdentityId}`,
        payload: {
          action: "unmount",
          collectiveContextId: collective.collectiveContextId,
          personId: value.record.person.contextIdentityId,
        },
      }).pipe(
        Effect.mapError(
          journalPersistence(
            "Unmounting the collective's Spaces for a removed member could not be queued.",
          ),
        ),
      )
    }),
  resetFold: resetCollectiveFolds,
})

const actingAdmin = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
}) =>
  Effect.gen(function* () {
    const actor = yield* entryPerson(input.entry)
    const collective = yield* collectiveOf(input.entry)
    const acting = yield* input.database.db
      .select({ admin: outerCollectiveMemberships.admin })
      .from(outerCollectiveMemberships)
      .where(
        and(
          eq(
            outerCollectiveMemberships.collectiveContextId,
            collective.collectiveContextId,
          ),
          eq(
            outerCollectiveMemberships.memberContextIdentityId,
            actor.contextIdentityId,
          ),
          eq(outerCollectiveMemberships.status, "joined"),
        ),
      )
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("The collective membership fold is unreadable."),
        ),
      )
    if (acting?.admin !== true)
      return yield* refuse(
        "Only a current admin of the collective takes this action.",
      )
    return yield* Effect.void
  })

export const collectiveSpaceCreatedKind = defineCollectiveKind({
  ...collectiveKind,
  kind: COLLECTIVE_SPACE_CREATED,
  consumer:
    "A computer verifying a collective Space's configuration reads the admin's device-signed creation decision from this entry; a person asks which admin created a Space for the collective.",
  continuity: {
    reader: "collective-computers",
    why: "The members' computers verify a collective Space's configuration against the admin's signed creation decision while the computer that created it is asleep.",
  },
  schema: CollectiveSpaceCreatedSchema,
  validate: ({ entry, value }) =>
    Effect.gen(function* () {
      const collective = yield* collectiveOf(entry)
      const creation = yield* decodeCollectiveSpaceCreation(
        value.creation,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "The collective Space creation is not an exact signed decision.",
            cause,
          ),
        ),
      )
      if (
        creation.command.owner.collectiveContextId !==
          collective.collectiveContextId ||
        creation.command.actor.contextIdentityId !==
          (yield* entryPerson(entry)).contextIdentityId ||
        creation.result.spaceId !== value.spaceId
      )
        return yield* refuse(
          "A collective Space is created for its own collective by the admin who acted.",
        )
      return yield* Effect.void
    }),
  summary: ({ value }) =>
    `Created the Space ${value.spaceId} for the collective.`,
  fold: ({ entry, database }) => actingAdmin({ database, entry }),
  admitted: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const collective = yield* collectiveOf(entry)
      yield* enqueueCommand(database, {
        commandId: `${COLLECTIVE_SPACE_MOUNTS_COMMAND}:${entry.entryId}`,
        kind: COLLECTIVE_SPACE_MOUNTS_COMMAND,
        sourceEntryId: entry.entryId,
        sourceTaskId: null,
        target: value.spaceId,
        payload: {
          action: "mount",
          collectiveContextId: collective.collectiveContextId,
          spaceId: value.spaceId,
          createdAt: entry.authoredAt,
        },
      }).pipe(
        Effect.mapError(
          journalPersistence(
            "Mounting the new collective Space for local members could not be queued.",
          ),
        ),
      )
    }),
  resetFold: () => Effect.void,
})

type GatewaySide = {
  readonly enrolled: boolean
  readonly signedAt: string
  readonly signature: string
}

const sideOf = (
  enrolled: boolean | null,
  signedAt: string | null,
  signature: string | null,
): GatewaySide | null =>
  enrolled === null || signedAt === null || signature === null
    ? null
    : { enrolled, signedAt, signature }

const newerSide = (held: GatewaySide | null, record: CollectiveGatewayRecord) =>
  held === null ||
  held.signedAt < record.signedAt ||
  (held.signedAt === record.signedAt && held.signature < record.signature)
    ? {
        enrolled: record.enrolled,
        signedAt: record.signedAt,
        signature: record.signature,
      }
    : held

const gatewayStanding = (
  admin: GatewaySide | null,
  gateway: GatewaySide | null,
) => {
  const ended = [admin, gateway]
    .filter((side) => side !== null && !side.enrolled)
    .map((side) => side?.signedAt ?? "")
    .toSorted()
    .at(-1)
  return admin?.enrolled === true && gateway?.enrolled === true
    ? {
        ownedSince:
          admin.signedAt > gateway.signedAt ? admin.signedAt : gateway.signedAt,
        endedAt: null,
      }
    : { ownedSince: null, endedAt: ended ?? null }
}

const gatewaySignedBy = (input: {
  readonly entry: JournalEntry
  readonly record: CollectiveGatewayRecord
  readonly signer: ContextIdentity
}) =>
  Effect.gen(function* () {
    const collective = yield* collectiveOf(input.entry)
    const actor = yield* entryPerson(input.entry)
    const signer = Option.getOrNull(
      yield* contextMemberView(input.signer).pipe(Effect.option),
    )
    if (
      actor.contextIdentityId !== input.record.signer.contextIdentityId ||
      input.signer.contextIdentityId !==
        input.record.signer.contextIdentityId ||
      !(yield* verifyCollectiveGatewayRecord({
        collectiveContextId: collective.collectiveContextId,
        record: input.record,
        signer,
      }).pipe(Effect.orElseSucceed(() => false)))
    )
      return yield* refuse(
        `The record is not signed by a device that was one of ${input.record.signer.contextIdentityId}'s members when it was signed.`,
      )
    return yield* Effect.void
  })

export const collectiveGatewayEnrolledKind = defineCollectiveKind({
  ...collectiveKind,
  kind: COLLECTIVE_GATEWAY_ENROLLED,
  consumer:
    "The computers that may hold the collective's seats and run its Tasks: a Gateway is the collective's once an admin's record and a record signed by that Gateway's own key both enroll it, and either side's newer record ends it. A person asks who enrolled a Gateway and when.",
  continuity: {
    reader: "collective-computers",
    why: "The members' computers know which Gateways may hold the collective's seats and run its Tasks while the computer that enrolled one is asleep.",
  },
  schema: CollectiveGatewayEnrolledSchema,
  validate: ({ entry, value }) =>
    gatewaySignedBy({
      entry,
      record: value.record,
      signer: value.signer,
    }),
  summary: ({ value }) =>
    value.record.enrolled
      ? `Enrolled the Gateway ${value.record.computerId} in the collective.`
      : `Took the Gateway ${value.record.computerId} out of the collective.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const { record } = value
      const collective = yield* collectiveOf(entry)
      if (yield* excludedBefore(database, record))
        return yield* refuse(
          `The device that signed it had been removed from ${record.signer.contextIdentityId}'s members before it signed.`,
        )
      const held = yield* heldCollective(database, collective)
      const asAdmin = collectiveAdminAt(
        collectivePeopleRoles({ identity: held.identity }),
        record.signer.contextIdentityId,
        record.signedAt,
      )
      const signerMembers = yield* contextMemberView(value.signer).pipe(
        Effect.provideService(
          FleetEd25519Verifier,
          webCryptoFleetEd25519Verifier,
        ),
        Effect.option,
      )
      const asGateway =
        Option.isSome(signerMembers) &&
        computerOfMemberKey(
          signerMembers.value,
          record.signerKeyId,
          record.signedAt,
        ) === record.computerId
      if (!asAdmin && !asGateway)
        return yield* refuse(
          `${record.signer.contextIdentityId} was not an admin of the collective when it was signed, so it cannot enroll a Gateway.`,
        )
      const current = yield* database.db
        .select()
        .from(outerCollectiveGateways)
        .where(
          and(
            eq(
              outerCollectiveGateways.collectiveContextId,
              collective.collectiveContextId,
            ),
            eq(outerCollectiveGateways.computerId, record.computerId),
          ),
        )
        .get()
        .pipe(
          Effect.mapError(
            journalPersistence("The collective's Gateways are unreadable."),
          ),
        )
      const heldAdmin = sideOf(
        current?.adminEnrolled ?? null,
        current?.adminSignedAt ?? null,
        current?.adminSignature ?? null,
      )
      const heldGateway = sideOf(
        current?.gatewayEnrolled ?? null,
        current?.gatewaySignedAt ?? null,
        current?.gatewaySignature ?? null,
      )
      const admin = asAdmin ? newerSide(heldAdmin, record) : heldAdmin
      const gateway = asGateway ? newerSide(heldGateway, record) : heldGateway
      const row = {
        adminEnrolled: admin?.enrolled ?? null,
        adminSignedAt: admin?.signedAt ?? null,
        adminSignature: admin?.signature ?? null,
        gatewayEnrolled: gateway?.enrolled ?? null,
        gatewaySignedAt: gateway?.signedAt ?? null,
        gatewaySignature: gateway?.signature ?? null,
        ...gatewayStanding(admin, gateway),
      }
      return yield* database.db
        .insert(outerCollectiveGateways)
        .values({
          collectiveContextId: collective.collectiveContextId,
          computerId: record.computerId,
          ...row,
        })
        .onConflictDoUpdate({
          target: [
            outerCollectiveGateways.collectiveContextId,
            outerCollectiveGateways.computerId,
          ],
          set: row,
        })
        .run()
        .pipe(
          Effect.andThen(
            publishRecordsChanges(database, [{ scope: "computers" }]),
          ),
          Effect.andThen(bumpManagedPolicyRevision(database)),
          Effect.asVoid,
          Effect.mapError(
            journalPersistence(
              "The collective's Gateways could not be written.",
            ),
          ),
        )
    }),
  resetFold: (database) =>
    database.db
      .delete(outerCollectiveGateways)
      .run()
      .pipe(
        Effect.andThen(bumpManagedPolicyRevision(database)),
        Effect.asVoid,
        Effect.mapError(
          journalPersistence("The collective's Gateways could not be reset."),
        ),
      ),
})

const policySignedBy = (input: {
  readonly entry: JournalEntry
  readonly record: CollectivePolicyRecord
  readonly signer: ContextIdentity
}) =>
  Effect.gen(function* () {
    const collective = yield* collectiveOf(input.entry)
    const actor = yield* entryPerson(input.entry)
    const signer = Option.getOrNull(
      yield* contextMemberView(input.signer).pipe(Effect.option),
    )
    if (
      actor.contextIdentityId !== input.record.signer.contextIdentityId ||
      input.signer.contextIdentityId !==
        input.record.signer.contextIdentityId ||
      !(yield* verifyCollectivePolicyRecord({
        collectiveContextId: collective.collectiveContextId,
        record: input.record,
        signer,
      }).pipe(Effect.orElseSucceed(() => false)))
    )
      return yield* refuse(
        `The record is not signed by a device that was one of ${input.record.signer.contextIdentityId}'s members when it was signed.`,
      )
    return yield* Effect.void
  })

export const collectivePolicySetKind = defineCollectiveKind({
  ...collectiveKind,
  kind: COLLECTIVE_POLICY_SET,
  consumer:
    "The collective's policy, which limits what its Spaces and the Gateways it owns may do: an admin's device-signed record, and the newest by signed time wins. It is kept as written, so a computer that cannot read it stops only the collective's Spaces. A person asks who set the policy and when.",
  continuity: {
    reader: "collective-computers",
    why: "The members' computers hold the collective's Spaces and Gateways to the newest policy while the computer of the admin who set it is asleep.",
  },
  schema: CollectivePolicySetSchema,
  validate: ({ entry, value }) =>
    policySignedBy({ entry, record: value.record, signer: value.signer }),
  summary: () => "Set the collective's policy.",
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const { record } = value
      const collective = yield* collectiveOf(entry)
      if (yield* excludedBefore(database, record))
        return yield* refuse(
          `The device that signed it had been removed from ${record.signer.contextIdentityId}'s members before it signed.`,
        )
      const held = yield* heldCollective(database, collective)
      if (
        !collectiveAdminAt(
          collectivePeopleRoles({ identity: held.identity }),
          record.signer.contextIdentityId,
          record.signedAt,
        )
      )
        return yield* refuse(
          `${record.signer.contextIdentityId} was not an admin of the collective when it was signed, so it cannot set the collective's policy.`,
        )
      const current = yield* database.db
        .select({
          signedAt: outerCollectivePolicies.signedAt,
          signature: outerCollectivePolicies.signature,
        })
        .from(outerCollectivePolicies)
        .where(
          eq(
            outerCollectivePolicies.collectiveContextId,
            collective.collectiveContextId,
          ),
        )
        .get()
        .pipe(
          Effect.mapError(
            journalPersistence("The collective's policy is unreadable."),
          ),
        )
      if (
        current !== undefined &&
        (current.signedAt > record.signedAt ||
          (current.signedAt === record.signedAt &&
            current.signature >= record.signature))
      )
        return yield* Effect.void
      const row = {
        policyJson: canonicalJson(record.policy),
        signedAt: record.signedAt,
        signature: record.signature,
      }
      return yield* database.db
        .insert(outerCollectivePolicies)
        .values({
          collectiveContextId: collective.collectiveContextId,
          ...row,
        })
        .onConflictDoUpdate({
          target: outerCollectivePolicies.collectiveContextId,
          set: row,
        })
        .run()
        .pipe(
          Effect.andThen(bumpManagedPolicyRevision(database)),
          Effect.asVoid,
          Effect.mapError(
            journalPersistence("The collective's policy could not be written."),
          ),
        )
    }),
  resetFold: (database) =>
    database.db
      .delete(outerCollectivePolicies)
      .run()
      .pipe(
        Effect.andThen(bumpManagedPolicyRevision(database)),
        Effect.asVoid,
        Effect.mapError(
          journalPersistence("The collective's policy could not be reset."),
        ),
      ),
})

export const collectiveKinds = [
  collectiveCreatedKind,
  collectiveInviteIssuedKind,
  collectiveInviteAnsweredKind,
  collectivePersonSetKind,
  collectiveSpaceCreatedKind,
  collectiveGatewayEnrolledKind,
  collectivePolicySetKind,
] as const
