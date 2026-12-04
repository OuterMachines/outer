import { Data, type Result } from "effect"
import type {
  FolderMergeOutcome,
  FolderMergeRefused,
} from "#outer/folders/folder-merge-types"
import type { WaitingChange } from "#outer/folders/waiting-changes"

export class WaitsForOwnerFolder extends Data.TaggedClass(
  "WaitsForOwnerFolder",
)<{
  readonly folder: string
  readonly question: string | null
}> {}

type KeptMerge = {
  readonly changes: ReadonlyArray<WaitingChange>
  readonly merged: Result.Result<
    FolderMergeOutcome | WaitsForOwnerFolder,
    FolderMergeRefused
  >
}

export class KeptMerges extends Data.TaggedClass("KeptMerges")<{
  readonly each: ReadonlyArray<KeptMerge>
}> {}
