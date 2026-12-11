import { ManagedAppAddresses } from "#outer/runtime/services/plugin-runtime/managed-app-addresses"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { PluginDataCall } from "@outer/authoring/plugin-data"
import {
  clearPluginLoadFailure,
  decodePluginLoadFailure,
  PluginLoadSkipped,
  withPluginLoadPolicy,
  writePluginLoadFailure,
} from "@outer/authoring/plugin-load-policy"
import { pluginCopyChanged } from "#outer/plugins/loaded-plugins-service"
import { makeRuntimePackCellLeases } from "#outer/runtime/services/plugin-runtime/runtime-pack-cell-leases"
import { bindScopedPluginHostCallHandler } from "#outer/runtime/services/plugin-runtime/scoped-host-call-handler"
import {
  PLUGIN_API_NAME,
  type PluginRuntimeProtocolProviderTarget,
  type PluginRuntimeProtocolRequest,
  type PluginRuntimeProtocolResponse,
  type PluginRuntimeProtocolStreamFrame,
  PluginRuntimeProtocolStreamFrameSchema,
  pluginApiRefusal,
} from "@outer/gate/contracts"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type {
  RuntimePackAttemptBinding,
  RuntimePackAttemptGrantProjection,
} from "@outer/gate/contracts/runtime-packs"
import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import {
  PlaceHostRuntimePackResultSchema,
  type PlaceHostBrokerAdmission,
} from "@outer/services/place"
import { ProcessorProtocol } from "@outer/services/processor"
import {
  type ProviderStorageNeed,
  ProviderStorageNeedsSchema,
} from "@outer/services/provider-storage"
import {
  type ExecutionCellPolicyClass,
  type RuntimeExecutableAuthorityScope,
  RuntimePackRequirementSchema,
} from "@outer/services/runtime-executable"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Cause,
  Clock,
  Data,
  Deferred,
  Duration,
  Effect,
  Context as EffectContext,
  Exit,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Schedule,
  Schema,
  Scope,
  Stream,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import { durableRuntimePathSegment } from "#outer/runtime/services/plugin-runtime/runtime-paths"
import {
  decodeExecutionCellAuthorityScopeKey,
  executionCellOwnerKey,
  executionCellOwnerScopeKey,
  executionCellRunScopeKey,
  executionCellSpaceScopeKey,
} from "#outer/execution-cells/scope-identity"
import { fingerprint as executionFingerprint } from "#outer/execution-host/local-physical-validator"
import {
  makeRuntimePackPluginCellBroker,
  type RuntimePackPluginCellBrokerApi,
} from "#outer/runtime-packs/plugin-cell-broker"
import {
  RuntimePackOperationBroker,
  RuntimePackOperationBrokerError,
} from "#outer/runtime-packs/operation-broker-service"
import {
  admitRuntimePackPluginCellAttempt,
  type RuntimePackPluginCellAttemptAdmission,
} from "#outer/runtime-packs/plugin-cell-invocation-admission"
import {
  type ExecutionCellCandidate,
  type ExecutionCellDescriptor,
  ExecutionCellManager,
  type ExecutionCellManagerApi,
} from "#outer/execution-cells/manager"
import {
  type ExecutionCellPrewarmDemand,
  ExecutionCellResourcePolicy,
  ExecutionCellResourcePolicyError,
  executionCellResourceGovernanceLayer,
} from "#outer/execution-cells/resource-policy"
import {
  type GatewayPluginArtifactRuntimeSource,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { runtimePacksLanded } from "#outer/runtime-packs/land-runtime-packs"
import {
  isSourcePluginFolder,
  readSourcePluginArtifact,
  SourcePluginCopyMismatch,
} from "#outer/plugins/source-plugin-artifact"
import { PLUGIN_TOOL_SERVER_TRANSPORT } from "@outer/authoring/plugin"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { runtimeExecutablePlatformLayer } from "#outer/runtime-executable/platform"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { decodePluginRuntimeLifecyclePayload } from "#outer/runtime/services/plugin-runtime/lifecycle-boundary"
import {
  PluginRuntimeLogger,
  type PluginRuntimeLoggerApi,
  PluginRuntimeLoggerLive,
} from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import { decodeProviderProtocolPayload } from "#outer/runtime/services/plugin-runtime/provider-protocol-boundary"
import {
  acquirePluginHost,
  type PluginHost,
  type PluginHostCallOutcome,
  PluginHostEnded,
  type PluginHostInstance,
  type PluginHostInstanceHandlers,
  pluginHostKey,
  pluginHostPlacement,
  pluginModuleOnHostRuntime,
  type PluginHostPlacement,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  errorDataRecord,
  type PluginHostTarget,
} from "#outer/runtime/services/plugin-runtime/plugin-host-protocol"
import * as Crypto from "@outer/utils/crypto"

const PLUGIN_CALL_DEADLINE_MS = 30_000
const PLUGIN_CALL_SILENCE_LIMIT_MS = 30_000
const PLUGIN_CALL_LIFE_CHECK_SPACING = Duration.seconds(1)
const HELD_LAUNCHES_KEPT_WHILE_IDLE = Duration.seconds(2)

export class PluginLoadRefused extends Data.TaggedError("PluginLoadRefused")<{
  readonly pluginId: string
  readonly reason:
    | "api_version_unsupported"
    | "artifact_mismatch"
    | "files_missing"
    | "load_failed"
    | "skipped_after_failed_loads"
  readonly message: string
  readonly cause?: unknown
}> {}

export class PluginCallDeadlineExceeded extends Data.TaggedError(
  "PluginCallDeadlineExceeded",
)<{
  readonly pluginId: string
  readonly method: string
  readonly deadlineMs: number
  readonly message: string
}> {}

const decodeGatewayRecordOption =
  Schema.decodeUnknownOption(GatewayRecordSchema)

const LoadedManifestSchema = Schema.Struct({
  id: Schema.String,
  entrypoint: Schema.String,
  protocol: Schema.Struct({ name: Schema.String, version: Schema.String }),
  runtimePacks: Schema.optional(Schema.Array(RuntimePackRequirementSchema)),
  computerSetup: Schema.optional(Schema.Unknown),
})
const decodeLoadedManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LoadedManifestSchema),
)
const decodeLoadedIntegrity = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ artifactFingerprint: Schema.String })),
)

export type PluginArtifactHostCallInput = {
  readonly placeAdmission?: PlaceHostBrokerAdmission
  readonly requestId?: string
  readonly scopeKey: string
  readonly identity?: {
    readonly pluginId: string
    readonly pluginKey: string
    readonly artifactFingerprint: string
    readonly principalFingerprint: string
    readonly authority: RuntimeExecutableAuthorityScope
  }
  readonly capability: string
  readonly operation: string
  readonly input?: GatewayUnknownValue
  readonly context?: GatewayRecord
}

export type PluginArtifactScopedHostCallHandler<R = never> = (
  input: PluginArtifactHostCallInput,
) => Effect.Effect<GatewayUnknownValue, Error, R>

export type PluginArtifactHostStreamFrame = PluginRuntimeProtocolStreamFrame

type HostCallRequest = {
  readonly capability: string
  readonly operation: string
  readonly input?: GatewayUnknownValue
  readonly context?: GatewayRecord
}

type HostCallResponse =
  | { readonly ok: true; readonly result: GatewayUnknownValue }
  | {
      readonly ok: false
      readonly error: {
        readonly message: string
        readonly code: string
        readonly data: GatewayRecord
      }
    }

const decodeHostCallRequestOption = Schema.decodeUnknownOption(
  Schema.Struct({
    capability: Schema.String,
    operation: Schema.String,
    input: Schema.optional(Schema.Unknown),
    context: Schema.optional(GatewayRecordSchema),
  }),
)
const decodeStreamFrameOption = Schema.decodeUnknownOption(
  PluginRuntimeProtocolStreamFrameSchema,
)

type LoadedPluginModule = {
  readonly target: PluginHostTarget
  readonly hostKey: string
  readonly placement: PluginHostPlacement
  readonly runtimePacks: ReadonlyArray<
    Schema.Schema.Type<typeof RuntimePackRequirementSchema>
  >
  readonly setsUpComputers: boolean
  readonly loadMarker: {
    readonly path: string
    readonly failures: number
  }
}

type ActiveServiceStream = {
  readonly completed: boolean
  readonly release: Effect.Effect<void>
  readonly runtimePacks: {
    readonly grants: ReadonlyArray<RuntimePackAttemptGrantProjection>
  }
  readonly queue: Queue.Queue<PluginArtifactHostStreamFrame>
  readonly pluginKey: string
  readonly pluginId: string
  readonly target: string
  readonly operation: string
}

type ActiveRunPlugins = Map<
  string,
  Map<
    string,
    {
      readonly source: GatewayPluginArtifactRuntimeSource
      readonly activationEvents: Set<string>
    }
  >
>

const LoadedPluginTypeId = Symbol.for("@outer/distro/LoadedPlugin")

type LoadedPlugin = {
  readonly [LoadedPluginTypeId]: typeof LoadedPluginTypeId
  readonly key: string
  readonly scopeKey: string
  readonly pluginKey: string
  readonly pluginId: string
  readonly artifactFingerprint: string
  readonly artifactRoot: string
  readonly authority: RuntimeExecutableAuthorityScope
  readonly host: PluginHost
  readonly runtime: PluginHostInstance
  readonly runtimePacks: RuntimePackPluginCellBrokerApi
  readonly hostCallBoundary: LoadedPluginHostCallBoundary
  readonly scope: Scope.Closeable
  readonly closed: Ref.Ref<boolean>
  readonly activeRequests: Ref.Ref<number>
  readonly idleTimes: Ref.Ref<number>
  readonly hostCallsInFlight: Ref.Ref<number>
  readonly lastSignOfLifeAt: Ref.Ref<number>
  readonly streams: Ref.Ref<Map<string, ActiveServiceStream>>
  readonly runPlugins: Ref.Ref<ActiveRunPlugins>
  readonly runStreams: Ref.Ref<Map<string, Map<string, string>>>
  readonly memberRequestCounts: Ref.Ref<Record<string, number>>
  readonly memberErrorCounts: Ref.Ref<Record<string, number>>
  readonly scopedHostCallHandlers: Ref.Ref<
    Map<
      string,
      {
        readonly handler: PluginArtifactScopedHostCallHandler
        readonly ended: Deferred.Deferred<void>
      }
    >
  >
}

function isLoadedPlugin(value: GatewayUnknownValue): value is LoadedPlugin {
  return (
    Predicate.hasProperty(value, LoadedPluginTypeId) &&
    value[LoadedPluginTypeId] === LoadedPluginTypeId
  )
}

function decodeLoadedPlugin(
  value: GatewayUnknownValue,
): Effect.Effect<LoadedPlugin, Error> {
  return isLoadedPlugin(value)
    ? Effect.succeed(value)
    : Effect.fail(new Error("Plugin lease does not hold a loaded plugin."))
}

type LoadedPluginLease = {
  readonly plugin: LoadedPlugin
  readonly release: Effect.Effect<void>
}

export type PluginArtifactHostCustodyLease = {
  readonly release: Effect.Effect<void>
}

export type PluginArtifactScopeInput =
  | { readonly scope: "gateway" }
  | { readonly scope: "user"; readonly personId: string }
  | {
      readonly scope: "space"
      readonly personId: string
      readonly spaceId: string
    }
  | { readonly scope: "run"; readonly runId: string }

export type PluginArtifactHostApi = {
  readonly acquireProviderCustody?: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly target: PluginRuntimeProtocolProviderTarget
    readonly context?: GatewayRecord
    readonly executionBoundary?: PluginArtifactProviderExecutionBoundary
  }) => Effect.Effect<PluginArtifactHostCustodyLease, Error>
  readonly prewarm: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly demand: Omit<ExecutionCellPrewarmDemand, "scopeKey">
    readonly context?: GatewayRecord
  }) => Effect.Effect<void, Error>
  readonly activate: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly activationEvent: string
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly callTool: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly toolId: string
    readonly input: GatewayUnknownValue
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly handleEvent: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly event: GatewayRecord
    readonly data?: PluginDataCall
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly runUserAction?: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly actionId: string
    readonly actionInput?: GatewayUnknownValue
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly runSetup?: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly step: "check" | "start" | "complete"
    readonly setupInput?: GatewayUnknownValue
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly runComputerSetup?: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly step: "check" | "run" | "remove" | "progress"
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly resolveProvider: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly target: PluginRuntimeProtocolProviderTarget
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly callProviderOperation: <R = never>(input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly target: PluginRuntimeProtocolProviderTarget
    readonly operation: string
    readonly serviceInput?: GatewayUnknownValue
    readonly context?: GatewayRecord
    readonly executionBoundary?: PluginArtifactProviderExecutionBoundary
    readonly hostCallHandler?: PluginArtifactScopedHostCallHandler<R>
    readonly responseDeadlineAtMs?: number
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error, R>
  readonly callProviderLifecycle?: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly target: PluginRuntimeProtocolProviderTarget
    readonly operation: string
    readonly serviceInput?: GatewayUnknownValue
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly openProviderStream: <R = never>(input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly target: PluginRuntimeProtocolProviderTarget
    readonly operation: string
    readonly serviceInput?: GatewayUnknownValue
    readonly context?: GatewayRecord
    readonly executionBoundary?: PluginArtifactProviderExecutionBoundary
    readonly runtimePackBinding?: RuntimePackAttemptBinding
    readonly runtimePackGrants?: ReadonlyArray<RuntimePackAttemptGrantProjection>
    readonly runtimePackHostCallHandler?: PluginArtifactScopedHostCallHandler<R>
  }) => Effect.Effect<
    {
      readonly streamId: string
      readonly frames: Stream.Stream<PluginArtifactHostStreamFrame, Error>
    },
    Error,
    R
  >
  readonly sendStreamRpcResult: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly streamId: string
    readonly rpcId: string
    readonly ok: boolean
    readonly result?: GatewayUnknownValue
    readonly error?: {
      readonly code?: string
      readonly message: string
      readonly data?: GatewayUnknownValue
    }
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly sendStreamInput: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly streamId: string
    readonly serviceInput: GatewayUnknownValue
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly closeProviderStream: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly streamId: string
    readonly context?: GatewayRecord
  }) => Effect.Effect<void, Error>
  readonly disposeProvider: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
    readonly target: PluginRuntimeProtocolProviderTarget
    readonly handleId?: string
    readonly context?: GatewayRecord
  }) => Effect.Effect<PluginRuntimeProtocolResponse, Error>
  readonly deactivate: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
  }) => Effect.Effect<void, GatewayUnknownValue>
  readonly retireBuild: (input: {
    readonly pluginKey: string
  }) => Effect.Effect<void, GatewayUnknownValue>
  readonly retirePlugin: (input: {
    readonly pluginId: string
  }) => Effect.Effect<void, GatewayUnknownValue>
  readonly cleanupRun: (input: {
    readonly scopeKey: string
    readonly runId: string
    readonly status?: string
    readonly error?: string | null
  }) => Effect.Effect<void, GatewayUnknownValue>
  readonly closeScope: (input: {
    readonly scopeKey: string
    readonly preserveLeases?: boolean
  }) => Effect.Effect<void, GatewayUnknownValue>
  readonly closeUserScopes: (input: {
    readonly personId: string
  }) => Effect.Effect<void, GatewayUnknownValue>
  readonly openInProcessRuntimePacks?: (input: {
    readonly source: GatewayPluginArtifactRuntimeSource
    readonly scopeKey: string
  }) => Effect.Effect<RuntimePackPluginCellBrokerApi, Error>
  readonly forgetLoadFailures: (pluginId: string) => Effect.Effect<void>
}

export type PluginArtifactProviderExecutionBoundary =
  | "declared"
  | "packet_only"
  | {
      readonly kind: "granted_host_calls"
      readonly grantRef: string
      readonly allowedHostCalls: ReadonlyArray<{
        readonly capability: string
        readonly operation: string
      }>
      readonly allowedReadPaths?: ReadonlyArray<string>
      readonly allowedWritePaths?: ReadonlyArray<string>
      readonly allowedExecutablePaths?: ReadonlyArray<string>
      readonly directNetwork?: "allow"
    }

type LoadedPluginHostCallBoundary =
  | "declared"
  | "packet_only"
  | {
      readonly kind: "granted_host_calls"
      readonly allowedHostCalls: ReadonlyArray<{
        readonly capability: string
        readonly operation: string
      }>
    }

function loadedPluginHostCallBoundary(
  boundary: PluginArtifactProviderExecutionBoundary,
): LoadedPluginHostCallBoundary {
  if (typeof boundary === "string") return boundary
  return {
    kind: boundary.kind,
    allowedHostCalls: sortedHostCalls(boundary.allowedHostCalls).map(
      (allowed) => ({
        capability: allowed.capability,
        operation: allowed.operation,
      }),
    ),
  }
}

const decodeHostCallArgs = Schema.decodeUnknownOption(
  Schema.Struct({ args: Schema.Array(Schema.String) }),
)

function hostCallSpanAttributes(hostCall: HostCallRequest) {
  const decoded = decodeHostCallArgs(hostCall.input)
  return Option.isNone(decoded)
    ? {}
    : {
        command: decoded.value.args.slice(0, 3).join(" "),
        argumentCount: decoded.value.args.length,
      }
}

function sortedHostCalls(
  hostCalls: ReadonlyArray<{
    readonly capability: string
    readonly operation: string
  }>,
) {
  return [...hostCalls].sort((left, right) =>
    `${left.capability}\0${left.operation}`.localeCompare(
      `${right.capability}\0${right.operation}`,
    ),
  )
}

function executionBoundaryReplacementClass(
  boundary: PluginArtifactProviderExecutionBoundary,
) {
  if (typeof boundary === "string") return boundary
  return canonicalJson({
    kind: boundary.kind,
    allowedHostCalls: sortedHostCalls(boundary.allowedHostCalls),
    readsPaths: (boundary.allowedReadPaths?.length ?? 0) > 0,
    writesPaths: (boundary.allowedWritePaths?.length ?? 0) > 0,
    executesPaths: (boundary.allowedExecutablePaths?.length ?? 0) > 0,
    directNetwork: boundary.directNetwork === "allow" ? "allow" : "deny",
  })
}

export class PluginArtifactHost extends EffectContext.Service<
  PluginArtifactHost,
  PluginArtifactHostApi
>()("@outer/distro/PluginArtifactHost") {}

type PluginArtifactHostCallServiceApi = {
  readonly handle: PluginArtifactScopedHostCallHandler
}

export class PluginArtifactHostCallService extends EffectContext.Service<
  PluginArtifactHostCallService,
  PluginArtifactHostCallServiceApi
>()("@outer/distro/PluginArtifactHostCallService") {}

const PluginArtifactStreamInputTimeouts = EffectContext.Reference<
  ReadonlyMap<string, number>
>("@outer/distro/PluginArtifactStreamInputTimeouts", {
  defaultValue: () => new Map(),
})

const LOCAL_OWNER_SCOPE_PREFIX = "local-owner:v1:"
const LOCAL_SPACE_SCOPE_PREFIX = "local-space:v1:"

function runtimePackConvergenceCauseSummary(
  cause: RuntimePackOperationBrokerError,
): string {
  const nested =
    cause.cause instanceof Error && cause.cause.message.length > 0
      ? ` <- ${cause.cause.message}`
      : ""
  return `${cause.code} ${cause.message}${nested}`
}

function encodeLocalScopeToken(value: string) {
  return Buffer.from(value, "utf8").toString("base64url")
}

function decodeLocalScopeToken(value: string, label: string) {
  return Effect.try({
    try: () => Buffer.from(value, "base64url").toString("utf8"),
    catch: (cause) =>
      new Error(`Plugin ${label} locator is malformed.`, { cause }),
  }).pipe(
    Effect.flatMap((decoded) =>
      decoded && encodeLocalScopeToken(decoded) === value
        ? Effect.succeed(decoded)
        : Effect.fail(new Error(`Plugin ${label} locator is non-canonical.`)),
    ),
  )
}

export function pluginArtifactScopeKey(input: PluginArtifactScopeInput) {
  switch (input.scope) {
    case "gateway":
      return "gateway"
    case "user":
      return `${LOCAL_OWNER_SCOPE_PREFIX}${encodeLocalScopeToken(input.personId)}`
    case "space":
      return `${LOCAL_SPACE_SCOPE_PREFIX}${encodeLocalScopeToken(input.personId)}:${encodeLocalScopeToken(input.spaceId)}`
    case "run":
      return executionCellRunScopeKey(input.runId)
    default:
      return input satisfies never
  }
}

export function stablePluginArtifactScopeKey(
  input:
    | { readonly scope: "gateway" }
    | { readonly scope: "owner"; readonly ownerPrincipal: OwnerPrincipalRef }
    | {
        readonly scope: "space"
        readonly ownerPrincipal: OwnerPrincipalRef
        readonly spaceId: string
      }
    | { readonly scope: "run"; readonly runId: string },
) {
  switch (input.scope) {
    case "gateway":
      return "gateway"
    case "owner":
      return executionCellOwnerScopeKey(input.ownerPrincipal)
    case "space":
      return executionCellSpaceScopeKey(input)
    case "run":
      return executionCellRunScopeKey(input.runId)
    default:
      return input satisfies never
  }
}

function resolvePluginArtifactScopeLocator(input: {
  readonly scopeKey: string
}) {
  if (input.scopeKey.startsWith(LOCAL_OWNER_SCOPE_PREFIX)) {
    return decodeLocalScopeToken(
      input.scopeKey.slice(LOCAL_OWNER_SCOPE_PREFIX.length),
      "local owner",
    ).pipe(
      Effect.map((personId) => executionCellOwnerScopeKey(personRef(personId))),
    )
  }
  if (input.scopeKey.startsWith(LOCAL_SPACE_SCOPE_PREFIX)) {
    const encoded = input.scopeKey
      .slice(LOCAL_SPACE_SCOPE_PREFIX.length)
      .split(":")
    if (encoded.length !== 2 || !encoded[0] || !encoded[1]) {
      return Effect.fail(
        new Error("Plugin local Space locator is missing its owner or Space."),
      )
    }
    return Effect.all({
      personId: decodeLocalScopeToken(encoded[0], "local owner"),
      spaceId: decodeLocalScopeToken(encoded[1], "Space"),
    }).pipe(
      Effect.map(({ personId, spaceId }) =>
        executionCellSpaceScopeKey({
          ownerPrincipal: personRef(personId),
          spaceId,
        }),
      ),
    )
  }
  return decodeExecutionCellAuthorityScopeKey(input.scopeKey).pipe(
    Effect.as(input.scopeKey),
  )
}

function artifactPluginKey(source: GatewayPluginArtifactRuntimeSource) {
  return source.pluginKey ?? source.pluginId
}

function sha256Fingerprint(value: string | undefined) {
  const trimmed = value?.trim() ?? ""
  return trimmed.startsWith("sha256:") ? trimmed : `sha256:${trimmed}`
}

function sourceIdleTimeoutMs(source: GatewayPluginArtifactRuntimeSource) {
  const candidates = source.providers.flatMap((provider) => {
    const records = [provider, ...recordArray(provider.capabilities)]
    return records.flatMap((record) => {
      const policy = recordField(record.idlePolicy)
      const value = policy?.idleTimeoutMs
      return policy?.kind === "idle_timeout" &&
        typeof value === "number" &&
        Number.isInteger(value) &&
        value > 0
        ? [Math.min(value, 300_000)]
        : []
    })
  })
  return Math.min(60_000, ...candidates)
}

function pluginPolicyClass(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly scopeKey: string
}): ExecutionCellPolicyClass {
  if (input.scopeKey.startsWith("run:")) return "one_shot"
  const capabilityTypes = new Set(
    input.source.providers.flatMap((provider) =>
      [provider, ...recordArray(provider.capabilities)].flatMap((record) => {
        const type = stringField(record, "type")
        return type ? [type] : []
      }),
    ),
  )
  if (capabilityTypes.has("processor")) return "processor_session"
  if (
    ["channel", "channel_ingress", "channel_service"].some((type) =>
      capabilityTypes.has(type),
    )
  ) {
    return "ingress_listener"
  }
  if (
    ["managed_app_server", "workspace_provider"].some((type) =>
      capabilityTypes.has(type),
    )
  ) {
    return "background_service"
  }
  return "interactive_hot_path"
}

function runIdFromContext(context: GatewayRecord | undefined) {
  return typeof context?.runId === "string" && context.runId.trim()
    ? context.runId.trim()
    : null
}

function protocolResultRecord(
  response: PluginRuntimeProtocolResponse,
): GatewayRecord | null {
  return response.ok
    ? Option.getOrNull(decodeGatewayRecordOption(response.result))
    : null
}

function stringArray(value: GatewayUnknownValue) {
  return Array.isArray(value)
    ? value.flatMap((entry) =>
        typeof entry === "string" && entry.trim() ? [entry.trim()] : [],
      )
    : []
}

function recordArray(value: GatewayUnknownValue): ReadonlyArray<GatewayRecord> {
  return Array.isArray(value)
    ? value.flatMap((entry) => Option.toArray(decodeGatewayRecordOption(entry)))
    : []
}

function recordField(value: GatewayUnknownValue): GatewayRecord | null {
  return Option.getOrNull(decodeGatewayRecordOption(value))
}

function stringField(
  record: GatewayRecord | null | undefined,
  field: string,
): string | null {
  const value = record?.[field]
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function isProcessor(record: GatewayRecord): boolean {
  return (
    stringField(recordField(record.protocol), "id") === ProcessorProtocol.id
  )
}

function contributionPermissions(record: GatewayRecord | undefined) {
  return stringArray(record?.permissions)
}

function assertDeclaredPermissions(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly permissions: ReadonlyArray<string>
  readonly label: string
}) {
  const declared = new Set(input.source.permissions)
  const missing = [...new Set(input.permissions)].filter(
    (permission) => !declared.has(permission),
  )
  return missing.length > 0
    ? Effect.fail(
        new Error(
          `Plugin artifact "${input.source.pluginId}" ${input.label} requested undeclared permissions: ${missing.join(", ")}.`,
        ),
      )
    : Effect.void
}

function assertProviderExecutionBoundary(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly permissions: ReadonlyArray<string>
  readonly boundary: PluginArtifactProviderExecutionBoundary
}) {
  if (input.boundary === "declared") return Effect.void
  const runtimePacks = input.source.runtimePacks ?? []
  if (
    input.source.permissions.length === 0 &&
    input.permissions.length === 0 &&
    (input.boundary !== "packet_only" || runtimePacks.length === 0)
  ) {
    return Effect.void
  }
  return Effect.fail(
    new Error(
      `Plugin artifact "${input.source.pluginId}" cannot run at the narrowed provider boundary because it carries ambient plugin authority${input.boundary === "packet_only" ? " or runtime-pack requirements" : ""}.`,
    ),
  )
}

function contributionId(record: GatewayRecord, kind: string) {
  switch (kind) {
    case "workspace":
    case "place":
      return record.providerId ?? record.id
    case "transcription":
      return record.transcriptionServiceId ?? record.id
    case "image":
      return record.imageServiceId ?? record.id
    case "classifier":
      return record.classifierServiceId ?? record.id
    case "passwordSource":
      return record.passwordSourceId ?? record.id
    case "modelGraphProvider":
      return record.providerId ?? record.id
    case "modelProvider":
      return record.providerId ?? record.id
    case "credentialProviderRegistry":
      return record.providerId ?? record.id
    case "providerAuth":
      return record.id ?? record.providerId
    case "evidenceSearchProvider":
      return record.providerId ?? record.id
    case "processor":
      return record.processorId ?? record.providerId ?? record.id
    case "managedApp":
      return record.appId ?? record.serverId ?? record.id
    case "managedMcp":
      return record.serverId ?? record.id
    case "provider":
      return record.providerId ?? record.id
    default:
      return record.id
  }
}

function providerCapabilityContributions(
  source: GatewayPluginArtifactRuntimeSource,
  type: string,
): ReadonlyArray<GatewayRecord> {
  return source.providers.flatMap((service) =>
    recordArray(service.capabilities)
      .filter((provide) => provide.type === type)
      .map((provide) => ({
        ...provide,
        ...(service.storage !== undefined && provide.storage === undefined
          ? { storage: service.storage }
          : {}),
        activationEvents: service.activationEvents,
        permissions: [
          ...stringArray(service.permissions),
          ...stringArray(provide.permissions),
        ],
        serviceId:
          typeof service.serviceId === "string"
            ? service.serviceId
            : service.id,
      })),
  )
}

function sourceContributionsForProviderKind(
  source: GatewayPluginArtifactRuntimeSource,
  kind: PluginRuntimeProtocolProviderTarget["kind"],
): ReadonlyArray<GatewayRecord> {
  switch (kind) {
    case "providerAuth":
      return providerCapabilityContributions(source, "model_access_provider")
    case "credentialProviderRegistry":
      return providerCapabilityContributions(
        source,
        "credential_provider_registry",
      )
    case "modelGraphProvider":
      return providerCapabilityContributions(source, "model_graph_provider")
    case "modelProvider":
      return providerCapabilityContributions(source, "model_provider")
    case "workspace":
      return providerCapabilityContributions(source, "workspace_provider")
    case "place":
      return providerCapabilityContributions(source, "place")
    case "transcription":
      return providerCapabilityContributions(source, "transcription_service")
    case "image":
      return providerCapabilityContributions(source, "image_service")
    case "classifier":
      return providerCapabilityContributions(source, "classifier_service")
    case "passwordSource":
      return providerCapabilityContributions(source, "password_source")
    case "processor":
      return providerCapabilityContributions(source, "processor").filter(
        isProcessor,
      )
    case "evidenceSearchProvider":
      return providerCapabilityContributions(source, "evidence_search_provider")
    case "managedApp":
      return providerCapabilityContributions(source, "managed_app_server")
    case "managedMcp":
      return providerCapabilityContributions(source, "managed_mcp_server")
    case "provider":
      return source.providers
    default:
      return kind satisfies never
  }
}

export function matchingProviderContribution(
  source: GatewayPluginArtifactRuntimeSource,
  target: PluginRuntimeProtocolProviderTarget,
): GatewayRecord | undefined {
  return sourceContributionsForProviderKind(source, target.kind).find(
    (record) => contributionId(record, target.kind) === target.providerId,
  )
}

function isManagedConfigOperation(input: {
  readonly target: PluginRuntimeProtocolProviderTarget
  readonly operation: string
}) {
  return (
    (input.target.kind === "managedApp" ||
      input.target.kind === "managedMcp") &&
    input.operation === "resolveConfig"
  )
}

function matchingTool(
  source: GatewayPluginArtifactRuntimeSource,
  toolId: string,
): GatewayRecord | undefined {
  return providerCapabilityContributions(source, "managed_mcp_server")
    .filter((server) => server.transport === PLUGIN_TOOL_SERVER_TRANSPORT)
    .flatMap((server) => recordArray(server.tools))
    .find((tool) => tool.name === toolId)
}

function matchingManagedApp(
  source: GatewayPluginArtifactRuntimeSource,
  appId: GatewayUnknownValue,
): GatewayRecord | undefined {
  return typeof appId === "string"
    ? providerCapabilityContributions(source, "managed_app_server").find(
        (app) => {
          const id = app.appId ?? app.serverId ?? app.id
          return typeof id === "string" && id === appId
        },
      )
    : undefined
}

function activationPermissions(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly activationEvent: string
}) {
  const toolMatch = input.activationEvent.match(/^onTool:(.+)$/)
  if (toolMatch?.[1]) {
    return contributionPermissions(matchingTool(input.source, toolMatch[1]))
  }
  const eventMatch = input.activationEvent.match(/^onEvent:(.+)$/)
  if (eventMatch?.[1]) {
    return contributionPermissions(
      matchingManagedApp(input.source, eventMatch[1]),
    )
  }
  return []
}

function serviceActivationEvent(
  record: GatewayRecord | undefined,
): string | null {
  return stringArray(record?.activationEvents)[0] ?? null
}

function protocolBoundaryErrorResponse(input: {
  readonly requestId: string
  readonly code: string
  readonly message: string
  readonly data: GatewayRecord
}): PluginRuntimeProtocolResponse {
  return {
    id: input.requestId,
    ok: false,
    error: {
      code: input.code,
      message: input.message,
      data: input.data,
    },
  }
}

function assertActivationEvent(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly activationEvent: string
}) {
  if (input.source.activationEvents.includes(input.activationEvent)) {
    return Effect.void
  }
  return Effect.fail(
    new Error(
      `Plugin artifact "${input.source.pluginId}" does not declare activation event "${input.activationEvent}".`,
    ),
  )
}

function contextWithPermissions(
  context: GatewayRecord | undefined,
  permissions: ReadonlyArray<string>,
  runtimePackBroker?: {
    readonly grants: ReadonlyArray<RuntimePackAttemptGrantProjection>
  },
) {
  const uniquePermissions = [...new Set(permissions)].sort()
  return {
    ...context,
    permissions: uniquePermissions,
    runtimePacks: Object.fromEntries(
      (runtimePackBroker?.grants ?? []).map((runtimePack) => [
        runtimePack.packId,
        {
          packId: runtimePack.packId,
          version: runtimePack.version,
          contentAddress: runtimePack.contentAddress,
          entrypoint: runtimePack.entrypoint,
          grantRef: runtimePack.grantRef,
          resolutionSetFingerprint: runtimePack.resolutionSetFingerprint,
        },
      ]),
    ),
    capabilities: {
      permissions: uniquePermissions,
    },
  }
}

const PluginUserStoragePathsSchema = Schema.Struct({
  serviceDataDir: Schema.NonEmptyString,
  userDataDir: Schema.NonEmptyString,
})

function userStoragePathsForProviderCall(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly target: PluginRuntimeProtocolProviderTarget
  readonly operation?: string | undefined
  readonly context?: GatewayRecord | undefined
}) {
  const startsUserScopedProvider =
    input.target.kind === "provider" &&
    matchingProviderContribution(input.source, input.target)?.scope === "user"
  const resolvesManagedAppConfig =
    input.target.kind === "managedApp" && input.operation === "resolveConfig"
  const runsLocalTranscription =
    input.target.kind === "transcription" &&
    matchingProviderContribution(input.source, input.target)?.localEngine ===
      true
  return startsUserScopedProvider ||
    resolvesManagedAppConfig ||
    runsLocalTranscription
    ? Schema.decodeUnknownOption(PluginUserStoragePathsSchema)(
        input.context?.storage,
      )
    : Option.none()
}

function serviceContextWithPermissions(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly target: PluginRuntimeProtocolProviderTarget
  readonly operation?: string | undefined
  readonly context?: GatewayRecord
  readonly runtimePacks?: {
    readonly grants: ReadonlyArray<RuntimePackAttemptGrantProjection>
  }
}) {
  const service = matchingProviderContribution(input.source, input.target)
  const userStoragePaths = Option.match(
    userStoragePathsForProviderCall(input),
    {
      onNone: () => ({}),
      onSome: (storage) => ({ storage }),
    },
  )
  const declaredStorage = Schema.decodeUnknownOption(
    ProviderStorageNeedsSchema,
  )(service?.storage)
  const storageNeeds: ReadonlyArray<ProviderStorageNeed> = Option.isSome(
    declaredStorage,
  )
    ? declaredStorage.value
    : []
  const context = Object.fromEntries(
    Object.entries(input.context ?? {}).filter(
      ([key]) => key !== "storage" && key !== "providerStorage",
    ),
  )
  const serviceId =
    typeof service?.serviceId === "string" && service.serviceId.trim()
      ? service.serviceId.trim()
      : input.target.providerId
  return contextWithPermissions(
    {
      pluginId: input.source.pluginId,
      serviceSettings: input.source.serviceSettings,
      userSettings: input.source.userSettings,
      config: input.source.serviceSettings,
      ...context,
      ...userStoragePaths,
      ...(storageNeeds.length > 0
        ? {
            providerStorage: {
              providerId: input.target.providerId,
              serviceId,
              needs: storageNeeds,
            },
          }
        : {}),
    },
    contributionPermissions(service),
    input.runtimePacks,
  )
}

function requestId() {
  return `req_${crypto.randomUUID()}`
}

function requestTarget(request: PluginRuntimeProtocolRequest) {
  const params = recordField(request.params) ?? {}
  const target = recordField(params.target)
  const kind = typeof target?.kind === "string" ? target.kind : null
  const id = typeof target?.providerId === "string" ? target.providerId : null
  return kind && id ? `${kind}:${id}` : undefined
}

function requestOperation(request: PluginRuntimeProtocolRequest) {
  const params = recordField(request.params) ?? {}
  return typeof params.operation === "string" && params.operation.trim()
    ? params.operation.trim()
    : undefined
}

function incrementMemberCounter(
  counter: Ref.Ref<Record<string, number>>,
  pluginKey: string,
) {
  return Ref.update(counter, (current) => ({
    ...current,
    [pluginKey]: (current[pluginKey] ?? 0) + 1,
  }))
}

function failStreams(plugin: LoadedPlugin, error: Error) {
  return Effect.gen(function* () {
    const streams = yield* Ref.get(plugin.streams)
    yield* Ref.set(plugin.streams, new Map())
    for (const [streamId, stream] of streams) {
      yield* Queue.offer(stream.queue, {
        kind: "stream",
        streamId,
        seq: 0,
        event: "error",
        error: { message: error.message, code: "PLUGIN_UNLOADED" },
      }).pipe(Effect.catch(() => Effect.void))
      yield* Queue.shutdown(stream.queue).pipe(Effect.catch(() => Effect.void))
      yield* stream.release
    }
  })
}

function unloadPlugin(input: {
  readonly plugin: LoadedPlugin
  readonly error: Error
  readonly runtimeLogger: PluginRuntimeLoggerApi
}) {
  return Effect.gen(function* () {
    const owns = yield* Ref.modify(input.plugin.closed, (closed) =>
      closed ? ([false, true] as const) : ([true, true] as const),
    )
    if (!owns) return
    yield* input.runtimeLogger.info({
      phase: "plugin.deactivate",
      scopeKey: input.plugin.scopeKey,
      pluginKey: input.plugin.pluginKey,
      pluginId: input.plugin.pluginId,
      artifactFingerprint: input.plugin.artifactFingerprint,
      message: input.error.message,
    })
    yield* input.plugin.runtimePacks.closeAll.pipe(Effect.ignore)
    yield* failStreams(input.plugin, input.error)
    if (
      input.error instanceof ExecutionCellResourcePolicyError &&
      input.error.code === "resource_excess"
    )
      yield* input.plugin.host.end(
        new PluginHostEnded({
          pluginId: input.plugin.pluginId,
          processId: input.plugin.host.processId,
          requested: true,
          message: input.error.message,
        }),
      )
    yield* input.plugin.runtime.close(input.error.message).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(PLUGIN_CALL_DEADLINE_MS),
        orElse: () => Effect.void,
      }),
      Effect.ignore,
    )
    yield* Scope.close(input.plugin.scope, Exit.void)
  })
}

function signOfLife(plugin: LoadedPlugin) {
  return Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => Ref.set(plugin.lastSignOfLifeAt, now)),
  )
}

function whileShowingLife<A, E, R>(
  plugin: LoadedPlugin,
  effect: Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Ref.update(plugin.hostCallsInFlight, (count) => count + 1).pipe(
      Effect.andThen(signOfLife(plugin)),
    ),
    () => effect,
    () =>
      Ref.update(plugin.hostCallsInFlight, (count) => count - 1).pipe(
        Effect.andThen(signOfLife(plugin)),
      ),
  )
}

function untilSilent(input: {
  readonly plugin: LoadedPlugin
  readonly method: string
  readonly startedAt: number
}) {
  const silentForMs = Effect.gen(function* () {
    if ((yield* Ref.get(input.plugin.hostCallsInFlight)) > 0) return 0
    const lastSign = Math.max(
      input.startedAt,
      yield* Ref.get(input.plugin.lastSignOfLifeAt),
    )
    return (yield* Clock.currentTimeMillis) - lastSign
  })
  return silentForMs.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(PLUGIN_CALL_LIFE_CHECK_SPACING),
      until: (silent) => silent >= PLUGIN_CALL_SILENCE_LIMIT_MS,
    }),
    Effect.andThen(
      Effect.fail(
        new PluginCallDeadlineExceeded({
          pluginId: input.plugin.pluginId,
          method: input.method,
          deadlineMs: PLUGIN_CALL_SILENCE_LIMIT_MS,
          message: `Plugin "${input.plugin.pluginId}" showed no sign of life for ${PLUGIN_CALL_SILENCE_LIMIT_MS / 1000} seconds while answering ${input.method}, so the call was abandoned.`,
        }),
      ),
    ),
  )
}

function releaseHeldOnceIdle(plugin: LoadedPlugin) {
  return Ref.updateAndGet(plugin.idleTimes, (times) => times + 1).pipe(
    Effect.flatMap((idle) =>
      Effect.sleep(HELD_LAUNCHES_KEPT_WHILE_IDLE).pipe(
        Effect.andThen(
          Effect.all([
            Ref.get(plugin.activeRequests),
            Ref.get(plugin.idleTimes),
          ]),
        ),
        Effect.flatMap(([active, times]) =>
          active === 0 && times === idle
            ? plugin.runtimePacks.releaseHeld
            : Effect.void,
        ),
        Effect.forkIn(plugin.scope),
      ),
    ),
    Effect.asVoid,
  )
}

function sendRequest(input: {
  readonly plugin: LoadedPlugin
  readonly request: PluginRuntimeProtocolRequest
  readonly runtimeLogger: PluginRuntimeLoggerApi
  readonly responseDeadlineAtMs?: number
  readonly data?: PluginDataCall
}): Effect.Effect<PluginRuntimeProtocolResponse, Error> {
  return Effect.gen(function* () {
    const plugin = input.plugin
    const request = input.request
    if (yield* Ref.get(plugin.closed)) {
      return yield* Effect.fail(
        new Error(
          `Plugin "${plugin.pluginId}" was unloaded before it could answer ${request.method}.`,
        ),
      )
    }
    yield* incrementMemberCounter(plugin.memberRequestCounts, plugin.pluginKey)
    const startedAt = yield* Clock.currentTimeMillis
    const deadlineMs =
      typeof input.responseDeadlineAtMs === "number" &&
      Number.isFinite(input.responseDeadlineAtMs) &&
      input.responseDeadlineAtMs > 0
        ? Math.max(1, Math.ceil(input.responseDeadlineAtMs - startedAt))
        : null
    const fields = {
      scopeKey: plugin.scopeKey,
      requestId: request.id,
      method: request.method,
      pluginKey: plugin.pluginKey,
      target: requestTarget(request),
      operation: requestOperation(request),
    }
    yield* input.runtimeLogger.debug({ phase: "protocol.request", ...fields })
    const response = yield* Effect.acquireUseRelease(
      Ref.update(plugin.activeRequests, (count) => count + 1),
      () =>
        plugin.runtime.request(request, input.data).pipe(
          Effect.map(
            (result): PluginRuntimeProtocolResponse => ({
              id: request.id,
              ok: true,
              result,
            }),
          ),
          Effect.catch((failure) =>
            Effect.succeed<PluginRuntimeProtocolResponse>({
              id: request.id,
              ok: false,
              error: {
                code: failure.code,
                message: failure.message || "The plugin call failed.",
                data: failure.data,
              },
            }),
          ),
          (answered) =>
            deadlineMs === null
              ? answered.pipe(
                  Effect.raceFirst(
                    untilSilent({ plugin, method: request.method, startedAt }),
                  ),
                )
              : answered.pipe(
                  Effect.timeoutOrElse({
                    duration: Duration.millis(deadlineMs),
                    orElse: () =>
                      Effect.fail(
                        new PluginCallDeadlineExceeded({
                          pluginId: plugin.pluginId,
                          method: request.method,
                          deadlineMs,
                          message: `Plugin "${plugin.pluginId}" did not answer ${request.method} within ${deadlineMs} ms, so the call was abandoned.`,
                        }),
                      ),
                  }),
                ),
        ),
      () =>
        Ref.updateAndGet(plugin.activeRequests, (count) => count - 1).pipe(
          Effect.flatMap((active) =>
            active === 0 ? releaseHeldOnceIdle(plugin) : Effect.void,
          ),
        ),
    ).pipe(
      Effect.tapError((error) =>
        Effect.gen(function* () {
          yield* incrementMemberCounter(
            plugin.memberErrorCounts,
            plugin.pluginKey,
          )
          yield* input.runtimeLogger.error({
            phase: "protocol.timeout",
            ...fields,
            durationMs: (yield* Clock.currentTimeMillis) - startedAt,
            errorMessage: error.message,
          })
        }),
      ),
    )
    if (!response.ok) {
      yield* incrementMemberCounter(plugin.memberErrorCounts, plugin.pluginKey)
    }
    yield* input.runtimeLogger.debug({
      phase: "protocol.response",
      ...fields,
      durationMs: (yield* Clock.currentTimeMillis) - startedAt,
      ...(response.ok
        ? {}
        : {
            errorCode: response.error.code,
            errorMessage: response.error.message,
          }),
    })
    return response
  })
}

function recordRunPlugin(input: {
  readonly plugin: LoadedPlugin
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly activationEvent?: string
  readonly context?: GatewayRecord
}) {
  const runId = runIdFromContext(input.context)
  if (!runId) return Effect.void
  return Ref.update(input.plugin.runPlugins, (current) => {
    const next = new Map(current)
    const plugins = new Map(next.get(runId) ?? [])
    const existing = plugins.get(input.plugin.pluginKey)
    const activationEvents = new Set(existing?.activationEvents ?? [])
    if (input.activationEvent) activationEvents.add(input.activationEvent)
    plugins.set(input.plugin.pluginKey, {
      source: input.source,
      activationEvents,
    })
    next.set(runId, plugins)
    return next
  })
}

function recordRunStream(input: {
  readonly plugin: LoadedPlugin
  readonly streamId: string
  readonly context?: GatewayRecord
}) {
  const runId = runIdFromContext(input.context)
  if (!runId) return Effect.void
  return Ref.update(input.plugin.runStreams, (current) => {
    const next = new Map(current)
    const streams = new Map(next.get(runId) ?? [])
    streams.set(input.streamId, input.plugin.pluginKey)
    next.set(runId, streams)
    return next
  })
}

function forgetRunStream(input: {
  readonly plugin: LoadedPlugin
  readonly streamId: string
}) {
  return Ref.update(input.plugin.runStreams, (current) => {
    let changed = false
    const next = new Map(current)
    for (const [runId, streams] of current.entries()) {
      if (!streams.has(input.streamId)) continue
      const nextStreams = new Map(streams)
      nextStreams.delete(input.streamId)
      changed = true
      if (nextStreams.size === 0) next.delete(runId)
      else next.set(runId, nextStreams)
    }
    return changed ? next : current
  })
}

function deliverStreamFrame(input: {
  readonly plugin: LoadedPlugin
  readonly frame: PluginRuntimeProtocolStreamFrame
  readonly runtimeLogger: PluginRuntimeLoggerApi
}) {
  return Effect.gen(function* () {
    const stream = (yield* Ref.get(input.plugin.streams)).get(
      input.frame.streamId,
    )
    if (!stream) return
    if (input.frame.event === "error") {
      yield* input.runtimeLogger.error({
        phase: "service.stream.error",
        scopeKey: input.plugin.scopeKey,
        streamId: input.frame.streamId,
        seq: input.frame.seq,
        pluginKey: stream.pluginKey,
        pluginId: stream.pluginId,
        target: stream.target,
        operation: stream.operation,
        errorCode: input.frame.error?.code,
        errorMessage: input.frame.error?.message,
        errorData: input.frame.error?.data,
      })
    }
    yield* Queue.offer(stream.queue, input.frame).pipe(
      Effect.catch(() => Effect.void),
    )
    if (input.frame.event === "complete" || input.frame.event === "error") {
      yield* Ref.update(input.plugin.streams, (current) => {
        const next = new Map(current)
        next.set(input.frame.streamId, { ...stream, completed: true })
        return next
      })
    }
  })
}

function installScopedHostCallHandler<R>(input: {
  readonly plugin: LoadedPlugin
  readonly grantRef: string
  readonly handler?: PluginArtifactScopedHostCallHandler<R>
  readonly runtimePackOverride?: boolean
}) {
  const unresolvedHandler = input.handler
  if (!unresolvedHandler) return Effect.succeed(Effect.void)
  return Effect.gen(function* () {
    const handler = yield* bindScopedPluginHostCallHandler({
      handler: unresolvedHandler,
      runtimePackHandler: (hostCall) =>
        input.plugin.runtimePacks.handle({
          requestId: hostCall.requestId ?? requestId(),
          operation: hostCall.operation,
          request: hostCall.input,
        }),
      runtimePackOverride: input.runtimePackOverride,
    })
    const ended = yield* Deferred.make<void>()
    const installed = yield* Ref.modify(
      input.plugin.scopedHostCallHandlers,
      (current) => {
        if (current.has(input.grantRef)) return [false, current] as const
        const next = new Map(current)
        next.set(input.grantRef, { handler, ended })
        return [true, next] as const
      },
    )
    if (!installed) {
      return yield* Effect.fail(
        new Error(
          `Plugin host-call grant "${input.grantRef}" is already active.`,
        ),
      )
    }
    return Ref.update(input.plugin.scopedHostCallHandlers, (current) => {
      if (current.get(input.grantRef)?.handler !== handler) return current
      const next = new Map(current)
      next.delete(input.grantRef)
      return next
    }).pipe(Effect.andThen(Deferred.succeed(ended, undefined)), Effect.asVoid)
  })
}

function withScopedHostCallHandler<A, R>(input: {
  readonly plugin: LoadedPlugin
  readonly boundary: PluginArtifactProviderExecutionBoundary
  readonly grantRef: string
  readonly handler?: PluginArtifactScopedHostCallHandler<R>
  readonly effect: Effect.Effect<A, Error>
}) {
  if (!input.handler) return input.effect
  if (input.boundary === "packet_only") {
    return Effect.fail(
      new Error(
        "A scoped plugin host-call handler cannot be installed for a packet-only boundary.",
      ),
    )
  }
  return installScopedHostCallHandler({
    plugin: input.plugin,
    grantRef: input.grantRef,
    handler: input.handler,
  }).pipe(
    Effect.flatMap((release) => input.effect.pipe(Effect.ensuring(release))),
  )
}

export const pluginArtifactHostCallServiceFailClosedLayer = Layer.succeed(
  PluginArtifactHostCallService,
  PluginArtifactHostCallService.of({
    handle: (input) =>
      Effect.fail(
        new Error(
          `Plugin host call ${input.capability}.${input.operation} is not available.`,
        ),
      ),
  }),
)

const pluginArtifactHostRuntimePackBrokerFailClosedLayer = Layer.succeed(
  RuntimePackOperationBroker,
  RuntimePackOperationBroker.of({
    open: () =>
      Effect.fail(
        new RuntimePackOperationBrokerError({
          code: "offer_unavailable",
          message:
            "Runtime-pack operations are unavailable in this standalone plugin host.",
        }),
      ),
  }),
)

const pluginArtifactHostLayerBaseInternal = Layer.effect(
  PluginArtifactHost,
  Effect.gen(function* () {
    const manager = yield* ExecutionCellManager
    const cellResourcePolicy = yield* ExecutionCellResourcePolicy
    const runtimeLogger = yield* PluginRuntimeLogger
    const streamInputTimeouts = yield* PluginArtifactStreamInputTimeouts
    const hostCallService = yield* PluginArtifactHostCallService
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const cryptoService = yield* Crypto.Crypto
    const runtimePackBroker = yield* RuntimePackOperationBroker
    const runtimePackCellLease = yield* makeRuntimePackCellLeases
    const inProcessRuntimePackLeases = new Map<
      string,
      {
        readonly broker: RuntimePackPluginCellBrokerApi
        readonly scopeKey: string
        readonly ownerKey: string
        readonly pluginKey: string
        readonly pluginId: string
      }
    >()
    const closeInProcessRuntimePacks = (
      predicate: (entry: {
        readonly scopeKey: string
        readonly ownerKey: string
        readonly pluginKey: string
        readonly pluginId: string
      }) => boolean,
    ) =>
      Effect.forEach(
        [...inProcessRuntimePackLeases.entries()].filter(([, entry]) =>
          predicate(entry),
        ),
        ([key, entry]) => {
          inProcessRuntimePackLeases.delete(key)
          return entry.broker.closeAll.pipe(Effect.ignore)
        },
        { discard: true },
      )
    yield* Effect.addFinalizer(() => closeInProcessRuntimePacks(() => true))
    const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    const placementOf = (
      source: GatewayPluginArtifactRuntimeSource,
      target: PluginHostTarget,
    ) =>
      pluginHostPlacement({
        distribution,
        pluginId: source.pluginId,
        artifactFingerprint: source.artifactFingerprint,
        target,
      })
    const layerScope = yield* Effect.scope
    const layerContext = yield* Effect.context<
      FileSystem | Path | Crypto.Crypto
    >()
    const dataRoot = (yield* resolveOuterRuntimeRoots).dataRoot
    const loadFailureRoot = path.join(dataRoot, "plugin-loads")
    const resolveScopeKey = (scopeKey: string) =>
      resolvePluginArtifactScopeLocator({ scopeKey })
    const localComputerId = Option.isSome(localComputer)
      ? localComputer.value
          .current()
          .pipe(Effect.map((computer) => computer.computerId))
      : Effect.succeed("gateway")

    const strayErrorContext = yield* Effect.context()
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const report = (input: {
          readonly errorCode: "uncaught_exception" | "unhandled_rejection"
          readonly message: string
        }) => {
          Effect.runForkWith(strayErrorContext)(
            runtimeLogger.error({
              phase: "plugin.stray_error",
              errorCode: input.errorCode,
              errorMessage: `Code running in the gateway raised an error nothing handled, and Outer kept serving: ${input.message}`,
            }),
          )
        }
        const onException: NodeJS.UncaughtExceptionListener = (error) =>
          report({
            errorCode: "uncaught_exception",
            message: error.message,
          })
        const onRejection: NodeJS.UnhandledRejectionListener = (reason) =>
          report({
            errorCode: "unhandled_rejection",
            message: messageFromUnknown(reason),
          })
        process.on("uncaughtException", onException)
        process.on("unhandledRejection", onRejection)
        return { onException, onRejection }
      }),
      (handlers) =>
        Effect.sync(() => {
          const gatewayProcess: NodeJS.EventEmitter = process
          gatewayProcess.removeListener(
            "uncaughtException",
            handlers.onException,
          )
          gatewayProcess.removeListener(
            "unhandledRejection",
            handlers.onRejection,
          )
        }),
    )

    const importPluginModule = (source: GatewayPluginArtifactRuntimeSource) =>
      Effect.gen(function* () {
        const refused = (
          reason: PluginLoadRefused["reason"],
          message: string,
          cause?: unknown,
        ) =>
          new PluginLoadRefused({
            pluginId: source.pluginId,
            reason,
            message,
            ...(cause === undefined ? {} : { cause }),
          })
        const readArtifactFile = <A>(
          name: string,
          decode: (text: string) => Effect.Effect<A, Schema.SchemaError>,
        ) =>
          fileSystem.readFileString(path.join(source.artifactRoot, name)).pipe(
            Effect.mapError((cause) =>
              cause.reason._tag === "NotFound"
                ? refused(
                    "files_missing",
                    `${source.pluginId} has no ${name} at ${source.artifactRoot} yet, so it was not loaded.`,
                    cause,
                  )
                : refused(
                    "artifact_mismatch",
                    `${source.pluginId} could not read its ${name}, so it was not loaded: ${cause.message}`,
                    cause,
                  ),
            ),
            Effect.flatMap((text) =>
              decode(text).pipe(
                Effect.mapError((cause) =>
                  refused(
                    "artifact_mismatch",
                    `${source.pluginId} has a ${name} Outer cannot read, so it was not loaded.`,
                    cause,
                  ),
                ),
              ),
            ),
          )
        const sourceFolder = yield* isSourcePluginFolder(source.artifactRoot)
        const fromSource = sourceFolder
          ? yield* readSourcePluginArtifact(source.artifactRoot, {
              expectedFingerprint: sha256Fingerprint(
                source.artifactFingerprint,
              ).slice("sha256:".length),
            }).pipe(
              Effect.mapError((cause) =>
                cause instanceof SourcePluginCopyMismatch
                  ? refused(
                      "artifact_mismatch",
                      `The files of ${source.pluginId} do not match the version Outer installed, so it was not loaded.`,
                      cause,
                    )
                  : refused(
                      "load_failed",
                      `${source.pluginId} failed to load: ${messageFromUnknown(cause)}`,
                      cause,
                    ),
              ),
            )
          : null
        if (
          fromSource !== null &&
          (fromSource.artifact.manifest.id !== source.pluginId ||
            sha256Fingerprint(
              fromSource.artifact.integrity.artifactFingerprint,
            ) !== sha256Fingerprint(source.artifactFingerprint))
        )
          return yield* Effect.fail(
            refused(
              "artifact_mismatch",
              `The files of ${source.pluginId} do not match the version Outer installed, so it was not loaded.`,
            ),
          )
        const manifest =
          fromSource !== null
            ? fromSource.artifact.manifest
            : yield* Effect.gen(function* () {
                const manifest = yield* readArtifactFile(
                  "plugin.json",
                  decodeLoadedManifest,
                )
                const apiRefusal =
                  manifest.protocol.name === PLUGIN_API_NAME
                    ? pluginApiRefusal({
                        plugin: source.pluginId,
                        builtFor: manifest.protocol.version,
                      })
                    : `${source.pluginId} speaks ${manifest.protocol.name}, not the Outer plugin API, so it was not loaded.`
                if (apiRefusal !== null)
                  return yield* Effect.fail(
                    refused("api_version_unsupported", apiRefusal),
                  )
                const integrity = yield* readArtifactFile(
                  "integrity.json",
                  decodeLoadedIntegrity,
                )
                if (
                  manifest.id !== source.pluginId ||
                  manifest.entrypoint !== source.entrypoint ||
                  sha256Fingerprint(integrity.artifactFingerprint) !==
                    sha256Fingerprint(source.artifactFingerprint)
                ) {
                  return yield* Effect.fail(
                    refused(
                      "artifact_mismatch",
                      `The files of ${source.pluginId} do not match the version Outer installed, so it was not loaded.`,
                    ),
                  )
                }
                return manifest
              })
        if (yield* pluginCopyChanged(source.artifactRoot))
          return yield* Effect.fail(
            refused(
              "artifact_mismatch",
              `The files of ${source.pluginId} on this computer changed after Outer checked them against its pin, so it was not loaded.`,
            ),
          )
        const segment = yield* durableRuntimePathSegment(
          `${artifactPluginKey(source)}@${sha256Fingerprint(source.artifactFingerprint)}`,
          "plugin-load",
        )
        const markerPath = path.join(loadFailureRoot, `${segment}.json`)
        yield* runtimeLogger.info({
          phase: "plugin.load.start",
          pluginKey: artifactPluginKey(source),
          pluginId: source.pluginId,
          artifactRoot: source.artifactRoot,
          entrypoint: source.entrypoint,
        })
        const entryTarget: PluginHostTarget =
          fromSource !== null
            ? fromSource.target
            : {
                kind: "built",
                modulePath: path.resolve(
                  source.artifactRoot,
                  source.entrypoint,
                ),
              }
        const preparedModule = pluginModuleOnHostRuntime({
          distribution,
          pluginId: source.pluginId,
          artifactFingerprint: source.artifactFingerprint,
        })
        const target: PluginHostTarget =
          fromSource === null && Option.isSome(preparedModule)
            ? {
                kind: "plugin-module",
                modulePath: path.resolve(
                  source.artifactRoot,
                  preparedModule.value,
                ),
              }
            : entryTarget
        const hostKey = pluginHostKey({
          target: entryTarget,
          artifactFingerprint: sha256Fingerprint(source.artifactFingerprint),
        })
        const guarded = yield* withPluginLoadPolicy({
          markerPath,
          pluginId: source.pluginId,
          deferSuccess: true,
          load: acquirePluginHost({
            key: hostKey,
            pluginId: source.pluginId,
            target,
            placement: placementOf(source, target),
          }),
        }).pipe(
          Effect.tapError((cause) =>
            runtimeLogger.error({
              phase: "plugin.load.fail",
              pluginKey: artifactPluginKey(source),
              pluginId: source.pluginId,
              errorMessage: messageFromUnknown(cause),
            }),
          ),
          Effect.mapError((cause) =>
            refused(
              cause instanceof PluginLoadSkipped
                ? "skipped_after_failed_loads"
                : "load_failed",
              cause instanceof PluginLoadSkipped
                ? cause.message
                : `${source.pluginId} failed to load: ${messageFromUnknown(cause)}`,
              cause,
            ),
          ),
        )
        yield* runtimeLogger.info({
          phase: "plugin.load.ok",
          pluginKey: artifactPluginKey(source),
          pluginId: source.pluginId,
          pid: guarded.value.processId,
          processTitle: guarded.value.processTitle,
        })
        return {
          target,
          hostKey,
          placement: placementOf(source, target),
          runtimePacks: manifest.runtimePacks ?? [],
          setsUpComputers: manifest.computerSetup !== undefined,
          loadMarker: guarded.marker,
        } satisfies LoadedPluginModule
      })

    const modules = yield* Ref.make(
      new Map<
        string,
        Deferred.Deferred<LoadedPluginModule, PluginLoadRefused>
      >(),
    )
    const failedModules = new Map<string, string>()
    const loadPluginModule = (source: GatewayPluginArtifactRuntimeSource) =>
      Effect.gen(function* () {
        const key = canonicalJson([
          source.artifactRoot,
          source.entrypoint,
          sha256Fingerprint(source.artifactFingerprint),
        ])
        const fresh = yield* Deferred.make<
          LoadedPluginModule,
          PluginLoadRefused
        >()
        const [deferred, owner] = yield* Ref.modify(
          modules,
          (
            current,
          ): [
            readonly [
              Deferred.Deferred<LoadedPluginModule, PluginLoadRefused>,
              boolean,
            ],
            Map<
              string,
              Deferred.Deferred<LoadedPluginModule, PluginLoadRefused>
            >,
          ] => {
            const existing = current.get(key)
            if (existing) return [[existing, false], current]
            const next = new Map(current)
            next.set(key, fresh)
            return [[fresh, true], next]
          },
        )
        if (owner) {
          const loaded = yield* Effect.exit(
            importPluginModule(source).pipe(
              Effect.provide(layerContext),
              Effect.catchCause((cause) => {
                if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
                const failure = Cause.squash(cause)
                return Effect.fail(
                  failure instanceof PluginLoadRefused
                    ? failure
                    : new PluginLoadRefused({
                        pluginId: source.pluginId,
                        reason: "load_failed",
                        message: `${source.pluginId} failed to load: ${messageFromUnknown(failure)}`,
                        cause: failure,
                      }),
                )
              }),
            ),
          )
          const interrupted =
            Exit.isFailure(loaded) && Cause.hasInterruptsOnly(loaded.cause)
          if (
            interrupted ||
            (Exit.isFailure(loaded) &&
              Option.exists(
                Exit.findErrorOption(loaded),
                (refusal) => refusal.reason === "files_missing",
              ))
          )
            yield* Ref.update(modules, (current) => {
              if (current.get(key) !== deferred) return current
              const next = new Map(current)
              next.delete(key)
              return next
            })
          else if (Exit.isFailure(loaded))
            failedModules.set(key, source.pluginId)
          yield* Deferred.done(deferred, loaded)
        }
        return yield* Deferred.await(deferred)
      })

    const routeHostCall = (input: {
      readonly plugin: LoadedPlugin
      readonly hostCall: HostCallRequest
    }): Effect.Effect<HostCallResponse, never, Crypto.Crypto> =>
      Effect.gen(function* () {
        const hostCallId = `host_${yield* cryptoService.randomUUIDv4}`
        const boundary = input.plugin.hostCallBoundary
        const grantRef = input.hostCall.context?.grantRef
        const scopedGrant =
          typeof grantRef === "string"
            ? (yield* Ref.get(input.plugin.scopedHostCallHandlers)).get(
                grantRef,
              )
            : undefined
        const scopedHandler = scopedGrant?.handler
        const grantedHostCall =
          scopedHandler !== undefined &&
          (boundary === "declared" ||
            (typeof boundary === "object" &&
              boundary.allowedHostCalls.some(
                (allowed) =>
                  allowed.capability === input.hostCall.capability &&
                  allowed.operation === input.hostCall.operation,
              )))
        if (
          boundary === "packet_only" ||
          (typeof boundary === "object" && !grantedHostCall)
        ) {
          return {
            ok: false,
            error: {
              message:
                boundary === "packet_only"
                  ? "Nested host calls are forbidden for packet-only provider evaluation."
                  : "Nested host call is outside the exact scoped provider grant.",
              code: "HOST_CALL_DENIED",
              data: {
                capability: input.hostCall.capability,
                operation: input.hostCall.operation,
              },
            },
          } satisfies HostCallResponse
        }
        const placeAdmission: PlaceHostBrokerAdmission | undefined =
          input.hostCall.capability === "host.place"
            ? {
                caller: {
                  pluginId: input.plugin.pluginId,
                  pluginKey: input.plugin.pluginKey,
                  artifactFingerprint: input.plugin.artifactFingerprint,
                  artifactRoot: input.plugin.artifactRoot,
                  principalFingerprint: input.plugin.key,
                  computerId: yield* localComputerId,
                  privateStateRoot: path.join(
                    dataRoot,
                    "native-host-brokers",
                    yield* durableRuntimePathSegment(
                      input.plugin.pluginId,
                      "native-host-broker",
                    ),
                  ),
                },
                runtimePacks: input.plugin.runtimePacks.grants,
                executeRuntimePack: (request) =>
                  input.plugin.runtimePacks
                    .handle({
                      requestId: `native-host-broker:${hostCallId}`,
                      operation: "execute",
                      request,
                    })
                    .pipe(
                      Effect.flatMap(
                        Schema.decodeUnknownEffect(
                          PlaceHostRuntimePackResultSchema,
                        ),
                      ),
                    ),
              }
            : undefined
        const hostCallInput: PluginArtifactHostCallInput = {
          scopeKey: input.plugin.scopeKey,
          requestId: hostCallId,
          identity: {
            pluginId: input.plugin.pluginId,
            pluginKey: input.plugin.pluginKey,
            artifactFingerprint: input.plugin.artifactFingerprint,
            principalFingerprint: input.plugin.key,
            authority: input.plugin.authority,
          },
          capability: input.hostCall.capability,
          operation: input.hostCall.operation,
          input: input.hostCall.input,
          context: input.hostCall.context,
          placeAdmission,
        }
        const handler: PluginArtifactScopedHostCallHandler =
          scopedHandler ??
          (input.hostCall.capability === "host.runtime-pack"
            ? ({ operation, input: request }) =>
                input.plugin.runtimePacks.handle({
                  requestId: hostCallId,
                  operation,
                  request,
                })
            : hostCallService.handle)
        const handled = handler(hostCallInput).pipe(
          Scope.provide(input.plugin.scope),
          Effect.withSpan(
            `plugin_host_call.${input.hostCall.capability}.${input.hostCall.operation}`,
            { attributes: hostCallSpanAttributes(input.hostCall) },
          ),
        )
        return yield* (
          scopedGrant === undefined
            ? handled
            : handled.pipe(
                Effect.raceFirst(
                  Deferred.await(scopedGrant.ended).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error(
                          "The plugin call this host call belonged to has ended, so the host call was stopped.",
                        ),
                      ),
                    ),
                  ),
                ),
              )
        ).pipe(Effect.map((result): HostCallResponse => ({ ok: true, result })))
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed<HostCallResponse>({
            ok: false,
            error: {
              message: messageFromUnknown(error),
              code: "HOST_CALL_FAILED",
              data: errorDataRecord(error),
            },
          }),
        ),
      )

    const instantiate = (input: {
      readonly source: GatewayPluginArtifactRuntimeSource
      readonly module: LoadedPluginModule
      readonly key: string
      readonly scopeKey: string
      readonly authority: RuntimeExecutableAuthorityScope
      readonly hostCallBoundary: LoadedPluginHostCallBoundary
      readonly runtimePacks: RuntimePackPluginCellBrokerApi
    }) =>
      Effect.gen(function* () {
        const recordStartFailure = (refusal: PluginLoadRefused) =>
          writePluginLoadFailure({
            markerPath: input.module.loadMarker.path,
            pluginId: input.source.pluginId,
            failures: input.module.loadMarker.failures + 1,
            reason: refusal.message,
          })
        const host = yield* acquirePluginHost({
          key: input.module.hostKey,
          pluginId: input.source.pluginId,
          target: input.module.target,
          placement: input.module.placement,
        }).pipe(
          Effect.mapError(
            (failure) =>
              new PluginLoadRefused({
                pluginId: input.source.pluginId,
                reason: "load_failed",
                message: `${input.source.pluginId} failed to load: ${failure.message}`,
                cause: failure,
              }),
          ),
          Effect.tapError(recordStartFailure),
        )
        const scope = yield* Scope.fork(layerScope)
        let plugin: LoadedPlugin | null = null
        let emission: Promise<void> = Promise.resolve()
        const runEffect = Effect.runPromiseWith(layerContext)
        const handlers: PluginHostInstanceHandlers = {
          streamFrame: (emitted) => {
            const current = plugin
            const frame = decodeStreamFrameOption(emitted)
            if (!current) return
            emission = emission.then(() =>
              runEffect(
                Option.isSome(frame)
                  ? signOfLife(current).pipe(
                      Effect.andThen(
                        deliverStreamFrame({
                          plugin: current,
                          frame: frame.value,
                          runtimeLogger,
                        }),
                      ),
                    )
                  : runtimeLogger.error({
                      phase: "service.stream.error",
                      scopeKey: current.scopeKey,
                      pluginKey: current.pluginKey,
                      pluginId: current.pluginId,
                      errorMessage:
                        "The plugin emitted a malformed stream frame.",
                    }),
              ),
            )
          },
          hostCall: (requested) =>
            Effect.suspend((): Effect.Effect<PluginHostCallOutcome> => {
              const current = plugin
              const hostCall = decodeHostCallRequestOption(requested)
              if (!current)
                return Effect.succeed({
                  ok: false,
                  error: {
                    message: "A plugin cannot call Outer while it is loading.",
                  },
                })
              if (Option.isNone(hostCall))
                return Effect.succeed({
                  ok: false,
                  error: {
                    message: "A plugin asked Outer with a malformed host call.",
                  },
                })
              return whileShowingLife(
                current,
                routeHostCall({ plugin: current, hostCall: hostCall.value }),
              ).pipe(
                Effect.provide(layerContext),
                Effect.map(
                  (response): PluginHostCallOutcome =>
                    response.ok
                      ? { ok: true, result: response.result }
                      : { ok: false, error: response.error },
                ),
              )
            }),
          ended: (reason) =>
            Effect.suspend(() => {
              const current = plugin
              if (!current) return Effect.void
              const cause = new Error(reason.message)
              return (
                reason.requested
                  ? cellResourcePolicy.invalidate({
                      predicate: (descriptor) =>
                        descriptor.principalFingerprint === current.key,
                      reason: cause,
                    })
                  : cellResourcePolicy.recordFailure({
                      principalFingerprint: current.key,
                      failureKind: "crash",
                      reason: cause,
                    })
              ).pipe(Effect.ignore)
            }),
        }
        const runtime = yield* host.open(handlers).pipe(
          Effect.mapError(
            (failure) =>
              new PluginLoadRefused({
                pluginId: input.source.pluginId,
                reason: "load_failed",
                message: `${input.source.pluginId} failed to start: ${failure.message}`,
                cause: failure,
              }),
          ),
          Effect.tapError(recordStartFailure),
          Effect.onError(() => Scope.close(scope, Exit.void)),
        )
        yield* clearPluginLoadFailure(input.module.loadMarker)
        const runPlugins: ActiveRunPlugins = new Map()
        const loaded: LoadedPlugin = {
          [LoadedPluginTypeId]: LoadedPluginTypeId,
          key: input.key,
          scopeKey: input.scopeKey,
          pluginKey: artifactPluginKey(input.source),
          pluginId: input.source.pluginId,
          artifactFingerprint: sha256Fingerprint(
            input.source.artifactFingerprint,
          ),
          artifactRoot: input.source.artifactRoot,
          authority: input.authority,
          host,
          runtime,
          runtimePacks: input.runtimePacks,
          hostCallBoundary: input.hostCallBoundary,
          scope,
          closed: yield* Ref.make(false),
          activeRequests: yield* Ref.make(0),
          idleTimes: yield* Ref.make(0),
          hostCallsInFlight: yield* Ref.make(0),
          lastSignOfLifeAt: yield* Ref.make(yield* Clock.currentTimeMillis),
          streams: yield* Ref.make(new Map<string, ActiveServiceStream>()),
          runPlugins: yield* Ref.make(runPlugins),
          runStreams: yield* Ref.make(new Map<string, Map<string, string>>()),
          memberRequestCounts: yield* Ref.make<Record<string, number>>({}),
          memberErrorCounts: yield* Ref.make<Record<string, number>>({}),
          scopedHostCallHandlers: yield* Ref.make(
            new Map<
              string,
              {
                readonly handler: PluginArtifactScopedHostCallHandler
                readonly ended: Deferred.Deferred<void>
              }
            >(),
          ),
        }
        plugin = loaded
        yield* runtimeLogger.info({
          phase: "plugin.admit",
          pluginKey: loaded.pluginKey,
          pluginId: loaded.pluginId,
          scopeKey: input.scopeKey,
          principalFingerprint: input.key,
          artifactFingerprint: loaded.artifactFingerprint,
          artifactRoot: input.source.artifactRoot,
          entrypoint: input.source.entrypoint,
          pid: host.processId,
          processTitle: host.processTitle,
        })
        return loaded
      })

    const openRuntimePacks = (input: {
      readonly source: GatewayPluginArtifactRuntimeSource
      readonly module: LoadedPluginModule
      readonly key: string
      readonly scopeKey: string
      readonly selectedComputerId: string
      readonly authority: RuntimeExecutableAuthorityScope
      readonly runtimePackAdmission?: RuntimePackPluginCellAttemptAdmission
    }) =>
      Effect.gen(function* () {
        if (
          input.runtimePackAdmission !== undefined ||
          input.module.runtimePacks.length === 0
        ) {
          return yield* makeRuntimePackPluginCellBroker({
            scopeKey: input.scopeKey,
            principalFingerprint: input.key,
            operationLease: null,
          })
        }
        const ownerPrincipal =
          input.authority.kind === "owner" || input.authority.kind === "space"
            ? input.authority.ownerPrincipal
            : input.authority.kind === "attempt"
              ? (input.authority.ownerPrincipal ?? null)
              : null
        if (ownerPrincipal === null) {
          return yield* Effect.fail(
            new Error(
              `Plugin "${input.source.pluginId}" needs runtime packs, but its scope has no owner to admit them for.`,
            ),
          )
        }
        const stableIdentity = (
          prefix: string,
          value: Parameters<typeof executionFingerprint>[0],
        ) => `${prefix}.${executionFingerprint(value).slice("sha256:".length)}`
        const childEnvironment = (input.source.runtimePacks ?? []).flatMap(
          (requirement) =>
            requirement.environment
              ? [
                  {
                    packId: requirement.packId,
                    entrypoint: requirement.entrypoint,
                    environment: requirement.environment,
                  },
                ]
              : [],
        )
        const providesPlaces =
          sourceProviderCapabilities(input.source, "place").length > 0
        if (
          providesPlaces &&
          !(yield* runtimePacksLanded({
            pluginId: input.source.pluginId,
            requirements: input.module.runtimePacks,
          }))
        )
          return yield* Effect.fail(
            new Error(
              `Plugin "${input.source.pluginId}" waits for its place to be provisioned before its runtime packs open.`,
            ),
          )
        const loadId = yield* cryptoService.randomUUIDv4
        return yield* runtimePackBroker
          .open({
            ownerPrincipal,
            owner: {
              operationKind: "plugin-cell",
              operationId: stableIdentity("plugin-cell", {
                pluginId: input.source.pluginId,
                key: input.key,
                selectedComputerId: input.selectedComputerId,
                loadId,
              }),
              spaceId: stableIdentity(
                "space",
                input.authority.kind === "space" ||
                  input.authority.kind === "attempt"
                  ? (input.authority.spaceId ?? input.scopeKey)
                  : input.scopeKey,
              ),
            },
            requirements: input.module.runtimePacks,
            trigger:
              providesPlaces || input.module.setsUpComputers
                ? "composition-change"
                : "operation-admission",
            ...(childEnvironment.length > 0 ? { childEnvironment } : {}),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new Error(
                  `Plugin "${input.source.pluginId}" could not converge its runtime packs on computer ${input.selectedComputerId}: ${runtimePackConvergenceCauseSummary(cause)}`,
                  { cause },
                ),
            ),
          )
      }).pipe(Effect.provide(layerContext))

    const pluginCandidate = (input: {
      readonly source: GatewayPluginArtifactRuntimeSource
      readonly scopeKey: string
      readonly ownerKey: string
      readonly executionBoundary: PluginArtifactProviderExecutionBoundary
      readonly runtimePackAdmission?: RuntimePackPluginCellAttemptAdmission
    }) =>
      Effect.gen(function* () {
        const module = yield* loadPluginModule(input.source)
        const authority = yield* decodeExecutionCellAuthorityScopeKey(
          input.scopeKey,
        )
        const pluginKey = artifactPluginKey(input.source)
        const artifactFingerprint = sha256Fingerprint(
          input.source.artifactFingerprint,
        )
        const selectedComputerId =
          input.runtimePackAdmission?.binding.selectedComputerId ??
          (yield* localComputerId)
        const key = executionFingerprint({
          kind: "plugin-host",
          scopeKey: input.scopeKey,
          selectedComputerId,
          pluginKey,
          artifactFingerprint,
          executionBoundaryClass: executionBoundaryReplacementClass(
            input.executionBoundary,
          ),
          ...(input.runtimePackAdmission
            ? { runtimePackAdmission: input.runtimePackAdmission }
            : {}),
        })
        const forgetLoadMarker = fileSystem
          .remove(module.loadMarker.path, { force: true })
          .pipe(Effect.ignore)
        const started = yield* Ref.make(false)
        const runtimePacks = yield* runtimePackCellLease(
          key,
          openRuntimePacks({
            source: input.source,
            module,
            key,
            scopeKey: input.scopeKey,
            selectedComputerId,
            authority,
            ...(input.runtimePackAdmission
              ? { runtimePackAdmission: input.runtimePackAdmission }
              : {}),
          }),
        ).pipe(Effect.tapError(() => forgetLoadMarker))
        const descriptor: ExecutionCellDescriptor = {
          principalFingerprint: key,
          replacementGroupFingerprint: executionFingerprint({
            kind: "plugin-host",
            scopeKey: input.scopeKey,
            pluginKey,
            executionBoundaryClass: executionBoundaryReplacementClass(
              input.executionBoundary,
            ),
          }),
          imageFingerprint: artifactFingerprint,
          memberPluginKeys: [pluginKey],
          scopeKey: input.scopeKey,
          ownerKey: input.ownerKey,
          runtimePackBindings: [
            ...new Set([
              ...runtimePacks.grants.map(
                (grant) => grant.resolutionSetFingerprint,
              ),
              ...(input.runtimePackAdmission
                ? [input.runtimePackAdmission.binding.resolutionSetFingerprint]
                : []),
            ]),
          ]
            .sort()
            .map((resolutionSetFingerprint) => ({
              selectedComputerId,
              resolutionSetFingerprint,
            })),
          executionIdentity: {
            providerFingerprint: executionFingerprint({
              kind: "plugin-host",
            }),
            locusFingerprint: executionFingerprint({
              kind: "gateway",
              computerId: selectedComputerId,
            }),
            profileFingerprint: executionFingerprint({
              kind: "plugin-host",
            }),
            workspaceLeaseFingerprint: null,
            custody: "validator_constructed",
            offerGeneration: null,
          },
          resourcePolicy: cellResourcePolicy.resolvePolicy({
            policyClass: pluginPolicyClass({
              source: input.source,
              scopeKey: input.scopeKey,
            }),
            requestedIdleTimeoutMs: sourceIdleTimeoutMs(input.source),
          }),
        }
        const candidate: ExecutionCellCandidate = {
          descriptor,
          start: Ref.set(started, true).pipe(
            Effect.andThen(
              instantiate({
                source: input.source,
                module,
                key,
                scopeKey: input.scopeKey,
                authority,
                hostCallBoundary: loadedPluginHostCallBoundary(
                  input.executionBoundary,
                ),
                runtimePacks,
              }).pipe(
                Effect.provide(layerContext),
                Effect.map((plugin) => ({
                  value: plugin,
                  observe: Effect.all({
                    activeRequests: Ref.get(plugin.activeRequests),
                    streams: Ref.get(plugin.streams),
                    runPlugins: Ref.get(plugin.runPlugins),
                    closed: Ref.get(plugin.closed),
                    memberRequestCounts: Ref.get(plugin.memberRequestCounts),
                    memberErrorCounts: Ref.get(plugin.memberErrorCounts),
                  }).pipe(
                    Effect.map((observed) => {
                      const memberDemand: Record<string, number> = {}
                      for (const plugins of observed.runPlugins.values()) {
                        for (const runPluginKey of plugins.keys()) {
                          memberDemand[runPluginKey] =
                            (memberDemand[runPluginKey] ?? 0) + 1
                        }
                      }
                      return {
                        activeRequests: observed.activeRequests,
                        activeStreams: [...observed.streams.values()].filter(
                          (stream) => !stream.completed,
                        ).length,
                        memberDemand,
                        memberHealth: {
                          [pluginKey]: observed.closed
                            ? ("unhealthy" as const)
                            : ("healthy" as const),
                        },
                        memberRequestCounts: observed.memberRequestCounts,
                        memberErrorCounts: observed.memberErrorCounts,
                      }
                    }),
                  ),
                  sampleResources: plugin.host.sample,
                  shutdown: (reason: Error) =>
                    unloadPlugin({ plugin, error: reason, runtimeLogger }),
                })),
                Effect.tapError(() =>
                  runtimePacks.closeAll.pipe(Effect.ignore),
                ),
              ),
            ),
          ),
          releaseCandidate: runtimePacks.closeAll.pipe(
            Effect.ignore,
            Effect.andThen(Ref.get(started)),
            Effect.flatMap((ran) => (ran ? Effect.void : forgetLoadMarker)),
          ),
        }
        return candidate
      })

    const acquirePluginLoaded = (input: {
      readonly runtimePackAdmission?: RuntimePackPluginCellAttemptAdmission
      readonly source: GatewayPluginArtifactRuntimeSource
      readonly scopeKey: string
      readonly prewarmDemand?: ExecutionCellPrewarmDemand
      readonly executionBoundary?: PluginArtifactProviderExecutionBoundary
    }): Effect.Effect<LoadedPluginLease, Error> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const scopeKey = yield* resolveScopeKey(input.scopeKey)
          const ownerKey = executionCellOwnerKey(scopeKey)
          if (!ownerKey) {
            return yield* Effect.fail(
              new Error(
                `Plugin scope ${scopeKey} does not bind one exact owner authority.`,
              ),
            )
          }
          const candidate = yield* restore(
            pluginCandidate({
              source: input.source,
              scopeKey,
              ownerKey,
              executionBoundary: input.executionBoundary ?? "declared",
              ...(input.runtimePackAdmission
                ? { runtimePackAdmission: input.runtimePackAdmission }
                : {}),
            }),
          )
          const lease = yield* restore(
            input.prewarmDemand
              ? cellResourcePolicy
                  .prewarm({
                    candidate,
                    demand: { ...input.prewarmDemand, scopeKey },
                  })
                  .pipe(Effect.map((cell) => ({ cell, release: Effect.void })))
              : cellResourcePolicy.acquireLease({ candidate }),
          )
          const plugin = yield* decodeLoadedPlugin(lease.cell.value)
          return { plugin, release: lease.release }
        }),
      )
    const loadPlugin = (input: Parameters<typeof acquirePluginLoaded>[0]) =>
      Effect.acquireRelease(
        acquirePluginLoaded(input),
        (lease) => lease.release,
      ).pipe(Effect.map((lease) => lease.plugin))

    const loadedPlugins = (cells: ExecutionCellManagerApi) =>
      cells.list.pipe(
        Effect.map((listed) =>
          listed.flatMap((cell) =>
            isLoadedPlugin(cell.value) ? [cell.value] : [],
          ),
        ),
      )
    const deactivateLoaded = (input: {
      readonly plugins: ReadonlyArray<LoadedPlugin>
      readonly reason: Error
    }) =>
      Effect.gen(function* () {
        for (const listed of input.plugins) {
          const lease = yield* manager.acquireExistingLease(listed.key)
          if (!lease) continue
          const plugin = yield* decodeLoadedPlugin(lease.cell.value)
          yield* Effect.exit(
            sendRequest({
              plugin,
              runtimeLogger,
              request: {
                id: requestId(),
                method: "deactivate",
                params: {
                  context: contextWithPermissions({}, [], plugin.runtimePacks),
                },
              },
            }),
          ).pipe(Effect.ensuring(lease.release))
          yield* cellResourcePolicy.invalidate({
            predicate: (descriptor) =>
              descriptor.principalFingerprint === plugin.key,
            reason: input.reason,
          })
        }
      })
    const findStreamPlugin = (input: {
      readonly source: GatewayPluginArtifactRuntimeSource
      readonly scopeKey: string
      readonly streamId: string
    }) =>
      Effect.gen(function* () {
        const scopeKey = yield* resolveScopeKey(input.scopeKey)
        const pluginKey = artifactPluginKey(input.source)
        for (const plugin of yield* loadedPlugins(manager)) {
          if (plugin.scopeKey !== scopeKey || (yield* Ref.get(plugin.closed)))
            continue
          const stream = (yield* Ref.get(plugin.streams)).get(input.streamId)
          if (stream?.pluginKey === pluginKey) return { plugin, stream }
        }
        return null
      })
    const requireStreamPlugin = (
      input: Parameters<typeof findStreamPlugin>[0],
    ) =>
      findStreamPlugin(input).pipe(
        Effect.flatMap((found) =>
          found
            ? Effect.succeed(found)
            : Effect.fail(
                new Error("Provider stream is absent from its loaded plugin."),
              ),
        ),
      )
    const activateFor = (input: {
      readonly plugin: LoadedPlugin
      readonly source: GatewayPluginArtifactRuntimeSource
      readonly activationEvent: string | null
      readonly context: GatewayRecord
      readonly runContext?: GatewayRecord
    }) =>
      Effect.gen(function* () {
        if (!input.activationEvent) return yield* Effect.void
        const activation = yield* sendRequest({
          plugin: input.plugin,
          runtimeLogger,
          request: {
            id: requestId(),
            method: "activate",
            params: {
              activationEvent: input.activationEvent,
              context: input.context,
            },
          },
        })
        if (!activation.ok) {
          return yield* Effect.fail(new Error(activation.error.message))
        }
        yield* recordRunPlugin({
          plugin: input.plugin,
          source: input.source,
          activationEvent: input.activationEvent,
          ...(input.runContext ? { context: input.runContext } : {}),
        })
        return yield* Effect.void
      })
    const missingProvider = (
      source: GatewayPluginArtifactRuntimeSource,
      target: PluginRuntimeProtocolProviderTarget,
    ) =>
      new Error(
        `Plugin artifact "${source.pluginId}" does not declare ${target.kind} provider "${target.providerId}".`,
      )
    const boundaryErrorData = (input: {
      readonly source: GatewayPluginArtifactRuntimeSource
      readonly target: PluginRuntimeProtocolProviderTarget
    }) => ({
      pluginId: input.source.pluginId,
      providerId: input.target.providerId,
      targetKind: input.target.kind,
    })

    return PluginArtifactHost.of({
      acquireProviderCustody: (input) =>
        acquirePluginLoaded(input).pipe(
          Effect.map((lease) => ({ release: lease.release })),
        ),
      prewarm: (input) =>
        loadPlugin({
          source: input.source,
          scopeKey: input.scopeKey,
          prewarmDemand: { ...input.demand, scopeKey: input.scopeKey },
        }).pipe(Effect.asVoid, Effect.scoped),
      activate: (input) =>
        Effect.gen(function* () {
          yield* assertActivationEvent({
            source: input.source,
            activationEvent: input.activationEvent,
          })
          const permissions = activationPermissions({
            source: input.source,
            activationEvent: input.activationEvent,
          })
          yield* assertDeclaredPermissions({
            source: input.source,
            permissions,
            label: `activation "${input.activationEvent}"`,
          })
          const plugin = yield* loadPlugin(input)
          yield* runtimeLogger.info({
            phase: "plugin.activate",
            pluginKey: plugin.pluginKey,
            pluginId: input.source.pluginId,
            scopeKey: input.scopeKey,
            operation: input.activationEvent,
            artifactFingerprint: plugin.artifactFingerprint,
          })
          const activation = yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "activate",
              params: {
                activationEvent: input.activationEvent,
                context: contextWithPermissions(
                  input.context,
                  permissions,
                  plugin.runtimePacks,
                ),
              },
            },
          })
          if (activation.ok) {
            yield* recordRunPlugin({
              plugin,
              source: input.source,
              activationEvent: input.activationEvent,
              ...(input.context ? { context: input.context } : {}),
            })
          }
          return activation
        }).pipe(Effect.scoped),
      callTool: (input) =>
        Effect.gen(function* () {
          const tool = matchingTool(input.source, input.toolId)
          if (!tool) {
            return yield* Effect.fail(
              new Error(
                `Plugin artifact "${input.source.pluginId}" does not declare tool "${input.toolId}".`,
              ),
            )
          }
          const permissions = contributionPermissions(tool)
          yield* assertDeclaredPermissions({
            source: input.source,
            permissions,
            label: `tool "${input.toolId}"`,
          })
          const plugin = yield* loadPlugin(input)
          const context = contextWithPermissions(
            input.context,
            permissions,
            plugin.runtimePacks,
          )
          const activationEvent = `onTool:${input.toolId}`
          yield* activateFor({
            plugin,
            source: input.source,
            activationEvent: input.source.activationEvents.includes(
              activationEvent,
            )
              ? activationEvent
              : null,
            context,
            ...(input.context ? { runContext: input.context } : {}),
          })
          return yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "callTool",
              params: { toolId: input.toolId, input: input.input, context },
            },
          })
        }).pipe(Effect.scoped),
      handleEvent: (input) =>
        Effect.gen(function* () {
          const plugin = yield* loadPlugin(input)
          return yield* sendRequest({
            plugin,
            runtimeLogger,
            data: input.data,
            request: {
              id: requestId(),
              method: "handleEvent",
              params: {
                event: input.event,
                context: contextWithPermissions(
                  input.context,
                  [],
                  plugin.runtimePacks,
                ),
              },
            },
          })
        }).pipe(Effect.scoped),
      runUserAction: (input) =>
        Effect.gen(function* () {
          const plugin = yield* loadPlugin(input)
          return yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "runUserAction",
              params: {
                actionId: input.actionId,
                ...(input.actionInput === undefined
                  ? {}
                  : { input: input.actionInput }),
                context: contextWithPermissions(
                  input.context,
                  [],
                  plugin.runtimePacks,
                ),
              },
            },
          })
        }).pipe(Effect.scoped),
      runSetup: (input) =>
        Effect.gen(function* () {
          const plugin = yield* loadPlugin(input)
          return yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "setup",
              params: {
                step: input.step,
                ...(input.setupInput === undefined
                  ? {}
                  : { input: input.setupInput }),
                context: contextWithPermissions(
                  input.context,
                  [],
                  plugin.runtimePacks,
                ),
              },
            },
          })
        }).pipe(Effect.scoped),
      runComputerSetup: (input) =>
        Effect.gen(function* () {
          const plugin = yield* loadPlugin(input)
          return yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "computerSetup",
              params: {
                step: input.step,
                context: contextWithPermissions(
                  input.context,
                  [],
                  plugin.runtimePacks,
                ),
              },
            },
          })
        }).pipe(Effect.scoped),
      resolveProvider: (input) =>
        Effect.gen(function* () {
          const service = matchingProviderContribution(
            input.source,
            input.target,
          )
          if (!service) {
            return yield* Effect.fail(
              missingProvider(input.source, input.target),
            )
          }
          yield* assertDeclaredPermissions({
            source: input.source,
            permissions: contributionPermissions(service),
            label: `${input.target.kind} provider "${input.target.providerId}"`,
          })
          const plugin = yield* loadPlugin(input)
          const context = serviceContextWithPermissions({
            ...input,
            runtimePacks: plugin.runtimePacks,
          })
          yield* activateFor({
            plugin,
            source: input.source,
            activationEvent: serviceActivationEvent(service),
            context,
            ...(input.context ? { runContext: input.context } : {}),
          })
          return yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "resolveProvider",
              params: { target: input.target, context },
            },
          })
        }).pipe(Effect.scoped),
      callProviderOperation: (input) =>
        Effect.gen(function* () {
          const service = matchingProviderContribution(
            input.source,
            input.target,
          )
          if (!service) {
            return yield* Effect.fail(
              missingProvider(input.source, input.target),
            )
          }
          if (input.target.kind === "managedMcp") {
            const refusal = (yield* ManagedAppAddresses).refusedServer({
              pluginId: input.source.pluginId,
              serverId: input.target.providerId,
            })
            if (Option.isSome(refusal))
              return yield* Effect.fail(new Error(refusal.value))
          }
          const permissions = contributionPermissions(service)
          const callRequestId = requestId()
          const rawManagedConfig = isManagedConfigOperation(input)
          let serviceInput = input.serviceInput
          if (!rawManagedConfig) {
            const requestDecode = decodeProviderProtocolPayload({
              provider: service,
              operation: input.operation,
              direction: "request",
              payload: input.serviceInput,
            })
            if (requestDecode.kind === "error") {
              return protocolBoundaryErrorResponse({
                requestId: callRequestId,
                code: requestDecode.code,
                message: requestDecode.message,
                data: { ...requestDecode.data, ...boundaryErrorData(input) },
              })
            }
            serviceInput = requestDecode.value
          }
          yield* assertDeclaredPermissions({
            source: input.source,
            permissions,
            label: `${input.target.kind} provider "${input.target.providerId}"`,
          })
          const executionBoundary = input.executionBoundary ?? "declared"
          yield* assertProviderExecutionBoundary({
            source: input.source,
            permissions,
            boundary: executionBoundary,
          })
          const lease = yield* acquirePluginLoaded({
            source: input.source,
            scopeKey: input.scopeKey,
            executionBoundary,
          })
          const plugin = lease.plugin
          return yield* Effect.gen(function* () {
            yield* activateFor({
              plugin,
              source: input.source,
              activationEvent: serviceActivationEvent(service),
              context: contextWithPermissions(
                input.context,
                permissions,
                plugin.runtimePacks,
              ),
              ...(input.context ? { runContext: input.context } : {}),
            })
            const grantRef =
              typeof executionBoundary === "object"
                ? `${executionBoundary.grantRef}:${callRequestId}`
                : callRequestId
            const response = yield* withScopedHostCallHandler({
              plugin,
              boundary: executionBoundary,
              grantRef,
              handler:
                executionBoundary === "packet_only"
                  ? undefined
                  : (input.hostCallHandler ?? hostCallService.handle),
              effect: sendRequest({
                plugin,
                runtimeLogger,
                ...(input.responseDeadlineAtMs === undefined
                  ? {}
                  : { responseDeadlineAtMs: input.responseDeadlineAtMs }),
                request: {
                  id: callRequestId,
                  method: "callProviderOperation",
                  params: {
                    target: input.target,
                    operation: input.operation,
                    input: serviceInput,
                    ...(input.responseDeadlineAtMs === undefined
                      ? {}
                      : { responseDeadlineAtMs: input.responseDeadlineAtMs }),
                    context: {
                      ...serviceContextWithPermissions({
                        ...input,
                        runtimePacks: plugin.runtimePacks,
                      }),
                      grantRef,
                    },
                  },
                },
              }),
            })
            if (!response.ok || rawManagedConfig) return response
            const responseDecode = decodeProviderProtocolPayload({
              provider: service,
              operation: input.operation,
              direction: "response",
              payload: response.result,
            })
            if (responseDecode.kind === "error") {
              return protocolBoundaryErrorResponse({
                requestId: response.id,
                code: responseDecode.code,
                message: responseDecode.message,
                data: { ...responseDecode.data, ...boundaryErrorData(input) },
              })
            }
            return { ...response, result: responseDecode.value }
          }).pipe(Effect.ensuring(lease.release))
        }),
      callProviderLifecycle: (input) =>
        Effect.gen(function* () {
          const service = matchingProviderContribution(
            input.source,
            input.target,
          )
          if (!service) {
            return yield* Effect.fail(
              missingProvider(input.source, input.target),
            )
          }
          const permissions = contributionPermissions(service)
          const callRequestId = requestId()
          const requestDecode = decodePluginRuntimeLifecyclePayload({
            operation: input.operation,
            direction: "request",
            payload: input.serviceInput,
          })
          if (requestDecode.kind === "error") {
            return protocolBoundaryErrorResponse({
              requestId: callRequestId,
              code: requestDecode.code,
              message: requestDecode.message,
              data: { ...requestDecode.data, ...boundaryErrorData(input) },
            })
          }
          yield* assertDeclaredPermissions({
            source: input.source,
            permissions,
            label: `${input.target.kind} provider "${input.target.providerId}"`,
          })
          const plugin = yield* loadPlugin(input)
          yield* activateFor({
            plugin,
            source: input.source,
            activationEvent: serviceActivationEvent(service),
            context: contextWithPermissions(
              input.context,
              permissions,
              plugin.runtimePacks,
            ),
            ...(input.context ? { runContext: input.context } : {}),
          })
          const response = yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: callRequestId,
              method: "callProviderOperation",
              params: {
                target: input.target,
                operation: input.operation,
                input: requestDecode.value,
                context: serviceContextWithPermissions({
                  ...input,
                  runtimePacks: plugin.runtimePacks,
                }),
              },
            },
          })
          if (!response.ok) return response
          const responseDecode = decodePluginRuntimeLifecyclePayload({
            operation: input.operation,
            direction: "response",
            payload: response.result,
          })
          if (responseDecode.kind === "error") {
            return protocolBoundaryErrorResponse({
              requestId: response.id,
              code: responseDecode.code,
              message: responseDecode.message,
              data: { ...responseDecode.data, ...boundaryErrorData(input) },
            })
          }
          return { ...response, result: responseDecode.value }
        }).pipe(Effect.scoped),
      openProviderStream: (input) =>
        Effect.gen(function* () {
          const service = matchingProviderContribution(
            input.source,
            input.target,
          )
          if (!service) {
            return yield* Effect.fail(
              missingProvider(input.source, input.target),
            )
          }
          const permissions = contributionPermissions(service)
          yield* assertDeclaredPermissions({
            source: input.source,
            permissions,
            label: `${input.target.kind} provider "${input.target.providerId}"`,
          })
          yield* assertProviderExecutionBoundary({
            source: input.source,
            permissions,
            boundary: input.executionBoundary ?? "declared",
          })
          const runtimePackAdmission = yield* admitRuntimePackPluginCellAttempt(
            {
              binding: input.runtimePackBinding,
              grants: input.runtimePackGrants,
              hasRedeemer: input.runtimePackHostCallHandler !== undefined,
            },
          )
          let retainedByStream = false
          const lease = yield* Effect.acquireRelease(
            acquirePluginLoaded({
              source: input.source,
              scopeKey: input.scopeKey,
              executionBoundary: input.executionBoundary,
              runtimePackAdmission,
            }),
            (acquired) => (retainedByStream ? Effect.void : acquired.release),
          )
          const plugin = lease.plugin
          const streamId = `stream_${yield* cryptoService.randomUUIDv4}`
          const streamRuntimePacks = {
            grants: input.runtimePackGrants ?? plugin.runtimePacks.grants,
          }
          const releaseScopedHostCallHandler =
            yield* installScopedHostCallHandler({
              plugin,
              grantRef: streamId,
              handler: input.runtimePackHostCallHandler,
              runtimePackOverride: true,
            })
          yield* activateFor({
            plugin,
            source: input.source,
            activationEvent: serviceActivationEvent(service),
            context: contextWithPermissions(
              { ...input.context, grantRef: streamId },
              permissions,
              streamRuntimePacks,
            ),
            ...(input.context ? { runContext: input.context } : {}),
          }).pipe(Effect.tapError(() => releaseScopedHostCallHandler))
          const queue = yield* Queue.unbounded<PluginArtifactHostStreamFrame>()
          const forgetStream = Ref.update(plugin.streams, (streams) => {
            const next = new Map(streams)
            next.delete(streamId)
            return next
          }).pipe(
            Effect.andThen(Queue.shutdown(queue)),
            Effect.andThen(releaseScopedHostCallHandler),
            Effect.catch(() => Effect.void),
          )
          yield* Ref.update(plugin.streams, (streams) => {
            const next = new Map(streams)
            next.set(streamId, {
              completed: false,
              release: lease.release,
              runtimePacks: streamRuntimePacks,
              queue,
              pluginKey: plugin.pluginKey,
              pluginId: input.source.pluginId,
              target: `${input.target.kind}:${input.target.providerId}`,
              operation: input.operation,
            })
            return next
          })
          const response = yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "openProviderStream",
              params: {
                target: input.target,
                operation: input.operation,
                input: input.serviceInput,
                streamId,
                context: serviceContextWithPermissions({
                  ...input,
                  context: { ...input.context, grantRef: streamId },
                  runtimePacks: streamRuntimePacks,
                }),
              },
            },
          }).pipe(Effect.tapError(() => forgetStream))
          if (!response.ok) {
            yield* forgetStream
            return yield* Effect.fail(new Error(response.error.message))
          }
          const result = protocolResultRecord(response)
          const returnedStreamId =
            typeof result?.streamId === "string" && result.streamId.trim()
              ? result.streamId.trim()
              : null
          if (returnedStreamId !== streamId) {
            yield* forgetStream
            return yield* Effect.fail(
              new Error(
                `Plugin "${input.source.pluginId}" returned an unexpected stream id.`,
              ),
            )
          }
          yield* recordRunStream({
            plugin,
            streamId,
            ...(input.context ? { context: input.context } : {}),
          })
          retainedByStream = true
          return {
            streamId,
            frames: Stream.fromQueue(queue).pipe(
              Stream.takeUntil(
                (frame) =>
                  frame.event === "complete" || frame.event === "error",
              ),
              Stream.ensuring(releaseScopedHostCallHandler),
            ),
          }
        }).pipe(Effect.scoped),
      sendStreamRpcResult: (input) =>
        Effect.gen(function* () {
          const { plugin, stream } = yield* requireStreamPlugin(input)
          return yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "providerStreamRpcResult",
              params: {
                streamId: input.streamId,
                rpcId: input.rpcId,
                ok: input.ok,
                result: input.result,
                error: input.error,
                context: contextWithPermissions(
                  { ...input.context, grantRef: input.streamId },
                  [],
                  stream.runtimePacks,
                ),
              },
            },
          })
        }),
      sendStreamInput: (input) =>
        Effect.gen(function* () {
          const { plugin, stream } = yield* requireStreamPlugin(input)
          const timeout = streamInputTimeouts.get(stream.target)
          const responseDeadlineAtMs =
            typeof timeout === "number" &&
            Number.isFinite(timeout) &&
            timeout > 0
              ? (yield* Clock.currentTimeMillis) + timeout
              : undefined
          return yield* sendRequest({
            plugin,
            runtimeLogger,
            ...(responseDeadlineAtMs === undefined
              ? {}
              : { responseDeadlineAtMs }),
            request: {
              id: requestId(),
              method: "providerStreamInput",
              params: {
                streamId: input.streamId,
                input: input.serviceInput,
                ...(responseDeadlineAtMs === undefined
                  ? {}
                  : { responseDeadlineAtMs }),
                context: contextWithPermissions(
                  { ...input.context, grantRef: input.streamId },
                  [],
                  stream.runtimePacks,
                ),
              },
            },
          })
        }),
      closeProviderStream: (input) =>
        Effect.gen(function* () {
          const found = yield* findStreamPlugin(input)
          if (!found) return yield* Effect.void
          const { plugin, stream } = found
          const response = yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "closeProviderStream",
              params: {
                streamId: input.streamId,
                context: contextWithPermissions(
                  { ...input.context, grantRef: input.streamId },
                  [],
                  stream.runtimePacks,
                ),
              },
            },
          })
          if (!response.ok) {
            return yield* Effect.fail(new Error(response.error.message))
          }
          yield* Ref.update(plugin.streams, (current) => {
            const next = new Map(current)
            next.delete(input.streamId)
            return next
          })
          yield* forgetRunStream({ plugin, streamId: input.streamId })
          yield* Queue.shutdown(stream.queue).pipe(
            Effect.catch(() => Effect.void),
          )
          yield* Ref.update(plugin.scopedHostCallHandlers, (current) => {
            const next = new Map(current)
            next.delete(input.streamId)
            return next
          })
          yield* stream.release
          return yield* Effect.void
        }),
      disposeProvider: (input) =>
        Effect.gen(function* () {
          const plugin = yield* loadPlugin(input)
          return yield* sendRequest({
            plugin,
            runtimeLogger,
            request: {
              id: requestId(),
              method: "disposeProvider",
              params: {
                target: input.target,
                ...(input.handleId === undefined
                  ? {}
                  : { handleId: input.handleId }),
                context: contextWithPermissions(
                  input.context,
                  [],
                  plugin.runtimePacks,
                ),
              },
            },
          })
        }).pipe(Effect.scoped),
      cleanupRun: (input) =>
        Effect.gen(function* () {
          const plugins = (yield* loadedPlugins(manager)).filter(
            (plugin) => plugin.scopeKey === input.scopeKey,
          )
          for (const listed of plugins) {
            const lease = yield* manager.acquireExistingLease(listed.key)
            if (!lease) continue
            const plugin = yield* decodeLoadedPlugin(lease.cell.value)
            yield* Effect.gen(function* () {
              const settled: GatewayRecord = { runId: input.runId }
              if (input.status !== undefined) settled.status = input.status
              if (input.error !== null && input.error !== undefined)
                settled.error = input.error
              const runStreams = (yield* Ref.get(plugin.runStreams)).get(
                input.runId,
              )
              for (const [streamId] of runStreams ?? []) {
                const activeStream = (yield* Ref.get(plugin.streams)).get(
                  streamId,
                )
                if (activeStream) {
                  yield* Effect.exit(
                    sendRequest({
                      plugin,
                      runtimeLogger,
                      request: {
                        id: requestId(),
                        method: "closeProviderStream",
                        params: {
                          streamId,
                          context: contextWithPermissions(
                            settled,
                            [],
                            plugin.runtimePacks,
                          ),
                        },
                      },
                    }),
                  )
                  yield* Queue.shutdown(activeStream.queue).pipe(
                    Effect.catch(() => Effect.void),
                  )
                  yield* activeStream.release
                }
                yield* Ref.update(plugin.streams, (current) => {
                  const next = new Map(current)
                  next.delete(streamId)
                  return next
                })
              }
              const runPlugins = (yield* Ref.get(plugin.runPlugins)).get(
                input.runId,
              )
              for (const [, runPlugin] of runPlugins ?? []) {
                yield* Effect.exit(
                  sendRequest({
                    plugin,
                    runtimeLogger,
                    request: {
                      id: requestId(),
                      method: "handleEvent",
                      params: {
                        event: {
                          ...settled,
                          kind: "outer.runSettled",
                          activationEvents: [
                            ...runPlugin.activationEvents,
                          ].sort(),
                        },
                        context: contextWithPermissions(
                          {
                            ...settled,
                            pluginId: runPlugin.source.pluginId,
                            serviceSettings: runPlugin.source.serviceSettings,
                            userSettings: runPlugin.source.userSettings,
                            config: runPlugin.source.serviceSettings,
                          },
                          [],
                          plugin.runtimePacks,
                        ),
                      },
                    },
                  }),
                )
              }
              yield* Ref.update(plugin.runStreams, (current) => {
                const next = new Map(current)
                next.delete(input.runId)
                return next
              })
              yield* Ref.update(plugin.runPlugins, (current) => {
                const next = new Map(current)
                next.delete(input.runId)
                return next
              })
            }).pipe(Effect.ensuring(lease.release))
          }
        }),
      deactivate: (input) =>
        Effect.gen(function* () {
          const scopeKey = yield* resolveScopeKey(input.scopeKey)
          const pluginKey = artifactPluginKey(input.source)
          yield* closeInProcessRuntimePacks(
            (entry) =>
              entry.scopeKey === scopeKey && entry.pluginKey === pluginKey,
          )
          yield* deactivateLoaded({
            plugins: (yield* loadedPlugins(manager)).filter(
              (plugin) =>
                plugin.scopeKey === scopeKey && plugin.pluginKey === pluginKey,
            ),
            reason: new Error(`Plugin "${pluginKey}" was turned off.`),
          })
        }),
      retireBuild: (input) =>
        Effect.gen(function* () {
          yield* closeInProcessRuntimePacks(
            (entry) => entry.pluginKey === input.pluginKey,
          )
          yield* deactivateLoaded({
            plugins: (yield* loadedPlugins(manager)).filter(
              (plugin) => plugin.pluginKey === input.pluginKey,
            ),
            reason: new Error(
              `Plugin build "${input.pluginKey}" was replaced by a newer build.`,
            ),
          })
        }),
      retirePlugin: (input) =>
        Effect.gen(function* () {
          yield* closeInProcessRuntimePacks(
            (entry) => entry.pluginId === input.pluginId,
          )
          yield* deactivateLoaded({
            plugins: (yield* loadedPlugins(manager)).filter(
              (plugin) => plugin.pluginId === input.pluginId,
            ),
            reason: new Error(`Plugin "${input.pluginId}" was uninstalled.`),
          })
        }),
      closeScope: (input) =>
        Effect.gen(function* () {
          const scopeKey = yield* resolveScopeKey(input.scopeKey)
          yield* closeInProcessRuntimePacks(
            (entry) => entry.scopeKey === scopeKey,
          )
          yield* cellResourcePolicy.invalidate({
            predicate: (descriptor) => descriptor.scopeKey === scopeKey,
            ...(input.preserveLeases === undefined
              ? {}
              : { preserveLeases: input.preserveLeases }),
            reason: new Error(`Plugins for scope "${scopeKey}" were closed.`),
          })
        }).pipe(Effect.asVoid),
      closeUserScopes: (input) =>
        Effect.gen(function* () {
          const ownerKey = executionCellOwnerScopeKey(personRef(input.personId))
          yield* closeInProcessRuntimePacks(
            (entry) => entry.ownerKey === ownerKey,
          )
          yield* cellResourcePolicy.invalidate({
            predicate: (descriptor) => descriptor.ownerKey === ownerKey,
            reason: new Error(
              `Plugins for owner "${input.personId}" were closed.`,
            ),
          })
        }),
      openInProcessRuntimePacks: (input) =>
        Effect.gen(function* () {
          const scopeKey = yield* resolveScopeKey(input.scopeKey)
          const authority =
            yield* decodeExecutionCellAuthorityScopeKey(scopeKey)
          const selectedComputerId = yield* localComputerId
          const pluginKey = artifactPluginKey(input.source)
          const artifactFingerprint = sha256Fingerprint(
            input.source.artifactFingerprint,
          )
          const key = executionFingerprint({
            kind: "in-process-folder-provider",
            scopeKey,
            selectedComputerId,
            pluginKey,
            artifactFingerprint,
          })
          const held = inProcessRuntimePackLeases.get(key)
          if (held !== undefined) return held.broker
          const requirements = input.source.runtimePacks ?? []
          const ownerPrincipal =
            authority.kind === "owner" || authority.kind === "space"
              ? authority.ownerPrincipal
              : authority.kind === "attempt"
                ? (authority.ownerPrincipal ?? null)
                : null
          if (requirements.length > 0 && ownerPrincipal === null) {
            return yield* Effect.fail(
              new Error(
                `Plugin "${input.source.pluginId}" needs runtime packs, but its scope has no owner to admit them for.`,
              ),
            )
          }
          const open =
            requirements.length === 0
              ? makeRuntimePackPluginCellBroker({
                  scopeKey,
                  principalFingerprint: key,
                  operationLease: null,
                })
              : Effect.gen(function* () {
                  const stableIdentity = (
                    prefix: string,
                    value: Parameters<typeof executionFingerprint>[0],
                  ) =>
                    `${prefix}.${executionFingerprint(value).slice("sha256:".length)}`
                  const childEnvironment = requirements.flatMap((requirement) =>
                    requirement.environment
                      ? [
                          {
                            packId: requirement.packId,
                            entrypoint: requirement.entrypoint,
                            environment: requirement.environment,
                          },
                        ]
                      : [],
                  )
                  const loadId = yield* cryptoService.randomUUIDv4
                  return yield* runtimePackBroker
                    .open({
                      ownerPrincipal: ownerPrincipal!,
                      owner: {
                        operationKind: "plugin-cell",
                        operationId: stableIdentity("plugin-cell", {
                          pluginId: input.source.pluginId,
                          key,
                          selectedComputerId,
                          loadId,
                        }),
                        spaceId: stableIdentity(
                          "space",
                          authority.kind === "space" ||
                            authority.kind === "attempt"
                            ? (authority.spaceId ?? scopeKey)
                            : scopeKey,
                        ),
                      },
                      requirements,
                      trigger: "operation-admission",
                      ...(childEnvironment.length > 0
                        ? { childEnvironment }
                        : {}),
                    })
                    .pipe(
                      Effect.mapError(
                        (cause) =>
                          new Error(
                            `Plugin "${input.source.pluginId}" could not converge its runtime packs on computer ${selectedComputerId}: ${runtimePackConvergenceCauseSummary(cause)}`,
                            { cause },
                          ),
                      ),
                    )
                }).pipe(Effect.provide(layerContext))
          const broker = yield* runtimePackCellLease(key, open)
          const existing = inProcessRuntimePackLeases.get(key)
          if (existing !== undefined) {
            yield* broker.closeAll.pipe(Effect.ignore)
            return existing.broker
          }
          const ownerKey =
            ownerPrincipal === null
              ? ""
              : executionCellOwnerScopeKey(ownerPrincipal)
          inProcessRuntimePackLeases.set(key, {
            broker,
            scopeKey,
            ownerKey,
            pluginKey,
            pluginId: input.source.pluginId,
          })
          return broker
        }),
      forgetLoadFailures: (pluginId) =>
        Effect.gen(function* () {
          const names = yield* fileSystem
            .readDirectory(loadFailureRoot)
            .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
          yield* Effect.forEach(
            names.map((name) => path.join(loadFailureRoot, name)),
            (markerPath) =>
              fileSystem.readFileString(markerPath).pipe(
                Effect.map(decodePluginLoadFailure),
                Effect.flatMap((marker) =>
                  Option.exists(
                    marker,
                    (recorded) => recorded.pluginId === pluginId,
                  )
                    ? fileSystem.remove(markerPath, { force: true })
                    : Effect.void,
                ),
                Effect.ignore,
              ),
            { discard: true },
          )
          const forgotten = [...failedModules]
            .filter(([, failedPluginId]) => failedPluginId === pluginId)
            .map(([key]) => key)
          for (const key of forgotten) failedModules.delete(key)
          yield* Ref.update(modules, (current) => {
            const next = new Map(current)
            for (const key of forgotten) next.delete(key)
            return next
          })
        }),
    })
  }),
).pipe(Layer.orDie)

export const pluginArtifactHostLayerBase =
  pluginArtifactHostLayerBaseInternal.pipe(
    Layer.provideMerge(runtimeExecutablePlatformLayer),
  )

export function pluginArtifactHostLayerWithResourceGovernance(options?: {
  readonly config?: GatewayUnknownValue
  readonly startSampler?: boolean
  readonly hostCallService?: PluginArtifactHostCallServiceApi
}) {
  return Layer.fresh(pluginArtifactHostLayerBaseInternal).pipe(
    Layer.provideMerge(runtimeExecutablePlatformLayer),
    Layer.provideMerge(executionCellResourceGovernanceLayer(options)),
    Layer.provideMerge(PluginRuntimeLoggerLive),
    Layer.provide(pluginArtifactHostRuntimePackBrokerFailClosedLayer),
    Layer.provide(
      options?.hostCallService
        ? Layer.succeed(PluginArtifactHostCallService, options.hostCallService)
        : pluginArtifactHostCallServiceFailClosedLayer,
    ),
  )
}

export const pluginArtifactHostLayer =
  pluginArtifactHostLayerWithResourceGovernance()
