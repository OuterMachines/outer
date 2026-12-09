import type {
  RuntimeEvidenceSearchProviderService,
  RuntimeEvidenceSearchProviderServiceApi,
} from "@outer/services/evidence-search"
import type { RuntimeExecutionSurfaceService } from "@outer/services/execution-surface"

import type {
  PlaceProviderOpsService,
  SandboxHostAuthService,
  SandboxHostPathsService,
  SandboxHostSpaceRuntimeService,
  WorkspaceProviderService,
} from "@outer/services/sandbox"
import type { RuntimeTranscriptionService } from "@outer/services/transcription"
import type { Layer } from "effect"
import type {
  ProviderMountApprovalMode,
  ProviderMountLifecycle,
  ProviderMountSource,
  SandboxRuntimeTarget,
} from "../service-types.js"
import type {
  AuthoringValue,
  PluginHostControl,
  PluginLogger,
  PluginUserRuntimeContext,
  PluginUserStoragePaths,
} from "./core.js"

export type PluginPlaceProviderState = {
  available: boolean
  reason?: string
}

export type PluginExecutionSurfaceState = {
  available: boolean
  reason?: string
}

export type PluginTranscriptionServiceState = {
  available: boolean
  reason?: string
}

export type PluginEvidenceSearchProviderState = {
  available: boolean
  reason?: string
}

export type PluginPlaceProviderContext = {
  pluginId: string
  personId?: string
  spaceSlug?: string
  logger: PluginLogger
  hostControl: PluginHostControl
}

export type PluginExecutionSurfaceContext = PluginUserRuntimeContext & {
  spaceSlug: string
  config: Record<string, AuthoringValue> | null
}

export type PluginTranscriptionServiceContext = PluginUserRuntimeContext & {
  spaceSlug: string
  config: Record<string, AuthoringValue> | null
}

export type PluginEvidenceSearchProviderContext = PluginUserRuntimeContext & {
  spaceSlug: string
  config: Record<string, AuthoringValue> | null
  evidenceSearchHost: RuntimeEvidenceSearchProviderServiceApi
}

export type PluginMountRequest = {
  key: string
  hostPath: string
  targetPath?: string
  readonly?: boolean
  create?: boolean
  lifecycle?: ProviderMountLifecycle
  source?: ProviderMountSource
  approval?: ProviderMountApprovalMode
}

export type PluginMountResolutionContext = {
  pluginId: string
  serviceSettings: Record<string, AuthoringValue> | null
  userSettings: Record<string, AuthoringValue> | null
  storage: PluginUserStoragePaths
  runtimeTarget: SandboxRuntimeTarget
  space: {
    personId: string
    slug: string
    displayName: string
  }
  run: {
    runId?: string
    threadId?: string
    sessionId?: never
  }
  log: (message: string) => void
}

export type PluginPlaceProviderDefinition = {
  providerId: string
  displayName: string
  serviceId: string
  description?: string
  resolveRuntimeTarget?: (
    input: PluginPlaceProviderContext,
  ) => SandboxRuntimeTarget
  resolveState?: (input: PluginPlaceProviderContext) => PluginPlaceProviderState
  createRuntimeLayer: (
    input: PluginPlaceProviderContext,
  ) => Layer.Layer<
    WorkspaceProviderService,
    never,
    | SandboxHostSpaceRuntimeService
    | SandboxHostPathsService
    | SandboxHostAuthService
  >
  createProviderOpsLayer: (
    input: PluginPlaceProviderContext,
  ) => Layer.Layer<
    PlaceProviderOpsService,
    never,
    | SandboxHostSpaceRuntimeService
    | SandboxHostPathsService
    | SandboxHostAuthService
  >
}

export type PluginEvidenceSearchProviderDefinition = {
  providerId: string
  displayName: string
  serviceId: string
  description?: string
  resolveState?: (
    input: PluginEvidenceSearchProviderContext,
  ) => PluginEvidenceSearchProviderState
  createRuntimeLayer: (
    input: PluginEvidenceSearchProviderContext,
  ) => Layer.Layer<RuntimeEvidenceSearchProviderService>
}

export type PluginExecutionSurfaceDefinition = {
  surfaceId: string
  displayName: string
  serviceId: string
  entry: string
  description?: string
  resolveState?: (
    input: PluginExecutionSurfaceContext,
  ) => PluginExecutionSurfaceState
  createRuntimeLayer: (
    input: PluginExecutionSurfaceContext,
  ) => Layer.Layer<RuntimeExecutionSurfaceService>
}

export type PluginTranscriptionServiceDefinition = {
  transcriptionServiceId: string
  displayName: string
  serviceId: string
  description?: string
  resolveState?: (
    input: PluginTranscriptionServiceContext,
  ) => PluginTranscriptionServiceState
  createRuntimeLayer: (
    input: PluginTranscriptionServiceContext,
  ) => Layer.Layer<RuntimeTranscriptionService>
}
