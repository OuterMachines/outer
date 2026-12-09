import {
  RunnerDirectoriesSchema,
  type RunnerSessionInput,
  type RunnerWorkspaceRoot,
  RunnerWorkspaceRootSchema,
} from "@outer/invocation-runtime-protocol"
import * as BunPath from "@effect/platform-bun/BunPath"
import { Context, Effect, Layer, Predicate, Schema } from "effect"
import * as PlatformError from "effect/PlatformError"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import type {
  SandboxHostPreparedSkillPackage,
  SandboxHostRuntimeDirectoryContext,
} from "./host.js"
import type {
  SandboxAdditionalMount,
  SandboxMountedPath,
  SandboxPreparedWorkspaceIsolation,
  SandboxRunnerDirectories,
} from "./protocol.js"

type RunnerDirectorySource = Pick<
  RunnerSessionInput,
  "authMaterialization" | "runnerDirectories" | "workspaceRoots"
>

type RunnerWorkspaceProjectionPlatform = EffectFileSystem | EffectPath
export type RunnerWorkspaceProjectionError = PlatformError.PlatformError | Error

const NonEmptyString = Schema.NonEmptyString
const InvocationRuntimeSettingsFileFromStringSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
)
type InvocationRuntimeSettings = Schema.Schema.Type<
  typeof InvocationRuntimeSettingsFileFromStringSchema
>
const managedInvocationRuntimeSettings = {
  enableSkillCommands: true,
  transport: "sse",
} as const

export const RunnerWorkspaceProjectionMountedPathSchema = Schema.Struct({
  hostPath: NonEmptyString,
  targetPath: NonEmptyString,
  readonly: Schema.Boolean,
  source: NonEmptyString,
})

export const RunnerWorkspaceProjectionSchema = Schema.Struct({
  runnerDirectories: RunnerDirectoriesSchema,
  workspaceRoots: Schema.Array(RunnerWorkspaceRootSchema),
  mountedPaths: Schema.Array(RunnerWorkspaceProjectionMountedPathSchema),
  cwd: NonEmptyString,
  hostCwd: Schema.optional(NonEmptyString),
})
export type RunnerWorkspaceProjection = Schema.Schema.Type<
  typeof RunnerWorkspaceProjectionSchema
>

export const MountedRunnerWorkspaceProjectionInputSchema = Schema.Struct({
  hasLocalWorkspace: Schema.Boolean,
})
export type MountedRunnerWorkspaceProjectionInput = Schema.Schema.Type<
  typeof MountedRunnerWorkspaceProjectionInputSchema
> & {
  readonly preparedWorkspace?: SandboxPreparedWorkspaceIsolation
  readonly externalMounts?: readonly RunnerExternalMount[]
  readonly workspaceProcessorHostDir?: string
}

export type HostRunnerWorkspaceProjectionInput =
  SandboxHostRuntimeDirectoryContext & {
    readonly externalMounts?: readonly RunnerExternalMount[]
    readonly workspaceProcessorHostDir?: string
  }

export interface RunnerExternalMount {
  hostPath: string
  targetPath: string
  readonly: boolean
  source?: SandboxAdditionalMount["source"]
}

export interface RunnerWorkspaceProjectionServiceApi {
  readonly projectMounted: (
    input: MountedRunnerWorkspaceProjectionInput,
  ) => Effect.Effect<RunnerWorkspaceProjection, RunnerWorkspaceProjectionError>
  readonly projectHost: (
    input: HostRunnerWorkspaceProjectionInput,
  ) => Effect.Effect<RunnerWorkspaceProjection, RunnerWorkspaceProjectionError>
}

export class RunnerWorkspaceProjectionService extends Context.Service<
  RunnerWorkspaceProjectionService,
  RunnerWorkspaceProjectionServiceApi
>()("@outer/RunnerWorkspaceProjectionService") {}

const projectionPath = Effect.runSync(
  Effect.gen(function* () {
    return yield* Path
  }).pipe(Effect.provide(BunPath.layer)),
)

function provideProjectionPlatform<A, E>(
  effect: Effect.Effect<A, E, RunnerWorkspaceProjectionPlatform>,
): Effect.Effect<A, E> {
  return effect.pipe(
    Effect.provide(
      Layer.unwrap(
        Effect.promise(() => import("@effect/platform-bun/BunFileSystem")).pipe(
          Effect.map((platform) => platform.layer),
        ),
      ),
    ),
    Effect.provide(BunPath.layer),
  )
}

function decodeProjection(
  input: RunnerWorkspaceProjection,
): RunnerWorkspaceProjection {
  return Schema.decodeUnknownSync(RunnerWorkspaceProjectionSchema)(input)
}

function workspaceRootPath(
  init: RunnerDirectorySource,
  id: string,
): string | undefined {
  return init.workspaceRoots.find((root) => root.id === id)?.placePath
}

function nonEmptyString(value: string | null | undefined): value is string {
  return Predicate.isString(value) && value.trim().length > 0
}

export function completeRunnerDirectories(
  value: Partial<SandboxRunnerDirectories> | undefined,
): value is SandboxRunnerDirectories {
  return (
    value !== undefined &&
    nonEmptyString(value.workspacePrimaryDir) &&
    nonEmptyString(value.workspaceExtraDir) &&
    nonEmptyString(value.workspaceProcessorDir) &&
    nonEmptyString(value.exchangeDir)
  )
}

function isLiveProviderAuthMaterialization(
  reference: RunnerSessionInput["authMaterialization"][number],
  nowMs: number,
): boolean {
  if (
    reference.kind !== "provider-auth" ||
    !nonEmptyString(reference.filePath)
  ) {
    return false
  }
  if (!reference.expiresAt) return true
  const expiresAtMs = Date.parse(reference.expiresAt)
  return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs
}

function hasProviderAuthMaterialization(init: RunnerDirectorySource): boolean {
  return init.authMaterialization.some(
    (reference) =>
      reference.kind === "provider-auth" && nonEmptyString(reference.filePath),
  )
}

export function sharedAuthDirFromSessionInput(
  init: RunnerDirectorySource,
  nowMs = Date.now(),
): string | undefined {
  const reference = init.authMaterialization.find((candidate) =>
    isLiveProviderAuthMaterialization(candidate, nowMs),
  )
  return reference?.filePath
    ? projectionPath.dirname(reference.filePath)
    : undefined
}

function runnerDirectoriesWithScopedAuth(
  init: RunnerDirectorySource,
  directories: SandboxRunnerDirectories,
): SandboxRunnerDirectories {
  const sharedAuthDir = sharedAuthDirFromSessionInput(init)
  if (sharedAuthDir) return { ...directories, sharedAuthDir }
  if (!hasProviderAuthMaterialization(init)) return directories
  const { sharedAuthDir: _expiredSharedAuthDir, ...withoutSharedAuthDir } =
    directories
  return withoutSharedAuthDir
}

export function runnerDirectoriesFromSessionInput(
  init: RunnerDirectorySource,
): SandboxRunnerDirectories | undefined {
  if (completeRunnerDirectories(init.runnerDirectories)) {
    return runnerDirectoriesWithScopedAuth(init, init.runnerDirectories)
  }
  const rootDirectories = {
    workspacePrimaryDir: workspaceRootPath(init, "workspace-primary"),
    workspaceExtraDir: workspaceRootPath(init, "workspace-extra"),
    workspaceProcessorDir: workspaceRootPath(init, "workspace-processor"),
    exchangeDir: workspaceRootPath(init, "exchange"),
  }
  return completeRunnerDirectories(rootDirectories)
    ? runnerDirectoriesWithScopedAuth(init, rootDirectories)
    : undefined
}

export function workspaceRootsFromRunnerDirectories(
  input: SandboxRunnerDirectories | undefined,
  home?: {
    readonly hostPath?: string
    readonly placePath?: string
  },
): RunnerWorkspaceRoot[] {
  const roots: RunnerWorkspaceRoot[] = []
  if (input?.workspacePrimaryDir) {
    roots.push({
      id: "workspace-primary",
      placePath: input.workspacePrimaryDir,
    })
  }
  if (input?.workspaceExtraDir) {
    roots.push({
      id: "workspace-extra",
      placePath: input.workspaceExtraDir,
    })
  }
  if (input?.workspaceProcessorDir) {
    roots.push({
      id: "workspace-processor",
      placePath: input.workspaceProcessorDir,
    })
  }
  if (input?.exchangeDir) {
    roots.push({
      id: "exchange",
      placePath: input.exchangeDir,
    })
  }
  if (home?.placePath) {
    roots.push({
      id: "home",
      placePath: home.placePath,
      ...(home.hostPath ? { hostPath: home.hostPath } : {}),
    })
  }
  return roots
}

function normalizeMountedPathValue(value: string): string {
  return projectionPath.resolve(value).replace(/\\/g, "/")
}

function pushMountedPath(
  target: SandboxMountedPath[],
  input: {
    hostPath?: string
    targetPath?: string
    readonly: boolean
    source: string
  },
): void {
  if (!input.hostPath || !input.targetPath) {
    return
  }

  target.push({
    hostPath: normalizeMountedPathValue(input.hostPath),
    targetPath: normalizeMountedPathValue(input.targetPath),
    readonly: input.readonly,
    source: input.source,
  })
}

export function resolveMountedPathsForRunner(input: {
  preparedWorkspace: SandboxPreparedWorkspaceIsolation
  runnerDirectories: SandboxRunnerDirectories
  externalMounts?: readonly RunnerExternalMount[]
  workspaceProcessorHostDir?: string
  workspaceSkillsHostDir?: string
}): SandboxMountedPath[] {
  const mountedPaths: SandboxMountedPath[] = []

  pushMountedPath(mountedPaths, {
    hostPath: input.preparedWorkspace.workspacePrimaryDir,
    targetPath: input.runnerDirectories.workspacePrimaryDir,
    readonly: false,
    source: "workspace_primary",
  })
  pushMountedPath(mountedPaths, {
    hostPath: input.preparedWorkspace.workspaceLocalDir,
    targetPath: input.runnerDirectories.workspaceLocalDir,
    readonly: false,
    source: "workspace_local",
  })
  pushMountedPath(mountedPaths, {
    hostPath: input.preparedWorkspace.workspaceExtraDir,
    targetPath: input.runnerDirectories.workspaceExtraDir,
    readonly: false,
    source: "workspace_extra",
  })

  if (input.workspaceProcessorHostDir) {
    pushMountedPath(mountedPaths, {
      hostPath:
        input.workspaceSkillsHostDir ??
        projectionPath.join(input.workspaceProcessorHostDir, "skills"),
      targetPath: "/workspace/processor/skills",
      readonly: true,
      source: "processor_skills",
    })
  }

  for (const mount of input.externalMounts || []) {
    pushMountedPath(mountedPaths, {
      hostPath: mount.hostPath,
      targetPath: mount.targetPath,
      readonly: mount.readonly,
      source: mount.source || "external_mount",
    })
  }

  const deduped = new Map<string, SandboxMountedPath>()
  for (const mountedPath of mountedPaths) {
    const key = `${mountedPath.hostPath}\u0000${mountedPath.targetPath}\u0000${mountedPath.readonly}\u0000${mountedPath.source}`
    if (!deduped.has(key)) {
      deduped.set(key, mountedPath)
    }
  }

  return [...deduped.values()]
}

export function resolveRunnerDirectoriesForMountedRun(input: {
  hasLocalWorkspace: boolean
}): SandboxRunnerDirectories {
  return {
    workspacePrimaryDir: "/workspace/data",
    ...(input.hasLocalWorkspace
      ? { workspaceLocalDir: "/workspace/space-local" }
      : {}),
    workspaceExtraDir: "/workspace/extra",
    workspaceProcessorDir: "/workspace/processor",
    sharedAuthDir: "/workspace/shared-auth",
    exchangeDir: "/workspace/exchange",
  }
}

function resolveSharedRuntimeAuthDir(sharedDataUserDir: string): string {
  return projectionPath.join(sharedDataUserDir, "shared-auth")
}

function writeInvocationRuntimeSettings(
  processorStateDir: string,
): Effect.Effect<
  void,
  RunnerWorkspaceProjectionError,
  RunnerWorkspaceProjectionPlatform
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const pathApi = yield* Path
    const settingsPath = pathApi.join(processorStateDir, "settings.json")
    let existing: InvocationRuntimeSettings = {}

    const raw = yield* fileSystem
      .readFileString(settingsPath, "utf8")
      .pipe(Effect.catch(() => Effect.succeed(null)))
    if (raw) {
      try {
        existing = Schema.decodeUnknownSync(
          InvocationRuntimeSettingsFileFromStringSchema,
        )(raw)
      } catch {
        // ignore malformed existing settings and rewrite managed settings
      }
    }

    yield* fileSystem.writeFileString(
      settingsPath,
      `${JSON.stringify({ ...existing, ...managedInvocationRuntimeSettings }, null, 2)}\n`,
    )
  })
}

const STAGED_SKILLS_MARK = ".staging-"

export function preparedSkillsFolderName(skillManifestDigest: string) {
  return skillManifestDigest.replace(/[^A-Za-z0-9._-]/gu, "-")
}

function materializeSkillsToProcessorStateDir(input: {
  processorStateDir: string
  skillManifestDigest: string
  preparedSkillPackages: readonly SandboxHostPreparedSkillPackage[]
}): Effect.Effect<
  string,
  RunnerWorkspaceProjectionError,
  RunnerWorkspaceProjectionPlatform
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const pathApi = yield* Path
    const skillsRoot = pathApi.join(input.processorStateDir, "skills")
    const folder = preparedSkillsFolderName(input.skillManifestDigest)
    const skillsDst = pathApi.join(skillsRoot, folder)
    yield* fileSystem.makeDirectory(skillsRoot, { recursive: true })
    yield* writeInvocationRuntimeSettings(input.processorStateDir)
    if (yield* fileSystem.exists(skillsDst)) return skillsDst

    const staged = yield* fileSystem.makeTempDirectory({
      directory: skillsRoot,
      prefix: `${folder}${STAGED_SKILLS_MARK}`,
    })
    for (const skill of input.preparedSkillPackages) {
      const dstDir = pathApi.join(staged, skill.skillId)
      yield* fileSystem.makeDirectory(dstDir, { recursive: true })
      for (const member of skill.members) {
        const destination = pathApi.resolve(dstDir, member.path)
        const relative = pathApi.relative(dstDir, destination)
        if (
          !relative ||
          relative === ".." ||
          relative.startsWith(`..${pathApi.sep}`) ||
          pathApi.isAbsolute(relative)
        ) {
          return yield* Effect.fail(
            new Error(
              `Prepared skill ${skill.skillId} member ${member.path} escapes its staged package.`,
            ),
          )
        }
        yield* fileSystem.makeDirectory(pathApi.dirname(destination), {
          recursive: true,
        })
        yield* fileSystem.writeFile(destination, member.bytes)
        if (member.executable === true)
          yield* fileSystem.chmod(destination, 0o755)
      }
    }
    yield* fileSystem.rename(staged, skillsDst).pipe(
      Effect.catch((cause) =>
        fileSystem.remove(staged, { recursive: true, force: true }).pipe(
          Effect.andThen(fileSystem.exists(skillsDst)),
          Effect.flatMap((written) =>
            written ? Effect.void : Effect.fail(cause),
          ),
        ),
      ),
    )
    return skillsDst
  })
}

export function prunePreparedSkillFolders(input: {
  readonly skillsRoot: string
  readonly inUse: ReadonlySet<string>
}): Effect.Effect<void, RunnerWorkspaceProjectionError> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const pathApi = yield* Path
    if (!(yield* fileSystem.exists(input.skillsRoot))) return
    for (const entry of yield* fileSystem.readDirectory(input.skillsRoot)) {
      const staged = entry.indexOf(STAGED_SKILLS_MARK)
      if (input.inUse.has(staged === -1 ? entry : entry.slice(0, staged)))
        continue
      yield* fileSystem.remove(pathApi.join(input.skillsRoot, entry), {
        recursive: true,
        force: true,
      })
    }
  }).pipe(provideProjectionPlatform)
}

function resolveRunnerDirectoriesForHostRunEffect(
  input: SandboxHostRuntimeDirectoryContext,
): Effect.Effect<
  SandboxRunnerDirectories,
  RunnerWorkspaceProjectionError,
  RunnerWorkspaceProjectionPlatform
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const pathApi = yield* Path
    const workingDirectory = pathApi.resolve(input.workingDirectory)
    if (!(yield* fileSystem.exists(workingDirectory))) {
      return yield* Effect.fail(
        new Error(
          `Local working directory does not exist: ${workingDirectory}`,
        ),
      )
    }
    const stats = yield* fileSystem.stat(workingDirectory)
    if (stats.type !== "Directory") {
      return yield* Effect.fail(
        new Error(
          `Local working directory is not a directory: ${workingDirectory}`,
        ),
      )
    }

    const workspaceProcessorDir = pathApi.join(
      input.sharedThreadDir,
      ".outer",
      "processor",
    )
    const sharedAuthDir = resolveSharedRuntimeAuthDir(input.sharedDataUserDir)
    const workspaceExtraDir = input.preparedWorkspace.workspaceExtraDir

    for (const directory of [
      workspaceProcessorDir,
      sharedAuthDir,
      workspaceExtraDir,
      input.exchangeDir,
      input.runScopedIpcInputDir,
    ]) {
      yield* fileSystem.makeDirectory(directory, { recursive: true })
    }
    const workspaceSkillsDir = yield* materializeSkillsToProcessorStateDir({
      processorStateDir: workspaceProcessorDir,
      skillManifestDigest: input.skillManifestDigest,
      preparedSkillPackages: input.preparedSkillPackages,
    })

    return {
      workspacePrimaryDir: workingDirectory,
      ...(input.preparedWorkspace.workspaceLocalDir
        ? {
            workspaceLocalDir: input.preparedWorkspace.workspaceLocalDir,
          }
        : {}),
      workspaceExtraDir,
      workspaceProcessorDir,
      workspaceSkillsDir,
      sharedAuthDir,
      exchangeDir: input.exchangeDir,
      ipcDir: input.ipcDir,
      ipcInputRootDir: input.ipcInputRootDir,
    }
  })
}

function projectionFromDirectories(input: {
  readonly runnerDirectories: SandboxRunnerDirectories
  readonly preparedWorkspace?: SandboxPreparedWorkspaceIsolation
  readonly externalMounts?: readonly RunnerExternalMount[]
  readonly workspaceProcessorHostDir?: string
  readonly workspaceSkillsHostDir?: string
  readonly hostCwd?: string
}): RunnerWorkspaceProjection {
  return decodeProjection({
    runnerDirectories: input.runnerDirectories,
    workspaceRoots: workspaceRootsFromRunnerDirectories(
      input.runnerDirectories,
    ),
    mountedPaths: input.preparedWorkspace
      ? resolveMountedPathsForRunner({
          preparedWorkspace: input.preparedWorkspace,
          runnerDirectories: input.runnerDirectories,
          externalMounts: input.externalMounts,
          workspaceProcessorHostDir: input.workspaceProcessorHostDir,
          workspaceSkillsHostDir: input.workspaceSkillsHostDir,
        })
      : [],
    cwd: input.runnerDirectories.workspacePrimaryDir,
    ...(input.hostCwd ? { hostCwd: input.hostCwd } : {}),
  })
}

export function projectMountedRunnerWorkspace(
  input: MountedRunnerWorkspaceProjectionInput,
): RunnerWorkspaceProjection {
  Schema.decodeUnknownSync(MountedRunnerWorkspaceProjectionInputSchema)(input)
  const runnerDirectories = resolveRunnerDirectoriesForMountedRun({
    hasLocalWorkspace: input.hasLocalWorkspace,
  })
  return projectionFromDirectories({
    runnerDirectories,
    preparedWorkspace: input.preparedWorkspace,
    externalMounts: input.externalMounts,
    workspaceProcessorHostDir: input.workspaceProcessorHostDir,
    hostCwd: input.preparedWorkspace?.workspacePrimaryDir,
  })
}

export function projectHostRunnerWorkspace(
  input: HostRunnerWorkspaceProjectionInput,
): Effect.Effect<RunnerWorkspaceProjection, RunnerWorkspaceProjectionError> {
  return Effect.gen(function* () {
    const runnerDirectories =
      yield* resolveRunnerDirectoriesForHostRunEffect(input)
    return projectionFromDirectories({
      runnerDirectories,
      preparedWorkspace: input.preparedWorkspace,
      externalMounts: input.externalMounts,
      workspaceProcessorHostDir:
        input.workspaceProcessorHostDir ??
        runnerDirectories.workspaceProcessorDir,
      workspaceSkillsHostDir: runnerDirectories.workspaceSkillsDir,
      hostCwd: input.preparedWorkspace.workspacePrimaryDir,
    })
  }).pipe(provideProjectionPlatform)
}

export const RunnerWorkspaceProjectionServiceLive = Layer.succeed(
  RunnerWorkspaceProjectionService,
  RunnerWorkspaceProjectionService.of({
    projectMounted: (input) =>
      Effect.succeed(projectMountedRunnerWorkspace(input)),
    projectHost: projectHostRunnerWorkspace,
  }),
)
