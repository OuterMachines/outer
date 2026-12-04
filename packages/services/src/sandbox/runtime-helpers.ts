import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect } from "effect"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import type { ResolvedProviderMount } from "#services/sandbox/authoring-types"
import type {
  SandboxHostValidatedAdditionalMount,
  SandboxHostWorkspaceLayout,
} from "#services/sandbox/host"
import type {
  SandboxAdditionalMount,
  SandboxPluginMount,
  SandboxPreparedWorkspaceIsolation,
  SandboxRunInput,
} from "#services/sandbox/protocol"
import type { RunnerExternalMount } from "#services/sandbox/runner-workspace-projection"

type RuntimeHelpersPlatform = EffectFileSystem | EffectPath
type SandboxWorkspacePlatformFailure = PlatformError.PlatformError | Error

function provideRuntimeHelpersPlatform<A, E>(
  effect: Effect.Effect<A, E, RuntimeHelpersPlatform>,
): Effect.Effect<A, E> {
  return effect.pipe(
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
  )
}

export function mergeRunnerExternalMounts(
  mountSets: RunnerExternalMount[][],
): RunnerExternalMount[] {
  const mountsByTarget = new Map<string, RunnerExternalMount>()

  for (const mount of mountSets.flat()) {
    const existing = mountsByTarget.get(mount.targetPath)
    if (!existing) {
      mountsByTarget.set(mount.targetPath, mount)
      continue
    }

    if (existing.hostPath !== mount.hostPath) {
      throw new Error(
        `Runner mount target collision at ${mount.targetPath}: ${existing.hostPath} conflicts with ${mount.hostPath}`,
      )
    }

    mountsByTarget.set(mount.targetPath, {
      ...existing,
      ...mount,
      readonly: existing.readonly && mount.readonly,
      source: mount.source || existing.source,
    })
  }

  return Array.from(mountsByTarget.values())
}

function toAdditionalMountFromProviderMount(
  mount: NonNullable<SandboxRunInput["providerMounts"]>[number],
): SandboxAdditionalMount {
  return {
    hostPath: mount.hostPath,
    targetPath: mount.targetPath,
    readonly: mount.readonly,
    ...(mount.source === "external"
      ? { source: "external_directory" as const }
      : {}),
  }
}

function toAdditionalMountFromPluginMount(
  mount: SandboxPluginMount,
): SandboxAdditionalMount {
  return {
    hostPath: mount.hostPath,
    targetPath: mount.targetPath,
    readonly: mount.readonly,
    ...(mount.source === "external"
      ? { source: "external_directory" as const }
      : {}),
  }
}

export function resolveExternalMountsForRunner(input: {
  mounts: SandboxAdditionalMount[]
  groupName: string
  effectivePathMode: "mounted" | "host"
  validateAdditionalMounts: (
    mounts: SandboxAdditionalMount[],
    groupName: string,
    options?: {
      effectivePathMode?: "mounted" | "host"
    },
  ) => SandboxHostValidatedAdditionalMount[]
}): RunnerExternalMount[] {
  const validatedMounts = input.validateAdditionalMounts(
    input.mounts,
    input.groupName,
    {
      effectivePathMode: input.effectivePathMode,
    },
  )

  return mergeRunnerExternalMounts([validatedMounts])
}

export interface ResolvedProviderMountsForRunner {
  readonly externalMounts: RunnerExternalMount[]
  readonly resolvedMounts: ResolvedProviderMount[]
}

export function resolveProviderMountsForRunner(input: {
  mounts: NonNullable<SandboxRunInput["providerMounts"]> | undefined
  groupName: string
  effectivePathMode: "mounted" | "host"
  validateAdditionalMounts: (
    mounts: SandboxAdditionalMount[],
    groupName: string,
    options?: {
      effectivePathMode?: "mounted" | "host"
    },
  ) => SandboxHostValidatedAdditionalMount[]
}): ResolvedProviderMountsForRunner {
  if (!input.mounts || input.mounts.length === 0) {
    return {
      externalMounts: [],
      resolvedMounts: [],
    }
  }

  const externalMounts: RunnerExternalMount[] = []
  const resolvedMounts: ResolvedProviderMount[] = []

  for (const mount of input.mounts) {
    const validated = input.validateAdditionalMounts(
      [toAdditionalMountFromProviderMount(mount)],
      input.groupName,
      {
        effectivePathMode: input.effectivePathMode,
      },
    )
    const resolvedMount = validated[0]
    if (!resolvedMount) {
      throw new Error(
        `Failed to validate provider mount ${mount.providerId}:${mount.key}`,
      )
    }

    externalMounts.push(resolvedMount)
    resolvedMounts.push({
      providerId: mount.providerId,
      key: mount.key,
      hostPath: resolvedMount.hostPath,
      path: resolvedMount.targetPath,
      readonly: resolvedMount.readonly,
      lifecycle: mount.lifecycle,
      source: mount.source,
    })
  }

  return {
    externalMounts: mergeRunnerExternalMounts([externalMounts]),
    resolvedMounts,
  }
}

export function resolvePluginMountsForRunner(input: {
  mounts: NonNullable<SandboxRunInput["pluginMounts"]> | undefined
  groupName: string
  effectivePathMode: "mounted" | "host"
  validateAdditionalMounts: (
    mounts: SandboxAdditionalMount[],
    groupName: string,
    options?: {
      effectivePathMode?: "mounted" | "host"
    },
  ) => SandboxHostValidatedAdditionalMount[]
}): RunnerExternalMount[] {
  if (!input.mounts || input.mounts.length === 0) {
    return []
  }

  const externalMounts: RunnerExternalMount[] = []
  for (const mount of input.mounts) {
    const validated = input.validateAdditionalMounts(
      [toAdditionalMountFromPluginMount(mount)],
      input.groupName,
      {
        effectivePathMode: input.effectivePathMode,
      },
    )
    const resolvedMount = validated[0]
    if (!resolvedMount) {
      throw new Error(
        `Failed to validate plugin mount ${mount.pluginId}:${mount.key}`,
      )
    }
    externalMounts.push(resolvedMount)
  }

  return mergeRunnerExternalMounts([externalMounts])
}

export function sanitizeProcessorId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "-") || "provider"
}

export function taskTemporaryHome(
  taskTemporaryDir: string,
  pathApi: EffectPath,
) {
  return pathApi.join(taskTemporaryDir, "home")
}

export function prepareWorkspaceIsolation(input: {
  workspaceLayout: SandboxHostWorkspaceLayout
  taskTemporaryDir: string
  workspaceIsolation?: SandboxRunInput["workspaceIsolation"]
  attemptId?: string
}): Effect.Effect<
  SandboxPreparedWorkspaceIsolation,
  SandboxWorkspacePlatformFailure
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const pathApi = yield* Path
    const workspaceExtraDir = taskTemporaryHome(input.taskTemporaryDir, pathApi)
    yield* fileSystem.makeDirectory(workspaceExtraDir, { recursive: true })
    const attemptRoot = (purpose: string) =>
      Effect.gen(function* () {
        const attemptId = input.attemptId?.trim()
        if (!attemptId)
          return yield* Effect.fail(
            new Error(`A ${purpose} workspace requires an attemptId.`),
          )
        return pathApi.join(
          input.taskTemporaryDir,
          "invocations",
          sanitizeProcessorId(attemptId),
        )
      })
    if (input.workspaceIsolation === null) {
      const scratchWorkspaceRoot = yield* attemptRoot("claim-free")
      const workspacePrimaryDir = pathApi.join(scratchWorkspaceRoot, "data")
      yield* fileSystem.makeDirectory(workspacePrimaryDir, { recursive: true })
      return {
        workspacePrimaryDir,
        workspaceExtraDir,
        scratchWorkspaceRoot,
      }
    }
    const primaryWorkspaceDir = input.workspaceLayout.primaryWorkspaceRoot
    if (!primaryWorkspaceDir)
      return yield* Effect.fail(
        new Error(
          "A Task without its own copy of the Space folder runs only in the Space's explicit working directory.",
        ),
      )
    const localWorkspaceDir = input.workspaceLayout.localWorkspaceRoot

    yield* fileSystem.makeDirectory(primaryWorkspaceDir, { recursive: true })
    if (localWorkspaceDir) {
      yield* fileSystem.makeDirectory(localWorkspaceDir, { recursive: true })
    }

    return {
      workspacePrimaryDir: primaryWorkspaceDir,
      ...(localWorkspaceDir
        ? {
            workspaceLocalDir: localWorkspaceDir,
          }
        : {}),
      workspaceExtraDir,
    }
  }).pipe(provideRuntimeHelpersPlatform)
}

export function rewriteSandboxInputForHostRun(
  input: SandboxRunInput,
): SandboxRunInput {
  const processorSessionId =
    input.processorSessionId?.startsWith("/workspace/processor/") &&
    input.runnerDirectories?.workspaceProcessorDir
      ? input.processorSessionId.replace(
          "/workspace/processor",
          input.runnerDirectories.workspaceProcessorDir,
        )
      : input.processorSessionId
  return {
    ...input,
    processorSessionId: processorSessionId || input.processorSessionId,
    executionSurfaceExecution: input.executionSurfaceExecution
      ? {
          ...input.executionSurfaceExecution,
          entryPath:
            input.executionSurfaceExecution.hostEntryPath ||
            input.executionSurfaceExecution.entryPath,
        }
      : undefined,
    providerExecutions: input.providerExecutions?.map((execution) => ({
      ...execution,
      entryPath: execution.hostEntryPath || execution.entryPath,
    })),
    processorExecution: input.processorExecution
      ? hostRunProcessorExecution(input.processorExecution)
      : undefined,
    llmHarnesses: input.llmHarnesses?.map(hostRunProcessorExecution),
  }
}

function hostRunProcessorExecution(
  execution: NonNullable<SandboxRunInput["processorExecution"]>,
): NonNullable<SandboxRunInput["processorExecution"]> {
  return "entryPath" in execution
    ? {
        ...execution,
        entryPath: execution.hostEntryPath || execution.entryPath,
      }
    : execution
}
