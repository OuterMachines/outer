import { ProcessorHarnessModelEndpointAdapterReferenceSchema } from "@outer/processor/harness-runtime"
import type { ExecutionConfinementClass } from "@outer/gate/contracts/execution-host"
import {
  type GatewayRecord,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"

import type { GatewayRuntimePlan, GatewaySpace } from "@outer/gate"
import {
  HarnessToolCapabilityManifestSchema,
  ProcessorIdSchema,
} from "@outer/services/processor"
import type { ExecutorClass } from "@outer/settlement"
import { Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import {
  processorExecutorClassBeforePlacement,
  processorExecutorClassFromCapability,
} from "#outer/processors/executor-class"
import type { SandboxProcessorExecution } from "#outer/task/invocation/runtime/sandbox-processor-execution"

const EXECUTABLE_PROCESSOR_SANDBOX_ROOT = "/workspace/executable-processor"
const ARTIFACT_PROCESSOR_ENTRY = "dist/plugin.mjs"
const ARTIFACT_SANDBOX_PROCESSOR_ENTRY = "dist/plugin.sandbox.mjs"

type RuntimeServiceModule =
  GatewayRuntimePlan["capabilityModules"]["providers"][number]

function recordField(value: Schema.Codec.Encoded<typeof Schema.Unknown>) {
  return Schema.is(GatewayRecordSchema)(value) ? value : null
}

function stringField(
  value: Schema.Codec.Encoded<typeof Schema.Unknown>,
): string | null {
  return Schema.is(Schema.String)(value) && value.trim() ? value.trim() : null
}

function runtimeField(
  plugin: GatewayRuntimePlan["pluginModules"][number],
  field: string,
): string | null {
  return (
    stringField(recordField(plugin.runtime)?.[field]) ??
    stringField(recordField(plugin.sourceMetadata?.runtime)?.[field])
  )
}

function isCurrentArtifactPlugin(
  plugin: GatewayRuntimePlan["pluginModules"][number],
) {
  return (
    recordField(plugin.pluginJson)?.schemaVersion === 4 ||
    plugin.sourceMetadata?.schemaVersion === 4
  )
}

function owningPluginForService(
  plan: GatewayRuntimePlan,
  service: GatewayRuntimePlan["capabilityModules"]["providers"][number],
) {
  return plan.pluginModules.find((plugin) => {
    const sourceId = plugin.sourceId ?? "product-bundled"
    const pluginKey = plugin.pluginKey ?? `${plugin.pluginId}@${sourceId}`
    return (
      pluginKey === service.pluginKey ||
      (plugin.pluginId === service.pluginId && sourceId === service.sourceId)
    )
  })
}

function serviceProcessorId(service: RuntimeServiceModule): string | null {
  const processor = service.capabilities?.find(
    (capability) => capability.type === "processor",
  )
  if (processor?.type === "processor") return stringField(processor.processorId)
  return serviceDeclaresExecutors(service)
    ? stringField(service.providerId)
    : null
}

export function executionSurfaceExecutorId(input: {
  readonly plan: GatewayRuntimePlan
  readonly surfaceId: string | null
}): string | null {
  if (input.surfaceId === null) return null
  const services = input.plan.capabilityModules.providers.filter(
    (service) =>
      serviceDeclaresExecutors(service) &&
      service.capabilities?.some(
        (capability) =>
          capability.type === "execution_surface" &&
          recordField(capability)?.surfaceId === input.surfaceId,
      ),
  )
  return services.length === 1 ? serviceProcessorId(services[0]!) : null
}

function serviceProcessorCapability(
  service: RuntimeServiceModule,
  processorId: string,
) {
  return service.capabilities?.find(
    (capability) =>
      capability.type === "processor" &&
      stringField(capability.processorId) === processorId,
  )
}

type ProcessorExecutionFacts = {
  readonly executorClass?: ExecutorClass
  readonly harnessId?: string
  readonly liveCall?: true
}

function serviceProcessorExecutionFacts(
  service: RuntimeServiceModule,
  processorId: string,
  harnessConfinement: ExecutionConfinementClass | undefined,
): Effect.Effect<ProcessorExecutionFacts, Error> {
  return Effect.gen(function* () {
    const capability = recordField(
      serviceProcessorCapability(service, processorId),
    )
    const harnessId = stringField(capability?.harnessId)
    const executorClass = !capability
      ? undefined
      : harnessConfinement === undefined
        ? processorExecutorClassBeforePlacement(capability)
        : processorExecutorClassFromCapability(capability, harnessConfinement)
    let facts: ProcessorExecutionFacts = {}
    if (executorClass !== undefined) facts = { ...facts, executorClass }
    if (harnessId) facts = { ...facts, harnessId }
    if (recordField(capability?.capabilities)?.liveCall === true)
      facts = { ...facts, liveCall: true }
    return facts
  })
}

function serviceDeclaresExecutors(service: RuntimeServiceModule): boolean {
  const processors = recordField(service)?.processors
  return Array.isArray(processors) && processors.length > 0
}

function processorExecutionService(input: {
  readonly plan: GatewayRuntimePlan
  readonly selectedService: RuntimeServiceModule
  readonly processorId: string
}) {
  if (serviceProcessorId(input.selectedService) === input.processorId) {
    return input.selectedService
  }
  const candidates = input.plan.capabilityModules.providers.filter(
    (service) => serviceProcessorId(service) === input.processorId,
  )
  return candidates.length === 1 ? candidates[0] : undefined
}

function validateSelectedProcessorId(
  service: RuntimeServiceModule,
  processorId: string,
): Effect.Effect<string, Error> {
  if (!processorId.trim()) {
    return Effect.fail(
      new Error(
        `Processor provider "${service.providerId}" requires an explicit processorId.`,
      ),
    )
  }
  return Schema.decodeUnknownEffect(ProcessorIdSchema)(processorId).pipe(
    Effect.mapError(
      (error) =>
        new Error(
          `Processor provider "${service.providerId}" has an invalid processorId: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
    ),
  )
}

function preparedPluginPackageRoot(input: {
  readonly fileSystem: FileSystem
  readonly path: EffectPath
  readonly plugin: GatewayRuntimePlan["pluginModules"][number]
}) {
  return Effect.gen(function* () {
    const managedPackageRoot = stringField(
      input.plugin.sourceMetadata?.managedPackageRoot,
    )
    if (managedPackageRoot) return input.path.resolve(managedPackageRoot)

    const packageSpecifier =
      input.plugin.packageSpecifier ??
      stringField(input.plugin.sourceMetadata?.packageSpecifier)
    if (!packageSpecifier) {
      return yield* Effect.fail(
        new Error(
          `Prepared plugin "${input.plugin.pluginId}" is missing a package specifier.`,
        ),
      )
    }

    if (input.path.isAbsolute(packageSpecifier)) {
      return input.path.resolve(packageSpecifier)
    }

    const pluginJsonUrl = yield* Effect.try({
      try: () => import.meta.resolve(`${packageSpecifier}/plugin.json`),
      catch: (cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
    })
    const pluginJsonPath = yield* input.path.fromFileUrl(new URL(pluginJsonUrl))
    const packageRoot = input.path.dirname(pluginJsonPath)
    if (!(yield* input.fileSystem.exists(pluginJsonPath))) {
      return yield* Effect.fail(
        new Error(
          `Prepared plugin "${input.plugin.pluginId}" is missing generated plugin.json.`,
        ),
      )
    }
    return packageRoot
  })
}

function containedEntryPath(input: {
  readonly path: EffectPath
  readonly fileSystem: FileSystem
  readonly packageRoot: string
  readonly entry: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    if (
      input.path.isAbsolute(input.entry) ||
      /^[A-Za-z]:[\\/]/.test(input.entry) ||
      input.entry.includes("\0")
    ) {
      return yield* Effect.fail(
        new Error(
          `Prepared plugin "${input.pluginId}" Processor entry must be relative: ${input.entry}`,
        ),
      )
    }
    const resolved = input.path.resolve(input.packageRoot, input.entry)
    const relative = input.path.relative(input.packageRoot, resolved)
    if (
      relative === ".." ||
      relative.startsWith(`..${input.path.sep}`) ||
      relative.startsWith("../") ||
      input.path.isAbsolute(relative)
    ) {
      return yield* Effect.fail(
        new Error(
          `Prepared plugin "${input.pluginId}" Processor entry escapes package root: ${input.entry}`,
        ),
      )
    }
    if (!(yield* input.fileSystem.exists(resolved))) {
      return yield* Effect.fail(
        new Error(`Prepared Processor artifact does not exist: ${resolved}`),
      )
    }
    const realRoot = yield* input.fileSystem.realPath(input.packageRoot)
    const realEntry = yield* input.fileSystem.realPath(resolved)
    const realRelative = input.path.relative(realRoot, realEntry)
    if (
      realRelative === ".." ||
      realRelative.startsWith(`..${input.path.sep}`) ||
      realRelative.startsWith("../") ||
      input.path.isAbsolute(realRelative)
    ) {
      return yield* Effect.fail(
        new Error(
          `Prepared plugin "${input.pluginId}" Processor entry escapes package root via symlink: ${input.entry}`,
        ),
      )
    }
    return resolved
  })
}

function sandboxEntryPath(input: {
  readonly path: EffectPath
  readonly packageRoot: string
  readonly hostEntryPath: string
}) {
  const relativeEntryPath = input.path
    .relative(input.packageRoot, input.hostEntryPath)
    .replace(/\\/g, "/")
  return `${EXECUTABLE_PROCESSOR_SANDBOX_ROOT}/${relativeEntryPath}`
}

function resolveServiceProcessorExecution(input: {
  readonly plan: GatewayRuntimePlan
  readonly service: RuntimeServiceModule
  readonly processorId: string
  readonly harnessConfinement: ExecutionConfinementClass | undefined
}) {
  return Effect.gen(function* () {
    const service = input.service
    const processorId = yield* validateSelectedProcessorId(
      service,
      input.processorId,
    )
    const executionService = processorExecutionService({
      plan: input.plan,
      selectedService: service,
      processorId,
    })
    if (!executionService) {
      return yield* Effect.fail(
        new Error(
          `Processor "${processorId}" does not have one installed execution provider.`,
        ),
      )
    }
    const plugin = owningPluginForService(input.plan, executionService)
    if (!plugin) {
      return yield* Effect.fail(
        new Error(
          `Default Processor provider "${executionService.providerId}" is missing an owning plugin.`,
        ),
      )
    }
    const { liveCall, ...harnessFacts } = yield* serviceProcessorExecutionFacts(
      executionService,
      processorId,
      input.harnessConfinement,
    )
    const executionFacts =
      liveCall === true &&
      recordField(plugin.sourceMetadata)?.trustClass === "product"
        ? { ...harnessFacts, liveCall }
        : harnessFacts
    if (!serviceDeclaresExecutors(executionService)) {
      return {
        source: "provider",
        id: `ext:${service.providerId}:${processorId}`,
        slug: processorId,
        displayName: stringField(service.displayName) ?? processorId,
        processorId,
        providerId: executionService.providerId,
        localProcessorId: processorId,
        ...executionFacts,
      } satisfies SandboxProcessorExecution
    }
    const pathApi = yield* Path
    const fileSystem = yield* FileSystem
    const packageRoot = yield* preparedPluginPackageRoot({
      fileSystem,
      path: pathApi,
      plugin,
    })
    const pluginJson = recordField(plugin.pluginJson)
    const resolvedArtifactSandboxProcessorEntry = pathApi.resolve(
      packageRoot,
      ARTIFACT_SANDBOX_PROCESSOR_ENTRY,
    )
    const resolvedArtifactProcessorEntry = pathApi.resolve(
      packageRoot,
      ARTIFACT_PROCESSOR_ENTRY,
    )
    const processorEntry = isCurrentArtifactPlugin(plugin)
      ? (yield* fileSystem.exists(resolvedArtifactSandboxProcessorEntry))
        ? ARTIFACT_SANDBOX_PROCESSOR_ENTRY
        : (yield* fileSystem.exists(resolvedArtifactProcessorEntry))
          ? ARTIFACT_PROCESSOR_ENTRY
          : (stringField(plugin.sourceMetadata?.entrypoint) ??
            stringField(pluginJson?.entrypoint) ??
            "dist/index.mjs")
      : (runtimeField(plugin, "sandboxCompiledEntry") ??
        runtimeField(plugin, "compiledEntry"))
    if (!processorEntry) {
      return yield* Effect.fail(
        new Error(
          `Prepared plugin "${plugin.pluginId}" is missing a prepared Processor entry for Processor "${processorId}".`,
        ),
      )
    }
    const resolvedEntryPath = yield* containedEntryPath({
      path: pathApi,
      fileSystem,
      packageRoot,
      entry: processorEntry,
      pluginId: plugin.pluginId,
    })
    const executionEntryPath = isCurrentArtifactPlugin(plugin)
      ? sandboxEntryPath({
          path: pathApi,
          packageRoot,
          hostEntryPath: resolvedEntryPath,
        })
      : pathApi.relative(packageRoot, resolvedEntryPath).replace(/\\/g, "/")

    return {
      source: "provider",
      id: `ext:${service.providerId}:${processorId}`,
      slug: processorId,
      displayName: stringField(service.displayName) ?? processorId,
      processorId,
      entryPath: executionEntryPath,
      hostEntryPath: resolvedEntryPath,
      packageRootHostPath: packageRoot,
      providerId: executionService.providerId,
      localProcessorId: processorId,
      ...executionFacts,
    } satisfies SandboxProcessorExecution
  })
}

export function committedProcessorPluginId(input: {
  readonly plan: GatewayRuntimePlan
  readonly processorId: string
}) {
  const candidates = input.plan.capabilityModules.providers.filter(
    (service) => serviceProcessorId(service) === input.processorId,
  )
  return candidates.length === 1 ? (candidates[0]?.pluginId ?? null) : null
}

/**
 * Resolves the committed processor's execution. `harnessConfinement` is the
 * placement locus the Attempt was admitted under; without it a harness
 * processor carries no executor class and gets no native harness runtime.
 */
export function resolveCommittedProcessorExecution(input: {
  readonly plan: GatewayRuntimePlan
  readonly processorId: string
  readonly harnessConfinement?: ExecutionConfinementClass
}) {
  return Effect.gen(function* () {
    const candidates = input.plan.capabilityModules.providers.filter(
      (service) => serviceProcessorId(service) === input.processorId,
    )
    const service = candidates.length === 1 ? candidates[0] : undefined
    if (!service) {
      return yield* Effect.fail(
        new Error(
          `Processor "${input.processorId}" does not have one installed execution provider.`,
        ),
      )
    }
    return yield* resolveServiceProcessorExecution({
      plan: input.plan,
      processorId: input.processorId,
      harnessConfinement: input.harnessConfinement,
      service,
    })
  })
}

function harnessToolManifestService(input: {
  readonly plan: GatewayRuntimePlan
  readonly processorExecution: SandboxProcessorExecution
}) {
  const processorId = input.processorExecution.processorId
  const candidates = input.plan.capabilityModules.providers.filter(
    (service) => serviceProcessorCapability(service, processorId) !== undefined,
  )
  const selected = candidates.filter(
    (service) => service.providerId === input.processorExecution.providerId,
  )
  if (selected.length === 1) return selected[0]
  return candidates.length === 1 ? candidates[0] : undefined
}

function freezeProcessorHarnessToolAuthority(input: {
  readonly plan: GatewayRuntimePlan
  readonly space: GatewaySpace
  readonly processorExecution: SandboxProcessorExecution
  readonly nativeTools: ReadonlyArray<string>
}): Effect.Effect<SandboxProcessorExecution, Error> {
  return Effect.gen(function* () {
    const { harnessToolAuthority: _untrusted, ...processorExecution } =
      input.processorExecution
    const harnessId = processorExecution.harnessId?.trim()
    if (!harnessId) return processorExecution
    const service = harnessToolManifestService(input)
    const declaredManifest = service
      ? recordField(
          serviceProcessorCapability(service, processorExecution.processorId),
        )?.harnessToolManifest
      : undefined
    if (declaredManifest === undefined) return processorExecution
    const manifest = yield* Schema.decodeUnknownEffect(
      HarnessToolCapabilityManifestSchema,
      { onExcessProperty: "error" },
    )(declaredManifest).pipe(
      Effect.mapError(
        (cause) =>
          new Error(
            `Processor "${processorExecution.processorId}" declares an invalid harness tool manifest.`,
            { cause },
          ),
      ),
    )
    if (manifest.harnessId !== harnessId)
      return yield* Effect.fail(
        new Error(
          `Processor "${processorExecution.processorId}" declares a harness tool manifest for "${manifest.harnessId}" instead of "${harnessId}".`,
        ),
      )
    return {
      ...processorExecution,
      harnessToolAuthority: { manifest, tools: [...input.nativeTools] },
    }
  })
}

type HarnessSettingsProcessorSource = {
  readonly processorId: string
  readonly serviceId: string
  readonly source: {
    readonly userSettings: GatewayRecord | null
    readonly serviceSettings: GatewayRecord | null
  }
}

function freezeProcessorHarnessSettings(input: {
  readonly processorExecution: SandboxProcessorExecution
  readonly processor: HarnessSettingsProcessorSource | undefined
}): Effect.Effect<SandboxProcessorExecution, Error> {
  const { harnessSettings: _untrusted, ...processorExecution } =
    input.processorExecution
  if (!processorExecution.harnessId?.trim())
    return Effect.succeed(processorExecution)
  const processor = input.processor
  if (!processor || processor.processorId !== processorExecution.processorId)
    return Effect.fail(
      new Error(
        `Native harness Processor "${processorExecution.processorId}" has no active Processor source for host-resolved settings.`,
      ),
    )
  return Effect.succeed({
    ...processorExecution,
    harnessSettings: {
      serviceId: processor.serviceId,
      values: {
        ...(processor.source.userSettings ?? processor.source.serviceSettings),
      },
    },
  })
}

export function freezeNativeHarnessHostInputs(input: {
  readonly plan: GatewayRuntimePlan
  readonly space: GatewaySpace
  readonly processorExecution: SandboxProcessorExecution
  readonly processor: HarnessSettingsProcessorSource | undefined
  readonly nativeTools: ReadonlyArray<string>
}): Effect.Effect<SandboxProcessorExecution, Error> {
  return freezeProcessorHarnessToolAuthority(input).pipe(
    Effect.flatMap((execution) =>
      Effect.gen(function* () {
        const {
          localHttpServer: _untrusted,
          modelEndpointAdapters: _untrustedAdapters,
          ...processorExecution
        } = execution
        const service = harnessToolManifestService(input)
        const declared = service
          ? recordField(
              serviceProcessorCapability(service, execution.processorId),
            )?.localHttpServer
          : undefined
        const adapterDeclaration = service
          ? recordField(
              serviceProcessorCapability(service, execution.processorId),
            )?.modelEndpointAdapters
          : undefined
        const adapters = yield* Schema.decodeUnknownEffect(
          Schema.Array(
            ProcessorHarnessModelEndpointAdapterReferenceSchema,
          ).check(Schema.isMaxLength(8)),
        )(adapterDeclaration ?? []).pipe(
          Effect.mapError(
            (cause) =>
              new Error(
                `Invalid model endpoint adapter declaration: ${cause.message}`,
              ),
          ),
        )
        if (
          adapters.length > 0 &&
          (!processorExecution.harnessId ||
            !service ||
            !owningPluginForService(input.plan, service) ||
            new Set(adapters.map((entry) => entry.id)).size !== adapters.length)
        )
          return yield* Effect.fail(
            new Error(
              "Model endpoint adapters require an admitted native executor with distinct declarations.",
            ),
          )
        const frozen =
          adapters.length === 0
            ? processorExecution
            : { ...processorExecution, modelEndpointAdapters: adapters }
        if (declared === undefined) return frozen
        if (declared !== true || !processorExecution.harnessId)
          return yield* Effect.fail(
            new Error(
              "A local HTTP server requires a native harness declaration.",
            ),
          )
        return { ...frozen, localHttpServer: true as const }
      }),
    ),
    Effect.flatMap((processorExecution) =>
      freezeProcessorHarnessSettings({
        processorExecution,
        processor: input.processor,
      }),
    ),
  )
}
