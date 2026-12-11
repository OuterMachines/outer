import type { AttemptResourceAuthoritySnapshot } from "@outer/gate/contracts/space-folders"
import { Effect } from "effect"

export function requireFolderProvisionRead(input: {
  readonly folderAuthority: AttemptResourceAuthoritySnapshot
  readonly taskId: string
  readonly attemptId: string
  readonly folders: ReadonlyArray<{
    readonly folderId: string
    readonly folderGeneration: number
    readonly folderVersionId?: string | null
  }>
  readonly completeFamily?: boolean
}) {
  return Effect.gen(function* () {
    const committed = input.folderAuthority.bindingSet.bindings
      .filter(({ status }) => status === "active")
      .map(({ registration }) => registration.source)
    if (
      input.folderAuthority.taskId !== input.taskId ||
      input.folderAuthority.attemptId !== input.attemptId ||
      input.folders.length === 0 ||
      new Set(input.folders.map((folder) => folder.folderId)).size !==
        input.folders.length ||
      committed.length === 0 ||
      (input.completeFamily === true &&
        committed.length !== input.folders.length) ||
      input.folders.some(
        (folder) =>
          committed.filter(
            (source) =>
              source.folderId === folder.folderId &&
              source.folderGeneration === folder.folderGeneration &&
              (folder.folderVersionId === undefined ||
                source.folderVersionId === folder.folderVersionId),
          ).length !== 1,
      )
    ) {
      return yield* Effect.fail(
        new Error(
          "Later Folder read does not match the Attempt's committed Folder bindings.",
        ),
      )
    }
    return yield* Effect.void
  })
}
