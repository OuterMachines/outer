import * as Schema from "effect/Schema"

export const PLUGIN_DATA_MCP_METHOD = "outer/plugin_data"

export const PluginDataOperationSchema = Schema.Literals([
  "scope",
  "read",
  "list",
  "write",
  "history",
]).annotate({
  identifier: "PluginDataOperation",
  description:
    "What a plugin asks of its data: its scope in the calling Task's Space, a read, a list or a write of its notes or the Space folder, or one read-only query of the history its declared Task maintains from.",
})
export type PluginDataOperation = Schema.Schema.Type<
  typeof PluginDataOperationSchema
>

export const PluginDataRequestSchema = Schema.Struct({
  callId: Schema.NonEmptyString,
  operation: PluginDataOperationSchema,
  input: Schema.JsonObject,
}).annotate({
  identifier: "PluginDataRequest",
  description:
    "A plugin MCP server's request for its plugin's data while it answers one tool call. The call id names the call in flight, so the Gateway answers as that call's Task and its person, for the plugin that owns the server; the request never names a plugin, a Task or a person.",
})
export type PluginDataRequest = Schema.Schema.Type<
  typeof PluginDataRequestSchema
>

export const PluginDataResultSchema = Schema.Struct({
  value: Schema.Json,
}).annotate({
  identifier: "PluginDataResult",
  description: "The Gateway's answer to one plugin data request.",
})
export type PluginDataResult = Schema.Schema.Type<typeof PluginDataResultSchema>
