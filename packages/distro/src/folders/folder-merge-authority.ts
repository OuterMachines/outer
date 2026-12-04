import type { SpaceFolderError } from "@outer/gate/contracts/space-folders"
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
