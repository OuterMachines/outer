import type { McpCaller } from "#outer/apps/mcp-caller"
import { Context, Data, type Effect, type Schema } from "effect"

export const MCP_HOST_CALL_META_KEY = "outer/call"
export const MCP_HOST_TASK_META_KEY = "outer/task"

export class McpHostRequestRefused extends Data.TaggedError(
  "McpHostRequestRefused",
)<{
  readonly code: string
  readonly message: string
}> {}

export type McpHostJsonObject = Schema.Schema.Type<typeof Schema.JsonObject>

export type McpHostRequest = {
  readonly personId: string
  readonly serverId: string
  readonly ownerPluginId: string | undefined
  readonly callId: string
  readonly caller: McpCaller
  readonly method: string
  readonly params: McpHostJsonObject
}

export type McpServerHostRequestsApi = {
  readonly handle: (
    request: McpHostRequest,
  ) => Effect.Effect<McpHostJsonObject, McpHostRequestRefused>
}

export class McpServerHostRequests extends Context.Service<
  McpServerHostRequests,
  McpServerHostRequestsApi
>()("@outer/distro/McpServerHostRequests") {}
