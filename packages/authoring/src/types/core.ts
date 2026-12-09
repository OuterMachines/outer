import type { PluginComputerSetup } from "@outer/gate/contracts/computer-setup"
import type {
  ExecutionCredentialRef,
  ExecutionProviderAuthProfile,
} from "@outer/gate/contracts/execution-credentials"
import type {
  ProtocolProviderHostHttp,
  ProtocolProviderHostHttpRequest,
  ProtocolProviderHostHttpResult,
} from "@outer/services/protocol"
import type { Schema } from "effect"
import type { ServiceFormDefinition } from "../service-types.js"

export const OUTER_PLUGIN_DEFINITION_MARKER = "__outerPluginDefinitionVersion"
export const OUTER_PLUGIN_DEFINITION_VERSION = 1

/** Values crossing the plugin authoring ABI before an owning schema narrows them. */
export type AuthoringValue = Parameters<typeof structuredClone>[0]

export type PluginScopedSettingsDefinition = {
  schema: Schema.Schema<Record<string, AuthoringValue>>
  form: ServiceFormDefinition
}

export type PluginLogger = {
  debug(message: string, meta?: Record<string, AuthoringValue>): void
  info(message: string, meta?: Record<string, AuthoringValue>): void
  warn(message: string, meta?: Record<string, AuthoringValue>): void
  error(message: string, meta?: Record<string, AuthoringValue>): void
}

export type PluginStoragePaths = {
  serviceDataDir: string
  userDataDir?: string
}

export type PluginUserStoragePaths = PluginStoragePaths & {
  userDataDir: string
}

export type PluginRuntimePackEntrypoint = {
  readonly packId: string
  readonly version: string
  readonly contentAddress: string
  readonly entrypoint: string
  readonly grantRef: string
  readonly resolutionSetFingerprint: string
}

export type PluginRuntimePackCredentialBinding = {
  readonly reference: string
  readonly versionFingerprint: string
}

export type PluginRuntimePackCommand = {
  readonly grantRef: string
  readonly args: ReadonlyArray<string>
  readonly workingDirectory?: string
  readonly environment: Readonly<Record<string, string>>
  readonly credentialBindings?: ReadonlyArray<PluginRuntimePackCredentialBinding>
  readonly generatedSecretNames?: ReadonlyArray<string>
  readonly sandbox?: PluginRuntimePackSandbox
  readonly stdinBase64?: string
  readonly timeoutMs?: number
}

export type PluginRuntimePackSandbox = {
  readonly localHttpPorts: ReadonlyArray<number>
}

export type PluginRuntimePackCommandResult = {
  readonly status: number | null
  readonly stdoutBase64: string
  readonly stderr: string
  readonly timedOut: boolean
}

export type PluginRuntimePackHostControl = {
  execute(
    input: PluginRuntimePackCommand,
  ): Promise<PluginRuntimePackCommandResult>
  openSession(input: PluginRuntimePackCommand): Promise<{
    readonly sessionId: string
    readonly processId: number
    readonly generatedSecrets?: Readonly<Record<string, string>>
  }>
  writeSession(input: {
    readonly sessionId: string
    readonly payloadBase64: string
    readonly end?: boolean
  }): Promise<void>
  pollSession(input: {
    readonly sessionId: string
    readonly afterSequence: number
  }): Promise<{
    readonly frames: ReadonlyArray<{
      readonly sequence: number
      readonly stream: "stdout" | "stderr"
      readonly payloadBase64: string
    }>
    readonly status: "running" | "exited" | "failed"
    readonly exitCode: number | null
  }>
  signalSession(input: {
    readonly sessionId: string
    readonly signal: "SIGTERM" | "SIGKILL"
  }): Promise<void>
  closeSession(input: { readonly sessionId: string }): Promise<void>
}

export type PluginCredentialRefs = {
  has(providerId: string): boolean
  getRef(providerId: string): ExecutionCredentialRef | null
  profile(providerId: string): ExecutionProviderAuthProfile | null
}

export type PluginHostHttpRequest = ProtocolProviderHostHttpRequest
export type PluginHostHttpResult = ProtocolProviderHostHttpResult
export type PluginHostHttp = ProtocolProviderHostHttp

export type PluginHostControl = {
  readonly runtimePack: PluginRuntimePackHostControl
  readonly place?: {
    readonly inspectProvider?: (input: {
      readonly providerId: string
    }) => Promise<AuthoringValue>
  }
}

export type PluginSpaceAccount = {
  readonly accountId: string
  readonly identity: string
}

export type PluginSpaceSettings = {
  readonly spaceId: string
  readonly spaceSlug: string
  readonly spaceName: string
  readonly spaceDescription: string | null
  readonly settings: Record<string, AuthoringValue>
  readonly account?: PluginSpaceAccount | null
  readonly main?: boolean
}

export type PluginAccountSecret = {
  readonly accountId: string
  readonly identity: string
  readonly secret: string
}

export type PluginAccountsHost = {
  readonly secret: (input?: {
    readonly accountId?: string
  }) => Promise<PluginAccountSecret>
}

export type PluginUserRuntimeContext = {
  pluginId: string
  personId: string
  spaces?: ReadonlyArray<PluginSpaceSettings>
  serviceSettings: Record<string, AuthoringValue> | null
  userSettings: Record<string, AuthoringValue> | null
  updateUserSettings: (
    settings: Record<string, AuthoringValue> | null,
  ) => Promise<void> | void
  storage: PluginUserStoragePaths
  logger: PluginLogger
  credentialRefs: PluginCredentialRefs
  hostHttp: PluginHostHttp
  hostControl: PluginHostControl
  accounts: PluginAccountsHost
  runtimePacks: Readonly<Record<string, PluginRuntimePackEntrypoint>>
}

export type PluginUserAuthContext = PluginUserRuntimeContext & {
  args: string[]
  projectRoot?: string
}

export type PluginGatewayServiceRuntimeContext = {
  pluginId: string
  serviceSettings: Record<string, AuthoringValue> | null
  storage: PluginStoragePaths
  logger: PluginLogger
}

export type PluginUserActionResult = {
  status?: Record<string, AuthoringValue> | null
}

export type PluginManagedMcpServerResolvedConfig = {
  transport?: "stdio" | "streamable_http"
  url?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  status?: "active" | "disabled"
}

export type PluginManagedMcpServerDefinition = {
  serverId: string
  name: string
  transport?: "stdio" | "streamable_http"
  url?: string
  entry?: string
  hidden?: boolean
  locked?: boolean
  resolveConfig?: (
    input: PluginUserRuntimeContext,
  ) =>
    | PluginManagedMcpServerResolvedConfig
    | null
    | Promise<PluginManagedMcpServerResolvedConfig | null>
}

export type PluginManagedAppResolvedConfig = {
  env?: Record<string, string>
  status?: "active" | "disabled"
  scopes?: string[]
  spaceSlugs?: string[]
}

export type PluginManagedAppDefinition = {
  appId: string
  name: string
  entry: string
  version?: string | null
  deviceName?: string | null
  scopes: string[]
  spaceSlugs?: string[]
  tokenEnv?: string
  gatewayEnv?: string
  connectionIdEnv?: string
  hidden?: boolean
  locked?: boolean
  resolveConfig?: (
    input: PluginUserRuntimeContext,
  ) =>
    | PluginManagedAppResolvedConfig
    | null
    | Promise<PluginManagedAppResolvedConfig | null>
}

export type PluginUserActionDefinition = {
  id: string
  label: string
  description?: string
  danger?: boolean
  input?: PluginScopedSettingsDefinition
  run: (
    input: PluginUserRuntimeContext,
    actionInput?: Record<string, AuthoringValue> | null,
  ) => void | PluginUserActionResult | Promise<void | PluginUserActionResult>
}

export type PluginUserSettingsTarget =
  | {
      page: "user_settings"
      section: "connections" | "processors"
    }
  | {
      page: "settings"
      section: "plugins"
      itemKind: "plugin"
      itemId: string
    }

export type PluginUserSettingsDefinition = PluginScopedSettingsDefinition & {
  settingsTarget?: PluginUserSettingsTarget
  status?: (
    input: PluginUserRuntimeContext,
  ) =>
    | Record<string, AuthoringValue>
    | null
    | Promise<Record<string, AuthoringValue> | null>
  actions?: PluginUserActionDefinition[]
}

export type PluginSetupStartInput = {
  redirectUri: string
  state: string
  space?: PluginSpaceSettings
}

export type PluginSetupStart = { open: string } | { done: true }

export type PluginSetupCompleteInput = {
  query: Record<string, string>
}

export type PluginSetupDefinition =
  | PluginCodeSetupDefinition
  | PluginAccountSetupDefinition

export type PluginSetupStep = {
  readonly text: string
  readonly link?: {
    readonly label: string
    readonly url?: string
    readonly plugin?: string
  }
}

export type PluginAccountSetupDefinition = {
  label: string
  description?: string
  auto?: boolean
  account: string
  steps?: ReadonlyArray<PluginSetupStep>
}

export type PluginCodeSetupDefinition = {
  label: string
  description?: string
  spaceFields?: ReadonlyArray<string>
  spaceAvatar?: boolean
  auto?: boolean
  account?: undefined
  steps?: ReadonlyArray<PluginSetupStep>
  check: (input: PluginUserRuntimeContext) => boolean | Promise<boolean>
  start: (
    input: PluginUserRuntimeContext,
    start: PluginSetupStartInput,
  ) => PluginSetupStart | Promise<PluginSetupStart>
  complete?: (
    input: PluginUserRuntimeContext,
    complete: PluginSetupCompleteInput,
  ) => void | Promise<void>
}

export type PluginComputerSetupCheck =
  | { readonly state: "ready" }
  | {
      readonly state: "needed"
      readonly root?: boolean
      readonly reason?: string
    }
  | { readonly state: "not_supported"; readonly reason: string }

export type PluginComputerSetupDefinition = PluginComputerSetup & {
  check?: (
    input: PluginUserRuntimeContext,
  ) => PluginComputerSetupCheck | Promise<PluginComputerSetupCheck>
  run?: (input: PluginUserRuntimeContext) => void | Promise<void>
  progress?: (input: PluginUserRuntimeContext) => {
    readonly receivedBytes: number
    readonly expectedBytes: number | null
  } | null
  remove?: (input: PluginUserRuntimeContext) => void | Promise<void>
}

export type PluginSettingsDefinition = {
  service?: PluginScopedSettingsDefinition
  user?: PluginUserSettingsDefinition
}
