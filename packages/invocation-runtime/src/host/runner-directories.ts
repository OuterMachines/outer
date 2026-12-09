import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

import type { ServiceDirectories } from "../services/types/index.js"

const bunRunnerDirectoryLayer = Layer.mergeAll(
  BunFileSystem.layer,
  BunPath.layer,
)

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}

function runRunnerDirectoryEffect<A, E>(
  effect: Effect.Effect<A, E, FileSystem | Path>,
): Promise<A> {
  return Effect.runPromise(
    effect.pipe(
      Effect.provide(bunRunnerDirectoryLayer),
      Effect.mapError(toError),
    ),
  )
}

const WORKSPACE_PRIMARY_DIR = "/workspace/data"
const WORKSPACE_LOCAL_DIR = "/workspace/space-local"
const WORKSPACE_EXTRA_DIR = "/workspace/extra"
const WORKSPACE_PROCESSOR_DIR = "/workspace/processor"
const EXCHANGE_DIR = "/workspace/exchange"

const IPC_DIR = "/workspace/ipc"

function createRunnerDirectoriesEffect(
  overrides?: Partial<ServiceDirectories>,
): Effect.Effect<ServiceDirectories, never, FileSystem | Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const workspacePrimaryDir =
      overrides?.workspacePrimaryDir || WORKSPACE_PRIMARY_DIR
    const defaultWorkspaceLocalExists = yield* fileSystem
      .exists(WORKSPACE_LOCAL_DIR)
      .pipe(Effect.catch(() => Effect.succeed(false)))
    const workspaceLocalDir =
      overrides?.workspaceLocalDir ??
      (defaultWorkspaceLocalExists ? WORKSPACE_LOCAL_DIR : undefined)
    const workspaceExtraDir =
      overrides?.workspaceExtraDir || WORKSPACE_EXTRA_DIR
    const workspaceProcessorDir =
      overrides?.workspaceProcessorDir || WORKSPACE_PROCESSOR_DIR
    const sharedAuthDir = overrides?.sharedAuthDir
    const exchangeDir = overrides?.exchangeDir || EXCHANGE_DIR
    const ipcDir = overrides?.ipcDir || IPC_DIR
    const ipcInputRootDir =
      overrides?.ipcInputRootDir || path.join(ipcDir, "input")

    const directories: ServiceDirectories = {
      workspacePrimaryDir,
      workspaceExtraDir,
      workspaceProcessorDir,
      exchangeDir,
      ipcDir,
      ipcInputRootDir,
    }
    if (workspaceLocalDir) directories.workspaceLocalDir = workspaceLocalDir
    if (sharedAuthDir) directories.sharedAuthDir = sharedAuthDir
    return directories
  })
}

export function createRunnerDirectories(
  overrides?: Partial<ServiceDirectories>,
): Promise<ServiceDirectories> {
  return runRunnerDirectoryEffect(createRunnerDirectoriesEffect(overrides))
}
