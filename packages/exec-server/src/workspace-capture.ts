import type { WorkspaceLogicalFolderCapture } from "@outer/services/place"
import {
  receiveFolderContent,
  type FolderContentStore,
} from "@outer/services/folder-content"
import {
  folderLogicalWorkspaceFromEntries,
  writeFolderTreeEntries,
} from "@outer/services/sandbox"
import { Effect, FileSystem, Path } from "effect"
import type { makeExecWorkspaceTransfer } from "@outermachines/visor/agent/workspace-transfer"

export const captureExecLogicalWorkspace = (input: {
  readonly transfer: Effect.Success<
    ReturnType<typeof makeExecWorkspaceTransfer>
  >
  readonly execWorkspaceId: string
  readonly workspaceId: WorkspaceLogicalFolderCapture["workspaceId"]
  readonly logicalTarget: string
  readonly since: string | null | undefined
}) =>
  Effect.gen(function* () {
    if (input.since === undefined) {
      const entries = yield* input.transfer.capture(input.execWorkspaceId)
      return {
        workspaceId: input.workspaceId,
        materializations: yield* folderLogicalWorkspaceFromEntries({
          logicalTarget: input.logicalTarget,
          entries,
        }),
      } satisfies WorkspaceLogicalFolderCapture
    }
    const captured = yield* input.transfer.captureChanges(
      input.execWorkspaceId,
      input.since,
    )
    const materializations = yield* folderLogicalWorkspaceFromEntries({
      logicalTarget: input.logicalTarget,
      entries: captured.entries,
    })
    return {
      workspaceId: input.workspaceId,
      materializations,
      cursor: captured.cursor,
      ...(captured.kind === "full"
        ? {}
        : {
            changes: { since: captured.since, removed: captured.removed },
          }),
    } satisfies WorkspaceLogicalFolderCapture
  })

export const checkpointExecWorkspace = (input: {
  readonly transfer: Effect.Success<
    ReturnType<typeof makeExecWorkspaceTransfer>
  >
  readonly workspaceId: string
  readonly hostPath: string
  readonly content: FolderContentStore
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const files = yield* Effect.context<FileSystem.FileSystem>()
      const entries = yield* input.transfer.capture(input.workspaceId)
      for (const entry of entries) {
        if (entry.kind !== "file") continue
        yield* receiveFolderContent({
          ref: entry,
          to: input.content,
          read: (offset) =>
            input.transfer
              .read(input.workspaceId, {
                path: entry.path,
                contentDigest: entry.contentDigest,
                offset,
              })
              .pipe(Effect.provide(files)),
        })
      }
      const temporary = yield* fs.makeTempDirectory({
        directory: path.dirname(input.hostPath),
        prefix: ".processor-checkpoint-",
      })
      yield* Effect.addFinalizer(() =>
        fs
          .remove(temporary, { force: true, recursive: true })
          .pipe(Effect.ignore),
      )
      yield* writeFolderTreeEntries({
        root: temporary,
        entries,
        content: input.content,
      })
      const previous = `${input.hostPath}.previous`
      yield* fs.remove(previous, { force: true, recursive: true })
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const hadPrevious = yield* fs.exists(input.hostPath)
          if (hadPrevious) yield* fs.rename(input.hostPath, previous)
          yield* fs
            .rename(temporary, input.hostPath)
            .pipe(
              Effect.onError(() =>
                hadPrevious
                  ? fs.rename(previous, input.hostPath).pipe(Effect.orDie)
                  : Effect.void,
              ),
            )
        }),
      )
      yield* fs.remove(previous, { force: true, recursive: true })
    }),
  )
