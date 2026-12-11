import type { PluginRuntimeProtocolProviderTarget } from "@outer/gate/contracts"

import {
  ModelProtocolErrorSchema,
  ModelTurnEventSchema,
} from "@outer/gate/contracts/model"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { RunnerError } from "@outer/invocation-runtime-protocol"
import { runnerProtocolError } from "@outer/invocation-runtime-protocol/codec"
import {
  AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
  decodeModelEgressServiceRoute,
  type ModelEgressAttemptBinding,
  type ModelEgressServiceRoute,
  type ModelEgressSettlement,
  type ModelProtocolError,
  type ModelRequest,
  type ModelResponse,
  type ModelTurnEvent,
  modelProtocolError,
  RuntimeModelProviderService,
} from "@outer/services/model"

import {
  type ProviderStorageNeed,
  ProviderStorageNeedsSchema,
} from "@outer/services/provider-storage"
import {
  ResourceMeterService,
  type ResourceMeterServiceApi,
} from "@outer/services/resource-accounting"
import {
  RunnerHostModelTransportClosePayloadSchema,
  RunnerHostModelTransportOpenPayloadSchema,
  RunnerHostModelTransportSendPayloadSchema,
  RunnerHostModelTransportStreamPayloadSchema,
} from "@outer/services/sandbox"
import {
  type RuntimeTranscriptionResult,
  RuntimeTranscriptionService,
} from "@outer/services/transcription"
import {
  type RuntimeClassifyResult,
  RuntimeClassifierService,
} from "@outer/services/classifier"
import {
  type RuntimeImageResult,
  RuntimeImageService,
} from "@outer/services/image"
import {
  type RuntimePasswordSourceListInput,
  type RuntimePasswordSourceListResult,
  type RuntimePasswordSourceOpenInput,
  type RuntimePasswordSourceOpenResult,
  type RuntimePasswordSourceSaveInput,
  type RuntimePasswordSourceSaveResult,
  RuntimePasswordSourceService,
  type RuntimePasswordSourceStatusInput,
  type RuntimePasswordSourceStatusResult,
} from "@outer/services/password-source"
import {
  Clock,
  Effect,
  Fiber,
  Option,
  Predicate,
  Schema,
  Scope,
  Stream,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { executionProviderAuthProfiles } from "#outer/credentials/provider-auth-projection"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import type { GatewayProviderAuthRecord } from "#outer/gateway/http/types"
import {
  metadataString,
  providerCapabilities,
  providerCapabilityDeclarations,
} from "#outer/plugins/runtime-source-schema"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  AuthorizedModelEgressService,
  type AuthorizedModelEgressServiceApi,
} from "#outer/model-egress/service"
import { type AuthorizedModelEgressSession } from "#outer/model-egress/session"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import {
  OuterUsersRepository,
  type OuterUsersRepositoryApi,
} from "#outer/users/repository"

import {
  matchingProviderContribution,
  PluginArtifactHost,
  type PluginArtifactHostApi,
  type PluginArtifactHostStreamFrame,
  type PluginArtifactProviderExecutionBoundary,
  type PluginArtifactScopedHostCallHandler,
  type PluginArtifactScopeInput,
  pluginArtifactScopeKey,
  stablePluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { decodePluginRuntimeLifecyclePayload } from "#outer/runtime/services/plugin-runtime/lifecycle-boundary"
import {
  PluginRuntimeLogger,
  type PluginRuntimeLoggerApi,
} from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import { decodeProviderProtocolPayload } from "#outer/runtime/services/plugin-runtime/provider-protocol-boundary"
import {
  outerRuntimeRoots,
  pluginStoragePaths,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"
import * as Crypto from "@outer/utils/crypto"

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type UnknownRecord = typeof UnknownRecordSchema.Type
type ArtifactServiceContext = UnknownRecord
type ProviderContribution = UnknownRecord
type ProviderCapability = UnknownRecord
const ArtifactModelTransportRpcRequestSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("host.model_transport.open"),
    payload: RunnerHostModelTransportOpenPayloadSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("host.model_transport.send"),
    payload: RunnerHostModelTransportSendPayloadSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("host.model_transport.half_close"),
    payload: RunnerHostModelTransportStreamPayloadSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("host.model_transport.close"),
    payload: RunnerHostModelTransportClosePayloadSchema,
  }),
])
const decodeArtifactModelTransportRpcRequest = Schema.decodeUnknownEffect(
  ArtifactModelTransportRpcRequestSchema,
  { onExcessProperty: "error" },
)
export type ServiceRuntimeScopeInput = PluginArtifactScopeInput
export type ProviderRuntimeTarget = PluginRuntimeProtocolProviderTarget
type EnvironmentStaticSemantics = {
  readonly runtimeTarget?: UnknownRecord | null
  readonly executionFileUrlMode: "passthrough" | "gateway_file_route"
  readonly transportAttachmentPath: "canonical" | "host"
  readonly requiresActiveRunMountContext: boolean
  readonly implicitExternalApprovalMounts: "none" | "working_directory"
}

function runnerErrorFromUnknown(error: unknown): RunnerError {
  const decodedString = Schema.decodeUnknownOption(Schema.String)(error)
  const decodedError = Schema.decodeUnknownOption(Schema.instanceOf(Error))(
    error,
  )
  const message = Option.isSome(decodedString)
    ? decodedString.value
    : Option.isSome(decodedError)
      ? decodedError.value.message
      : messageFromUnknown(error)
  return runnerProtocolError({
    code: "runner_failed",
    message: message === "[object Object]" ? "Unknown object error" : message,
    fatal: true,
    retryable: false,
  })
}
type ArtifactProxySource = Pick<
  GatewayPluginArtifactRuntimeSource,
  | "pluginId"
  | "artifactRoot"
  | "entrypoint"
  | "activationEvents"
  | "permissions"
> &
  Partial<GatewayPluginArtifactRuntimeSource>

function normalizeArtifactSource(
  source: ArtifactProxySource,
): GatewayPluginArtifactRuntimeSource {
  const providers = [...(source.providers ?? [])]
  return {
    sourceKind: "artifact",
    pluginId: source.pluginId,
    pluginKey: source.pluginKey,
    artifactRoot: source.artifactRoot,
    entrypoint: source.entrypoint,
    artifactFingerprint: source.artifactFingerprint,
    activationEvents: [...(source.activationEvents ?? [])],
    permissions: [...(source.permissions ?? [])],
    serviceSettings: source.serviceSettings ?? null,
    userSettings: source.userSettings ?? null,
    providers,
    auxiliaryInstallables: [...(source.auxiliaryInstallables ?? [])],
  }
}

function artifactProviderError(input: {
  readonly pluginId: string
  readonly providerId: string
  readonly operation: string
  readonly message: string
  readonly cause?: unknown
  readonly retryable?: boolean
}) {
  return Object.assign(
    new Error(
      `Plugin artifact "${input.pluginId}" provider "${input.providerId}" failed ${input.operation}: ${input.message}`,
      input.cause === undefined ? undefined : { cause: input.cause },
    ),
    { retryable: input.retryable ?? false },
  )
}

const ProviderFailureDataSchema = Schema.Union([
  Schema.Struct({ retryable: Schema.Boolean }),
  Schema.Struct({ value: Schema.Struct({ retryable: Schema.Boolean }) }),
])

export function artifactProviderCallFailure(input: {
  readonly pluginId: string
  readonly providerId: string
  readonly operation: string
  readonly error: { readonly message: string; readonly data?: unknown }
}) {
  const failed = Schema.decodeUnknownOption(ProviderFailureDataSchema)(
    input.error.data,
  )
  return artifactProviderError({
    pluginId: input.pluginId,
    providerId: input.providerId,
    operation: input.operation,
    message: input.error.message,
    ...(input.error.data === undefined ? {} : { cause: input.error.data }),
    retryable: Option.exists(failed, (data) =>
      "value" in data ? data.value.retryable : data.retryable,
    ),
  })
}

function decodeProxyProviderPayload<T>(input: {
  readonly pluginId: string
  readonly providerId: string
  readonly operation: string
  readonly provider: ProviderContribution
  readonly direction: "request" | "response"
  readonly payload: unknown
}) {
  const decoded = decodeProviderProtocolPayload({
    provider: input.provider,
    operation: input.operation,
    direction: input.direction,
    payload: input.payload,
  })
  if (decoded.kind === "error") {
    return Effect.fail(
      artifactProviderError({
        pluginId: input.pluginId,
        providerId: input.providerId,
        operation: input.operation,
        message: decoded.message,
      }),
    )
  }
  return Schema.decodeUnknownEffect(Schema.Any)(decoded.value).pipe(
    Effect.map((value): T => value),
    Effect.mapError(() =>
      artifactProviderError({
        pluginId: input.pluginId,
        providerId: input.providerId,
        operation: input.operation,
        message: "Provider protocol payload decoding failed.",
      }),
    ),
  )
}

function projectRefOnlyArtifactRuntimeSource(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId?: string
}): Effect.Effect<GatewayPluginArtifactRuntimeSource, Error> {
  return Effect.succeed(input.source)
}

function baseContext(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId?: string
  readonly spaceId?: string
  readonly extra?: ArtifactServiceContext
}) {
  return {
    ...input.extra,
    pluginId: input.source.pluginId,
    personId: input.personId ?? "",
    spaceId: input.spaceId ?? "",
    serviceSettings: input.source.serviceSettings,
    userSettings: input.source.userSettings,
    config: input.source.serviceSettings,
  }
}

function capabilityCredentialProviderIds(
  capability: ProviderCapability,
): string[] {
  return Array.isArray(capability.credentialProviderIds)
    ? capability.credentialProviderIds.flatMap((providerId) => {
        const normalized = metadataString(providerId)
        return normalized ? [normalized] : []
      })
    : []
}

export function buildArtifactServiceContext(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId?: string
  readonly profiles?: ReadonlyArray<GatewayProviderAuthRecord>
  readonly additionalProviderIds?: ReadonlyArray<string>
  readonly runtimeConfig?: Readonly<UnknownRecord>
  readonly extra?: ArtifactServiceContext
}) {
  return Effect.gen(function* () {
    const debug = (phase: string) => {
      if (
        process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1" ||
        process.env.OUTER_DEBUG_CLONE_PROVIDER === "1"
      ) {
        process.stderr.write(
          `[artifact-service-context] ${input.source.pluginId}:${phase}\n`,
        )
      }
    }
    debug("platform")
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const roots = outerRuntimeRoots(path)
    const storage = yield* pluginStoragePaths({
      path,
      dataRoot: roots.dataRoot,
      personId: input.personId,
      pluginId: input.source.pluginId,
    })
    debug("storage")
    yield* fileSystem.makeDirectory(storage.serviceDataDir, {
      recursive: true,
      mode: 0o700,
    })
    yield* fileSystem.makeDirectory(storage.userDataDir, {
      recursive: true,
      mode: 0o700,
    })
    debug("storage-ready")
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    const httpCredentialProviderIds = Option.isSome(distribution)
      ? distribution.value.credentialHttpAdapters.flatMap((adapter) =>
          adapter.pluginId === input.source.pluginId &&
          adapter.artifactFingerprint === input.source.artifactFingerprint
            ? (adapter.credentialProviderIds ?? [])
            : [],
        )
      : []
    const providerIds = new Set([
      ...httpCredentialProviderIds,
      ...(input.additionalProviderIds ?? []),
      ...[
        ...providerCapabilities(
          input.source.providers,
          "model_access_provider",
        ),
      ].flatMap((provider) => {
        const providerId = metadataString(provider.providerId)
        return providerId ? [providerId] : []
      }),
      ...[
        ...providerCapabilities(input.source.providers, "model_provider"),
        ...providerCapabilities(input.source.providers, "dictation_service"),
        ...providerCapabilities(
          input.source.providers,
          "transcription_service",
        ),
        ...providerCapabilities(input.source.providers, "image_service"),
        ...providerCapabilities(input.source.providers, "classifier_service"),
      ].flatMap(capabilityCredentialProviderIds),
    ])
    const credentialProfiles =
      input.profiles === undefined && providerIds.size > 0
        ? yield* Effect.gen(function* () {
            const users = yield* Effect.serviceOption(OuterUsersRepository)
            if (Option.isNone(users)) {
              return yield* Effect.fail(
                new Error(
                  "Provider credential projection requires the Users repository.",
                ),
              )
            }
            return executionProviderAuthProfiles(
              yield* users.value.listProviderAuth(input.personId),
              providerIds,
            )
          })
        : executionProviderAuthProfiles(input.profiles ?? [], providerIds)
    debug("profiles-ready")
    const contextSource = yield* projectRefOnlyArtifactRuntimeSource({
      source: input.source,
      personId: input.personId,
      spaceId: input.spaceId,
    })
    debug("source-ready")
    const context = baseContext({
      source: contextSource,
      personId: input.personId,
      spaceId: input.spaceId,
      extra: {
        ...input.extra,
        providerIds: [...providerIds],
        credentialProfiles,
        storage,
        hostCapabilities: {
          updateUserSettings: false,
        },
      },
    })
    return input.runtimeConfig === undefined
      ? context
      : {
          ...context,
          serviceSettings: input.runtimeConfig,
          config: input.runtimeConfig,
        }
  })
}

export function serviceRuntimeScopeKey(input: ServiceRuntimeScopeInput) {
  return pluginArtifactScopeKey(input)
}

export function artifactProtocolProviderScopeKey(input: {
  readonly personId: string
  readonly spaceId: string
  readonly stableSpaceAuthority?: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly spaceId: string
  }
}) {
  return input.stableSpaceAuthority
    ? stablePluginArtifactScopeKey({
        scope: "space",
        ...input.stableSpaceAuthority,
      })
    : serviceRuntimeScopeKey({
        scope: "space",
        personId: input.personId,
        spaceId: input.spaceId,
      })
}

function serviceRuntimeScopeContext(
  scope: ServiceRuntimeScopeInput,
  context: ArtifactServiceContext | undefined,
) {
  switch (scope.scope) {
    case "gateway":
      return context ?? {}
    case "user":
      return { ...context, personId: scope.personId }
    case "space":
      return {
        ...context,
        personId: scope.personId,
        spaceId: scope.spaceId,
      }
    case "run":
      return { ...context, runId: scope.runId }
    default:
      return {}
  }
}

export function closeServiceRuntimeScope(input: {
  readonly scope: ServiceRuntimeScopeInput
  readonly preserveLeases?: boolean
}) {
  return Effect.gen(function* () {
    const hostOption = yield* Effect.serviceOption(PluginArtifactHost)
    if (Option.isNone(hostOption)) return
    yield* hostOption.value.closeScope({
      scopeKey: serviceRuntimeScopeKey(input.scope),
      preserveLeases: input.preserveLeases,
    })
  })
}

export function resolveProviderRuntimeTarget(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly scope: ServiceRuntimeScopeInput
  readonly target: ProviderRuntimeTarget
  readonly context?: ArtifactServiceContext
}) {
  return Effect.gen(function* () {
    const host = yield* PluginArtifactHost
    return yield* host.resolveProvider({
      source: input.source,
      scopeKey: serviceRuntimeScopeKey(input.scope),
      target: input.target,
      context: serviceRuntimeScopeContext(input.scope, input.context),
    })
  })
}

export function activateServiceRuntime(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly scope: ServiceRuntimeScopeInput
  readonly activationEvent: string
  readonly context?: ArtifactServiceContext
}) {
  return Effect.gen(function* () {
    const host = yield* PluginArtifactHost
    return yield* host.activate({
      source: input.source,
      scopeKey: serviceRuntimeScopeKey(input.scope),
      activationEvent: input.activationEvent,
      context: serviceRuntimeScopeContext(input.scope, input.context),
    })
  })
}

export function callProviderOperation<R = never>(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly scope: ServiceRuntimeScopeInput
  readonly target: ProviderRuntimeTarget
  readonly operation: string
  readonly serviceInput?: unknown
  readonly context?: ArtifactServiceContext
  readonly hostCallHandler?: PluginArtifactScopedHostCallHandler<R>
  readonly executionBoundary?: PluginArtifactProviderExecutionBoundary
}) {
  return Effect.gen(function* () {
    const host = yield* PluginArtifactHost
    return yield* host.callProviderOperation({
      source: input.source,
      scopeKey: serviceRuntimeScopeKey(input.scope),
      target: input.target,
      operation: input.operation,
      serviceInput: input.serviceInput,
      context: serviceRuntimeScopeContext(input.scope, input.context),
      hostCallHandler: input.hostCallHandler,
      executionBoundary: input.executionBoundary,
    })
  })
}

export function callProviderLifecycle(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly scope: ServiceRuntimeScopeInput
  readonly target: ProviderRuntimeTarget
  readonly operation: string
  readonly serviceInput?: unknown
  readonly context?: ArtifactServiceContext
}) {
  return Effect.gen(function* () {
    const requestDecode = decodePluginRuntimeLifecyclePayload({
      operation: input.operation,
      direction: "request",
      payload: input.serviceInput,
    })
    if (requestDecode.kind === "error") {
      return yield* Effect.fail(
        artifactProviderError({
          pluginId: input.source.pluginId,
          providerId: input.target.providerId,
          operation: input.operation,
          message: requestDecode.message,
        }),
      )
    }

    const host = yield* PluginArtifactHost
    if (!host.callProviderLifecycle) {
      return yield* Effect.fail(
        artifactProviderError({
          pluginId: input.source.pluginId,
          providerId: input.target.providerId,
          operation: input.operation,
          message:
            "Plugin artifact host does not expose a lifecycle provider seam.",
        }),
      )
    }

    const response = yield* host.callProviderLifecycle({
      source: input.source,
      scopeKey: serviceRuntimeScopeKey(input.scope),
      target: input.target,
      operation: input.operation,
      serviceInput: requestDecode.value,
      context: serviceRuntimeScopeContext(input.scope, input.context),
    })
    if (!response.ok) return response

    const responseDecode = decodePluginRuntimeLifecyclePayload({
      operation: input.operation,
      direction: "response",
      payload: response.result,
    })
    if (responseDecode.kind === "error") {
      return yield* Effect.fail(
        artifactProviderError({
          pluginId: input.source.pluginId,
          providerId: input.target.providerId,
          operation: input.operation,
          message: responseDecode.message,
        }),
      )
    }
    return { ...response, result: responseDecode.value }
  })
}

type ArtifactProviderCallInput<R = never> = {
  readonly host: PluginArtifactHostApi
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly scopeKey: string
  readonly kind:
    | "providerAuth"
    | "credentialProviderRegistry"
    | "modelProvider"
    | "workspace"
    | "transcription"
    | "image"
    | "classifier"
    | "passwordSource"
    | "processor"
    | "evidenceSearchProvider"
    | "managedApp"
    | "managedMcp"
    | "provider"
  readonly providerId: string
  readonly operation: string
  readonly serviceInput?: unknown
  readonly context?: ArtifactServiceContext
  readonly runtimeLogger: PluginRuntimeLoggerApi
  readonly hostCallHandler?: PluginArtifactScopedHostCallHandler<R>
  readonly executionBoundary?: PluginArtifactProviderExecutionBoundary
  readonly responseDeadlineAtMs?: number
}

function prepareArtifactProviderCall<R>(input: ArtifactProviderCallInput<R>) {
  return Effect.gen(function* () {
    const provider = matchingProviderContribution(input.source, {
      kind: input.kind,
      providerId: input.providerId,
    })
    if (!provider) {
      return yield* Effect.fail(
        artifactProviderError({
          pluginId: input.source.pluginId,
          providerId: input.providerId,
          operation: input.operation,
          message: `Plugin artifact "${input.source.pluginId}" does not declare ${input.kind} provider "${input.providerId}".`,
        }),
      )
    }
    const serviceInput = yield* decodeProxyProviderPayload({
      pluginId: input.source.pluginId,
      providerId: input.providerId,
      operation: input.operation,
      provider,
      direction: "request",
      payload: input.serviceInput,
    })
    const context = contextForServiceContribution({
      context: input.context,
      service: provider,
      serviceId: input.providerId,
      providerId: input.providerId,
    })
    return { provider, serviceInput, context }
  })
}

function executeArtifactProviderCall<T, R>(
  input: ArtifactProviderCallInput<R>,
  prepared: Effect.Success<ReturnType<typeof prepareArtifactProviderCall<R>>>,
) {
  return Effect.gen(function* () {
    const debug = (phase: string) => {
      if (process.env.OUTER_DEBUG_CLONE_PROVIDER === "1") {
        process.stderr.write(
          `[artifact-provider-proxy] ${input.providerId}:${input.operation}:${phase}\n`,
        )
      }
    }
    const startedAt = yield* Clock.currentTimeMillis
    const target = `${input.kind}:${input.providerId}`
    const { provider, serviceInput, context } = prepared
    debug("host-call")
    const providerCall = {
      source: input.source,
      scopeKey: input.scopeKey,
      target: { kind: input.kind, providerId: input.providerId },
      operation: input.operation,
      serviceInput,
      context,
    }
    const providerCallWithOptions = {
      ...providerCall,
      hostCallHandler: input.hostCallHandler,
      executionBoundary: input.executionBoundary,
      responseDeadlineAtMs: input.responseDeadlineAtMs,
    }
    const response = yield* input.host
      .callProviderOperation(providerCallWithOptions)
      .pipe(
        Effect.tapError((error) =>
          Effect.gen(function* () {
            const durationMs = (yield* Clock.currentTimeMillis) - startedAt
            yield* input.runtimeLogger.error({
              phase: "provider.call.fail",
              pluginKey: input.source.pluginKey ?? input.source.pluginId,
              pluginId: input.source.pluginId,
              scopeKey: input.scopeKey,
              target,
              operation: input.operation,
              durationMs,
              errorMessage:
                error instanceof Error ? error.message : String(error),
            })
          }),
        ),
      )
    debug("host-response")
    if (!response.ok) {
      debug(`host-error:${response.error.code}:${response.error.message}`)
    }
    const durationMs = (yield* Clock.currentTimeMillis) - startedAt
    if (!response.ok) {
      yield* input.runtimeLogger.error({
        phase: "provider.call.fail",
        pluginKey: input.source.pluginKey ?? input.source.pluginId,
        pluginId: input.source.pluginId,
        scopeKey: input.scopeKey,
        target,
        operation: input.operation,
        durationMs,
        errorCode: response.error.code,
        errorMessage: response.error.message,
      })
    }
    debug("decode")
    if (!response.ok) {
      return yield* Effect.fail(
        artifactProviderCallFailure({
          pluginId: input.source.pluginId,
          providerId: input.providerId,
          operation: input.operation,
          error: response.error,
        }),
      )
    }
    const result = yield* decodeProxyProviderPayload<T>({
      pluginId: input.source.pluginId,
      providerId: input.providerId,
      operation: input.operation,
      provider,
      direction: "response",
      payload: response.result,
    })
    debug("done")
    return result
  })
}

function callArtifactProvider<T, R = never>(
  input: ArtifactProviderCallInput<R>,
) {
  return prepareArtifactProviderCall(input).pipe(
    Effect.flatMap((prepared) =>
      executeArtifactProviderCall<T, R>(input, prepared),
    ),
  )
}

export type ArtifactProtocolProviderCallInput = {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId: string
  readonly providerId: string
  readonly operation: string
  readonly serviceInput: unknown
  readonly profiles?: ReadonlyArray<GatewayProviderAuthRecord>
  readonly additionalProviderIds?: ReadonlyArray<string>
  readonly runtimeConfig?: Readonly<UnknownRecord>
  readonly executionBoundary?: PluginArtifactProviderExecutionBoundary
  readonly stableSpaceAuthority?: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly spaceId: string
  }
}

export function callArtifactProtocolProvider<T>(
  input: ArtifactProtocolProviderCallInput,
) {
  return Effect.gen(function* () {
    const debug = (phase: string) => {
      if (
        process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1" ||
        process.env.OUTER_DEBUG_CLONE_PROVIDER === "1"
      ) {
        process.stderr.write(
          `[artifact-protocol-provider] ${input.providerId}:${input.operation}:${phase}\n`,
        )
      }
    }
    debug("services")
    const host = yield* PluginArtifactHost
    debug("host")
    const runtimeLogger = yield* PluginRuntimeLogger
    debug("logger")
    debug("context")
    const context = yield* buildArtifactServiceContext({
      source: input.source,
      personId: input.personId,
      spaceId: input.spaceId,
      profiles: input.profiles,
      additionalProviderIds: input.additionalProviderIds,
      runtimeConfig: input.runtimeConfig,
    })
    debug("call")
    return yield* callArtifactProvider<T>({
      host,
      source: input.source,
      scopeKey: artifactProtocolProviderScopeKey(input),
      kind: "provider",
      providerId: input.providerId,
      operation: input.operation,
      serviceInput: input.serviceInput,
      context,
      runtimeLogger,
      ...(input.executionBoundary
        ? { executionBoundary: input.executionBoundary }
        : {}),
    })
  })
}

function streamArtifactProvider(input: {
  readonly host: PluginArtifactHostApi
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly scopeKey: string
  readonly kind:
    | "workspace"
    | "modelProvider"
    | "transcription"
    | "image"
    | "classifier"
  readonly providerId: string
  readonly operation: string
  readonly serviceInput?: unknown
  readonly executionBoundary?: PluginArtifactProviderExecutionBoundary
  readonly context?: ArtifactServiceContext
  readonly runtimeLogger: PluginRuntimeLoggerApi
}) {
  return Effect.gen(function* () {
    const target = `${input.kind}:${input.providerId}`
    return yield* input.host
      .openProviderStream({
        source: input.source,
        scopeKey: input.scopeKey,
        target: { kind: input.kind, providerId: input.providerId },
        operation: input.operation,
        serviceInput: input.serviceInput,
        context: input.context,
        executionBoundary: input.executionBoundary,
      })
      .pipe(
        Effect.tapError((error) =>
          input.runtimeLogger.error({
            phase: "provider.stream.error",
            pluginKey: input.source.pluginKey ?? input.source.pluginId,
            pluginId: input.source.pluginId,
            scopeKey: input.scopeKey,
            target,
            operation: input.operation,
            errorMessage:
              error instanceof Error ? error.message : String(error),
          }),
        ),
      )
  })
}

function recordField(value: unknown): UnknownRecord | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(UnknownRecordSchema)(value),
  )
}

function stringField(value: UnknownRecord, field: string) {
  const next = value[field]
  return Predicate.isString(next) && next.trim() ? next.trim() : null
}

function providerStorageNeeds(
  value: unknown,
): ReadonlyArray<ProviderStorageNeed> {
  const decoded = Schema.decodeUnknownOption(ProviderStorageNeedsSchema)(value)
  return Option.isSome(decoded) ? decoded.value : []
}

function protocolBackedContribution(service: ProviderContribution) {
  return recordField(service.protocol) !== null
}

function providerStorageServiceId(input: {
  readonly service: ProviderContribution
  readonly fallback: string
}) {
  return stringField(input.service, "serviceId") ?? input.fallback
}

function contextForServiceContribution(input: {
  readonly context?: ArtifactServiceContext
  readonly service: ProviderContribution
  readonly serviceId: string
  readonly providerId: string
}) {
  const context = input.context ?? {}
  const needs = providerStorageNeeds(input.service.storage)
  if (
    (!protocolBackedContribution(input.service) ||
      input.service.localEngine === true) &&
    needs.length === 0
  ) {
    return context
  }
  const rest = Object.fromEntries(
    Object.entries(context).filter(
      ([key]) => key !== "storage" && key !== "providerStorage",
    ),
  )
  if (needs.length === 0) return rest
  return {
    ...rest,
    providerStorage: {
      providerId: input.providerId,
      serviceId: providerStorageServiceId({
        service: input.service,
        fallback: input.serviceId,
      }),
      needs,
    },
  }
}

export function placeSemanticsFromContribution(
  source: GatewayPluginArtifactRuntimeSource,
  providerId: string,
): EnvironmentStaticSemantics {
  const contribution =
    providerCapabilityDeclarations(source.providers, "workspace_provider").find(
      (provider) => {
        const id =
          stringField(provider, "providerId") ?? stringField(provider, "id")
        return id === providerId
      },
    ) ?? {}
  const declared = recordField(contribution.placeSemantics)
  const runtimeTarget = recordField(contribution.runtimeTarget)
  const executionFileUrlMode = stringField(
    declared ?? {},
    "executionFileUrlMode",
  )
  const transportAttachmentPath = stringField(
    declared ?? {},
    "transportAttachmentPath",
  )
  const implicitExternalApprovalMounts = stringField(
    declared ?? {},
    "implicitExternalApprovalMounts",
  )
  return {
    runtimeTarget,
    executionFileUrlMode:
      executionFileUrlMode === "passthrough" ||
      executionFileUrlMode === "gateway_file_route"
        ? executionFileUrlMode
        : "gateway_file_route",
    transportAttachmentPath:
      transportAttachmentPath === "canonical" ||
      transportAttachmentPath === "host"
        ? transportAttachmentPath
        : "host",
    requiresActiveRunMountContext:
      typeof declared?.requiresActiveRunMountContext === "boolean"
        ? declared.requiresActiveRunMountContext
        : false,
    implicitExternalApprovalMounts:
      implicitExternalApprovalMounts === "none" ||
      implicitExternalApprovalMounts === "working_directory"
        ? implicitExternalApprovalMounts
        : "working_directory",
  }
}

export async function resolveSandboxStreamRpcResult<T>(input: {
  readonly hostRpcResult: T | undefined
  readonly onUnhandled?: () => T | Promise<T>
}): Promise<T | undefined> {
  if (input.hostRpcResult !== undefined) {
    return input.hostRpcResult
  }
  return await input.onUnhandled?.()
}

export function artifactProviderDefinition(input: {
  readonly source: ArtifactProxySource
  readonly providerId: string
}) {
  const source = normalizeArtifactSource(input.source)
  return (
    providerCapabilities(source.providers, "model_access_provider").find(
      (provider) =>
        provider.id === input.providerId ||
        provider.providerId === input.providerId,
    ) ?? null
  )
}

type ArtifactServiceModelEgressBinding = {
  readonly session: AuthorizedModelEgressSession
  readonly binding: ModelEgressAttemptBinding
  readonly route: ModelEgressServiceRoute["routeRef"]
}

function modelEgressServiceRouteFor(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly kind: "transcription" | "image" | "classifier"
  readonly providerId: string
  readonly operation: string
}) {
  const provider = matchingProviderContribution(input.source, {
    kind: input.kind,
    providerId: input.providerId,
  })
  if (!provider) {
    return Effect.fail(
      artifactProviderError({
        pluginId: input.source.pluginId,
        providerId: input.providerId,
        operation: input.operation,
        message: "The selected provider contribution is unavailable.",
      }),
    )
  }
  return decodeModelEgressServiceRoute(provider.modelEgress).pipe(
    Effect.mapError((cause) =>
      artifactProviderError({
        pluginId: input.source.pluginId,
        providerId: input.providerId,
        operation: input.operation,
        message: `The provider does not declare a valid host-authorized model egress route: ${messageFromUnknown(cause)}`,
      }),
    ),
    Effect.flatMap((route) => {
      const expectedOperation =
        input.kind === "classifier" ? "classification" : input.kind
      return route.operation === expectedOperation ||
        (input.kind === "classifier" && route.operation === "completion")
        ? Effect.succeed(route)
        : Effect.fail(
            artifactProviderError({
              pluginId: input.source.pluginId,
              providerId: input.providerId,
              operation: input.operation,
              message: `The provider route grants ${route.operation}, not ${expectedOperation}.`,
            }),
          )
    }),
  )
}

function artifactServiceModelEgressBinding(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId: string
  readonly kind: "transcription" | "image" | "classifier"
  readonly providerId: string
  readonly operation: string
  readonly modelId?: string | undefined
  readonly users: OuterUsersRepositoryApi
  readonly resourceMeter?: ResourceMeterServiceApi
  readonly authorizedModelEgress: AuthorizedModelEgressServiceApi
}) {
  return Effect.gen(function* () {
    const route = yield* modelEgressServiceRouteFor(input)
    if (!input.resourceMeter) {
      return yield* Effect.fail(
        artifactProviderError({
          pluginId: input.source.pluginId,
          providerId: input.providerId,
          operation: input.operation,
          message:
            "Hosted model operations require durable evidence and physical-attempt accounting before provider egress can open.",
        }),
      )
    }
    const operationId = `kernel-model-service:${input.kind}:${input.providerId}:${crypto.randomUUID()}`
    const caller = {
      kind: "runtime_model_operation" as const,
      executorClass: "witnessed" as const,
      personId: input.personId,
      spaceId: input.spaceId,
      operationId,
    }
    const binding: ModelEgressAttemptBinding = {
      schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
      caller,
      semanticRequestId: `${operationId}:semantic`,
      purpose: route.purpose,
      operation: route.operation,
    }
    return {
      binding,
      route: route.routeRef,
      session: input.authorizedModelEgress.open({
        caller,
        modelId: input.modelId ?? route.modelId,
        selectedRoute: route.routeRef,
        purpose: route.purpose,
        operation: route.operation,
        initialSemanticRequestId: binding.semanticRequestId,
        serviceRoute: route,
        requireDurableSettlement: true,
        resourceMeter: input.resourceMeter,
      }),
    } satisfies ArtifactServiceModelEgressBinding
  })
}

function callArtifactProviderThroughModelEgress<T>(input: {
  readonly host: PluginArtifactHostApi
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly scopeKey: string
  readonly kind: "transcription" | "image" | "classifier"
  readonly providerId: string
  readonly operation: string
  readonly serviceInput?: unknown
  readonly executionBoundary: PluginArtifactProviderExecutionBoundary
  readonly context: ArtifactServiceContext
  readonly runtimeLogger: PluginRuntimeLoggerApi
  readonly egress: ArtifactServiceModelEgressBinding
}) {
  return Effect.gen(function* () {
    const provider = matchingProviderContribution(input.source, {
      kind: input.kind,
      providerId: input.providerId,
    })
    if (!provider) {
      return yield* Effect.fail(
        artifactProviderError({
          pluginId: input.source.pluginId,
          providerId: input.providerId,
          operation: input.operation,
          message: "The selected provider contribution is unavailable.",
        }),
      )
    }
    const serviceInput = yield* decodeProxyProviderPayload({
      pluginId: input.source.pluginId,
      providerId: input.providerId,
      operation: input.operation,
      provider,
      direction: "request",
      payload: input.serviceInput,
    })
    const providerScope = yield* Effect.acquireRelease(
      Scope.make(),
      (scope, exit) => Scope.close(scope, exit),
    )
    let prepared = false
    const context = {
      ...input.context,
      modelTransportEnabled: true,
      modelTransportRoute: input.egress.route,
      modelEgressBinding: input.egress.binding,
    }
    const rpcFibers = new Set<Fiber.Fiber<void, Error | RunnerError>>()
    let completed = false
    let completionValue: unknown
    let settled = false

    const awaitRpcRoots = () =>
      Effect.forEach(rpcFibers, Fiber.join, {
        concurrency: "unbounded",
        discard: true,
      }).pipe(
        Effect.mapError((cause) =>
          artifactProviderError({
            pluginId: input.source.pluginId,
            providerId: input.providerId,
            operation: input.operation,
            message: `Model transport RPC settlement failed: ${messageFromUnknown(cause)}`,
            cause,
          }),
        ),
      )
    const settle = () =>
      settled
        ? Effect.void
        : input.egress.session.settle().pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                settled = true
              }),
            ),
            Effect.asVoid,
          )

    const finalizeSession = Effect.gen(function* () {
      yield* Effect.forEach(rpcFibers, Fiber.interrupt, { discard: true })
      yield* input.egress.session.closeAll()
      if (prepared && !settled) yield* settle()
    }).pipe(
      Effect.tapCause((cause) =>
        Effect.logError("Hosted model egress finalization failed", cause),
      ),
      Effect.orDie,
    )
    yield* Effect.addFinalizer(() => finalizeSession)
    const preparation = yield* input.egress.session.prepare().pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          prepared = true
        }),
      ),
      Effect.mapError((cause) =>
        artifactProviderError({
          pluginId: input.source.pluginId,
          providerId: input.providerId,
          operation: input.operation,
          message: `Model egress preparation failed: ${messageFromUnknown(cause)}`,
          cause,
          retryable:
            Option.getOrNull(
              Schema.decodeUnknownOption(
                Schema.Struct({
                  retryable: Schema.optional(Schema.Boolean),
                }),
              )(cause),
            )?.retryable === true,
        }),
      ),
      Effect.forkScoped,
    )
    const awaitPreparation = () => Fiber.join(preparation)
    const opened = yield* Effect.acquireRelease(
      streamArtifactProvider({
        host: input.host,
        source: input.source,
        scopeKey: input.scopeKey,
        kind: input.kind,
        providerId: input.providerId,
        operation: input.operation,
        serviceInput,
        executionBoundary: input.executionBoundary,
        context,
        runtimeLogger: input.runtimeLogger,
      }),
      (opened) =>
        input.host
          .closeProviderStream({
            source: input.source,
            scopeKey: input.scopeKey,
            streamId: opened.streamId,
            context,
          })
          .pipe(Effect.orDie),
      { interruptible: true },
    ).pipe(Scope.provide(providerScope))

    const replyToTransportRpc = (payload: UnknownRecord) => {
      const rpcId = stringField(payload, "rpcId")
      const method = stringField(payload, "method")
      const rpcPayload = recordField(payload.payload) ?? {}
      const {
        transportRequestId: transportRequestIdValue,
        ...operationPayload
      } = rpcPayload
      const transportRequestId = Schema.decodeUnknownOption(Schema.String)(
        transportRequestIdValue,
      ).pipe(Option.getOrUndefined)
      if (!rpcId || !method || !input.egress.session.handles(method)) {
        return Effect.void
      }
      return Effect.gen(function* () {
        const taskTree = yield* awaitPreparation()
          .pipe(
            Effect.andThen(
              decodeArtifactModelTransportRpcRequest({
                method,
                payload: operationPayload,
              }),
            ),
            Effect.flatMap((request) =>
              input.egress.session.handleOperation(
                request.method,
                request.payload,
                {
                  emit: (event) =>
                    transportRequestId
                      ? input.host
                          .sendStreamInput({
                            source: input.source,
                            scopeKey: input.scopeKey,
                            streamId: opened.streamId,
                            serviceInput: {
                              type: "modelTransportEvent",
                              transportRequestId,
                              event,
                            },
                            context,
                          })
                          .pipe(
                            Effect.asVoid,
                            Effect.mapError((cause) =>
                              runnerErrorFromUnknown(cause),
                            ),
                          )
                      : Effect.void,
                },
              ),
            ),
            Effect.flatMap((result) =>
              input.host.sendStreamRpcResult({
                source: input.source,
                scopeKey: input.scopeKey,
                streamId: opened.streamId,
                rpcId,
                ok: true,
                result,
                context,
              }),
            ),
            Effect.catch((cause) =>
              input.host.sendStreamRpcResult({
                source: input.source,
                scopeKey: input.scopeKey,
                streamId: opened.streamId,
                rpcId,
                ok: false,
                error: {
                  code: "MODEL_EGRESS_RPC_FAILED",
                  message: messageFromUnknown(cause),
                },
                context,
              }),
            ),
            Effect.asVoid,
          )
          .pipe(Effect.forkChild)
        rpcFibers.add(taskTree)
      })
    }

    return yield* opened.frames.pipe(
      Stream.runForEach((frame) =>
        Effect.gen(function* () {
          const payload = recordField(frame.payload)
          if (payload?.type === "rpcRequest") {
            yield* replyToTransportRpc(payload)
            return
          }
          if (frame.event === "error") {
            yield* Effect.fail(
              artifactProviderError({
                pluginId: input.source.pluginId,
                providerId: input.providerId,
                operation: input.operation,
                message: frame.error?.message ?? "Provider stream failed.",
              }),
            )
            return
          }
          if (frame.event === "complete") {
            completionValue = payload?.value
            completed = true
          }
        }),
      ),
      Effect.andThen(awaitRpcRoots()),
      Effect.andThen(
        Effect.suspend(() =>
          completed
            ? Effect.void
            : Effect.fail(
                artifactProviderError({
                  pluginId: input.source.pluginId,
                  providerId: input.providerId,
                  operation: input.operation,
                  message: "Provider stream ended without a completion frame.",
                }),
              ),
        ),
      ),
      Effect.andThen(awaitPreparation()),
      Effect.andThen(settle()),
      Effect.flatMap(() =>
        decodeProxyProviderPayload<T>({
          pluginId: input.source.pluginId,
          providerId: input.providerId,
          operation: input.operation,
          provider,
          direction: "response",
          payload: completionValue,
        }),
      ),
    )
  }).pipe(Effect.scoped)
}

const LOCAL_ENGINE_RUNTIME_PACK_OPERATIONS = [
  "describe",
  "openSession",
  "writeSession",
  "pollSession",
  "signalSession",
  "closeSession",
] as const

export function artifactTranscriptionRuntime(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId: string
  readonly transcriptionServiceId: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const host = yield* PluginArtifactHost
    const runtimeLogger = yield* PluginRuntimeLogger
    const users = yield* OuterUsersRepository
    const resourceMeter = yield* Effect.serviceOption(ResourceMeterService)
    const authorizedModelEgress = yield* AuthorizedModelEgressService
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const context = yield* buildArtifactServiceContext({
      source: input.source,
      personId: input.personId,
      spaceId: input.spaceId,
    })
    const localEngine =
      matchingProviderContribution(input.source, {
        kind: "transcription",
        providerId: input.transcriptionServiceId,
      })?.localEngine === true
    return RuntimeTranscriptionService.of({
      transcribeFile: (serviceInput) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const audioPath = yield* fileSystem.realPath(serviceInput.path)
            const audioStat = yield* fileSystem.stat(audioPath)
            if (audioStat.type !== "File") {
              return yield* Effect.fail(
                new Error("Transcription input must be a regular file."),
              )
            }
            if (localEngine)
              return yield* callArtifactProvider<RuntimeTranscriptionResult>({
                host,
                source: input.source,
                scopeKey,
                kind: "transcription",
                providerId: input.transcriptionServiceId,
                operation: "transcribeFile",
                serviceInput: { ...serviceInput, path: audioPath },
                executionBoundary: {
                  kind: "granted_host_calls",
                  grantRef: `local-transcription:${input.transcriptionServiceId}`,
                  allowedHostCalls: LOCAL_ENGINE_RUNTIME_PACK_OPERATIONS.map(
                    (operation) => ({
                      capability: "host.runtime-pack",
                      operation,
                    }),
                  ),
                  allowedReadPaths: [audioPath],
                  directNetwork: "allow",
                },
                context,
                runtimeLogger,
              })
            const egress = yield* artifactServiceModelEgressBinding({
              source: input.source,
              personId: input.personId,
              spaceId: input.spaceId,
              kind: "transcription",
              providerId: input.transcriptionServiceId,
              operation: "transcribeFile",
              modelId: serviceInput.model,
              users,
              resourceMeter: Option.getOrUndefined(resourceMeter),
              authorizedModelEgress,
            })
            return yield* callArtifactProviderThroughModelEgress<RuntimeTranscriptionResult>(
              {
                host,
                source: input.source,
                scopeKey,
                kind: "transcription",
                providerId: input.transcriptionServiceId,
                operation: "transcribeFile",
                serviceInput: { ...serviceInput, path: audioPath },
                executionBoundary: {
                  kind: "granted_host_calls",
                  grantRef: egress.binding.semanticRequestId,
                  allowedHostCalls: [],
                  allowedReadPaths: [audioPath],
                },
                context,
                runtimeLogger,
                egress,
              },
            )
          }),
        ),
    })
  })
}

export function artifactImageRuntime(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId: string
  readonly imageServiceId: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const host = yield* PluginArtifactHost
    const runtimeLogger = yield* PluginRuntimeLogger
    const users = yield* OuterUsersRepository
    const resourceMeter = yield* Effect.serviceOption(ResourceMeterService)
    const authorizedModelEgress = yield* AuthorizedModelEgressService
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const context = yield* buildArtifactServiceContext({
      source: input.source,
      personId: input.personId,
      spaceId: input.spaceId,
    })
    return RuntimeImageService.of({
      makeImage: (serviceInput) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const outputDirectory = yield* fileSystem.realPath(
              serviceInput.outputDirectory,
            )
            if ((yield* fileSystem.stat(outputDirectory)).type !== "Directory")
              return yield* Effect.fail(
                new Error("An image's output must be a directory."),
              )
            const references = yield* Effect.forEach(
              serviceInput.references ?? [],
              (reference) =>
                Effect.gen(function* () {
                  const path = yield* fileSystem.realPath(reference.path)
                  if ((yield* fileSystem.stat(path)).type !== "File")
                    return yield* Effect.fail(
                      new Error("A reference image must be a regular file."),
                    )
                  return { ...reference, path }
                }),
            )
            const egress = yield* artifactServiceModelEgressBinding({
              source: input.source,
              personId: input.personId,
              spaceId: input.spaceId,
              kind: "image",
              providerId: input.imageServiceId,
              operation: "makeImage",
              modelId: serviceInput.model,
              users,
              resourceMeter: Option.getOrUndefined(resourceMeter),
              authorizedModelEgress,
            })
            return yield* callArtifactProviderThroughModelEgress<RuntimeImageResult>(
              {
                host,
                source: input.source,
                scopeKey,
                kind: "image",
                providerId: input.imageServiceId,
                operation: "makeImage",
                serviceInput: {
                  ...serviceInput,
                  outputDirectory,
                  references,
                },
                executionBoundary: {
                  kind: "granted_host_calls",
                  grantRef: egress.binding.semanticRequestId,
                  allowedHostCalls: [],
                  allowedReadPaths: [
                    ...references.map((reference) => reference.path),
                    outputDirectory,
                  ],
                  allowedWritePaths: [outputDirectory],
                },
                context,
                runtimeLogger,
                egress,
              },
            )
          }),
        ),
    })
  })
}

export function artifactClassifierRuntime(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId: string
  readonly classifierServiceId: string
}) {
  return Effect.gen(function* () {
    const host = yield* PluginArtifactHost
    const runtimeLogger = yield* PluginRuntimeLogger
    const users = yield* OuterUsersRepository
    const resourceMeter = yield* Effect.serviceOption(ResourceMeterService)
    const authorizedModelEgress = yield* AuthorizedModelEgressService
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const context = yield* buildArtifactServiceContext({
      source: input.source,
      personId: input.personId,
      spaceId: input.spaceId,
    })
    const provider = matchingProviderContribution(input.source, {
      kind: "classifier",
      providerId: input.classifierServiceId,
    })
    const usesEgress =
      provider !== undefined && provider.modelEgress !== undefined
    return RuntimeClassifierService.of({
      score: (serviceInput) =>
        Effect.runPromise(
          Effect.gen(function* () {
            if (!usesEgress) {
              return yield* callArtifactProvider<RuntimeClassifyResult>({
                host,
                source: input.source,
                scopeKey,
                kind: "classifier",
                providerId: input.classifierServiceId,
                operation: "score",
                serviceInput,
                context,
                runtimeLogger,
              })
            }
            const egress = yield* artifactServiceModelEgressBinding({
              source: input.source,
              personId: input.personId,
              spaceId: input.spaceId,
              kind: "classifier",
              providerId: input.classifierServiceId,
              operation: "score",
              modelId: serviceInput.model,
              users,
              resourceMeter: Option.getOrUndefined(resourceMeter),
              authorizedModelEgress,
            })
            return yield* callArtifactProviderThroughModelEgress<RuntimeClassifyResult>(
              {
                host,
                source: input.source,
                scopeKey,
                kind: "classifier",
                providerId: input.classifierServiceId,
                operation: "score",
                serviceInput,
                executionBoundary: {
                  kind: "granted_host_calls",
                  grantRef: egress.binding.semanticRequestId,
                  allowedHostCalls: [],
                  allowedReadPaths: [],
                  allowedWritePaths: [],
                },
                context,
                runtimeLogger,
                egress,
              },
            )
          }),
        ),
    })
  })
}

export function artifactPasswordSourceRuntime(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId: string
  readonly passwordSourceId: string
}) {
  return Effect.gen(function* () {
    const host = yield* PluginArtifactHost
    const runtimeLogger = yield* PluginRuntimeLogger
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const context = yield* buildArtifactServiceContext({
      source: input.source,
      personId: input.personId,
      spaceId: input.spaceId,
    })
    const invoke = <A>(
      operation: string,
      serviceInput:
        | RuntimePasswordSourceStatusInput
        | RuntimePasswordSourceListInput
        | RuntimePasswordSourceOpenInput
        | RuntimePasswordSourceSaveInput,
    ) =>
      callArtifactProvider<A>({
        host,
        source: input.source,
        scopeKey,
        kind: "passwordSource",
        providerId: input.passwordSourceId,
        operation,
        serviceInput,
        executionBoundary: "declared",
        context,
        runtimeLogger,
      })
    return RuntimePasswordSourceService.of({
      status: (serviceInput) =>
        Effect.runPromise(
          invoke<RuntimePasswordSourceStatusResult>("status", serviceInput),
        ),
      list: (serviceInput) =>
        Effect.runPromise(
          invoke<RuntimePasswordSourceListResult>("list", serviceInput),
        ),
      open: (serviceInput) =>
        Effect.runPromise(
          invoke<RuntimePasswordSourceOpenResult>("open", serviceInput),
        ),
      save: (serviceInput) =>
        Effect.runPromise(
          invoke<RuntimePasswordSourceSaveResult>("save", serviceInput),
        ),
    })
  })
}

function modelProviderProxyError(input: {
  readonly error: unknown
  readonly request: ModelRequest
  readonly providerId: string
  readonly operation: string
  readonly kind?: ModelProtocolError["kind"]
  readonly causeCode?: string
  readonly retryable?: boolean
}) {
  const protocolError = Schema.decodeUnknownOption(ModelProtocolErrorSchema)(
    input.error,
  )
  if (Option.isSome(protocolError)) return protocolError.value
  const errorDetails = Schema.decodeUnknownOption(
    Schema.Struct({
      retryable: Schema.optional(Schema.Boolean),
      code: Schema.optional(Schema.String),
    }),
  )(input.error)
  const message = messageFromUnknown(input.error)
  const retryable =
    input.retryable ??
    (Option.isSome(errorDetails) && errorDetails.value.retryable === true)
  const causeCode =
    input.causeCode ??
    (Option.isSome(errorDetails) ? errorDetails.value.code : undefined)
  return modelProtocolError({
    kind: input.kind ?? "transport",
    message: message.trim()
      ? message
      : `Model provider operation ${input.operation} failed.`,
    retryable,
    providerId: input.providerId,
    modelId: input.request.model.modelId,
    metadata: {
      operation: input.operation,
      ...(causeCode ? { causeCode } : {}),
    },
  })
}

function modelTurnEventFromStreamFrame(input: {
  readonly frame: PluginArtifactHostStreamFrame
  readonly providerId: string
  readonly request: ModelRequest
}) {
  if (input.frame.event === "error") {
    return Effect.fail(
      modelProviderProxyError({
        error: input.frame.error ?? "Model provider stream failed.",
        request: input.request,
        providerId: input.providerId,
        operation: "stream",
      }),
    )
  }
  if (input.frame.event === "complete") {
    return Effect.succeed(null)
  }
  return Schema.decodeUnknownEffect(ModelTurnEventSchema)(
    input.frame.payload,
  ).pipe(
    Effect.map((event) => event),
    Effect.mapError((error) =>
      modelProviderProxyError({
        error,
        request: input.request,
        providerId: input.providerId,
        operation: "stream",
      }),
    ),
  )
}

export type ArtifactModelEgressSessionBinding = {
  readonly session: AuthorizedModelEgressSession
  readonly binding: ModelEgressAttemptBinding
  readonly route: {
    readonly accessProviderId: string
    readonly routeId: string
  }
}

function modelResponseWithEgressSettlement(input: {
  readonly response: ModelResponse
  readonly settlement: ModelEgressSettlement
}) {
  return {
    ...input.response,
    providerMetadata: {
      ...input.response.providerMetadata,
      modelEgress: input.settlement,
      usageAuthority: "host_observed",
    },
  } satisfies ModelResponse
}

function artifactModelProviderStream(input: {
  readonly host: PluginArtifactHostApi
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly scopeKey: string
  readonly providerId: string
  readonly serviceInput: ModelRequest
  readonly context: ArtifactServiceContext
  readonly runtimeLogger: PluginRuntimeLoggerApi
  readonly egress: ArtifactModelEgressSessionBinding
}) {
  return Stream.unwrap(
    Effect.gen(function* () {
      const providerScope = yield* Effect.acquireRelease(
        Scope.make(),
        (scope, exit) => Scope.close(scope, exit),
      )
      let prepared = false
      let terminalEvent: Extract<
        ModelTurnEvent,
        { readonly kind: "completed" | "error" }
      > | null = null
      let settled = false

      const settle = (response?: ModelResponse, semanticFailure = false) =>
        settled
          ? Effect.succeed(undefined)
          : input.egress.session
              .settle(
                response === undefined && semanticFailure
                  ? {
                      failedSemanticRequestIds: [
                        input.egress.binding.semanticRequestId,
                      ],
                    }
                  : {},
              )
              .pipe(
                Effect.flatMap((settlement) => {
                  if (!response) return Effect.succeed(settlement)
                  const completedCall = settlement.calls.find(
                    (call) =>
                      call.operation === "completion" &&
                      call.outcome === "completed" &&
                      call.usage !== undefined,
                  )
                  return completedCall
                    ? Effect.succeed(settlement)
                    : Effect.fail(
                        modelProviderProxyError({
                          error: new Error(
                            "A hosted model completion cannot settle without a completed, host-metered transport receipt.",
                          ),
                          request: input.serviceInput,
                          providerId: input.providerId,
                          operation: "model transport settlement",
                          kind: "provider-response",
                          causeCode: "model_egress_settlement_incomplete",
                          retryable: true,
                        }),
                      )
                }),
                Effect.tap(() =>
                  Effect.sync(() => {
                    settled = true
                  }),
                ),
              )

      const finalizeSession = Effect.gen(function* () {
        yield* input.egress.session.closeAll()
        if (prepared && !settled) {
          yield* settle(
            terminalEvent?.kind === "completed"
              ? terminalEvent.response
              : undefined,
            terminalEvent?.kind === "error",
          )
        }
      }).pipe(Effect.orDie)
      yield* Effect.addFinalizer(() => finalizeSession)
      yield* input.egress.session.prepare().pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            prepared = true
          }),
        ),
        Effect.mapError((cause) =>
          modelProviderProxyError({
            error: cause,
            request: input.serviceInput,
            providerId: input.providerId,
            operation: "model egress preparation",
          }),
        ),
      )
      const context = {
        ...input.context,
        executionHostControlPlane: true,
        modelTransportEnabled: true,
        modelTransportRoute: input.egress.route,
        modelEgressBinding: input.egress.binding,
      }
      const opened = yield* Effect.acquireRelease(
        streamArtifactProvider({
          host: input.host,
          source: input.source,
          scopeKey: input.scopeKey,
          kind: "modelProvider",
          providerId: input.providerId,
          operation: "stream",
          serviceInput: input.serviceInput,
          context,
          runtimeLogger: input.runtimeLogger,
        }),
        (opened) =>
          input.host
            .closeProviderStream({
              source: input.source,
              scopeKey: input.scopeKey,
              streamId: opened.streamId,
              context,
            })
            .pipe(Effect.orDie),
        { interruptible: true },
      ).pipe(Scope.provide(providerScope))

      const replyToTransportRpc = (payload: UnknownRecord) => {
        const rpcId = stringField(payload, "rpcId")
        const method = stringField(payload, "method")
        const rpcPayload = recordField(payload.payload) ?? {}
        const {
          transportRequestId: transportRequestIdValue,
          ...operationPayload
        } = rpcPayload
        const transportRequestId = Schema.decodeUnknownOption(Schema.String)(
          transportRequestIdValue,
        ).pipe(Option.getOrUndefined)
        if (!rpcId || !method || !input.egress.session.handles(method)) {
          return Effect.void
        }
        return decodeArtifactModelTransportRpcRequest({
          method,
          payload: operationPayload,
        }).pipe(
          Effect.flatMap((request) =>
            input.egress.session.handleOperation(
              request.method,
              request.payload,
              {
                emit: (event) =>
                  transportRequestId
                    ? input.host
                        .sendStreamInput({
                          source: input.source,
                          scopeKey: input.scopeKey,
                          streamId: opened.streamId,
                          serviceInput: {
                            type: "modelTransportEvent",
                            transportRequestId,
                            event,
                          },
                          context,
                        })
                        .pipe(
                          Effect.asVoid,
                          Effect.mapError((cause) =>
                            runnerErrorFromUnknown(cause),
                          ),
                        )
                    : Effect.void,
              },
            ),
          ),
          Effect.flatMap((result) =>
            input.host.sendStreamRpcResult({
              source: input.source,
              scopeKey: input.scopeKey,
              streamId: opened.streamId,
              rpcId,
              ok: true,
              result,
              context,
            }),
          ),
          Effect.catch((cause) =>
            input.host.sendStreamRpcResult({
              source: input.source,
              scopeKey: input.scopeKey,
              streamId: opened.streamId,
              rpcId,
              ok: false,
              error: {
                code: "MODEL_EGRESS_RPC_FAILED",
                message: messageFromUnknown(cause),
              },
              context,
            }),
          ),
          Effect.asVoid,
        )
      }

      const events = opened.frames.pipe(
        Stream.mapError((error) =>
          modelProviderProxyError({
            error,
            request: input.serviceInput,
            providerId: input.providerId,
            operation: "stream",
          }),
        ),
        Stream.mapEffect((frame) =>
          Effect.gen(function* () {
            const payload = recordField(frame.payload)
            if (payload?.type === "rpcRequest") {
              yield* replyToTransportRpc(payload)
              return Array<ModelTurnEvent>()
            }
            if (frame.event === "complete") {
              if (!terminalEvent) {
                return yield* Effect.fail(
                  modelProviderProxyError({
                    error: new Error(
                      "Model provider stream completed without a semantic terminal event.",
                    ),
                    request: input.serviceInput,
                    providerId: input.providerId,
                    operation: "stream",
                  }),
                )
              }
              if (terminalEvent.kind === "error") {
                yield* settle(undefined, true)
                return Array<ModelTurnEvent>()
              }
              const settlement = yield* settle(terminalEvent.response)
              if (!settlement) return Array<ModelTurnEvent>()
              return [
                {
                  ...terminalEvent,
                  response: modelResponseWithEgressSettlement({
                    response: terminalEvent.response,
                    settlement,
                  }),
                },
              ] satisfies ModelTurnEvent[]
            }
            const event = yield* modelTurnEventFromStreamFrame({
              frame,
              providerId: input.providerId,
              request: input.serviceInput,
            })
            if (!event) return Array<ModelTurnEvent>()
            if (event.kind === "completed") {
              terminalEvent = event
              return Array<ModelTurnEvent>()
            }
            if (event.kind === "error") {
              terminalEvent = event
            }
            return [event]
          }),
        ),
        Stream.flatMap((events) => Stream.fromIterable(events)),
        Stream.mapError((error) =>
          modelProviderProxyError({
            error,
            request: input.serviceInput,
            providerId: input.providerId,
            operation: "authorized model egress stream",
          }),
        ),
      )
      return events
    }).pipe(
      Effect.mapError((error) =>
        modelProviderProxyError({
          error,
          request: input.serviceInput,
          providerId: input.providerId,
          operation: "authorized model egress",
        }),
      ),
    ),
  )
}

export function modelResponseFromTerminalEvents(input: {
  readonly events: ReadonlyArray<ModelTurnEvent>
  readonly providerId: string
  readonly modelId: string
}) {
  const terminal = [...input.events]
    .reverse()
    .find((event) => event.kind === "completed" || event.kind === "error")
  if (terminal?.kind === "completed") {
    return Effect.succeed(terminal.response)
  }
  if (terminal?.kind === "error") {
    return Effect.fail(terminal.error)
  }
  return Effect.fail(
    modelProtocolError({
      kind: "provider-response",
      message: "Model provider stream did not emit a terminal event.",
      retryable: true,
      providerId: input.providerId,
      modelId: input.modelId,
    }),
  )
}

export function artifactModelProviderRuntime(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly personId: string
  readonly spaceId?: string
  readonly modelProviderId: string
  readonly serviceSettings?: UnknownRecord | null
  readonly profiles?: ReadonlyArray<GatewayProviderAuthRecord>
  readonly createModelEgressSession: (
    request: ModelRequest,
  ) => Effect.Effect<ArtifactModelEgressSessionBinding, ModelProtocolError>
}) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const host = yield* PluginArtifactHost
    const runtimeLogger = yield* PluginRuntimeLogger
    const source =
      input.serviceSettings === undefined
        ? input.source
        : { ...input.source, serviceSettings: input.serviceSettings ?? null }
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const context = yield* buildArtifactServiceContext({
      source,
      personId: input.personId,
      spaceId: input.spaceId,
      profiles: input.profiles,
    })
    const stream = (serviceInput: ModelRequest) =>
      Stream.unwrap(
        input.createModelEgressSession(serviceInput).pipe(
          Effect.map((egress) =>
            artifactModelProviderStream({
              host,
              source,
              scopeKey,
              providerId: input.modelProviderId,
              serviceInput,
              context,
              runtimeLogger,
              egress,
            }),
          ),
        ),
      ).pipe(Stream.provideService(Crypto.Crypto, crypto))
    return RuntimeModelProviderService.of({
      complete: (serviceInput: ModelRequest) =>
        stream(serviceInput).pipe(
          Stream.runCollect,
          Effect.flatMap((events) =>
            modelResponseFromTerminalEvents({
              events,
              providerId: input.modelProviderId,
              modelId: serviceInput.model.modelId,
            }),
          ),
        ),
      stream: (serviceInput: ModelRequest) => stream(serviceInput),
    })
  })
}
