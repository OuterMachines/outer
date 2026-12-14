import type { PublishedCallable } from "@outer/services/tool"
import { prepareSpaceMcpUnlessConfigured } from "#outer/apps/services/mcp-service"
import { pluginServerClaims } from "#outer/mcp/plugin-server-claims"
import { EMPTY_SPACE_CALLABLE_ADMISSION_POLICY } from "@outer/gate/contracts/callable-admission"
import { Effect } from "effect"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { OuterMcpRepository } from "#outer/mcp/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { instantiateCallableAdmissionPolicy } from "#outer/spaces/published-callable-admission"
import { TaskPromptToolCatalogService } from "#outer/task/ingress/prompt-tool-catalog"
import type { DistributionRunnerRpcHandlerContext } from "#outer/task/invocation/runtime/runner-rpc-context"

const identities = new WeakMap<PublishedCallable, string>()

function callableIdentity(callable: PublishedCallable) {
  const known = identities.get(callable)
  if (known !== undefined) return known
  const identity = canonicalJson(callable)
  identities.set(callable, identity)
  return identity
}

function byAddress(callables: readonly PublishedCallable[]) {
  return new Map(callables.map((callable) => [callable.address, callable]))
}

export function withdrawnProgramTools(
  input: DistributionRunnerRpcHandlerContext,
  taskId: string,
) {
  return Effect.gen(function* () {
    const { personId } = input
    const { id: spaceId, slug: spaceSlug } = input.space.space
    const committed = input.committedPublishedCallables ?? []
    const scope = yield* pluginScopeForSpace({ personId, spaceId })
    const enabled = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      personId,
      { scope },
    )
    const current = new Map(
      enabled.map((source) => [source.pluginId, source.artifactFingerprint]),
    )
    const pinned = new Map(
      input.pluginRuntimeSources?.map((source) => [
        source.pluginId,
        source.artifactFingerprint,
      ]),
    )
    const changed = (id: string) =>
      !current.has(id) || !pinned.has(id) || current.get(id) !== pinned.get(id)
    const admittedServers = pluginServerClaims(
      input.pluginRuntimeSources ?? [],
      spaceId,
    )
    const rules = yield* (yield* SpaceRulesStore).current(spaceId)
    const enabledServers = pluginServerClaims(
      enabled,
      spaceId,
      rules.file.plugins,
    )
    const policy = instantiateCallableAdmissionPolicy({
      personId,
      spaceSlug,
      policy:
        rules.rules.policies.callableAdmission ??
        EMPTY_SPACE_CALLABLE_ADMISSION_POLICY,
    })
    const hidden = new Set(
      policy.entries.filter((e) => e.exposure === "off").map((e) => e.address),
    )
    const personal = new Set(
      committed.some(
        (c) =>
          c.provenance.publisher.kind === "dynamic_source" &&
          c.provenance.publisher.sourceKind === "mcp_server",
      )
        ? (yield* (yield* OuterMcpRepository).listMcpServers({ personId })).map(
            (server) => server.serverId,
          )
        : [],
    )
    const granted = new Set(
      rules.file.mcpServers.map((server) => server.serverId),
    )
    const disabled = new Set(
      rules.rules.mcpServers
        .filter((s) => s.enabled === false)
        .map((s) => s.serverId),
    )
    const query = { taskId, personId, spaceId }
    const liveCatalog = TaskPromptToolCatalogService.use((catalog) =>
      catalog.currentForTask(query),
    ).pipe(Effect.map(byAddress))
    const prepared = committed.some(
      (c) => c.provenance.publisher.kind === "dynamic_source",
    )
      ? yield* liveCatalog
      : undefined
    const restored = new Set<string>()
    if (prepared && personal.size > 0) {
      for (const c of committed) {
        if (prepared.has(c.address) || hidden.has(c.address)) continue
        const source = c.provenance.publisher
        if (
          source.kind !== "dynamic_source" ||
          source.sourceKind !== "mcp_server"
        )
          continue
        const id = source.sourceId
        const key = id.toLowerCase()
        if (
          personal.has(id) &&
          granted.has(id) &&
          !disabled.has(id) &&
          !admittedServers.has(key) &&
          !enabledServers.has(key)
        )
          restored.add(id)
      }
    }
    const listed =
      restored.size > 0
        ? yield* prepareSpaceMcpUnlessConfigured(query, restored).pipe(
            Effect.andThen(
              TaskPromptToolCatalogService.use((catalog) =>
                catalog.listForTaskPrompt(query),
              ),
            ),
            Effect.map(({ publishedCallables }) =>
              byAddress(publishedCallables),
            ),
          )
        : prepared
    return committed
      .filter((c) => {
        if (hidden.has(c.address)) return true
        const publisher = c.provenance.publisher
        if (publisher.kind === "bundle") return changed(publisher.bundleId)
        if (publisher.kind !== "dynamic_source") return false
        if (publisher.sourceKind === "mcp_server") {
          const id = publisher.sourceId
          if (disabled.has(id) || (personal.has(id) && !granted.has(id)))
            return true
          const server = id.toLowerCase()
          const owner = admittedServers.get(server)
          if (
            owner === null ||
            owner !== enabledServers.get(server) ||
            (owner !== undefined && changed(owner))
          )
            return true
        }
        const live = listed?.get(c.address)
        return !live || callableIdentity(live) !== callableIdentity(c)
      })
      .map((c) => c.address)
  })
}

export function currentDynamicTool(
  context: DistributionRunnerRpcHandlerContext,
  serverId: string,
  name: string,
  address?: string,
) {
  return Effect.gen(function* () {
    const committed = context.committedPublishedCallables?.filter((c) => {
      const source = c.provenance.publisher
      return (
        source.kind === "dynamic_source" &&
        (source.sourceKind === "mcp_server" ||
          source.sourceKind === "app_socket_provider") &&
        source.sourceId === serverId &&
        c.name === name &&
        (address === undefined || c.address === address)
      )
    })
    if (!context.live || committed?.length !== 1) return false
    const withdrawn = yield* withdrawnProgramTools(
      { ...context, committedPublishedCallables: committed },
      context.live.attempt.taskId,
    )
    return withdrawn.length === 0
  }).pipe(Effect.orElseSucceed(() => false))
}
