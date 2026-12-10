import { createHash } from "node:crypto"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { readFolderSharing } from "#outer/folders/folder-stream"
import type { FolderVersionRecord } from "#outer/folders/folder-entry"
import {
  type FolderAuthority,
  FolderAuthoritySchema,
  FolderCaptureSourceSchema,
  type FolderLeadBundleRef,
  FolderLeadBundleRefSchema,
  type FolderRemoteRef,
  FolderRemoteRefSchema,
  type FolderWorkspaceId,
  decodeFolderCommitOperation,
  decodeSpaceFolder,
  decodeSpaceFolderReceipt,
  decodeSpaceFolderVersion,
  decodeTaskFolderScopeRevision,
  decodeTaskFolderBinding,
  FolderCommitOperationItemSchema,
  FolderCommitOperationSchema,
  type FolderCredentialBindingRef,
  FolderFetchGrantSchema,
  FolderSettlementChangeSetSchema,
  SPACE_FOLDER_SCHEMA_VERSION,
  SPACE_FOLDER_VERSION_SCHEMA_VERSION,
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderId,
  SpaceFolderIdSchema,
  SpaceFolderMentionLookupResultSchema,
  SpaceFolderReceiptSchema,
  SpaceFolderRoleSchema,
  type SpaceFolderRestriction,
  type SpaceFolderRestrictionInput,
  SpaceFolderSchema,
  type SpaceFolderSpaceId,
  SpaceFolderSpaceIdSchema,
  type SpaceFolderVersion,
  SpaceFolderVersionRefSchema,
  SpaceFolderVersionSchema,
  TaskFolderHeadSchema,
  type TaskFolderBinding,
  TaskFolderBindingSetSchema,
  TaskFolderExecutionContextSchema,
} from "@outer/gate/contracts/space-folders"
import {
  type FolderSpaceRegistration,
  FolderSpaceRegistrationSchema,
} from "@outer/gate/contracts/space"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import {
  Effect,
  Context as EffectContext,
  Option,
  Predicate,
  Schema,
  type Types,
} from "effect"
import {
  outerFolderCommitOperations,
  outerSpaceFolderReceipts,
  outerSpaceFolderRestrictions,
  outerSpaceFolders,
  outerSpaceFolderVersions,
  outerRootFolderScopeRevisions,
  outerTaskFolderBindings,
  outerTaskFolderExecutionContexts,
} from "#outer/database/space-folder-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"

export function folderBundleIdempotencyKey(
  folderId: string,
  versionId: string,
): string {
  const digest = createHash("sha256")
    .update(`${folderId}\u0000${versionId}`)
    .digest("hex")
  return `folder-bundle:${digest}`
}

const StoredJsonSchema = Schema.fromJsonString(Schema.Unknown)

export const decodeStoredJson = Schema.decodeUnknownSync(StoredJsonSchema)

export const decodeTaskFolderExecutionContext = Schema.decodeUnknownSync(
  TaskFolderExecutionContextSchema,
)

export const decodeTaskFolderBindingSet = Schema.decodeUnknownSync(
  TaskFolderBindingSetSchema,
)

export const decodeFolderSettlementChangeSet = Schema.decodeUnknownSync(
  FolderSettlementChangeSetSchema,
)

export const decodeFolderFetchGrant = Schema.decodeUnknownSync(
  FolderFetchGrantSchema,
)

export const decodeFolderSpaceRegistration = Schema.decodeUnknownSync(
  FolderSpaceRegistrationSchema,
  { onExcessProperty: "error" },
)

export const decodeFolderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)

export const decodeTaskFolderHead =
  Schema.decodeUnknownSync(TaskFolderHeadSchema)

export const decodeFolderSpaceId = Schema.decodeUnknownSync(
  SpaceFolderSpaceIdSchema,
)

export const decodeMentionLookupResult = Schema.decodeUnknownSync(
  SpaceFolderMentionLookupResultSchema,
)

export function ownerId(actor: OwnerPrincipalRef): string {
  return actor.kind === "context_identity"
    ? actor.contextIdentityId
    : actor.collectiveContextId
}

export type AppliedSpaceFolderRestriction = {
  readonly restriction: SpaceFolderRestriction
  readonly withdrawnFrom: ReadonlyArray<string>
  readonly discardedIn: ReadonlyArray<string>
}

export type ActiveRestriction = Pick<
  typeof outerSpaceFolderRestrictions.$inferSelect,
  "spaceId" | "subjectKind" | "subjectKey"
>

export type ReadyCustody = {
  readonly custodyId: string
  readonly kindId: string
  readonly providerId: string
}

export type FolderBindingReads = {
  readonly rows: Map<string, typeof outerSpaceFolders.$inferSelect>
  readonly folders: Map<string, SpaceFolder>
  readonly versions: Map<string, SpaceFolderVersion>
  readonly versionRows: Map<
    string,
    typeof outerSpaceFolderVersions.$inferSelect | null
  >
  readonly heads: Map<string, SpaceFolderVersion>
  readonly custodies: Map<string, ReadyCustody | null>
  readonly restrictions: Map<string, ReadonlyArray<ActiveRestriction>>
  readonly owners: Map<string, OwnerPrincipalRef>
  readonly sharing: Map<
    string,
    Effect.Success<ReturnType<typeof readFolderSharing>>
  >
  readonly registrations: Map<string, FolderSpaceRegistration>
  readonly registeredAt: Map<string, ReadonlyArray<string>>
  readonly authorities: Map<string, SpaceFolderSpaceId>
}

export function freshFolderBindingReads(): Option.Option<FolderBindingReads> {
  return Option.some({
    rows: new Map(),
    folders: new Map(),
    versions: new Map(),
    versionRows: new Map(),
    heads: new Map(),
    custodies: new Map(),
    restrictions: new Map(),
    owners: new Map(),
    sharing: new Map(),
    registrations: new Map(),
    registeredAt: new Map(),
    authorities: new Map(),
  })
}

export const FolderBindingReadsRef = EffectContext.Reference<
  Option.Option<FolderBindingReads>
>("@outer/distro/FolderBindingReads", {
  defaultValue: () => Option.none(),
})

export function readOnceInFolderBinding<A, E, R>(
  held: (reads: FolderBindingReads) => Map<string, A>,
  key: string,
  read: Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const reads = yield* FolderBindingReadsRef
    if (Option.isNone(reads)) return yield* read
    const found = held(reads.value).get(key)
    if (found !== undefined) return found
    const value = yield* read
    held(reads.value).set(key, value)
    return value
  })
}

export function failure(
  code: ConstructorParameters<typeof SpaceFolderError>[0]["code"],
  message: string,
  refs: {
    readonly folderId?: SpaceFolderId
    readonly requestedFolderIds?: readonly [SpaceFolderId, ...SpaceFolderId[]]
    readonly bindingId?: TaskFolderBinding["bindingId"]
    readonly workspaceId?: FolderWorkspaceId
    readonly cause?: unknown
  } = {},
) {
  return new SpaceFolderError({ code, message, ...refs })
}

export function isSpaceFolderError(cause: unknown): cause is SpaceFolderError {
  return (
    Predicate.hasProperty(cause, "_tag") && cause._tag === "SpaceFolderError"
  )
}

const decodeAuthority = Schema.decodeUnknownOption(FolderAuthoritySchema)
const decodeRemotes = Schema.decodeUnknownOption(
  Schema.Array(FolderRemoteRefSchema),
)
const decodeLeadBundle = Schema.decodeUnknownOption(FolderLeadBundleRefSchema)

export function authorityFromRow(
  row: Pick<
    typeof outerSpaceFolders.$inferSelect,
    "authorityKind" | "authorityComputerId"
  >,
): FolderAuthority | undefined {
  if (row.authorityKind === "lead") return { kind: "lead" }
  if (row.authorityKind === "remote") return { kind: "remote" }
  if (row.authorityKind === "computer" && row.authorityComputerId !== null) {
    return Option.getOrUndefined(
      decodeAuthority({
        kind: "computer",
        computerId: row.authorityComputerId,
      }),
    )
  }
  return undefined
}

export function remotesFromRow(
  row: Pick<typeof outerSpaceFolders.$inferSelect, "remotesJson">,
): ReadonlyArray<FolderRemoteRef> | undefined {
  if (row.remotesJson === null) return undefined
  return Option.getOrUndefined(decodeRemotes(decodeStoredJson(row.remotesJson)))
}

export function leadBundleFromRow(
  row: Pick<typeof outerSpaceFolderVersions.$inferSelect, "leadBundleJson">,
): FolderLeadBundleRef | undefined {
  if (row.leadBundleJson === null) return undefined
  return Option.getOrUndefined(
    decodeLeadBundle(decodeStoredJson(row.leadBundleJson)),
  )
}

interface StoredFolderRecordInput {
  readonly schemaVersion: typeof SPACE_FOLDER_SCHEMA_VERSION
  readonly folderId: string
  readonly spaceId: string
  readonly family: string
  readonly kindId: string
  readonly mentionHandle: string
  readonly displayName: string
  readonly descriptor: unknown
  readonly descriptorSchemaVersion: string
  readonly providerProtocolVersion: string
  readonly providerArtifactFingerprint: string
  readonly providerRefFormatVersion: string
  readonly writerPolicy: string
  readonly credentialBinding: FolderCredentialBindingRef | null
  readonly boundaryRequirement: unknown
  readonly status: string
  readonly generation: number
  readonly registeredBy: OwnerPrincipalRef
  readonly registrationReceiptId: string
  readonly registeredAt: string
  readonly revocationReceiptId: string | null
  readonly revokedAt: string | null
  readonly role: string | null
  readonly authority?: FolderAuthority
  readonly remotes?: ReadonlyArray<FolderRemoteRef>
}

export function parseFolder(
  row: typeof outerSpaceFolders.$inferSelect,
  credentialBinding: FolderCredentialBindingRef | null,
) {
  const authority = authorityFromRow(row)
  const remotes = remotesFromRow(row)
  const rawFolder: Types.Mutable<StoredFolderRecordInput> = {
    schemaVersion: SPACE_FOLDER_SCHEMA_VERSION,
    folderId: row.folderId,
    spaceId: row.spaceId,
    family: row.family,
    kindId: row.kindId,
    mentionHandle: row.mentionHandle,
    displayName: row.displayName,
    descriptor: decodeStoredJson(row.descriptorJson),
    descriptorSchemaVersion: row.descriptorSchemaVersion,
    providerProtocolVersion: row.providerProtocolVersion,
    providerArtifactFingerprint: row.providerArtifactFingerprint,
    providerRefFormatVersion: row.providerRefFormatVersion,
    writerPolicy: row.writerPolicy,
    credentialBinding,
    boundaryRequirement:
      row.boundaryRequirementJson === null
        ? null
        : decodeStoredJson(row.boundaryRequirementJson),
    status: row.status,
    generation: row.generation,
    registeredBy: Schema.decodeUnknownSync(OwnerPrincipalRefSchema)(
      decodeStoredJson(row.registeredByJson),
    ),
    registrationReceiptId: row.registrationReceiptId,
    registeredAt: row.registeredAt,
    revocationReceiptId: row.revocationReceiptId,
    revokedAt: row.revokedAt,
    role: row.role,
  }
  if (authority !== undefined) rawFolder.authority = authority
  if (remotes !== undefined) rawFolder.remotes = remotes
  return decodeSpaceFolder(rawFolder)
}

export function parseReceipt(
  row: typeof outerSpaceFolderReceipts.$inferSelect,
) {
  return decodeSpaceFolderReceipt(decodeStoredJson(row.receiptJson))
}

export function parseVersionRef(
  row: typeof outerSpaceFolderVersions.$inferSelect,
) {
  return Schema.decodeUnknownSync(SpaceFolderVersionRefSchema)({
    folderId: row.folderId,
    versionId: row.versionId,
    ordinal: row.ordinal,
    folderGeneration: row.folderGeneration,
    descriptorSchemaVersion: row.descriptorSchemaVersion,
    providerProtocolVersion: row.providerProtocolVersion,
    providerArtifactFingerprint: row.providerArtifactFingerprint,
    providerRefFormatVersion: row.providerRefFormatVersion,
    providerRefDigest: row.providerRefDigest,
    providerAttestation: decodeStoredJson(row.providerAttestationJson),
    kindId: row.kindId,
    providerRef: decodeStoredJson(row.providerRefJson),
  })
}

export function parseVersion(
  row: typeof outerSpaceFolderVersions.$inferSelect,
  parentRow?: typeof outerSpaceFolderVersions.$inferSelect,
  restoredRow?: typeof outerSpaceFolderVersions.$inferSelect,
) {
  return decodeSpaceFolderVersion({
    schemaVersion: SPACE_FOLDER_VERSION_SCHEMA_VERSION,
    ref: parseVersionRef(row),
    parentVersionRef: parentRow ? parseVersionRef(parentRow) : null,
    producerTaskRef:
      row.producerTaskId === null
        ? null
        : { kind: "task", taskId: row.producerTaskId },
    settlementReceiptId: row.settlementReceiptId,
    restoredFromVersionRef: restoredRow ? parseVersionRef(restoredRow) : null,
    state: "available",
    createdAt: row.createdAt,
  })
}

export function versionRecord(
  version: SpaceFolderVersion,
): FolderVersionRecord {
  return {
    ref: version.ref,
    parentVersionId: version.parentVersionRef?.versionId ?? null,
    producerTaskId: version.producerTaskRef?.taskId ?? null,
    restoredFromVersionId: version.restoredFromVersionRef?.versionId ?? null,
    settlementReceiptId: version.settlementReceiptId,
    createdAt: version.createdAt,
  }
}

export function parseScopeRevision(
  row: typeof outerRootFolderScopeRevisions.$inferSelect,
) {
  return decodeTaskFolderScopeRevision(decodeStoredJson(row.revisionJson))
}

export function parseBinding(row: typeof outerTaskFolderBindings.$inferSelect) {
  return decodeTaskFolderBinding(decodeStoredJson(row.bindingJson))
}

export function parseTaskExecutionContext(
  row: typeof outerTaskFolderExecutionContexts.$inferSelect,
) {
  return decodeTaskFolderExecutionContext(decodeStoredJson(row.contextJson))
}

export function parseCommitOperation(
  row: typeof outerFolderCommitOperations.$inferSelect,
) {
  return decodeFolderCommitOperation(decodeStoredJson(row.operationJson))
}

export function parseTask(
  database: SqliteGatewayDatabaseService,
  row: typeof taskRows.$inferSelect,
) {
  return storedTaskOfRow(database, row).pipe(
    Effect.mapError((undecodable) =>
      failure("recovery_required", undecodable.message, {
        cause: undecodable,
      }),
    ),
  )
}

function principalKey(principal: OwnerPrincipalRef) {
  return `${principal.kind}:${ownerId(principal)}`
}

export function subjectKey(
  subject: SpaceFolderRestrictionInput["subject"],
): string {
  switch (subject.kind) {
    case "principal":
      return principalKey(subject.principal)
    case "space_member":
      return subject.memberId
    case "grant_class":
      return subject.grantClass
  }
  return subject
}

export function restrictionNames(
  restriction: { readonly subjectKind: string; readonly subjectKey: string },
  person: OwnerPrincipalRef,
  spaceOwner: OwnerPrincipalRef,
) {
  switch (restriction.subjectKind) {
    case "principal":
      return restriction.subjectKey === principalKey(person)
    case "space_member":
      return restriction.subjectKey === ownerId(person)
    case "grant_class":
      return restriction.subjectKey === "space_owner"
        ? principalKey(spaceOwner) === principalKey(person)
        : restriction.subjectKey === person.kind
    default:
      return true
  }
}

export const FolderCustodyRecordSchema = Schema.Struct({
  custodyId: Schema.NonEmptyString,
  folderId: SpaceFolderSchema.fields.folderId,
  kindId: SpaceFolderSchema.fields.kindId,
  providerId: Schema.NonEmptyString,
  custodyRoot: Schema.NonEmptyString,
  status: Schema.Literals(["preparing", "ready", "unavailable", "revoked"]),
  createdAt: Schema.NonEmptyString,
  updatedAt: Schema.NonEmptyString,
}).annotate({ identifier: "FolderCustodyRecord" })

export const FolderProviderPreparationPayloadSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)

export const PreparedFolderRegistrationSchema = Schema.Struct({
  source: Schema.optional(FolderCaptureSourceSchema),
  baselineLeadBundle: Schema.optional(FolderLeadBundleRefSchema),
  folder: SpaceFolderSchema,
  role: Schema.NullOr(SpaceFolderRoleSchema),
  custody: Schema.NullOr(FolderCustodyRecordSchema),
  baselineVersion: Schema.NullOr(SpaceFolderVersionSchema),
  receipt: SpaceFolderReceiptSchema,
  preparation: Schema.Struct({
    preparationId: Schema.NonEmptyString,
    providerId: Schema.NonEmptyString,
    payload: FolderProviderPreparationPayloadSchema,
  }),
}).annotate({ identifier: "PreparedFolderRegistration" })

export type PreparedFolderRegistration = Schema.Schema.Type<
  typeof PreparedFolderRegistrationSchema
>

export const RecoverableFolderRegistrationSchema = Schema.Struct({
  folder: SpaceFolderSchema,
  custody: Schema.NullOr(FolderCustodyRecordSchema),
  baselineVersion: Schema.NullOr(SpaceFolderVersionSchema),
  preparationId: Schema.NonEmptyString,
  providerId: Schema.NonEmptyString,
  payload: FolderProviderPreparationPayloadSchema,
}).annotate({ identifier: "RecoverableFolderRegistration" })

export type RecoverableFolderRegistration = Schema.Schema.Type<
  typeof RecoverableFolderRegistrationSchema
>

export const RecoverableFolderSettlementSchema = Schema.Struct({
  operation: FolderCommitOperationSchema,
  items: Schema.Array(FolderCommitOperationItemSchema),
}).annotate({ identifier: "RecoverableFolderSettlement" })

export type RecoverableFolderSettlement = Schema.Schema.Type<
  typeof RecoverableFolderSettlementSchema
>
