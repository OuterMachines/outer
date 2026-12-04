import type { ComposerSourceDescriptor } from "@outer/gate/contracts/composer"
import type { Schema } from "effect"

import type {
  AuthoringValue,
  PluginCredentialRefs,
  PluginHostHttp,
} from "#outer-authoring/types/core"

export const OUTER_SERVICE_DEFINITION_MARKER = "__outerServiceDefinitionVersion"
export const OUTER_SERVICE_DEFINITION_VERSION = 1
export const DEFAULT_MESSAGING_TRIGGER_TEXT = "@Outer"

export type ServiceSettingsParseSuccess<TSettings> = {
  success: true
  data: TSettings
}

export type ServiceSettingsParseFailure = {
  success: false
  error: {
    issues: Array<{
      message?: string
    }>
  }
}

export type ServiceSettingsParseResult<TSettings> =
  | ServiceSettingsParseSuccess<TSettings>
  | ServiceSettingsParseFailure

export type ServiceSettingsSchema<
  TSettings extends Record<string, AuthoringValue> = Record<
    string,
    AuthoringValue
  >,
> = Schema.Schema<TSettings>

export type ServiceFormFieldOption = {
  label: string
  value: string
}

export type ServiceFormTextSearchSource = "app_connections" | "models"

export type ServiceFormTextSearchDefinition = {
  source: ServiceFormTextSearchSource
  allowCustomValue?: boolean
}

export type ServiceFormSchedulePreset =
  | "once"
  | "hourly"
  | "daily"
  | "weekdays"
  | "weekly"
  | "custom"

export type ServiceFormFieldScope = "space" | "account"

export type ServiceFormField = {
  scope?: ServiceFormFieldScope
} & (
  | {
      type: "text"
      key: string
      label: string
      hidden?: boolean
      sensitive?: boolean
      site?: string
      description?: string
      placeholder?: string
      search?: ServiceFormTextSearchDefinition
    }
  | {
      type: "textarea"
      key: string
      label: string
      hidden?: boolean
      description?: string
      placeholder?: string
    }
  | {
      type: "datetime_local"
      key: string
      label: string
      hidden?: boolean
      description?: string
    }
  | {
      type: "schedule"
      key: string
      label: string
      hidden?: boolean
      description?: string
      includeOnce?: boolean
      presets?: ServiceFormSchedulePreset[]
    }
  | {
      type: "string_array"
      key: string
      label: string
      hidden?: boolean
      description?: string
      placeholder?: string
      defaultValue?: string[]
    }
  | {
      type: "places"
      key: string
      label: string
      hidden?: boolean
      description?: string
      defaultValue?: string[]
    }
  | {
      type: "number"
      key: string
      label: string
      hidden?: boolean
      description?: string
      placeholder?: string
      min?: number
      max?: number
      step?: number
    }
  | {
      type: "switch"
      key: string
      label: string
      hidden?: boolean
      description?: string
      defaultValue?: boolean
    }
  | {
      type: "select"
      key: string
      label: string
      hidden?: boolean
      description?: string
      options: ServiceFormFieldOption[]
      defaultValue?: string
    }
  | {
      type: "path"
      key: string
      label: string
      hidden?: boolean
      description?: string
      mode: "file" | "directory"
    }
  | {
      type: "object"
      key: string
      label: string
      hidden?: boolean
      description?: string
      fields: ServiceFormField[]
    }
  | {
      type: "array"
      key: string
      label: string
      hidden?: boolean
      description?: string
      itemLabel: string
      itemNameKey?: string
      of: {
        type: "object"
        fields: ServiceFormField[]
      }
      defaultItem: Record<string, AuthoringValue>
    }
)

export type ServiceFormDefinition = {
  fields: ServiceFormField[]
}

export type ServiceSettingsDefinition = {
  scope: "space"
  schema: ServiceSettingsSchema
  form: ServiceFormDefinition
}

export type ServiceComposerSourceDefinition = ComposerSourceDescriptor

export type ServiceTaskDefinition = {
  id: string
  source: {
    type: "settings_array"
    key: string
  }
}

export type SandboxRuntimeTarget = {
  providerId: string
  environment: "host" | "virtual"
  os: string
  arch: string
}

export type ProviderMountLifecycle = "run" | "session" | "space"

export type ProviderMountSource = "managed" | "external"

export type ProviderMountApprovalMode = "required" | "implicit"

export type ProviderMountRequest = {
  key: string
  hostPath: string
  targetPath?: string
  readonly?: boolean
  create?: boolean
  lifecycle?: ProviderMountLifecycle
  source?: ProviderMountSource
  approval?: ProviderMountApprovalMode
}

export type ResolvedProviderMount = {
  providerId: string
  key: string
  hostPath: string
  path: string
  readonly: boolean
  lifecycle: ProviderMountLifecycle
  source: ProviderMountSource
}

export type ProviderMountResolutionContext = {
  providerId: string
  settings: Record<string, AuthoringValue> | null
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
  dirs: {
    spaceDir: string
    threadDir?: string
    sessionDir?: never
    runDir?: string
  }
  integration: ServiceRuntimeIntegrationContext
  log: (message: string) => void
}

export type ServiceExecutionContext = {
  input: Record<string, AuthoringValue>
  dirs: Record<string, AuthoringValue>
  tenant: Record<string, AuthoringValue>
  resolvedMounts: ResolvedProviderMount[]
  integration: ServiceRuntimeIntegrationContext
  log: (message: string) => void
}

export type ServiceHookRegistration = {
  name: string
  handler: (
    event: AuthoringValue,
    context: Record<string, AuthoringValue>,
  ) => AuthoringValue
  priority?: number
}

export type ServiceAccessRoot = {
  hostPath: string
  kind: "working_directory" | "additional_mount"
  source?: "user" | "external_directory"
  readonly?: boolean
}

export type ServiceStatusNoticeAction = {
  type: "approve_mount"
  label: string
  mountHostPath: string
}

export type ServiceStatusNotice = {
  level: "warning" | "info"
  message: string
  action?: ServiceStatusNoticeAction
}

export type ServiceStatus = {
  serviceId: string
  spaceSlug: string
  key: string
  label: string
  state: "active" | "disabled" | "inactive" | "error"
  error?: string
  lastTriggeredAt?: string
  notice?: ServiceStatusNotice
}

export type ServiceRuntimeConfig = {
  spaces: Array<{
    spaceSlug: string
    enabled: boolean
    settings: Record<string, AuthoringValue> | null
    accessRoots: ServiceAccessRoot[] | null
  }>
}

export type AppIngressEvent = {
  eventId: string
  connectionId: string
  appId?: string | null
  type?: string
  personId: string
  spaceSlug?: string
  content: string
  metadata: Record<string, AuthoringValue>
  externalEventId: string | null
  occurredAt: string
}

export type ServiceJsonValue =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<ServiceJsonValue>
  | { readonly [key: string]: ServiceJsonValue }

export type ServiceJsonObject = {
  readonly [key: string]: ServiceJsonValue
}

export type ServiceRunOperationInput = {
  spaceSlug: string
  operationId: string
  requestId?: string
  taskId?: string
  attemptId?: string
  chatJid?: string
  toolCallId?: string
  payload?: ServiceJsonObject
}

export type ServiceRunOperationResult = ServiceJsonObject

export type ServiceSpaceSummary = {
  slug: string
  displayName?: string | null
  description?: string | null
}

export type ServiceSpacesListInput = {
  query?: string
  limit?: number
  offset?: number
}

export type ServiceSpacesListResult = {
  spaces: ServiceSpaceSummary[]
  total: number
  hasMore: boolean
  nextOffset: number | null
}

export type ServiceSpacesGetInput = {
  spaceSlug: string
}

export type ServiceSpacesGetResult = {
  space: ServiceSpaceSummary | null
  composition?: AuthoringValue
}

export type ServiceLogger = {
  debug(message: string, metadata?: Record<string, AuthoringValue>): void
  info(message: string, metadata?: Record<string, AuthoringValue>): void
  warn(message: string, metadata?: Record<string, AuthoringValue>): void
  error(message: string, metadata?: Record<string, AuthoringValue>): void
}

export type ServiceTurnAttachmentInput = {
  kind?:
    | "audio"
    | "image"
    | "video"
    | "document"
    | "sticker"
    | "location"
    | "contact"
    | "other"
  mimeType?: string
  filename?: string
  placeholder?: string
  sizeBytes?: number
  durationSeconds?: number
  data?: Uint8Array
  path?: string
}

export type ServiceTurnInput = {
  target: {
    spaceSlug?: string
    threadId?: string
    sessionId?: never
    sessionMode?: "active" | "new"
    chatJid?: string
    transcriptionServiceId?: string
  }
  message: {
    role: "user"
    id?: string
    content: string
    timestamp?: string
    sender?: string
    senderName?: string
    isFromMe?: boolean
    attachments?: ServiceTurnAttachmentInput[]
  }
  idempotencyKey?: string
}

export type ServiceIntegrationStorage = {
  serviceDataDir: string
  userDataDir?: string
}

export type ServicePluginIntegration = {
  pluginId: string
  serviceSettings: Readonly<Record<string, AuthoringValue>> | null
  userSettings: Readonly<Record<string, AuthoringValue>> | null
  storage: ServiceIntegrationStorage
}

export type ServiceRuntimeIntegrationContext = {
  plugin: ServicePluginIntegration | null
}

export type ServiceTriggerAuthoringRequest = Readonly<
  Record<string, AuthoringValue>
>
export type ServiceTriggerAuthoringResult = Record<string, AuthoringValue>

export type ServiceRuntimeContext = {
  hostHttp: PluginHostHttp
  credentialRefs?: PluginCredentialRefs
  emitStatus: (status: ServiceStatus) => void
  spaces: {
    list: (
      input?: ServiceSpacesListInput,
    ) => Promise<ServiceSpacesListResult> | ServiceSpacesListResult
    get: (
      input: ServiceSpacesGetInput,
    ) => Promise<ServiceSpacesGetResult> | ServiceSpacesGetResult
  }
  triggerAuthoring?: {
    describeSources: (
      input: ServiceTriggerAuthoringRequest,
    ) => Promise<ServiceTriggerAuthoringResult> | ServiceTriggerAuthoringResult
    preview: (
      input: ServiceTriggerAuthoringRequest,
    ) => Promise<ServiceTriggerAuthoringResult> | ServiceTriggerAuthoringResult
    propose: (
      input: ServiceTriggerAuthoringRequest,
    ) => Promise<ServiceTriggerAuthoringResult> | ServiceTriggerAuthoringResult
  }
  log: (message: string, metadata?: Record<string, AuthoringValue>) => void
  logger: ServiceLogger
  integration: ServiceRuntimeIntegrationContext
  storageDir: string
}

export type ServiceRuntime = {
  configure: (config: ServiceRuntimeConfig) => Promise<void> | void
  runOperation?: (
    input: ServiceRunOperationInput,
  ) => Promise<ServiceRunOperationResult> | ServiceRunOperationResult
  dispatchAppIngress?: (event: AppIngressEvent) => Promise<void> | void
  dispose?: () => Promise<void> | void
}

export type ServiceToolAccessHint =
  import("@outer/processor").ProcessorToolAccessHint
export type ServiceToolContext =
  import("@outer/processor").ProcessorToolInvocationContext
export type ServiceToolInputSchema =
  import("@outer/processor").ProcessorToolInputSchema
export type ServiceToolParseFailure =
  import("@outer/processor").ProcessorToolParseFailure
export type ServiceToolParseResult<TArgs = Record<string, AuthoringValue>> =
  import("@outer/processor").ProcessorToolParseResult<TArgs>
export type ServiceToolParseSuccess<TArgs = Record<string, AuthoringValue>> =
  import("@outer/processor").ProcessorToolParseSuccess<TArgs>

export type ServiceBundledSkillDefinition = {
  id: string
  displayName?: string
  description: string
  content: string
  disableModelInvocation?: boolean
  image?: string | null
}

export type OuterServiceDefinition = {
  id: string
  displayName: string
  description: string
  enabledByDefault: boolean
  runtimeMetadata?: Record<string, AuthoringValue>
  workingWords?: string[]
  workingWordsMode?: "append" | "replace"
  settings?: ServiceSettingsDefinition
  composerSources?: ServiceComposerSourceDefinition[]
  taskTrees?: ServiceTaskDefinition[]
  processors?: import("@outer/processor/executor").ExecutorDefinition[]
  skills?: ServiceBundledSkillDefinition[]
  resolveMounts?: (
    context: ProviderMountResolutionContext,
  ) => ProviderMountRequest[] | Promise<ProviderMountRequest[]>
  registerHooks?: (
    context: ServiceExecutionContext,
  ) => ServiceHookRegistration[]
  createRuntime?: (context: ServiceRuntimeContext) => ServiceRuntime
  [OUTER_SERVICE_DEFINITION_MARKER]: number
}
