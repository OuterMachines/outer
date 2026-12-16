import type {
  ProcessorSetupDeclaration,
  SetupPermissionsDeclaration,
} from "@outer/gate/contracts/processor-setup"
import type { PlaceRequirements } from "@outer/gate/contracts/place-requirements"
import type { PlaceFeature, PlaceTarget } from "@outer/gate/contracts/place"
import type { AppPlaceDeclaration } from "@outer/gate/contracts/app-place"
import type { TypingDeclaration } from "@outer/gate/contracts/passwords"
import type {
  ManagedMcpToolDescriptor,
  ServiceExecutionPolicy,
} from "@outer/gate/contracts/space-resources"
import type {
  ExecutionConfinementClass,
  ExecutionWorkspaceKind,
} from "@outer/gate/contracts/execution-host"
import type { ProcessorNativeCallableManifest } from "@outer/gate/contracts/callable-admission"
import type {
  PluginProviderCapabilityType,
  FolderKindProviderCapability,
} from "@outer/gate/contracts"
import type { ComposerSourceDescriptor } from "@outer/gate/contracts/composer"
import type { RuntimeComposerProviderService } from "@outer/services/composer"
import type { RuntimeEvidenceSearchProviderService } from "@outer/services/evidence-search"
import type { PlaceProvider } from "@outer/services/place"
import type { RuntimeExecutionSurfaceService } from "@outer/services/execution-surface"
import type { ProcessorHarnessEgressRoute } from "@outer/services/model"

import type { ProviderStorageNeed } from "@outer/services/provider-storage"
import type {
  PlaceProviderOpsService,
  WorkspaceProviderService,
} from "@outer/services/sandbox"
import type { RuntimeTranscriptionService } from "@outer/services/transcription"
import type { RuntimeImageService } from "@outer/services/image"
import type { RuntimeClassifierService } from "@outer/services/classifier"
import type { Layer } from "effect"
import type { HandleDeclaration } from "@outer/gate/contracts/handles"
import type { PluginCommandDeclaration } from "@outer/gate/contracts/place-server"
import type {
  AuthoringValue,
  PluginGatewayServiceRuntimeContext,
  PluginManagedAppResolvedConfig,
  PluginUserAuthContext,
} from "./core.js"
import type { PluginUserServiceRuntimeContext } from "./messaging.js"

export type PluginHttpRouteScope = "internal" | "app"

export type PluginHttpRouteMatch = "exact" | "prefix"

export type PluginHttpRouteHandler = (input: {
  pluginId: string
  request: Request
  pathname: string
  params: Record<string, string>
  config: Record<string, AuthoringValue> | null
  runtimeUserId?: string
  gatewayUserId?: string
  appConnectionId?: string
}) => Response | Promise<Response>

export type PluginHttpRouteDefinition = {
  scope: PluginHttpRouteScope
  path: string
  match?: PluginHttpRouteMatch
  handler: PluginHttpRouteHandler
}

export type PluginToolUiRendererDefinition = {
  rendererKey: string
  description?: string
}

export type PluginToolUiDefinition = {
  browserEntry: string
  renderers: PluginToolUiRendererDefinition[]
}

export type PluginServiceRuntime = {
  stop?: () => void | Promise<void>
}

export type PluginServiceState = {
  available: boolean
  reason?: string
}

export type PluginProviderCapabilityBase<
  TType extends PluginProviderCapabilityType,
> = Record<string, AuthoringValue> & {
  type: TType
  protocol?: PluginProtocolRef
  storage?: ReadonlyArray<ProviderStorageNeed>
}

export type PluginProtocolRef = {
  readonly id: string
  readonly version: string
  readonly range?: string
}

export type PluginProviderLifecycleScope = "gateway" | "user" | "space" | "run"

export type PluginProviderCapabilityLifecycle = {
  lifecycleScope?: PluginProviderLifecycleScope
  activation?: string | string[]
  launch?: Record<string, AuthoringValue>
  health?: Record<string, AuthoringValue>
  permissions?: string[]
  settingsKey?: string
}

export type PluginExecutionSurfaceProviderCapability =
  PluginProviderCapabilityBase<"execution_surface"> & {
    surfaceId: string
    displayName?: string | null
    serviceId?: string
    description?: string | null
    entry?: string
    sandboxEntry?: string
    module?: string
    sandboxModule?: string
    runtime?: Record<string, AuthoringValue> | null
  } & PluginProviderCapabilityLifecycle

export type PluginProviderServiceCapability =
  | (PluginProviderCapabilityBase<"model_catalog"> & {
      catalogId: string
      providerId?: string
      id?: string
      name?: string
      displayName?: string | null
      description?: string | null
      models?: AuthoringValue[]
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"price_table"> & {
      tableId: string
      displayName?: string | null
      path: string
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"model_access_provider"> & {
      providerId: string
      id?: string
      name?: string
      serviceId?: string
      accessProviderId?: string
      displayName?: string | null
      description?: string | null
      methods?: AuthoringValue[]
      authMethods?: AuthoringValue[]
      routes?: AuthoringValue[]
      baseUrl?: string
      apiKey?: string
      api?: string
      headers?: Record<string, string>
      credentialHeaders?: Record<string, string>
      authHeader?: boolean
      oauth?: AuthoringValue
      models?: AuthoringValue[]
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"credential_provider_registry"> & {
      providerId: string
      id?: string
      name?: string
      serviceId?: string
      displayName?: string | null
      description?: string | null
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"model_graph_provider"> & {
      providerId: string
      id?: string
      name?: string
      serviceId?: string
      graphId?: string
      executorProviderId?: string
      displayName?: string | null
      description?: string | null
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"model_provider"> & {
      providerId: string
      id?: string
      name?: string
      serviceId?: string
      displayName?: string | null
      description?: string | null
      library?: string
      credentialProviderIds?: string[]
      models?: AuthoringValue[]
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"workspace_provider"> & {
      providerId: string
      workspaceKinds: ReadonlyArray<ExecutionWorkspaceKind>
      compatibleConfinementClasses: ReadonlyArray<ExecutionConfinementClass>
      serviceId?: string
      displayName?: string | null
      description?: string | null
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"place"> & {
      providerId: string
      trust: "verified_host_extension"
      validatorFingerprint?: string
      serviceId?: string
      displayName?: string | null
      description?: string | null
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"evidence_search_provider"> & {
      providerId: string
      serviceId?: string
      displayName?: string | null
      description?: string | null
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"transcription_service"> & {
      transcriptionServiceId: string
      execution?: ServiceExecutionPolicy
      serviceId?: string
      displayName?: string | null
      description?: string | null
      localEngine?: true
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"image_service"> & {
      imageServiceId: string
      execution?: ServiceExecutionPolicy
      serviceId?: string
      displayName?: string | null
      description?: string | null
      models?: ReadonlyArray<{
        readonly modelId: string
        readonly displayName: string
      }>
      defaultModel?: string
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"classifier_service"> & {
      classifierServiceId: string
      serviceId?: string
      displayName?: string | null
      description?: string | null
      models?: ReadonlyArray<{
        readonly modelId: string
        readonly displayName: string
      }>
      defaultModel?: string
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"password_source"> & {
      passwordSourceId: string
      serviceId?: string
      displayName?: string | null
      description?: string | null
      writable?: boolean
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"dictation_service"> & {
      dictationServiceId: string
      serviceId?: string
      displayName?: string | null
      description?: string | null
      transcriptionServiceId?: string
      recordingFormat?: "browser_default" | "pcm_wav_24khz"
      models?: ReadonlyArray<{
        readonly modelId: string
        readonly displayName: string
      }>
      defaultModel?: string
    } & PluginProviderCapabilityLifecycle)

export type PluginManagedRuntimeProviderCapability =
  | (PluginProviderCapabilityBase<"managed_mcp_server"> & {
      serverId: string
      name?: string
      transport?: "stdio" | "streamable_http" | "in_gateway"
      url?: string
      targets?: Partial<Record<PlaceTarget, { readonly entry: string }>>
      tools?: ReadonlyArray<ManagedMcpToolDescriptor>
      hidden?: boolean
      locked?: boolean
      serviceId?: string
      displayName?: string | null
      description?: string | null
      setup?: { readonly permissions: SetupPermissionsDeclaration }
      needs?: ReadonlyArray<PlaceFeature>
      review?: "reuse" | "computer_use"
      passwords?: true
      screenLook?: true
      runsIn?: "space-vms"
      runs?: "gateway"
      toolsFrom?: { readonly program: string; readonly version: string }
      appPlace?: AppPlaceDeclaration
      typing?: ReadonlyArray<TypingDeclaration>
      serves?: "task"
      describes?: ReadonlyArray<string>
      wake?: string
      handles?: HandleDeclaration
      commands?: ReadonlyArray<PluginCommandDeclaration>
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"managed_app"> & {
      appId: string
      serviceId?: string
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"managed_app_server"> & {
      serverId: string
      appId?: string
      name?: string
      entry?: string
      compiledEntry?: string
      scopes?: string[]
      spaceSlugs?: string[]
      tokenEnv?: string
      gatewayEnv?: string
      connectionIdEnv?: string
      serviceId?: string
      displayName?: string | null
      description?: string | null
      launch?: Record<string, AuthoringValue>
    } & PluginProviderCapabilityLifecycle)
export type PluginComposableProviderCapability =
  | (PluginProviderCapabilityBase<"composer_source"> &
      ComposerSourceDescriptor & {
        providerId?: string
        serviceId?: string
      } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"skill"> & {
      id: string
      serviceId?: string
      enabled?: boolean
      settings?: Record<string, AuthoringValue> | null
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"space_import"> & {
      id: string
      module: string
      exportName: string
      exportId?: string
      serviceId?: string
      specifier: string
      sourceOnly?: boolean
    } & PluginProviderCapabilityLifecycle)

export type PluginRuntimeContributionProviderCapability =
  | (PluginProviderCapabilityBase<"processor"> & {
      processorId: string
      placeRequirements?: PlaceRequirements
      nativeCallableManifest?: ProcessorNativeCallableManifest
      trustTier?: "internal" | "native_agent"
      claimContract?: "structured" | "bare_text"
      serviceId?: string
      compatibility?: Record<string, AuthoringValue>
      modelRouteSources?: Array<
        "model_graph_provider" | "model_access_provider" | "processor_native"
      >
      modelAccessProviderIds?: string[]
      processorModels?: Record<string, AuthoringValue>[]
      /** Runs gateway system model jobs over declared model routes it consumes. */
      modelConstraints?: Record<string, AuthoringValue>[]
      /** A launch requirement. The host alone derives the achieved executor class. */
      requiredConfinementClass?: ExecutionConfinementClass
      harnessId?: string
      localHttpServer?: true
      modelEndpointAdapters?: ReadonlyArray<{
        readonly id: string
        readonly version: string
      }>
      harnessToolManifest?: Record<string, AuthoringValue>
      harnessEgressRoutes?: ReadonlyArray<ProcessorHarnessEgressRoute>
      unconfinedEgress?: "ambient" | "brokered"
      displayName?: string | null
      description?: string | null
      capabilities?: Record<string, AuthoringValue>
      setup?: ProcessorSetupDeclaration
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"http_route"> &
      PluginHttpRouteDefinition & {
        id?: string
        serviceId?: string
      } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"auth_handler"> &
      PluginUserAuthDefinition & {
        serviceId?: string
      } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"database_table"> & {
      tableId: string
      tableName: string
      serviceId?: string
      purpose?: string
      schema?: Record<string, AuthoringValue>
    } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"command"> & {
      id?: string
      name?: string
      serviceId?: string
      kind?: "cli" | "assistant" | "runtime" | "channel"
    } & Record<string, AuthoringValue> &
      PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"tool_ui"> &
      PluginToolUiDefinition & {
        id?: string
        serviceId?: string
      } & PluginProviderCapabilityLifecycle)
  | (PluginProviderCapabilityBase<"space_module"> & {
      spaceId: string
      module?: AuthoringValue
      source?: string
      sourceMetadata?: Record<string, AuthoringValue>
      serviceId?: string
    } & PluginProviderCapabilityLifecycle)

export type PluginMetadataProviderCapability =
  PluginProviderCapabilityBase<"metadata"> & {
    metadata: Record<string, AuthoringValue>
  }

export type KnownPluginProviderCapability =
  | FolderKindProviderCapability
  | PluginExecutionSurfaceProviderCapability
  | PluginProviderServiceCapability
  | PluginManagedRuntimeProviderCapability
  | PluginComposableProviderCapability
  | PluginRuntimeContributionProviderCapability
  | PluginMetadataProviderCapability

export type PluginProviderCapability = KnownPluginProviderCapability

export type PluginServiceRequirement = Record<string, AuthoringValue> & {
  type: string
}

export type PluginServiceSpaceImportOptions = {
  id?: string
  exportId?: string
  exportName?: string
  module?: string
  specifier?: string
  generated?: boolean
  sourceOnly?: boolean
  displayName?: string
  description?: string | null
  tags?: string[]
  blockKinds?: string[]
  examples?: AuthoringValue[]
  inputSchema?: AuthoringValue
  outputSchema?: AuthoringValue
  requiredPermissions?: string[]
  requiredConnections?: AuthoringValue[]
  snippetTemplate?: string | null
}

export type PluginProviderAuthoringMetadata = {
  entry?: string
  module?: string
  exportName?: string
  spaceImport?:
    | boolean
    | PluginServiceSpaceImportOptions
    | readonly PluginServiceSpaceImportOptions[]
  sourceOnly?: boolean
  protocol?: PluginProtocolRef
  storage?: ReadonlyArray<ProviderStorageNeed>
  displayName?: string
  description?: string
  tags?: string[]
  blockKinds?: string[]
  examples?: AuthoringValue[]
  inputSchema?: AuthoringValue
  outputSchema?: AuthoringValue
  capabilities?: PluginProviderCapability[]
  processors?: import("@outer/processor/executor").ExecutorDefinition[]
  requires?: PluginServiceRequirement[]
  activationEvents?: string[]
  requiredPermissions?: string[]
  requiredConnections?: AuthoringValue[]
  snippetTemplate?: string | null
}

export type PluginProviderScope = "user" | "gateway" | "space" | "run"

export type PluginUserServiceRuntimeContract =
  | RuntimeComposerProviderService
  | RuntimeExecutionSurfaceService
  | RuntimeTranscriptionService
  | RuntimeImageService
  | RuntimeClassifierService
  | WorkspaceProviderService
  | PlaceProvider
  | PlaceProviderOpsService
  | RuntimeEvidenceSearchProviderService

type RuntimeLayerOf<Service> = Service extends unknown
  ? Layer.Layer<Service, never, any>
  : never

export type PluginUserServiceRuntimeLayer =
  RuntimeLayerOf<PluginUserServiceRuntimeContract>

export type PluginGatewayProviderDefinition = {
  providerId: string
  id?: string
  label?: string
  scope: "gateway"
  startOnGatewayStart?: boolean
  resolveState?: (
    input: PluginGatewayServiceRuntimeContext & {
      config: Record<string, AuthoringValue> | null
    },
  ) => PluginServiceState
  start?: (
    input: PluginGatewayServiceRuntimeContext & {
      config: Record<string, AuthoringValue> | null
    },
  ) => void | PluginServiceRuntime | Promise<void | PluginServiceRuntime>
} & PluginProviderAuthoringMetadata

export type PluginUserProviderDefinition = {
  providerId: string
  id?: string
  label?: string
  scope: "user"
  resolveState?: (
    input: PluginUserServiceRuntimeContext & {
      config: Record<string, AuthoringValue> | null
    },
  ) => PluginServiceState
  createRuntimeLayer?: (
    input: PluginUserServiceRuntimeContext & {
      config: Record<string, AuthoringValue> | null
    },
  ) => PluginUserServiceRuntimeLayer
  resolveConfig?: (
    input: PluginUserServiceRuntimeContext & {
      config: Record<string, AuthoringValue> | null
    },
  ) =>
    | PluginManagedAppResolvedConfig
    | null
    | Promise<PluginManagedAppResolvedConfig | null>
  start?: (
    input: PluginUserServiceRuntimeContext & {
      config: Record<string, AuthoringValue> | null
    },
  ) => void | PluginServiceRuntime | Promise<void | PluginServiceRuntime>
} & PluginProviderAuthoringMetadata

export type PluginScopedProviderDefinition = {
  providerId: string
  id?: string
  label?: string
  scope: "space" | "run"
  resolveState?: (
    input: PluginUserServiceRuntimeContext & {
      config: Record<string, AuthoringValue> | null
    },
  ) => PluginServiceState
  createRuntimeLayer?: (
    input: PluginUserServiceRuntimeContext & {
      config: Record<string, AuthoringValue> | null
    },
  ) => Layer.Layer<any, never, any>
  start?: (
    input: PluginUserServiceRuntimeContext & {
      config: Record<string, AuthoringValue> | null
    },
  ) => void | PluginServiceRuntime | Promise<void | PluginServiceRuntime>
} & PluginProviderAuthoringMetadata

export type PluginProviderDefinition =
  | PluginGatewayProviderDefinition
  | PluginUserProviderDefinition
  | PluginScopedProviderDefinition

export type PluginHookName =
  | "before_run_start"
  | "before_tool_call"
  | "message_ingress"
  | "message_sending"

export type PluginHookHandlerResult = {
  block?: boolean
  cancel?: boolean
}

export type PluginHookDefinition = {
  name: PluginHookName
  priority?: number
  handler: (
    input: Record<string, AuthoringValue>,
  ) => void | PluginHookHandlerResult | Promise<void | PluginHookHandlerResult>
}

export type PluginUserAuthDefinition = {
  id: string
  description?: string
  run: (input: PluginUserAuthContext) => void | Promise<void>
}
