import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import type {
  FolderMergeArrived,
  FolderMergeOnto,
  FolderMergeOutcome,
  FolderMergeRefused,
  FolderMergeResolution,
} from "#outer/folders/folder-merge-types"

export type NamedFolderPaths = {
  readonly folderId: string
  readonly paths: ReadonlyArray<string>
}

export type TaskMergeRequest = {
  readonly taskId: string
  readonly attemptId: string | null
  readonly options?: GatewayJsonObject | undefined
  readonly folderIds?: ReadonlyArray<string> | undefined
  readonly named?: ReadonlyArray<NamedFolderPaths> | undefined
  readonly waits?: boolean | undefined
  readonly preview?: boolean | undefined
  readonly diffs?: boolean | undefined
  readonly resolutions?: ReadonlyArray<FolderMergeResolution> | undefined
}

export type MergedFolder =
  | {
      readonly outcome: "merged"
      readonly folderId: string
      readonly version:
        | Extract<
            FolderMergeOutcome,
            { readonly outcome: "merged" }
          >["versions"][number]
        | undefined
      readonly onto: FolderMergeOnto | undefined
      readonly arrived: ReadonlyArray<FolderMergeArrived>
      readonly told: ReadonlyArray<string>
      readonly paths: ReadonlyArray<string> | undefined
      readonly folderWait: string | null
      readonly withoutOptions?: true
    }
  | {
      readonly outcome: "waits"
      readonly folderId: string
      readonly reason: string
      readonly approval: boolean
      readonly replaces: boolean
      readonly paths: ReadonlyArray<string> | undefined
    }
  | {
      readonly outcome: "conflict"
      readonly folderId: string
      readonly folderVersion: {
        readonly versionId: string
        readonly ordinal: number
      }
      readonly paths: ReadonlyArray<string>
    }
  | {
      readonly outcome: "clean"
      readonly folderId: string
      readonly changes: Extract<
        FolderMergeOutcome,
        { readonly outcome: "clean" }
      >["changes"]
    }
  | {
      readonly outcome: "refused"
      readonly folderId: string
      readonly code: FolderMergeRefused["code"]
      readonly message: string
    }

export type TaskMergeResult = {
  readonly folders: ReadonlyArray<MergedFolder>
  readonly copies: number
}

export type RestoredFolder = {
  readonly folderId: string
  readonly paths: ReadonlyArray<string>
  readonly saved: string | null
}

export type DroppedBranch = {
  readonly folderId: string
  readonly paths: ReadonlyArray<string>
  readonly versions: ReadonlyArray<string>
}

export type RestoreTarget =
  | { readonly kind: "base" }
  | { readonly kind: "version"; readonly number: number }

export type UnmergedChanges = {
  readonly folders: ReadonlyArray<NamedFolderPaths>
  readonly waiting: ReadonlyArray<{
    readonly folderId: string
    readonly reason: string
  }>
}

export function waitsToLand(refused: FolderMergeRefused) {
  return refused.code === "busy" || refused.code === "unpinned"
}
