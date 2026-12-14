import { pluginServerClaims } from "#outer/mcp/plugin-server-claims"
import { metadataString } from "#outer/plugins/runtime-source-schema"
import {
  EMPTY_SPACE_CALLABLE_ADMISSION_POLICY,
  type SpaceCallableAdmissionPolicy,
  type CallableSourceRef,
  type CallableSourceMetadata,
} from "@outer/gate/contracts/callable-admission"
import type { GatewayMcpServerRecord } from "#outer/gateway/http/types"
import { Effect } from "effect"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import { publishedCallablesForDynamicToolSource } from "#outer/apps/dynamic-tool-callables"
import {
  administrativePreparedPluginSourceInventory,
  pluginScopeForSpace,
  type UnavailablePreparedPluginSource,
} from "#outer/plugins/plugin-sources"
import { captureSpaceCallableInventory } from "#outer/spaces/callable-inventory"
import {
  projectAdministrativeCallableInventory,
  type AdministrativeCallableAdvertisement,
  type AdministrativeCallableSource,
} from "#outer/spaces/administrative-callable-inventory"
import { advertisePublishedCallable } from "#outer/spaces/published-callable-admission"
import {
  type ProjectionData,
  projectionSpaceId,
} from "#outer/spaces/services/space-projection-data"
import {
  canonicalProcessorSourceArtifactFingerprint,
  listProcessorsInSources,
} from "#outer/task/invocation/runtime/processor-discovery"

function administrativePreparedCallableSources(input: {
  readonly inventory: {
    readonly sources: ReadonlyArray<CallableSourceRef>
    readonly sourceMetadata: ReadonlyMap<string, CallableSourceMetadata>
  }
  readonly unavailable?: ReadonlyArray<UnavailablePreparedPluginSource>
  readonly activePackages: ReadonlySet<string>
  readonly processors: ReadonlyArray<{
    readonly processorId: string
    readonly pluginId: string
    readonly available?: boolean
  }>
  readonly policy: SpaceCallableAdmissionPolicy
}) {
  return Effect.gen(function* () {
    const sources = yield* Effect.forEach(input.inventory.sources, (source) => {
      const metadata = input.inventory.sourceMetadata.get(
        `${source.group}:${source.sourceId}`,
      )
      if (!metadata)
        return Effect.fail(
          new Error(
            `Prepared callable source ${source.group}:${source.sourceId} has no captured metadata.`,
          ),
        )
      const projected: AdministrativeCallableSource = {
        source,
        metadata,
        advertised: true,
        availability:
          source.group === "program_runtime" ||
          (metadata.packageId !== null &&
            input.activePackages.has(metadata.packageId) &&
            (metadata.processorId === null ||
              input.processors.find(
                (processor) => processor.processorId === metadata.processorId,
              )?.available !== false))
            ? "available"
            : "disabled",
      }
      return Effect.succeed(projected)
    })
    for (const processor of input.processors) {
      if (
        sources.some(
          (entry) =>
            entry.source.group === "processor_native" &&
            entry.source.sourceId === processor.processorId,
        )
      )
        continue
      const retained = input.policy.seededSources.find(
        (seed) =>
          seed.group === "processor_native" &&
          seed.sourceId === processor.processorId,
      )
      const metadata = input.inventory.sourceMetadata.get(
        `processor_authored:${processor.processorId}`,
      )
      if (!metadata)
        return yield* Effect.fail(
          new Error(
            `Prepared Processor ${processor.processorId} has no captured metadata.`,
          ),
        )
      sources.push({
        source: {
          group: "processor_native",
          sourceId: processor.processorId,
          revision: retained?.revision ?? "unadvertised",
        },
        metadata: { ...metadata, nativeManifestDigest: null },
        advertised: false,
        availability:
          input.activePackages.has(processor.pluginId) &&
          processor.available !== false
            ? "unavailable"
            : "disabled",
      })
    }
    for (const unavailable of new Map(
      (input.unavailable ?? []).map((entry) => [entry.pluginId, entry]),
    ).values()) {
      const retained = input.policy.seededSources.filter(
        (seed) =>
          seed.metadata?.packageId === unavailable.pluginId ||
          (seed.group === "package" && seed.sourceId === unavailable.pluginId),
      )
      const packageSeed = retained.find((seed) => seed.group === "package")
      sources.push({
        source: {
          group: "package",
          sourceId: unavailable.pluginId,
          revision: packageSeed?.revision ?? "unadvertised",
        },
        metadata: {
          displayName: unavailable.displayName,
          version: unavailable.version,
          packageId: unavailable.pluginId,
          processorId: null,
          nativeManifestDigest: null,
        },
        advertised: false,
        availability: "unavailable",
      })
      for (const seed of retained) {
        if (seed.group === "package" || !seed.metadata) continue
        sources.push({
          source: {
            group: seed.group,
            sourceId: seed.sourceId,
            revision: seed.revision,
          },
          metadata: { ...seed.metadata, nativeManifestDigest: null },
          advertised: false,
          availability: "unavailable",
        })
      }
    }
    return sources
  })
}

export function administrativeCallableInventoryForSpace(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
  readonly policy?: SpaceCallableAdmissionPolicy
  readonly mcpServers: ReadonlyArray<
    GatewayMcpServerRecord & { readonly enabled: boolean }
  >
  readonly codeMode: boolean
}) {
  return Effect.gen(function* () {
    const { data, spaceSlug } = input
    const personId = data.personId
    const spaceId = projectionSpaceId(data, spaceSlug)
    const scope = yield* pluginScopeForSpace({ personId, spaceId })
    const preparedSources = yield* administrativePreparedPluginSourceInventory({
      personId,
      scope,
    })
    const pluginRuntimeSources = preparedSources.sources
    const processors = yield* listProcessorsInSources({
      sources: pluginRuntimeSources,
    })
    const unavailable = [...preparedSources.unavailable]
    const processorAvailability = new Map(
      processors.map((processor) => [
        processor.processorId,
        processor.source.providers.some(
          (provider) =>
            (metadataString(provider.providerId) ??
              metadataString(provider.id)) === processor.serviceId &&
            provider.enabled !== false,
        ),
      ]),
    )
    const policy = input.policy ?? EMPTY_SPACE_CALLABLE_ADMISSION_POLICY
    const captured = yield* captureSpaceCallableInventory({
      runtimeContext: {
        key: { personId },
        space: { space: { slug: spaceSlug } },
        pluginRuntimeSources,
        processors,
      },
      policy,
      publishedCallables: [],
    })
    const activePackages = new Set(
      data.activePluginRuntimeSources.map((source) => source.pluginId),
    )
    const packageRevisions = new Map(
      pluginRuntimeSources.flatMap((source) =>
        source.artifactFingerprint
          ? [
              [
                source.pluginId,
                canonicalProcessorSourceArtifactFingerprint(
                  source.artifactFingerprint,
                ),
              ] as const,
            ]
          : [],
      ),
    )
    const sources = yield* administrativePreparedCallableSources({
      inventory: captured,
      unavailable,
      activePackages,
      processors: processors.map((processor) => ({
        ...processor,
        available: processorAvailability.get(processor.processorId) === true,
      })),
      policy,
    })
    const advertised: Array<AdministrativeCallableAdvertisement> =
      captured.advertised.map((callable) => ({
        callable,
        name: null,
        description: null,
        available: true,
        blockers: [],
      }))
    const pins =
      data.spaceRules.find((entry) => entry.spaceSlug === spaceSlug)?.file
        .plugins ?? []
    const servers = pluginServerClaims(pluginRuntimeSources, spaceId, pins)
    const mcp = yield* OuterMcpRuntime
    const statuses = yield* mcp.listStatuses({ personId, spaceId })
    for (const server of input.mcpServers) {
      const status = statuses.find(
        (candidate) => candidate.serverId === server.serverId,
      )
      const retained = policy.seededSources.find(
        (seed) => seed.group === "mcp" && seed.sourceId === server.serverId,
      )
      const revision =
        status?.sourceRevision ?? retained?.revision ?? "unadvertised"
      const plugin = server.ownerPluginId
      const allowed =
        server.enabled &&
        (plugin === undefined ||
          (activePackages.has(plugin) &&
            servers.get(server.serverId.toLowerCase()) === plugin))
      const available = allowed && status?.state === "ready"
      sources.push({
        source: { group: "mcp", sourceId: server.serverId, revision },
        advertised: available,
        availability: !allowed
          ? "disabled"
          : available
            ? "available"
            : "disconnected",
        metadata: {
          displayName: server.displayName,
          version: status?.sourceVersion ?? retained?.metadata?.version ?? null,
          packageId: plugin ?? null,
          processorId: null,
          nativeManifestDigest: null,
        },
      })
      if (!allowed) continue
      for (const callable of publishedCallablesForDynamicToolSource({
        personId,
        spaceSlug,
        sourceKind: "mcp_server",
        sourceId: server.serverId,
        providerId: server.serverId,
        sourceName: server.displayName,
        sourceRevision: revision,
        ...(status?.sourceVersion
          ? { sourceVersion: status.sourceVersion }
          : {}),
        tools: status?.capabilities.tools ?? [],
      }))
        advertised.push({
          callable: yield* advertisePublishedCallable({
            callable,
            personId,
            spaceSlug,
            packageRevisions,
          }),
          name: callable.name,
          description: callable.description,
          available,
          blockers: [],
        })
    }
    const apps = yield* OuterAppToolProviderRegistry
    const appSources = apps.listAdministrativeCallables
      ? yield* apps.listAdministrativeCallables({ personId, spaceSlug })
      : []
    for (const app of appSources) {
      const callables = app.tools.flatMap((tool) =>
        tool.callable ? [{ ...tool, callable: tool.callable }] : [],
      )
      const revision =
        app.sourceRevision ??
        callables[0]?.callable.protocol.version ??
        "unadvertised"
      sources.push({
        source: {
          group: "app",
          sourceId: app.sourceId,
          revision,
        },
        advertised: true,
        availability: app.available ? "available" : "disabled",
        metadata: {
          displayName: app.sourceName,
          version: app.sourceVersion ?? null,
          packageId: null,
          processorId: null,
          nativeManifestDigest: null,
        },
      })
      for (const tool of callables)
        advertised.push({
          callable: yield* advertisePublishedCallable({
            callable: tool.callable,
            personId,
            spaceSlug,
            packageRevisions,
          }),
          name: tool.name,
          description: tool.callable.description,
          available: app.available,
          blockers: tool.attemptContextRequired
            ? ["attempt_context_required"]
            : [],
        })
    }
    return yield* projectAdministrativeCallableInventory({
      personId,
      spaceSlug,
      policy,
      codeMode: input.codeMode,
      sources,
      advertised,
      processors: processors.map((processor) => ({
        processorId: processor.processorId,
        displayName: processor.processorId,
        revision: packageRevisions.get(processor.pluginId) ?? null,
        available:
          activePackages.has(processor.pluginId) &&
          processorAvailability.get(processor.processorId) === true &&
          captured.nativeByProcessor.has(processor.processorId),
        nativeManifestDigest:
          captured.nativeByProcessor.get(processor.processorId)?.manifest
            .digest ?? null,
      })),
    })
  })
}
