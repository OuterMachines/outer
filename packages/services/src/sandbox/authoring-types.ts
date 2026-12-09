export type SandboxRuntimeTarget = {
  providerId: string
  environment: "host" | "virtual"
  os: string
  arch: string
}

export type ProviderMountLifecycle = RunnerProviderMountLifecycle

export type ProviderMountSource = "managed" | "external"

export type ResolvedProviderMount = {
  providerId: string
  key: string
  hostPath: string
  path: string
  readonly: boolean
  lifecycle: ProviderMountLifecycle
  source: ProviderMountSource
}

export type ServiceIntegrationStorage = {
  serviceDataDir: string
  userDataDir?: string
}

export type ServicePluginIntegration = {
  pluginId: string
  serviceSettings: Readonly<ServiceIntegrationSettings> | null
  userSettings: Readonly<ServiceIntegrationSettings> | null
  storage: ServiceIntegrationStorage
}

export type ServiceRuntimeIntegrationContext = {
  plugin: ServicePluginIntegration | null
}
import type {
  RunnerError,
  RunnerProviderMountLifecycle,
} from "@outer/invocation-runtime-protocol"

type ServiceIntegrationSettings = NonNullable<RunnerError["details"]>
