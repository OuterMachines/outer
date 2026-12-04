import { sourcePinnedInSpace } from "#outer/plugins/plugin-scope"
import { Effect, Schema } from "effect"
import type { SpaceRulesMcpServer } from "@outer/gate/contracts/space-rules"

import { type McpServerCapabilities } from "@outer/gate"

import { type GatewayMcpServerRecord } from "#outer/gateway/http/types"

import { mcpServerResponse } from "#outer/gateway/http/projections"

import { type ProjectionData } from "#outer/spaces/services/space-projection-data"

import { pluginModuleImageRef } from "#outer/plugins/image-refs"

import { spaceComposition } from "#outer/spaces/services/space-projection/snapshot"

import { runtimeBindingServiceFacetDemands } from "#outer/spaces/services/space-projection/bindings"

import { type SpaceProviderFacetDemand } from "#outer/spaces/space-composition"

import {
  metadataRecord,
  metadataString,
} from "#outer/spaces/services/space-projection/metadata"

const RuntimeMcpServerStatusSchema = Schema.Struct({
  sourceRevision: Schema.optional(Schema.String),
  sourceVersion: Schema.optional(Schema.String),
  serverId: Schema.String,
  serverName: Schema.String,
  state: Schema.Literals(["connecting", "ready", "error", "closed"]),
  error: Schema.optional(Schema.String),
  authUrl: Schema.optional(Schema.String),
  capabilities: Schema.Unknown,
})

type RuntimeMcpServerStatus = Omit<
  Schema.Schema.Type<typeof RuntimeMcpServerStatusSchema>,
  "capabilities"
> & {
  readonly capabilities: McpServerCapabilities
}

export function runtimeMcpServerResponse(
  server: GatewayMcpServerRecord,
  status: RuntimeMcpServerStatus | undefined,
) {
  const optional: {
    -readonly [Field in
      | "sourceRevision"
      | "sourceVersion"]?: RuntimeMcpServerStatus[Field]
  } = {}
  if (status?.sourceRevision) optional.sourceRevision = status.sourceRevision
  if (status?.sourceVersion) optional.sourceVersion = status.sourceVersion
  return {
    ...optional,
    ...mcpServerResponse(server),
    runtimeState: status?.state ?? "closed",
    runtimeError: status?.error,
    ...(status?.authUrl === undefined ? {} : { authUrl: status.authUrl }),
    capabilities: status?.capabilities ?? {
      tools: [],
      resources: [],
      prompts: [],
    },
  }
}

export function withCollectiveSpaceRules(
  data: ProjectionData,
  spaceSlug: string,
): ProjectionData {
  if (data.userSpaces.some((space) => space.slug === spaceSlug)) return data
  const space = data.joinedSpaces.find(
    (joined) =>
      joined.slug === spaceSlug && joined.ownerPrincipal.kind === "collective",
  )
  const rules =
    space === undefined
      ? undefined
      : data.joinedSpaceRules.find((view) => view.spaceId === space.id)
  if (space === undefined || rules === undefined) return data
  return {
    ...data,
    userSpaces: [...data.userSpaces, space],
    spaceRules: [...data.spaceRules, rules],
  }
}

export function spaceMcpServerLines(input: {
  readonly lines: ReadonlyArray<SpaceRulesMcpServer>
  readonly serverId: string
  readonly enabled: boolean
  readonly personal: boolean
}): ReadonlyArray<SpaceRulesMcpServer> {
  const line = input.lines.find((entry) => entry.serverId === input.serverId)
  const others = input.lines.filter((entry) => entry !== line)
  const { enabled: _enabled, ...kept } = line ?? { serverId: input.serverId }
  const carriesMore = kept.server !== undefined || kept.settings !== undefined
  if (input.enabled)
    return input.personal || carriesMore ? [...others, kept] : others
  return input.personal && !carriesMore
    ? others
    : [...others, { ...kept, enabled: false }]
}

export function mcpServerEnabledForSpace(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
  readonly server: GatewayMcpServerRecord
}) {
  return Effect.gen(function* () {
    if (input.server.hidden || input.server.locked) return input.server.enabled
    const declaredByManagedSpaceService =
      input.server.id.startsWith("managed:") &&
      (yield* managedMcpServerDemandsForSpace(
        input.data,
        input.spaceSlug,
      )).some(
        (demand) => managedMcpDemandServerId(demand) === input.server.serverId,
      )
    const declaredBySpace =
      input.server.id.startsWith("space-module:") ||
      declaredByManagedSpaceService
    const spaceId =
      input.data.userSpaces.find((space) => space.slug === input.spaceSlug)
        ?.id ?? null
    const pinnedHere =
      input.server.ownerPluginId !== null &&
      input.server.ownerPluginId !== undefined &&
      spaceId !== null &&
      input.data.activePluginRuntimeSources.some(
        (source) =>
          source.pluginId === input.server.ownerPluginId &&
          sourcePinnedInSpace(source, spaceId),
      )
    const defaultEnabled =
      declaredBySpace || pinnedHere ? input.server.enabled : false
    return input.server.enabled && defaultEnabled
  })
}

export function isSpaceSelectablePluginMcpServer(
  server: GatewayMcpServerRecord,
) {
  return (
    server.source === "plugin" &&
    server.hidden !== true &&
    server.locked !== true
  )
}

function pluginImageForMcpServer(input: {
  readonly data: ProjectionData
  readonly server: GatewayMcpServerRecord
}) {
  const pluginId = input.server.ownerPluginId?.trim()
  if (!pluginId) return null
  const planPlugin = input.data.plan.pluginModules.find(
    (plugin) => plugin.pluginId === pluginId,
  )
  return planPlugin ? pluginModuleImageRef(planPlugin) : null
}

export function spaceMcpServerResponse(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
  readonly server: GatewayMcpServerRecord
  readonly status: RuntimeMcpServerStatus | undefined
}) {
  return Effect.gen(function* () {
    const enabled = yield* mcpServerEnabledForSpace(input)
    const image = pluginImageForMcpServer(input)
    return {
      ...runtimeMcpServerResponse(input.server, input.status),
      ...(image ? { image } : {}),
      enabled,
      settings: null,
      spaceSlug: input.spaceSlug,
    }
  })
}

export function spaceModuleMcpServers(data: ProjectionData, spaceSlug: string) {
  return spaceComposition(data, spaceSlug)?.mcpServers ?? []
}

export function managedMcpServerDemandsForSpace(
  data: ProjectionData,
  spaceSlug: string,
) {
  return runtimeBindingServiceFacetDemands(data, {
    spaceSlug,
    facetTypes: ["managed_mcp_server"],
  })
}

export function managedMcpDemandServerId(demand: SpaceProviderFacetDemand) {
  const facetRecord = metadataRecord(demand.facet)
  return (
    metadataString(facetRecord?.serverId) ??
    metadataString(facetRecord?.id) ??
    demand.facetId
  )
    .trim()
    .toLowerCase()
}
