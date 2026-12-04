import { Effect, Schema } from "effect"
import {
  receiveFolderContent,
  type FolderContentStore,
} from "#services/folder-content/index"
import { WorkspaceLogicalFolderStateSchema } from "#services/sandbox/workspace-provider"

export const EXECUTION_WORKSPACE_CAPTURE_CHUNK_BYTES = 16_384
const Cursor = Schema.NonEmptyString.check(Schema.isMaxLength(512))
const RemovedPath = Schema.NonEmptyString.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(
    /^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*\/\/)(?!.*\/$)[^\u0000\\]+$/u,
  ),
)

export const WorkspaceLogicalFolderCaptureSchema = Schema.Struct({
  ...WorkspaceLogicalFolderStateSchema.fields,
  cursor: Schema.optional(Schema.NullOr(Cursor)),
  changes: Schema.optional(
    Schema.Struct({
      since: Schema.NullOr(Cursor),
      removed: Schema.Array(RemovedPath),
    }),
  ),
})
export type WorkspaceLogicalFolderCapture = Schema.Schema.Type<
  typeof WorkspaceLogicalFolderCaptureSchema
>

export class ExecutionWorkspaceCaptureError extends Schema.TaggedError<ExecutionWorkspaceCaptureError>()(
  "ExecutionWorkspaceCaptureError",
  { message: Schema.String },
) {}
const refused = (message: string) =>
  new ExecutionWorkspaceCaptureError({ message })

export type ExecutionWorkspaceContentRead = (input: {
  readonly workspaceId: string
  readonly path: string
  readonly contentDigest: string
  readonly offset: number
}) => Effect.Effect<Uint8Array, Error>

export const ingestLogicalWorkspaceContent = (input: {
  readonly workspaces: ReadonlyArray<WorkspaceLogicalFolderCapture>
  readonly read: ExecutionWorkspaceContentRead | undefined
  readonly content: Pick<FolderContentStore, "has" | "receive">
}) =>
  Effect.gen(function* () {
    const received = new Set<string>()
    for (const workspace of input.workspaces) {
      for (const entry of workspace.materializations.flatMap(
        (page) => page.entries,
      )) {
        if (entry.kind !== "file" || received.has(entry.contentDigest)) continue
        received.add(entry.contentDigest)
        if (yield* input.content.has(entry.contentDigest)) continue
        const read = input.read
        if (read === undefined)
          return yield* Effect.fail(
            refused(
              `Captured Folder content ${entry.contentDigest} is absent and the place cannot stream it.`,
            ),
          )
        yield* receiveFolderContent({
          ref: entry,
          to: input.content,
          read: (offset) =>
            read({
              workspaceId: workspace.workspaceId,
              path: entry.path,
              contentDigest: entry.contentDigest,
              offset,
            }),
        })
      }
    }
    return yield* Effect.void
  })
