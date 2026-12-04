import { Effect, Option } from "effect"
import { harnessPluginIds } from "#outer/model-egress/harness-egress-routes"
import { OuterModelGraphRefreshService } from "#outer/model-graph/refresh-service"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  listInstalledGatewayPluginRuntimeSourcesForUser,
} from "#outer/plugins/plugin-sources"
import { sourceProviderCapabilities } from "#outer/plugins/runtime-source-schema"
import { publishSpaceProjectionChange } from "#outer/spaces/services/space-projection-publication"
import { wakeWaitingAttempts } from "#outer/execution-host/attempt-wakes"
import { ProductPluginLifecycleService } from "#outer/plugins/product-plugins"
import { nowIso } from "#outer/shared/time"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { setupProcessorCapabilities } from "#outer/processor-setup/processor-setup-status"
import {
  accountSettingsForPerson,
  updateAccountSettings,
} from "#outer/users/account-settings"
import type { AccountAgent } from "@outer/gate/contracts/account-settings"
import type { Types } from "effect"

export function enableAgentHarnesses(input: {
  readonly personId: string
  readonly space: string
  readonly processorIds: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    if (input.processorIds.size === 0) return
    const lifecycle = yield* Effect.serviceOption(ProductPluginLifecycleService)
    if (Option.isNone(lifecycle)) return
    const sources = yield* listInstalledGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )
    const active = harnessPluginIds(sources, input.processorIds)
    const covered = new Set(
      sources
        .filter((source) => active.includes(source.pluginId))
        .flatMap((source) =>
          setupProcessorCapabilities(source.providers).map(
            (processor) => processor.processorId,
          ),
        ),
    )
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    const dormant = Option.isNone(distribution)
      ? []
      : distribution.value.plugins.flatMap((plugin) =>
          setupProcessorCapabilities(
            plugin.contributions.contributes.providers ?? [],
          ).some(
            (processor) =>
              input.processorIds.has(processor.processorId) &&
              !covered.has(processor.processorId),
          )
            ? [plugin.pluginJson.id]
            : [],
        )
    const actor = { personId: input.personId, role: "admin" } as const
    const occurredAt = nowIso()
    for (const pluginId of active)
      yield* lifecycle.value.setEnabled({
        pluginId,
        actor,
        reason: "The Space's agent uses this harness.",
        occurredAt,
        space: input.space,
        enabled: true,
      })
    if (dormant.length > 0) {
      yield* lifecycle.value.startDownloads({
        pluginIds: dormant,
        actor,
        occurredAt,
      })
      yield* lifecycle.value.startDownloads({
        pluginIds: dormant,
        actor,
        occurredAt,
        space: input.space,
      })
    }
  })
}

export function ensureAgentHarnessModelGraphs(input: {
  readonly personId: string
  readonly processorIds: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    if (input.processorIds.size === 0) return
    const refresh = yield* Effect.serviceOption(OuterModelGraphRefreshService)
    if (Option.isNone(refresh)) return
    const sources = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )
    const pluginIds = new Set(harnessPluginIds(sources, input.processorIds))
    const holders = sources.filter(
      (source) =>
        pluginIds.has(source.pluginId) &&
        sourceProviderCapabilities(source, "model_graph_provider").length > 0,
    )
    if (holders.length === 0) return
    yield* Effect.forEach(
      holders,
      (source) =>
        refresh.value.ensureSourceCurrent({
          source,
          personId: input.personId,
          scope: { scope: "user", personId: input.personId },
        }),
      { discard: true },
    )
    yield* publishSpaceProjectionChange({
      personId: input.personId,
      scope: "user",
      projection: "account",
      source: "model-graph",
      reason: "model_graph_refreshed",
      areas: ["capabilities"],
    })
    yield* wakeWaitingAttempts(["model"])
  })
}

const withoutHarnesses = (
  agent: AccountAgent,
  removed: ReadonlySet<string>,
): AccountAgent => {
  const kept: Types.Mutable<AccountAgent> = {
    ...agent,
    harnesses: agent.harnesses.filter(
      (harness) => !removed.has(harness.processorId),
    ),
  }
  if (kept.default !== undefined && removed.has(kept.default.processorId))
    delete kept.default
  if (kept.permission !== undefined && removed.has(kept.permission.processorId))
    delete kept.permission
  return kept
}

export function removeUninstalledHarnesses(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    if (Option.isNone(distribution)) return false
    const removed = new Set(
      distribution.value.plugins
        .filter((plugin) => plugin.pluginJson.id === input.pluginId)
        .flatMap((plugin) =>
          setupProcessorCapabilities(
            plugin.contributions.contributes.providers ?? [],
          ).map((processor) => processor.processorId),
        ),
    )
    if (removed.size === 0) return false
    const agents = (yield* accountSettingsForPerson(input.personId))?.agents
    if (
      !Object.values(agents ?? {}).some((agent) =>
        agent.harnesses.some((harness) => removed.has(harness.processorId)),
      )
    )
      return false
    yield* updateAccountSettings({
      personId: input.personId,
      change: (settings) => ({
        ...settings,
        agents: Object.fromEntries(
          Object.entries(settings.agents ?? {}).map(([agentId, agent]) => [
            agentId,
            withoutHarnesses(agent, removed),
          ]),
        ),
      }),
    })
    return true
  })
}

export function disableUnusedHarnesses(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly enabledPlugins: ReadonlyArray<string>
  readonly keep: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const lifecycle = yield* Effect.serviceOption(ProductPluginLifecycleService)
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    if (Option.isNone(lifecycle) || Option.isNone(distribution)) return
    const enabled = new Set(input.enabledPlugins)
    const unused = distribution.value.plugins.flatMap((plugin) => {
      const processors = setupProcessorCapabilities(
        plugin.contributions.contributes.providers ?? [],
      )
      return enabled.has(plugin.pluginJson.id) &&
        processors.length > 0 &&
        processors.every((processor) => !input.keep.has(processor.processorId))
        ? [plugin.pluginJson.id]
        : []
    })
    const occurredAt = nowIso()
    for (const pluginId of unused)
      yield* lifecycle.value.setEnabled({
        pluginId,
        actor: { personId: input.personId, role: "admin" },
        reason: "The Space's agent no longer uses this harness.",
        occurredAt,
        space: input.spaceSlug,
        enabled: false,
      })
  })
}
