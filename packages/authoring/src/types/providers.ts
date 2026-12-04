import type { AuthoringValue } from "./core.js"

export type PluginAuthMethod = {
  type: "api_key" | "oauth" | "token" | "device_code"
  label?: string
  instructions?: string
}

export type PluginProviderApi = string

export type PluginProviderOAuthCredentials = {
  access: string
  refresh: string
  expires: number
  accountId?: string
  enterpriseUrl?: string
  [key: string]: AuthoringValue
}

export type PluginProviderOAuthAuthInfo = {
  url: string
  instructions?: string
  form?: Record<string, string>
}

export type PluginProviderOAuthDeviceCodeInfo = {
  userCode: string
  verificationUri: string
  intervalSeconds?: number
  expiresInSeconds?: number
}

export type PluginProviderOAuthPrompt = {
  message: string
  placeholder?: string
  allowEmpty?: boolean
}

export type PluginProviderOAuthSelectPrompt = {
  message: string
  options: Array<{
    id: string
    label: string
  }>
}

export type PluginProviderOAuthLoginCallbacks = {
  signal?: AbortSignal
  returnUrl?: string
  onReturn?: () => Promise<string>
  onAuth: (info: PluginProviderOAuthAuthInfo) => void | Promise<void>
  onDeviceCode: (
    info: PluginProviderOAuthDeviceCodeInfo,
  ) => void | Promise<void>
  onPrompt: (prompt: PluginProviderOAuthPrompt) => Promise<string>
  onManualCodeInput?: () => Promise<string>
  onSelect: (
    prompt: PluginProviderOAuthSelectPrompt,
  ) => Promise<string | undefined>
}

export type PluginProviderOAuthDefinition = {
  name?: string
  usesCallbackServer?: boolean
  login: (
    callbacks: PluginProviderOAuthLoginCallbacks,
  ) => Promise<PluginProviderOAuthCredentials>
  refreshToken?: (
    credentials: PluginProviderOAuthCredentials,
  ) => PluginProviderOAuthCredentials | Promise<PluginProviderOAuthCredentials>
  getApiKey?: (
    credentials: PluginProviderOAuthCredentials,
  ) => string | Promise<string>
  [key: string]: AuthoringValue
}

export type PluginProviderModelDefinition = {
  id: string
  name: string
  baseUrl?: string
  api?: PluginProviderApi
  reasoning: boolean
  reasoningEfforts?: string[]
  variants?: string[]
  input: Array<"text" | "image">
  cost: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
  }
  contextWindow: number
  maxTokens: number
  speedTiers?: string[]
  speedTierMappings?: Record<string, string>
  headers?: Record<string, string>
  compat?: AuthoringValue
}

export type PluginModelAccessProviderDefinition = {
  id: string
  accountProviderId?: string
  name?: string
  methods?: PluginAuthMethod[]
  baseUrl?: string
  apiKey?: string
  api?: PluginProviderApi
  headers?: Record<string, string>
  credentialHeaders?: Record<string, string>
  authHeader?: boolean
  oauth?: PluginProviderOAuthDefinition
  models?: PluginProviderModelDefinition[]
}
