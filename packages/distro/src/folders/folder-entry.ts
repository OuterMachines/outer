import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  FolderAuthoritySchema,
  FolderCaptureSourceSchema,
  FolderLeadBundleRefSchema,
  FolderRemoteRefSchema,
  SpaceFolderRestrictionSchema,
  SpaceFolderSpaceIdSchema,
  SpaceFolderSchema,
  SpaceFolderVersionIdSchema,
  SpaceFolderVersionRefSchema,
} from "@outer/gate/contracts/space-folders"
import { Option, Schema } from "effect"
import { type JournalEntry } from "#outer/journal/entry"

export const FOLDER_REGISTERED = "folder.registered"
export const FOLDER_HEAD_ADVANCED = "folder.head-advanced"
export const FOLDER_REVOKED = "folder.revoked"
export const FOLDER_HANDLE_SET = "folder.handle.set"
export const FOLDER_VERSION_RECORDED = "folder.version.recorded"
export const FOLDER_ATTACHMENT_SET = "folder.attachment.set"
export const FOLDER_RESTRICTION_SET = "folder.restriction.set"
export const FOLDER_AUTHORITY_SET = "folder.authority.set"
export const FOLDER_REMOTES_SET = "folder.remotes.set"
export const FOLDER_VERSION_BUNDLED = "folder.version.bundled"
export const FOLDER_SYNCED = "folder.folder.synced"
export const FOLDER_KIND_VERSION = 1
export const FOLDER_HANDLE_SET_VERSION = 1
export const FOLDER_VERSION_RECORDED_VERSION = 1
export const FOLDER_SYNCED_VERSION = 1

const NullableId = Schema.NullOr(Schema.String.check(Schema.isMinLength(1)))

export const FolderVersionRecordSchema = Schema.Struct({
  ref: SpaceFolderVersionRefSchema,
  parentVersionId: NullableId,
  producerTaskId: NullableId,
  restoredFromVersionId: NullableId,
  settlementReceiptId: SpaceFolderSchema.fields.registrationReceiptId,
  createdAt: SpaceFolderSchema.fields.registeredAt,
})
export type FolderVersionRecord = Schema.Schema.Type<
  typeof FolderVersionRecordSchema
>

export const FolderRegisteredSchema = Schema.Struct({
  source: Schema.optional(FolderCaptureSourceSchema),
  family: SpaceFolderSchema.fields.family,
  kindId: SpaceFolderSchema.fields.kindId,
  descriptorSchemaVersion: SpaceFolderSchema.fields.descriptorSchemaVersion,
  descriptor: SpaceFolderSchema.fields.descriptor,
  providerProtocolVersion: SpaceFolderSchema.fields.providerProtocolVersion,
  providerArtifactFingerprint:
    SpaceFolderSchema.fields.providerArtifactFingerprint,
  providerRefFormatVersion: SpaceFolderSchema.fields.providerRefFormatVersion,
  writerPolicy: SpaceFolderSchema.fields.writerPolicy,
  boundaryRequirement: SpaceFolderSchema.fields.boundaryRequirement,
  role: Schema.NullOr(Schema.Literals(["space_folder", "owner_folder"])),
  generation: SpaceFolderSchema.fields.generation,
  registeredBy: OwnerPrincipalRefSchema,
  registrationReceiptId: SpaceFolderSchema.fields.registrationReceiptId,
  registeredAt: SpaceFolderSchema.fields.registeredAt,
  baseline: Schema.NullOr(FolderVersionRecordSchema),
})

const FolderRulesDigestSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

export const FolderHeadAdvancedSchema = Schema.Struct({
  version: FolderVersionRecordSchema,
  expectedVersionId: Schema.String.check(Schema.isMinLength(1)),
  settlement: Schema.Struct({
    operationId: Schema.String.check(Schema.isMinLength(1)),
    taskId: NullableId,
  }),
  rules: Schema.NullOr(FolderRulesDigestSchema),
  rulesText: Schema.optional(Schema.String),
})

export const FolderRevokedSchema = Schema.Struct({
  generation: SpaceFolderSchema.fields.generation,
  revocationReceiptId: SpaceFolderSchema.fields.registrationReceiptId,
  revokedAt: SpaceFolderSchema.fields.registeredAt,
})

export const FolderHandleSetSchema = Schema.Struct({
  folderId: Schema.String.check(Schema.isMinLength(1)),
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)),
})

export const FolderVersionRecordedSchema = Schema.Struct({
  version: FolderVersionRecordSchema,
  rootId: Schema.String.check(Schema.isMinLength(1)),
})

export const FolderAttachmentSetSchema = Schema.Struct({
  spaceId: SpaceFolderSpaceIdSchema,
  attachedBy: Schema.NullOr(OwnerPrincipalRefSchema),
})
export type FolderAttachmentSet = Schema.Schema.Type<
  typeof FolderAttachmentSetSchema
>

export const FolderRestrictionSetSchema = Schema.Struct({
  restriction: SpaceFolderRestrictionSchema,
})
export type FolderRestrictionSet = Schema.Schema.Type<
  typeof FolderRestrictionSetSchema
>

export const FolderAuthoritySetSchema = Schema.Struct({
  authority: FolderAuthoritySchema,
  source: Schema.optional(Schema.NullOr(FolderCaptureSourceSchema)),
  remotes: Schema.optional(Schema.Array(FolderRemoteRefSchema)),
})
export type FolderAuthoritySet = Schema.Schema.Type<
  typeof FolderAuthoritySetSchema
>

export const FolderRemotesSetSchema = Schema.Struct({
  remotes: Schema.Array(FolderRemoteRefSchema),
})
export type FolderRemotesSet = Schema.Schema.Type<typeof FolderRemotesSetSchema>

export const FolderVersionBundledSchema = Schema.Struct({
  versionId: SpaceFolderVersionIdSchema,
  leadBundle: FolderLeadBundleRefSchema,
})
export type FolderVersionBundled = Schema.Schema.Type<
  typeof FolderVersionBundledSchema
>

export const FolderSyncedSchema = Schema.Struct({
  folderId: Schema.String.check(Schema.isMinLength(1)),
  versionId: Schema.String.check(Schema.isMinLength(1)),
  outcome: Schema.Literals(["imported", "published", "conflict"]),
  paths: Schema.Array(Schema.String.check(Schema.isMinLength(1))).check(
    Schema.isMaxLength(500),
  ),
})
export type FolderSynced = Schema.Schema.Type<typeof FolderSyncedSchema>

export const folderSubject = (folderId: string) => `folder:${folderId}`

export const FOLDER_HANDLE_SUBJECT_PREFIX = "folder-handle:"

export const folderHandleSubject = (folderId: string) =>
  `${FOLDER_HANDLE_SUBJECT_PREFIX}${folderId}`

export const folderLineageSubject = (rootId: string, folderId: string) =>
  `folder-lineage:${rootId}:${folderId}`

const decodeRegisteredOption = Schema.decodeUnknownOption(
  FolderRegisteredSchema,
  { onExcessProperty: "error" },
)
const decodeHeadAdvancedOption = Schema.decodeUnknownOption(
  FolderHeadAdvancedSchema,
  { onExcessProperty: "error" },
)
const decodeVersionRecordedOption = Schema.decodeUnknownOption(
  FolderVersionRecordedSchema,
  { onExcessProperty: "error" },
)

export function folderEntryVersion(entry: JournalEntry) {
  if (entry.group !== "folder") return null
  if (entry.kind === FOLDER_REGISTERED)
    return (
      Option.getOrNull(decodeRegisteredOption(entry.value))?.baseline ?? null
    )
  if (entry.kind === FOLDER_HEAD_ADVANCED)
    return (
      Option.getOrNull(decodeHeadAdvancedOption(entry.value))?.version ?? null
    )
  if (entry.kind === FOLDER_VERSION_RECORDED)
    return (
      Option.getOrNull(decodeVersionRecordedOption(entry.value))?.version ??
      null
    )
  return null
}
