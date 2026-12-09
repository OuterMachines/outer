import {
  ProcessorModelToolExposureSchema,
  type ProcessorModelToolExposure,
  PROCESSOR_MODEL_TOOL_EXPOSURE_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-selection"
import type { SandboxExecutionSurfaceExecution } from "@outer/services/sandbox"
import { Effect, Schema } from "effect"
import {
  metadataString,
  recordArrayField,
  recordField,
} from "#outer/plugins/runtime-source-schema"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { selectedExecutionSurfaceIdForComposition } from "#outer/spaces/execution-surface-selection"
import { resolvedSpaceCompositionFromManifest } from "#outer/spaces/space-composition"
import {
  compositionWithPinnedProviders,
  compositionWithSelectedExecutionSurfaceBinding,
} from "#outer/task/invocation/runtime/execution-surface-composition"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

function captureExecutionSurfaceModelTools(input: {
  readonly surfaceId: string | null
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
}) {
  return Effect.gen(function* () {
    if (input.surfaceId === null) return undefined
    const candidates = input.sources.flatMap((source) =>
      source.providers.flatMap((provider) =>
        recordArrayField(provider.capabilities)
          .filter(
            (capability) =>
              capability.type === "execution_surface" &&
              capability.surfaceId === input.surfaceId,
          )
          .map((capability) => ({ source, capability })),
      ),
    )
    if (candidates.length !== 1)
      return yield* Effect.fail(
        new Error(
          "Model tool exposure requires one exact prepared execution surface.",
        ),
      )
    const candidate = candidates[0]!
    const tools = recordField(candidate.capability.runtime)?.modelTools
    if (tools === undefined) return undefined
    const fingerprint = metadataString(candidate.source.artifactFingerprint)
    return yield* Schema.decodeUnknownEffect(ProcessorModelToolExposureSchema, {
      onExcessProperty: "error",
    })({
      schemaVersion: PROCESSOR_MODEL_TOOL_EXPOSURE_SCHEMA_VERSION,
      surfaceId: input.surfaceId,
      pluginId: candidate.source.pluginId,
      artifactFingerprint: fingerprint?.startsWith("sha256:")
        ? fingerprint
        : `sha256:${fingerprint}`,
      tools,
    })
  })
}

export function selectedSpaceExecutionSurfaceId(
  context: Pick<
    SpaceRuntimeContext,
    "space" | "plan" | "spaceBindings" | "pluginRuntimeSources"
  >,
) {
  return selectedExecutionSurfaceIdForComposition(
    compositionWithSelectedExecutionSurfaceBinding({
      composition: compositionWithPinnedProviders({
        composition: resolvedSpaceCompositionFromManifest(
          context.space.space.manifest,
        ),
        plan: context.plan,
        pluginIds: context.pluginRuntimeSources.map(
          (source) => source.pluginId,
        ),
      }),
      plan: context.plan,
      spaceBindings: context.spaceBindings,
      spaceId: context.space.space.id,
    }),
  )
}

export function captureProcessorModelToolExposure(input: {
  readonly runtimeContext: SpaceRuntimeContext
  readonly toolsDisabled: boolean
}) {
  if (input.toolsDisabled) return Effect.succeed(undefined)
  return captureExecutionSurfaceModelTools({
    surfaceId: selectedSpaceExecutionSurfaceId(input.runtimeContext),
    sources: input.runtimeContext.pluginRuntimeSources,
  })
}

export function validateCommittedExecutionSurface(input: {
  readonly commitment: ProcessorModelToolExposure | undefined
  readonly execution: SandboxExecutionSurfaceExecution | undefined
}) {
  return Effect.gen(function* () {
    const commitment = input.commitment
    if (commitment === undefined) return yield* Effect.void
    const execution = input.execution
    const fingerprint = execution?.runtimeManifestFingerprint
    const canonicalFingerprint = fingerprint?.startsWith("sha256:")
      ? fingerprint
      : `sha256:${fingerprint}`
    if (
      execution?.surfaceId !== commitment.surfaceId ||
      execution.integration?.plugin?.pluginId !== commitment.pluginId ||
      canonicalFingerprint !== commitment.artifactFingerprint
    )
      return yield* Effect.fail(
        new Error(
          "Prepared execution surface differs from its immutable model tool exposure.",
        ),
      )
    return yield* Effect.void
  })
}
