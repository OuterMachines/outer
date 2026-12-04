import {
  type AppConnection,
  AppConnectionSchema,
  type AppPairRequest,
  AppPairRequestSchema,
} from "@outer/gate/contracts/apps"
import type {
  FleetDevicePublicKey,
  FleetPairingTrustPresentation,
} from "@outer/gate"
import { Schema } from "effect"
import type {
  GatewayAppConnectionRecord,
  GatewayAppPairRequestRecord,
  GatewayMcpServerRecord,
} from "#outer/gateway/http/types"

const REDACTED_MCP_SECRET_VALUE = "__OUTER_MCP_SECRET_REDACTED__"
const decodeAppConnection = Schema.decodeUnknownSync(AppConnectionSchema)
const decodeAppPairRequest = Schema.decodeUnknownSync(AppPairRequestSchema)

export function mcpServerResponse(server: GatewayMcpServerRecord) {
  const secretHeaders = new Map([
    ...(server.secretHeaders ?? []).map(
      (entry) => [entry.header, entry.secret] as const,
    ),
    ...(server.secretEnv ?? []).map(
      (entry) => [entry.name, entry.secret] as const,
    ),
  ])
  const envKeys = new Set([...Object.keys(server.env), ...secretHeaders.keys()])
  const response = {
    id: server.id,
    serverId: server.serverId,
    name: server.displayName,
    source: server.source ?? "user",
    transport:
      server.transportKind === "streamable_http"
        ? ("streamable_http" as const)
        : server.transportKind === "in_gateway"
          ? ("in_gateway" as const)
          : ("stdio" as const),
    command: server.command ?? "",
    args: server.args,
    env: Array.from(envKeys)
      .sort((left, right) => left.localeCompare(right))
      .map((key) => {
        const credentialed = secretHeaders.has(key)
        return {
          key,
          value: credentialed
            ? REDACTED_MCP_SECRET_VALUE
            : (server.env[key] ?? ""),
          secret: credentialed,
          configured: true,
        }
      }),
    status: server.enabled ? "active" : "disabled",
    runtimeState: server.enabled ? "ready" : "closed",
    runtimeError: undefined,
    capabilities: {
      tools: [],
      resources: [],
      prompts: [],
    },
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  }
  if (server.ownerPluginId)
    Object.assign(response, { ownerPluginId: server.ownerPluginId })
  if (server.ownerPluginName)
    Object.assign(response, { ownerPluginName: server.ownerPluginName })
  if (server.ownerServiceId)
    Object.assign(response, { ownerServiceId: server.ownerServiceId })
  if (server.ownerServiceName)
    Object.assign(response, { ownerServiceName: server.ownerServiceName })
  if (server.settingsTarget !== undefined)
    Object.assign(response, { settingsTarget: server.settingsTarget })
  if (server.url !== undefined) Object.assign(response, { url: server.url })
  if (server.hidden !== undefined)
    Object.assign(response, { hidden: server.hidden })
  if (server.locked !== undefined)
    Object.assign(response, { locked: server.locked })
  return response
}

export function appPairRequestResponse(
  request: GatewayAppPairRequestRecord,
  fleet: {
    readonly devicePublicKey: FleetDevicePublicKey
    readonly trustPresentation: FleetPairingTrustPresentation
  },
): AppPairRequest {
  const {
    approvedSpaceIds: _approvedSpaceIds,
    approvedSpacesToMake: _approvedSpacesToMake,
    ...response
  } = request
  return decodeAppPairRequest({ ...response, ...fleet })
}

export function appConnectionResponse(
  connection: GatewayAppConnectionRecord,
): AppConnection {
  const {
    token: _token,
    reach,
    spaceIds: _spaceIds,
    spacesToMake: _spacesToMake,
    ...response
  } = connection
  return decodeAppConnection({
    ...response,
    scoped: reach !== null,
    spaceSlugs: reach?.spaceSlugs ?? [],
  })
}
