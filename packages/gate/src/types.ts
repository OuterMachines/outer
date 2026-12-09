import type { GatewayPluginJsonSchema } from "@outer/gate"

import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import type { Effect, Layer, Schema } from "effect"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import type {
  ExecutionConfinementClass,
  ExecutionWorkspaceKind,
} from "@outer/gate/contracts/execution-host"

export const GATEWAY_INSTANCE_MARKER = "gate/GatewayInstance"
export const GATEWAY_INSTANCE_VERSION = 2
export const GATEWAY_SPACE_MODULE_MARKER = "gate/SpaceModule"
export const GATEWAY_SPACE_MODULE_VERSION = 1

export type GatewayIdentity = {
  id: string
  name: string
  version?: string | null
  description?: string | null
}

export type GatewayModuleLifecycleContext = {
  gateway: GatewayInstance
  moduleId: string
}

export type GatewayModuleLifecycle = (
  context: GatewayModuleLifecycleContext,
) => Effect.Effect<void, GatewayUnknownValue, any>

export type GatewayLayer = Layer.Layer<
  never,
  GatewayUnknownValue,
  GatewayUnknownValue
>

export type GatewayAnalyticsEventProperties = GatewayRecord

export type GatewayAnalyticsCaptureInput = {
  event: string
  properties?: GatewayAnalyticsEventProperties
  distinctId?: string
}

export type GatewayAnalyticsService = {
  capture: {
    (
      event: string,
      properties?: GatewayAnalyticsEventProperties,
    ): Effect.Effect<void>
    (input: GatewayAnalyticsCaptureInput): Effect.Effect<void>
  }
  flush: () => Effect.Effect<void>
  shutdown: () => Effect.Effect<void>
}

export type GatewayObservabilitySpanOptions = {
  attributes?: GatewayRecord
}

export type GatewayObservabilityService = {
  span: <A, E, R>(
    name: string,
    effect: Effect.Effect<A, E, R>,
    options?: GatewayObservabilitySpanOptions,
  ) => Effect.Effect<A, E, R>
}

export type GatewayDatabaseSchemaDeclaration = {
  run: Effect.Effect<void, GatewayUnknownValue, any>
}

export type GatewayDatabaseSeed = {
  id: string
  run: Effect.Effect<void, GatewayUnknownValue, any>
}

export type GatewayDatabase = {
  id: string
  displayName?: string | null
  description?: string | null
  driver: string
  layer?: GatewayLayer
  schema?: GatewayRecord
  /**
   * Idempotently materializes the database's current schema before
   * repositories are acquired. This is a declaration, not upgrade history.
   */
  schemaDeclaration?: GatewayDatabaseSchemaDeclaration
  seeds?: GatewayDatabaseSeed[]
}

export type GatewayAnalytics = {
  id: string
  displayName?: string | null
  description?: string | null
  provider: string
  layer: GatewayLayer
}

export type GatewayObservability = {
  id: string
  displayName?: string | null
  description?: string | null
  provider: string
  layer: GatewayLayer
}

export type GatewayService = {
  id: string
  displayName?: string | null
  description?: string | null
  layer: GatewayLayer
  provides?: string[]
}

export type GatewayServiceContribution = GatewayLayer | GatewayService

export type GatewayRouteContribution = {
  id: string
  displayName?: string | null
  description?: string | null
  scope: "public" | "internal" | "app"
  mountPath: string
  register?: GatewayModuleLifecycle
}

export type GatewayTransportRouteKind = "socket" | "static" | "transport"

/**
 * Pre-catch-all transport/projection route.
 *
 * Use this for sockets, static projections, and other HTTP transports that do
 * not model stable request/response APIs. Product APIs should use gateway
 * contracts, HttpApi handlers, or typed route contributions.
 */
export type GatewayTransportRoute = {
  id: string
  kind: GatewayTransportRouteKind
  layer: GatewayLayer
}

export type GatewayHttpApiHandlers = GatewayLayer

export type GatewayAuth = {
  id: string
  displayName?: string | null
  description?: string | null
  scopes?: string[]
}

export type GatewayPluginLogger = {
  debug: (message: string, meta?: GatewayRecord) => void
  info: (message: string, meta?: GatewayRecord) => void
  warn: (message: string, meta?: GatewayRecord) => void
  error: (message: string, meta?: GatewayRecord) => void
}

export type GatewayPluginPlaceLayerInput = {
  pluginId: string
  personId: string
  spaceId: string
  spaceSlug: string
  logger: GatewayPluginLogger
}

export type GatewayPluginRuntime = GatewayRecord

export type GatewayPluginCapabilityOwner = {
  pluginKey: string
  sourceId: string
  pluginId: string
}

/**
 * Gateway capability types are declaration data.
 *
 * They describe what a plugin or service can provide. Runtime plans attach
 * owner metadata, space projection decides what is effective, and runner input
 * materializes what a run can use.
 */
export type GatewayModelAccessProviderCapability = {
  providerId: string
  displayName?: string | null
  description?: string | null
}

export type GatewayModelGraphProviderCapability = {
  providerId: string
  graphId?: string
  executorProviderId?: string
  displayName?: string | null
  description?: string | null
}

export type GatewayWorkspaceProviderCapability = {
  providerId: string
  workspaceIsolationOwner?: "place_owned" | "folder_owned"
  workspaceKinds?: ReadonlyArray<ExecutionWorkspaceKind>
  compatibleConfinementClasses?: ReadonlyArray<ExecutionConfinementClass>
  displayName?: string | null
  description?: string | null
}

/**
 * Declared module capability for providing permission policy.
 *
 * This is not a permission grant. Concrete grants live in the permission
 * security model and are scoped to attempted actions.
 */
export type GatewayEvidenceSearchProviderCapability = {
  providerId: string
  displayName?: string | null
  description?: string | null
}

export type GatewayExecutionSurfaceCapability = {
  surfaceId: string
  displayName?: string | null
  description?: string | null
}

export type GatewayTranscriptionServiceCapability = {
  transcriptionServiceId: string
  displayName?: string | null
  description?: string | null
}

export type GatewayDictationServiceCapability = {
  dictationServiceId: string
  displayName?: string | null
  description?: string | null
  transcriptionServiceId?: string | null
  recordingFormat?: string
}

export type GatewayProviderCapability = {
  providerId: string
  processors?: ReadonlyArray<GatewayRecord>
  displayName?: string | null
  description?: string | null
  enabled?: boolean
  settings?: GatewayRecord | null
  capabilities?: ReadonlyArray<GatewayRecord>
  /**
   * Declared authorities a provider may need or provide.
   *
   * These are capability declarations, not persisted grants.
   */
  permissions?: string[]
  sourceMetadata?: GatewayRecord
  workingWords?: string[]
  workingWordsMode?: "append" | "replace"
  runtime?: {
    origin?: "core" | "provider"
    defaultModel?: {
      providerID: string
      modelID: string
    }
    evidenceSearchProviderIds?: string[]
    transcriptionServiceIds?: string[]
    executionSurfaceId?: string | null
    executionSurfaceIds?: string[]
  } | null
}

export type GatewaySkillCapability = {
  skillId: string
  displayName?: string | null
  description?: string | null
  enabled?: boolean
  settings?: GatewayRecord | null
  sourceMetadata?: GatewayRecord
  skillFile?: string | null
}

export type GatewayManagedMcpServerCapability = {
  serverId: string
  name?: string | null
  displayName?: string | null
  description?: string | null
  entry?: string | null
  hidden?: boolean
  locked?: boolean
}

export type GatewayManagedAppCapability = {
  appId: string
  name?: string | null
  displayName?: string | null
  description?: string | null
  entry?: string | null
  scopes?: string[]
  spaceSlugs?: string[]
  hidden?: boolean
  locked?: boolean
}

export type GatewayCommandCapability = {
  commandId: string
  displayName?: string | null
  description?: string | null
}

export type GatewaySpaceModuleManifest = GatewayRecord & {
  readonly version: typeof GATEWAY_SPACE_MODULE_VERSION
  readonly slug: string
  readonly id: string
  readonly name: string
  readonly displayName: string
  readonly description: string | null
  readonly spaceAvatar?: string | null
  readonly spaceColor?: string | null
}

export type GatewaySpaceModule = {
  readonly __outerSpaceModule: string
  readonly version: typeof GATEWAY_SPACE_MODULE_VERSION
  readonly slug: string
  readonly id: string
  readonly name: string
  readonly displayName: string
  readonly description: string | null
  readonly spaceAvatar?: string | null
  readonly spaceColor?: string | null
  readonly manifest: GatewaySpaceModuleManifest
  readonly rules?: SpaceRules
}

export type GatewaySpaceCapability = {
  spaceId: string
  pluginId?: string
  pluginKey?: string
  sourceId?: string
  displayName?: string | null
  description?: string | null
  enabled?: boolean
  image?: string | null
  spaceAvatar?: string | null
  spaceColor?: string | null
  space: GatewaySpaceModule
  sourceMetadata?: GatewayRecord
}

export type GatewayPluginCapabilities = {
  providers?: GatewayProviderCapability[]
}

export type GatewayPluginJson = Schema.Schema.Type<
  typeof GatewayPluginJsonSchema
>

export type GatewayIncludedPlugin = {
  pluginId: string
  pluginKey?: string
  sourceId?: string
  cacheVersion?: string
  packageSpecifier?: string | null
  pluginJson?: GatewayPluginJson | null
  enabled?: boolean
  settings?: GatewayRecord | null
  capabilities?: GatewayPluginCapabilities
  runtime?: GatewayPluginRuntime | null
  displayName?: string | null
  description?: string | null
  image?: string | null
  icon?: string | null
  sidecars?: GatewayUnknownValue[]
  sourceMetadata?: GatewayRecord
}

export type GatewayPlugin = GatewayIncludedPlugin

export type GatewayPluginIncludeOptions = Partial<
  Omit<GatewayIncludedPlugin, "pluginId" | "pluginJson" | "packageSpecifier">
> & {
  pluginId?: string
  packageSpecifier?: string | null
  pluginJson?: GatewayPluginJson | null
  resolveFrom?: string | URL
}

/**
 * Declaration plus plugin ownership after runtime plan resolution.
 *
 * This is still not a per-space effective capability.
 */
export type GatewayResolvedCapability<TCapability> = TCapability &
  GatewayPluginCapabilityOwner

export type GatewayResolvedCapabilityModules = {
  providers: GatewayResolvedCapability<GatewayProviderCapability>[]
}

export type GatewayApp = {
  id: string
  displayName?: string | null
  description?: string | null
  appId: string
  name: string
  scopes?: string[]
  spaceSlugs?: string[]
  enabled?: boolean
  settings?: GatewayRecord | null
}

export type GatewaySpace = {
  id: string
  pluginId?: string
  pluginKey?: string
  sourceId?: string
  displayName?: string | null
  description?: string | null
  spaceAvatar?: string | null
  spaceColor?: string | null
  space: GatewaySpaceModule
  enabled?: boolean
  sourceMetadata?: GatewayRecord
}

export type GatewayRuntimeContribution = {
  database?: GatewayDatabase | GatewayDatabase[]
  analytics?: GatewayAnalytics | GatewayAnalytics[]
  observability?: GatewayObservability | GatewayObservability[]
  auth?: GatewayAuth | GatewayAuth[]
  apps?: GatewayApp | GatewayApp[]
  spaces?: GatewaySpace | GatewaySpace[]
  plugins?: GatewayIncludedPlugin[]
}

export type GatewayModuleLifecycleHooks = {
  project?: GatewayModuleLifecycle
  start?: GatewayModuleLifecycle
  prepareStop?: GatewayModuleLifecycle
  stop?: GatewayModuleLifecycle
}

export type GatewayModule = {
  id: string
  displayName?: string | null
  description?: string | null
  requires?: string[]
  services?: GatewayServiceContribution | GatewayServiceContribution[]
  routes?: GatewayRouteContribution | GatewayRouteContribution[]
  handlers?: GatewayHttpApiHandlers | GatewayHttpApiHandlers[]
  transportRoutes?: GatewayTransportRoute | GatewayTransportRoute[]
  repositories?: GatewayLayer
  runtime?: GatewayRuntimeContribution
  lifecycle?: GatewayModuleLifecycleHooks
}

export type GatewayDefinition = {
  identity: GatewayIdentity
  modules: GatewayModule[]
}

export type GatewayInstance = GatewayDefinition & {
  readonly __gatewayInstance: typeof GATEWAY_INSTANCE_MARKER
  readonly version: typeof GATEWAY_INSTANCE_VERSION
  readonly modules: GatewayModule[]
  readonly runtime: {
    create(): GatewayRuntimeApi
  }
}

export type GatewayValidationIssue = {
  moduleId?: string
  message: string
}

export class GatewayError extends Error {
  readonly issues: GatewayValidationIssue[]

  constructor(message: string, issues: GatewayValidationIssue[] = []) {
    super(message)
    this.name = "GatewayError"
    this.issues = issues
  }
}

export type GatewayRuntimePlan = {
  identity: GatewayIdentity
  modules: GatewayModule[]
  moduleIds: string[]
  databaseModules: GatewayDatabase[]
  analyticsModules: GatewayAnalytics[]
  observabilityModules: GatewayObservability[]
  serviceModules: GatewayService[]
  routeModules: GatewayRouteContribution[]
  authModules: GatewayAuth[]
  pluginModules: GatewayIncludedPlugin[]
  capabilityModules: GatewayResolvedCapabilityModules
  appModules: GatewayApp[]
  spaceModules: GatewaySpace[]
  handlers: GatewayHttpApiHandlers[]
  transportRoutes: GatewayTransportRoute[]
  repositoryLayers: GatewayLayer[]
}

export type GatewayRuntimeApi = {
  readonly gateway: GatewayInstance
  readonly plan: GatewayRuntimePlan
}

export type SchemaFor<T> = Schema.Schema<T>
