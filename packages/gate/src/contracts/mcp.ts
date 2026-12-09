import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { McpToolAnnotationHintsSchema } from "@outer/gate/contracts/callable-admission"
import { PlaceTargetSchema } from "@outer/gate/contracts/place"
import { TaskIdSchema } from "@outer/gate/contracts/task-refs"
import {
  type Effect,
  Context as EffectContext,
  Schema,
  type Scope,
} from "effect"
import type { GatewayServiceEffect } from "./common.js"
import { GatewayNonEmptyStringSchema, GatewayRecordSchema } from "./common.js"

const McpStatusSchema = Schema.Literals(["active", "disabled"])
const McpRuntimeStateSchema = Schema.Literals([
  "connecting",
  "ready",
  "error",
  "closed",
])
const McpPreflightStateSchema = Schema.Literals([
  "connecting",
  "ready",
  "error",
  "closed",
  "disabled",
  "missing",
])
const McpTaskIdWireSchema = Schema.toEncoded(TaskIdSchema)
const McpTaskThreadIdWireSchema = Schema.toEncoded(TaskIdSchema)

const McpOptionalRunIdSchema = Schema.optional(Schema.String)

export const McpCallingAttemptSchema = Schema.Struct({
  attemptId: GatewayNonEmptyStringSchema,
  grantId: GatewayNonEmptyStringSchema,
}).annotate({
  identifier: "McpCallingAttempt",
  description:
    "The live Attempt making an MCP call and its grant; the gateway reads both rows and refuses an Attempt that has ended.",
})
export type McpCallingAttempt = Schema.Schema.Type<
  typeof McpCallingAttemptSchema
>
const McpOptionalSpaceSlugSchema = Schema.optional(Schema.String)

export const McpCapabilitiesInputSchema = Schema.Struct({
  spaceSlug: McpOptionalSpaceSlugSchema,
  runId: McpOptionalRunIdSchema,
  taskId: Schema.optional(McpTaskIdWireSchema),
  waitForAppProviders: Schema.optional(Schema.Boolean),
})
const McpOptionalToolCallIdSchema = Schema.optional(Schema.String)
const McpServerIdSchema = GatewayNonEmptyStringSchema

export const McpToolCallInputSchema = Schema.Struct({
  spaceSlug: McpOptionalSpaceSlugSchema,
  serverId: McpServerIdSchema,
  toolName: GatewayNonEmptyStringSchema,
  arguments: Schema.optional(GatewayRecordSchema),
  args: Schema.optional(GatewayRecordSchema),
  runId: McpOptionalRunIdSchema,
  threadId: Schema.optional(McpTaskThreadIdWireSchema),
  sessionId: Schema.optionalKey(Schema.Never),
  chatJid: Schema.optional(Schema.String),
  toolCallId: McpOptionalToolCallIdSchema,
  attempt: McpCallingAttemptSchema,
})

export const McpNotificationInputSchema = Schema.Struct({
  spaceSlug: McpOptionalSpaceSlugSchema,
  serverId: McpServerIdSchema,
  method: GatewayNonEmptyStringSchema,
  params: Schema.optional(GatewayRecordSchema),
  taskId: Schema.optional(McpTaskIdWireSchema),
})
const McpUriSchema = GatewayNonEmptyStringSchema

export const McpReadResourceInputSchema = Schema.Struct({
  spaceSlug: McpOptionalSpaceSlugSchema,
  serverId: McpServerIdSchema,
  uri: McpUriSchema,
  taskId: Schema.optional(McpTaskIdWireSchema),
  attempt: Schema.optional(McpCallingAttemptSchema),
})

export const McpGetPromptInputSchema = Schema.Struct({
  spaceSlug: McpOptionalSpaceSlugSchema,
  serverId: McpServerIdSchema,
  promptName: GatewayNonEmptyStringSchema,
  arguments: Schema.optional(GatewayRecordSchema),
  taskId: Schema.optional(McpTaskIdWireSchema),
  attempt: Schema.optional(McpCallingAttemptSchema),
})

export const ManagedMcpServerToolsFromSchema = Schema.Struct({
  program: GatewayNonEmptyStringSchema,
  version: GatewayNonEmptyStringSchema,
}).annotate({
  identifier: "ManagedMcpServerToolsFrom",
  description:
    "The pinned program whose version alone decides a plugin MCP server's tools, such as Cua's driver, so the tools listed in a place are kept for that version across builds of the plugin.",
})
export type ManagedMcpServerToolsFrom = Schema.Schema.Type<
  typeof ManagedMcpServerToolsFromSchema
>

export const ManagedMcpServerToolSchema = Schema.Struct({
  name: GatewayNonEmptyStringSchema,
  description: Schema.optional(Schema.String),
  inputSchema: GatewayRecordSchema,
  outputSchema: Schema.optional(GatewayRecordSchema),
  annotations: Schema.optional(McpToolAnnotationHintsSchema),
  internal: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "The tool acts only on Outer's own data for the calling Task, as a plugin's internal tool does, so a Task whose declared effects or internal reach leave out outward tools is still offered it. Only a prepared plugin's manifest can say so.",
  }),
  web: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "The tool reaches the web, as a browser does, so a place whose web access is off offers it to no Task. Only a prepared plugin's manifest can say so.",
  }),
  transcription: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "The tool transcribes audio with the Space's dictation service, so a Space whose dictation names no transcription service offers it to no Task. Only a prepared plugin's manifest can say so.",
  }),
  image: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "The tool makes or edits images, so a Space whose agent has no image service offers it to no Task, and a Task whose harness keeps an image tool of its own is offered no other. Only a prepared plugin's manifest can say so.",
  }),
}).annotate({
  identifier: "ManagedMcpServerTool",
  description:
    "One tool of a plugin's MCP server as its prepared manifest records it, so a Task is offered the tool before the server starts.",
})
export type ManagedMcpServerTool = Schema.Schema.Type<
  typeof ManagedMcpServerToolSchema
>

export const RUNTIME_PACK_MCP_METHOD = "outer/runtime_pack"

export const McpRuntimePackRequestSchema = Schema.Struct({
  callId: GatewayNonEmptyStringSchema,
  packId: GatewayNonEmptyStringSchema,
  entrypoint: GatewayNonEmptyStringSchema,
}).annotate({
  identifier: "McpRuntimePackRequest",
  description:
    "A plugin MCP server's request, while it answers one tool call, for the path of one entrypoint of a runtime pack its own plugin declares. The Gateway answers only for a place of its own computer's target, where its runtime packs are installed.",
})
export type McpRuntimePackRequest = Schema.Schema.Type<
  typeof McpRuntimePackRequestSchema
>

export const McpRuntimePackResultSchema = Schema.Struct({
  path: GatewayNonEmptyStringSchema,
  version: GatewayNonEmptyStringSchema,
  readPaths: Schema.Array(GatewayNonEmptyStringSchema),
}).annotate({
  identifier: "McpRuntimePackResult",
  description:
    "Where the requested runtime pack entrypoint is, its version, and the folders of the pack its server reads, which the exec server admits into that server's boundary when it starts it inside a sandbox.",
})
export type McpRuntimePackResult = Schema.Schema.Type<
  typeof McpRuntimePackResultSchema
>

export const MCP_SERVER_STOPPED_METHOD = "outer/mcp/server_stopped"

export const McpServerStoppedRequestSchema = Schema.Struct({
  callId: GatewayNonEmptyStringSchema,
  output: Schema.String.check(Schema.isMaxLength(65_536)),
}).annotate({
  identifier: "McpServerStoppedRequest",
  description:
    "The runner's report, while it answers one tool call, that the call's MCP server stopped before it answered, with the end of what the server wrote to its standard error. The Gateway keeps the whole output in its log.",
})
export type McpServerStoppedRequest = Schema.Schema.Type<
  typeof McpServerStoppedRequestSchema
>

export const McpServerStoppedResultSchema = Schema.Struct({
  reason: Schema.String,
}).annotate({
  identifier: "McpServerStoppedResult",
  description:
    "The few last lines of the stopped server's standard error the Task may read, capped and with secrets redacted; empty when nothing it wrote can be shown.",
})
export type McpServerStoppedResult = Schema.Schema.Type<
  typeof McpServerStoppedResultSchema
>

export const ManagedMcpServerTargetSchema = Schema.Struct({
  target: PlaceTargetSchema,
  compiledEntry: GatewayNonEmptyStringSchema,
}).annotate({
  identifier: "ManagedMcpServerTarget",
  description:
    "How a plugin's MCP server starts on one target: the prepared module the place runs. A server is offered only in a place whose target it names.",
})
export type ManagedMcpServerTarget = Schema.Schema.Type<
  typeof ManagedMcpServerTargetSchema
>

export const McpToolDefinitionSchema = Schema.Struct({
  toolRevision: Schema.optional(Schema.String),
  serverId: McpServerIdSchema,
  serverName: Schema.String,
  name: GatewayNonEmptyStringSchema,
  description: Schema.String,
  inputSchema: GatewayRecordSchema,
  outputSchema: Schema.optional(GatewayRecordSchema),
  folderBindingRequired: Schema.optional(Schema.Boolean),
})

export const McpResourceDefinitionSchema = Schema.Struct({
  serverId: McpServerIdSchema,
  serverName: Schema.String,
  uri: McpUriSchema,
  name: GatewayNonEmptyStringSchema,
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  folderBindingRequired: Schema.optional(Schema.Boolean),
})

export const McpPromptArgumentSchema = Schema.Struct({
  name: GatewayNonEmptyStringSchema,
  description: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
})

export const McpPromptDefinitionSchema = Schema.Struct({
  serverId: McpServerIdSchema,
  serverName: Schema.String,
  name: GatewayNonEmptyStringSchema,
  description: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Array(McpPromptArgumentSchema)),
  folderBindingRequired: Schema.optional(Schema.Boolean),
})

export const McpServerCapabilitiesSchema = Schema.Struct({
  tools: Schema.Array(McpToolDefinitionSchema),
  resources: Schema.Array(McpResourceDefinitionSchema),
  prompts: Schema.Array(McpPromptDefinitionSchema),
})

export const McpRuntimeSourceKindSchema = Schema.Literals([
  "mcp_server",
  "app_socket_provider",
])

export const McpServerEnvironmentEntrySchema = Schema.Struct({
  key: Schema.String,
  value: Schema.String,
  secret: Schema.Boolean,
  configured: Schema.Boolean,
})
const McpOptionalOwnerPluginIdSchema = Schema.optional(Schema.String)
const McpOptionalOwnerServiceIdSchema = Schema.optional(Schema.String)

export const McpServerSummarySchema = Schema.Struct({
  sourceRevision: Schema.optional(Schema.String),
  sourceVersion: Schema.optional(Schema.String),
  id: GatewayNonEmptyStringSchema,
  serverId: McpServerIdSchema,
  name: Schema.String,
  source: Schema.optional(Schema.Literals(["user", "plugin", "managed"])),
  ownerPluginId: McpOptionalOwnerPluginIdSchema,
  ownerPluginName: Schema.optional(Schema.String),
  ownerServiceId: McpOptionalOwnerServiceIdSchema,
  ownerServiceName: Schema.optional(Schema.String),
  settingsTarget: Schema.optional(Schema.NullOr(GatewayRecordSchema)),
  transport: Schema.Literals(["stdio", "streamable_http", "in_gateway"]),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  command: Schema.String,
  args: Schema.Array(Schema.String),
  env: Schema.Array(McpServerEnvironmentEntrySchema),
  status: McpStatusSchema,
  runtimeState: McpRuntimeStateSchema,
  sourceKind: Schema.optional(McpRuntimeSourceKindSchema),
  runtimeError: Schema.optional(Schema.String),
  authUrl: Schema.optional(Schema.String),
  hidden: Schema.optional(Schema.Boolean),
  locked: Schema.optional(Schema.Boolean),
  capabilities: McpServerCapabilitiesSchema,
  createdAt: Schema.String,
  updatedAt: Schema.String,
})

export const McpRuntimeServerStatusSchema = Schema.Struct({
  sourceRevision: Schema.optional(Schema.String),
  sourceVersion: Schema.optional(Schema.String),
  serverId: McpServerIdSchema,
  serverName: Schema.String,
  state: McpRuntimeStateSchema,
  sourceKind: Schema.optional(McpRuntimeSourceKindSchema),
  error: Schema.optional(Schema.String),
  authUrl: Schema.optional(Schema.String),
  capabilities: McpServerCapabilitiesSchema,
})

export const McpRuntimeServerSummarySchema = Schema.Union([
  McpServerSummarySchema,
  McpRuntimeServerStatusSchema,
])

export const McpToolContentSchema = Schema.Struct({
  type: GatewayNonEmptyStringSchema,
  text: Schema.optional(Schema.String),
  data: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  resource: Schema.optional(GatewayRecordSchema),
})

export const McpResourceContentSchema = Schema.Struct({
  uri: McpUriSchema,
  text: Schema.optional(Schema.String),
  blob: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
})

export const McpPromptContentSchema = Schema.Struct({
  type: GatewayNonEmptyStringSchema,
  text: Schema.optional(Schema.String),
  data: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  resource: Schema.optional(GatewayRecordSchema),
})

export const McpPromptMessageSchema = Schema.Struct({
  role: Schema.String,
  content: McpPromptContentSchema,
})

export const McpRuntimeServersResultSchema = Schema.Struct({
  servers: Schema.Array(McpRuntimeServerSummarySchema),
})

export const McpPreflightResultSchema = Schema.Struct({
  state: McpPreflightStateSchema,
  authUrl: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  capabilities: McpServerCapabilitiesSchema,
})
const McpSpaceSlugSchema = Schema.String

export const McpCapabilitiesResultSchema = Schema.Struct({
  spaceSlug: McpSpaceSlugSchema,
  servers: Schema.Array(McpRuntimeServerSummarySchema),
  tools: Schema.Array(McpToolDefinitionSchema),
  resources: Schema.Array(McpResourceDefinitionSchema),
  prompts: Schema.Array(McpPromptDefinitionSchema),
})

export const McpToolCallResultSchema = Schema.Struct({
  serverId: McpServerIdSchema,
  toolName: GatewayNonEmptyStringSchema,
  content: Schema.Array(McpToolContentSchema),
  isError: Schema.Boolean,
  structuredContent: Schema.optional(GatewayRecordSchema),
})

export const McpNotificationResultSchema = Schema.Struct({
  serverId: McpServerIdSchema,
  method: GatewayNonEmptyStringSchema,
  params: Schema.optional(GatewayRecordSchema),
  sent: Schema.Literal(true),
})

export const McpUserNotificationSchema = Schema.Struct({
  serverId: McpServerIdSchema,
  method: GatewayNonEmptyStringSchema,
  params: Schema.optional(GatewayRecordSchema),
})

export const McpReadResourceResultSchema = Schema.Struct({
  serverId: McpServerIdSchema,
  uri: McpUriSchema,
  contents: Schema.Array(McpResourceContentSchema),
})

export const McpGetPromptResultSchema = Schema.Struct({
  serverId: McpServerIdSchema,
  promptName: GatewayNonEmptyStringSchema,
  description: Schema.optional(Schema.String),
  messages: Schema.Array(McpPromptMessageSchema),
})

export type McpCapabilitiesInput = Schema.Schema.Type<
  typeof McpCapabilitiesInputSchema
>
export type McpToolCallInput = Schema.Schema.Type<typeof McpToolCallInputSchema>
export type McpNotificationInput = Schema.Schema.Type<
  typeof McpNotificationInputSchema
>
export type McpReadResourceInput = Schema.Schema.Type<
  typeof McpReadResourceInputSchema
>
export type McpGetPromptInput = Schema.Schema.Type<
  typeof McpGetPromptInputSchema
>
export type McpToolDefinition = Schema.Schema.Type<
  typeof McpToolDefinitionSchema
>
export type McpResourceDefinition = Schema.Schema.Type<
  typeof McpResourceDefinitionSchema
>
export type McpPromptDefinition = Schema.Schema.Type<
  typeof McpPromptDefinitionSchema
>
export type McpServerCapabilities = Schema.Schema.Type<
  typeof McpServerCapabilitiesSchema
>
export type McpRuntimeSourceKind = Schema.Schema.Type<
  typeof McpRuntimeSourceKindSchema
>
export type McpServerSummary = Schema.Schema.Type<typeof McpServerSummarySchema>
export type McpRuntimeServerStatus = Schema.Schema.Type<
  typeof McpRuntimeServerStatusSchema
>
export type McpRuntimeServerSummary = Schema.Schema.Type<
  typeof McpRuntimeServerSummarySchema
>
export type McpToolContent = Schema.Schema.Type<typeof McpToolContentSchema>
export type McpResourceContent = Schema.Schema.Type<
  typeof McpResourceContentSchema
>
export type McpPromptContent = Schema.Schema.Type<typeof McpPromptContentSchema>
export type McpPromptMessage = Schema.Schema.Type<typeof McpPromptMessageSchema>
export type McpRuntimeServersResult = Schema.Schema.Type<
  typeof McpRuntimeServersResultSchema
>
export type McpPreflightResult = Schema.Schema.Type<
  typeof McpPreflightResultSchema
>
export type McpCapabilitiesResult = Schema.Schema.Type<
  typeof McpCapabilitiesResultSchema
>
export type McpToolCallResult = Schema.Schema.Type<
  typeof McpToolCallResultSchema
>
export type McpNotificationResult = Schema.Schema.Type<
  typeof McpNotificationResultSchema
>
export type McpUserNotification = Schema.Schema.Type<
  typeof McpUserNotificationSchema
>
export type McpUserNotificationSubscription = {
  readonly serverId: string
  readonly dispose: () => GatewayServiceEffect<void>
}

export type McpServiceApi = {
  readonly listRuntimeServers: () => GatewayServiceEffect<McpRuntimeServersResult>
  readonly preflight: (
    serverId: string,
    options?: { readonly mcpOAuthRedirectBaseUrl?: string },
  ) => GatewayServiceEffect<McpPreflightResult>
  readonly capabilities: (
    input: McpCapabilitiesInput,
  ) => GatewayServiceEffect<McpCapabilitiesResult>
  readonly sendNotification: (
    input: McpNotificationInput,
  ) => GatewayServiceEffect<McpNotificationResult>
  readonly subscribeUserNotifications: (input: {
    readonly serverId: string
    readonly listener: (
      notification: McpUserNotification,
    ) => Effect.Effect<void, GatewayUnknownValue>
  }) => GatewayServiceEffect<
    McpUserNotificationSubscription,
    GatewayUnknownValue,
    Scope.Scope
  >
}

export class McpService extends EffectContext.Service<
  McpService,
  McpServiceApi
>()("@outer/gate/McpService") {}
