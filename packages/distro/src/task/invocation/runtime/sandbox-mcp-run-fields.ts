import { GatewayRecordSchema, type McpCapabilitiesResult } from "@outer/gate"
import type { ManagedMcpServerTool } from "@outer/gate/contracts/mcp"
import type { SandboxRunInput } from "@outer/services/sandbox"
import type { PublishedCallable } from "@outer/services/tool"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Clock, Duration, Effect, Option, Schema, type Types } from "effect"
import { publishedCallablesForDynamicToolSource } from "#outer/apps/dynamic-tool-callables"

export type SandboxMcpRunFields = Pick<
  SandboxRunInput,
  | "mcpToolDefinitions"
  | "mcpResourceDefinitions"
  | "mcpPromptDefinitions"
  | "mcpServerExecutions"
  | "publishedCallables"
> & {
  readonly remoteServers?: ReadonlyArray<{
    readonly serverId: string
    readonly url: string
  }>
}

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export type UnavailableMcpServer = {
  readonly serverId: string
  readonly serverName: string
  readonly reason: string
}

export function unavailableMcpServerLines(
  servers: ReadonlyArray<Pick<UnavailableMcpServer, "serverName" | "reason">>,
) {
  return servers.map(
    (server) =>
      `${server.serverName} isn't available here: ${server.reason.charAt(0).toLowerCase()}${server.reason.slice(1)}`,
  )
}

export function chatJidFromPayload(payload: unknown): string | undefined {
  const record = Option.getOrUndefined(
    Schema.decodeUnknownOption(GatewayRecordSchema)(payload),
  )
  return (
    Option.getOrUndefined(
      Schema.decodeUnknownOption(NonEmptyStringSchema)(record?.chatJid),
    ) ??
    Option.getOrUndefined(
      Schema.decodeUnknownOption(NonEmptyStringSchema)(record?.jid),
    )
  )
}

export function hasMcpCapabilities(
  capabilities: Pick<
    McpCapabilitiesResult,
    "servers" | "tools" | "resources" | "prompts"
  >,
) {
  return (
    capabilities.servers.some(
      (server) => server.sourceKind !== "app_socket_provider",
    ) ||
    capabilities.tools.length > 0 ||
    capabilities.resources.length > 0 ||
    capabilities.prompts.length > 0
  )
}

function runtimeServerReady(
  server: McpCapabilitiesResult["servers"][number],
): boolean {
  if ("state" in server) return server.state === "ready"
  return server.runtimeState === "ready"
}

function runtimeServerName(
  server: McpCapabilitiesResult["servers"][number],
): string {
  return "serverName" in server ? server.serverName : server.name
}

export function mcpRunFieldsFromCapabilities(input: {
  readonly capabilities: McpCapabilitiesResult
  readonly personId: string
}): SandboxMcpRunFields | undefined {
  const capabilities = input.capabilities
  if (!hasMcpCapabilities(capabilities)) return undefined
  const publishedCallables = capabilities.servers.flatMap((server) =>
    runtimeServerReady(server)
      ? publishedCallablesForDynamicToolSource({
          personId: input.personId,
          spaceSlug: capabilities.spaceSlug,
          sourceKind:
            server.sourceKind === "app_socket_provider"
              ? "app_socket_provider"
              : "mcp_server",
          sourceId: server.serverId,
          providerId: server.serverId,
          sourceName: runtimeServerName(server),
          sourceRevision: server.sourceRevision,
          sourceVersion: server.sourceVersion,
          tools: server.capabilities.tools,
        })
      : [],
  )
  const remoteServers = capabilities.servers.flatMap((server) =>
    "transport" in server &&
    server.transport === "streamable_http" &&
    runtimeServerReady(server) &&
    typeof server.url === "string" &&
    server.url.length > 0
      ? [{ serverId: server.serverId, url: server.url }]
      : [],
  )
  const fields: SandboxMcpRunFields = {
    ...(remoteServers.length > 0 ? { remoteServers } : {}),
    mcpToolDefinitions: capabilities.tools.map((tool) => {
      const definition: NonNullable<
        SandboxRunInput["mcpToolDefinitions"]
      >[number] = {
        serverId: tool.serverId,
        serverName: tool.serverName,
        name: tool.name,
        description: tool.description,
        inputSchema: { ...tool.inputSchema },
      }
      return tool.folderBindingRequired === true
        ? { ...definition, folderBindingRequired: true }
        : definition
    }),
    mcpResourceDefinitions: capabilities.resources.map((resource) => {
      const definition: NonNullable<
        SandboxRunInput["mcpResourceDefinitions"]
      >[number] = {
        serverId: resource.serverId,
        serverName: resource.serverName,
        uri: resource.uri,
        name: resource.name,
      }
      if (resource.description) definition.description = resource.description
      if (resource.mimeType) definition.mimeType = resource.mimeType
      if (resource.folderBindingRequired === true)
        definition.folderBindingRequired = true
      return definition
    }),
    mcpPromptDefinitions: capabilities.prompts.map((prompt) => {
      const definition: NonNullable<
        SandboxRunInput["mcpPromptDefinitions"]
      >[number] = {
        serverId: prompt.serverId,
        serverName: prompt.serverName,
        name: prompt.name,
      }
      if (prompt.description) definition.description = prompt.description
      if (prompt.arguments)
        definition.arguments = prompt.arguments.map((argument) => ({
          ...argument,
        }))
      if (prompt.folderBindingRequired === true)
        definition.folderBindingRequired = true
      return definition
    }),
  }
  if (publishedCallables.length > 0)
    fields.publishedCallables = publishedCallables
  return fields
}

export function offeredMcpServers(mcp: SandboxMcpRunFields | undefined) {
  const servers = new Map<string, string>()
  for (const offered of [
    ...(mcp?.mcpToolDefinitions ?? []),
    ...(mcp?.mcpResourceDefinitions ?? []),
    ...(mcp?.mcpPromptDefinitions ?? []),
  ])
    servers.set(offered.serverId, offered.serverName)
  return [...servers].map(([serverId, serverName]) => ({
    serverId,
    serverName,
  }))
}

export function mcpServersLeftOut(input: {
  readonly committed: ReadonlyArray<PublishedCallable>
  readonly listed: SandboxMcpRunFields | undefined
}): ReadonlyArray<UnavailableMcpServer> {
  const listed = new Set(
    offeredMcpServers(input.listed).map((server) => server.serverId),
  )
  const leftOut = new Map<string, string>()
  for (const callable of input.committed) {
    const publisher = callable.provenance.publisher
    if (
      publisher.kind !== "dynamic_source" ||
      publisher.sourceKind !== "mcp_server" ||
      listed.has(publisher.sourceId)
    )
      continue
    leftOut.set(
      publisher.sourceId,
      callable.chrome?.subtitle ?? publisher.sourceId,
    )
  }
  return [...leftOut].map(([serverId, serverName]) => ({
    serverId,
    serverName,
    reason:
      "it was not ready when this session opened, so none of its tools are offered; the next turn offers them once it is.",
  }))
}

type PlaceMcpServers = {
  readonly executions: ReadonlyArray<
    NonNullable<SandboxRunInput["mcpServerExecutions"]>[number]
  >
  readonly unavailable: ReadonlyArray<UnavailableMcpServer>
  readonly learned: ReadonlyArray<{
    readonly serverId: string
    readonly tools: ReadonlyArray<ManagedMcpServerTool>
  }>
}

const SYSTEM_WORDS: ReadonlyArray<readonly [string, string, string]> = [
  ["darwin", "macos", "macOS"],
  ["linux", "linux", "Linux"],
  ["windows", "windows", "Windows"],
]

function standInOf(target: string, taken: ReadonlySet<string>) {
  const [prefix = target, ...rest] = target.split("-")
  const [, word, system] = SYSTEM_WORDS.find(
    ([candidate]) => candidate === prefix,
  ) ?? [prefix, prefix, prefix]
  const plain = word.replaceAll(/[^a-z0-9]/gu, "")
  const suffix = taken.has(plain)
    ? `${plain}_${rest.join("_").replaceAll(/[^a-z0-9_]/gu, "")}`
    : plain
  return { suffix, system }
}

export function withPlacesMcpServers(
  mcp: SandboxMcpRunFields,
  input: {
    readonly places: ReadonlyArray<{
      readonly placeId: string
      readonly target: string
      readonly servers: PlaceMcpServers
    }>
    readonly local: PlaceMcpServers | undefined
    readonly gatewayServerIds: ReadonlySet<string>
  },
): SandboxMcpRunFields {
  const localLearned = new Map(
    (input.local?.learned ?? []).map((entry) => [
      entry.serverId,
      new Set(entry.tools.map((tool) => tool.name)),
    ]),
  )
  const reach = input.places.map((place) => ({
    target: place.target,
    inPlace: new Set(
      place.servers.executions.flatMap((execution) =>
        input.gatewayServerIds.has(execution.serverId)
          ? []
          : [execution.serverId],
      ),
    ),
    unavailable: new Set(
      place.servers.unavailable.map((server) => server.serverId),
    ),
    learned: new Map(
      place.servers.learned.map((entry) => [
        entry.serverId,
        new Map(entry.tools.map((tool) => [tool.name, tool])),
      ]),
    ),
  }))
  const runsInPlaces = new Set(reach.flatMap((place) => [...place.inPlace]))
  const placesOf = (serverId: string) =>
    reach.filter(
      (place) =>
        place.inPlace.has(serverId) && !place.unavailable.has(serverId),
    )
  const listOf = (place: (typeof reach)[number], serverId: string) =>
    place.learned.get(serverId)
  const offeredTool = (serverId: string, name: string | undefined) =>
    input.gatewayServerIds.has(serverId)
      ? name === undefined || (localLearned.get(serverId)?.has(name) ?? true)
      : !runsInPlaces.has(serverId)
        ? reach.every((place) => !place.unavailable.has(serverId))
        : placesOf(serverId).some(
            (place) =>
              name === undefined ||
              (listOf(place, serverId)?.has(name) ?? true),
          )
  const standIns = new Map<
    string,
    ReadonlyArray<{
      readonly list: ReadonlyMap<string, ManagedMcpServerTool> | undefined
      readonly standIn:
        | { readonly suffix: string; readonly system: string }
        | undefined
    }>
  >()
  for (const serverId of runsInPlaces) {
    const groups: Array<{
      readonly key: string
      readonly target: string
      readonly list: ReadonlyMap<string, ManagedMcpServerTool> | undefined
    }> = []
    for (const place of placesOf(serverId)) {
      const list = listOf(place, serverId)
      const key =
        list === undefined
          ? ""
          : canonicalJson(
              [...list.values()].sort((left, right) =>
                compareCanonicalText(left.name, right.name),
              ),
            )
      if (!groups.some((group) => group.key === key))
        groups.push({ key, target: place.target, list })
    }
    const taken = new Set<string>()
    standIns.set(
      serverId,
      groups.map((group, index) => {
        if (index === 0) return { list: group.list, standIn: undefined }
        const standIn = standInOf(group.target, taken)
        taken.add(standIn.suffix)
        return { list: group.list, standIn }
      }),
    )
  }
  const publishedCallables = mcp.publishedCallables?.filter((callable) => {
    const publisher = callable.provenance.publisher
    return (
      publisher.kind !== "dynamic_source" ||
      offeredTool(publisher.sourceId, callable.name)
    )
  })
  const {
    publishedCallables: _offered,
    mcpServerExecutions: _runInPlaces,
    ...fields
  } = mcp
  const kept: SandboxMcpRunFields = {
    ...fields,
    mcpToolDefinitions: mcp.mcpToolDefinitions?.flatMap((tool) => {
      if (!runsInPlaces.has(tool.serverId))
        return offeredTool(tool.serverId, tool.name) ? [tool] : []
      return (standIns.get(tool.serverId) ?? []).flatMap((group) => {
        const own = group.list?.get(tool.name)
        if (group.list !== undefined && own === undefined) return []
        const offered: Types.Mutable<
          NonNullable<SandboxMcpRunFields["mcpToolDefinitions"]>[number]
        > = { ...tool, runsInPlace: true }
        if (own !== undefined) {
          offered.description = own.description ?? tool.description
          offered.inputSchema = { ...own.inputSchema }
        }
        if (group.standIn !== undefined) offered.standIn = group.standIn
        return [offered]
      })
    }),
    mcpResourceDefinitions: mcp.mcpResourceDefinitions?.filter((resource) =>
      offeredTool(resource.serverId, undefined),
    ),
    mcpPromptDefinitions: mcp.mcpPromptDefinitions?.filter((prompt) =>
      offeredTool(prompt.serverId, undefined),
    ),
  }
  if (publishedCallables !== undefined && publishedCallables.length > 0)
    kept.publishedCallables = publishedCallables
  if (input.local !== undefined && input.local.executions.length > 0)
    kept.mcpServerExecutions = [...input.local.executions]
  return kept
}

const MCP_CAPABILITIES_DEADLINE_MS = 3_000

export function mcpCapabilitiesDeadline() {
  const configured = Number.parseInt(
    process.env.OUTER_MCP_RUN_PREFLIGHT_TIMEOUT_MS ?? "",
    10,
  )
  return Duration.millis(
    Number.isFinite(configured) && configured > 0
      ? configured
      : MCP_CAPABILITIES_DEADLINE_MS,
  )
}

const GATEWAY_TIME_TICK_MS = 250
const MCP_LISTING_WALL_CAP = Duration.minutes(1)

function gatewayTimePassed(
  remainingMs: number,
  capAt: number,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const before = yield* Clock.currentTimeMillis
    if (remainingMs <= 0 || before >= capAt) return yield* Effect.void
    yield* Effect.sleep(Duration.millis(GATEWAY_TIME_TICK_MS))
    const slept = (yield* Clock.currentTimeMillis) - before
    return yield* gatewayTimePassed(
      remainingMs - Math.min(slept, 2 * GATEWAY_TIME_TICK_MS),
      capAt,
    )
  })
}

function mcpListingDeadlinePassed() {
  return Effect.flatMap(Clock.currentTimeMillis, (now) =>
    gatewayTimePassed(
      Duration.toMillis(mcpCapabilitiesDeadline()),
      now + Duration.toMillis(MCP_LISTING_WALL_CAP),
    ),
  )
}

export function withinMcpListingDeadline<A, E, R, B, E2, R2>(
  listing: Effect.Effect<A, E, R>,
  orElse: () => Effect.Effect<B, E2, R2>,
): Effect.Effect<A | B, E | E2, R | R2> {
  return Effect.raceFirst(
    Effect.map(listing, Option.some),
    Effect.as(mcpListingDeadlinePassed(), Option.none<A>()),
  ).pipe(
    Effect.flatMap(
      Option.match({
        onNone: orElse,
        onSome: (listed): Effect.Effect<A | B, E2, R2> =>
          Effect.succeed(listed),
      }),
    ),
  )
}
