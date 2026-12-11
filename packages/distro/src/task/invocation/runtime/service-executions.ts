import type { SandboxRunInput } from "@outer/services/sandbox"
import { Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import { metadataString } from "#outer/plugins/runtime-source-schema"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  outerRuntimeRoots,
  durableRuntimePathSegment,
  pluginStoragePaths,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"
import type { SpaceBindingRecord } from "#outer/spaces/repository"

const decodeJsonRecordOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
)
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type UnknownRecord = typeof UnknownRecordSchema.Type

type SpaceContributionComposition = {
  readonly providers?: ReadonlyArray<{
    readonly providerId?: string
    readonly pluginId?: string | null
    readonly settings?: UnknownRecord | null
  }>
}

type SelectedSpaceService = {
  readonly serviceId: string
  readonly pluginId?: string
  readonly settings: UnknownRecord | null
}

type RunnerProviderRuntime = NonNullable<
  NonNullable<
    SandboxRunInput["providerExecutions"]
  >[number]["runnerProviderRuntime"]
>

function recordOrNull(value: unknown): UnknownRecord | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(UnknownRecordSchema)(value),
  )
}

function serviceBindingsForSpace(input: {
  readonly spaceBindings: ReadonlyArray<SpaceBindingRecord>
  readonly spaceId: string
}) {
  return input.spaceBindings.filter(
    (binding) =>
      binding.spaceId === input.spaceId && binding.kind === "contribution",
  )
}

function selectedServicesForComposition(input: {
  readonly composition: SpaceContributionComposition
  readonly spaceBindings?: ReadonlyArray<SpaceBindingRecord>
  readonly spaceId?: string
}): ReadonlyMap<string, SelectedSpaceService> {
  const selected = new Map<string, SelectedSpaceService>()
  for (const provider of input.composition.providers ?? []) {
    const serviceId = provider.providerId?.trim()
    if (!serviceId) continue
    selected.set(
      serviceId,
      Object.assign(
        {
          serviceId,
          settings: recordOrNull(provider.settings),
        },
        provider.pluginId?.trim()
          ? { pluginId: provider.pluginId.trim() }
          : undefined,
      ),
    )
  }

  for (const binding of serviceBindingsForSpace({
    spaceBindings: input.spaceBindings ?? [],
    spaceId: input.spaceId ?? "",
  })) {
    const serviceId = binding.itemId.trim()
    if (!serviceId) continue
    if (!binding.enabled) {
      selected.delete(serviceId)
      continue
    }
    const existing = selected.get(serviceId)
    selected.set(
      serviceId,
      Object.assign(
        {
          serviceId,
          settings:
            binding.settings !== undefined
              ? recordOrNull(binding.settings)
              : (existing?.settings ?? null),
        },
        existing?.pluginId ? { pluginId: existing.pluginId } : undefined,
      ),
    )
  }

  return selected
}

function sourceServiceId(service: UnknownRecord) {
  return (
    metadataString(service.providerId) ??
    metadataString(service.serviceId) ??
    metadataString(service.id)
  )
}

function sourceRunnerProviderRuntime(
  service: UnknownRecord,
): RunnerProviderRuntime | null {
  const runtimeMetadata = recordOrNull(service.runtimeMetadata)
  if (
    !runtimeMetadata ||
    !Object.hasOwn(runtimeMetadata, "runnerProviderRuntime")
  ) {
    return null
  }
  const runnerProviderRuntime = runtimeMetadata.runnerProviderRuntime
  if (runnerProviderRuntime === false) return false
  const record = recordOrNull(runnerProviderRuntime)
  if (!record) return false
  return record.hooks === true
    ? ({ hooks: true } satisfies Exclude<RunnerProviderRuntime, false>)
    : false
}

function recordArrayOrEmpty(value: unknown) {
  return Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Array(UnknownRecordSchema))(value),
    () => [],
  )
}

function contributionServiceRuntimeMap(contributions: UnknownRecord) {
  const contributes = recordOrNull(contributions["contributes"])
  const services = recordArrayOrEmpty(contributes?.providers)
  const providerRuntimeById = new Map<string, RunnerProviderRuntime | null>()
  for (const service of services) {
    const serviceId = sourceServiceId(service)
    if (!serviceId) continue
    providerRuntimeById.set(serviceId, sourceRunnerProviderRuntime(service))
  }
  return providerRuntimeById
}

function currentArtifactServiceRuntimeMap(input: {
  readonly fileSystem: FileSystem
  readonly path: EffectPath
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly artifactRuntimeCache: Map<
    string,
    ReadonlyMap<string, RunnerProviderRuntime | null>
  >
}) {
  return Effect.gen(function* () {
    const cached = input.artifactRuntimeCache.get(input.source.artifactRoot)
    if (cached) return cached
    const contributionsPath = input.path.join(
      input.source.artifactRoot,
      "contributions.json",
    )
    const content = yield* input.fileSystem
      .readFileString(contributionsPath)
      .pipe(Effect.catch(() => Effect.succeed(null)))
    const decoded = content ? decodeJsonRecordOption(content) : Option.none()
    const providerRuntimeById = Option.isSome(decoded)
      ? contributionServiceRuntimeMap(decoded.value)
      : new Map<string, RunnerProviderRuntime | null>()
    input.artifactRuntimeCache.set(
      input.source.artifactRoot,
      providerRuntimeById,
    )
    return providerRuntimeById
  })
}

function resolveRunnerProviderRuntime(input: {
  readonly fileSystem: FileSystem
  readonly path: EffectPath
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly sourceService: UnknownRecord
  readonly serviceId: string
  readonly artifactRuntimeCache: Map<
    string,
    ReadonlyMap<string, RunnerProviderRuntime | null>
  >
}) {
  const direct = sourceRunnerProviderRuntime(input.sourceService)
  if (direct !== null) return Effect.succeed(direct)
  return Effect.map(
    currentArtifactServiceRuntimeMap({
      fileSystem: input.fileSystem,
      path: input.path,
      source: input.source,
      artifactRuntimeCache: input.artifactRuntimeCache,
    }),
    (runtimeByServiceId) => runtimeByServiceId.get(input.serviceId) ?? null,
  )
}

function sourceServiceForId(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly serviceId: string
}) {
  return input.source.providers.find(
    (service) => sourceServiceId(service) === input.serviceId,
  )
}

function containedArtifactPath(input: {
  readonly path: EffectPath
  readonly fileSystem: FileSystem
  readonly rootPath: string
  readonly relativePath: string
  readonly label: string
}) {
  return Effect.gen(function* () {
    if (
      input.path.isAbsolute(input.relativePath) ||
      /^[A-Za-z]:[\\/]/.test(input.relativePath) ||
      input.relativePath.includes("\0")
    ) {
      return yield* Effect.fail(
        new Error(
          `Plugin artifact ${input.label} must be relative: ${input.relativePath}`,
        ),
      )
    }
    const resolved = input.path.resolve(input.rootPath, input.relativePath)
    const relative = input.path.relative(input.rootPath, resolved)
    if (
      relative === ".." ||
      relative.startsWith(`..${input.path.sep}`) ||
      relative.startsWith("../") ||
      input.path.isAbsolute(relative)
    ) {
      return yield* Effect.fail(
        new Error(
          `Plugin artifact ${input.label} escapes artifact root: ${input.relativePath}`,
        ),
      )
    }
    const [realRoot, realResolved] = yield* Effect.all([
      input.fileSystem.realPath(input.rootPath).pipe(Effect.option),
      input.fileSystem.realPath(resolved).pipe(Effect.option),
    ])
    if (Option.isSome(realRoot) && Option.isSome(realResolved)) {
      const realRelative = input.path.relative(
        realRoot.value,
        realResolved.value,
      )
      if (
        realRelative === ".." ||
        realRelative.startsWith(`..${input.path.sep}`) ||
        realRelative.startsWith("../") ||
        input.path.isAbsolute(realRelative)
      ) {
        return yield* Effect.fail(
          new Error(
            `Plugin artifact ${input.label} escapes artifact root via symlink: ${input.relativePath}`,
          ),
        )
      }
    }
    return resolved
  })
}

function containerEntryPath(input: {
  readonly pluginId: string
  readonly relativeEntryPath: string
}) {
  return Effect.map(
    durableRuntimePathSegment(input.pluginId, "plugin"),
    (pluginSegment) =>
      `/workspace/plugins/${pluginSegment}/${input.relativeEntryPath.replace(/\\/g, "/")}`,
  )
}

function resolveServiceExecution(input: {
  readonly path: EffectPath
  readonly fileSystem: FileSystem
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly service: SelectedSpaceService
  readonly personId: string
  readonly artifactRuntimeCache: Map<
    string,
    ReadonlyMap<string, RunnerProviderRuntime | null>
  >
}) {
  return Effect.gen(function* () {
    const sourceService = sourceServiceForId({
      source: input.source,
      serviceId: input.service.serviceId,
    })
    if (!sourceService) return null
    if (
      input.service.pluginId &&
      input.service.pluginId !== input.source.pluginId &&
      input.service.pluginId !== input.source.pluginKey
    ) {
      return null
    }
    const executionEntryPath = yield* containedArtifactPath({
      path: input.path,
      fileSystem: input.fileSystem,
      rootPath: input.source.artifactRoot,
      relativePath: input.source.entrypoint,
      label: "service entry",
    })
    const relativeEntryPath = input.path
      .relative(input.source.artifactRoot, executionEntryPath)
      .replace(/\\/g, "/")
    const roots = outerRuntimeRoots(input.path)
    const storage = yield* pluginStoragePaths({
      path: input.path,
      dataRoot: roots.dataRoot,
      pluginId: input.source.pluginId,
      personId: input.personId,
    })
    const runnerProviderRuntime = yield* resolveRunnerProviderRuntime({
      fileSystem: input.fileSystem,
      path: input.path,
      source: input.source,
      sourceService,
      serviceId: input.service.serviceId,
      artifactRuntimeCache: input.artifactRuntimeCache,
    })
    return Object.assign(
      {
        source: "installed" as const,
        providerId: input.service.serviceId,
        displayName:
          metadataString(sourceService.displayName) ?? input.service.serviceId,
        description: metadataString(sourceService.description),
        packageRootHostPath: input.source.artifactRoot,
        hostEntryPath: executionEntryPath,
        entryPath: yield* containerEntryPath({
          pluginId: input.source.pluginId,
          relativeEntryPath,
        }),
        integration: {
          plugin: {
            pluginId: input.source.pluginId,
            serviceSettings: input.service.settings,
            userSettings: input.source.userSettings,
            storage,
          },
        },
      },
      runnerProviderRuntime === null ? undefined : { runnerProviderRuntime },
    ) satisfies NonNullable<SandboxRunInput["providerExecutions"]>[number]
  })
}

function providerExecutionsForComposition(input: {
  readonly composition: SpaceContributionComposition
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly personId: string
  readonly spaceBindings?: ReadonlyArray<SpaceBindingRecord>
  readonly spaceId?: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const selected = selectedServicesForComposition(input)
    const executions: NonNullable<SandboxRunInput["providerExecutions"]> = []
    const seen = new Set<string>()
    const artifactRuntimeCache = new Map<
      string,
      ReadonlyMap<string, RunnerProviderRuntime | null>
    >()

    for (const service of selected.values()) {
      if (seen.has(service.serviceId)) continue
      for (const source of input.sources) {
        const execution = yield* resolveServiceExecution({
          fileSystem,
          path,
          source,
          service,
          personId: input.personId,
          artifactRuntimeCache,
        })
        if (!execution) continue
        seen.add(service.serviceId)
        executions.push(execution)
        break
      }
    }

    return executions
  })
}

export function resolveSpaceProviderExecutions(input: {
  readonly personId: string
  readonly composition: SpaceContributionComposition
  readonly spaceBindings?: ReadonlyArray<SpaceBindingRecord>
  readonly pluginRuntimeSources?: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly spaceId?: string
}) {
  return Effect.gen(function* () {
    if (!input.pluginRuntimeSources) {
      return yield* Effect.fail(
        new Error(
          "Provider execution resolution requires SpaceRuntimeContext plugin runtime sources.",
        ),
      )
    }
    const sources = input.pluginRuntimeSources
    return yield* providerExecutionsForComposition(
      Object.assign(
        {
          composition: input.composition,
          sources,
          personId: input.personId,
          spaceId: input.spaceId,
        },
        input.spaceBindings
          ? { spaceBindings: input.spaceBindings }
          : undefined,
      ),
    )
  })
}
