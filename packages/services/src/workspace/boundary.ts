import { Effect, Schema } from "effect"
import { type Path as EffectPath, Path } from "effect/Path"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

/**
 * The workspace boundary ruling (target architecture §12): authored/source
 * material belongs in the workspace; runtime/system state does not. This
 * module is the shared path guard that enforces it — substrate writers
 * assert their state roots against workspace roots, and the closed set of
 * authored-material writers below is the only sanctioned way for the system
 * to write into a workspace.
 */

/**
 * The allow-list of authored-material writers into the workspace. A closed
 * first-party set (no extension pressure): the user's/Invocation's own file
 * tools, which act on the owner's behalf across the whole workspace.
 */
export const WorkspaceAuthoredWriter = Schema.Literals([
  "user_file_tools",
  "attempt_file_tools",
])
export type WorkspaceAuthoredWriter = Schema.Schema.Type<
  typeof WorkspaceAuthoredWriter
>

/**
 * Writer → the workspace-relative subtree it may write into. The empty
 * string means the whole workspace (user/Invocation file tools are the owner's
 * hands; their scope is governed by entitlements, not this table).
 */
export const workspaceAuthoredWriterRoots = {
  user_file_tools: "",
  attempt_file_tools: "",
} satisfies Record<WorkspaceAuthoredWriter, string>

export const WorkspaceBoundaryError = Schema.Struct({
  code: NonEmptyString,
  message: Schema.String,
  details: Schema.optional(UnknownRecord),
})
export type WorkspaceBoundaryError = Schema.Schema.Type<
  typeof WorkspaceBoundaryError
>

const decodeError = Schema.decodeUnknownSync(WorkspaceBoundaryError)
type WorkspaceBoundaryErrorDetails = NonNullable<
  WorkspaceBoundaryError["details"]
>

export function workspaceBoundaryError(
  code: string,
  message: string,
  details?: WorkspaceBoundaryErrorDetails,
): WorkspaceBoundaryError {
  return decodeError({
    code,
    message,
    ...(details ? { details } : {}),
  })
}

export const WorkspaceAuthoredWriteRequest = Schema.Struct({
  writer: WorkspaceAuthoredWriter,
  workspaceRoot: NonEmptyString,
  targetPath: NonEmptyString,
})
export type WorkspaceAuthoredWriteRequest = Schema.Schema.Type<
  typeof WorkspaceAuthoredWriteRequest
>

export const WorkspaceRuntimeStateCheckRequest = Schema.Struct({
  subsystem: NonEmptyString,
  statePath: NonEmptyString,
  workspaceRoots: Schema.Array(NonEmptyString),
})
export type WorkspaceRuntimeStateCheckRequest = Schema.Schema.Type<
  typeof WorkspaceRuntimeStateCheckRequest
>

const decodeAuthoredWriteRequest = Schema.decodeUnknownEffect(
  WorkspaceAuthoredWriteRequest,
)
const decodeRuntimeStateCheckRequest = Schema.decodeUnknownEffect(
  WorkspaceRuntimeStateCheckRequest,
)

function invalidRequest(details: WorkspaceBoundaryErrorDetails) {
  return (cause: unknown): WorkspaceBoundaryError =>
    workspaceBoundaryError(
      "workspace_boundary_request_invalid",
      "Invalid workspace boundary check request.",
      { ...details, error: String(cause) },
    )
}

/**
 * The path of `target` relative to `root` when `target` is inside `root`
 * (the root itself relativizes to "."), or `undefined` when it escapes.
 */
export function workspaceRelativePath(input: {
  readonly path: EffectPath
  readonly root: string
  readonly target: string
}): string | undefined {
  const relative = input.path.relative(
    input.path.resolve(input.root),
    input.path.resolve(input.target),
  )
  if (relative === "") return "."
  if (
    relative === ".." ||
    relative.startsWith(`..${input.path.sep}`) ||
    input.path.isAbsolute(relative)
  ) {
    return undefined
  }
  return relative
}

export function isInsideWorkspaceRoot(input: {
  readonly path: EffectPath
  readonly workspaceRoot: string
  readonly candidatePath: string
}): boolean {
  return (
    workspaceRelativePath({
      path: input.path,
      root: input.workspaceRoot,
      target: input.candidatePath,
    }) !== undefined
  )
}

/**
 * Asserts an authored-material write into the workspace: the writer must be
 * on the allow-list and the target must stay inside the writer's sanctioned
 * subtree of the workspace. Succeeds with the workspace-relative path.
 */
export function assertAuthoredWorkspaceWrite(input: {
  readonly writer: WorkspaceAuthoredWriter
  readonly workspaceRoot: string
  readonly targetPath: string
}): Effect.Effect<string, WorkspaceBoundaryError, Path> {
  return Effect.gen(function* () {
    const path = yield* Path
    const request = yield* decodeAuthoredWriteRequest(input).pipe(
      Effect.mapError(invalidRequest({ check: "authored_workspace_write" })),
    )
    const relative = workspaceRelativePath({
      path,
      root: request.workspaceRoot,
      target: request.targetPath,
    })
    if (relative === undefined) {
      return yield* Effect.fail(
        workspaceBoundaryError(
          "workspace_write_outside_workspace",
          "Authored workspace write escaped the workspace root.",
          {
            writer: request.writer,
            workspaceRoot: request.workspaceRoot,
            targetPath: request.targetPath,
          },
        ),
      )
    }
    const writerRoot = workspaceAuthoredWriterRoots[request.writer]
    if (writerRoot !== "") {
      const insideWriterRoot = workspaceRelativePath({
        path,
        root: path.resolve(request.workspaceRoot, writerRoot),
        target: request.targetPath,
      })
      if (insideWriterRoot === undefined) {
        return yield* Effect.fail(
          workspaceBoundaryError(
            "workspace_write_outside_writer_root",
            "Authored workspace write escaped the writer's allow-listed subtree.",
            {
              writer: request.writer,
              writerRoot,
              workspaceRoot: request.workspaceRoot,
              targetPath: request.targetPath,
            },
          ),
        )
      }
    }
    return relative
  })
}

/**
 * Asserts a runtime/system state path lives outside every workspace root
 * (target architecture §12: a system that stashes state in the workspace is
 * hiding state from its owner). Succeeds with the resolved state path.
 */
export function assertRuntimeStatePathOutsideWorkspace(input: {
  readonly subsystem: string
  readonly statePath: string
  readonly workspaceRoots: readonly string[]
}): Effect.Effect<string, WorkspaceBoundaryError, Path> {
  return Effect.gen(function* () {
    const path = yield* Path
    const request = yield* decodeRuntimeStateCheckRequest(input).pipe(
      Effect.mapError(invalidRequest({ check: "runtime_state_path" })),
    )
    const resolvedStatePath = path.resolve(request.statePath)
    for (const workspaceRoot of request.workspaceRoots) {
      if (
        isInsideWorkspaceRoot({
          path,
          workspaceRoot,
          candidatePath: resolvedStatePath,
        })
      ) {
        return yield* Effect.fail(
          workspaceBoundaryError(
            "workspace_runtime_state_inside_workspace",
            "Runtime/system state path is inside a workspace root.",
            {
              subsystem: request.subsystem,
              statePath: resolvedStatePath,
              workspaceRoot,
            },
          ),
        )
      }
    }
    return resolvedStatePath
  })
}
