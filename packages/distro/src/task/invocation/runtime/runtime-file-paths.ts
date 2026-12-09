import { Effect } from "effect"
import type { FileSystem as EffectFileSystem } from "effect/FileSystem"
import type { Path as EffectPath } from "effect/Path"
import { durableIdentityPathSegment } from "#outer/crypto/hash"

type DurableRuntimePathIdentityKind =
  | "mount"
  | "plugin"
  | "provider"
  | "run"
  | "service"
  | "space"
  | "thread"
  | "user"

function durableRuntimePathSegment(
  kind: DurableRuntimePathIdentityKind,
  value: string,
) {
  return durableIdentityPathSegment(kind, `outer.runtime-path.${kind}`, [value])
}

export function runtimeRoots(pathApi: EffectPath) {
  const root = pathApi.resolve(
    process.env.OUTER_RUNTIME_ROOT?.trim() ||
      (process.env.OUTER_GATEWAY_SQLITE_PATH
        ? `${process.env.OUTER_GATEWAY_SQLITE_PATH}.runtime`
        : pathApi.join(process.cwd(), ".outer")),
  )
  return {
    root,
    dataRoot: pathApi.resolve(
      process.env.OUTER_SHARED_DATA_DIR?.trim() || pathApi.join(root, "data"),
    ),
    workspacesRoot: pathApi.resolve(
      process.env.OUTER_SHARED_WORKSPACES_DIR?.trim() ||
        pathApi.join(root, "workspaces"),
    ),
  }
}

export function sharedDataUserDir(input: {
  readonly path: EffectPath
  readonly dataRoot: string
  readonly personId: string
}) {
  return durableRuntimePathSegment("user", input.personId).pipe(
    Effect.map((userSegment) =>
      input.path.resolve(input.dataRoot, "users", userSegment),
    ),
  )
}

export function sharedSpaceThreadDir(input: {
  readonly path: EffectPath
  readonly dataRoot: string
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.all({
    userDir: sharedDataUserDir(input),
    spaceSegment: durableRuntimePathSegment("space", input.spaceId),
  }).pipe(
    Effect.map(({ userDir, spaceSegment }) =>
      input.path.resolve(userDir, "threads", spaceSegment),
    ),
  )
}

export function listSharedSpaceThreadDirsWithServices(input: {
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
  readonly dataRoot: string
}) {
  return Effect.gen(function* () {
    const usersDir = input.path.join(input.dataRoot, "users")
    if (!(yield* input.fileSystem.exists(usersDir))) return []

    const threadDirs: string[] = []
    const userEntries = yield* input.fileSystem.readDirectory(usersDir)
    for (const userEntry of userEntries) {
      const userDir = input.path.join(usersDir, userEntry)
      const userInfo = yield* input.fileSystem
        .stat(userDir)
        .pipe(Effect.catch(() => Effect.succeed(null)))
      if (userInfo?.type !== "Directory") continue

      const threadsDir = input.path.join(userDir, "threads")
      if (!(yield* input.fileSystem.exists(threadsDir))) continue

      const spaceEntries = yield* input.fileSystem.readDirectory(threadsDir)
      for (const spaceEntry of spaceEntries) {
        const threadDir = input.path.join(threadsDir, spaceEntry)
        const threadInfo = yield* input.fileSystem
          .stat(threadDir)
          .pipe(Effect.catch(() => Effect.succeed(null)))
        if (threadInfo?.type === "Directory") {
          threadDirs.push(threadDir)
        }
      }
    }
    return threadDirs
  }).pipe(Effect.catch(() => Effect.succeed([])))
}

export function spaceExchangePath(input: {
  readonly path: EffectPath
  readonly dataRoot: string
  readonly personId: string
  readonly spaceId: string
  readonly runId?: string
}) {
  return Effect.gen(function* () {
    const userDir = yield* sharedDataUserDir(input)
    const spaceSegment = yield* durableRuntimePathSegment(
      "space",
      input.spaceId,
    )
    const runSegment = input.runId
      ? yield* durableRuntimePathSegment("run", input.runId)
      : undefined
    return input.path.resolve(
      userDir,
      "exchange",
      spaceSegment,
      ...(runSegment ? [runSegment] : []),
    )
  })
}

export function spaceIpcPath(input: {
  readonly path: EffectPath
  readonly dataRoot: string
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.all({
    userDir: sharedDataUserDir(input),
    spaceSegment: durableRuntimePathSegment("space", input.spaceId),
  }).pipe(
    Effect.map(({ userDir, spaceSegment }) =>
      input.path.resolve(userDir, "ipc", spaceSegment),
    ),
  )
}

export function spaceIpcInputPath(input: {
  readonly path: EffectPath
  readonly dataRoot: string
  readonly personId: string
  readonly spaceId: string
  readonly runId?: string
}) {
  return Effect.gen(function* () {
    const ipcPath = yield* spaceIpcPath(input)
    const runSegment = input.runId
      ? yield* durableRuntimePathSegment("run", input.runId)
      : undefined
    return input.path.resolve(
      ipcPath,
      "input",
      ...(runSegment ? [runSegment] : []),
    )
  })
}

export function threadUploadStorage(input: {
  readonly path: EffectPath
  readonly dataRoot: string
  readonly personId: string
  readonly spaceId: string
  readonly threadId: string
}) {
  return Effect.gen(function* () {
    const threadSegment = yield* durableRuntimePathSegment(
      "thread",
      input.threadId,
    )
    const threadDir = yield* sharedSpaceThreadDir(input)
    return {
      hostDir: input.path.join(threadDir, "uploads", threadSegment),
      canonicalDir: `/uploads/${threadSegment}`,
    }
  })
}
