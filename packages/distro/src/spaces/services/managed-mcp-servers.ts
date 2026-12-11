import {
  hasSecretRefs,
  resolvedPluginSettings,
} from "#outer/plugins/plugin-secret-settings"
import { sourceAppliesInSpace } from "#outer/plugins/plugin-scope"
import {
  type PlaceHandles,
  PlaceHandlesSchema,
} from "@outer/gate/contracts/place-server"
import { managedMcpConfigCacheKey } from "#outer/spaces/services/managed-mcp-identity-profile"
import {
  ManagedMcpServerTargetSchema,
  ManagedMcpServerToolSchema,
  ManagedMcpServerToolsFromSchema,
  type ManagedMcpServerToolsFrom,
} from "@outer/gate/contracts/mcp"
import {
  type PlaceFeature,
  PlaceFeatureSchema,
} from "@outer/gate/contracts/place"
import {
  GatewayJsonValueSchema,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  decodePluginToolServerTools,
  registerPluginToolServer,
} from "#outer/apps/plugin-tool-servers"
import {
  PluginArtifactHost,
  pluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { Deferred, Effect, Exit, Option, Schema, type Types } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type {
  GatewayPlaceMcpServer,
  GatewayMcpServerRecord,
} from "../../gateway/http/types.js"
import {
  type GatewayPluginArtifactRuntimeSource,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import {
  buildArtifactServiceContext,
  callProviderOperation,
} from "../../runtime/services/plugin-runtime/artifact-service-proxies.js"
import {
  SpaceCompositionCapabilitySchema,
  type SpaceProviderFacetDemand,
} from "../space-composition.js"
import {
  type ProjectionData,
  projectionSpaceId,
} from "#outer/spaces/services/space-projection-data"

const ManagedMcpServerMetadataSchema = Schema.Struct({
  serverId: Schema.String,
  name: Schema.String,
  transport: Schema.optional(
    Schema.Literals(["stdio", "streamable_http", "in_gateway"]),
  ),
  tools: Schema.optional(Schema.Array(Schema.Unknown)),
  url: Schema.optional(Schema.String),
  targets: Schema.optional(Schema.Array(ManagedMcpServerTargetSchema)),
  needs: Schema.optional(Schema.Array(PlaceFeatureSchema)),
  serves: Schema.optional(Schema.Literal("task")),
  describes: Schema.optional(Schema.Array(Schema.String)),
  wake: Schema.optional(Schema.String),
  handles: Schema.optional(PlaceHandlesSchema),
  screenLook: Schema.optional(Schema.Literal(true)),
  runsIn: Schema.optional(Schema.Literal("space-vms")),
  runs: Schema.optional(Schema.Literal("gateway")),
  toolsFrom: Schema.optional(ManagedMcpServerToolsFromSchema),
  hidden: Schema.optional(Schema.Boolean),
  locked: Schema.optional(Schema.Boolean),
})

const ManagedMcpServerResolvedConfigSchema = Schema.Struct({
  transport: Schema.optional(Schema.Literals(["stdio", "streamable_http"])),
  url: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  status: Schema.optional(Schema.Literals(["active", "disabled"])),
})

type ManagedMcpServerResolvedConfig = Schema.Schema.Type<
  typeof ManagedMcpServerResolvedConfigSchema
>

const MANAGED_MCP_CONFIG_CACHE_TTL_MS = 15_000
const FORBIDDEN_MANAGED_MCP_RUNTIME_ENV = new Set([
  "OUTER_RUNTIME_EXECUTABLE",
  "BUN_BE_BUN",
  "BUN_INSTALL",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "LD_LIBRARY_PATH",
  "LD_PRELOAD",
  "NODE",
  "NODE_OPTIONS",
  "NODE_PATH",
  "PATH",
])

const managedMcpConfigCache = new Map<
  string,
  {
    readonly createdAtMs: number
    readonly expiresAtMs: number
    readonly config: ManagedMcpServerResolvedConfig
  }
>()
let managedMcpConfigEpoch = 0

export function forgetManagedMcpConfigs() {
  managedMcpConfigEpoch += 1
  managedMcpConfigCache.clear()
}

const managedMcpConfigInflight = new Map<
  string,
  {
    readonly deferred: Deferred.Deferred<
      ManagedMcpServerResolvedConfig,
      unknown
    >
  }
>()

const SourceServiceMetadataSchema = Schema.Struct({
  providerId: Schema.optional(Schema.String),
  serviceId: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  resolvesConfig: Schema.optional(Schema.Boolean),
})
const decodeSourceServiceMetadata = Schema.decodeUnknownOption(
  SourceServiceMetadataSchema,
)
const emptyManagedMcpServerResolvedConfig = Schema.decodeUnknownSync(
  ManagedMcpServerResolvedConfigSchema,
  { onExcessProperty: "error" },
)({})

function managedMcpResolvedCommandIsForbidden(
  command: string | undefined,
): boolean {
  return Boolean(command?.trim())
}

const decodeManagedMcpServerTools = Schema.decodeUnknownOption(
  Schema.Array(ManagedMcpServerToolSchema),
)

export function placeMcpServerOf(input: {
  readonly managedPackageRoot: string
  readonly serverId: string
  readonly targets: ReadonlyArray<
    Schema.Schema.Type<typeof ManagedMcpServerTargetSchema>
  >
  readonly tools: ReadonlyArray<unknown> | undefined
  readonly needs: ReadonlyArray<PlaceFeature> | undefined
  readonly serves?: "task" | undefined
  readonly describes?: ReadonlyArray<string> | undefined
  readonly wake?: string | undefined
  readonly handles?: PlaceHandles | undefined
  readonly screenLook: true | undefined
  readonly runsIn: "space-vms" | undefined
  readonly gateway: true | undefined
  readonly toolsFrom: ManagedMcpServerToolsFrom | undefined
  readonly runtimePacks: ReadonlyArray<{
    readonly packId: string
    readonly entrypoint: string
  }>
  readonly args: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string>>
  readonly sourceVersion: string | undefined
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    if (!path.isAbsolute(input.managedPackageRoot))
      return yield* Effect.fail(
        new Error("A plugin MCP server's package root must be absolute."),
      )
    const forbidden = Object.keys(input.environment).filter((name) =>
      FORBIDDEN_MANAGED_MCP_RUNTIME_ENV.has(name),
    )
    if (forbidden.length > 0)
      return yield* Effect.fail(
        new Error(
          `MCP server ${input.serverId}'s configuration tries to replace its runtime through ${forbidden.join(", ")}.`,
        ),
      )
    const packageRoot = yield* fileSystem.realPath(input.managedPackageRoot)
    const targets = yield* Effect.forEach(input.targets, (target) =>
      Effect.gen(function* () {
        const entryHostPath = yield* fileSystem.realPath(
          path.resolve(packageRoot, target.compiledEntry),
        )
        const relative = path.relative(packageRoot, entryHostPath)
        if (
          relative === ".." ||
          relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative)
        )
          return yield* Effect.fail(
            new Error(
              `MCP server ${input.serverId}'s ${target.target} entry escapes its package.`,
            ),
          )
        return { target: target.target, entryHostPath }
      }),
    )
    const tools =
      input.tools === undefined
        ? undefined
        : Option.getOrUndefined(decodeManagedMcpServerTools(input.tools))
    const server: Types.Mutable<GatewayPlaceMcpServer> = {
      packageRootHostPath: packageRoot,
      targets,
      args: [...input.args],
      environment: { ...input.environment },
    }
    if (tools !== undefined) server.tools = tools
    if (input.needs !== undefined) server.needs = input.needs
    if (input.serves !== undefined) server.serves = input.serves
    if (input.describes !== undefined) server.describes = input.describes
    if (input.wake !== undefined) server.wake = input.wake
    if (input.handles !== undefined) server.handles = input.handles
    if (input.screenLook !== undefined) server.screenLook = input.screenLook
    if (input.runsIn !== undefined) server.runsIn = input.runsIn
    if (input.gateway !== undefined) server.gateway = input.gateway
    if (input.toolsFrom !== undefined) server.toolsFrom = input.toolsFrom
    if (input.runtimePacks.length > 0)
      server.runtimePacks = input.runtimePacks.map(
        ({ packId, entrypoint }) => ({ packId, entrypoint }),
      )
    if (input.sourceVersion !== undefined)
      server.sourceVersion = input.sourceVersion
    return server
  })
}

function resolveManagedMcpConfig(input: {
  readonly data: ProjectionData
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly serverId: string
  readonly spaceSlug?: string
}) {
  return Effect.gen(function* () {
    const context = yield* buildArtifactServiceContext({
      source: input.source,
      personId: input.data.personId,
      ...(input.spaceSlug
        ? { spaceId: projectionSpaceId(input.data, input.spaceSlug) }
        : {}),
    })
    const response = yield* callProviderOperation({
      source: input.source,
      scope: {
        scope: "user",
        personId: input.data.personId,
      },
      target: { kind: "managedMcp", providerId: input.serverId },
      operation: "resolveConfig",
      serviceInput: {
        serverId: input.serverId,
        ...(input.spaceSlug ? { spaceSlug: input.spaceSlug } : {}),
      },
      context,
    })
    if (!response.ok) {
      return yield* Effect.fail(new Error(response.error.message))
    }
    return Schema.decodeUnknownSync(ManagedMcpServerResolvedConfigSchema, {
      onExcessProperty: "error",
    })(response.result ?? {})
  })
}

function resolveManagedMcpConfigCached(input: {
  readonly data: ProjectionData
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly serverId: string
  readonly spaceSlug?: string
}) {
  return Effect.gen(function* () {
    const key = `${managedMcpConfigEpoch}:${yield* managedMcpConfigCacheKey({
      databasePath: process.env.OUTER_GATEWAY_SQLITE_PATH,
      personId: input.data.personId,
      source: input.source,
      serverId: input.serverId,
      spaceSlug: input.spaceSlug,
    })}`
    const now = Date.now()
    const cached = managedMcpConfigCache.get(key)
    if (cached && cached.expiresAtMs > now) {
      return cached.config
    }

    const inFlight = managedMcpConfigInflight.get(key)
    if (inFlight) {
      return yield* Deferred.await(inFlight.deferred)
    }

    const deferred = yield* Deferred.make<
      ManagedMcpServerResolvedConfig,
      unknown
    >()
    managedMcpConfigInflight.set(key, { deferred })
    const exit = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const exit = yield* Effect.exit(resolveManagedMcpConfig(input))
        if (managedMcpConfigInflight.get(key)?.deferred === deferred) {
          managedMcpConfigInflight.delete(key)
        }
        if (Exit.isSuccess(exit)) {
          const createdAtMs = Date.now()
          for (const [kept, entry] of managedMcpConfigCache)
            if (entry.expiresAtMs <= createdAtMs)
              managedMcpConfigCache.delete(kept)
          managedMcpConfigCache.set(key, {
            createdAtMs,
            expiresAtMs: createdAtMs + MANAGED_MCP_CONFIG_CACHE_TTL_MS,
            config: exit.value,
          })
        }
        yield* Deferred.done(deferred, exit)
        return exit
      }),
    )
    if (Exit.isSuccess(exit)) return exit.value
    return yield* Effect.failCause(exit.cause)
  })
}

function sourceServiceId(
  service: GatewayPluginArtifactRuntimeSource["providers"][number],
): string | null {
  const decoded = decodeSourceServiceMetadata(service)
  if (Option.isNone(decoded)) return null
  const value =
    decoded.value.providerId ?? decoded.value.serviceId ?? decoded.value.id
  return value?.trim() ? value.trim() : null
}

function metadataString(value: GatewayUnknownValue): string | null {
  const decoded = Schema.decodeUnknownOption(Schema.String)(value)
  return Option.isSome(decoded) && decoded.value.trim()
    ? decoded.value.trim()
    : null
}

function serviceResolvesConfig(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly serviceId: string
}): boolean {
  return input.source.providers.some(
    (service) =>
      sourceServiceId(service) === input.serviceId &&
      Option.match(decodeSourceServiceMetadata(service), {
        onNone: () => false,
        onSome: (metadata) => metadata.resolvesConfig === true,
      }),
  )
}

function serviceDisplayName(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly serviceId: string
}): string {
  for (const service of input.source.providers) {
    const metadata = decodeSourceServiceMetadata(service)
    if (sourceServiceId(service) !== input.serviceId) continue
    return Option.isSome(metadata)
      ? (metadataString(metadata.value.displayName) ?? input.serviceId)
      : input.serviceId
  }
  return input.serviceId
}

function pluginDisplayName(data: ProjectionData, pluginId: string) {
  const planPlugin = data.plan.pluginModules.find(
    (plugin) => plugin.pluginId === pluginId,
  )
  if (!planPlugin) return pluginId
  return (
    metadataString(planPlugin.displayName) ??
    metadataString(planPlugin.pluginJson?.displayName) ??
    pluginId
  )
}

function sourceForDemand(input: {
  readonly data: ProjectionData
  readonly demand: SpaceProviderFacetDemand
}): GatewayPluginArtifactRuntimeSource | null {
  const source = input.data.activePluginRuntimeSources.find((candidate) => {
    if (input.demand.pluginId && candidate.pluginId !== input.demand.pluginId) {
      return false
    }
    if (
      input.demand.artifactFingerprint &&
      candidate.artifactFingerprint !== input.demand.artifactFingerprint
    ) {
      return false
    }
    return candidate.providers.some(
      (service) => sourceServiceId(service) === input.demand.providerId,
    )
  })
  return source?.artifactRoot ? source : null
}

function pluginSettingsTarget(pluginId: string) {
  return {
    page: "settings",
    section: "plugins",
    itemKind: "plugin",
    itemId: pluginId,
  }
}

function personOf(data: ProjectionData) {
  return data.ownerPrincipal.kind === "context_identity"
    ? data.ownerPrincipal.contextIdentityId
    : null
}

function accountPinSpaceId(input: {
  readonly data: ProjectionData
  readonly source: GatewayPluginArtifactRuntimeSource
}) {
  const person = personOf(input.data)
  return (
    input.source.pinnedIn?.find(
      (place) => place.account && person !== null && place.person === person,
    )?.spaceId ?? null
  )
}

function pinCustodySpaceId(input: {
  readonly data: ProjectionData
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly spaceId: string | null
}) {
  const spacePlace = input.source.pinnedIn?.find(
    (place) =>
      !place.account &&
      (input.spaceId === null
        ? input.data.userSpaces.some((space) => space.id === place.spaceId)
        : place.spaceId === input.spaceId),
  )
  const accountSpaceId = accountPinSpaceId(input)
  return input.spaceId === null
    ? (accountSpaceId ?? spacePlace?.spaceId ?? null)
    : (spacePlace?.spaceId ?? accountSpaceId)
}

function managedMcpServerRecordsForDemands(input: {
  readonly data: ProjectionData
  readonly demands: ReadonlyArray<SpaceProviderFacetDemand>
}) {
  if (input.demands.length === 0) return Effect.succeed([])

  return Effect.gen(function* () {
    const records: GatewayMcpServerRecord[] = []
    for (const demand of input.demands) {
      if (demand.facetType !== "managed_mcp_server") continue
      const source = sourceForDemand({ data: input.data, demand })
      if (!source) continue
      const managedPackageRoot = source.artifactRoot
      if (!managedPackageRoot) continue
      const pluginName = pluginDisplayName(input.data, source.pluginId)
      const ownerServiceName = serviceDisplayName({
        source,
        serviceId: demand.providerId,
      })

      const decoded = Schema.decodeUnknownOption(
        ManagedMcpServerMetadataSchema,
      )(demand.facet)
      if (decoded._tag === "None") continue
      const serverId = decoded.value.serverId.trim().toLowerCase()

      const resolveInput = {
        data: input.data,
        source,
        serverId,
        spaceSlug:
          demand.spaceSlug && demand.spaceSlug !== "__user__"
            ? demand.spaceSlug
            : undefined,
      }
      if (decoded.value.transport === "in_gateway") {
        const tools = decodePluginToolServerTools(decoded.value.tools ?? [])
        if (Option.isNone(tools)) continue
        const spaceId =
          resolveInput.spaceSlug === undefined
            ? null
            : (input.data.userSpaces.find(
                (space) => space.slug === resolveInput.spaceSlug,
              )?.id ?? null)
        const person = personOf(input.data)
        const pinned =
          source.pinnedIn?.find(
            (candidate) =>
              candidate.spaceId === spaceId && candidate.options !== null,
          ) ??
          source.pinnedIn?.find(
            (candidate) =>
              candidate.account &&
              person !== null &&
              candidate.person === person &&
              candidate.options !== null,
          )
        const options =
          pinned === undefined || pinned.options === null
            ? {}
            : hasSecretRefs(pinned.options)
              ? yield* resolvedPluginSettings({
                  pluginId: source.pluginId,
                  spaceId: pinned.spaceId,
                  settings: pinned.options,
                })
              : pinned.options
        const host = yield* PluginArtifactHost
        const scopeKey = pluginArtifactScopeKey({
          scope: "user",
          personId: input.data.personId,
        })
        const url = yield* registerPluginToolServer(
          `${input.data.personId}|${source.pluginKey ?? source.pluginId}|${source.artifactFingerprint ?? ""}|${spaceId ?? ""}`,
          {
            name: decoded.value.name,
            tools: tools.value,
            call: ({ tool, args }) =>
              host
                .callTool({
                  source,
                  scopeKey,
                  toolId: tool,
                  input: args,
                  context: { options },
                })
                .pipe(
                  Effect.flatMap((response) =>
                    response.ok
                      ? Effect.succeed(
                          Option.getOrElse(
                            Schema.decodeUnknownOption(GatewayJsonValueSchema)(
                              response.result ?? null,
                            ),
                            () => null,
                          ),
                        )
                      : Effect.fail(new Error(response.error.message)),
                  ),
                ),
          },
          {
            root: source.artifactRoot,
            pluginKey: source.pluginKey ?? source.pluginId,
            spaceIds:
              resolveInput.spaceSlug === undefined
                ? (source.pinnedIn
                    ?.filter(
                      (pinned) =>
                        !pinned.account &&
                        input.data.userSpaces.some(
                          (space) => space.id === pinned.spaceId,
                        ),
                    )
                    .map((pinned) => pinned.spaceId) ?? [])
                : spaceId === null
                  ? []
                  : [spaceId],
            accountSpaceId: accountPinSpaceId({ data: input.data, source }),
          },
        )
        if (url === null) continue
        records.push({
          id: `managed:${source.pluginId}:${serverId}`,
          personId: input.data.personId,
          serverId,
          displayName: decoded.value.name,
          source: "plugin",
          ownerPluginId: source.pluginId,
          ownerPluginName: pluginName,
          ownerServiceId: demand.providerId,
          ownerServiceName,
          settingsTarget: pluginSettingsTarget(source.pluginId),
          transportKind: "in_gateway",
          url,
          command: null,
          args: [],
          env: {},
          enabled: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
        continue
      }
      const resolved = serviceResolvesConfig({
        source,
        serviceId: demand.providerId,
      })
        ? yield* resolveManagedMcpConfigCached(resolveInput).pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                `Managed MCP server ${serverId} of plugin ${source.pluginId} could not resolve its configuration, so it starts without it: ${cause instanceof Error ? cause.message : String(cause)}`,
              ).pipe(Effect.as(emptyManagedMcpServerResolvedConfig)),
            ),
          )
        : emptyManagedMcpServerResolvedConfig
      if (resolved === null) continue

      const transport =
        resolved.transport ??
        (decoded.value.transport === "streamable_http"
          ? "streamable_http"
          : "stdio")
      const url = resolved.url?.trim() || decoded.value.url?.trim() || null
      const targets = decoded.value.targets ?? []
      if (transport === "streamable_http" && !url) continue
      if (transport === "stdio" && targets.length === 0) continue
      if (managedMcpResolvedCommandIsForbidden(resolved.command)) {
        yield* Effect.logWarning(
          `Managed MCP server ${serverId} was refused because its provider attempted command authority.`,
        )
        continue
      }
      const placeServer =
        transport === "stdio"
          ? yield* placeMcpServerOf({
              managedPackageRoot,
              serverId,
              targets,
              tools: decoded.value.tools,
              needs: decoded.value.needs,
              serves: decoded.value.serves,
              describes: decoded.value.describes,
              wake: decoded.value.wake,
              handles: decoded.value.handles,
              screenLook: decoded.value.screenLook,
              runsIn: decoded.value.runsIn,
              gateway: decoded.value.runs === "gateway" ? true : undefined,
              toolsFrom: decoded.value.toolsFrom,
              runtimePacks: source.runtimePacks ?? [],
              args: resolved.args ?? [],
              environment: resolved.env ?? {},
              sourceVersion: source.artifactFingerprint ?? undefined,
            }).pipe(
              Effect.map(Option.some),
              Effect.catch((cause) =>
                Effect.logWarning(
                  `Managed MCP server ${serverId} was refused before it was offered: ${String(cause)}`,
                ).pipe(Effect.as(Option.none<GatewayPlaceMcpServer>())),
              ),
            )
          : Option.none<GatewayPlaceMcpServer>()
      if (transport === "stdio" && Option.isNone(placeServer)) continue
      const urlField = url ? { url } : undefined
      const custodySpaceId =
        transport === "streamable_http"
          ? pinCustodySpaceId({
              data: input.data,
              source,
              spaceId:
                resolveInput.spaceSlug === undefined
                  ? null
                  : (input.data.userSpaces.find(
                      (space) => space.slug === resolveInput.spaceSlug,
                    )?.id ?? null),
            })
          : null
      const custodyField =
        custodySpaceId === null ? undefined : { custodySpaceId }
      const placeField = Option.isSome(placeServer)
        ? { place: placeServer.value }
        : undefined
      const hiddenField =
        decoded.value.hidden === undefined
          ? undefined
          : { hidden: decoded.value.hidden }
      const lockedField =
        decoded.value.locked === undefined
          ? undefined
          : { locked: decoded.value.locked }
      records.push({
        id: `managed:${source.pluginId}:${serverId}`,
        personId: input.data.personId,
        serverId,
        displayName: decoded.value.name,
        source: "plugin",
        ownerPluginId: source.pluginId,
        ownerPluginName: pluginName,
        ownerServiceId: demand.providerId,
        ownerServiceName,
        settingsTarget: pluginSettingsTarget(source.pluginId),
        transportKind:
          transport === "streamable_http" ? "streamable_http" : "process",
        ...urlField,
        ...custodyField,
        command: null,
        args: [],
        env: {},
        ...placeField,
        enabled: resolved.status !== "disabled",
        ...hiddenField,
        ...lockedField,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
    }
    return records
  })
}

export function managedMcpServerRecordsForSpace(input: {
  readonly data: ProjectionData
  readonly demands: ReadonlyArray<SpaceProviderFacetDemand>
}) {
  return managedMcpServerRecordsForDemands(input)
}

export function managedMcpServerDemandsForUser(input: {
  readonly data: ProjectionData
  readonly spaceSlug?: string
}): ReadonlyArray<SpaceProviderFacetDemand> {
  const demands: SpaceProviderFacetDemand[] = []
  const spaceId =
    input.spaceSlug === undefined
      ? null
      : (input.data.userSpaces.find((space) => space.slug === input.spaceSlug)
          ?.id ?? null)
  const person = personOf(input.data)
  for (const source of input.data.activePluginRuntimeSources) {
    if (
      input.spaceSlug !== undefined &&
      !sourceAppliesInSpace(source, { spaceId, person })
    )
      continue
    for (const provide of sourceProviderCapabilities(
      source,
      "managed_mcp_server",
    )) {
      const facet = Schema.decodeUnknownOption(
        SpaceCompositionCapabilitySchema,
      )(provide)
      if (Option.isNone(facet)) continue
      const serviceId =
        metadataString(provide.providerId) ?? metadataString(provide.serviceId)
      const serverId =
        metadataString(provide.serverId) ?? metadataString(provide.id)
      if (!serviceId || !serverId) continue
      demands.push({
        personId: input.data.personId,
        spaceSlug: input.spaceSlug ?? "__user__",
        providerId: serviceId,
        serviceId,
        pluginId: source.pluginId,
        ...(source.artifactFingerprint
          ? { artifactFingerprint: source.artifactFingerprint }
          : {}),
        facetType: "managed_mcp_server",
        facetId: serverId,
        lifecycleScope: "user",
        settingsHash: "settings:global",
        facet: facet.value,
      })
    }
  }
  return demands
}

export function managedMcpServerRecordsForUser(input: {
  readonly data: ProjectionData
  readonly spaceSlug?: string
}) {
  return managedMcpServerRecordsForDemands({
    data: input.data,
    demands: managedMcpServerDemandsForUser(input),
  })
}
