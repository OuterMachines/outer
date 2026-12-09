import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import type {
  GatewayJsonObject,
  GatewayJsonValue,
} from "@outer/gate/contracts/common"
import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import { Effect, Option, Predicate, Ref, Schema } from "effect"
import { LoadedPluginsSnapshot } from "#outer/plugins/loaded-plugins-service"

const PLUGIN_TOOL_SERVER_URL_PREFIX = "outer-plugin-tools:"

type PluginToolServerTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: GatewayJsonObject
  readonly annotations: GatewayJsonObject
}

type PluginToolServer = {
  readonly name: string
  readonly tools: ReadonlyArray<PluginToolServerTool>
  readonly call: (input: {
    readonly tool: string
    readonly args: GatewayJsonObject
  }) => Effect.Effect<GatewayJsonValue, Error>
}

type PluginToolServerRegistration = {
  readonly root: string
  readonly pluginKey: string
  readonly spaceIds: ReadonlyArray<string>
  readonly accountSpaceId: string | null
  readonly server: PluginToolServer
}

const servers = new Map<string, PluginToolServerRegistration>()

type RetainedPlugin = {
  readonly pluginKey: string
  readonly places: ReadonlyArray<{ readonly spaceId: string }>
}

const registrationIsRetained = (
  registration: Omit<PluginToolServerRegistration, "server">,
  plugins: ReadonlyArray<RetainedPlugin>,
) =>
  plugins.some(
    (plugin) =>
      plugin.pluginKey === registration.pluginKey &&
      plugin.places.some(
        (place) =>
          registration.spaceIds.includes(place.spaceId) ||
          place.spaceId === registration.accountSpaceId,
      ),
  )

const PluginToolServerToolSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: GatewayJsonObjectSchema,
  annotations: GatewayJsonObjectSchema,
})

export const decodePluginToolServerTools = Schema.decodeUnknownOption(
  Schema.Array(PluginToolServerToolSchema),
)

function pluginToolServerUrl(key: string) {
  return `${PLUGIN_TOOL_SERVER_URL_PREFIX}${encodeURIComponent(key)}`
}

export function registerPluginToolServer(
  key: string,
  server: PluginToolServer,
  pin: Omit<PluginToolServerRegistration, "server">,
) {
  return Effect.gen(function* () {
    const snapshot = yield* Effect.serviceOption(LoadedPluginsSnapshot)
    return yield* Effect.sync(() => {
      if (
        Option.isSome(snapshot) &&
        !registrationIsRetained(pin, Ref.getUnsafe(snapshot.value))
      )
        return null
      servers.set(key, { ...pin, server })
      return pluginToolServerUrl(key)
    })
  })
}

export function prunePluginToolServers(input: {
  readonly rootPrefix: string
  readonly plugins: ReadonlyArray<RetainedPlugin>
}) {
  for (const [key, registration] of servers)
    if (
      registration.root.startsWith(input.rootPrefix) &&
      !registrationIsRetained(registration, input.plugins)
    )
      servers.delete(key)
}

function resultText(value: GatewayJsonValue) {
  return Predicate.isString(value) ? value : JSON.stringify(value)
}

export function pluginToolServerTransport(url: string | null | undefined) {
  return Effect.gen(function* () {
    const key =
      url?.startsWith(PLUGIN_TOOL_SERVER_URL_PREFIX) === true
        ? decodeURIComponent(url.slice(PLUGIN_TOOL_SERVER_URL_PREFIX.length))
        : null
    const server = Option.fromNullishOr(
      key === null ? undefined : servers.get(key),
    )
    if (Option.isNone(server))
      return yield* Effect.fail(
        new Error("This plugin's tools are not loaded in this gateway."),
      )
    const held = server.value.server
    const mcp = new Server(
      { name: held.name, version: "1.0.0" },
      { capabilities: { tools: {} } },
    )
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: held.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: { type: "object" as const, ...tool.inputSchema },
        annotations: tool.annotations,
      })),
    }))
    mcp.setRequestHandler(CallToolRequestSchema, async (request) =>
      Effect.runPromise(
        held
          .call({
            tool: request.params.name,
            args: Option.getOrElse(
              Schema.decodeUnknownOption(GatewayJsonObjectSchema)(
                request.params.arguments ?? {},
              ),
              () => ({}),
            ),
          })
          .pipe(
            Effect.map((result) => ({
              content: [{ type: "text" as const, text: resultText(result) }],
            })),
            Effect.catch((cause) =>
              Effect.succeed({
                content: [{ type: "text" as const, text: cause.message }],
                isError: true,
              }),
            ),
          ),
      ),
    )
    const [client, side] = InMemoryTransport.createLinkedPair()
    yield* Effect.tryPromise({
      try: () => mcp.connect(side),
      catch: (cause) =>
        new Error("This plugin's tools could not be served.", { cause }),
    })
    return client
  })
}
