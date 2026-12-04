import type {
  ProcessorPlainValue,
  ProcessorUnknownRecord,
  ProcessorToolDefinition,
  ProcessorToolPlace,
} from "./core/types.js"

export type {
  ProcessorHarnessModelDescriptor,
  ProcessorHarnessToolDefinition,
  ProcessorLlmSession,
  ProcessorLlmSessionInput,
  ProcessorLlmTurnInput,
  ProcessorPlainValue,
  ProcessorRunResult,
  ProcessorSettlementOptions,
  ProcessorStreamEvent,
  ProcessorThreadPrompt,
  ProcessorToolAccessHint,
  ProcessorToolConfiguration,
  ProcessorToolDefinition,
  ProcessorToolDescriptor,
  ProcessorToolEffects,
  ProcessorToolInputSchema,
  ProcessorToolInvocationContext,
  ProcessorToolOutputSchema,
  ProcessorToolParseFailure,
  ProcessorToolParseResult,
  ProcessorToolParseSuccess,
  ProcessorToolPermissionRequest,
  ProcessorToolPreflightContext,
  ProcessorToolPreflightResult,
  ProcessorTurnStreamState,
  ProcessorUserMessagePart,
  ProcessorMessageFile,
  ProcessorUnknownRecord,
} from "./core/types.js"
export { ProcessorUnknownRecordSchema } from "./core/types.js"

export const OUTER_TOOL_PACKAGE_DEFINITION_MARKER =
  "__outerToolPackageDefinition"
export const OUTER_TOOL_PACKAGE_DEFINITION_VERSION = "tool_package_v1"

export interface RuntimeToolBridge {
  sendServiceOperationAndWait?: (payload: ProcessorUnknownRecord) => Promise<{
    requestId: string
    ok: boolean
    result?: ProcessorUnknownRecord
    error?: {
      message?: string
      details?: ProcessorPlainValue
    }
  }>
  invokeCallableAndWait?: (payload: ProcessorUnknownRecord) => Promise<{
    toolCallId: string
    path: string
    status: "completed" | "paused" | "error"
    result:
      | {
          ok: true
          data: ProcessorPlainValue
        }
      | {
          ok: false
          error: {
            code: string
            message: string
            status?: string
            details?: ProcessorUnknownRecord
            retryable?: boolean
          }
        }
    isError?: boolean
  }>
  authorizePermission?: (
    payload: ProcessorUnknownRecord,
  ) => Promise<ProcessorPlainValue>
  recordToolIntent?: (payload: {
    readonly toolCallId: string
    readonly toolName: string
    readonly phase: "intent" | "result"
  }) => Promise<{
    readonly disposition: "recorded" | "interrupted" | "kept"
    readonly message?: string
  }>
}

export interface RuntimeToolIpcFileStoreDependencies {
  writeJsonFile?: (dir: string, data: ProcessorUnknownRecord) => Promise<string>
  stageAttachment?: (input: { ipcDir: string; sourcePath: string }) => Promise<{
    relativePath: string
    fileName: string
  }>
}

export interface RuntimeToolContext {
  chatJid: string
  spaceSlug: string
  place?: ProcessorToolPlace
  runId?: string
  taskId?: string
  attemptId?: string
  threadId?: string
  processorSessionId?: string
  workspacePrimaryDir?: string
  workspaceLocalDir?: string
  workspaceExtraDir?: string
  workspaceProcessorDir?: string
  mountedPaths?: Array<{
    hostPath: string
    targetPath: string
    readonly: boolean
    source: string
  }>
  hostHomeDirectory?: string
  sandboxHomeDirectory?: string
  externalMounts?: Array<{
    hostPath: string
    targetPath: string
    readonly: boolean
    source?: "user" | "external_directory"
  }>
  ipcDir: string
  exchangeDir?: string
  hostBridge?: RuntimeToolBridge
}

export interface OuterToolPackageDefinition {
  id: string
  displayName: string
  description: string
  tools: ProcessorToolDefinition[]
  [OUTER_TOOL_PACKAGE_DEFINITION_MARKER]: typeof OUTER_TOOL_PACKAGE_DEFINITION_VERSION
}
