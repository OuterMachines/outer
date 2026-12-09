import { ExecutionSurfaceRuntimeCapabilities } from "@outer/services/execution-surface/runtime"
import type { SandboxExecutionSurfaceExecution } from "@outer/services/sandbox"
import { Effect, Schema } from "effect"
import { type Path as EffectPath, Path } from "effect/Path"
import {
  GatewayPluginArtifactRuntimeSourceSchema,
  metadataString,
  recordArrayField,
  recordField,
} from "#outer/plugins/runtime-source-schema"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  callProviderOperation,
  type ServiceRuntimeScopeInput,
} from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import {
  outerRuntimeRoots,
  durableRuntimePathSegment,
  pluginStoragePaths,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"

const PrepareOuterExecutionSurfaceInputSchema = Schema.Struct({
  personId: Schema.String,
  surfaceId: Schema.optional(Schema.NullOr(Schema.String)),
  spaceId: Schema.String,
  spaceSlug: Schema.String,
  runId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  chatJid: Schema.optional(Schema.String),
})
type PrepareOuterExecutionSurfaceInput = Schema.Schema.Type<
  typeof PrepareOuterExecutionSurfaceInputSchema
>

type PrepareOuterExecutionSurfaceOptions = PrepareOuterExecutionSurfaceInput & {
  readonly pluginRuntimeSources?: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
}

const PluginContributionSchema = Schema.Record(Schema.String, Schema.Unknown)
type PluginContribution = typeof PluginContributionSchema.Type
const PreparedExecutionSurfaceSchema = Schema.Struct({
  label: Schema.optional(Schema.String),
  runnerConfig: Schema.optional(Schema.NullOr(PluginContributionSchema)),
  capabilities: Schema.optional(Schema.NullOr(PluginContributionSchema)),
})
type PreparedExecutionSurface = typeof PreparedExecutionSurfaceSchema.Type
const PrepareProviderInputSchema = Schema.Struct({
  spaceSlug: Schema.String,
  runId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  chatJid: Schema.optional(Schema.String),
})
type PrepareProviderInput = typeof PrepareProviderInputSchema.Type
const ServiceRuntimeContextFieldsSchema = Schema.Struct({
  personId: Schema.String,
  spaceSlug: Schema.String,
  runId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  chatJid: Schema.optional(Schema.String),
})
type ServiceRuntimeContextFields = typeof ServiceRuntimeContextFieldsSchema.Type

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

function containedArtifactPath(input: {
  readonly path: EffectPath
  readonly rootPath: string
  readonly relativePath: string
  readonly label: string
}) {
  if (
    input.path.isAbsolute(input.relativePath) ||
    /^[A-Za-z]:[\\/]/.test(input.relativePath)
  ) {
    return Effect.fail(
      new Error(
        `Plugin artifact ${input.label} must be relative: ${input.relativePath}`,
      ),
    )
  }
  const resolved = input.path.resolve(input.rootPath, input.relativePath)
  const relative = input.path.relative(input.rootPath, resolved)
  if (relative.startsWith("..") || input.path.isAbsolute(relative)) {
    return Effect.fail(
      new Error(
        `Plugin artifact ${input.label} escapes artifact root: ${input.relativePath}`,
      ),
    )
  }
  return Effect.succeed(resolved)
}

function storageForPlugin(input: {
  readonly pluginId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const roots = outerRuntimeRoots(path)
    return yield* pluginStoragePaths({
      path,
      dataRoot: roots.dataRoot,
      pluginId: input.pluginId,
      personId: input.personId,
    })
  })
}

function prepareInput(input: PrepareOuterExecutionSurfaceInput) {
  return Object.assign(
    { spaceSlug: input.spaceSlug },
    input.runId === undefined ? undefined : { runId: input.runId },
    input.threadId === undefined ? undefined : { threadId: input.threadId },
    input.chatJid === undefined ? undefined : { chatJid: input.chatJid },
  ) satisfies PrepareProviderInput
}

function serviceRuntimeContextFieldsForRequest(
  input: PrepareOuterExecutionSurfaceInput,
) {
  return Object.assign(
    { personId: input.personId, spaceSlug: input.spaceSlug },
    input.runId === undefined ? undefined : { runId: input.runId },
    input.threadId === undefined ? undefined : { threadId: input.threadId },
    input.chatJid === undefined ? undefined : { chatJid: input.chatJid },
  ) satisfies ServiceRuntimeContextFields
}

function serviceRuntimeScopeForRequest(
  input: PrepareOuterExecutionSurfaceInput,
): ServiceRuntimeScopeInput {
  return input.runId
    ? {
        scope: "space",
        personId: input.personId,
        spaceId: input.spaceId,
      }
    : { scope: "user", personId: input.personId }
}

type ArtifactExecutionSurfaceServiceRecord = {
  readonly service: PluginContribution
  readonly provide: PluginContribution
}

function artifactExecutionSurfaceServiceRecord(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly surfaceId: string
}): ArtifactExecutionSurfaceServiceRecord | undefined {
  for (const service of input.source.providers) {
    for (const provide of recordArrayField(service.capabilities)) {
      if (
        provide.type === "execution_surface" &&
        metadataString(provide.surfaceId) === input.surfaceId
      ) {
        return { service, provide }
      }
    }
  }
  return undefined
}

function serviceContributionId(service: PluginContribution) {
  return (
    metadataString(service.providerId) ??
    metadataString(service.serviceId) ??
    metadataString(service.id)
  )
}

function preparedExecutionSurfaceFromStaticRuntime(input: {
  readonly service: PluginContribution
  readonly provide: PluginContribution
  readonly surfaceId: string
}): Effect.Effect<PreparedExecutionSurface | null, Schema.SchemaError> {
  const runtime = recordField(input.provide.runtime)
  if (!runtime) return Effect.succeed(null)
  const prepared = {
    label:
      metadataString(input.provide.displayName) ??
      metadataString(input.service.displayName) ??
      input.surfaceId,
    runnerConfig: Object.hasOwn(runtime, "runnerConfig")
      ? runtime.runnerConfig === null
        ? null
        : recordField(runtime.runnerConfig)
      : undefined,
    capabilities: Object.hasOwn(runtime, "capabilities")
      ? runtime.capabilities === null
        ? null
        : recordField(runtime.capabilities)
      : undefined,
  }
  return Schema.decodeUnknownEffect(PreparedExecutionSurfaceSchema)(prepared)
}

function executionSurfaceRuntimeCapabilities(
  value: unknown,
): SandboxExecutionSurfaceExecution["capabilities"] | undefined {
  const result = Schema.decodeUnknownResult(
    ExecutionSurfaceRuntimeCapabilities,
  )(value)
  if (result._tag !== "Success" || result.success.toolDispatch !== true) {
    return undefined
  }
  return {
    toolDispatch: true,
  }
}

function prepareArtifactExecutionSurfaceService(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly record: ArtifactExecutionSurfaceServiceRecord
  readonly request: PrepareOuterExecutionSurfaceInput
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const surfaceId =
      metadataString(input.record.provide.surfaceId) ??
      input.request.surfaceId?.trim()
    if (!surfaceId) return undefined
    const serviceId = serviceContributionId(input.record.service)
    if (!serviceId) {
      return yield* Effect.fail(
        new Error(
          `Plugin artifact "${input.source.pluginId}" declares an execution surface service without a service id.`,
        ),
      )
    }
    const storage = yield* storageForPlugin({
      pluginId: input.source.pluginId,
      personId: input.request.personId,
    })
    const staticPrepared = yield* preparedExecutionSurfaceFromStaticRuntime({
      service: input.record.service,
      provide: input.record.provide,
      surfaceId,
    })
    const prepared =
      staticPrepared ??
      (yield* Effect.gen(function* () {
        const context = {
          pluginId: input.source.pluginId,
          ...serviceRuntimeContextFieldsForRequest(input.request),
          serviceSettings: input.source.serviceSettings,
          userSettings: input.source.userSettings,
          config: input.source.serviceSettings,
          storage,
        }
        const preparedResponse = yield* callProviderOperation({
          source: input.source,
          scope: serviceRuntimeScopeForRequest(input.request),
          target: {
            kind: "provider",
            providerId: serviceId,
          },
          operation: "prepareRun",
          serviceInput: prepareInput(input.request),
          context,
        })
        if (!preparedResponse.ok) {
          return yield* Effect.fail(
            new Error(
              `Plugin artifact "${input.source.pluginId}" failed to prepare execution surface "${surfaceId}": ${preparedResponse.error.message}`,
            ),
          )
        }
        return yield* Schema.decodeUnknownEffect(
          PreparedExecutionSurfaceSchema,
        )(recordField(preparedResponse.result) ?? {})
      }))
    const packageRootHostPath =
      metadataString(input.record.provide.managedPackageRoot) ??
      metadataString(input.record.service.managedPackageRoot) ??
      input.source.artifactRoot
    if (!packageRootHostPath) {
      return yield* Effect.fail(
        new Error(
          `Plugin artifact "${input.source.pluginId}" has no artifact root.`,
        ),
      )
    }
    const entryPath =
      metadataString(input.record.provide.sandboxModule) ??
      metadataString(input.record.provide.module) ??
      metadataString(input.record.service.sandboxModule) ??
      metadataString(input.record.service.module) ??
      input.source.entrypoint
    if (!entryPath) {
      return yield* Effect.fail(
        new Error(
          `Plugin artifact "${input.source.pluginId}" has no execution entry for "${surfaceId}".`,
        ),
      )
    }
    const executionEntryPath = yield* containedArtifactPath({
      path,
      rootPath: packageRootHostPath,
      relativePath: entryPath,
      label: "execution entry",
    })
    const relativeEntryPath = path
      .relative(packageRootHostPath, executionEntryPath)
      .replace(/\\/g, "/")
    return {
      source: "installed",
      surfaceId,
      displayName:
        metadataString(prepared.label) ??
        metadataString(input.record.provide.displayName) ??
        metadataString(input.record.service.displayName) ??
        surfaceId,
      description:
        metadataString(input.record.provide.description) ??
        metadataString(input.record.service.description),
      packageRootHostPath,
      runtimeManifestFingerprint:
        input.source.artifactFingerprint ??
        `unfingerprinted:${input.source.pluginId}`,
      hostEntryPath: executionEntryPath,
      entryPath: yield* containerEntryPath({
        pluginId: input.source.pluginId,
        relativeEntryPath,
      }),
      integration: {
        plugin: {
          pluginId: input.source.pluginId,
          serviceSettings: input.source.serviceSettings,
          userSettings: input.source.userSettings,
          storage,
        },
      },
      runnerConfig: recordField(prepared.runnerConfig),
      capabilities: executionSurfaceRuntimeCapabilities(prepared.capabilities),
    } satisfies SandboxExecutionSurfaceExecution
  })
}

export function prepareOuterExecutionSurface(
  input: PrepareOuterExecutionSurfaceOptions,
) {
  return Effect.gen(function* () {
    const { pluginRuntimeSources: providedSources, ...runtimeInput } = input
    const parsed = yield* Schema.decodeUnknownEffect(
      PrepareOuterExecutionSurfaceInputSchema,
      { onExcessProperty: "error" },
    )(runtimeInput)
    const surfaceId = parsed.surfaceId?.trim()
    if (!surfaceId) return undefined
    if (!providedSources) {
      return yield* Effect.fail(
        new Error(
          "Execution surface resolution requires SpaceRuntimeContext plugin runtime sources.",
        ),
      )
    }
    const sources = yield* Schema.decodeUnknownEffect(
      Schema.Array(GatewayPluginArtifactRuntimeSourceSchema),
    )(providedSources)
    for (const source of sources) {
      const record = artifactExecutionSurfaceServiceRecord({
        source,
        surfaceId,
      })
      if (!record) continue
      return yield* prepareArtifactExecutionSurfaceService({
        source,
        record,
        request: parsed,
      })
    }
    return yield* Effect.fail(
      new Error(`Execution surface "${surfaceId}" is not installed.`),
    )
  })
}
