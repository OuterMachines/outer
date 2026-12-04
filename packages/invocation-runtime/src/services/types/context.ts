import type {
  ResolvedProviderMount,
  ServiceExecutionContext as SdkServiceExecutionContext,
} from "@outer/authoring"

import type { SandboxRunInput } from "../../types/index.js"

export interface ServiceDirectories {
  workspacePrimaryDir: string
  workspaceLocalDir?: string
  workspaceExtraDir: string
  workspaceProcessorDir: string
  sharedAuthDir?: string
  exchangeDir: string
  ipcDir: string
  ipcInputRootDir: string
}

export interface ServiceTenantContext {
  tenantKey: string
  chatJid: string
  runId?: string
  processorSessionId?: string
}

export interface ServiceExecutionContext extends Omit<
  SdkServiceExecutionContext,
  "input" | "dirs" | "tenant"
> {
  input: SandboxRunInput
  dirs: ServiceDirectories
  tenant: ServiceTenantContext
  resolvedMounts: ResolvedProviderMount[]
  log: (message: string) => void
}
