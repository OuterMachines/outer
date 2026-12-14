import type {
  InstructionGrantClassInput,
  ModelToolDefinition,
  PromptContribution,
} from "@outer/gate/contracts"
import { compareCanonicalText } from "@outer/utils/canonical-json"

function metadataString(
  tool: ModelToolDefinition,
  key: string,
): string | undefined {
  const value = tool.metadata?.[key]
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined
}

export function grantedToolRefs(
  tools: ReadonlyArray<ModelToolDefinition>,
): InstructionGrantClassInput["tools"] {
  return tools.map((tool) => ({
    callableRef:
      metadataString(tool, "callableAddress") ??
      metadataString(tool, "address") ??
      tool.name,
    version: metadataString(tool, "version") ?? "1",
  }))
}

export const MCP_SERVERS_SECTION_ID = "mcp.servers"

const MCP_SERVERS_OPENING = "MCP server IDs and tool counts"

function mcpServerLine(
  serverId: string,
  server: { readonly name: string; readonly tools: number },
) {
  const named =
    server.name === serverId ? serverId : `${serverId} (${server.name})`
  return `- ${named}: ${server.tools}`
}

function webOffLine(
  serverId: string,
  server: { readonly name: string; readonly tools: number },
) {
  const named =
    server.name === serverId ? serverId : `${serverId} (${server.name})`
  return `- ${named}: ${server.tools} unavailable (web access off for this place in Space settings)`
}

function mcpServersOf(tools: ReadonlyArray<ModelToolDefinition>) {
  const servers = new Map<string, { name: string; tools: number }>()
  for (const tool of tools) {
    if (metadataString(tool, "sourceKind") !== "mcp_server") continue
    const serverId = metadataString(tool, "sourceId")
    if (serverId === undefined) continue
    const server = servers.get(serverId) ?? {
      name:
        metadataString(tool, "serverName") ??
        metadataString(tool, "providerId") ??
        serverId,
      tools: 0,
    }
    server.tools += 1
    servers.set(serverId, server)
  }
  return servers
}

export function mcpServerSections(
  tools: ReadonlyArray<ModelToolDefinition>,
  offForWebAccess: ReadonlyArray<ModelToolDefinition>,
): ReadonlyArray<PromptContribution> {
  const servers = mcpServersOf(tools)
  const webOff = [...mcpServersOf(offForWebAccess)].filter(
    ([serverId]) => !servers.has(serverId),
  )
  if (servers.size === 0 && webOff.length === 0) return []
  const lines = [
    ...[...servers].map(
      ([serverId, server]) =>
        [serverId, mcpServerLine(serverId, server)] as const,
    ),
    ...webOff.map(
      ([serverId, server]) => [serverId, webOffLine(serverId, server)] as const,
    ),
  ]
  return [
    {
      contributionId: MCP_SERVERS_SECTION_ID,
      version: "5",
      content: [
        MCP_SERVERS_OPENING,
        ...lines
          .sort(([left], [right]) => compareCanonicalText(left, right))
          .map(([, line]) => line),
      ].join("\n"),
    },
  ]
}
