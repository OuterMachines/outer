import type { ExecutionSurfaceRuntimeCapabilities } from "./runtime.js"

/** Unparsed host material owned by the execution-surface boundary. */
export type ExecutionSurfaceValue = Parameters<typeof structuredClone>[0]

export interface ExecutionSurfacePrepareInput {
  spaceSlug: string
  runId?: string
  threadId?: string
  sessionId?: never
  chatJid?: string
}

export interface ExecutionSurfacePrepareResult {
  label: string
  runnerConfig?: Record<string, ExecutionSurfaceValue> | null
  capabilities?: ExecutionSurfaceRuntimeCapabilities | null
}
