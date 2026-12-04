import type { ExecutionConfinementClass } from "@outer/gate/contracts/execution-host"
import { PlaceRequirementsSchema } from "@outer/gate/contracts/place-requirements"
import {
  GatewayRecordSchema,
  GatewayNonEmptyStringSchema,
  type GatewayRecord,
} from "@outer/gate/contracts/common"
import {
  ProcessorNativeCallableManifestSchema,
  processorNativeCallableSourceRevision,
  type AdvertisedCallable,
  type ProcessorNativeCallableManifest,
  PROCESSOR_NATIVE_CALLABLE_MANIFEST_SCHEMA_VERSION,
} from "@outer/gate/contracts/callable-admission"
import { executionSelectionContentDigest } from "@outer/services/effort/execution-selection"
import {
  HarnessToolCapabilityManifestSchema,
  harnessNativeToolAddress,
  ProcessorProtocol,
} from "@outer/services/processor"
import { Effect, Option, Schema, type Types } from "effect"
import {
  harnessConfinementConflict,
  processorExecutorClassBeforePlacement,
  processorExecutorClassFromCapability,
} from "#outer/processors/executor-class"
import { type GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"

export type DistributionProcessor = {
  readonly pluginId: string
  readonly processorId: string
  readonly serviceId: string
  readonly protocolCapabilities?: GatewayRecord
  readonly authProviderIds?: ReadonlySet<string>
  readonly source: GatewayPluginRuntimeSource
}

const ProcessorSourceArtifactFingerprintSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

export function canonicalProcessorSourceArtifactFingerprint(value: unknown) {
  const decoded = Schema.decodeUnknownSync(Schema.String)(value)
  const normalized = /^[a-f0-9]{64}$/u.test(decoded)
    ? `sha256:${decoded}`
    : decoded
  return Schema.decodeUnknownSync(ProcessorSourceArtifactFingerprintSchema)(
    normalized,
  )
}

type NativeManifestTool = ProcessorNativeCallableManifest["tools"][number]

function harnessNativeCallableManifest(input: {
  readonly processorId: string
  readonly declared: unknown
}) {
  return Effect.gen(function* () {
    const harness = yield* Schema.decodeUnknownEffect(
      HarnessToolCapabilityManifestSchema,
      { onExcessProperty: "error" },
    )(input.declared)
    const tools = yield* Effect.forEach(harness.tools, (tool) =>
      executionSelectionContentDigest(tool).pipe(
        Effect.map((fingerprint) => {
          const native: Types.Mutable<NativeManifestTool> = {
            address: harnessNativeToolAddress({
              harnessId: harness.harnessId,
              toolName: tool.name,
            }),
            displayName: tool.name,
            fingerprint,
            required: false,
            annotations: tool.annotations,
          }
          if (tool.web === true) native.web = true
          if (tool.image === true) native.image = true
          if (tool.routes !== undefined) native.routes = tool.routes
          return native
        }),
      ),
    )
    const content = {
      schemaVersion: PROCESSOR_NATIVE_CALLABLE_MANIFEST_SCHEMA_VERSION,
      processorId: input.processorId,
      revision: `${harness.harnessId}@${harness.harnessVersion}`,
      tools,
    }
    return {
      ...content,
      digest: yield* executionSelectionContentDigest(content),
    }
  })
}

export function resolvePreparedProcessorNativeCallables(
  processor: DistributionProcessor,
) {
  return Effect.gen(function* () {
    const declarations = processorProvides(processor.source).filter(
      (provide) =>
        metadataString(provide.processorId) === processor.processorId,
    )
    if (declarations.length !== 1)
      return yield* Effect.fail(
        new Error(
          `Processor ${processor.processorId} has no unique prepared declaration.`,
        ),
      )
    const declaration = declarations[0]!
    const manifest = yield* Schema.decodeUnknownEffect(
      ProcessorNativeCallableManifestSchema,
      { onExcessProperty: "error" },
    )(
      declaration.harnessToolManifest === undefined
        ? declaration.nativeCallableManifest
        : yield* harnessNativeCallableManifest({
            processorId: processor.processorId,
            declared: declaration.harnessToolManifest,
          }),
    )
    const { digest, ...content } = manifest
    if (
      manifest.processorId !== processor.processorId ||
      digest !== (yield* executionSelectionContentDigest(content))
    )
      return yield* Effect.fail(
        new Error(
          `Processor ${processor.processorId} native manifest does not match its prepared identity and digest.`,
        ),
      )
    const source = {
      group: "processor_native" as const,
      sourceId: processor.processorId,
      revision: yield* processorNativeCallableSourceRevision({
        processorRevision: processor.source.artifactFingerprint ?? "",
        manifestRevision: manifest.revision,
        manifestDigest: manifest.digest,
      }),
    }
    const advertised: ReadonlyArray<AdvertisedCallable> = manifest.tools.map(
      ({ routes: _routes, ...tool }) => ({
        ...tool,
        source,
      }),
    )
    return { manifest, advertised, source }
  })
}

/**
 * Resolves the processor's executor class at its reserved placement. Without
 * a placement a harness processor has no class yet and resolves to undefined.
 */
export function resolvePreparedProcessorExecutorClass(
  processor: DistributionProcessor,
  harnessConfinement: ExecutionConfinementClass | undefined,
) {
  return Effect.gen(function* () {
    const declarations = processorProvides(processor.source).filter(
      (provide) =>
        metadataString(provide.processorId) === processor.processorId,
    )
    if (declarations.length !== 1)
      return yield* Effect.fail(
        new Error(
          `Processor ${processor.processorId} has no unique prepared declaration.`,
        ),
      )
    const declaration = declarations[0]!
    if (harnessConfinement === undefined)
      return processorExecutorClassBeforePlacement(declaration)
    const conflict = harnessConfinementConflict(declaration, harnessConfinement)
    if (conflict !== null)
      return yield* Effect.fail(
        new Error(
          `Processor ${processor.processorId} requires ${conflict} execution but its harness launches on the owner's host.`,
        ),
      )
    return processorExecutorClassFromCapability(declaration, harnessConfinement)
  })
}

export function resolveProcessorPlaceRequirements(
  processor: DistributionProcessor,
) {
  return Effect.gen(function* () {
    const declarations = processorProvides(processor.source).filter(
      (provide) =>
        metadataString(provide.processorId) === processor.processorId,
    )
    if (declarations.length !== 1)
      return yield* Effect.fail(
        new Error(
          `Processor ${processor.processorId} has no unique prepared declaration.`,
        ),
      )
    const requirements = declarations[0]!.placeRequirements
    return requirements === undefined
      ? undefined
      : yield* Schema.decodeUnknownEffect(PlaceRequirementsSchema, {
          onExcessProperty: "error",
        })(requirements)
  })
}

function registryProvidersFromRuntimeSource(
  source: GatewayPluginRuntimeSource,
): Effect.Effect<ReadonlyArray<DistributionProcessor>, Error> {
  return Effect.succeed(
    processorProvides(source).flatMap((provide) => {
      const processorId = metadataString(provide.processorId)
      const serviceId = metadataString(provide.serviceId)
      if (!processorId || !serviceId) return []
      return [
        {
          pluginId: source.pluginId,
          processorId,
          serviceId,
          protocolCapabilities: recordField(provide.capabilities) ?? undefined,
          authProviderIds: authProviderIdsForProcessor(provide),
          source,
        },
      ]
    }),
  )
}

function authProviderIdsForProcessor(
  provide: GatewayRecord,
): ReadonlySet<string> | undefined {
  return "modelAccessProviderIds" in provide
    ? new Set(stringArray(provide.modelAccessProviderIds))
    : undefined
}

function provideProtocolId(provide: GatewayRecord): string | null {
  const protocol = recordField(provide.protocol)
  return metadataString(protocol?.id)
}

function isProcessorProvide(provide: GatewayRecord): boolean {
  return provideProtocolId(provide) === ProcessorProtocol.id
}

function processorProvides(
  source: GatewayPluginRuntimeSource,
): ReadonlyArray<GatewayRecord> {
  return source.providers.flatMap((service) => {
    const serviceRecord = recordField(service)
    const serviceId =
      metadataString(serviceRecord?.providerId) ??
      metadataString(serviceRecord?.id)
    if (!serviceId) return []
    return recordArrayField(serviceRecord?.capabilities)
      .filter(isProcessorProvide)
      .map((provide) => ({
        ...provide,
        serviceId,
      }))
  })
}

function stringArray(value: unknown): string[] {
  const entries = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))(
    value,
  )
  return Option.isSome(entries)
    ? entries.value.flatMap((entry) => {
        const decoded = Schema.decodeUnknownOption(GatewayNonEmptyStringSchema)(
          entry,
        )
        return Option.isSome(decoded) ? [decoded.value] : []
      })
    : []
}

function recordField(value: unknown): GatewayRecord | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
  )
}

function recordArrayField(value: unknown): ReadonlyArray<GatewayRecord> {
  const entries = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))(
    value,
  )
  return Option.isSome(entries)
    ? entries.value.flatMap((entry) => {
        const decoded = recordField(entry)
        return decoded === null ? [] : [decoded]
      })
    : []
}

function metadataString(value: unknown): string | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(GatewayNonEmptyStringSchema)(value),
  )
}

export function findProcessorInSources(input: {
  readonly sources: ReadonlyArray<GatewayPluginRuntimeSource>
  readonly processorId: string
}) {
  return Effect.gen(function* () {
    const processorId = input.processorId.trim()
    const matches = (yield* listProcessorsInSources(input)).filter(
      (provider) => provider.processorId === processorId,
    )
    if (matches.length > 1) {
      return yield* Effect.fail(
        new Error(`Processor "${processorId}" is registered more than once.`),
      )
    }
    return matches[0] ?? null
  })
}

export function listProcessorsInSources(input: {
  readonly sources: ReadonlyArray<GatewayPluginRuntimeSource>
}) {
  return Effect.gen(function* () {
    const providers = yield* Effect.forEach(
      input.sources,
      registryProvidersFromRuntimeSource,
      { concurrency: "unbounded" },
    )
    const flattened = providers.flat()
    const seen = new Map<string, DistributionProcessor>()
    for (const provider of flattened) {
      const current = seen.get(provider.processorId)
      if (!current) {
        seen.set(provider.processorId, provider)
        continue
      }
      return yield* Effect.fail(
        new Error(
          `Processor "${provider.processorId}" is registered more than once.`,
        ),
      )
    }
    return [...seen.values()]
  })
}
