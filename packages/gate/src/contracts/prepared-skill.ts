import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { SpaceFolderVersionIdSchema } from "@outer/gate/contracts/space-folders"
import { Schema } from "effect"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "./common.js"

export const EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION_V2 =
  "effective-skill-manifest.v2" as const
export const OWNER_PREPARED_SKILL_REGISTRY_SCHEMA_VERSION =
  "owner-prepared-skill-registry.v1" as const

export const PREPARED_SKILL_SCHEMA_VERSION = "prepared-skill.v1" as const
export const CURRENT_PREPARED_SKILL_REGISTRY_SCHEMA_VERSION =
  "current-prepared-skill-registry.v1" as const
export const PREPARED_SKILL_SELECTION_REQUEST_SCHEMA_VERSION =
  "prepared-skill-selection-request.v1" as const
export const PREPARED_SKILL_SELECTION_SCHEMA_VERSION =
  "prepared-skill-selection.v1" as const
export const EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION =
  "effective-skill-manifest.v1" as const
export const PREPARED_SKILL_MAX_MEMBERS = 256
export const PREPARED_SKILL_MAX_MEMBER_BYTES = 1_048_576
export const PREPARED_SKILL_MAX_TOTAL_BYTES = 8_388_608
export const PREPARED_SKILL_MAX_PATH_BYTES = 240
export const PREPARED_SKILL_MAX_PATH_DEPTH = 12
export const PREPARED_SKILL_MAX_DOCUMENT_BYTES = 262_144
export const SPACE_SKILLS_DIRECTORY = ".outer/skills"

const SafeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)

const SkillIdSchema = GatewayNonEmptyStringSchema.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/),
)

function memberPathIssue(value: string): string | undefined {
  if (
    new TextEncoder().encode(value).byteLength > PREPARED_SKILL_MAX_PATH_BYTES
  ) {
    return "Prepared skill member paths exceed the byte limit."
  }
  if (value !== value.normalize("NFC")) {
    return "Prepared skill member paths must use canonical Unicode normalization."
  }
  if (
    value.startsWith("/") ||
    value.startsWith("\\") ||
    /^[A-Za-z]:/.test(value) ||
    value.includes("\\") ||
    value.includes("\0")
  ) {
    return "Prepared skill member paths must be normalized relative POSIX paths."
  }
  const parts = value.split("/")
  if (
    parts.length === 0 ||
    parts.length > PREPARED_SKILL_MAX_PATH_DEPTH ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    return "Prepared skill member paths cannot traverse, contain empty steps, or exceed the depth limit."
  }
  return undefined
}

export const PreparedSkillMemberPathSchema = Schema.String.check(
  Schema.makeFilter(memberPathIssue),
)

export const FolderSkillDirectorySchema = Schema.Union([
  Schema.Literal("."),
  PreparedSkillMemberPathSchema,
])

export const PreparedSkillPackageMemberSchema = Schema.Struct({
  path: PreparedSkillMemberPathSchema,
  contentAddress: GatewayContentAddressSchema,
  bytes: SafeIntegerSchema.check(
    Schema.isLessThanOrEqualTo(PREPARED_SKILL_MAX_MEMBER_BYTES),
  ),
  mediaType: GatewayNonEmptyStringSchema,
  executable: Schema.optional(Schema.Literal(true)),
})

function packageIssue(
  value: Schema.Schema.Type<typeof PreparedSkillPackageBaseSchema>,
): string | undefined {
  if (value.members.length === 0) {
    return "Prepared skill packages must contain at least one member."
  }
  if (value.members.length > PREPARED_SKILL_MAX_MEMBERS) {
    return "Prepared skill packages exceed the member-count limit."
  }
  const expected = [...value.members].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  )
  if (expected.some((member, index) => member !== value.members[index])) {
    return "Prepared skill package members must use canonical code-unit order."
  }
  const folded = new Set<string>()
  for (const member of value.members) {
    const key = member.path.normalize("NFC").toLocaleLowerCase("en-US")
    if (folded.has(key)) {
      return "Prepared skill package members contain a duplicate, case, or Unicode collision."
    }
    folded.add(key)
  }
  const totalBytes = value.members.reduce(
    (total, member) => total + member.bytes,
    0,
  )
  if (
    totalBytes !== value.totalBytes ||
    totalBytes > PREPARED_SKILL_MAX_TOTAL_BYTES
  ) {
    return "Prepared skill package total bytes are invalid or exceed the limit."
  }
  return undefined
}

const PreparedSkillPackageBaseSchema = Schema.Struct({
  fingerprint: GatewayContentAddressSchema,
  totalBytes: SafeIntegerSchema.check(
    Schema.isLessThanOrEqualTo(PREPARED_SKILL_MAX_TOTAL_BYTES),
  ),
  members: Schema.Array(PreparedSkillPackageMemberSchema),
})

export const PreparedSkillPackageSchema = PreparedSkillPackageBaseSchema.check(
  Schema.makeFilter(packageIssue),
)

const PreparedSkillEntryBaseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PREPARED_SKILL_SCHEMA_VERSION),
  identity: GatewayContentAddressSchema,
  skillId: SkillIdSchema,
  owner: Schema.Struct({
    kind: Schema.Literals(["standalone", "plugin", "space", "folder"]),
    ownerId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
  }),
  bundle: Schema.Struct({
    bundleId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
    version: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(128)),
  }),
  document: Schema.Struct({
    path: Schema.Literal("SKILL.md"),
    contentAddress: GatewayContentAddressSchema,
    bytes: SafeIntegerSchema.check(
      Schema.isLessThanOrEqualTo(PREPARED_SKILL_MAX_DOCUMENT_BYTES),
    ),
  }),
  package: PreparedSkillPackageSchema,
  display: Schema.Struct({
    name: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
    description: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(4_096)),
    tags: Schema.Array(
      GatewayNonEmptyStringSchema.check(Schema.isMaxLength(64)),
    ).check(Schema.isMaxLength(64)),
  }),
  policy: Schema.Struct({
    disableModelInvocation: Schema.Boolean,
  }),
  integrityFingerprint: GatewayContentAddressSchema,
})

function entryIssue(
  value: Schema.Schema.Type<typeof PreparedSkillEntryBaseSchema>,
): string | undefined {
  const document = value.package.members.find(
    (member) => member.path === value.document.path,
  )
  if (!document) return "Prepared skill package is missing SKILL.md."
  if (
    document.contentAddress !== value.document.contentAddress ||
    document.bytes !== value.document.bytes
  ) {
    return "Prepared skill SKILL.md address or byte count does not match its package member."
  }
  const tags = [...value.display.tags].sort()
  if (
    new Set(tags).size !== tags.length ||
    tags.some((tag, index) => tag !== value.display.tags[index])
  ) {
    return "Prepared skill display tags must be unique and canonically ordered."
  }
  return undefined
}

export const PreparedSkillEntrySchema = PreparedSkillEntryBaseSchema.check(
  Schema.makeFilter(entryIssue),
)

export type PreparedSkillPackageMember = Schema.Schema.Type<
  typeof PreparedSkillPackageMemberSchema
>
export type PreparedSkillEntry = Schema.Schema.Type<
  typeof PreparedSkillEntrySchema
>

export const PreparedSkillRegistryDiagnosticSchema = Schema.Struct({
  code: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(128)),
  message: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(1_024)),
  skillId: Schema.optional(SkillIdSchema),
  identity: Schema.optional(GatewayContentAddressSchema),
})

export const CurrentPreparedSkillRegistryEntrySchema = Schema.Struct({
  preparedSkill: PreparedSkillEntrySchema,
  source: Schema.Union([
    Schema.Struct({
      kind: Schema.Literals([
        "prepared_plugin",
        "prepared_installable",
        "space_folder",
      ]),
      sourceId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
      bundleFingerprint: GatewayContentAddressSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("folder"),
      sourceId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
      versionId: SpaceFolderVersionIdSchema,
      directory: FolderSkillDirectorySchema,
      bundleFingerprint: GatewayContentAddressSchema,
    }),
  ]),
  enabled: Schema.Boolean,
  selectionReason: Schema.Literals([
    "space_default",
    "space_policy_enabled",
    "space_policy_disabled",
    "installable_disabled",
    "owner_disabled",
    "api_access_granted",
  ]),
  diagnostics: Schema.Array(PreparedSkillRegistryDiagnosticSchema).check(
    Schema.isMaxLength(16),
  ),
})

export const CurrentPreparedSkillRegistrySchema = Schema.Struct({
  schemaVersion: Schema.Literal(CURRENT_PREPARED_SKILL_REGISTRY_SCHEMA_VERSION),
  personId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
  spaceId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
  revision: GatewayContentAddressSchema,
  runtimeInventoryRevision: SafeIntegerSchema,
  entries: Schema.Array(CurrentPreparedSkillRegistryEntrySchema).check(
    Schema.isMaxLength(PREPARED_SKILL_MAX_MEMBERS),
  ),
  diagnostics: Schema.Array(PreparedSkillRegistryDiagnosticSchema).check(
    Schema.isMaxLength(64),
  ),
})

export const OwnerPreparedSkillRegistrySchema = Schema.Struct({
  schemaVersion: Schema.Literal(OWNER_PREPARED_SKILL_REGISTRY_SCHEMA_VERSION),
  revision: CurrentPreparedSkillRegistrySchema.fields.revision,
  runtimeInventoryRevision:
    CurrentPreparedSkillRegistrySchema.fields.runtimeInventoryRevision,
  entries: CurrentPreparedSkillRegistrySchema.fields.entries,
  diagnostics: CurrentPreparedSkillRegistrySchema.fields.diagnostics,
  ownerPrincipal: OwnerPrincipalRefSchema,
  spaceId: GatewayNonEmptyStringSchema,
  declarationDigest: GatewayContentAddressSchema,
})
export const PreparedSkillAdmissionRegistrySchema = Schema.Union([
  CurrentPreparedSkillRegistrySchema,
  OwnerPreparedSkillRegistrySchema,
])
export type OwnerPreparedSkillRegistry = Schema.Schema.Type<
  typeof OwnerPreparedSkillRegistrySchema
>

export const PreparedSkillSelectionRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    PREPARED_SKILL_SELECTION_REQUEST_SCHEMA_VERSION,
  ),
  identities: Schema.optional(
    Schema.Array(GatewayContentAddressSchema).check(
      Schema.isMaxLength(PREPARED_SKILL_MAX_MEMBERS),
    ),
  ),
})

export const PreparedSkillSelectionEntrySchema = Schema.Struct({
  preparedSkill: PreparedSkillEntrySchema,
  selectionReason:
    CurrentPreparedSkillRegistryEntrySchema.fields.selectionReason,
  source: CurrentPreparedSkillRegistryEntrySchema.fields.source,
})

export const PreparedSkillSelectionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PREPARED_SKILL_SELECTION_SCHEMA_VERSION),
  registryRevision: GatewayContentAddressSchema,
  runtimeInventoryRevision: SafeIntegerSchema,
  digest: GatewayContentAddressSchema,
  entries: Schema.Array(PreparedSkillSelectionEntrySchema).check(
    Schema.isMaxLength(PREPARED_SKILL_MAX_MEMBERS),
  ),
  diagnostics: Schema.Array(PreparedSkillRegistryDiagnosticSchema).check(
    Schema.isMaxLength(64),
  ),
})

export const EffectiveSkillInstallAnnouncementSchema = Schema.Struct({
  announcementId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(512)),
  receiptId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(512)),
  spaceId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
  installableId: SkillIdSchema,
  preparedSkillIdentity: GatewayContentAddressSchema,
  preparedSkillFingerprint: GatewayContentAddressSchema,
  displayName: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
  bundleKey: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(512)),
  bundleFingerprint: GatewayContentAddressSchema,
  registryRevision: GatewayContentAddressSchema,
  acceptedAt: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(128)),
})

export const EffectiveSkillManifestEntrySchema = Schema.Struct({
  preparedSkill: PreparedSkillEntrySchema,
  selectionReason:
    CurrentPreparedSkillRegistryEntrySchema.fields.selectionReason,
  source: CurrentPreparedSkillRegistryEntrySchema.fields.source,
  installAnnouncement: Schema.NullOr(EffectiveSkillInstallAnnouncementSchema),
  diagnostics: Schema.Array(PreparedSkillRegistryDiagnosticSchema).check(
    Schema.isMaxLength(16),
  ),
})

const EffectiveSkillManifestBaseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION),
  spaceId: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
  currentRegistryRevision: GatewayContentAddressSchema,
  runtimeInventoryRevision: SafeIntegerSchema,
  selectionDigest: GatewayContentAddressSchema,
  entries: Schema.Array(EffectiveSkillManifestEntrySchema).check(
    Schema.isMaxLength(PREPARED_SKILL_MAX_MEMBERS),
  ),
  diagnostics: Schema.Array(PreparedSkillRegistryDiagnosticSchema).check(
    Schema.isMaxLength(64),
  ),
  digest: GatewayContentAddressSchema,
})

function effectiveSkillManifestIssue(
  value: Omit<
    Schema.Schema.Type<typeof EffectiveSkillManifestBaseSchema>,
    "schemaVersion"
  >,
): string | undefined {
  const ordered = [...value.entries].sort((left, right) =>
    left.preparedSkill.identity < right.preparedSkill.identity
      ? -1
      : left.preparedSkill.identity > right.preparedSkill.identity
        ? 1
        : 0,
  )
  if (ordered.some((entry, index) => entry !== value.entries[index])) {
    return "Effective skill manifest entries must use canonical identity order."
  }
  const identities = value.entries.map((entry) => entry.preparedSkill.identity)
  if (new Set(identities).size !== identities.length) {
    return "Effective skill manifest identities must be unique."
  }
  for (const entry of value.entries) {
    if (entry.preparedSkill.owner.kind === "plugin") {
      if (
        entry.source.kind !== "prepared_plugin" ||
        entry.source.sourceId !== entry.preparedSkill.owner.ownerId ||
        entry.installAnnouncement !== null
      ) {
        return "Plugin-owned prepared skills require matching prepared-plugin provenance and cannot carry install announcements."
      }
      continue
    }
    if (entry.preparedSkill.owner.kind === "space") {
      if (
        entry.preparedSkill.owner.ownerId !== value.spaceId ||
        entry.source.kind !== "space_folder" ||
        entry.source.sourceId !== value.spaceId ||
        entry.source.bundleFingerprint !==
          entry.preparedSkill.package.fingerprint ||
        entry.installAnnouncement !== null
      )
        return "Space-owned skills require matching Space-folder package provenance and cannot carry install announcements."
      continue
    }
    if (entry.preparedSkill.owner.kind === "folder") {
      if (
        entry.source.kind !== "folder" ||
        entry.source.sourceId !== entry.preparedSkill.owner.ownerId ||
        entry.source.bundleFingerprint !==
          entry.preparedSkill.package.fingerprint ||
        entry.installAnnouncement !== null
      )
        return "Resource-owned skills require matching Folder-version package provenance and cannot carry install announcements."
      continue
    }
    const announcement = entry.installAnnouncement
    if (
      !announcement ||
      entry.source.kind !== "prepared_installable" ||
      announcement.spaceId !== value.spaceId ||
      announcement.installableId !== entry.preparedSkill.skillId ||
      announcement.preparedSkillIdentity !== entry.preparedSkill.identity ||
      announcement.preparedSkillFingerprint !==
        entry.preparedSkill.integrityFingerprint ||
      announcement.displayName !== entry.preparedSkill.display.name ||
      announcement.bundleKey !== entry.source.sourceId ||
      announcement.bundleFingerprint !== entry.source.bundleFingerprint ||
      announcement.registryRevision !== value.currentRegistryRevision
    ) {
      return "Standalone prepared skills require an exact revision-bound install announcement."
    }
  }
  return undefined
}

export const EffectiveSkillManifestV1Schema =
  EffectiveSkillManifestBaseSchema.check(
    Schema.makeFilter(effectiveSkillManifestIssue),
  )

export const EffectiveSkillManifestOwnerScopeSchema = Schema.Struct({
  ownerPrincipal: OwnerPrincipalRefSchema,
  spaceId: GatewayNonEmptyStringSchema,
  declarationDigest: GatewayContentAddressSchema,
})
export const EffectiveSkillManifestV2Schema = Schema.Struct({
  ...EffectiveSkillManifestBaseSchema.fields,
  schemaVersion: Schema.Literal(EFFECTIVE_SKILL_MANIFEST_SCHEMA_VERSION_V2),
  ownerScope: EffectiveSkillManifestOwnerScopeSchema,
}).check(Schema.makeFilter(effectiveSkillManifestIssue))
export const EffectiveSkillManifestSchema = Schema.Union([
  EffectiveSkillManifestV1Schema,
  EffectiveSkillManifestV2Schema,
])

export type PreparedSkillRegistryDiagnostic = Schema.Schema.Type<
  typeof PreparedSkillRegistryDiagnosticSchema
>
export type CurrentPreparedSkillRegistryEntry = Schema.Schema.Type<
  typeof CurrentPreparedSkillRegistryEntrySchema
>
export type CurrentPreparedSkillRegistry = Schema.Schema.Type<
  typeof CurrentPreparedSkillRegistrySchema
>
export type PreparedSkillSelectionRequest = Schema.Schema.Type<
  typeof PreparedSkillSelectionRequestSchema
>
export type PreparedSkillSelectionEntry = Schema.Schema.Type<
  typeof PreparedSkillSelectionEntrySchema
>
export type PreparedSkillSelection = Schema.Schema.Type<
  typeof PreparedSkillSelectionSchema
>
export type EffectiveSkillInstallAnnouncement = Schema.Schema.Type<
  typeof EffectiveSkillInstallAnnouncementSchema
>
export type EffectiveSkillManifestEntry = Schema.Schema.Type<
  typeof EffectiveSkillManifestEntrySchema
>
export type EffectiveSkillManifest = Schema.Schema.Type<
  typeof EffectiveSkillManifestSchema
>
