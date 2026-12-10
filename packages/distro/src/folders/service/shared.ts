import {
  folderRefSegment,
  FolderCustodyIdSchema,
  FolderFetchGrantIdSchema,
  type SpaceFolder,
  SpaceFolderError,
  SpaceFolderIdSchema,
  SpaceFolderReceiptIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { FolderKindProviderFailureSchema } from "@outer/services/folder-kind"
import { folderStorageInsufficient } from "@outer/services/folder-content"
import {
  Effect,
  Context as EffectContext,
  Option,
  Predicate,
  Schema,
} from "effect"

export const CURRENT_TREE_ORDINAL_WIDTH = 16

export const RETIREMENT_BATCH = 200

export const WHOLE_STORE_LISTING_FROM = 4096

export const AUDITED_MANIFESTS_KEPT = 256

export const CONTENT_WRITING_OPERATIONS: ReadonlySet<string> = new Set([
  "prepareRegistration",
  "finalizeRegistration",
  "prepareIntegration",
  "finalizeSettlement",
  "recoverSettlement",
  "captureFolder",
  "mergeOnto",
  "importVersion",
  "seal",
  "commitFiles",
])

export function folderFetchRefspec(folderId: string) {
  return `+refs/heads/outer/review/${folderRefSegment(folderId)}/*:refs/remotes/outer/outer/review/*`
}

export const CHANGES_PENDING = "changesPending"

export type FolderSettlementFaultPoint =
  | "after_operation_reserved"
  | "after_provider_prepare"
  | "after_prepared_item_persisted"
  | "after_all_heads_cas"
  | "after_pending_finalize"
  | "before_provider_finalize"
  | "after_provider_finalize"
  | "after_canonical_finalize"
  | "after_workspace_cleanup"

type FolderSettlementFaultProbeApi = {
  readonly checkpoint: (input: {
    readonly point: FolderSettlementFaultPoint
    readonly operationId: string
    readonly taskId: string
    readonly folderId: SpaceFolder["folderId"] | null
  }) => Effect.Effect<void, SpaceFolderError>
}

export class FolderSettlementFaultProbe extends EffectContext.Service<
  FolderSettlementFaultProbe,
  FolderSettlementFaultProbeApi
>()("@outer/distro/FolderSettlementFaultProbe") {}

export function runtimeError(
  code:
    | "provider_unavailable"
    | "provider_finalization_required"
    | "folder_action_consent_required"
    | "folder_missing"
    | "confinement_conflict"
    | "settlement_commit_failed"
    | "recovery_required"
    | "manifest_invalid"
    | "descriptor_invalid"
    | "kind_unavailable"
    | "provider_settlement_conflict"
    | "folder_head_conflict"
    | "provider_version_incompatible"
    | "live_diff_unavailable"
    | "custody_fetch_unauthorized"
    | "folder_authorization_denied"
    | "storage_insufficient",
  message: string,
  folderId?: SpaceFolder["folderId"],
  cause?: unknown,
) {
  return new SpaceFolderError(
    Object.assign(
      { code, message },
      folderId === undefined ? undefined : { folderId },
      cause === undefined ? undefined : { cause },
    ),
  )
}

export function contentFailureCode(cause: unknown) {
  return folderStorageInsufficient(cause)
    ? ("storage_insufficient" as const)
    : ("provider_unavailable" as const)
}

export function providerLacksOperation(failure: Error, operation: string) {
  const missing = [
    `does not declare operation: ${operation}`,
    `does not expose operation: ${operation}`,
  ]
  let candidate: unknown = failure
  for (let depth = 0; depth < 8; depth += 1) {
    const message = Predicate.hasProperty(candidate, "message")
      ? String(candidate.message)
      : ""
    if (missing.some((text) => message.includes(text))) return true
    if (!Predicate.hasProperty(candidate, "cause")) return false
    candidate = candidate.cause
  }
  return false
}

export function providerRefusesRequest(failure: Error) {
  let candidate: unknown = failure
  for (let depth = 0; depth < 8; depth += 1) {
    if (
      Predicate.hasProperty(candidate, "message") &&
      String(candidate.message).includes("request failed schema validation")
    )
      return true
    if (!Predicate.hasProperty(candidate, "cause")) return false
    candidate = candidate.cause
  }
  return false
}

export function mapRuntimeFailure(
  cause: unknown,
  message: string,
  folderId?: SpaceFolder["folderId"],
) {
  if (cause instanceof SpaceFolderError) return cause
  let candidate: unknown = cause
  for (let depth = 0; depth < 4; depth += 1) {
    const providerFailure = Schema.decodeUnknownOption(
      FolderKindProviderFailureSchema,
      { onExcessProperty: "ignore" },
    )(candidate)
    if (Option.isSome(providerFailure)) {
      const code =
        providerFailure.value.code === "settlement_conflict"
          ? "provider_settlement_conflict"
          : providerFailure.value.code === "version_incompatible"
            ? "provider_version_incompatible"
            : providerFailure.value.code === "descriptor_invalid"
              ? "descriptor_invalid"
              : providerFailure.value.code === "storage_insufficient"
                ? "storage_insufficient"
                : "provider_unavailable"
      return runtimeError(
        code,
        providerFailure.value.message || message,
        folderId,
        cause,
      )
    }
    if (!Predicate.hasProperty(candidate, "cause")) {
      break
    }
    candidate = candidate.cause
  }
  return runtimeError("provider_unavailable", message, folderId, cause)
}

export const folderVersionId = () =>
  Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
    `space_folder_version:${crypto.randomUUID()}`,
  )

export const spaceFolderId = () =>
  Schema.decodeUnknownSync(SpaceFolderIdSchema)(
    `space_folder:${crypto.randomUUID()}`,
  )

export const folderCustodyId = (folderId: SpaceFolder["folderId"]) =>
  Schema.decodeUnknownSync(FolderCustodyIdSchema)(`folder_custody:${folderId}`)

export const folderFetchGrantId = () =>
  Schema.decodeUnknownSync(FolderFetchGrantIdSchema)(
    `folder_fetch_grant:${crypto.randomUUID()}`,
  )

export const folderReceiptId = () =>
  Schema.decodeUnknownSync(SpaceFolderReceiptIdSchema)(
    `receipt:${crypto.randomUUID()}`,
  )

export function sha256Text(value: string) {
  return Effect.promise(async () => {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(value),
    )
    return `sha256:${Buffer.from(digest).toString("hex")}`
  })
}

export function providerContext(folder: SpaceFolder) {
  return {
    folderId: folder.folderId,
    kindId: folder.kindId,
    descriptorSchemaVersion: folder.descriptorSchemaVersion,
    descriptor: folder.descriptor,
    providerProtocolVersion: folder.providerProtocolVersion,
    providerArtifactFingerprint: folder.providerArtifactFingerprint,
    ...(folder.remotes !== undefined && folder.remotes.length > 0
      ? { remotes: folder.remotes }
      : {}),
  } as const
}

export type FolderProviderContext = ReturnType<typeof providerContext>

export type FolderProviderMountGrant = {
  readonly grantId: string
  readonly mountPath: string
  readonly access: "read_only" | "read_write"
}

export function mountGrant(
  path: string,
  access: "read_only" | "read_write",
): FolderProviderMountGrant {
  return {
    grantId: `folder_mount_grant:${crypto.randomUUID()}`,
    mountPath: path,
    access,
  }
}

export function assertProviderAttestation(input: {
  readonly folder: SpaceFolder
  readonly attestation: {
    readonly complete: boolean
    readonly conflictFree: boolean
    readonly writableContentAccountedFor: boolean
    readonly providerRefFormatVersion: string
  }
}) {
  return input.attestation.complete &&
    input.attestation.conflictFree &&
    input.attestation.writableContentAccountedFor &&
    input.attestation.providerRefFormatVersion ===
      input.folder.providerRefFormatVersion
    ? Effect.void
    : Effect.fail(
        runtimeError(
          "settlement_commit_failed",
          "Folder provider did not attest a complete, conflict-free settlement in the registered ref format.",
          input.folder.folderId,
        ),
      )
}
