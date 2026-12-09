import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import type { FolderWorkspaceContinuationRef } from "@outer/gate/contracts/space-folders"
import {
  ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION,
  AttemptResourceAuthoritySnapshotSchema,
  type AttemptResourceAuthoritySnapshot,
  AttemptResourceWorkspacePlanSchema,
  FolderPreparationAuthoritySchema,
  type FolderPreparationAuthority,
  FolderWorkspaceIdSchema,
  FolderWorkspaceLeaseIdSchema,
  TaskFolderBindingSetSchema,
  spaceFolderMountTargetPath,
  INVOCATION_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION_V2,
  FOLDER_PREPARATION_AUTHORITY_SCHEMA_VERSION,
} from "@outer/gate/contracts/space-folders"
import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { Data, Effect, Schema } from "effect"

import { durableIdentityDigest } from "@outer/invocation-kernel/durable-identity"

export {
  ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION,
  AttemptResourceAuthoritySnapshotSchema,
  AttemptResourceWorkspacePlanSchema,
}
export type { AttemptResourceAuthoritySnapshot }

export class AttemptResourceAuthoritySnapshotCurrentnessError extends Data.TaggedError(
  "AttemptResourceAuthoritySnapshotCurrentnessError",
)<{ readonly reason: string }> {}

const canonicalFolderAuthoritySnapshotJson = sharedCanonicalJson

export function folderPreparationContentDigest(value: GatewayUnknownValue) {
  return durableIdentityDigest(FOLDER_PREPARATION_AUTHORITY_SCHEMA_VERSION, [
    canonicalFolderAuthoritySnapshotJson(value),
  ]).pipe(Effect.map((digest) => `sha256:${digest}` as const))
}

export function createFolderPreparationAuthority(
  input: Omit<
    FolderPreparationAuthority,
    "schemaVersion" | "recipesDigest" | "digest"
  >,
) {
  return Effect.gen(function* () {
    const recipes = yield* Schema.decodeUnknownEffect(
      FolderPreparationAuthoritySchema.fields.recipes,
    )(input.recipes)
    const content = {
      ...input,
      schemaVersion: FOLDER_PREPARATION_AUTHORITY_SCHEMA_VERSION,
      recipes,
      recipesDigest: yield* folderPreparationContentDigest(recipes),
    }
    return yield* Schema.decodeUnknownEffect(FolderPreparationAuthoritySchema)({
      ...content,
      digest: yield* folderPreparationContentDigest(content),
    })
  })
}

export function decodeFolderPreparationAuthority(value: unknown) {
  return Effect.gen(function* () {
    const authority = yield* Schema.decodeUnknownEffect(
      FolderPreparationAuthoritySchema,
      { onExcessProperty: "error" },
    )(value)
    const { digest, ...content } = authority
    if (
      authority.recipesDigest !==
        (yield* folderPreparationContentDigest(authority.recipes)) ||
      digest !== (yield* folderPreparationContentDigest(content))
    )
      return yield* new AttemptResourceAuthoritySnapshotCurrentnessError({
        reason:
          "Folder preparation authority does not match its frozen configuration and recipe digests.",
      })
    return authority
  })
}

type FolderAuthoritySnapshotInput = {
  readonly taskId: string
  readonly attemptId: string
  readonly bindingSet: unknown
  readonly resourceUsage?: "none"
  readonly preparationAuthority?: FolderPreparationAuthority | null
  readonly taskPlaceBinding?: TaskPlaceBinding | null
  readonly workspaceContinuations?: ReadonlyArray<{
    readonly bindingId: string
    readonly predecessor: FolderWorkspaceContinuationRef
  }>
}

export function attemptResourceAuthoritySnapshot(
  input: FolderAuthoritySnapshotInput,
) {
  return constructFolderAuthoritySnapshot(
    input,
    ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION,
  )
}

function constructFolderAuthoritySnapshot(
  input: FolderAuthoritySnapshotInput,
  version: AttemptResourceAuthoritySnapshot["schemaVersion"],
) {
  return Effect.gen(function* () {
    const historical =
      version === INVOCATION_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION_V2
    const preparationAuthority =
      input.preparationAuthority == null
        ? null
        : yield* decodeFolderPreparationAuthority(input.preparationAuthority)
    const bindingSet = yield* Schema.decodeUnknownEffect(
      TaskFolderBindingSetSchema,
      { onExcessProperty: "error" },
    )(input.bindingSet)
    const workspacePlans: Array<
      Schema.Schema.Type<typeof AttemptResourceWorkspacePlanSchema>
    > = []
    for (const binding of bindingSet.bindings) {
      if (input.resourceUsage === "none") continue
      if (binding.kind !== "workspace" || binding.status !== "active") continue
      const workspaceDigest = yield* durableIdentityDigest(
        historical
          ? "invocation-folder-workspace.v1"
          : "invocation-folder-workspace.v2",
        [
          canonicalFolderAuthoritySnapshotJson(
            historical
              ? { taskId: input.taskId, bindingId: binding.bindingId }
              : {
                  taskId: input.taskId,
                  bindingId: binding.bindingId,
                  taskPlaceBinding: input.taskPlaceBinding ?? null,
                },
          ),
        ],
      )
      const leaseDigest = yield* durableIdentityDigest(
        "invocation-folder-workspace-lease.v1",
        [
          canonicalFolderAuthoritySnapshotJson({
            taskId: input.taskId,
            attemptId: input.attemptId,
            bindingId: binding.bindingId,
          }),
        ],
      )
      const workspaceId = yield* Schema.decodeUnknownEffect(
        FolderWorkspaceIdSchema,
      )(`folder_workspace:${workspaceDigest}`)
      const leaseId = yield* Schema.decodeUnknownEffect(
        FolderWorkspaceLeaseIdSchema,
      )(`folder_workspace_lease:${leaseDigest}`)
      workspacePlans.push({
        bindingId: binding.bindingId,
        folderId: binding.folderId,
        workspaceId,
        leaseId,
        baseVersionRef: binding.baseVersionRef,
        settlementVersionRef: binding.baseVersionRef,
        access: binding.access,
        targetPath: spaceFolderMountTargetPath(binding.folderId),
      })
    }
    let encoded: GatewayRecord = {
      schemaVersion: version,
      taskId: input.taskId,
      attemptId: input.attemptId,
      bindingRevision: bindingSet.revision,
      bindingSet,
      workspacePlans,
    }
    if (!historical) {
      encoded = {
        ...encoded,
        taskPlaceBinding: input.taskPlaceBinding ?? null,
        workspaceContinuations: input.workspaceContinuations ?? [],
      }
    }
    if (version === ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION) {
      encoded = {
        ...encoded,
        preparationAuthority,
        ...(input.resourceUsage === "none" ? { resourceUsage: "none" } : {}),
      }
    }
    return yield* Schema.decodeUnknownEffect(
      AttemptResourceAuthoritySnapshotSchema,
      { onExcessProperty: "error" },
    )(encoded)
  })
}

export function decodeAttemptFolderAuthoritySnapshot(value: unknown) {
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      AttemptResourceAuthoritySnapshotSchema,
      { onExcessProperty: "error" },
    )(value)
    let input: FolderAuthoritySnapshotInput = {
      taskId: decoded.taskId,
      attemptId: decoded.attemptId,
      bindingSet: decoded.bindingSet,
    }
    if (
      decoded.schemaVersion !==
      INVOCATION_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION_V2
    ) {
      input = {
        ...input,
        taskPlaceBinding: decoded.taskPlaceBinding,
        workspaceContinuations: decoded.workspaceContinuations,
      }
    }
    if (
      decoded.schemaVersion ===
      ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION
    ) {
      input = {
        ...input,
        preparationAuthority: decoded.preparationAuthority,
        ...(decoded.resourceUsage === "none" ? { resourceUsage: "none" } : {}),
      }
    }
    const expected = yield* constructFolderAuthoritySnapshot(
      input,
      decoded.schemaVersion,
    )
    if (
      canonicalFolderAuthoritySnapshotJson(decoded) !==
      canonicalFolderAuthoritySnapshotJson(expected)
    ) {
      return yield* new AttemptResourceAuthoritySnapshotCurrentnessError({
        reason:
          "Invocation Folder workspace plan does not match its deterministic host authority.",
      })
    }
    return decoded
  })
}
