import {
  ProductDistributionService,
  validateRequiredSchedulerProvider,
} from "#outer/distribution/product-distribution"
import { loadedPluginCopies } from "#outer/plugins/loaded-plugins-service"
import { decodeRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  PluginArtifactHost,
  type PluginArtifactHostApi,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { callProviderOperation } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import {
  RequiredSchedulerProviderError,
  RuntimeSchedulerProviderService,
  type RuntimeSchedulerProviderServiceApi,
  SchedulerOccurrenceResponseSchema,
  SchedulerProviderError,
  SchedulerValidateResponseSchema,
} from "@outer/services/scheduler"
import { Effect, Layer, Option, Schema } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }

export class RequiredSchedulerActivationError extends Schema.TaggedError<RequiredSchedulerActivationError>()(
  "RequiredSchedulerActivationError",
  {
    code: Schema.Literals([
      "schema_refused",
      "required_provider_missing",
      "required_provider_ambiguous",
      "required_provider_stale",
      "provider_incompatible",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

function activationFailure(
  code: RequiredSchedulerActivationError["code"],
  message: string,
  cause?: unknown,
) {
  return new RequiredSchedulerActivationError({ code, message, cause })
}

function mapRequiredProviderError(cause: unknown) {
  if (cause instanceof RequiredSchedulerActivationError) return cause
  if (cause instanceof RequiredSchedulerProviderError) {
    return activationFailure(cause.code, cause.message, cause)
  }
  return activationFailure(
    "schema_refused",
    "Required outer.scheduler provider resolution failed.",
    cause,
  )
}

function splitProviderRef(providerRef: string) {
  const separator = providerRef.indexOf(":")
  if (separator <= 0 || separator === providerRef.length - 1) {
    return null
  }
  return {
    pluginId: providerRef.slice(0, separator),
    providerId: providerRef.slice(separator + 1),
  }
}

function schedulerProviderError(cause: unknown) {
  return cause instanceof SchedulerProviderError
    ? cause
    : new SchedulerProviderError({
        code: "failure",
        message: `Required outer.scheduler provider operation failed: ${messageFromUnknown(cause)}`,
        cause,
      })
}

function makeRequiredSchedulerProvider(input: {
  readonly providerId: string
  readonly source: Effect.Effect<
    ReturnType<typeof decodeRuntimeSource>,
    SchedulerProviderError
  >
  readonly host: PluginArtifactHostApi
}): RuntimeSchedulerProviderServiceApi {
  const invoke = <A, I>(inputOperation: {
    readonly operation: "validate" | "nextOccurrence" | "latestOccurrence"
    readonly serviceInput: unknown
    readonly schema: Schema.Codec<A, I>
  }) =>
    Effect.gen(function* () {
      const response = yield* callProviderOperation({
        source: yield* input.source,
        scope: { scope: "gateway" },
        target: { kind: "provider", providerId: input.providerId },
        operation: inputOperation.operation,
        serviceInput: inputOperation.serviceInput,
        context: { executionHostControlPlane: true },
      }).pipe(
        Effect.provideService(PluginArtifactHost, input.host),
        Effect.mapError(schedulerProviderError),
      )
      if (!response.ok) {
        return yield* Effect.fail(
          new SchedulerProviderError({
            code: "failure",
            message:
              response.error.message ??
              "Required outer.scheduler provider refused the operation.",
            cause: response.error,
          }),
        )
      }
      return yield* Schema.decodeUnknownEffect(inputOperation.schema)(
        response.result,
        strictDecodeOptions,
      ).pipe(Effect.mapError(schedulerProviderError))
    })

  return {
    validate: (request) =>
      invoke({
        operation: "validate",
        serviceInput: request,
        schema: SchedulerValidateResponseSchema,
      }),
    nextOccurrence: (request) =>
      invoke({
        operation: "nextOccurrence",
        serviceInput: request,
        schema: SchedulerOccurrenceResponseSchema,
      }),
    latestOccurrence: (request) =>
      invoke({
        operation: "latestOccurrence",
        serviceInput: request,
        schema: SchedulerOccurrenceResponseSchema,
      }),
  }
}

function resolveRequiredSchedulerProvider() {
  return Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const selected = yield* validateRequiredSchedulerProvider(distribution)
    if (selected === undefined) {
      return yield* Effect.fail(
        activationFailure(
          "required_provider_missing",
          "Boot requires exactly one active outer.scheduler provider.",
        ),
      )
    }
    const identity = splitProviderRef(selected.providerRef)
    if (identity === null) {
      return yield* Effect.fail(
        activationFailure(
          "provider_incompatible",
          "Required outer.scheduler provider ref is not plugin-qualified.",
        ),
      )
    }
    const host = yield* Effect.serviceOption(PluginArtifactHost)
    if (Option.isNone(host)) {
      return yield* Effect.fail(
        activationFailure(
          "required_provider_stale",
          "Required outer.scheduler provider has no plugin artifact host.",
        ),
      )
    }
    const source = Effect.gen(function* () {
      const artifact = (yield* loadedPluginCopies)
        .map((plugin) => plugin.artifact)
        .find((candidate) => candidate.manifest.id === identity.pluginId)
      if (!artifact)
        return yield* new SchedulerProviderError({
          code: "failure",
          message: `The scheduler plugin ${identity.pluginId} is not installed on this computer yet.`,
        })
      return yield* Effect.try({
        try: () =>
          decodeRuntimeSource({
            sourceKind: "artifact",
            pluginId: artifact.manifest.id,
            pluginKey: artifact.manifest.id,
            artifactRoot: artifact.rootPath,
            entrypoint: artifact.manifest.entrypoint,
            artifactFingerprint: artifact.integrity.artifactFingerprint,
            activationEvents: [],
            permissions: [],
            serviceSettings: null,
            userSettings: null,
            providers: artifact.contributions.contributes.providers ?? [],
            auxiliaryInstallables: [],
            trustClass: "product",
          }),
        catch: (cause) =>
          new SchedulerProviderError({
            code: "failure",
            message: `The scheduler plugin ${identity.pluginId} could not be read.`,
            cause,
          }),
      })
    })
    return RuntimeSchedulerProviderService.of(
      makeRequiredSchedulerProvider({
        providerId: identity.providerId,
        source,
        host: host.value,
      }),
    )
  }).pipe(Effect.mapError(mapRequiredProviderError))
}

export const requiredSchedulerProviderLayer = Layer.effect(
  RuntimeSchedulerProviderService,
  resolveRequiredSchedulerProvider(),
)

export type RuntimeSchedulerProviderBoundaryLayer =
  | Layer.Layer<RuntimeSchedulerProviderService>
  | Layer.Layer<
      RuntimeSchedulerProviderService,
      RequiredSchedulerActivationError,
      ProductDistributionService
    >
