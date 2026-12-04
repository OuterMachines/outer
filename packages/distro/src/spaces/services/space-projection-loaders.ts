import { type GatewayMcpServerRecord } from "#outer/gateway/http/types"
import { currentActiveGatewayPluginRuntimeSourcesRevision } from "#outer/plugins/source-revision"
import { administrativeCallableInventoryForSpace } from "#outer/spaces/administrative-callable-inventory-runtime"
import { buildCurrentPreparedSkillRegistry } from "#outer/spaces/services/current-prepared-skill-registry"
import { readSpaceFolderSkills } from "#outer/spaces/services/space-folder-skills"
import {
  managedMcpServerRecordsForSpace,
  managedMcpServerRecordsForUser,
} from "#outer/spaces/services/managed-mcp-servers"
import { resolveRuntimeProviderAvailability } from "#outer/spaces/services/provider-state"
import {
  type ProjectionData,
  projectionSpaceId,
} from "#outer/spaces/services/space-projection-data"
import { projectPreparedSkills } from "#outer/spaces/services/space-projection/callables"
import { providerAvailabilityRequestKey } from "#outer/spaces/services/space-projection/capabilities"
import {
  prepareSpaceCapabilities,
  projectSpaceCapabilities,
} from "#outer/spaces/services/space-projection/capability-projection"
import {
  isSpaceSelectablePluginMcpServer,
  managedMcpDemandServerId,
  managedMcpServerDemandsForSpace,
  mcpServerEnabledForSpace,
  spaceModuleMcpServers,
} from "#outer/spaces/services/space-projection/mcp"
import { metadataRecord } from "#outer/spaces/services/space-projection/metadata"
import {
  mcpServerRecord,
  pluginRemoteMcpServerRecords,
} from "#outer/mcp/server-records"
import { SpaceRulesMcpServerSchema } from "@outer/gate/contracts/space-rules"
import { declarationForModelCatalog } from "#outer/spaces/services/space-projection/models"
import { spaceComposition } from "#outer/spaces/services/space-projection/snapshot"
import { Effect, Schema } from "effect"
const PROVIDER_AVAILABILITY_BATCH_CONCURRENCY = 32

export function mcpServersForSpace(data: ProjectionData, spaceSlug: string) {
  return Effect.gen(function* () {
    const byServerId = new Map<string, GatewayMcpServerRecord>()
    for (const server of data.mcpServers) {
      byServerId.set(server.serverId, server)
    }
    const managedUserServers = yield* managedMcpServerRecordsForUser({
      data,
      spaceSlug,
    })
    const resolvedManagedUserServerIds = new Set(
      managedUserServers.map((server) => server.serverId.trim().toLowerCase()),
    )
    for (const server of managedUserServers) {
      if (
        isSpaceSelectablePluginMcpServer(server) &&
        !byServerId.has(server.serverId)
      ) {
        byServerId.set(server.serverId, server)
      }
    }
    const managedSpaceDemands = yield* managedMcpServerDemandsForSpace(
      data,
      spaceSlug,
    )
    const unresolvedManagedSpaceDemands = managedSpaceDemands.filter(
      (demand) => {
        const serverId = managedMcpDemandServerId(demand)
        return (
          !byServerId.has(serverId) &&
          !resolvedManagedUserServerIds.has(serverId)
        )
      },
    )
    const managedSpaceServers =
      unresolvedManagedSpaceDemands.length > 0
        ? yield* managedMcpServerRecordsForSpace({
            data,
            demands: unresolvedManagedSpaceDemands,
          })
        : []
    for (const server of managedSpaceServers) {
      if (!byServerId.has(server.serverId)) {
        byServerId.set(server.serverId, server)
      }
    }
    const spaceId =
      data.userSpaces.find((space) => space.slug === spaceSlug)?.id ?? null
    if (spaceId !== null)
      for (const server of pluginRemoteMcpServerRecords({
        personId: data.personId,
        spaceId,
        sources: data.activePluginRuntimeSources,
      }))
        if (!byServerId.has(server.serverId))
          byServerId.set(server.serverId, server)
    for (const declared of spaceModuleMcpServers(data, spaceSlug)) {
      const decoded = Schema.decodeUnknownOption(SpaceRulesMcpServerSchema)(
        declared,
      )
      if (decoded._tag === "None") continue
      const line = decoded.value
      const id = `space-module:${spaceSlug}:${line.serverId}`
      const base =
        line.server !== undefined && spaceId !== null
          ? mcpServerRecord({
              id,
              personId: data.personId,
              serverId: line.serverId,
              definition: line.server,
              custodySpaceId: spaceId,
              at: "2026-01-01T00:00:00.000Z",
            })
          : byServerId.get(line.serverId)
      if (base === undefined) continue
      byServerId.set(line.serverId, {
        ...base,
        id,
        settings: metadataRecord(line.settings),
        enabled: line.enabled !== false,
        hidden: false,
        locked: false,
      })
    }
    return [...byServerId.values()].sort((left, right) =>
      left.serverId.localeCompare(right.serverId),
    )
  })
}

export function spaceCapabilitiesForProjectionData(input: {
  readonly data: ProjectionData
  readonly includeProviderAvailability?: boolean
  readonly spaceSlug: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const { data, spaceSlug, personId } = input
    const selection = prepareSpaceCapabilities(input)
    const { availabilityRequests } = selection
    const availabilityEntries =
      input.includeProviderAvailability === true
        ? yield* Effect.forEach(
            [...availabilityRequests.values()],
            (request) =>
              resolveRuntimeProviderAvailability({
                kind: request.kind,
                personId,
                spaceId: projectionSpaceId(data, spaceSlug),
                spaceSlug,
                id: request.id,
                sources: data.activePluginRuntimeSources,
              }).pipe(
                Effect.catch(() =>
                  Effect.succeed({
                    available: false,
                    reason: "Provider availability could not be read.",
                  }),
                ),
                Effect.map(
                  (availability) =>
                    [
                      providerAvailabilityRequestKey(request),
                      availability,
                    ] as const,
                ),
              ),
            { concurrency: PROVIDER_AVAILABILITY_BATCH_CONCURRENCY },
          )
        : []
    const availabilityByKey = new Map(availabilityEntries)
    const callableDeclaration = declarationForModelCatalog(data, spaceSlug)
    const callableInventory = yield* administrativeCallableInventoryForSpace({
      data,
      spaceSlug,
      ...(callableDeclaration
        ? { policy: callableDeclaration.policies.callableAdmission }
        : {}),
      codeMode: selection.selectedExecutionSurfaceId !== null,
      mcpServers: yield* Effect.forEach(
        yield* mcpServersForSpace(data, spaceSlug),
        (server) =>
          mcpServerEnabledForSpace({ data, spaceSlug, server }).pipe(
            Effect.map((enabled) => ({ ...server, enabled })),
          ),
      ),
    })
    return yield* projectSpaceCapabilities({
      data,
      spaceSlug,
      selection,
      availabilityByKey,
      callableInventory,
    })
  })
}

export function listSkills(data: ProjectionData, spaceSlug: string) {
  const composition = spaceComposition(data, spaceSlug)
  return Effect.gen(function* () {
    const registry = yield* buildCurrentPreparedSkillRegistry({
      personId: data.personId,
      spaceId: projectionSpaceId(data, spaceSlug),
      plan: data.plan,
      composition,
      spaceBindings: data.spaceBindings,
      runtimeInventoryRevision:
        yield* currentActiveGatewayPluginRuntimeSourcesRevision(),
      folderSkills: yield* readSpaceFolderSkills({
        spaceId: projectionSpaceId(data, spaceSlug),
      }),
    })
    return yield* projectPreparedSkills(registry)
  })
}
