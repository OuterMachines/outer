import {
  type GatewayPluginRuntimeSource,
  metadataString,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import type { SpaceRulesView } from "#outer/spaces/space-rules"
import { sourcePinnedInSpace } from "#outer/plugins/plugin-scope"

export function pluginServerClaims(
  sources: readonly GatewayPluginRuntimeSource[],
  spaceId: string,
  pins?: SpaceRulesView["file"]["plugins"],
) {
  const claims = new Map<string, string | null>()
  for (const source of sources) {
    if (!sourcePinnedInSpace(source, spaceId)) continue
    const pin = pins?.find((item) => item.id === source.pluginId)
    const publish = (serverId: string, providerId?: string | null) => {
      const key = serverId.trim().toLowerCase()
      if (!key) return
      const previous = claims.get(key)
      claims.set(
        key,
        (pins === undefined ||
          (pin !== undefined &&
            (!providerId || pin.providers?.[providerId] !== false))) &&
          (previous === undefined || previous === source.pluginId)
          ? source.pluginId
          : null,
      )
    }
    for (const capability of sourceProviderCapabilities(
      source,
      "managed_mcp_server",
    )) {
      const server =
        metadataString(capability.serverId) ?? metadataString(capability.id)
      if (server) publish(server, metadataString(capability.providerId))
    }
    for (const server of source.remoteMcpServers ?? []) publish(server.id)
  }
  return claims
}
