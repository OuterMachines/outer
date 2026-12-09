import type { PlaceAttemptWorkspace } from "@outer/services/place"
import type { FolderContentStore } from "@outer/services/folder-content"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import type { makeExecWorkspaceTransfer } from "@outermachines/visor/agent/workspace-transfer"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export const execTaskWorkspaceId = (value: {
  readonly taskId: string
  readonly target: string
  readonly session?: string
}) =>
  Crypto.Crypto.use((crypto) =>
    crypto.digest("SHA-256", new TextEncoder().encode(canonicalJson(value))),
  ).pipe(Effect.map((bytes) => `task-root:sha256:${Hex.encode(bytes)}`))

export const materializeExecWorkspaces = (input: {
  readonly workspace: PlaceAttemptWorkspace
  readonly taskId: string
  readonly session?: string
  readonly hostPathsShared?: true
  readonly transfer: Effect.Success<
    ReturnType<typeof makeExecWorkspaceTransfer>
  >
  readonly content: Pick<FolderContentStore, "readChunk">
  readonly copiesEagerly?: boolean
  readonly reopensTaskFolders?: true
  readonly takesOverTaskFolders?: true
}) =>
  Effect.gen(function* () {
    const { workspace, transfer } = input
    const paths: Array<{ readonly from: string; readonly to: string }> = []
    const execWorkspaces = new Map<string, string>()
    const taskFolders = new Map<string, string>()
    for (const logical of workspace.logicalWorkspaces) {
      if (
        !workspace.hostBinding.mounts.some(
          (mount) =>
            mount.targetPath === logical.materializations[0].logicalTarget,
        )
      )
        return yield* Effect.fail(
          new Error("Native Folder input has no exact admitted logical mount."),
        )
    }
    for (const mount of workspace.hostBinding.mounts) {
      if (
        workspace.folderExecutionDirectory?.mounts.some(
          (folder) =>
            folder.placement === "on_disk" &&
            folder.targetPath === mount.targetPath,
        )
      ) {
        if (input.hostPathsShared !== true)
          return yield* Effect.fail(
            new Error("On-disk Folders require an admitted host share."),
          )
        paths.push({ from: mount.hostPath, to: mount.hostPath })
        continue
      }
      const logical = workspace.logicalWorkspaces.find(
        (candidate) =>
          candidate.materializations[0].logicalTarget === mount.targetPath,
      )
      const initial = workspace.initialWorkspaces?.find(
        (pages) => pages[0].logicalTarget === mount.targetPath,
      )
      const workspaceId =
        input.session === undefined && logical !== undefined
          ? logical.workspaceId
          : yield* execTaskWorkspaceId({
              taskId: input.taskId,
              target: mount.targetPath,
              session: input.session,
            })
      execWorkspaces.set(mount.targetPath, workspaceId)
      const entries =
        (logical?.materializations ?? initial)?.flatMap(
          (page) => page.entries,
        ) ?? []
      yield* Effect.logDebug("Preparing native workspace", {
        target: mount.targetPath,
        entries: entries.length,
        bytes: entries.reduce(
          (total, entry) =>
            total + (entry.kind === "file" ? entry.byteLength : 0),
          0,
        ),
      })
      const directory = workspace.folderExecutionDirectory
      const secondary =
        directory?.kind === "folder_workspace"
          ? directory.mounts.find(
              (folder) =>
                folder.placement === "copied_in" &&
                folder.folderId !== directory.primaryFolderId &&
                folder.targetPath === mount.targetPath,
            )
          : undefined
      const keptInPlace =
        (secondary === undefined || input.copiesEagerly === true) &&
        (mount.access === "read_only" ||
          directory?.mounts.some(
            (folder) =>
              folder.placement === "copied_in" &&
              folder.access === "read_write" &&
              folder.targetPath === mount.targetPath,
          ) === true)
      const root = yield* (
        keptInPlace
          ? Effect.gen(function* () {
              const placed = yield* transfer.materializeKeyed(
                yield* execTaskWorkspaceId({
                  taskId: input.taskId,
                  target: mount.targetPath,
                }),
                workspaceId,
                entries,
                { content: input.content.readChunk },
              )
              execWorkspaces.set(mount.targetPath, placed.workspaceId)
              return placed.root
            })
          : secondary === undefined || input.copiesEagerly === true
            ? transfer.materialize(workspaceId, entries, {
                content: input.content.readChunk,
                reopen:
                  input.reopensTaskFolders === true && entries.length === 0
                    ? true
                    : undefined,
                takeOver: input.takesOverTaskFolders,
              })
            : transfer.defer(workspaceId, entries, {
                content: input.content.readChunk,
                folder: secondary.folderName,
              })
      ).pipe(
        Effect.withSpan("task.invocation.native.workspace.materialize", {
          attributes: {
            taskId: input.taskId,
            target: mount.targetPath,
            entries: entries.length,
          },
        }),
      )
      paths.push({ from: mount.hostPath, to: root })
      if (entries.length === 0 && !keptInPlace && secondary === undefined)
        taskFolders.set(root, workspaceId)
    }
    return {
      paths,
      execWorkspaces,
      taskFolders,
      logicalWorkspaces: workspace.logicalWorkspaces.map((logical) => ({
        workspaceId: logical.workspaceId,
        logicalTarget: logical.materializations[0].logicalTarget,
      })),
    }
  })
