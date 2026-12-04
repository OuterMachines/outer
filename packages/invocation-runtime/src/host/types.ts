import type { PlaceInUse } from "#runner-host/place-in-use"
import type { ModelTransportEndpointScope } from "@outer/invocation-runtime/host/model-transport-endpoint"
import type { AttemptLlmHost } from "@outer/invocation-runtime/host/llm-host"
import type {
  RunnerModel,
  RunnerReadOnlyCommandResult,
} from "@outer/invocation-runtime-protocol"
import type { RunnerReadOnlyCommand } from "#runner-channel"
import type { ToolProgramHostControlServiceApi } from "@outer/services/execution-surface"
import type {
  ProgramPlaceHost,
  ToolDispatchHost,
} from "@outer/services/execution-surface/runtime"
import type { ExecutionSurfaceBootstrapResult } from "@outer/services/execution-surface/runtime"
import type { ServiceRuntime } from "../services/runtime.js"
import type { ServiceDirectories } from "../services/types/index.js"
import type { RunnerHostBridgeApi } from "../tools/host-bridge.js"
import type { McpToolsLearning } from "@outer/invocation-runtime/tools/mcp-proxy"
import type { ToolFileStore } from "@outer/invocation-runtime/host/tool-files"
import type { SandboxRunInput, ThreadPromptContext } from "../types/index.js"
import type { InvocationRuntimeResourceController } from "@outer/invocation-runtime/host/invocation-resource-controller"
import type { ToolCallStream } from "./tool-call-stream.js"
import type {
  adaptEnabledToolsForSession,
  HostToolInventoryEntry,
} from "./tool-runtime.js"

export interface HostSessionState {
  input: SandboxRunInput
  readonly directories: ServiceDirectories
  readonly commandEnvironmentFile: string | undefined
  readonly providerRuntime: ServiceRuntime
  readonly hostBridge: RunnerHostBridgeApi
  readonly rawToolInventory: HostToolInventoryEntry[]
  mcpToolsLearning: McpToolsLearning | undefined
  readonly unlistedMcpServers: ReadonlyArray<{
    readonly serverName: string
    readonly reason: string
  }>
  readonly toolInventory: HostToolInventoryEntry[]
  readonly toolAdaptation: Parameters<typeof adaptEnabledToolsForSession>[1]
  readonly toolDispatchHost?: ToolDispatchHost
  readonly toolFiles: ToolFileStore
  readonly executionSurfaceRuntimeState?: ExecutionSurfaceBootstrapResult["runtimeState"]
  readonly executionSurfaceRuntimeDispose?: () => Promise<void>
  readonly programShellsDispose: () => Promise<void>
  readonly programReadOnlyCommand: (
    request: RunnerReadOnlyCommand,
  ) => Promise<RunnerReadOnlyCommandResult>
  readonly programPlaceHost: ProgramPlaceHost
  readonly placeInUse: PlaceInUse
  readonly executionSurfaceHostControl?: ToolProgramHostControlServiceApi
  normalizedThreadPrompt?: ThreadPromptContext
  readonly model: RunnerModel | undefined
  readonly toolCallStream: ToolCallStream
  resourceController: InvocationRuntimeResourceController
  readonly currentProcessorSessionId: string
  readonly modelTransportEndpoints: ModelTransportEndpointScope
  llmHost: AttemptLlmHost
}
