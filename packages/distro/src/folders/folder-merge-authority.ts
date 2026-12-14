import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type {
  SpaceFolderError,
  SpaceFolderId,
  SpaceFolderVersion,
  SpaceFolderVersionId,
} from "@outer/gate/contracts/space-folders"
import { Context, Effect } from "effect"

export class FolderMergeAuthority extends Context.Service<
  FolderMergeAuthority,
  {
    readonly operationId: string
    readonly verify: Effect.Effect<void, SpaceFolderError>
    readonly inCommit: Effect.Effect<void, SpaceFolderError>
  }
>()("@outer/distro/FolderMergeAuthority") {}

export class ForwardedFolderMerge extends Context.Service<
  ForwardedFolderMerge,
  {
    readonly taskId: string
    readonly folderIds: ReadonlyArray<string>
  }
>()("@outer/distro/ForwardedFolderMerge") {}

export class JobFolderDecision extends Context.Service<
  JobFolderDecision,
  {
    readonly taskId: string
    readonly folderId: SpaceFolderId
    readonly actor: OwnerPrincipalRef
    readonly verify: Effect.Effect<void, SpaceFolderError>
    readonly versionId: SpaceFolderVersionId
    readonly phase: "stage" | "merge"
    readonly record: (
      version: SpaceFolderVersion,
    ) => Effect.Effect<void, SpaceFolderError>
  }
>()("@outer/distro/JobFolderDecision") {}
