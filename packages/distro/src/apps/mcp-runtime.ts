import { RequestTaskService } from "#outer/task/core/request-task"
import {
  SpaceCallableReconciliationResultSchema,
  type SpaceCallableReconciliationResult,
  McpToolAnnotationHintsSchema,
} from "@outer/gate/contracts/callable-admission"
import { executionSelectionContentDigest } from "@outer/services/effort/execution-selection"
import { GatewayEventBus } from "@outer/gate"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type { McpCaller } from "#outer/apps/mcp-caller"
import type { InteractionAddresseeProposal } from "@outer/gate/contracts/person-addressed-interaction"
import type { PublishedCallable } from "@outer/services/tool"
import {
  auth,
  extractWWWAuthenticateParams,
  UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import {
  ElicitRequestSchema,
  ElicitResultSchema,
  ErrorCode,
  McpError,
  type ListChangedHandlers,
  type Notification,
} from "@modelcontextprotocol/sdk/types.js"
import {
  Cause,
  Clock,
  Data,
  Duration,
  Effect,
  Context as EffectContext,
  Exit,
  Fiber,
  Layer,
  Option,
  Ref,
  Result,
  Schema,
  Semaphore,
  type Scope,
  type Types,
} from "effect"
import { questionFromElicitation } from "@outer/gate/contracts/question"
import {
  type ManagedMcpServerTool,
  ManagedMcpServerToolSchema,
  ManagedMcpServerToolsFromSchema,
} from "@outer/gate/contracts/mcp"
import { pluginToolServerTransport } from "#outer/apps/plugin-tool-servers"
import { mergeTargetMcpTools } from "#outer/apps/mcp-tool-merge"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  outerLearnedMcpEvents,
  outerLearnedMcpTools,
} from "#outer/database/learned-mcp-tools-schema"
import {
  discoverMcpEvents,
  type McpEventsServer,
  type McpEventType,
  McpEventTypeSchema,
} from "#outer/mcp/events-client"
import { sql } from "drizzle-orm"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { distroVersion } from "#outer/gateway/version"
import {
  type OuterMcpOAuthClientProvider,
  createMcpOAuthClientProvider,
  custodyMcpOAuthSessions,
  type McpOAuthSessions,
} from "#outer/mcp/oauth-store"
import { SpaceSecrets } from "#outer/credentials/space-secrets"
import { RemoteMcpFetch } from "#outer/mcp/remote-mcp-fetch"
import { publishedCallablesForDynamicToolSource } from "#outer/apps/dynamic-tool-callables"
import {
  MCP_HOST_CALL_META_KEY,
  McpServerHostRequests,
  type McpServerHostRequestsApi,
} from "#outer/apps/mcp-host-requests"
import {
  type OuterMcpElicitationHostApi,
  type OuterMcpElicitationReply,
  type OuterMcpToolCallContext,
  makeOuterMcpElicitationHost,
} from "#outer/apps/mcp-elicitation"
import * as Crypto from "@outer/utils/crypto"

const McpJsonRecordSchema = Schema.Record(Schema.String, Schema.Json)
const StringRecordSchema = Schema.Record(Schema.String, Schema.String)
const decodeMcpJsonRecordOption =
  Schema.decodeUnknownOption(McpJsonRecordSchema)
type McpJsonRecord = Schema.Schema.Type<typeof McpJsonRecordSchema>
const McpTransportSchema = Schema.Literals([
  "streamable_http",
  "in_gateway",
  "place",
])
const UserKeySchema = Schema.Tuple([Schema.String])
const ScopeKeySchema = Schema.Union([
  Schema.Tuple([Schema.String, Schema.String]),
  Schema.Tuple([Schema.String, Schema.String, Schema.String]),
])
const ReconnectKeySchema = Schema.Tuple([
  Schema.Literals(["user", "spaceBinding"]),
  Schema.String,
  Schema.String,
])
const decodeUserKeyOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(UserKeySchema),
)
const decodeScopeKeyOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(ScopeKeySchema),
)
const decodeReconnectKeyOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(ReconnectKeySchema),
)
const MCP_CONNECT_MAX_ATTEMPTS = 3
const MCP_CONNECT_RETRY_DELAY_MS = 500
const MCP_CONNECT_WAIT = Duration.millis(500)
const MCP_RECONNECT_MAX_ATTEMPTS = 3
const MCP_RECONNECT_DELAY_MS = 5_000
const MCP_LIST_MAX_PAGES = 1_000
const MCP_SDK_TIMER_CEILING_MS = 2_147_483_647

const McpToolCallIdleTimeout = EffectContext.Reference<number>(
  "@outer/distro/McpToolCallIdleTimeout",
  { defaultValue: () => 60_000 },
)

const McpClientStateSchema = Schema.Literals([
  "connecting",
  "ready",
  "error",
  "closed",
])
type McpClientState = Schema.Schema.Type<typeof McpClientStateSchema>

export const McpServerConfigSchema = Schema.Struct({
  id: Schema.String,
  personId: Schema.String,
  serverId: Schema.String,
  name: Schema.String,
  transport: McpTransportSchema,
  url: Schema.optional(Schema.NullOr(Schema.String)),
  commandRevision: Schema.optional(Schema.String),
  env: StringRecordSchema,
  oauthRedirectBaseUrl: Schema.optional(Schema.String),
  oauthClient: Schema.optional(
    Schema.Struct({
      clientId: Schema.String,
      clientSecret: Schema.optional(Schema.String),
    }),
  ),
  custodySpaceId: Schema.optional(Schema.String),
  ownerPluginId: Schema.optional(Schema.String),
  tools: Schema.optional(Schema.Array(ManagedMcpServerToolSchema)),
  sourceVersion: Schema.optional(Schema.String),
  toolsFrom: Schema.optional(ManagedMcpServerToolsFromSchema),
  status: Schema.Literals(["active", "disabled"]),
})
export type McpServerConfig = Schema.Schema.Type<typeof McpServerConfigSchema>

const McpToolDefinitionSchema = Schema.Struct({
  toolRevision: Schema.optional(Schema.String),
  serverId: Schema.String,
  serverName: Schema.String,
  name: Schema.String,
  description: Schema.String,
  inputSchema: McpJsonRecordSchema,
  outputSchema: Schema.optional(McpJsonRecordSchema),
  annotations: Schema.optional(McpToolAnnotationHintsSchema),
  internal: Schema.optional(Schema.Literal(true)),
  web: Schema.optional(Schema.Literal(true)),
  transcription: Schema.optional(Schema.Literal(true)),
  image: Schema.optional(Schema.Literal(true)),
})
type McpToolDefinition = Schema.Schema.Type<typeof McpToolDefinitionSchema>

const McpResourceDefinitionSchema = Schema.Struct({
  serverId: Schema.String,
  serverName: Schema.String,
  uri: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
})
type McpResourceDefinition = Schema.Schema.Type<
  typeof McpResourceDefinitionSchema
>

const McpPromptArgumentSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
})

const McpPromptDefinitionSchema = Schema.Struct({
  serverId: Schema.String,
  serverName: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Array(McpPromptArgumentSchema)),
})
type McpPromptDefinition = Schema.Schema.Type<typeof McpPromptDefinitionSchema>

const McpServerCapabilitiesSchema = Schema.Struct({
  tools: Schema.Array(McpToolDefinitionSchema),
  resources: Schema.Array(McpResourceDefinitionSchema),
  prompts: Schema.Array(McpPromptDefinitionSchema),
})
type McpServerCapabilities = Schema.Schema.Type<
  typeof McpServerCapabilitiesSchema
>

const McpClientStatusSchema = Schema.Struct({
  callableAdmission: Schema.optional(SpaceCallableReconciliationResultSchema),
  sourceRevision: Schema.optional(Schema.String),
  sourceVersion: Schema.optional(Schema.String),
  serverId: Schema.String,
  serverName: Schema.String,
  state: McpClientStateSchema,
  error: Schema.optional(Schema.String),
  authUrl: Schema.optional(Schema.String),
  capabilities: McpServerCapabilitiesSchema,
})
type McpClientStatus = Schema.Schema.Type<typeof McpClientStatusSchema>

const McpToolCallContentSchema = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  data: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  resource: Schema.optional(McpJsonRecordSchema),
})

const McpToolCallResultSchema = Schema.Struct({
  content: Schema.Array(McpToolCallContentSchema),
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(McpJsonRecordSchema),
})
type McpToolCallResult = Schema.Schema.Type<typeof McpToolCallResultSchema>

const McpNotificationSchema = Schema.Struct({
  serverId: Schema.String,
  method: Schema.String,
  params: Schema.optional(McpJsonRecordSchema),
})
type McpNotification = Schema.Schema.Type<typeof McpNotificationSchema>
type McpNotificationListener = (
  notification: McpNotification,
) => void | Promise<void>
export type McpToolsChangedListener = (snapshot: {
  readonly sourceRevision: string
  readonly sourceVersion?: string
  readonly serverId: string
  readonly serverName: string
  readonly tools: McpClientStatus["capabilities"]["tools"]
}) => Promise<SpaceCallableReconciliationResult>

export type McpToolsOfferedListener = (
  snapshots: ReadonlyArray<Parameters<McpToolsChangedListener>[0]>,
) => Promise<ReadonlyArray<SpaceCallableReconciliationResult>>

type McpStatusChangedListener = (
  status: McpClientStatus,
) => void | Promise<void>

type ActiveMcpToolCallContext = OuterMcpToolCallContext & {
  readonly elicitationHost: OuterMcpElicitationHostApi
  readonly callId: string
  readonly hostRequests: Option.Option<McpServerHostRequestsApi>
}

type McpCallClock = {
  readonly touch: () => void
  readonly hold: <A>(wait: () => Promise<A>) => Promise<A>
  readonly stop: () => void
}

type ActiveMcpToolCall = {
  readonly context: ActiveMcpToolCallContext
  readonly clock: McpCallClock
}

function makeMcpCallClock(timeoutMs: number, expire: () => void): McpCallClock {
  let timer: ReturnType<typeof setTimeout> | undefined
  let holds = 0
  let stopped = false
  const arm = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = stopped || holds > 0 ? undefined : setTimeout(expire, timeoutMs)
  }
  arm()
  return {
    touch: arm,
    hold: async (wait) => {
      holds += 1
      arm()
      try {
        return await wait()
      } finally {
        holds -= 1
        arm()
      }
    },
    stop: () => {
      stopped = true
      arm()
    },
  }
}

function everyMcpListPage<Item>(input: {
  readonly method: string
  readonly page: (cursor: string | undefined) => Promise<{
    readonly items: ReadonlyArray<Item>
    readonly nextCursor?: string | null | undefined
  }>
}) {
  return Effect.gen(function* () {
    const items: Array<Item> = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    for (let page = 0; page < MCP_LIST_MAX_PAGES; page += 1) {
      const result = yield* Effect.tryPromise({
        try: () => input.page(cursor),
        catch: (cause) =>
          cause instanceof Error ? cause : new Error(String(cause), { cause }),
      })
      items.push(...result.items)
      const next = result.nextCursor ?? undefined
      if (next === undefined || next === "") return items
      if (cursors.has(next))
        return yield* Effect.fail(
          new Error(
            `The MCP server sent the ${input.method} cursor "${next}" twice, so its list never ends.`,
          ),
        )
      cursors.add(next)
      cursor = next
    }
    return yield* Effect.fail(
      new Error(
        `The MCP server's ${input.method} list did not end within ${MCP_LIST_MAX_PAGES} pages.`,
      ),
    )
  })
}

type ManagedClient = {
  readonly serverId: string
  readonly runsInPlace?: true
  readonly getStatus: () => McpClientStatus
  readonly matchesConfig: (config: McpServerConfig) => boolean
  readonly connect: () => Effect.Effect<void>
  readonly disconnect: () => Effect.Effect<void>
  readonly callTool: (
    toolName: string,
    args: McpJsonRecord,
    context?: ActiveMcpToolCallContext,
  ) => Effect.Effect<McpToolCallResult, Error>
  readonly sendNotification: (input: {
    readonly method: string
    readonly params?: McpJsonRecord
  }) => Effect.Effect<void>
  readonly subscribeNotifications: (listener: McpNotificationListener) => {
    readonly dispose: () => void
  }
  readonly unsubscribeNotifications: (listener: McpNotificationListener) => void
  readonly learned?: {
    readonly key: string
    readonly offer: () => Effect.Effect<void>
  }
}

type LearnedTools = Map<
  string,
  Map<string, ReadonlyArray<ManagedMcpServerTool>>
>

type ClientScope = Map<string, ManagedClient>
type ClientScopeKind = "user" | "spaceBinding"

type SpaceBinding = {
  readonly source: "user" | "space"
  readonly config: McpServerConfig
}

export type LearnedMcpEvents = {
  readonly offered: boolean
  readonly events: ReadonlyArray<McpEventType>
}

const LearnedMcpEventsSchema = Schema.fromJsonString(
  Schema.Struct({
    offered: Schema.Boolean,
    events: Schema.Array(McpEventTypeSchema),
  }),
)
const decodeLearnedEvents = Schema.decodeUnknownOption(LearnedMcpEventsSchema)

function mcpEventsServerKey(config: McpServerConfig) {
  return JSON.stringify([
    config.personId,
    config.custodySpaceId ?? "",
    config.serverId,
    config.url?.trim() ?? "",
  ])
}

function spaceBindingOf(
  state: RuntimeState,
  input: SpaceScopeInput & { readonly serverId: string },
) {
  const current = state.spaces.get(scopeKey(input))?.get(input.serverId)
  if (current !== undefined) return current
  return [...state.spaces.entries()]
    .flatMap(([key, bindings]) => {
      const scope = parseScopeKey(key)
      const binding = bindings.get(input.serverId)
      return scope !== null &&
        scope.personId === input.personId &&
        scope.spaceId === input.spaceId &&
        binding !== undefined
        ? [binding]
        : []
    })
    .at(-1)
}

type RuntimeState = {
  readonly users: Map<string, ClientScope>
  readonly spaces: Map<string, Map<string, SpaceBinding>>
  readonly configuredVersions: Map<string, string>
  readonly spaceBindings: Map<string, ClientScope>
  readonly reconnecting: Set<string>
  readonly learnedTools: LearnedTools
  readonly learnedEvents: Map<string, LearnedMcpEvents>
  readonly userNotificationListeners: Map<
    string,
    Map<string, Set<McpNotificationListener>>
  >
}

export type OuterMcpRuntimeApi = {
  readonly configureUser: (input: {
    readonly personId: string
    readonly servers: ReadonlyArray<McpServerConfig>
    readonly onStatusChanged?: McpStatusChangedListener
    readonly onToolsChanged?: McpToolsChangedListener
    readonly onToolsOffered?: McpToolsOfferedListener
  }) => Effect.Effect<ReadonlyArray<McpClientStatus>>
  readonly configureSpace: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly rulesVersion?: string | undefined
    readonly configuredFor?: string | undefined
    readonly servers: ReadonlyArray<McpServerConfig>
    readonly onStatusChanged?: McpStatusChangedListener
    readonly onToolsChanged?: McpToolsChangedListener
    readonly onToolsOffered?: McpToolsOfferedListener
  }) => Effect.Effect<ReadonlyArray<McpClientStatus>>
  readonly listUserStatuses: (input: {
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<McpClientStatus>>
  readonly listStatuses: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly rulesVersion?: string | undefined
  }) => Effect.Effect<ReadonlyArray<McpClientStatus>>
  readonly listRulesVersions: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<ReadonlyArray<string>>
  readonly configuredVersion: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<string | undefined>
  readonly callTool: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly rulesVersion?: string | undefined
    readonly serverId: string
    readonly toolName: string
    readonly args: McpJsonRecord
    readonly runId?: string
    readonly threadId?: string
    readonly chatJid?: string
    readonly caller?: McpCaller
    readonly addressee?: InteractionAddresseeProposal
  }) => Effect.Effect<
    McpToolCallResult,
    Error,
    GatewayEventBus | RequestTaskService
  >
  readonly sendNotification: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly rulesVersion?: string | undefined
    readonly serverId: string
    readonly method: string
    readonly params?: McpJsonRecord
  }) => Effect.Effect<void, McpServerUnavailable>
  readonly subscribeUserNotifications: (input: {
    readonly personId: string
    readonly serverId: string
    readonly listener: (
      notification: McpNotification,
    ) => Effect.Effect<void, GatewayUnknownValue>
  }) => Effect.Effect<
    {
      readonly serverId: string
      readonly dispose: () => Effect.Effect<void>
    },
    never,
    Scope.Scope
  >
  readonly removeUser: (input: {
    readonly personId: string
  }) => Effect.Effect<void>
  readonly learnPlaceTools: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly serverId: string
    readonly target: string
    readonly tools: ReadonlyArray<ManagedMcpServerTool>
  }) => Effect.Effect<ReadonlyArray<string>>
  readonly placeTools: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly serverId: string
    readonly target: string
  }) => Effect.Effect<ReadonlyArray<ManagedMcpServerTool> | undefined>
  readonly lastKnownPlaceTools: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly serverId: string
    readonly target: string
  }) => Effect.Effect<ReadonlyArray<ManagedMcpServerTool> | undefined>
  readonly disconnectUserServer: (input: {
    readonly personId: string
    readonly serverId: string
  }) => Effect.Effect<void>
  readonly listPublishedCallables?: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly spaceSlug: string
  }) => Effect.Effect<ReadonlyArray<PublishedCallable>>
  readonly placeServerIds: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<ReadonlyArray<string>>
  readonly learnedKeys: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly serverIds: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyArray<{ readonly serverId: string; readonly serverKey: string }>
  >
  readonly remoteCredential: (
    config: McpServerConfig,
  ) => Effect.Effect<Readonly<Record<string, string>>>
  readonly refreshRemoteCredential: (
    config: McpServerConfig,
  ) => Effect.Effect<void>
  readonly stepUpRemoteCredential: (
    config: McpServerConfig,
    scope: string | undefined,
  ) => Effect.Effect<void>
  readonly eventTypes: (
    input: SpaceScopeInput & { readonly serverId: string },
  ) => Effect.Effect<LearnedMcpEvents | undefined>
  readonly eventServer: (
    input: SpaceScopeInput & { readonly serverId: string },
  ) => Effect.Effect<McpEventsServer | undefined>
  readonly refreshedEventServer: (
    input: SpaceScopeInput & { readonly serverId: string },
  ) => Effect.Effect<McpEventsServer | undefined>
  readonly reconnectSignedIn: (input: {
    readonly personId: string
    readonly serverId: string
  }) => Effect.Effect<void>
  readonly dispose: () => Effect.Effect<void>
}

export class OuterMcpRuntime extends EffectContext.Service<
  OuterMcpRuntime,
  OuterMcpRuntimeApi
>()("@outer/distro/OuterMcpRuntime") {}

export function mcpInventoryRevision(personId: string, spaceId: string) {
  return Effect.gen(function* () {
    const runtime = yield* Effect.serviceOption(OuterMcpRuntime)
    if (Option.isNone(runtime)) return null
    const statuses = yield* runtime.value.listStatuses({ personId, spaceId })
    return statuses.map(
      ({ serverId, state, sourceRevision, sourceVersion }) =>
        [
          serverId,
          state,
          sourceRevision ?? null,
          sourceVersion ?? null,
        ] as const,
    )
  })
}

type SpaceScopeInput = {
  readonly personId: string
  readonly spaceId: string
  readonly rulesVersion?: string | undefined
}

function scopeKey(input: SpaceScopeInput): string {
  return JSON.stringify(
    input.rulesVersion === undefined
      ? [input.personId, input.spaceId]
      : [input.personId, input.spaceId, input.rulesVersion],
  )
}

function userKey(personId: string): string {
  return JSON.stringify([personId])
}

function parseUserKey(key: string): string | null {
  const decoded = decodeUserKeyOption(key)
  return Option.isSome(decoded) ? decoded.value[0] : null
}

function parseScopeKey(key: string): {
  readonly personId: string
  readonly spaceId: string
  readonly rulesVersion: string | null
} | null {
  const decoded = decodeScopeKeyOption(key)
  return Option.isSome(decoded)
    ? {
        personId: decoded.value[0],
        spaceId: decoded.value[1],
        rulesVersion: decoded.value[2] ?? null,
      }
    : null
}

function reconnectKey(input: {
  readonly kind: ClientScopeKind
  readonly scopeKey: string
  readonly serverId: string
}): string {
  return JSON.stringify([input.kind, input.scopeKey, input.serverId])
}

function clientScopeForState(
  state: RuntimeState,
  kind: ClientScopeKind,
  key: string,
): ClientScope | undefined {
  return kind === "user" ? state.users.get(key) : state.spaceBindings.get(key)
}

function reconnectBelongsToUser(key: string, personId: string): boolean {
  const decoded = decodeReconnectKeyOption(key)
  if (Option.isNone(decoded)) return false
  const [kind, scopeKeyValue] = decoded.value
  return kind === "user"
    ? parseUserKey(scopeKeyValue) === personId
    : parseScopeKey(scopeKeyValue)?.personId === personId
}

function reconnectMatchesUserServer(input: {
  readonly key: string
  readonly personId: string
  readonly serverId: string
}): boolean {
  const decoded = decodeReconnectKeyOption(input.key)
  if (Option.isNone(decoded)) return false
  const [kind, scopeKeyValue, serverId] = decoded.value
  if (serverId !== input.serverId) return false
  return kind === "user"
    ? parseUserKey(scopeKeyValue) === input.personId
    : parseScopeKey(scopeKeyValue)?.personId === input.personId
}

function serializeConfig(config: McpServerConfig) {
  return {
    id: config.id,
    personId: config.personId,
    serverId: config.serverId,
    name: config.name,
    transport: config.transport,
    url: config.url ?? null,
    commandRevision: config.commandRevision,
    env: Object.fromEntries(
      Object.entries(config.env).sort(([leftKey], [rightKey]) =>
        leftKey.localeCompare(rightKey),
      ),
    ),
    oauthRedirectBaseUrl: config.oauthRedirectBaseUrl ?? null,
    custodySpaceId: config.custodySpaceId ?? null,
    oauthClient: config.oauthClient ?? null,
    tools: config.tools ?? null,
    sourceVersion: config.sourceVersion ?? null,
    status: config.status,
  }
}

function emptyCapabilities(): McpServerCapabilities {
  return { tools: [], resources: [], prompts: [] }
}

function closedStatus(config: McpServerConfig): McpClientStatus {
  return {
    serverId: config.serverId,
    serverName: config.name,
    state: "closed",
    capabilities: emptyCapabilities(),
  }
}

function remoteMcpServerUrl(config: McpServerConfig): URL {
  const url = config.url?.trim()
  if (!url) {
    throw new Error(`MCP server "${config.serverId}" is missing a remote URL.`)
  }
  return new URL(url)
}

function defaultMcpOAuthRedirectBaseUrl(): string {
  const host =
    process.env.OUTER_WEB_DEV_GATEWAY_HOST?.trim() ||
    process.env.OUTER_GATEWAY_HOST?.trim() ||
    "127.0.0.1"
  const port =
    process.env.OUTER_WEB_DEV_GATEWAY_PORT?.trim() ||
    process.env.OUTER_GATEWAY_PORT?.trim() ||
    "4040"
  return `http://${host}:${port}`
}

function mcpOAuthRedirectBaseUrl(config: McpServerConfig): string {
  return config.oauthRedirectBaseUrl?.trim() || defaultMcpOAuthRedirectBaseUrl()
}

function mcpAuthProvider(
  config: McpServerConfig,
  sessions: McpOAuthSessions,
): Effect.Effect<
  OuterMcpOAuthClientProvider | undefined,
  never,
  Crypto.Crypto
> {
  if (config.transport !== "streamable_http") {
    return Effect.succeed(undefined)
  }
  const serverUrl = config.url?.trim()
  const spaceId = config.custodySpaceId
  if (!serverUrl || spaceId === undefined) return Effect.succeed(undefined)
  return createMcpOAuthClientProvider({
    sessions,
    spaceId,
    personId: config.personId,
    serverId: config.serverId,
    serverName: config.name,
    serverUrl,
    redirectBaseUrl: mcpOAuthRedirectBaseUrl(config),
    ...(config.oauthClient === undefined
      ? {}
      : { presetClient: config.oauthClient }),
  })
}

function stepUpFetch(
  provider: OuterMcpOAuthClientProvider,
  remoteFetch: FetchLike,
): FetchLike {
  return async (url, init) => {
    const response = await remoteFetch(url, init)
    if (response.status !== 403) return response
    const { error, scope } = extractWWWAuthenticateParams(response)
    if (error !== "insufficient_scope") return response
    const stepped = await provider.prepareStepUp(scope)
    const challenge = response.headers.get("WWW-Authenticate") ?? ""
    const headers = new Headers(response.headers)
    headers.set(
      "WWW-Authenticate",
      stepped === undefined
        ? challenge
        : /scope="[^"]*"/.test(challenge)
          ? challenge.replace(/scope="[^"]*"/, `scope="${stepped}"`)
          : `${challenge}, scope="${stepped}"`,
    )
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }
}

function mcpOAuthAuthorizationUrl(
  config: McpServerConfig,
  sessions: McpOAuthSessions,
) {
  const spaceId = config.custodySpaceId
  return spaceId === undefined
    ? Effect.succeed(undefined)
    : sessions
        .read({ spaceId, serverId: config.serverId })
        .pipe(Effect.map((session) => session?.authorizationUrl))
}

async function notifyMcpNotificationListeners(input: {
  readonly listeners: Iterable<McpNotificationListener>
  readonly notification: McpNotification
}): Promise<void> {
  const settled = await Promise.allSettled(
    Array.from(input.listeners).map((listener) =>
      Promise.resolve(listener(input.notification)),
    ),
  )
  for (const result of settled) {
    if (result.status === "rejected") {
      const error = result.reason
      console.error(
        `MCP notification listener failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }
}

function connectMcpClientWithRetries(input: {
  readonly client: Pick<ManagedClient, "connect" | "getStatus">
  readonly maxAttempts?: number
  readonly retryDelayMs?: number
}): Effect.Effect<McpClientStatus> {
  return Effect.gen(function* () {
    const maxAttempts = Math.max(1, Math.floor(input.maxAttempts ?? 1))
    const retryDelayMs = Math.max(0, Math.floor(input.retryDelayMs ?? 0))
    let status = input.client.getStatus()
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      yield* input.client.connect()
      status = input.client.getStatus()
      if (status.state === "ready") return status
      if (status.authUrl) return status
      if (attempt < maxAttempts && retryDelayMs > 0) {
        yield* Effect.sleep(retryDelayMs)
      }
    }
    return status
  })
}

function reconnectMcpClientWithBackoff(input: {
  readonly client: Pick<ManagedClient, "connect" | "getStatus">
  readonly isCurrent?: () => Effect.Effect<boolean>
  readonly maxAttempts?: number
  readonly retryDelayMs?: number
}): Effect.Effect<McpClientStatus> {
  return Effect.gen(function* () {
    const maxAttempts = Math.max(1, Math.floor(input.maxAttempts ?? 1))
    const retryDelayMs = Math.max(0, Math.floor(input.retryDelayMs ?? 0))
    let status = input.client.getStatus()
    if (status.authUrl) return status
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (input.isCurrent && !(yield* input.isCurrent())) return status
      if (status.state === "ready" || status.state === "connecting") {
        return status
      }
      if (retryDelayMs > 0) {
        yield* Effect.sleep(retryDelayMs)
      }
      if (input.isCurrent && !(yield* input.isCurrent())) return status
      yield* input.client.connect()
      status = input.client.getStatus()
      if (status.state === "ready") return status
      if (status.authUrl) return status
    }
    return status
  })
}

function shouldKeepExistingMcpClient(input: {
  readonly matchesConfig: boolean
  readonly status: Pick<McpClientStatus, "authUrl" | "state">
  readonly reconnecting?: boolean
}): boolean {
  return (
    input.matchesConfig &&
    (["ready", "connecting"].includes(input.status.state) ||
      !!input.status.authUrl ||
      input.reconnecting === true)
  )
}

function serverRunsInPlace(serverId: string) {
  return Effect.fail(
    new Error(
      `MCP server "${serverId}" runs in the calling Task's place, not on the Gateway.`,
    ),
  )
}

function learnedToolsKey(config: McpServerConfig) {
  const {
    oauthRedirectBaseUrl: _redirect,
    status: _status,
    ...definition
  } = serializeConfig(config)
  if (config.toolsFrom !== undefined)
    return JSON.stringify([
      config.serverId,
      { program: config.toolsFrom.program, version: config.toolsFrom.version },
    ])
  return config.sourceVersion === undefined
    ? JSON.stringify(definition)
    : JSON.stringify([config.serverId, config.sourceVersion])
}

const LearnedKeyServerSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Tuple([Schema.String, Schema.Unknown]),
    Schema.Struct({ serverId: Schema.String }),
  ]),
)

const decodeLearnedKeyServer = Schema.decodeUnknownOption(
  LearnedKeyServerSchema,
)

function serverOfLearnedKey(key: string) {
  return Option.map(decodeLearnedKeyServer(key), (decoded) =>
    "serverId" in decoded ? decoded.serverId : decoded[0],
  )
}

function lastKnownTools(
  learnedTools: LearnedTools,
  serverId: string,
  key: string,
) {
  let newest: Map<string, ReadonlyArray<ManagedMcpServerTool>> | undefined
  for (const [candidate, byTarget] of learnedTools)
    if (
      candidate !== key &&
      Option.contains(serverOfLearnedKey(candidate), serverId)
    )
      newest = byTarget
  return newest
}

function everyTargetTools(
  byTarget:
    | ReadonlyMap<string, ReadonlyArray<ManagedMcpServerTool>>
    | undefined,
) {
  if (byTarget === undefined) return undefined
  return mergeTargetMcpTools(
    [...byTarget.entries()].map(([target, tools]) => ({ target, tools })),
  )
}

function createPlaceClient(
  config: McpServerConfig,
  crypto: Crypto.Crypto,
  learnedTools: LearnedTools,
  onStatusChanged?: McpStatusChangedListener,
  onToolsChanged?: McpToolsChangedListener,
): ManagedClient {
  let status: McpClientStatus = closedStatus(config)
  const key = learnedToolsKey(config)
  const lifecycle = Semaphore.makeUnsafe(1)
  const offer = (
    tools: ReadonlyArray<ManagedMcpServerTool>,
    admit: McpToolsChangedListener | undefined,
  ) =>
    Effect.gen(function* () {
      const snapshot = yield* mcpToolSnapshot({
        serverId: config.serverId,
        serverName: config.name,
        version: config.sourceVersion,
        tools,
        manifest: new Map(
          (config.tools ?? []).map((tool) => [tool.name, tool] as const),
        ),
      }).pipe(Effect.provideService(Crypto.Crypto, crypto))
      const admission =
        admit === undefined
          ? undefined
          : yield* Effect.tryPromise(async () => admit(snapshot))
      const ready: Types.Mutable<McpClientStatus> = {
        serverId: config.serverId,
        serverName: config.name,
        state: "ready",
        capabilities: {
          tools: snapshot.tools,
          resources: [],
          prompts: [],
        },
        sourceRevision: snapshot.sourceRevision,
      }
      if (admission !== undefined) ready.callableAdmission = admission
      if (snapshot.sourceVersion !== undefined)
        ready.sourceVersion = snapshot.sourceVersion
      if (snapshot.refusals.length > 0)
        ready.error = snapshot.refusals.join(" ")
      status = ready
      void onStatusChanged?.(status)
    })
  const connect = () =>
    Effect.gen(function* () {
      if (status.state === "ready") return
      const learned =
        config.tools ??
        everyTargetTools(learnedTools.get(key)) ??
        (config.sourceVersion === undefined
          ? undefined
          : everyTargetTools(
              lastKnownTools(learnedTools, config.serverId, key),
            ))
      if (learned !== undefined) {
        yield* offer(
          learned,
          config.tools === undefined ? undefined : onToolsChanged,
        )
        return
      }
      status = { ...closedStatus(config), state: "ready" }
      void onStatusChanged?.(status)
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.sync(() => {
              status = {
                ...closedStatus(config),
                state: "error",
                error: Cause.pretty(cause),
              }
              void onStatusChanged?.(status)
            }),
      ),
      Semaphore.withPermit(lifecycle),
    )
  const client: ManagedClient = {
    serverId: config.serverId,
    getStatus: () => status,
    matchesConfig: (nextConfig) =>
      JSON.stringify(serializeConfig(config)) ===
      JSON.stringify(serializeConfig(nextConfig)),
    connect,
    disconnect: () =>
      Effect.sync(() => {
        status = closedStatus(config)
        void onStatusChanged?.(status)
      }),
    runsInPlace: true,
    callTool: () => serverRunsInPlace(config.serverId),
    sendNotification: () => Effect.void,
    subscribeNotifications: () => ({ dispose: () => undefined }),
    unsubscribeNotifications: () => undefined,
  }
  return config.tools !== undefined
    ? client
    : {
        ...client,
        learned: {
          key,
          offer: () =>
            Effect.suspend(() => {
              status = closedStatus(config)
              return connect()
            }),
        },
      }
}

function createManagedClient(
  config: McpServerConfig,
  crypto: Crypto.Crypto,
  oauthSessions: McpOAuthSessions,
  remoteFetch: FetchLike,
  onStatusChanged?: McpStatusChangedListener,
  onReconnectNeeded?: () => void,
  onToolsChanged?: McpToolsChangedListener,
): ManagedClient {
  let client: Client | undefined
  let state: McpClientState = "closed"
  let error: string | undefined
  let authUrl: string | undefined
  let capabilities = emptyCapabilities()
  let sourceRevision: string | undefined
  let sourceVersion: string | undefined
  let callableAdmission: SpaceCallableReconciliationResult | undefined
  const notificationListeners = new Set<McpNotificationListener>()
  const activeToolCalls: ActiveMcpToolCall[] = []
  const boundToolCall = (callId: string | undefined) => {
    if (callId !== undefined)
      return activeToolCalls.find((call) => call.context.callId === callId)
    return activeToolCalls.length === 1 ? activeToolCalls[0] : undefined
  }
  const listTools = (activeClient: Client, signal?: AbortSignal) =>
    everyMcpListPage({
      method: "tools/list",
      page: (cursor) =>
        activeClient
          .listTools(cursor === undefined ? undefined : { cursor }, { signal })
          .then((result) => ({
            items: result.tools,
            nextCursor: result.nextCursor,
          })),
    })
  const listResources = (activeClient: Client, signal?: AbortSignal) =>
    everyMcpListPage({
      method: "resources/list",
      page: (cursor) =>
        activeClient
          .listResources(cursor === undefined ? undefined : { cursor }, {
            signal,
          })
          .then((result) => ({
            items: result.resources,
            nextCursor: result.nextCursor,
          })),
    })
  const listPrompts = (activeClient: Client, signal?: AbortSignal) =>
    everyMcpListPage({
      method: "prompts/list",
      page: (cursor) =>
        activeClient
          .listPrompts(cursor === undefined ? undefined : { cursor }, {
            signal,
          })
          .then((result) => ({
            items: result.prompts,
            nextCursor: result.nextCursor,
          })),
    })
  let connectionGeneration = 0
  const toolRefreshes = new Set<Promise<Exit.Exit<void>>>()
  const toolUpdates = Semaphore.makeUnsafe(1)
  const lifecycle = Semaphore.makeUnsafe(1)
  let retireConnection: (() => Effect.Effect<void, Error>) | undefined

  const status = (): McpClientStatus => {
    const base: McpClientStatus = {
      ...(callableAdmission ? { callableAdmission } : {}),
      serverId: config.serverId,
      serverName: config.name,
      state,
      capabilities,
    }
    const withRevision = sourceRevision ? { ...base, sourceRevision } : base
    const withVersion = sourceVersion
      ? { ...withRevision, sourceVersion }
      : withRevision
    const withError =
      error === undefined ? withVersion : { ...withVersion, error }
    return authUrl === undefined ? withError : { ...withError, authUrl }
  }
  const emitStatusChanged = () => {
    void onStatusChanged?.(status())
  }

  const assertReady = () => {
    if (!client || state !== "ready") {
      throw new Error(
        `MCP server "${config.serverId}" is not connected (state: ${state})`,
      )
    }
    return client
  }

  const toolSnapshot = (tools: ReadonlyArray<McpToolDefinition>) =>
    Effect.gen(function* () {
      const version = client?.getServerVersion()?.version
      const sourceRevision = yield* executionSelectionContentDigest({
        version: version ?? null,
        tools,
      })
      return {
        serverId: config.serverId,
        serverName: config.name,
        tools,
        sourceRevision,
        ...(version ? { sourceVersion: version } : {}),
      }
    }).pipe(Effect.provideService(Crypto.Crypto, crypto))

  const refreshCapabilities = async (
    activeClient: Client,
    generation: number,
    signal: AbortSignal,
  ) =>
    Effect.runPromise(
      Semaphore.withPermit(
        toolUpdates,
        Effect.tryPromise(async () => {
          const serverCapabilities = activeClient.getServerCapabilities()
          const listingErrors: Array<string> = []
          const listingFailed = (listError: Error) =>
            Effect.sync(() => {
              listingErrors.push(listError.message)
              return []
            })
          const [tools, resources, prompts] = await Promise.all([
            serverCapabilities?.tools
              ? Effect.runPromise(
                  listTools(activeClient, signal).pipe(
                    Effect.flatMap((listed) =>
                      toToolDefinitions(config, listed, crypto),
                    ),
                    Effect.map(({ definitions, refusals }) => {
                      listingErrors.push(...refusals)
                      return definitions
                    }),
                  ),
                )
              : [],
            serverCapabilities?.resources
              ? Effect.runPromise(
                  listResources(activeClient, signal).pipe(
                    Effect.map((listed) =>
                      toResourceDefinitions(config, listed),
                    ),
                    Effect.catch(listingFailed),
                  ),
                )
              : [],
            serverCapabilities?.prompts
              ? Effect.runPromise(
                  listPrompts(activeClient, signal).pipe(
                    Effect.map((listed) => toPromptDefinitions(config, listed)),
                    Effect.catch(listingFailed),
                  ),
                )
              : [],
          ])
          if (
            generation === connectionGeneration &&
            client === activeClient &&
            state !== "closed"
          ) {
            const snapshot = await Effect.runPromise(toolSnapshot(tools))
            const admission = await onToolsChanged?.(snapshot)
            if (
              generation !== connectionGeneration ||
              client !== activeClient ||
              status().state === "closed"
            )
              return
            sourceRevision = snapshot.sourceRevision
            sourceVersion = snapshot.sourceVersion
            callableAdmission = admission
            capabilities = { tools, resources, prompts }
            error =
              listingErrors.length === 0 ? undefined : listingErrors.join(" ")
          }
        }),
      ),
    )

  const listChangedHandlers = (
    isCurrent: () => boolean,
    activeClient: () => Client,
  ): ListChangedHandlers => ({
    tools: {
      autoRefresh: false,
      debounceMs: 0,
      onChanged: () => {
        if (!isCurrent()) return
        const refresh = Effect.runPromiseExit(
          Semaphore.withPermit(
            toolUpdates,
            listTools(activeClient()).pipe(
              Effect.flatMap((tools) =>
                toToolDefinitions(config, tools, crypto),
              ),
              Effect.flatMap(({ definitions, refusals }) =>
                toolSnapshot(definitions).pipe(
                  Effect.map((snapshot) => ({ snapshot, refusals })),
                ),
              ),
              Effect.flatMap(({ snapshot, refusals }) =>
                Effect.tryPromise(async () => {
                  return isCurrent()
                    ? await onToolsChanged?.(snapshot)
                    : undefined
                }).pipe(
                  Effect.map((admission) => ({
                    snapshot,
                    admission,
                    refusals,
                  })),
                ),
              ),
              Effect.matchCause({
                onFailure: (cause) => {
                  if (!isCurrent()) return
                  error = Cause.pretty(cause)
                  emitStatusChanged()
                },
                onSuccess: ({ snapshot, admission, refusals }) => {
                  if (!isCurrent()) return
                  sourceRevision = snapshot.sourceRevision
                  sourceVersion = snapshot.sourceVersion
                  callableAdmission = admission
                  capabilities = { ...capabilities, tools: snapshot.tools }
                  error = refusals.length === 0 ? undefined : refusals.join(" ")
                  emitStatusChanged()
                },
              }),
            ),
          ),
        )
        toolRefreshes.add(refresh)
        void refresh.then((result) => {
          toolRefreshes.delete(refresh)
          if (isCurrent() && Exit.isFailure(result)) {
            error = Cause.pretty(result.cause)
          }
        })
      },
    },
    resources: {
      autoRefresh: false,
      debounceMs: 0,
      onChanged: () => {
        if (!isCurrent()) return
        void Effect.runPromise(
          listResources(activeClient()).pipe(
            Effect.match({
              onFailure: (listError) => {
                if (!isCurrent()) return
                error = listError.message
                emitStatusChanged()
              },
              onSuccess: (resources) => {
                if (!isCurrent()) return
                capabilities = {
                  ...capabilities,
                  resources: toResourceDefinitions(config, resources),
                }
                error = undefined
                emitStatusChanged()
              },
            }),
          ),
        )
      },
    },
    prompts: {
      autoRefresh: false,
      debounceMs: 0,
      onChanged: () => {
        if (!isCurrent()) return
        void Effect.runPromise(
          listPrompts(activeClient()).pipe(
            Effect.match({
              onFailure: (listError) => {
                if (!isCurrent()) return
                error = listError.message
                emitStatusChanged()
              },
              onSuccess: (prompts) => {
                if (!isCurrent()) return
                capabilities = {
                  ...capabilities,
                  prompts: toPromptDefinitions(config, prompts),
                }
                error = undefined
                emitStatusChanged()
              },
            }),
          ),
        )
      },
    },
  })

  return {
    serverId: config.serverId,
    getStatus: status,
    matchesConfig: (nextConfig) =>
      JSON.stringify(serializeConfig(config)) ===
      JSON.stringify(serializeConfig(nextConfig)),
    connect: () =>
      Effect.gen(function* () {
        if (state === "ready" || state === "connecting") return
        if (retireConnection) yield* retireConnection().pipe(Effect.orDie)
        const generation = ++connectionGeneration
        state = "connecting"
        error = undefined
        authUrl = undefined
        emitStatusChanged()
        const connectEffect = Effect.gen(function* () {
          const authProvider = yield* mcpAuthProvider(
            config,
            oauthSessions,
          ).pipe(Effect.provideService(Crypto.Crypto, crypto))
          const nextTransport =
            config.transport === "streamable_http"
              ? new StreamableHTTPClientTransport(remoteMcpServerUrl(config), {
                  ...(authProvider
                    ? {
                        authProvider,
                        fetch: stepUpFetch(authProvider, remoteFetch),
                      }
                    : { fetch: remoteFetch }),
                  requestInit:
                    Object.keys(config.env).length > 0
                      ? { headers: config.env }
                      : undefined,
                })
              : yield* pluginToolServerTransport(config.url)
          let retired = false
          const isCurrent = (): boolean =>
            !retired &&
            generation === connectionGeneration &&
            client === nextClient &&
            state !== "closed"
          const nextClient: Client = new Client(
            { name: "outer", version: distroVersion },
            {
              capabilities: { elicitation: { form: {} } },
              listChanged: listChangedHandlers(
                isCurrent,
                (): Client => nextClient,
              ),
            },
          )
          const closeTransport = nextTransport.close.bind(nextTransport)
          let transportClose: Promise<void> | undefined
          nextTransport.close = () => {
            retired = true
            return (transportClose ??= closeTransport())
          }
          const retire = () =>
            Effect.gen(function* () {
              retired = true
              if (client === nextClient) client = undefined
              const closed = yield* Effect.exit(
                Effect.tryPromise({
                  try: () => nextTransport.close(),
                  catch: (cause) =>
                    cause instanceof Error
                      ? cause
                      : new Error(String(cause), { cause }),
                }),
              )
              yield* Effect.promise(() => Promise.all(toolRefreshes))
              if (Exit.isFailure(closed))
                return yield* Effect.failCause(closed.cause)
              if (retireConnection === retire) retireConnection = undefined
              return undefined
            })
          retireConnection = retire
          yield* Effect.tryPromise({
            try: async (signal) => {
              client = nextClient
              nextClient.setRequestHandler(
                ElicitRequestSchema,
                async (request) => {
                  if (!isCurrent()) return { action: "decline" as const }
                  const params = request.params
                  if (params.mode !== "form") {
                    return { action: "decline" as const }
                  }
                  const metaCallId = Option.getOrUndefined(
                    decodeMcpJsonRecordOption(params._meta),
                  )?.[MCP_HOST_CALL_META_KEY]
                  const call = boundToolCall(
                    typeof metaCallId === "string" ? metaCallId : undefined,
                  )
                  if (!call) {
                    return { action: "decline" as const }
                  }
                  const context = call.context
                  const asked = questionFromElicitation(params.requestedSchema)
                  if (asked === undefined) return { action: "decline" as const }
                  return call.clock.hold(() =>
                    Effect.runPromise(
                      context.elicitationHost
                        .request({
                          ...context,
                          serverId: config.serverId,
                          serverName: config.name,
                          message: params.message,
                          fields: asked.fields,
                          types: asked.types,
                          meta: params._meta,
                        })
                        .pipe(
                          Effect.catchCause((cause) =>
                            Cause.hasInterruptsOnly(cause)
                              ? Effect.interrupt
                              : Effect.succeed({
                                  decision: "cancel" as const,
                                }),
                          ),
                          Effect.flatMap(mcpElicitationResult),
                        ),
                    ),
                  )
                },
              )
              nextClient.fallbackRequestHandler = async (request) => {
                const params = Option.getOrUndefined(
                  decodeMcpJsonRecordOption(request.params),
                )
                const callId = params?.callId
                const call = activeToolCalls.find(
                  (candidate) => candidate.context.callId === callId,
                )
                const context = call?.context
                if (
                  !isCurrent() ||
                  params === undefined ||
                  call === undefined ||
                  context === undefined ||
                  context.caller === undefined ||
                  Option.isNone(context.hostRequests)
                )
                  throw new McpError(
                    ErrorCode.MethodNotFound,
                    `Method not found: ${request.method}`,
                  )
                const hostRequests = context.hostRequests.value
                const caller = context.caller
                const answered = await call.clock.hold(() =>
                  Effect.runPromise(
                    hostRequests
                      .handle({
                        personId: context.personId,
                        serverId: config.serverId,
                        ownerPluginId: config.ownerPluginId,
                        callId: context.callId,
                        caller,
                        method: request.method,
                        params,
                      })
                      .pipe(Effect.result),
                  ),
                )
                if (Result.isFailure(answered))
                  throw Object.assign(new Error(answered.failure.message), {
                    code: ErrorCode.InvalidRequest,
                    data: { code: answered.failure.code },
                  })
                return answered.success
              }
              nextClient.fallbackNotificationHandler = async (
                notification: Notification,
              ) => {
                if (!isCurrent()) return
                const params = Option.getOrUndefined(
                  decodeMcpJsonRecordOption(notification.params),
                )
                await notifyMcpNotificationListeners({
                  listeners: notificationListeners,
                  notification: params
                    ? {
                        serverId: config.serverId,
                        method: notification.method,
                        params,
                      }
                    : {
                        serverId: config.serverId,
                        method: notification.method,
                      },
                })
              }
              nextTransport.onerror = (transportError) => {
                if (!isCurrent()) return
                state = "error"
                error = transportError.message
                emitStatusChanged()
                if (transportError instanceof UnauthorizedError) {
                  void Effect.runPromise(
                    mcpOAuthAuthorizationUrl(config, oauthSessions).pipe(
                      Effect.orElseSucceed(() => undefined),
                    ),
                  ).then((signIn) => {
                    if (!isCurrent() || signIn === undefined) return
                    authUrl = signIn
                    error =
                      "Authorization required. Complete sign-in in your browser."
                    emitStatusChanged()
                  })
                  return
                }
                onReconnectNeeded?.()
              }
              nextTransport.onclose = () => {
                if (isCurrent()) {
                  state = "closed"
                  emitStatusChanged()
                  onReconnectNeeded?.()
                }
              }
              await nextClient.connect(nextTransport, {
                timeout: 30_000,
                signal,
              })
              if (!isCurrent()) return
              await refreshCapabilities(nextClient, generation, signal)
              if (!isCurrent()) return
              state = "ready"
              authUrl = undefined
              emitStatusChanged()
            },
            catch: (cause) =>
              cause instanceof Error ? cause : new Error(String(cause)),
          }).pipe(
            Effect.onExit((exit) =>
              Exit.isFailure(exit)
                ? Effect.gen(function* () {
                    if (
                      Cause.hasInterrupts(exit.cause) &&
                      generation === connectionGeneration
                    ) {
                      state = "closed"
                      error = undefined
                      capabilities = emptyCapabilities()
                      emitStatusChanged()
                    }
                    yield* retire()
                  }).pipe(
                    Effect.catchCause((cleanupCause) =>
                      Effect.failCause(Cause.combine(exit.cause, cleanupCause)),
                    ),
                  )
                : Effect.void,
            ),
          )
        })
        yield* connectEffect.pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              if (generation !== connectionGeneration) return undefined
              if (Cause.hasInterrupts(cause)) {
                state = "closed"
                capabilities = emptyCapabilities()
                emitStatusChanged()
                return yield* Effect.failCause(cause)
              }
              state = "error"
              const failure = Option.getOrUndefined(
                Cause.findErrorOption(cause),
              )
              if (failure instanceof UnauthorizedError) {
                const authorization = yield* Effect.match(
                  mcpOAuthAuthorizationUrl(config, oauthSessions),
                  {
                    onFailure: (failure) => ({ failure }),
                    onSuccess: (value) => ({ value }),
                  },
                )
                if ("failure" in authorization) {
                  authUrl = undefined
                  error = authorization.failure.message
                } else {
                  authUrl = authorization.value
                  error = authUrl
                    ? "Authorization required. Complete sign-in in your browser."
                    : failure.message || "Authorization required."
                }
              } else {
                error = Cause.pretty(cause)
              }
              emitStatusChanged()
              return undefined
            }),
          ),
        )
      }).pipe(Semaphore.withPermit(lifecycle), Effect.orDie),
    disconnect: () =>
      Effect.gen(function* () {
        connectionGeneration++
        state = "closed"
        error = undefined
        authUrl = undefined
        capabilities = emptyCapabilities()
        emitStatusChanged()
        if (retireConnection) yield* retireConnection()
        else yield* Effect.promise(() => Promise.all(toolRefreshes))
      }).pipe(
        Semaphore.withPermit(lifecycle),
        Effect.uninterruptible,
        Effect.orDie,
      ),
    callTool: (toolName, args, context) =>
      Effect.gen(function* () {
        const activeClient = yield* Effect.try({
          try: assertReady,
          catch: (cause) =>
            cause instanceof Error
              ? cause
              : new Error(String(cause), { cause }),
        })
        const idleTimeoutMs = yield* McpToolCallIdleTimeout
        const idle = new AbortController()
        const clock = makeMcpCallClock(idleTimeoutMs, () =>
          idle.abort(
            new McpError(
              ErrorCode.RequestTimeout,
              `The MCP tool ${config.serverId}.${toolName} sent no result or progress for ${idleTimeoutMs / 1000} s.`,
            ),
          ),
        )
        const call = context === undefined ? undefined : { context, clock }
        return yield* Effect.acquireUseRelease(
          Effect.sync(() => {
            if (call) activeToolCalls.push(call)
          }),
          () =>
            Effect.tryPromise({
              try: (signal) =>
                activeClient.callTool(
                  context
                    ? {
                        name: toolName,
                        arguments: args,
                        _meta: { [MCP_HOST_CALL_META_KEY]: context.callId },
                      }
                    : { name: toolName, arguments: args },
                  undefined,
                  {
                    signal: AbortSignal.any([signal, idle.signal]),
                    timeout: MCP_SDK_TIMER_CEILING_MS,
                    onprogress: clock.touch,
                  },
                ),
              catch: (cause) =>
                cause instanceof Error
                  ? cause
                  : new Error(String(cause), { cause }),
            }).pipe(Effect.flatMap(mcpToolCallResult)),
          () =>
            Effect.sync(() => {
              clock.stop()
              if (!call) return
              const index = activeToolCalls.lastIndexOf(call)
              if (index >= 0) activeToolCalls.splice(index, 1)
            }),
        )
      }),
    sendNotification: (input) =>
      Effect.promise(async () => {
        await assertReady().notification(
          input.params
            ? { method: input.method, params: input.params }
            : { method: input.method },
        )
      }),
    subscribeNotifications: (listener) => {
      notificationListeners.add(listener)
      return {
        dispose: () => {
          notificationListeners.delete(listener)
        },
      }
    },
    unsubscribeNotifications: (listener) => {
      notificationListeners.delete(listener)
    },
  }
}

export class McpServerUnavailable extends Data.TaggedError(
  "McpServerUnavailable",
)<{
  readonly code:
    | "server_not_enabled"
    | "server_not_running"
    | "called_from_the_place"
  readonly message: string
}> {}

function getClient(
  state: RuntimeState,
  input: SpaceScopeInput & { readonly serverId: string },
): Effect.Effect<ManagedClient, McpServerUnavailable> {
  const binding = state.spaces.get(scopeKey(input))?.get(input.serverId)
  const client =
    binding?.source === "user"
      ? state.users.get(userKey(input.personId))?.get(input.serverId)
      : state.spaceBindings.get(scopeKey(input))?.get(input.serverId)
  return client === undefined
    ? Effect.fail(
        new McpServerUnavailable({
          code: "server_not_enabled",
          message:
            input.rulesVersion === undefined
              ? `MCP server "${input.serverId}" is not enabled in space "${input.spaceId}"`
              : `MCP server "${input.serverId}" is not enabled by the rules version this Task pinned in space "${input.spaceId}"`,
        }),
      )
    : Effect.succeed(client)
}

function getTaskCallClient(
  state: RuntimeState,
  input: SpaceScopeInput & { readonly serverId: string },
): Effect.Effect<ManagedClient, McpServerUnavailable> {
  const binding = state.spaces.get(scopeKey(input))?.get(input.serverId)
  return binding?.config.transport === "streamable_http"
    ? Effect.fail(
        new McpServerUnavailable({
          code: "called_from_the_place",
          message: `MCP server "${input.serverId}" is a remote server, so a Task calls it from its own place, never through the Gateway.`,
        }),
      )
    : getClient(state, input)
}

function statusForBinding(input: {
  readonly state: RuntimeState
  readonly personId: string
  readonly spaceId: string
  readonly rulesVersion?: string | undefined
  readonly binding: SpaceBinding
}): McpClientStatus {
  const client =
    input.binding.source === "user"
      ? input.state.users
          .get(userKey(input.personId))
          ?.get(input.binding.config.serverId)
      : input.state.spaceBindings
          .get(scopeKey(input))
          ?.get(input.binding.config.serverId)
  return client?.getStatus() ?? closedStatus(input.binding.config)
}

function configureClientScope(input: {
  readonly stateRef: Ref.Ref<RuntimeState>
  readonly serviceScope: Scope.Scope
  readonly crypto: Crypto.Crypto
  readonly oauthSessions: McpOAuthSessions
  readonly remoteFetch: FetchLike
  readonly kind: ClientScopeKind
  readonly scopeKey: string
  readonly scope: ClientScope
  readonly servers: ReadonlyArray<McpServerConfig>
  readonly listenersForServer?: (
    serverId: string,
  ) => ReadonlySet<McpNotificationListener>
  readonly onStatusChanged?: McpStatusChangedListener
  readonly onToolsChanged?: McpToolsChangedListener
  readonly onToolsOffered?: McpToolsOfferedListener
  readonly learnEvents: (config: McpServerConfig) => Effect.Effect<void>
}): Effect.Effect<ReadonlyArray<McpClientStatus>> {
  return Effect.gen(function* () {
    const removedStatuses: McpClientStatus[] = []
    const activeServers = input.servers.filter(
      (server) => server.status === "active",
    )
    const activeIds = new Set(activeServers.map((server) => server.serverId))
    yield* offerDeclaredTools({ ...input, servers: activeServers })

    for (const [serverId, existing] of Array.from(input.scope.entries())) {
      if (activeIds.has(serverId)) continue
      yield* existing.disconnect()
      removedStatuses.push(existing.getStatus())
      input.scope.delete(serverId)
    }

    const connecting: Array<Fiber.Fiber<void>> = []
    for (const server of activeServers) {
      const existing = input.scope.get(server.serverId)
      const existingStatus = existing?.getStatus()
      const currentState = yield* Ref.get(input.stateRef)
      if (
        existing &&
        existingStatus &&
        shouldKeepExistingMcpClient({
          matchesConfig: existing.matchesConfig(server),
          status: existingStatus,
          reconnecting: currentState.reconnecting.has(
            reconnectKey({
              kind: input.kind,
              scopeKey: input.scopeKey,
              serverId: server.serverId,
            }),
          ),
        })
      ) {
        continue
      }
      if (existing) {
        yield* existing.disconnect()
        removedStatuses.push(existing.getStatus())
      }
      let client: ManagedClient
      client =
        server.transport === "place"
          ? createPlaceClient(
              server,
              input.crypto,
              (yield* Ref.get(input.stateRef)).learnedTools,
              input.onStatusChanged,
              input.onToolsChanged,
            )
          : createManagedClient(
              server,
              input.crypto,
              input.oauthSessions,
              input.remoteFetch,
              input.onStatusChanged,
              () => {
                Effect.runFork(
                  scheduleMcpReconnect({
                    stateRef: input.stateRef,
                    serviceScope: input.serviceScope,
                    kind: input.kind,
                    scopeKey: input.scopeKey,
                    serverId: server.serverId,
                    config: server,
                    client,
                  }),
                )
              },
              input.onToolsChanged,
            )
      for (const listener of input.listenersForServer?.(server.serverId) ??
        []) {
        client.subscribeNotifications(listener)
      }
      input.scope.set(server.serverId, client)
      connecting.push(
        yield* Effect.gen(function* () {
          const status = yield* connectMcpClientWithRetries({
            client,
            maxAttempts: MCP_CONNECT_MAX_ATTEMPTS,
            retryDelayMs: MCP_CONNECT_RETRY_DELAY_MS,
          })
          if (
            status.state === "ready" &&
            server.transport === "streamable_http"
          )
            yield* input
              .learnEvents(server)
              .pipe(Effect.forkIn(input.serviceScope), Effect.asVoid)
          if (status.state !== "ready" && !status.authUrl) {
            yield* scheduleMcpReconnect({
              stateRef: input.stateRef,
              serviceScope: input.serviceScope,
              kind: input.kind,
              scopeKey: input.scopeKey,
              serverId: server.serverId,
              config: server,
              client,
            })
          }
        }).pipe(Effect.forkIn(input.serviceScope)),
      )
    }
    yield* Effect.forEach(connecting, Fiber.await, { discard: true }).pipe(
      Effect.timeoutOption(MCP_CONNECT_WAIT),
    )
    return removedStatuses
  })
}

function offerDeclaredTools(input: {
  readonly crypto: Crypto.Crypto
  readonly scope: ClientScope
  readonly servers: ReadonlyArray<McpServerConfig>
  readonly onToolsChanged?: McpToolsChangedListener
  readonly onToolsOffered?: McpToolsOfferedListener
}) {
  return Effect.gen(function* () {
    const offer = input.onToolsOffered
    if (offer === undefined || input.onToolsChanged === undefined) return
    const connecting = input.servers.flatMap((server) => {
      const existing = input.scope.get(server.serverId)
      const existingStatus = existing?.getStatus()
      return server.transport !== "place" ||
        server.tools === undefined ||
        (existing !== undefined &&
          existingStatus !== undefined &&
          shouldKeepExistingMcpClient({
            matchesConfig: existing.matchesConfig(server),
            status: existingStatus,
          }))
        ? []
        : [{ server, tools: server.tools }]
    })
    if (connecting.length < 2) return
    const snapshots = yield* Effect.forEach(connecting, ({ server, tools }) =>
      mcpToolSnapshot({
        serverId: server.serverId,
        serverName: server.name,
        version: server.sourceVersion,
        tools,
        manifest: new Map(tools.map((tool) => [tool.name, tool] as const)),
      }),
    ).pipe(Effect.provideService(Crypto.Crypto, input.crypto))
    yield* Effect.tryPromise(() => offer(snapshots))
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "The declared tools of a scope's MCP servers could not be admitted together; each server admits its own as it connects.",
            { cause: Cause.pretty(cause) },
          ),
    ),
  )
}

function scheduleMcpReconnect(input: {
  readonly stateRef: Ref.Ref<RuntimeState>
  readonly serviceScope: Scope.Scope
  readonly kind: ClientScopeKind
  readonly scopeKey: string
  readonly serverId: string
  readonly config: McpServerConfig
  readonly client: ManagedClient
}) {
  return Effect.gen(function* () {
    const key = reconnectKey(input)
    const shouldStart = yield* Ref.modify(input.stateRef, (state) => {
      if (state.reconnecting.has(key)) return [false, state] as const
      state.reconnecting.add(key)
      return [true, state] as const
    })
    if (!shouldStart) return
    const reconnect = reconnectMcpClientWithBackoff({
      client: input.client,
      maxAttempts: MCP_RECONNECT_MAX_ATTEMPTS,
      retryDelayMs: MCP_RECONNECT_DELAY_MS,
      isCurrent: () =>
        Effect.gen(function* () {
          const state = yield* Ref.get(input.stateRef)
          const currentClient = clientScopeForState(
            state,
            input.kind,
            input.scopeKey,
          )?.get(input.serverId)
          return (
            currentClient === input.client &&
            currentClient.matchesConfig(input.config)
          )
        }),
    }).pipe(
      Effect.ensuring(
        Ref.update(input.stateRef, (state) => {
          state.reconnecting.delete(key)
          return state
        }),
      ),
      Effect.ignore,
    )
    yield* Effect.forkIn(reconnect, input.serviceScope).pipe(Effect.asVoid)
  })
}

function listenersForUserServer(input: {
  readonly state: RuntimeState
  readonly personId: string
  readonly serverId: string
}): ReadonlySet<McpNotificationListener> {
  return (
    input.state.userNotificationListeners
      .get(userKey(input.personId))
      ?.get(input.serverId) ?? new Set()
  )
}

function addUserNotificationListener(input: {
  readonly state: RuntimeState
  readonly personId: string
  readonly serverId: string
  readonly listener: McpNotificationListener
}) {
  const key = userKey(input.personId)
  let byServerId = input.state.userNotificationListeners.get(key)
  if (!byServerId) {
    byServerId = new Map()
    input.state.userNotificationListeners.set(key, byServerId)
  }
  let listeners = byServerId.get(input.serverId)
  if (!listeners) {
    listeners = new Set()
    byServerId.set(input.serverId, listeners)
  }
  listeners.add(input.listener)
}

function removeUserNotificationListener(input: {
  readonly state: RuntimeState
  readonly personId: string
  readonly serverId: string
  readonly listener: McpNotificationListener
}) {
  const key = userKey(input.personId)
  const byServerId = input.state.userNotificationListeners.get(key)
  const listeners = byServerId?.get(input.serverId)
  listeners?.delete(input.listener)
  if (listeners && listeners.size === 0) byServerId?.delete(input.serverId)
  if (byServerId && byServerId.size === 0) {
    input.state.userNotificationListeners.delete(key)
  }
}

function disconnectClientScope(scope: ClientScope | undefined) {
  return Effect.forEach(
    Array.from(scope?.values() ?? []),
    (client) => client.disconnect(),
    { discard: true },
  )
}

function elicitationHostWithin(
  host: OuterMcpElicitationHostApi,
  services: EffectContext.Context<RequestTaskService>,
): OuterMcpElicitationHostApi {
  return {
    request: (request) =>
      host.request(request).pipe(Effect.provideContext(services)),
  }
}

function mcpToolCallContext(input: {
  readonly personId: string
  readonly elicitationHost: OuterMcpElicitationHostApi
  readonly callId: string
  readonly hostRequests: Option.Option<McpServerHostRequestsApi>
  readonly chatJid?: string
  readonly caller?: McpCaller
  readonly addressee?: InteractionAddresseeProposal
}): ActiveMcpToolCallContext | undefined {
  if (!input.caller || input.caller.personId !== input.personId) {
    return undefined
  }
  const base: ActiveMcpToolCallContext = {
    personId: input.personId,
    elicitationHost: input.elicitationHost,
    callId: input.callId,
    hostRequests: input.hostRequests,
    caller: input.caller,
  }
  const withChat = input.chatJid ? { ...base, chatJid: input.chatJid } : base
  return input.addressee
    ? { ...withChat, addressee: input.addressee }
    : withChat
}

function createRuntimeApi(input: {
  readonly stateRef: Ref.Ref<RuntimeState>
  readonly serviceScope: Scope.Scope
  readonly crypto: Crypto.Crypto
  readonly oauthSessions: McpOAuthSessions
  readonly remoteFetch: FetchLike
  readonly keepLearnedTools: (input: {
    readonly serverKey: string
    readonly target: string
    readonly tools: ReadonlyArray<ManagedMcpServerTool>
  }) => Effect.Effect<void>
  readonly keepLearnedEvents: (input: {
    readonly serverKey: string
    readonly learned: LearnedMcpEvents
  }) => Effect.Effect<void>
}): OuterMcpRuntimeApi {
  const {
    crypto,
    keepLearnedEvents,
    keepLearnedTools,
    oauthSessions,
    remoteFetch,
    serviceScope,
    stateRef,
  } = input
  const published = new WeakMap<
    McpServerCapabilities,
    {
      readonly scope: string
      readonly callables: ReadonlyArray<PublishedCallable>
    }
  >()
  const remoteCredential: OuterMcpRuntimeApi["remoteCredential"] = (config) =>
    Effect.gen(function* () {
      const headers = { ...config.env }
      const spaceId = config.custodySpaceId
      if (
        spaceId === undefined ||
        Object.keys(headers).some(
          (name) => name.toLowerCase() === "authorization",
        )
      )
        return headers
      const session = yield* oauthSessions
        .read({ spaceId, serverId: config.serverId })
        .pipe(Effect.orElseSucceed(() => null))
      const access = session?.tokens?.access_token
      return access === undefined
        ? headers
        : { ...headers, authorization: `Bearer ${access}` }
    })
  const refreshRemoteCredential = (config: McpServerConfig) =>
    Effect.gen(function* () {
      const provider = yield* mcpAuthProvider(config, oauthSessions).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
      )
      const serverUrl = config.url?.trim()
      if (provider === undefined || !serverUrl) return
      yield* Effect.tryPromise(() =>
        auth(provider, { serverUrl, fetchFn: remoteFetch }),
      ).pipe(Effect.ignore)
    })
  const eventsServerOf = (config: McpServerConfig) =>
    Effect.gen(function* () {
      const url = config.url?.trim()
      if (config.transport !== "streamable_http" || !url) return undefined
      const server: McpEventsServer = {
        url,
        headers: yield* remoteCredential(config),
        fetch: remoteFetch,
      }
      return server
    })
  const learnEvents = (config: McpServerConfig) =>
    Effect.gen(function* () {
      const server = yield* eventsServerOf(config)
      if (server === undefined) return
      const learned = yield* discoverMcpEvents(server).pipe(
        Effect.catchTag("McpEventsProblem", (problem) =>
          problem.kind === "not_modern" || problem.kind === "unsupported"
            ? Effect.succeed({ offered: false, events: [] })
            : Effect.fail(problem),
        ),
      )
      const serverKey = mcpEventsServerKey(config)
      const state = yield* Ref.get(stateRef)
      state.learnedEvents.set(serverKey, learned)
      yield* keepLearnedEvents({ serverKey, learned })
      yield* Effect.logInfo("An MCP server's events were learned.", {
        code: "mcp_events_learned",
        serverId: config.serverId,
        offered: learned.offered,
        events: learned.events.map((event) => event.name).join(", "),
      })
    }).pipe(
      Effect.catch((problem) =>
        Effect.logWarning(
          "An MCP server's events could not be learned; the events it was known to offer stay as they were.",
          { serverId: config.serverId, problem: problem.message },
        ),
      ),
    )
  const usersConfiguring = makeKeyedPermits()
  const configureUser: OuterMcpRuntimeApi["configureUser"] = (input) =>
    usersConfiguring.withPermit(
      userKey(input.personId),
      Effect.gen(function* () {
        const key = userKey(input.personId)
        const state = yield* Ref.get(stateRef)
        let scoped = state.users.get(key)
        if (!scoped) {
          scoped = new Map()
          state.users.set(key, scoped)
        }
        const removedStatuses = yield* configureClientScope({
          stateRef,
          serviceScope,
          crypto,
          oauthSessions,
          remoteFetch,
          kind: "user",
          scopeKey: key,
          scope: scoped,
          servers: input.servers,
          listenersForServer: (serverId) =>
            listenersForUserServer({
              state,
              personId: input.personId,
              serverId,
            }),
          onStatusChanged: input.onStatusChanged,
          onToolsChanged: input.onToolsChanged,
          onToolsOffered: input.onToolsOffered,
          learnEvents,
        })
        if (scoped.size === 0) state.users.delete(key)
        yield* Ref.set(stateRef, state)
        return [
          ...removedStatuses,
          ...Array.from(scoped.values()).map((client) => client.getStatus()),
        ]
      }),
    )

  const spacesConfiguring = makeKeyedPermits()
  const configureSpace: OuterMcpRuntimeApi["configureSpace"] = (input) =>
    spacesConfiguring.withPermit(scopeKey(input), configureSpaceNow(input))
  const configureSpaceNow: OuterMcpRuntimeApi["configureSpace"] = (input) =>
    Effect.gen(function* () {
      const key = scopeKey(input)
      const activeServers = input.servers.filter(
        (server) => server.status === "active",
      )
      const state = yield* Ref.get(stateRef)
      const previousBindings = state.spaces.get(key) ?? new Map()
      const userScope = state.users.get(userKey(input.personId))
      const desiredBindings = new Map<string, SpaceBinding>()
      const spaceScopedServers: McpServerConfig[] = []

      for (const server of activeServers) {
        const userClient = userScope?.get(server.serverId)
        if (userClient?.matchesConfig(server)) {
          desiredBindings.set(server.serverId, {
            source: "user",
            config: server,
          })
          continue
        }
        desiredBindings.set(server.serverId, {
          source: "space",
          config: server,
        })
        spaceScopedServers.push(server)
      }

      if (desiredBindings.size === 0) state.spaces.delete(key)
      else state.spaces.set(key, desiredBindings)
      state.configuredVersions.delete(key)

      let scoped = state.spaceBindings.get(key)
      if (!scoped) {
        scoped = new Map()
        state.spaceBindings.set(key, scoped)
      }
      const removedStatuses = yield* configureClientScope({
        stateRef,
        serviceScope,
        crypto,
        oauthSessions,
        remoteFetch,
        kind: "spaceBinding",
        scopeKey: key,
        scope: scoped,
        servers: spaceScopedServers,
        onStatusChanged: input.onStatusChanged,
        onToolsChanged: input.onToolsChanged,
        onToolsOffered: input.onToolsOffered,
        learnEvents,
      })
      const removedBindingStatuses = Array.from(previousBindings.entries())
        .filter(([serverId]) => !desiredBindings.has(serverId))
        .map(([, binding]) => closedStatus(binding.config))
      if (scoped.size === 0) state.spaceBindings.delete(key)
      if (input.configuredFor !== undefined)
        state.configuredVersions.set(key, input.configuredFor)
      yield* Ref.set(stateRef, state)
      return [
        ...removedBindingStatuses,
        ...removedStatuses,
        ...Array.from(desiredBindings.values()).map((binding) =>
          statusForBinding({
            state,
            personId: input.personId,
            spaceId: input.spaceId,
            rulesVersion: input.rulesVersion,
            binding,
          }),
        ),
      ]
    })

  return {
    configureUser,
    configureSpace,
    listUserStatuses: (input) =>
      Effect.map(Ref.get(stateRef), (state) =>
        Array.from(
          state.users.get(userKey(input.personId))?.values() ?? [],
        ).map((client) => client.getStatus()),
      ),
    configuredVersion: (input) =>
      Effect.map(Ref.get(stateRef), (state) =>
        state.configuredVersions.get(scopeKey(input)),
      ),
    listRulesVersions: (input) =>
      Effect.map(Ref.get(stateRef), (state) =>
        [...new Set([...state.spaces.keys(), ...state.spaceBindings.keys()])]
          .map(parseScopeKey)
          .flatMap((scope) =>
            scope !== null &&
            scope.personId === input.personId &&
            scope.spaceId === input.spaceId &&
            scope.rulesVersion !== null
              ? [scope.rulesVersion]
              : [],
          ),
      ),
    listStatuses: (input) =>
      Effect.map(Ref.get(stateRef), (state) =>
        Array.from(state.spaces.get(scopeKey(input))?.values() ?? []).map(
          (binding) =>
            statusForBinding({
              state,
              personId: input.personId,
              spaceId: input.spaceId,
              rulesVersion: input.rulesVersion,
              binding,
            }),
        ),
      ),
    callTool: (input) =>
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef)
        const interactions = yield* RequestTaskService
        const eventBus = yield* GatewayEventBus
        return yield* (yield* getTaskCallClient(state, input)).callTool(
          input.toolName,
          input.args,
          mcpToolCallContext({
            ...input,
            elicitationHost: elicitationHostWithin(
              makeOuterMcpElicitationHost(interactions, eventBus),
              yield* Effect.context<RequestTaskService>(),
            ),
            callId: yield* crypto.randomUUIDv4,
            hostRequests: yield* Effect.serviceOption(McpServerHostRequests),
          }),
        )
      }),
    sendNotification: (input) =>
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef)
        yield* (yield* getClient(state, input)).sendNotification({
          method: input.method,
          params: input.params,
        })
      }),
    subscribeUserNotifications: (input) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const listener: McpNotificationListener = (notification) =>
            Effect.runPromise(input.listener(notification))
          const dispose = () =>
            Effect.gen(function* () {
              const state = yield* Ref.get(stateRef)
              removeUserNotificationListener({
                state,
                personId: input.personId,
                serverId: input.serverId,
                listener,
              })
              state.users
                .get(userKey(input.personId))
                ?.get(input.serverId)
                ?.unsubscribeNotifications(listener)
              yield* Ref.set(stateRef, state)
            })
          const state = yield* Ref.get(stateRef)
          addUserNotificationListener({
            state,
            personId: input.personId,
            serverId: input.serverId,
            listener,
          })
          state.users
            .get(userKey(input.personId))
            ?.get(input.serverId)
            ?.subscribeNotifications(listener)
          yield* Ref.set(stateRef, state)
          return {
            serverId: input.serverId,
            dispose,
          }
        }),
        (subscription) => subscription.dispose(),
      ),
    removeUser: (input) =>
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef)
        const key = userKey(input.personId)
        yield* disconnectClientScope(state.users.get(key))
        state.users.delete(key)
        state.userNotificationListeners.delete(key)
        for (const spaceKey of Array.from(state.spaces.keys())) {
          if (parseScopeKey(spaceKey)?.personId !== input.personId) continue
          state.spaces.delete(spaceKey)
          state.configuredVersions.delete(spaceKey)
          yield* disconnectClientScope(state.spaceBindings.get(spaceKey))
          state.spaceBindings.delete(spaceKey)
        }
        for (const reconnectingKey of Array.from(state.reconnecting)) {
          if (reconnectBelongsToUser(reconnectingKey, input.personId)) {
            state.reconnecting.delete(reconnectingKey)
          }
        }
        yield* Ref.set(stateRef, state)
      }),
    learnPlaceTools: (input) =>
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef)
        const client = yield* getClient(state, input).pipe(Effect.option)
        const learned = Option.isSome(client) ? client.value.learned : undefined
        const byTarget =
          learned === undefined
            ? undefined
            : state.learnedTools.get(learned.key)
        if (learned === undefined || byTarget?.has(input.target) === true)
          return []
        state.learnedTools.set(
          learned.key,
          new Map(byTarget).set(input.target, input.tools),
        )
        yield* keepLearnedTools({
          serverKey: learned.key,
          target: input.target,
          tools: input.tools,
        })
        const holders = [
          ...Array.from(state.users.entries()).map(
            ([key, scope]) => [parseUserKey(key), scope] as const,
          ),
          ...Array.from(state.spaceBindings.entries()).map(
            ([key, scope]) =>
              [parseScopeKey(key)?.personId ?? null, scope] as const,
          ),
        ].flatMap(([personId, scope]) =>
          Array.from(scope.values()).flatMap((candidate) =>
            candidate.learned?.key === learned.key
              ? [{ personId, learned: candidate.learned }]
              : [],
          ),
        )
        yield* Effect.forEach(holders, (holder) => holder.learned.offer(), {
          discard: true,
        })
        return [
          ...new Set([
            input.personId,
            ...holders.flatMap((holder) =>
              holder.personId === null ? [] : [holder.personId],
            ),
          ]),
        ]
      }),
    placeTools: (input) =>
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef)
        const client = yield* getClient(state, input).pipe(Effect.option)
        if (Option.isNone(client)) return undefined
        const learned = client.value.learned
        return learned === undefined
          ? undefined
          : state.learnedTools.get(learned.key)?.get(input.target)
      }),
    lastKnownPlaceTools: (input) =>
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef)
        const client = yield* getClient(state, input).pipe(Effect.option)
        if (Option.isNone(client)) return undefined
        const learned = client.value.learned
        return learned === undefined
          ? undefined
          : lastKnownTools(
              state.learnedTools,
              client.value.serverId,
              learned.key,
            )?.get(input.target)
      }),
    disconnectUserServer: (input) =>
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef)
        const key = userKey(input.personId)
        const scope = state.users.get(key)
        const client = scope?.get(input.serverId)
        if (client) {
          yield* client.disconnect()
          scope?.delete(input.serverId)
        }
        if (scope?.size === 0) state.users.delete(key)
        for (const [spaceKey, bindingScope] of Array.from(
          state.spaceBindings.entries(),
        )) {
          if (parseScopeKey(spaceKey)?.personId !== input.personId) continue
          const bindingClient = bindingScope.get(input.serverId)
          if (bindingClient) {
            yield* bindingClient.disconnect()
            bindingScope.delete(input.serverId)
          }
          if (bindingScope.size === 0) state.spaceBindings.delete(spaceKey)
        }
        state.reconnecting.delete(
          reconnectKey({
            kind: "user",
            scopeKey: key,
            serverId: input.serverId,
          }),
        )
        for (const reconnectingKey of Array.from(state.reconnecting)) {
          if (
            reconnectMatchesUserServer({
              key: reconnectingKey,
              personId: input.personId,
              serverId: input.serverId,
            })
          ) {
            state.reconnecting.delete(reconnectingKey)
          }
        }
        yield* Ref.set(stateRef, state)
      }),
    placeServerIds: (input) =>
      Effect.map(Ref.get(stateRef), (state) =>
        Array.from(state.spaces.get(scopeKey(input))?.values() ?? []).flatMap(
          (binding) => {
            const client =
              binding.source === "user"
                ? state.users
                    .get(userKey(input.personId))
                    ?.get(binding.config.serverId)
                : state.spaceBindings
                    .get(scopeKey(input))
                    ?.get(binding.config.serverId)
            return client?.runsInPlace === true ? [client.serverId] : []
          },
        ),
      ),
    learnedKeys: (input) =>
      Effect.map(Ref.get(stateRef), (state) => {
        const wanted = new Set(input.serverIds)
        if (wanted.size === 0) return []
        return Array.from(
          state.spaces.get(scopeKey(input))?.values() ?? [],
        ).flatMap((binding) => {
          if (!wanted.has(binding.config.serverId)) return []
          const client =
            binding.source === "user"
              ? state.users
                  .get(userKey(input.personId))
                  ?.get(binding.config.serverId)
              : state.spaceBindings
                  .get(scopeKey(input))
                  ?.get(binding.config.serverId)
          return client?.learned === undefined
            ? []
            : [{ serverId: client.serverId, serverKey: client.learned.key }]
        })
      }),
    listPublishedCallables: (input) =>
      Effect.map(Ref.get(stateRef), (state) =>
        Array.from(state.spaces.get(scopeKey(input))?.values() ?? []).flatMap(
          (binding) => {
            const status = statusForBinding({
              state,
              personId: input.personId,
              spaceId: input.spaceId,
              binding,
            })
            if (status.state !== "ready") return []
            const scope = JSON.stringify([
              input.personId,
              input.spaceId,
              input.spaceSlug,
              status.serverId,
              status.serverName,
              status.sourceRevision,
              status.sourceVersion,
            ])
            const previous = published.get(status.capabilities)
            if (previous?.scope === scope) return previous.callables
            const callables = publishedCallablesForDynamicToolSource({
              personId: input.personId,
              spaceSlug: input.spaceSlug,
              sourceKind: "mcp_server",
              sourceId: status.serverId,
              providerId: status.serverId,
              sourceName: status.serverName,
              tools: status.capabilities.tools,
              sourceRevision: status.sourceRevision,
              sourceVersion: status.sourceVersion,
            })
            if (status.sourceRevision)
              published.set(status.capabilities, { scope, callables })
            return callables
          },
        ),
      ),
    remoteCredential,
    eventTypes: (input) =>
      Effect.map(Ref.get(stateRef), (state) => {
        const binding = spaceBindingOf(state, input)
        return binding === undefined ||
          binding.config.transport !== "streamable_http"
          ? undefined
          : (state.learnedEvents.get(mcpEventsServerKey(binding.config)) ?? {
              offered: false,
              events: [],
            })
      }),
    eventServer: (input) =>
      Effect.gen(function* () {
        const binding = spaceBindingOf(yield* Ref.get(stateRef), input)
        return binding === undefined
          ? undefined
          : yield* eventsServerOf(binding.config)
      }),
    refreshedEventServer: (input) =>
      Effect.gen(function* () {
        const binding = spaceBindingOf(yield* Ref.get(stateRef), input)
        if (binding === undefined) return undefined
        yield* refreshRemoteCredential(binding.config)
        return yield* eventsServerOf(binding.config)
      }),
    refreshRemoteCredential,
    reconnectSignedIn: (input) =>
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef)
        const scoped = [
          ...[...state.users.entries()].filter(
            ([key]) => parseUserKey(key) === input.personId,
          ),
          ...[...state.spaceBindings.entries()].filter(
            ([key]) => parseScopeKey(key)?.personId === input.personId,
          ),
        ]
        yield* Effect.forEach(
          scoped.flatMap(([, clients]) =>
            [...clients.values()].filter(
              (client) =>
                client.serverId === input.serverId &&
                client.getStatus().state !== "ready",
            ),
          ),
          (client) =>
            client.disconnect().pipe(Effect.andThen(client.connect())),
          { discard: true },
        )
        const configs = new Map(
          [...state.spaces.entries()].flatMap(([key, bindings]) => {
            const binding = bindings.get(input.serverId)
            return parseScopeKey(key)?.personId === input.personId &&
              binding !== undefined &&
              binding.config.transport === "streamable_http"
              ? [[mcpEventsServerKey(binding.config), binding.config] as const]
              : []
          }),
        )
        yield* Effect.forEach(configs.values(), learnEvents, { discard: true })
      }),
    stepUpRemoteCredential: (config, scope) =>
      Effect.gen(function* () {
        const provider = yield* mcpAuthProvider(config, oauthSessions).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
        )
        const serverUrl = config.url?.trim()
        if (provider === undefined || !serverUrl) return
        yield* Effect.tryPromise(async () =>
          auth(provider, {
            serverUrl,
            scope: await provider.prepareStepUp(scope),
            fetchFn: remoteFetch,
          }),
        ).pipe(Effect.ignore)
        const state = yield* Ref.get(stateRef)
        yield* Effect.forEach(
          [...state.spaceBindings.values(), ...state.users.values()].flatMap(
            (clients) =>
              [...clients.values()].filter((client) =>
                client.matchesConfig(config),
              ),
          ),
          (client) =>
            client.disconnect().pipe(Effect.andThen(client.connect())),
          { discard: true },
        )
      }),
    dispose: () =>
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef)
        yield* Effect.forEach(
          [
            ...Array.from(state.users.values()),
            ...Array.from(state.spaceBindings.values()),
          ].flatMap((scope) => Array.from(scope.values())),
          (client) => client.disconnect(),
          { discard: true },
        )
        state.users.clear()
        state.spaces.clear()
        state.spaceBindings.clear()
        state.reconnecting.clear()
        state.userNotificationListeners.clear()
        yield* Ref.set(stateRef, state)
      }),
  }
}

type McpToolSnapshot = Parameters<McpToolsChangedListener>[0] & {
  readonly refusals: ReadonlyArray<string>
}

function mcpToolSnapshot(input: {
  readonly serverId: string
  readonly serverName: string
  readonly version: string | undefined
  readonly tools: ReadonlyArray<ManagedMcpServerTool>
  readonly manifest: ReadonlyMap<string, ManagedMcpServerTool>
}) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const projected = yield* toToolDefinitions(
      { serverId: input.serverId, name: input.serverName },
      input.tools,
      crypto,
    )
    const refusals = projected.refusals
    const definitions = projected.definitions.map((definition) => {
      const declared = input.manifest.get(definition.name)
      const marked: Types.Mutable<McpToolDefinition> = { ...definition }
      if (declared?.internal === true) marked.internal = true
      if (declared?.web === true) marked.web = true
      if (declared?.transcription === true) marked.transcription = true
      if (declared?.image === true) marked.image = true
      return marked
    })
    const sourceRevision = yield* executionSelectionContentDigest({
      version: input.version ?? null,
      tools: definitions,
    })
    const snapshot: Types.Mutable<McpToolSnapshot> = {
      serverId: input.serverId,
      serverName: input.serverName,
      tools: definitions,
      sourceRevision,
      refusals,
    }
    if (input.version !== undefined) snapshot.sourceVersion = input.version
    return snapshot
  })
}

function toToolDefinitions(
  config: Pick<McpServerConfig, "serverId" | "name">,
  listed: ReadonlyArray<ManagedMcpServerTool>,
  crypto: Crypto.Crypto,
) {
  const refusals: ReadonlyArray<string> = []
  return Effect.forEach(listed, (tool) =>
    Effect.gen(function* () {
      const content = yield* Schema.decodeUnknownEffect(Schema.Json)(tool)
      const toolRevision = yield* executionSelectionContentDigest(content).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
      )
      const projected = {
        toolRevision,
        serverId: config.serverId,
        serverName: config.name,
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema,
      }
      if (tool.outputSchema !== undefined)
        Object.assign(projected, { outputSchema: tool.outputSchema })
      if (tool.annotations !== undefined)
        Object.assign(projected, {
          annotations: {
            readOnlyHint: tool.annotations.readOnlyHint,
            destructiveHint: tool.annotations.destructiveHint,
            idempotentHint: tool.annotations.idempotentHint,
            openWorldHint: tool.annotations.openWorldHint,
          },
        })
      return yield* Schema.decodeUnknownEffect(McpToolDefinitionSchema)(
        projected,
      )
    }),
  ).pipe(Effect.map((definitions) => ({ definitions, refusals })))
}

export function mcpElicitationResult(reply: OuterMcpElicitationReply) {
  const action = {
    action: reply.decision === "submit" ? "accept" : reply.decision,
  }
  const content =
    reply.content === undefined ? action : { ...action, content: reply.content }
  const result =
    reply.meta === undefined ? content : { ...content, _meta: reply.meta }
  return Effect.try({
    try: () => ElicitResultSchema.parse(result),
    catch: (cause) =>
      new McpError(
        ErrorCode.InvalidParams,
        `Invalid elicitation result: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  })
}

function mcpToolCallResult(result: Awaited<ReturnType<Client["callTool"]>>) {
  return Effect.gen(function* () {
    if ("toolResult" in result) {
      const value = yield* Schema.decodeUnknownEffect(Schema.Json)(
        result.toolResult,
      )
      const text = yield* Schema.encodeEffect(
        Schema.fromJsonString(Schema.Json),
      )(value)
      return yield* Schema.decodeUnknownEffect(McpToolCallResultSchema)({
        content: [{ type: "text", text }],
      })
    }
    const content = yield* Effect.forEach(result.content, (item) =>
      Effect.gen(function* () {
        const value = yield* Schema.decodeUnknownEffect(Schema.Json)(item)
        if (item.type === "text") return { type: "text", text: item.text }
        if (item.type === "image" || item.type === "audio")
          return { type: item.type, data: item.data, mimeType: item.mimeType }
        if (item.type === "resource")
          return { type: "resource", resource: item.resource }
        const text = yield* Schema.encodeEffect(
          Schema.fromJsonString(Schema.Json),
        )(value)
        return { type: "text", text }
      }),
    )
    return yield* Schema.decodeUnknownEffect(McpToolCallResultSchema)({
      content,
      isError: result.isError,
      structuredContent: result.structuredContent,
    })
  })
}

function toResourceDefinitions(
  config: McpServerConfig,
  resources: ReadonlyArray<{
    readonly uri: string
    readonly name: string
    readonly description?: string
    readonly mimeType?: string
  }>,
): ReadonlyArray<McpResourceDefinition> {
  return resources.map((resource) => ({
    serverId: config.serverId,
    serverName: config.name,
    uri: resource.uri,
    name: resource.name,
    description: resource.description,
    mimeType: resource.mimeType,
  }))
}

function toPromptDefinitions(
  config: McpServerConfig,
  prompts: ReadonlyArray<{
    readonly name: string
    readonly description?: string
    readonly arguments?: ReadonlyArray<{
      readonly name: string
      readonly description?: string
      readonly required?: boolean
    }>
  }>,
): ReadonlyArray<McpPromptDefinition> {
  return prompts.map((prompt) => ({
    serverId: config.serverId,
    serverName: config.name,
    name: prompt.name,
    description: prompt.description,
    arguments: prompt.arguments?.map((argument) => ({
      name: argument.name,
      description: argument.description,
      required: argument.required,
    })),
  }))
}

const decodeLearnedTools = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ManagedMcpServerToolSchema)),
)

export const outerMcpRuntimeLayer = Layer.effect(
  OuterMcpRuntime,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const learnedTools: LearnedTools = new Map()
    for (const row of yield* database.db
      .select()
      .from(outerLearnedMcpTools)
      .orderBy(sql`rowid`)
      .all()
      .pipe(Effect.orElseSucceed(() => []))) {
      const tools = decodeLearnedTools(row.toolsJson)
      if (Option.isNone(tools)) continue
      learnedTools.set(
        row.serverKey,
        new Map(learnedTools.get(row.serverKey)).set(row.target, tools.value),
      )
    }
    const learnedEvents = new Map<string, LearnedMcpEvents>()
    for (const row of yield* database.db
      .select()
      .from(outerLearnedMcpEvents)
      .all()
      .pipe(Effect.orElseSucceed(() => []))) {
      const learned = decodeLearnedEvents(row.eventsJson)
      if (Option.isSome(learned))
        learnedEvents.set(row.serverKey, learned.value)
    }
    const initialState: RuntimeState = {
      users: new Map(),
      spaces: new Map(),
      spaceBindings: new Map(),
      configuredVersions: new Map(),
      reconnecting: new Set(),
      learnedTools,
      learnedEvents,
      userNotificationListeners: new Map(),
    }
    const stateRef = yield* Ref.make(initialState)
    const serviceScope = yield* Effect.scope
    const crypto = yield* Crypto.Crypto
    const oauthSessions = custodyMcpOAuthSessions(yield* SpaceSecrets)
    const api = createRuntimeApi({
      stateRef,
      serviceScope,
      crypto,
      oauthSessions,
      remoteFetch: (yield* RemoteMcpFetch).fetch,
      keepLearnedTools: (learned) =>
        database.db
          .insert(outerLearnedMcpTools)
          .values({
            serverKey: learned.serverKey,
            target: learned.target,
            toolsJson: JSON.stringify(learned.tools),
          })
          .onConflictDoNothing()
          .run()
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                "An MCP server's learned tools could not be kept for the next start of the Gateway.",
                { cause: String(cause) },
              ),
            ),
          ),
      keepLearnedEvents: (input) =>
        Effect.gen(function* () {
          const eventsJson = JSON.stringify(input.learned)
          const learnedAt = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          yield* database.db
            .insert(outerLearnedMcpEvents)
            .values({ serverKey: input.serverKey, eventsJson, learnedAt })
            .onConflictDoUpdate({
              target: outerLearnedMcpEvents.serverKey,
              set: { eventsJson, learnedAt },
            })
            .run()
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "An MCP server's learned events could not be kept for the next start of the Gateway.",
              { cause: String(cause) },
            ),
          ),
        ),
    })
    yield* Effect.addFinalizer(() => api.dispose().pipe(Effect.ignore))
    return OuterMcpRuntime.of(api)
  }),
)
