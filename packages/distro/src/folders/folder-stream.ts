import { createHash } from "node:crypto"
import { personRef } from "@outer/gate/contracts/context-identity"
import type {
  FleetFactJsonValue,
  FleetFactRef,
} from "@outer/gate/contracts/fleet-fact"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import {
  type FolderAuthority,
  type FolderCaptureSource,
  SpaceFolderError,
  SpaceFolderMentionHandleSchema,
  type SpaceFolderRestriction,
  SpaceFolderSchema,
} from "@outer/gate/contracts/space-folders"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, isNotNull } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import { sha256Hex } from "#outer/crypto/hash"
import {
  outerFolderFetchGrants,
  outerSpaceFolderCredentialBindings,
  outerSpaceFolderRestrictions,
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  bindingsLeaving,
  retractTaskFolderBindings,
} from "#outer/folders/task-folder-bindings"
import { restrictionNames, subjectKey } from "#outer/folders/repository/shared"
import { Journal, type JournalCommitError } from "#outer/journal/journal"
import { readJournalContent, type JournalContent } from "#outer/journal/content"
import {
  journalPersistence,
  journalRefusal,
  requireJournalCause,
  rejectedJournalEntry,
  journalSpaceScope,
  type JournalEntry,
  journalReadableRecordSchemaVersions,
} from "#outer/journal/entry"
import { defineJournalKind, type JournalKind } from "#outer/journal/registry"
import {
  mergeableSettingOutranks,
  replacesPreviousRevision,
} from "#outer/journal/mergeable-setting"
import {
  readAuthorEntries,
  readJournalEntries,
  readObjectStream,
} from "#outer/journal/record-reads"
import { canonicalJson } from "@outer/utils/canonical-json"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import {
  descendsFrom,
  followFolderHeadObject,
  moveFolderHead,
  readFolderHead,
  readFolderHeadRow,
  restoreFolderHead,
} from "#outer/folders/folder-head-objects"
import { FolderHeads, type FolderHeadInput } from "#outer/folders/folder-heads"
import { announceFolderHead } from "#outer/folders/folder-head-changes"
import { announceTaskVersion } from "#outer/folders/task-version-changes"
import {
  FOLDER_ATTACHMENT_SET,
  FOLDER_AUTHORITY_SET,
  FOLDER_REMOTES_SET,
  FOLDER_RESTRICTION_SET,
  FOLDER_VERSION_BUNDLED,
  FOLDER_SYNCED,
  FOLDER_SYNCED_VERSION,
  FOLDER_HANDLE_SET,
  FOLDER_HANDLE_SET_VERSION,
  FOLDER_HEAD_ADVANCED,
  FOLDER_KIND_VERSION,
  FOLDER_REGISTERED,
  FOLDER_REVOKED,
  FOLDER_VERSION_RECORDED,
  FOLDER_VERSION_RECORDED_VERSION,
  FolderAttachmentSetSchema,
  FolderAuthoritySetSchema,
  FolderRemotesSetSchema,
  FolderRestrictionSetSchema,
  FolderVersionBundledSchema,
  FolderSyncedSchema,
  FolderHandleSetSchema,
  FolderHeadAdvancedSchema,
  FolderRegisteredSchema,
  FolderRevokedSchema,
  FolderVersionRecordedSchema,
  folderEntryVersion,
  folderSubject,
  folderHandleSubject,
  folderLineageSubject,
  type FolderAttachmentSet,
  type FolderRestrictionSet,
  type FolderSynced,
  type FolderVersionRecord,
} from "#outer/folders/folder-entry"

const FolderNamesSchema = Schema.Struct({
  displayName: SpaceFolderSchema.fields.displayName,
  mentionHandle: SpaceFolderMentionHandleSchema,
})

const refuse = (message: string) =>
  Effect.fail(journalRefusal("domain_refused", message))

const decodeWith =
  <A, I>(schema: Schema.Codec<A, I>, what: string) =>
  (value: unknown) =>
    Schema.decodeUnknownEffect(schema)(value, {
      onExcessProperty: "error",
    }).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          `A Folder stream ${what} is not an exact current contract.`,
          cause,
        ),
      ),
    )

function contentOf(content: JournalContent, entry: JournalEntry) {
  const digest = entry.content[0]
  const value = digest === undefined ? undefined : content.get(digest)
  return value === undefined
    ? Effect.fail(
        journalRefusal(
          "content_missing",
          `Folder stream entry ${entry.entryId} arrived without the content it carries.`,
        ),
      )
    : Effect.succeed(value)
}

type VersionRules = {
  readonly digest: string | null
  readonly revision: number
  readonly text: string | null
} | null

const decodeComputerIdOption = Schema.decodeUnknownOption(ComputerIdSchema)

const decodeRemoteDescriptorOption = Schema.decodeUnknownOption(
  Schema.Struct({ remote: Schema.String }),
)

export function effectiveRegisteredAuthority(input: {
  readonly authority?: FolderAuthority | undefined
  readonly role: "space_folder" | "owner_folder" | null
  readonly descriptor: unknown
  readonly source?: FolderCaptureSource | undefined
}): FolderAuthority {
  if (input.authority !== undefined) return input.authority
  if (input.role === "space_folder") return { kind: "lead" }
  if (Option.isSome(decodeRemoteDescriptorOption(input.descriptor)))
    return { kind: "remote" }
  if (input.source !== undefined) {
    const computerId = decodeComputerIdOption(input.source.computerId)
    if (Option.isSome(computerId))
      return { kind: "computer", computerId: computerId.value }
  }
  return { kind: "lead" }
}

function versionRow(
  version: FolderVersionRecord,
  producerRootId: string | null,
  rules: VersionRules,
) {
  return {
    rulesDigest: rules?.digest ?? null,
    rulesRevision: rules?.revision ?? null,
    rulesText: rules?.text ?? null,
    versionId: version.ref.versionId,
    folderId: version.ref.folderId,
    ordinal: version.ref.ordinal,
    folderGeneration: version.ref.folderGeneration,
    parentVersionId: version.parentVersionId,
    kindId: version.ref.kindId,
    descriptorSchemaVersion: version.ref.descriptorSchemaVersion,
    providerProtocolVersion: version.ref.providerProtocolVersion,
    providerArtifactFingerprint: version.ref.providerArtifactFingerprint,
    providerRefFormatVersion: version.ref.providerRefFormatVersion,
    providerRefDigest: version.ref.providerRefDigest,
    providerRefJson: JSON.stringify(version.ref.providerRef),
    providerAttestationJson: JSON.stringify(version.ref.providerAttestation),
    producerTaskId: version.producerTaskId,
    producerRootId,
    settlementReceiptId: version.settlementReceiptId,
    restoredFromVersionId: version.restoredFromVersionId,
    createdAt: version.createdAt,
  }
}

export function recordVersion(
  database: SqliteGatewayDatabaseService,
  version: FolderVersionRecord,
  producerRootId: string | null = null,
  rules: VersionRules = null,
) {
  const row = versionRow(version, producerRootId, rules)
  const insert = database.db.insert(outerSpaceFolderVersions).values(row)
  return (
    rules === null
      ? insert.onConflictDoNothing()
      : insert.onConflictDoUpdate({
          target: outerSpaceFolderVersions.versionId,
          set: {
            rulesDigest: row.rulesDigest,
            rulesRevision: row.rulesRevision,
            rulesText: row.rulesText,
          },
        })
  )
    .run()
    .pipe(
      Effect.asVoid,
      Effect.mapError(
        journalPersistence("A Folder version could not be recorded."),
      ),
    )
}

function readVersionRules(
  database: SqliteGatewayDatabaseService,
  folderId: string,
  versionId: string,
) {
  return database.db
    .select({
      digest: outerSpaceFolderVersions.rulesDigest,
      revision: outerSpaceFolderVersions.rulesRevision,
      text: outerSpaceFolderVersions.rulesText,
    })
    .from(outerSpaceFolderVersions)
    .where(
      and(
        eq(outerSpaceFolderVersions.folderId, folderId),
        eq(outerSpaceFolderVersions.versionId, versionId),
      ),
    )
    .get()
    .pipe(
      Effect.mapError(
        journalPersistence("A Folder version's rules are unreadable."),
      ),
      Effect.flatMap((row) =>
        row === undefined
          ? Effect.fail(
              journalRefusal(
                "awaits_record",
                `The Folder's parent version ${versionId} has not reached this computer.`,
              ),
            )
          : Effect.succeed({
              digest: row.digest,
              revision: row.revision ?? 0,
              text: row.text,
            }),
      ),
    )
}

function readRulesText(
  database: SqliteGatewayDatabaseService,
  folderId: string,
  digest: string,
) {
  return database.db
    .select({ text: outerSpaceFolderVersions.rulesText })
    .from(outerSpaceFolderVersions)
    .where(
      and(
        eq(outerSpaceFolderVersions.folderId, folderId),
        eq(outerSpaceFolderVersions.rulesDigest, digest),
        isNotNull(outerSpaceFolderVersions.rulesText),
      ),
    )
    .get()
    .pipe(
      Effect.map((row) => row?.text ?? null),
      Effect.mapError(
        journalPersistence("A Folder version's rules text is unreadable."),
      ),
    )
}

const handleSetVersions = journalReadableRecordSchemaVersions(
  FOLDER_HANDLE_SET,
  FOLDER_HANDLE_SET_VERSION,
)

const keptHandle = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: JournalEntry["scope"]
  readonly folderId: string
}) =>
  Effect.gen(function* () {
    const entries = yield* readAuthorEntries({
      database: input.database,
      scope: input.scope,
      group: "folder",
      recordSchemaVersions: handleSetVersions,
      subject: folderHandleSubject(input.folderId),
    })
    let kept: {
      readonly entry: JournalEntry
      readonly revision: number
    } | null = null
    for (const entry of entries) {
      if (entry.kind !== FOLDER_HANDLE_SET || entry.stream !== null) continue
      const value = yield* decodeWith(
        FolderHandleSetSchema,
        "handle",
      )(entry.value)
      if (
        kept === null ||
        mergeableSettingOutranks(
          { revision: value.revision, entryId: entry.entryId },
          { revision: kept.revision, entryId: kept.entry.entryId },
        )
      )
        kept = { entry, revision: value.revision }
    }
    return kept
  })

const applyKeptHandle = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: JournalEntry["scope"]
  readonly folderId: string
}) =>
  Effect.gen(function* () {
    const kept = yield* keptHandle(input)
    if (kept === null) return
    const content = yield* readJournalContent({
      database: input.database,
      digests: kept.entry.content,
    })
    const names = yield* decodeWith(
      Schema.Union([SpaceFolderMentionHandleSchema, FolderNamesSchema]),
      "mention handle",
    )(yield* contentOf(content, kept.entry))
    yield* input.database.db
      .update(outerSpaceFolders)
      .set(
        Schema.is(SpaceFolderMentionHandleSchema)(names)
          ? { mentionHandle: names }
          : names,
      )
      .where(eq(outerSpaceFolders.folderId, input.folderId))
      .run()
      .pipe(
        Effect.mapError(
          journalPersistence("A Folder mention handle could not be folded."),
        ),
      )
  })

const writtenHere = (entry: JournalEntry, localComputerId: string | null) =>
  localComputerId === null ||
  entry.writtenBy.computer.computerId === localComputerId

export { bindingsLeaving }

const restrictionSpaceOwner = (
  database: SqliteGatewayDatabaseService,
  spaceId: string,
  fallback: OwnerPrincipalRef,
) =>
  database.db
    .select({
      kind: outerUserSpaces.ownerPrincipalKind,
      id: outerUserSpaces.ownerPrincipalId,
    })
    .from(outerUserSpaces)
    .where(eq(outerUserSpaces.id, spaceId))
    .get()
    .pipe(
      Effect.map((row): OwnerPrincipalRef => {
        if (row === undefined) return fallback
        return row.kind === "collective"
          ? { kind: "collective", collectiveContextId: row.id }
          : { kind: "context_identity", contextIdentityId: row.id }
      }),
    )

const applyFolderRevocation = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly folderId: string
    readonly generation: number
    readonly revocationReceiptId: string
    readonly revokedAt: string
  },
) =>
  Effect.gen(function* () {
    const { folderId, generation, revocationReceiptId, revokedAt } = input
    yield* database.db
      .update(outerSpaceFolders)
      .set({
        status: "revoked",
        generation,
        revocationReceiptId,
        revokedAt,
      })
      .where(eq(outerSpaceFolders.folderId, folderId))
      .run()
    yield* database.db
      .update(outerSpaceFolderCredentialBindings)
      .set({
        generation,
        revokedAt,
        status: "revoked",
        updatedAt: revokedAt,
      })
      .where(
        and(
          eq(outerSpaceFolderCredentialBindings.folderId, folderId),
          eq(outerSpaceFolderCredentialBindings.status, "active"),
        ),
      )
      .run()
    yield* database.db
      .update(outerFolderFetchGrants)
      .set({ status: "revoked", revokedAt })
      .where(
        and(
          eq(outerFolderFetchGrants.folderId, folderId),
          eq(outerFolderFetchGrants.status, "active"),
        ),
      )
      .run()
    yield* retractTaskFolderBindings(database, {
      folderId,
      status: "revoked",
      includeReleasedRows: true,
      retireEditCopies: true,
      at: revokedAt,
    })
  }).pipe(
    Effect.mapError(
      journalPersistence("A Folder revocation could not be folded."),
    ),
  )

const applyFolderDetachment = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly folderId: string
    readonly spaceId: string
    readonly at: string
  },
) =>
  retractTaskFolderBindings(database, {
    folderId: input.folderId,
    spaceId: input.spaceId,
    status: "released",
    retireEditCopies: true,
    at: input.at,
  }).pipe(
    Effect.asVoid,
    Effect.mapError(
      journalPersistence("A Folder detachment could not be folded."),
    ),
  )

const applyFolderRestrictionRow = (
  database: SqliteGatewayDatabaseService,
  restriction: SpaceFolderRestriction,
) =>
  Effect.gen(function* () {
    const key = subjectKey(restriction.subject)
    const restrictionJson = JSON.stringify(restriction)
    if (restriction.status === "active") {
      yield* database.db
        .update(outerSpaceFolderRestrictions)
        .set({
          status: "revoked",
          revokedAt: restriction.createdAt,
        })
        .where(
          and(
            eq(outerSpaceFolderRestrictions.folderId, restriction.folderId),
            eq(
              outerSpaceFolderRestrictions.subjectKind,
              restriction.subject.kind,
            ),
            eq(outerSpaceFolderRestrictions.subjectKey, key),
            eq(outerSpaceFolderRestrictions.status, "active"),
          ),
        )
        .run()
      yield* database.db
        .insert(outerSpaceFolderRestrictions)
        .values({
          createdAt: restriction.createdAt,
          effect: restriction.effect,
          receiptId: restriction.receiptId,
          folderId: restriction.folderId,
          restrictionId: restriction.restrictionId,
          restrictionJson,
          revokedAt: null,
          spaceId: restriction.spaceId,
          status: "active",
          subjectKey: key,
          subjectKind: restriction.subject.kind,
        })
        .onConflictDoUpdate({
          target: outerSpaceFolderRestrictions.restrictionId,
          set: {
            status: "active",
            revokedAt: null,
            restrictionJson,
          },
        })
        .run()
      return
    }
    const existing = yield* database.db
      .select({ restrictionId: outerSpaceFolderRestrictions.restrictionId })
      .from(outerSpaceFolderRestrictions)
      .where(
        eq(
          outerSpaceFolderRestrictions.restrictionId,
          restriction.restrictionId,
        ),
      )
      .get()
    if (existing !== undefined) {
      yield* database.db
        .update(outerSpaceFolderRestrictions)
        .set({
          status: "revoked",
          revokedAt: restriction.revokedAt,
          restrictionJson,
        })
        .where(
          eq(
            outerSpaceFolderRestrictions.restrictionId,
            restriction.restrictionId,
          ),
        )
        .run()
    } else {
      yield* database.db
        .insert(outerSpaceFolderRestrictions)
        .values({
          createdAt: restriction.createdAt,
          effect: restriction.effect,
          receiptId: restriction.receiptId,
          folderId: restriction.folderId,
          restrictionId: restriction.restrictionId,
          restrictionJson,
          revokedAt: restriction.revokedAt,
          spaceId: restriction.spaceId,
          status: "revoked",
          subjectKey: key,
          subjectKind: restriction.subject.kind,
        })
        .onConflictDoNothing()
        .run()
    }
    yield* database.db
      .update(outerSpaceFolderRestrictions)
      .set({
        status: "revoked",
        revokedAt: restriction.revokedAt ?? restriction.createdAt,
      })
      .where(
        and(
          eq(outerSpaceFolderRestrictions.folderId, restriction.folderId),
          eq(
            outerSpaceFolderRestrictions.subjectKind,
            restriction.subject.kind,
          ),
          eq(outerSpaceFolderRestrictions.subjectKey, key),
          eq(outerSpaceFolderRestrictions.status, "active"),
        ),
      )
      .run()
  }).pipe(
    Effect.mapError(
      journalPersistence("A Folder restriction could not be folded."),
    ),
  )

const retractRestrictedFolderBindings = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly restriction: SpaceFolderRestriction
    readonly fallbackOwner: OwnerPrincipalRef
  },
) =>
  Effect.gen(function* () {
    const owner = yield* restrictionSpaceOwner(
      database,
      input.restriction.spaceId,
      input.fallbackOwner,
    )
    const restricted = {
      subjectKind: input.restriction.subject.kind,
      subjectKey: subjectKey(input.restriction.subject),
    }
    yield* retractTaskFolderBindings(database, {
      folderId: input.restriction.folderId,
      taskFilter: (task) =>
        restrictionNames(restricted, personRef(task.personId), owner),
      status: "released",
      retireEditCopies: true,
      at: input.restriction.createdAt,
    })
  }).pipe(
    Effect.mapError(
      journalPersistence(
        "Bindings for a restricted Folder could not be retracted.",
      ),
    ),
  )

type StreamSideEffects = {
  readonly attachments: Map<
    string,
    {
      readonly attachedBy: FolderAttachmentSet["attachedBy"]
      readonly at: string
    }
  >
  readonly restrictions: Map<
    string,
    {
      readonly restriction: FolderRestrictionSet["restriction"]
      readonly fallbackOwner: OwnerPrincipalRef
    }
  >
}

const applyEntry = (input: {
  readonly entry: JournalEntry
  readonly content: JournalContent
  readonly database: SqliteGatewayDatabaseService
  readonly head: string | null
  readonly localComputerId: string | null
  readonly checksBase: boolean
  readonly deferred?: StreamSideEffects
}) =>
  Effect.gen(function* () {
    const { entry, content, database } = input
    if (entry.scope.kind !== "space")
      return yield* refuse("A Folder stream belongs to one Space.")
    const folderId = entry.subject
    if (entry.kind === FOLDER_REGISTERED) {
      const value = yield* decodeWith(
        FolderRegisteredSchema,
        "registration",
      )(entry.value)
      const names = yield* decodeWith(
        FolderNamesSchema,
        "name",
      )(yield* contentOf(content, entry))
      const effectiveAuthority = effectiveRegisteredAuthority({
        role: value.role,
        descriptor: value.descriptor,
        source: value.source,
      })
      const row = {
        folderId,
        spaceId: entry.scope.space.spaceId,
        family: value.family,
        kindId: value.kindId,
        mentionHandle: names.mentionHandle,
        displayName: names.displayName,
        descriptorJson: JSON.stringify(value.descriptor),
        descriptorSchemaVersion: value.descriptorSchemaVersion,
        providerProtocolVersion: value.providerProtocolVersion,
        providerArtifactFingerprint: value.providerArtifactFingerprint,
        providerRefFormatVersion: value.providerRefFormatVersion,
        writerPolicy: value.writerPolicy,
        boundaryRequirementJson:
          value.boundaryRequirement === null
            ? null
            : JSON.stringify(value.boundaryRequirement),
        status: "active" as const,
        generation: value.generation,
        registeredByJson: JSON.stringify(value.registeredBy),
        registrationReceiptId: value.registrationReceiptId,
        registeredAt: value.registeredAt,
        revocationReceiptId: null,
        revokedAt: null,
        role: value.role,
        authorityKind: effectiveAuthority.kind,
        authorityComputerId:
          effectiveAuthority.kind === "computer"
            ? effectiveAuthority.computerId
            : null,
        remotesJson: null,
      }
      yield* database.db
        .insert(outerSpaceFolders)
        .values(row)
        .onConflictDoUpdate({
          target: outerSpaceFolders.folderId,
          set: row,
        })
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence("A Folder registration could not be folded."),
          ),
        )
      yield* applyKeptHandle({ database, scope: entry.scope, folderId })
      if (value.baseline === null) return null
      if (
        value.baseline.ref.folderId !== folderId ||
        value.baseline.parentVersionId !== null
      )
        return yield* refuse(
          "A Folder's baseline version belongs to it and has no parent.",
        )
      yield* recordVersion(database, value.baseline, null, {
        digest: null,
        revision: 0,
        text: null,
      })
      yield* moveFolderHead(database, value.baseline)
      return value.baseline.ref.versionId
    }
    if (entry.kind === FOLDER_HEAD_ADVANCED) {
      const value = yield* decodeWith(
        FolderHeadAdvancedSchema,
        "head advance",
      )(entry.value)
      const here = writtenHere(entry, input.localComputerId)
      if (here && input.checksBase && value.expectedVersionId !== input.head)
        return yield* refuse(
          `The head advance expected version ${value.expectedVersionId}, but the Folder head is ${input.head ?? "absent"}; a moved base integrates instead of overwriting.`,
        )
      const parent = yield* readVersionRules(
        database,
        folderId,
        value.expectedVersionId,
      )
      const text =
        value.rules === null
          ? null
          : entry.content.length === 1
            ? yield* decodeWith(
                Schema.String,
                "rules text",
              )(yield* contentOf(content, entry))
            : (value.rulesText ??
              (value.rules === parent.digest
                ? parent.text
                : yield* readRulesText(database, folderId, value.rules)))
      if (value.rules !== null && text === null)
        return yield* refuse(
          `The head advance names rules ${value.rules} whose text neither it nor this Folder's history carries.`,
        )
      if (
        value.rules !== null &&
        text !== null &&
        value.rules.startsWith("sha256:") &&
        `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}` !==
          value.rules
      )
        return yield* refuse(
          `The head advance carries rules text whose digest does not match ${value.rules}.`,
        )
      yield* recordVersion(database, value.version, null, {
        digest: value.rules,
        revision:
          value.rules === parent.digest ? parent.revision : parent.revision + 1,
        text,
      })
      if (!here) return input.head
      yield* moveFolderHead(database, value.version)
      return value.version.ref.versionId
    }
    if (entry.kind === FOLDER_REVOKED) {
      const value = yield* decodeWith(
        FolderRevokedSchema,
        "revocation",
      )(entry.value)
      yield* applyFolderRevocation(database, {
        folderId,
        generation: value.generation,
        revocationReceiptId: value.revocationReceiptId,
        revokedAt: value.revokedAt,
      })
      return input.head
    }
    if (entry.kind === FOLDER_ATTACHMENT_SET) {
      const value = yield* decodeWith(
        FolderAttachmentSetSchema,
        "attachment",
      )(entry.value)
      if (input.deferred !== undefined) {
        input.deferred.attachments.set(value.spaceId, {
          attachedBy: value.attachedBy,
          at: entry.authoredAt,
        })
      } else if (value.attachedBy === null) {
        yield* applyFolderDetachment(database, {
          folderId,
          spaceId: value.spaceId,
          at: entry.authoredAt,
        })
      }
      return input.head
    }
    if (entry.kind === FOLDER_RESTRICTION_SET) {
      const value = yield* decodeWith(
        FolderRestrictionSetSchema,
        "restriction",
      )(entry.value)
      if (value.restriction.folderId !== folderId)
        return yield* refuse(
          "A Folder restriction belongs to the Folder stream it names.",
        )
      yield* applyFolderRestrictionRow(database, value.restriction)
      const restrictionKey = `${value.restriction.subject.kind}\0${subjectKey(value.restriction.subject)}`
      if (input.deferred !== undefined) {
        input.deferred.restrictions.set(restrictionKey, {
          restriction: value.restriction,
          fallbackOwner: entry.writtenBy.owner,
        })
      } else if (value.restriction.status === "active") {
        yield* retractRestrictedFolderBindings(database, {
          restriction: value.restriction,
          fallbackOwner: entry.writtenBy.owner,
        })
      }
      return input.head
    }
    if (entry.kind === FOLDER_AUTHORITY_SET) {
      const value = yield* decodeWith(
        FolderAuthoritySetSchema,
        "authority",
      )(entry.value)
      yield* database.db
        .update(outerSpaceFolders)
        .set({
          authorityKind: value.authority.kind,
          authorityComputerId:
            value.authority.kind === "computer"
              ? value.authority.computerId
              : null,
          ...(value.remotes === undefined
            ? {}
            : { remotesJson: JSON.stringify(value.remotes) }),
        })
        .where(eq(outerSpaceFolders.folderId, folderId))
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "A Folder authority change could not be folded.",
            ),
          ),
        )
      return input.head
    }
    if (entry.kind === FOLDER_REMOTES_SET) {
      const value = yield* decodeWith(
        FolderRemotesSetSchema,
        "remotes",
      )(entry.value)
      yield* database.db
        .update(outerSpaceFolders)
        .set({
          remotesJson: JSON.stringify(value.remotes),
        })
        .where(eq(outerSpaceFolders.folderId, folderId))
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence("A Folder's remotes could not be folded."),
          ),
        )
      return input.head
    }
    if (entry.kind === FOLDER_VERSION_BUNDLED) {
      const value = yield* decodeWith(
        FolderVersionBundledSchema,
        "version bundle",
      )(entry.value)
      yield* database.db
        .update(outerSpaceFolderVersions)
        .set({
          leadBundleJson: JSON.stringify(value.leadBundle),
        })
        .where(
          and(
            eq(outerSpaceFolderVersions.folderId, folderId),
            eq(outerSpaceFolderVersions.versionId, value.versionId),
          ),
        )
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "A Folder version's Lead bundle could not be folded.",
            ),
          ),
        )
      return input.head
    }
    return yield* refuse("A Folder stream carries only Folder kinds.")
  })

const streamContent = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly stream: ReadonlyArray<JournalEntry>
}) =>
  readJournalContent({
    database: input.database,
    digests: input.stream.flatMap((entry) =>
      entry.group === "folder" ? entry.content : [],
    ),
  })

const foldFolderStream = (input: {
  readonly stream: ReadonlyArray<JournalEntry>
  readonly database: SqliteGatewayDatabaseService
  readonly localComputerId: string | null
}) =>
  Effect.gen(function* () {
    const stream = input.stream.filter((entry) => entry.group === "folder")
    const first = stream[0]
    if (first === undefined) return yield* Effect.void
    if (first.kind !== FOLDER_REGISTERED)
      return yield* refuse("A Folder stream begins with its registration.")
    const content = yield* streamContent({
      database: input.database,
      stream,
    })
    const held = yield* readFolderHeadRow(input.database, first.subject)
    const before = held?.versionId ?? null
    let head: string | null = null
    const deferred: StreamSideEffects = {
      attachments: new Map(),
      restrictions: new Map(),
    }
    for (const entry of stream)
      head = yield* applyEntry({
        entry,
        content,
        database: input.database,
        head,
        localComputerId: input.localComputerId,
        checksBase: false,
        deferred,
      })
    for (const [spaceId, state] of deferred.attachments)
      if (state.attachedBy === null)
        yield* applyFolderDetachment(input.database, {
          folderId: first.subject,
          spaceId,
          at: state.at,
        })
    for (const { restriction, fallbackOwner } of deferred.restrictions.values())
      if (restriction.status === "active")
        yield* retractRestrictedFolderBindings(input.database, {
          restriction,
          fallbackOwner,
        })
    if (
      yield* followFolderHeadObject(input.database, {
        owner: leadOwnerId(first.record.body.owner),
        folderId: first.subject,
      })
    )
      return yield* Effect.void
    if (
      held !== undefined &&
      head !== null &&
      head !== held.versionId &&
      !(yield* descendsFrom(input.database, {
        versionId: head,
        ancestor: held.versionId,
      }))
    )
      return yield* restoreFolderHead(input.database, held)
    const last = stream.at(-1) ?? first
    if (head !== null && head !== before && first.scope.kind === "space")
      yield* announceFolderHead(input.database, {
        folderId: first.subject,
        spaceId: first.scope.space.spaceId,
        versionId: head,
        parentVersionId: before,
        admittedByComputerId: last.writtenBy.computer.computerId,
      })
    return yield* Effect.void
  })

const extendFolderStream = (input: {
  readonly entry: JournalEntry
  readonly database: SqliteGatewayDatabaseService
  readonly localComputerId: string | null
}) =>
  Effect.gen(function* () {
    const content = yield* streamContent({
      database: input.database,
      stream: [input.entry],
    })
    const before =
      input.entry.kind === FOLDER_REGISTERED
        ? null
        : yield* readFolderHead(input.database, input.entry.subject)
    const head = yield* applyEntry({
      entry: input.entry,
      content,
      database: input.database,
      head: before,
      localComputerId: input.localComputerId,
      checksBase: true,
    })
    if (
      input.entry.kind === FOLDER_HEAD_ADVANCED &&
      !writtenHere(input.entry, input.localComputerId)
    ) {
      yield* followFolderHeadObject(input.database, {
        owner: leadOwnerId(input.entry.record.body.owner),
        folderId: input.entry.subject,
        neverBack: true,
      })
      return
    }
    const toldAtOnce =
      input.entry.kind === FOLDER_REGISTERED
        ? (yield* decodeWith(
            FolderRegisteredSchema,
            "registration",
          )(input.entry.value)).role === "owner_folder"
        : input.entry.kind === FOLDER_HEAD_ADVANCED
    if (
      toldAtOnce &&
      head !== null &&
      head !== before &&
      input.entry.scope.kind === "space"
    )
      yield* announceFolderHead(input.database, {
        folderId: input.entry.subject,
        spaceId: input.entry.scope.space.spaceId,
        versionId: head,
        parentVersionId: before,
        admittedByComputerId: input.entry.writtenBy.computer.computerId,
      })
  })

const folderKind = {
  version: FOLDER_KIND_VERSION,
  group: "folder",
  scope: "space",
  streams: ["folder"],
  disclosure: "private",
  fold: foldFolderStream,
  extend: extendFolderStream,
  resetFold: () => Effect.void,
} as const

function oneContent(entry: JournalEntry) {
  return entry.content.length === 1 && entry.changes.length === 0
}

export const folderRegisteredKind = defineJournalKind({
  ...folderKind,
  kind: FOLDER_REGISTERED,
  consumer:
    "The Folder row (its kind, Space, role such as the Space folder, and baseline version) on every computer entitled to its Space, so a Task on any of them finds and copies the folder, and the person who asks when and by whom a Folder was registered.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space finds the Folder and copies it for its Tasks while the computer that registered it is asleep.",
  },
  schema: FolderRegisteredSchema,
  validate: ({ entry, value }) =>
    oneContent(entry) &&
    (value.baseline === null ||
      (value.baseline.ref.folderId === entry.subject &&
        value.baseline.parentVersionId === null))
      ? Effect.void
      : refuse(
          "A Folder registers with its names as its one content object and a parentless baseline of its own.",
        ),
  admitted: ({ entry, database }) =>
    readJournalEntries({
      database,
      scope: entry.scope,
      groups: [entry.group],
      subject: entry.subject,
    }).pipe(
      Effect.flatMap((entries) =>
        entries.some(
          (earlier) =>
            earlier.kind === FOLDER_REGISTERED &&
            earlier.entryId !== entry.entryId,
        )
          ? refuse(
              "A Folder registers once, as the first record of its stream.",
            )
          : Effect.void,
      ),
    ),
  summary: ({ value }) => `Registered a ${value.kindId} Folder.`,
})

export const folderHeadAdvancedKind = defineJournalKind({
  ...folderKind,
  kind: FOLDER_HEAD_ADVANCED,
  consumer:
    "Which version of the Folder is current on every entitled computer: the base a Task copies, the expected head a merge compares against, the content a computer fetches, the Space rules file that version carries (a Space folder's rules revision, which Tasks pin and enforcement reads), and the person who asks which settlement or rules change moved the folder and when.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Folder's seat next merges the next change onto this version, and every computer holding the Space copies it and reads its rules from it while the one that moved the head is asleep.",
  },
  schema: FolderHeadAdvancedSchema,
  validate: ({ entry, value }) =>
    (entry.content.length === 0 ||
      (entry.content.length === 1 &&
        value.rules !== null &&
        value.rulesText === undefined)) &&
    entry.changes.length === 0 &&
    value.version.ref.folderId === entry.subject &&
    value.version.parentVersionId === value.expectedVersionId
      ? Effect.void
      : refuse(
          "A head advance names one version of its own Folder whose parent is the head it expected.",
        ),
  summary: ({ value }) =>
    `Moved the Folder head to version ${value.version.ref.versionId} from settlement ${value.settlement.operationId}.`,
})

export const folderRevokedKind = defineJournalKind({
  ...folderKind,
  kind: FOLDER_REVOKED,
  consumer:
    "Every entitled computer refusing new bindings, copies and merges of a revoked Folder, and the person who asks who revoked it and why.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space refuses new bindings, copies and merges of the revoked Folder while the computer that revoked it is asleep.",
  },
  schema: FolderRevokedSchema,
  validate: ({ entry }) =>
    oneContent(entry)
      ? Effect.void
      : refuse("A revocation carries its reason as its one content object."),
  summary: () => "Revoked the Folder.",
})

export const folderAttachmentSetKind = defineJournalKind({
  ...folderKind,
  kind: FOLDER_ATTACHMENT_SET,
  consumer:
    "Which Spaces the Folder is attached to and by whom: the binding that gives every Task in an attaching Space its own copy under that person's access, the landing that rechecks the attachment before a change reaches the Folder's history, and the owner or member who asks where it is attached.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space gives the Tasks of each attaching Space their own copy of the Folder and rechecks the attachment before a change lands, while the computer that attached it is asleep.",
  },
  schema: FolderAttachmentSetSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse("An attachment carries no content."),
  summary: ({ value }) =>
    value.attachedBy === null
      ? `Detached the Folder from Space ${value.spaceId}.`
      : `Attached the Folder to Space ${value.spaceId}.`,
})

export const folderRestrictionSetKind = defineJournalKind({
  ...folderKind,
  kind: FOLDER_RESTRICTION_SET,
  consumer:
    "Who is restricted from using the Folder on every computer holding its Space: applying a restriction withdraws active Task bindings and retires live edit copies for that subject everywhere, lifting it restores eligibility, and a person asks who was restricted and when.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space enforces Folder restrictions and lifts them, withdrawing bindings and edit copies, while the computer that changed the restriction is asleep.",
  },
  schema: FolderRestrictionSetSchema,
  validate: ({ entry, value }) =>
    entry.content.length === 0 &&
    entry.changes.length === 0 &&
    value.restriction.folderId === entry.subject
      ? Effect.void
      : refuse(
          "A Folder restriction carries no content and names the Folder of its stream.",
        ),
  summary: ({ value }) =>
    value.restriction.status === "active"
      ? `Restricted access to the Folder (${value.restriction.subject.kind}).`
      : `Lifted a restriction on the Folder (${value.restriction.subject.kind}).`,
})

export const folderAuthoritySetKind = defineJournalKind({
  ...folderKind,
  kind: FOLDER_AUTHORITY_SET,
  consumer:
    "Whether a Folder's canonical authority lives at the Lead (Synced), on one pinned computer (Direct), or at a Git remote, so every computer routes merges and custody hydration the same way.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space knows whether merges land at the Lead or route to a pinned computer while any peer is asleep.",
  },
  schema: FolderAuthoritySetSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse("A Folder authority change carries no content."),
  summary: ({ value }) =>
    value.authority.kind === "lead"
      ? "Switched the Folder to Synced (Lead authority)."
      : value.authority.kind === "remote"
        ? "Switched the Folder to Git remote authority."
        : `Switched the Folder to Direct on computer ${value.authority.computerId}.`,
})

export const folderRemotesSetKind = defineJournalKind({
  ...folderKind,
  kind: FOLDER_REMOTES_SET,
  consumer:
    "Sanitized hosted VCS remote URLs (such as origin) for a Synced Folder so Task copies on every computer keep origin configured even when the originating computer is offline.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space configures origin in custody and Task copies without reaching the computer where the Folder was first added.",
  },
  schema: FolderRemotesSetSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse("A Folder remotes update carries no content."),
  summary: ({ value }) =>
    `Updated the Folder's configured remotes (${value.remotes.length}).`,
})

export const folderVersionBundledKind = defineJournalKind({
  ...folderKind,
  kind: FOLDER_VERSION_BUNDLED,
  consumer:
    "The LeadContent bundle pointer (snapshot or delta chain step) for a VCS Folder version so any computer can hydrate custody from the Lead while other computers are offline.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space discovers the LeadContent bundle address of each VCS version without reaching the computer that authored it.",
  },
  schema: FolderVersionBundledSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse("A Folder version bundle pointer carries no journal content."),
  summary: ({ value }) =>
    `Recorded ${value.leadBundle.kind} Lead bundle for version ${value.versionId}.`,
})

type FolderSharingState = {
  readonly attachments: ReadonlyMap<
    string,
    {
      readonly entryId: string
      readonly attachedBy: FolderAttachmentSet["attachedBy"]
    }
  >
}

const attachmentVersions = journalReadableRecordSchemaVersions(
  FOLDER_ATTACHMENT_SET,
  FOLDER_KIND_VERSION,
)

export function foldersAttachedTo(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly ownerSpaceId: string
  readonly spaceId: string
}) {
  return readJournalEntries({
    database: input.database,
    scope: journalSpaceScope(input.ownerSpaceId),
    groups: ["folder"],
    recordSchemaVersions: attachmentVersions,
  }).pipe(
    Effect.flatMap((entries) =>
      Effect.forEach(entries, (entry) =>
        decodeWith(
          FolderAttachmentSetSchema,
          "attachment",
        )(entry.value).pipe(
          Effect.map((attachment) => ({
            folderId: entry.subject,
            spaceId: attachment.spaceId,
          })),
        ),
      ),
    ),
    Effect.map(
      (attachments) =>
        new Set(
          attachments
            .filter((attachment) => attachment.spaceId === input.spaceId)
            .map((attachment) => attachment.folderId),
        ),
    ),
  )
}

export function readFolderSharing(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly folderId: string
}) {
  return Effect.gen(function* () {
    const stream = yield* readObjectStream({
      database: input.database,
      scope: journalSpaceScope(input.spaceId),
      groups: ["folder"],
      subject: input.folderId,
      readable: () => true,
    })
    const attachments = new Map<
      string,
      {
        readonly entryId: string
        readonly attachedBy: FolderAttachmentSet["attachedBy"]
      }
    >()
    for (const entry of stream) {
      if (entry.kind === FOLDER_ATTACHMENT_SET) {
        const value = yield* decodeWith(
          FolderAttachmentSetSchema,
          "attachment",
        )(entry.value)
        attachments.set(value.spaceId, {
          entryId: entry.entryId,
          attachedBy: value.attachedBy,
        })
      }
    }
    return { attachments } satisfies FolderSharingState
  })
}

const folderHandleSetKind = defineJournalKind({
  kind: FOLDER_HANDLE_SET,
  version: FOLDER_HANDLE_SET_VERSION,
  group: "folder",
  scope: "space",
  disclosure: "private",
  consumer:
    "The mention handle people and processors use to name the Folder on every entitled computer (any computer holding the Folder's Space may rename it, and the fold keeps the highest revision per Folder; when renames or registrations on two computers leave two active Folders in one Space with the same handle, mention lookup and binding refuse that handle as ambiguous until one is renamed), the rename command's expected-handle check, and the person who asks when and by whom it was renamed.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space resolves mentions of the Folder by its newest handle, and checks the next rename against it, while the computer that renamed it is asleep.",
  },
  schema: FolderHandleSetSchema,
  subject: (value) => Effect.succeed(folderHandleSubject(value.folderId)),
  validate: ({ entry }) => {
    const change = entry.changes[0]
    return entry.content.length === 1 &&
      entry.changes.length === 1 &&
      change !== undefined &&
      change.ref === "handle" &&
      change.from !== null &&
      entry.causes.some((cause) => cause.factId === change.from) &&
      change.to === entry.content[0]
      ? Effect.void
      : refuse(
          "A rename carries the new handle as its one content object and names the handle entry it replaces.",
        )
  },
  summary: () => "Renamed the Folder.",
  fold: ({ entry, value, causes, database }) =>
    Effect.gen(function* () {
      const replaced = yield* requireJournalCause(
        entry,
        causes,
        entry.changes[0]?.from,
      )
      const replacedRevision =
        replaced.group !== "folder" ||
        canonicalJson(replaced.scope) !== canonicalJson(entry.scope)
          ? null
          : replaced.kind === FOLDER_REGISTERED &&
              replaced.stream !== null &&
              replaced.subject === value.folderId
            ? 1
            : replaced.kind === FOLDER_HANDLE_SET &&
                replaced.subject === entry.subject
              ? (yield* decodeWith(
                  FolderHandleSetSchema,
                  "handle",
                )(replaced.value)).revision
              : null
      if (!replacesPreviousRevision(replacedRevision, value.revision))
        return yield* rejectedJournalEntry(
          entry.entryId,
          "A rename replaces the Folder's handle entry one revision lower, for the same Folder and Space.",
        )
      yield* applyKeptHandle({
        database,
        scope: entry.scope,
        folderId: value.folderId,
      })
      return yield* Effect.void
    }),
  resetFold: () => Effect.void,
})

const folderVersionRecordedKind = defineJournalKind({
  kind: FOLDER_VERSION_RECORDED,
  version: FOLDER_VERSION_RECORDED_VERSION,
  group: "folder",
  scope: "space",
  disclosure: "private",
  consumer:
    "The version rows of a root Task's own lineage of a Folder on every computer entitled to the Folder's Space: the Task result a Space folder merge integrates, the version a stopped landing keeps (which a person can open or restore from any computer), the content a computer fetches for it, and the person who asks which Task produced a version.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space can merge, open or restore the version a root Task produced while the computer that produced it is asleep.",
  },
  schema: FolderVersionRecordedSchema,
  subject: (value) =>
    Effect.succeed(
      folderLineageSubject(value.rootId, value.version.ref.folderId),
    ),
  validate: ({ entry, value }) =>
    entry.content.length === 0 &&
    entry.changes.length === 0 &&
    folderLineageSubject(value.rootId, value.version.ref.folderId) ===
      entry.subject &&
    value.version.parentVersionId !== null &&
    entry.causes.length > 0
      ? Effect.void
      : refuse(
          "A recorded root Task-lineage version belongs to its Folder, has a parent, and cites the entry that recorded that parent.",
        ),
  summary: ({ value }) =>
    `Recorded version ${value.version.ref.versionId} in a root Task's lineage.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const parentId = value.version.parentVersionId
      if (parentId !== null) {
        const parent = yield* database.db
          .select({ id: outerSpaceFolderVersions.versionId })
          .from(outerSpaceFolderVersions)
          .where(
            and(
              eq(outerSpaceFolderVersions.folderId, value.version.ref.folderId),
              eq(outerSpaceFolderVersions.versionId, parentId),
            ),
          )
          .get()
          .pipe(
            Effect.mapError(
              journalPersistence(
                "The parent Folder version could not be read.",
              ),
            ),
          )
        if (parent === undefined)
          return yield* journalRefusal(
            "awaits_record",
            `The Folder's parent version ${parentId} has not reached this computer.`,
          )
      }
      yield* recordVersion(database, value.version, value.rootId)
      return yield* value.version.producerTaskId === null
        ? Effect.void
        : announceTaskVersion(database, {
            taskId: value.version.producerTaskId,
            folderId: value.version.ref.folderId,
            versionId: value.version.ref.versionId,
            createdAt: value.version.createdAt,
            admittedByComputerId: entry.writtenBy.computer.computerId,
          })
    }),
  resetFold: () => Effect.void,
})

function readFolderEntries(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly folderId?: string
}) {
  return readJournalEntries({
    database: input.database,
    scope: journalSpaceScope(input.spaceId),
    groups: ["folder"],
    ...(input.folderId === undefined ? {} : { subject: input.folderId }),
  })
}

export function folderVersionEntry(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly folderId: string
  readonly versionId: string
}) {
  return readFolderEntries({
    database: input.database,
    spaceId: input.spaceId,
  }).pipe(
    Effect.map(
      (entries) =>
        entries.find((entry) => {
          const version = folderEntryVersion(entry)
          return (
            version?.ref.folderId === input.folderId &&
            version.ref.versionId === input.versionId
          )
        }) ?? null,
    ),
  )
}

export function recordTaskLineageVersion<E, R>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string
  readonly author: JournalAuthorInput
  readonly rootId: string
  readonly version: FolderVersionRecord
  readonly idempotencyKey: string
  readonly precondition: Effect.Effect<void, E, R>
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    return yield* journal.commit({
      owner: input.owner,
      spaceId: input.spaceId,
      kind: folderVersionRecordedKind.kind,
      subject: folderLineageSubject(input.rootId, input.version.ref.folderId),
      idempotencyKey: input.idempotencyKey,
      input: {
        folderId: input.version.ref.folderId,
        versionId: input.version.ref.versionId,
      },
      author: input.author,
      decide: Effect.gen(function* () {
        yield* input.precondition
        const parent =
          input.version.parentVersionId === null
            ? null
            : yield* folderVersionEntry({
                database: input.database,
                spaceId: input.spaceId,
                folderId: input.version.ref.folderId,
                versionId: input.version.parentVersionId,
              })
        if (parent === null)
          return yield* refuse(
            `The parent of version ${input.version.ref.versionId} was never recorded on this computer.`,
          )
        return [
          {
            kind: folderVersionRecordedKind,
            value: yield* folderVersionRecordedKind.encode({
              version: input.version,
              rootId: input.rootId,
            }),
            changes: [],
            causes: [{ factId: parent.entryId, payloadDigest: parent.entryId }],
            content: [],
          },
        ]
      }),
    })
  })
}

const folderSyncedKind = defineJournalKind({
  kind: FOLDER_SYNCED,
  version: FOLDER_SYNCED_VERSION,
  group: "folder",
  scope: "space",
  disclosure: "private",
  consumer:
    "Which version the owner's folder on the computer that holds it is at: the base that the next merge written into the folder and the next capture of the owner's own edits compare against, so that edits the owner made meanwhile are kept or reported as a conflict and never overwritten, and the person who asks whether a merged change has reached their folder, or why it has not.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows whether a merged change has reached the owner's folder, or why it has not, while the computer that holds the folder is asleep.",
  },
  schema: FolderSyncedSchema,
  subject: (value) => Effect.succeed(folderSubject(value.folderId)),
  validate: ({ entry, value }) =>
    entry.content.length === 0 &&
    entry.changes.length === 0 &&
    (value.outcome === "conflict" || value.paths.length === 0)
      ? Effect.void
      : refuse(
          "A folder sync names one version of its Folder, and only a conflict names paths.",
        ),
  summary: ({ value }) =>
    value.outcome === "imported"
      ? `Recorded the owner's folder as version ${value.versionId}.`
      : value.outcome === "published"
        ? `Merged version ${value.versionId} into the owner's folder.`
        : `Version ${value.versionId} conflicts with edits in the owner's folder; the folder was left as it is.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

export function readFolderSyncs(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly folderId: string
}) {
  return readJournalEntries({
    database: input.database,
    scope: journalSpaceScope(input.spaceId),
    groups: ["folder"],
    subject: folderSubject(input.folderId),
  }).pipe(
    Effect.flatMap((entries) =>
      Effect.forEach(
        entries.filter((entry) => entry.kind === FOLDER_SYNCED),
        (entry) => decodeWith(FolderSyncedSchema, "folder sync")(entry.value),
      ),
    ),
  )
}

export function recordFolderSync(input: {
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string
  readonly author: JournalAuthorInput
  readonly sync: FolderSynced
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    const crypto = yield* Crypto.Crypto
    const nonce = yield* crypto.randomUUIDv4.pipe(Effect.orDie)
    return yield* journal.commit({
      owner: input.owner,
      spaceId: input.spaceId,
      kind: folderSyncedKind.kind,
      subject: folderSubject(input.sync.folderId),
      idempotencyKey: `folder:${yield* sha256Hex([canonicalJson(input.sync)])}:${nonce}`,
      input: input.sync,
      author: input.author,
      decide: Effect.gen(function* () {
        return [
          {
            kind: folderSyncedKind,
            value: yield* folderSyncedKind.encode(input.sync),
            changes: [],
            causes: [],
            content: [],
          },
        ]
      }),
    })
  })
}

export const folderKinds: ReadonlyArray<JournalKind> = [
  folderRegisteredKind,
  folderHeadAdvancedKind,
  folderRevokedKind,
  folderHandleSetKind,
  folderVersionRecordedKind,
  folderAttachmentSetKind,
  folderRestrictionSetKind,
  folderAuthoritySetKind,
  folderRemotesSetKind,
  folderVersionBundledKind,
  folderSyncedKind,
]

export function folderStreamAuthor(
  actor: OwnerPrincipalRef,
): JournalAuthorInput {
  return { kind: "runtime", for: actor }
}

const ManagedVersionRecordSchema = Schema.Struct({
  ref: Schema.Struct({
    providerRef: Schema.Struct({
      kind: Schema.Literal("managed_file_tree_manifest"),
      manifestAddress: Schema.String,
    }),
  }),
})

const decodeManagedVersion = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ version: ManagedVersionRecordSchema }),
    Schema.Struct({ baseline: ManagedVersionRecordSchema }),
  ]),
)

function namedContentOf(value: FleetFactJsonValue): ReadonlyArray<string> {
  const managed = decodeManagedVersion(value)
  return Option.isSome(managed)
    ? [
        "version" in managed.value
          ? managed.value.version.ref.providerRef.manifestAddress
          : managed.value.baseline.ref.providerRef.manifestAddress,
      ]
    : []
}

type FolderHeadJournalKind =
  | typeof folderRegisteredKind
  | typeof folderHeadAdvancedKind

type FolderMetadataJournalKind =
  | typeof folderRevokedKind
  | typeof folderAttachmentSetKind
  | typeof folderRestrictionSetKind
  | typeof folderAuthoritySetKind
  | typeof folderRemotesSetKind
  | typeof folderVersionBundledKind

export function commitFolderStream<E, R>(input: {
  readonly folder: FolderHeadInput
  readonly kind: FolderMetadataJournalKind
  readonly author: JournalAuthorInput
  readonly idempotencyKey: string
  readonly input: FleetFactJsonValue
  readonly decide: Effect.Effect<
    {
      readonly value: FleetFactJsonValue
      readonly content?: FleetFactJsonValue
      readonly causes?: ReadonlyArray<FleetFactRef>
    },
    E,
    R
  >
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    return yield* journal.commit<E | JournalCommitError, R>({
      owner: input.folder.ownerPrincipal,
      stream: {
        family: "folder",
        objectId: input.folder.folderId,
        spaceId: input.folder.spaceId,
      },
      kind: input.kind.kind,
      subject: input.folder.folderId,
      idempotencyKey: input.idempotencyKey,
      input: input.input,
      author: input.author,
      decide: Effect.gen(function* () {
        const decided = yield* input.decide
        return [
          {
            kind: input.kind,
            value: decided.value,
            changes: [],
            causes: decided.causes ?? [],
            content:
              decided.content === undefined
                ? []
                : [yield* journal.content(decided.content)],
          },
        ]
      }),
    })
  })
}

export function commitFolderHead<E, R>(input: {
  readonly head: FolderHeadInput
  readonly kind: FolderHeadJournalKind
  readonly author: JournalAuthorInput
  readonly idempotencyKey: string
  readonly input: FleetFactJsonValue
  readonly extraContent?: ReadonlyArray<string>
  readonly decide: Effect.Effect<
    {
      readonly value: FleetFactJsonValue
      readonly content?: FleetFactJsonValue
      readonly causes?: ReadonlyArray<FleetFactRef>
    },
    E,
    R
  >
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    const heads = yield* FolderHeads
    let named: ReadonlyArray<string> = []
    return yield* journal.commit<E | JournalCommitError | SpaceFolderError, R>({
      owner: input.head.ownerPrincipal,
      stream: {
        family: "folder",
        objectId: input.head.folderId,
        spaceId: input.head.spaceId,
      },
      kind: input.kind.kind,
      subject: input.head.folderId,
      idempotencyKey: input.idempotencyKey,
      input: input.input,
      author: input.author,
      decide: Effect.gen(function* () {
        const decided = yield* input.decide
        named = namedContentOf(decided.value)
        return [
          {
            kind: input.kind,
            value: decided.value,
            changes: [],
            causes: decided.causes ?? [],
            content:
              decided.content === undefined
                ? []
                : [yield* journal.content(decided.content)],
          },
        ]
      }),
      outbox: (entries) =>
        Effect.gen(function* () {
          const last = entries.at(-1)
          if (last === undefined) return
          if (
            last.kind !== FOLDER_REGISTERED &&
            last.kind !== FOLDER_HEAD_ADVANCED
          )
            return
          const expected =
            last.kind === FOLDER_HEAD_ADVANCED
              ? Option.getOrNull(
                  Option.map(
                    Schema.decodeUnknownOption(FolderHeadAdvancedSchema)(
                      last.value,
                    ),
                    (value) => value.expectedVersionId,
                  ),
                )
              : null
          const base = yield* heads.baseFor(input.head, expected).pipe(
            Effect.catchTags({
              FolderHeadMoved: (moved) =>
                Effect.fail(
                  new SpaceFolderError({
                    code: "folder_head_conflict",
                    message:
                      "The canonical head moved before this merge held its seat; reprepare against the new head.",
                    cause: moved,
                  }),
                ),
              FolderHeadStalled: (stalled) =>
                Effect.fail(
                  new SpaceFolderError({
                    code: "provider_unavailable",
                    message: stalled.message,
                    cause: stalled,
                  }),
                ),
              FolderHeadUnreachable: () => Effect.succeed(null),
            }),
          )
          yield* heads.advanceAfterCommit(
            input.extraContent === undefined || input.extraContent.length === 0
              ? {
                  ...input.head,
                  entry: last.entryId,
                  kind: last.kind,
                  base,
                  parentVersionId: expected,
                  content: named,
                }
              : {
                  ...input.head,
                  entry: last.entryId,
                  kind: last.kind,
                  base,
                  parentVersionId: expected,
                  content: named,
                  opaqueContent: input.extraContent,
                },
          )
        }),
    })
  })
}

function folderHandleHead(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly folderId: string
}) {
  return Effect.gen(function* () {
    const scope = journalSpaceScope(input.spaceId)
    const kept = yield* keptHandle({ ...input, scope })
    if (kept !== null) return kept
    const registration = (yield* readFolderEntries(input)).find(
      (entry) => entry.kind === FOLDER_REGISTERED && entry.stream !== null,
    )
    if (registration === undefined)
      return yield* refuse(
        `Folder ${input.folderId} has no registration in Space ${input.spaceId} on this computer.`,
      )
    return { entry: registration, revision: 1 }
  })
}

export function readFolderLocation(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly folderId: string
}) {
  return Effect.gen(function* () {
    const entries = yield* readFolderEntries(input)
    const registration = entries.find(
      (entry) => entry.kind === FOLDER_REGISTERED && entry.stream !== null,
    )
    if (registration === undefined)
      return yield* refuse(`Folder ${input.folderId} has no registration.`)
    const registered = yield* decodeWith(
      FolderRegisteredSchema,
      "registration",
    )(registration.value)
    let source = registered.source
    let authority = effectiveRegisteredAuthority({
      role: registered.role,
      descriptor: registered.descriptor,
      source: registered.source,
    })
    for (const entry of entries) {
      if (entry.kind !== FOLDER_AUTHORITY_SET || entry.stream === null) continue
      const changed = yield* decodeWith(
        FolderAuthoritySetSchema,
        "authority",
      )(entry.value)
      authority = changed.authority
      if (changed.source !== undefined)
        source = changed.source === null ? undefined : changed.source
    }
    return {
      computerId:
        authority.kind === "computer"
          ? authority.computerId
          : (source?.computerId ?? registration.writtenBy.computer.computerId),
      source: authority.kind === "computer" ? source : undefined,
      authority,
    }
  })
}

export function setFolderHandle<E, R>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string
  readonly folderId: string
  readonly author: JournalAuthorInput
  readonly handle: string
  readonly displayName?: string
  readonly idempotencyKey: string
  readonly precondition: Effect.Effect<void, E, R>
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    return yield* journal.commit({
      owner: input.owner,
      spaceId: input.spaceId,
      kind: folderHandleSetKind.kind,
      subject: folderHandleSubject(input.folderId),
      idempotencyKey: input.idempotencyKey,
      input: {
        folderId: input.folderId,
        handle: input.handle,
        ...(input.displayName === undefined
          ? {}
          : { displayName: input.displayName }),
      },
      author: input.author,
      decide: Effect.gen(function* () {
        yield* input.precondition
        const head = yield* folderHandleHead({
          database: input.database,
          spaceId: input.spaceId,
          folderId: input.folderId,
        })
        const handle = yield* journal.content(
          input.displayName === undefined
            ? input.handle
            : { mentionHandle: input.handle, displayName: input.displayName },
        )
        return [
          {
            kind: folderHandleSetKind,
            value: yield* folderHandleSetKind.encode({
              folderId: input.folderId,
              revision: head.revision + 1,
            }),
            changes: [
              { ref: "handle", from: head.entry.entryId, to: handle.digest },
            ],
            causes: [
              { factId: head.entry.entryId, payloadDigest: head.entry.entryId },
            ],
            content: [handle],
          },
        ]
      }),
    })
  })
}
