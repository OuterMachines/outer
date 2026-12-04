import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import { cloneTree } from "@outer/services/clone-tree"
import { Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import * as Path from "effect/Path"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import { moveIntoPlace } from "#outer/folders/staging-folders"

const WorkspaceClonePrimitiveStrategySchema = Schema.Literals([
  "clonefile",
  "reflink",
  "byte_copy",
  "hard_link",
]).annotate({ identifier: "WorkspaceClonePrimitiveStrategy" })

const WorkspaceClonePrimitiveRequestSchema = Schema.Struct({
  sourcePath: Schema.NonEmptyString,
  targetPath: Schema.NonEmptyString,
  stagingFolder: Schema.NonEmptyString,
  leaveOut: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  readOnlyLinks: Schema.optional(Schema.Boolean),
  staged: Schema.optional(Schema.Boolean),
  folderEntries: Schema.optional(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        entries: Schema.Number.check(
          Schema.isInt(),
          Schema.isGreaterThanOrEqualTo(0),
        ),
      }),
    ),
  ),
  executionOwner: Schema.optional(
    Schema.Struct({
      uid: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(0),
      ),
      gid: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(0),
      ),
    }),
  ),
}).annotate({ identifier: "WorkspaceClonePrimitiveRequest" })

const WorkspaceClonePrimitiveResultSchema = Schema.Struct({
  strategy: WorkspaceClonePrimitiveStrategySchema,
  fallbackReason: Schema.NullOr(Schema.NonEmptyString),
}).annotate({ identifier: "WorkspaceClonePrimitiveResult" })

type WorkspaceClonePrimitiveResult = Schema.Schema.Type<
  typeof WorkspaceClonePrimitiveResultSchema
>

type WorkspaceClonePrimitiveBackend = {
  readonly cloneDirectory: (input: {
    readonly sourcePath: string
    readonly stagingPath: string
  }) => Effect.Effect<WorkspaceClonePrimitiveResult, SpaceFolderError>
}

const TREE_WALK_CONCURRENCY = 16

type InspectedCloneEntry =
  | {
      readonly source: string
      readonly relative: string
      readonly kind: "escaping_link" | "link" | "directory" | "file"
    }
  | {
      readonly source: string
      readonly relative: string
      readonly kind: "special"
      readonly type: string
    }

function cloneFailure(message: string, cause?: unknown) {
  return new SpaceFolderError({
    code: "provider_unavailable",
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function linkEscapesRoot(input: {
  readonly relativeParent: string
  readonly target: string
  readonly path: Path.Path
}) {
  if (input.path.isAbsolute(input.target)) return true
  const resolved = input.path.normalize(
    input.path.join(input.relativeParent, input.target),
  )
  return resolved === ".." || resolved.startsWith(`..${input.path.sep}`)
}

function invalidCloneRequest(cause: unknown) {
  return cloneFailure("Workspace clone request is invalid.", cause)
}

function inspectWorkspaceSource(
  sourcePath: string,
  leaveOut: ReadonlyArray<string> = [],
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path.Path
    const inspectEntry = (
      source: string,
      relative: string,
    ): Effect.Effect<InspectedCloneEntry, SpaceFolderError> =>
      fileSystem.readLink(source).pipe(
        Effect.option,
        Effect.flatMap(
          (linkTarget): Effect.Effect<InspectedCloneEntry, SpaceFolderError> =>
            linkTarget._tag === "Some"
              ? Effect.succeed({
                  source,
                  relative,
                  kind: linkEscapesRoot({
                    relativeParent: path.dirname(relative),
                    target: linkTarget.value,
                    path,
                  })
                    ? "escaping_link"
                    : "link",
                })
              : fileSystem.stat(source).pipe(
                  Effect.mapError((cause) =>
                    cloneFailure(
                      `Workspace entry ${relative || "."} could not be inspected.`,
                      cause,
                    ),
                  ),
                  Effect.map(
                    (info): InspectedCloneEntry =>
                      info.type === "Directory"
                        ? { source, relative, kind: "directory" }
                        : info.type === "File"
                          ? { source, relative, kind: "file" }
                          : {
                              source,
                              relative,
                              kind: "special",
                              type: info.type,
                            },
                  ),
                ),
        ),
      )
    const validateInspected = (
      entry: InspectedCloneEntry,
    ): Effect.Effect<void, SpaceFolderError> =>
      Effect.gen(function* () {
        if (entry.kind === "escaping_link")
          return yield* Effect.fail(
            cloneFailure(
              `Workspace clone refused escaping symbolic link ${entry.relative}.`,
            ),
          )
        if (entry.kind === "special")
          return yield* Effect.fail(
            cloneFailure(
              `Workspace clone refused special entry ${entry.relative} (${entry.type}).`,
            ),
          )
        if (entry.kind !== "directory") return undefined
        const names = yield* fileSystem
          .readDirectory(entry.source)
          .pipe(
            Effect.mapError((cause) =>
              cloneFailure(
                `Workspace directory ${entry.relative || "."} could not be inspected.`,
                cause,
              ),
            ),
          )
        const children = yield* Effect.forEach(
          names
            .sort()
            .filter(
              (name) =>
                !leaveOut.includes(
                  entry.relative ? path.join(entry.relative, name) : name,
                ),
            ),
          (name) =>
            inspectEntry(
              path.join(entry.source, name),
              entry.relative ? path.join(entry.relative, name) : name,
            ),
          { concurrency: TREE_WALK_CONCURRENCY },
        )
        for (const child of children) yield* validateInspected(child)
        return undefined
      })
    yield* inspectEntry(sourcePath, "").pipe(
      Effect.flatMap(validateInspected),
      Effect.withSpan("workspace_clone.inspect"),
    )
  })
}

export function cloneWorkspaceDirectory(
  raw: unknown,
  backend?: WorkspaceClonePrimitiveBackend,
) {
  return Schema.decodeUnknownEffect(WorkspaceClonePrimitiveRequestSchema, {
    onExcessProperty: "error",
  })(raw).pipe(
    Effect.mapError(invalidCloneRequest),
    Effect.tap((request) =>
      inspectWorkspaceSource(request.sourcePath, request.leaveOut),
    ),
    Effect.flatMap((request) => cloneInspectedSource(request, backend)),
  )
}

export function cloneCheckedWorkspaceDirectory(raw: unknown) {
  return Schema.decodeUnknownEffect(WorkspaceClonePrimitiveRequestSchema, {
    onExcessProperty: "error",
  })(raw).pipe(
    Effect.mapError(invalidCloneRequest),
    Effect.flatMap((request) => cloneInspectedSource(request)),
  )
}

function cloneInspectedSource(
  request: Schema.Schema.Type<typeof WorkspaceClonePrimitiveRequestSchema>,
  backend?: WorkspaceClonePrimitiveBackend,
) {
  return Path.Path.pipe(
    Effect.map((path) =>
      request.staged === true
        ? request.targetPath
        : path.join(request.stagingFolder, crypto.randomUUID()),
    ),
    Effect.flatMap((stagingPath) =>
      cloneThroughStaging(request, stagingPath, backend).pipe(
        Effect.onInterrupt(() =>
          removeSealedTree(stagingPath).pipe(Effect.ignore),
        ),
      ),
    ),
  )
}

function cloneThroughStaging(
  request: Schema.Schema.Type<typeof WorkspaceClonePrimitiveRequestSchema>,
  stagingPath: string,
  backend?: WorkspaceClonePrimitiveBackend,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path.Path
    yield* fileSystem.makeDirectory(request.stagingFolder, { recursive: true })
    yield* fileSystem.makeDirectory(path.dirname(request.targetPath), {
      recursive: true,
    })
    if (request.staged === true && (yield* fileSystem.exists(stagingPath)))
      return yield* Effect.fail(
        cloneFailure("Workspace clone destination already exists."),
      )
    const result: WorkspaceClonePrimitiveResult = backend
      ? yield* backend
          .cloneDirectory({ sourcePath: request.sourcePath, stagingPath })
          .pipe(
            Effect.tapError(() =>
              removeSealedTree(stagingPath).pipe(Effect.ignore),
            ),
          )
      : yield* cloneTree(
          request.sourcePath,
          stagingPath,
          request.leaveOut,
          request.folderEntries,
          request.readOnlyLinks === true ? "link" : "copy",
        ).pipe(
          Effect.map(
            (copied): WorkspaceClonePrimitiveResult =>
              copied === "copied"
                ? {
                    strategy: "byte_copy",
                    fallbackReason: "copy_on_write_unavailable",
                  }
                : copied === "linked"
                  ? {
                      strategy: "hard_link",
                      fallbackReason: "copy_on_write_unavailable",
                    }
                  : {
                      strategy:
                        process.platform === "darwin" ? "clonefile" : "reflink",
                      fallbackReason: null,
                    },
          ),
          Effect.tapError(() =>
            removeSealedTree(stagingPath).pipe(Effect.ignore),
          ),
          Effect.mapError((cause) =>
            cloneFailure("Workspace could not be cloned.", cause),
          ),
          Effect.withSpan("workspace_clone.clone"),
        )
    const executionOwner =
      request.executionOwner ??
      (typeof process.getuid === "function" &&
      typeof process.getgid === "function"
        ? { uid: process.getuid(), gid: process.getgid() }
        : null)
    const currentOwner =
      typeof process.getuid === "function" &&
      typeof process.getgid === "function"
        ? { uid: process.getuid(), gid: process.getgid() }
        : null
    if (
      executionOwner &&
      (currentOwner === null ||
        currentOwner.uid !== executionOwner.uid ||
        currentOwner.gid !== executionOwner.gid)
    ) {
      const normalizeOwnership = (
        target: string,
      ): Effect.Effect<void, SpaceFolderError> =>
        Effect.gen(function* () {
          if (
            (yield* fileSystem.readLink(target).pipe(Effect.option))._tag ===
            "Some"
          ) {
            return
          }
          const info = yield* fileSystem.stat(target)
          if (info.type === "Directory") {
            for (const name of yield* fileSystem.readDirectory(target)) {
              yield* normalizeOwnership(path.join(target, name))
            }
          }
          yield* fileSystem.chown(
            target,
            executionOwner.uid,
            executionOwner.gid,
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof SpaceFolderError
              ? cause
              : cloneFailure(
                  "Workspace clone ownership could not be normalized to the execution principal.",
                  cause,
                ),
          ),
        )
      yield* normalizeOwnership(stagingPath).pipe(
        Effect.tapError(() =>
          removeSealedTree(stagingPath).pipe(Effect.ignore),
        ),
      )
    }
    if (request.staged === true) return result
    if (yield* fileSystem.exists(request.targetPath)) {
      yield* removeSealedTree(stagingPath)
      return yield* Effect.fail(
        cloneFailure("Workspace clone destination already exists."),
      )
    }
    yield* moveIntoPlace(stagingPath, request.targetPath).pipe(
      Effect.tapError(() => removeSealedTree(stagingPath).pipe(Effect.ignore)),
      Effect.mapError((cause) =>
        cloneFailure(
          "Workspace clone could not be atomically published.",
          cause,
        ),
      ),
    )
    return result
  })
}
