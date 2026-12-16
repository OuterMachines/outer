import { createHash } from "node:crypto"
import { managedMcpServerDenial } from "@outer/gate/contracts/managed-policy"
import { personRef } from "@outer/gate/contracts/context-identity"
import { publishedCallablesForDynamicToolSource } from "#outer/apps/dynamic-tool-callables"
import type {
  McpServerConfig,
  McpToolsChangedListener,
  McpToolsOfferedListener,
} from "#outer/apps/mcp-runtime"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { mcpServerResponse } from "#outer/gateway/http/projections"
import { type GatewayMcpServerRecord } from "#outer/gateway/http/types"
import { OuterMcpRepository } from "#outer/mcp/repository"
import { openNamedSecret } from "#outer/passwords/vault-service"
import { passwordSiteMatches } from "@outer/gate/contracts/passwords"
import { spacePluginAccountBearer } from "#outer/plugins/plugin-accounts"
import { accountSignIns } from "#outer/plugins/account-changes"
import { nowIso } from "#outer/shared/time"
import { reconcileDynamicCallableSnapshots } from "#outer/spaces/dynamic-callable-admission"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  OuterSpacesRepository,
  SpaceOwnerOperationError,
} from "#outer/spaces/repository"
import {
  managedMcpServerDemandsForUser,
  managedMcpServerRecordsForUser,
} from "#outer/spaces/services/managed-mcp-servers"
import {
  ActiveGatewayPluginRuntimeSourcesRevisionService,
  currentActiveGatewayPluginRuntimeSourcesRevision,
  pluginRuntimeSourceRevisionFromRuntimeInventoryRevision,
} from "#outer/plugins/source-revision"
import { managedPolicyRevision } from "#outer/managed-policy/policy-revision"
import { spaceProjectionRevision } from "#outer/spaces/services/space-projection-cache"
import { buildProjectionData } from "#outer/spaces/services/space-projection-data"
import { mcpServersForSpace } from "#outer/spaces/services/space-projection-loaders"
import {
  managedMcpServerDemandsForSpace,
  mcpServerEnabledForSpace,
} from "#outer/spaces/services/space-projection/mcp"
import {
  GatewayEventBus,
  type GatewayEventBusApi,
  type McpServerCapabilities,
  McpServerCapabilitiesSchema,
  type McpServerSummary,
  UsersAuthService,
} from "@outer/gate"
import { SpaceCallableReconciliationResultSchema } from "@outer/gate/contracts/callable-admission"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Option,
  Redacted,
  Schema,
  type Types,
} from "effect"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  spaceRulesIdentityOf,
  type SpaceRulesView,
} from "#outer/spaces/space-rules-read"
import { createRuntimeEvent } from "#outer/runtime/events"
import { mcpListingReached } from "#outer/apps/services/mcp-listing-progress"
import { mcpToolsRevision } from "#outer/runtime/services/mcp-run-preflight"

const RuntimeMcpServerStatusSchema = Schema.Struct({
  callableAdmission: Schema.optional(SpaceCallableReconciliationResultSchema),
  sourceRevision: Schema.optional(Schema.String),
  sourceVersion: Schema.optional(Schema.String),
  serverId: Schema.String,
  serverName: Schema.String,
  state: Schema.Literals(["connecting", "ready", "error", "closed"]),
  error: Schema.optional(Schema.String),
  authUrl: Schema.optional(Schema.String),
  capabilities: McpServerCapabilitiesSchema,
})

type RuntimeMcpServerStatus = Schema.Schema.Type<
  typeof RuntimeMcpServerStatusSchema
>

export function emptyMcpServerCapabilities(): McpServerCapabilities {
  return {
    tools: [],
    resources: [],
    prompts: [],
  }
}

type NamedSecret =
  | { readonly kind: "held"; readonly value: string }
  | { readonly kind: "other_site" }
  | { readonly kind: "not_held" }

function namedSecretValue(input: {
  readonly server: GatewayMcpServerRecord
  readonly name: string
  readonly what: string
}): Effect.Effect<NamedSecret> {
  const spaceId = input.server.custodySpaceId
  if (spaceId === undefined)
    return Effect.logWarning(
      `An MCP server's ${input.what} names a token, but the server belongs to no Space here; it goes without it.`,
      { serverId: input.server.serverId, secret: input.name },
    ).pipe(Effect.as({ kind: "not_held" as const }))
  const host = URL.parse(input.server.url ?? "")
  return openNamedSecret({
    spaceId,
    name: input.name,
    use: (entry, secret) =>
      Effect.succeed<NamedSecret>(
        host === null || !passwordSiteMatches(host.hostname, entry.site)
          ? { kind: "other_site" }
          : { kind: "held", value: Redacted.value(secret) },
      ),
  }).pipe(
    Effect.tap((found) =>
      found.kind === "other_site"
        ? Effect.logWarning(
            `An MCP server's ${input.what} names a token saved for another site; it goes without it.`,
            { serverId: input.server.serverId, secret: input.name },
          )
        : Effect.void,
    ),
    Effect.catchTag("PasswordRefused", (refusal) =>
      Effect.logWarning(
        `An MCP server's ${input.what} names a token the Passwords vault could not open; it goes without it.`,
        {
          serverId: input.server.serverId,
          secret: input.name,
          reason: refusal.message,
        },
      ).pipe(Effect.as({ kind: "not_held" as const })),
    ),
  )
}

type HeldSecretHeaders = {
  readonly headers: Readonly<Record<string, string>>
  readonly missing: ReadonlyArray<string>
}

type HeldMcpRuntimeConfig = {
  readonly config: McpServerConfig
  readonly missingSecrets: ReadonlyArray<string>
}

function accountHeaderValues(server: GatewayMcpServerRecord, pluginId: string) {
  return Effect.gen(function* () {
    const spaceId = server.custodySpaceId
    const bearer =
      spaceId === undefined
        ? null
        : yield* spacePluginAccountBearer({
            spaceId,
            pluginId,
            name: server.displayName,
            ...(server.accountScopes === undefined
              ? {}
              : { scopes: server.accountScopes }),
          })
    if (bearer !== null && bearer.kind === "granted")
      return Option.some<Readonly<Record<string, string>>>({
        authorization: bearer.authorization,
      })
    yield* Effect.logWarning(
      "An MCP server signs in with its Space's account of its plugin, and the Space has none; it is not connected.",
      {
        serverId: server.serverId,
        pluginId,
        reason: bearer?.message ?? null,
      },
    )
    return Option.none<Readonly<Record<string, string>>>()
  })
}

function secretHeaderValues(server: GatewayMcpServerRecord) {
  return Effect.gen(function* () {
    if (server.accountPluginId !== undefined)
      return Option.map(
        yield* accountHeaderValues(server, server.accountPluginId),
        (headers): HeldSecretHeaders => ({ headers, missing: [] }),
      )
    const headers: Record<string, string> = {}
    const missing: Array<string> = []
    for (const entry of server.secretHeaders ?? []) {
      const found = yield* namedSecretValue({
        server,
        name: entry.secret,
        what: "header",
      })
      if (found.kind === "not_held") missing.push(entry.secret)
      if (found.kind === "held")
        headers[entry.header] = `${entry.prefix}${found.value}`
    }
    return Option.some<HeldSecretHeaders>({ headers, missing })
  })
}

function presetOAuthClient(server: GatewayMcpServerRecord) {
  return Effect.gen(function* () {
    const client = server.oauthClient
    if (client === undefined) return undefined
    if (client.clientSecret === undefined) return { clientId: client.clientId }
    const secret = yield* namedSecretValue({
      server,
      name: client.clientSecret,
      what: "OAuth client secret",
    })
    return secret.kind === "held"
      ? { clientId: client.clientId, clientSecret: secret.value }
      : { clientId: client.clientId }
  })
}

export function runsInPlace(server: GatewayMcpServerRecord) {
  return server.transportKind === "process"
}

function mcpRuntimeConfig(
  server: GatewayMcpServerRecord,
  options: { readonly mcpOAuthRedirectBaseUrl?: string } = {},
) {
  return mcpRuntimeConfigAndMissingSecrets(server, options).pipe(
    Effect.map(Option.map(({ config }) => config)),
  )
}

function mcpRuntimeConfigAndMissingSecrets(
  server: GatewayMcpServerRecord,
  options: { readonly mcpOAuthRedirectBaseUrl?: string } = {},
) {
  return Effect.gen(function* () {
    const secrets =
      server.transportKind === "streamable_http"
        ? yield* secretHeaderValues(server)
        : Option.some<HeldSecretHeaders>({ headers: {}, missing: [] })
    if (Option.isNone(secrets)) return Option.none<HeldMcpRuntimeConfig>()
    const credentialEnv = secrets.value.headers
    const config: Types.Mutable<McpServerConfig> = {
      id: server.id,
      personId: server.personId,
      serverId: server.serverId,
      name: server.displayName,
      transport:
        server.transportKind === "streamable_http"
          ? "streamable_http"
          : server.transportKind === "in_gateway"
            ? "in_gateway"
            : "place",
      url: server.url,
      env: { ...server.env, ...credentialEnv },
      oauthRedirectBaseUrl: options.mcpOAuthRedirectBaseUrl,
      custodySpaceId: server.custodySpaceId,
      ownerPluginId: server.ownerPluginId,
      status: server.enabled ? "active" : "disabled",
    }
    if (runsInPlace(server) && server.place === undefined && server.command)
      config.commandRevision = createHash("sha256")
        .update(canonicalJson([server.command, server.args]))
        .digest("hex")
    if (server.place?.tools !== undefined) config.tools = server.place.tools
    if (server.place?.sourceVersion !== undefined)
      config.sourceVersion = server.place.sourceVersion
    if (server.place?.toolsFrom !== undefined)
      config.toolsFrom = server.place.toolsFrom
    if (server.oauthClient !== undefined)
      config.oauthClient = yield* presetOAuthClient(server)
    return Option.some({
      config,
      missingSecrets: secrets.value.missing,
    })
  })
}

function withoutManagedMcpServers(input: {
  readonly servers: ReadonlyArray<GatewayMcpServerRecord>
  readonly spaceId: string | undefined
}) {
  return Effect.gen(function* () {
    if (input.servers.length === 0) return input.servers
    const policies = (yield* SpaceRulesStore).managedPolicies
    const policyOf = (server: GatewayMcpServerRecord) =>
      input.spaceId === undefined
        ? policies.forSpaceOwner(personRef(server.personId))
        : policies.forSpaceId(input.spaceId)
    return yield* Effect.filter(input.servers, (server) =>
      server.source === "plugin"
        ? Effect.succeed(true)
        : policyOf(server).pipe(
            Effect.map(
              ({ policy }) =>
                policy === null ||
                managedMcpServerDenial(policy, {
                  serverId: server.serverId,
                  url: server.url ?? undefined,
                }) === undefined,
            ),
          ),
    )
  })
}

function connectableMcpConfigs(
  servers: ReadonlyArray<GatewayMcpServerRecord>,
  options: {
    readonly mcpOAuthRedirectBaseUrl?: string
    readonly spaceId?: string | undefined
  } = {},
) {
  return withoutManagedMcpServers({ servers, spaceId: options.spaceId }).pipe(
    Effect.flatMap((allowed) =>
      Effect.forEach(allowed, (server) => mcpRuntimeConfig(server, options), {
        concurrency: "unbounded",
      }),
    ),
    Effect.map((configs) => configs.flatMap(Option.toArray)),
  )
}

function mcpStatusEvent(input: {
  readonly personId: string
  readonly scope: "user" | "space"
  readonly spaceSlug?: string
  readonly status: RuntimeMcpServerStatus
}) {
  return createRuntimeEvent({
    eventId: `evt:mcp:${crypto.randomUUID()}`,
    occurredAt: nowIso(),
    type: "runtime.mcp_status.upserted",
    personId: input.personId,
    source: "outer-mcp-runtime",
    requestId: `mcp-status:${input.status.serverId}:${crypto.randomUUID()}`,
    properties: {
      scope: input.scope,
      serverId: input.status.serverId,
      runtimeState: input.status.state,
      capabilities: input.status.capabilities,
      spaceSlug: input.spaceSlug || undefined,
      runtimeError: input.status.error || undefined,
      authUrl: input.status.authUrl || undefined,
    },
  })
}

function publishMcpStatuses(input: {
  readonly personId: string
  readonly scope: "user" | "space"
  readonly spaceSlug?: string
  readonly statuses: ReadonlyArray<RuntimeMcpServerStatus>
}) {
  return Effect.gen(function* () {
    const eventBus = yield* GatewayEventBus
    yield* Effect.forEach(
      input.statuses,
      (status) =>
        (eventBus.publishTransient ?? eventBus.publish)(
          mcpStatusEvent({
            personId: input.personId,
            scope: input.scope,
            spaceSlug: input.spaceSlug,
            status,
          }),
        ).pipe(Effect.ignore),
      { discard: true },
    )
  })
}

function publishLiveMcpStatus(input: {
  readonly eventBus: GatewayEventBusApi
  readonly personId: string
  readonly scope: "user" | "space"
  readonly spaceSlug?: string
}) {
  return (status: RuntimeMcpServerStatus) => {
    Effect.runFork(
      (input.eventBus.publishTransient ?? input.eventBus.publish)(
        mcpStatusEvent({
          personId: input.personId,
          scope: input.scope,
          spaceSlug: input.spaceSlug,
          status,
        }),
      ),
    )
  }
}

function storedMcpServerResponse(
  server: GatewayMcpServerRecord,
): McpServerSummary {
  const response = mcpServerResponse(server)
  return {
    ...response,
    status: server.enabled ? "active" : "disabled",
    runtimeState: server.enabled ? "ready" : "closed",
    capabilities: emptyMcpServerCapabilities(),
  }
}

export function runtimeMcpServerResponse(
  server: GatewayMcpServerRecord,
  status: RuntimeMcpServerStatus | undefined,
): McpServerSummary {
  const response = storedMcpServerResponse(server)
  return {
    ...response,
    runtimeState: status?.state ?? "closed",
    capabilities: status?.capabilities ?? emptyMcpServerCapabilities(),
    runtimeError: status?.error,
    authUrl: status?.authUrl,
  }
}

type McpPreparationOptions = {
  readonly mcpOAuthRedirectBaseUrl?: string
  readonly taskId?: string | undefined
  readonly spaceId?: string
}

function mcpRulesVersionOf(view: SpaceRulesView) {
  return canonicalJson({ mcpServers: view.rules.mcpServers })
}

function spaceMcpFreshness(spaceId: string) {
  return Effect.gen(function* () {
    const current = yield* currentSpaceRulesView(spaceId)
    const database = yield* SqliteGatewayDatabase
    const { plugins } = yield* (yield* LoadedPlugins).current
    const sourceRevisionService = yield* Effect.serviceOption(
      ActiveGatewayPluginRuntimeSourcesRevisionService,
    )
    const pluginSources = Option.isSome(sourceRevisionService)
      ? pluginRuntimeSourceRevisionFromRuntimeInventoryRevision(
          yield* sourceRevisionService.value.current,
        )
      : null
    return canonicalJson({
      rules: current === null ? null : spaceRulesIdentityOf(current.pin),
      mcpServers: current === null ? null : mcpRulesVersionOf(current),
      plugins: plugins
        .flatMap((plugin) =>
          plugin.places.some(
            (place) => place.account || place.spaceId === spaceId,
          )
            ? [plugin.pluginKey]
            : [],
        )
        .toSorted(),
      pluginSources,
      accounts:
        current === null
          ? []
          : current.file.plugins.map((plugin) => [
              plugin.id,
              plugin.account ?? null,
            ]),
      signIns: accountSignIns(database),
      projection: spaceProjectionRevision(spaceId),
      managedPolicy: managedPolicyRevision(database),
    })
  })
}

export function spaceMcpPreparationFreshness(
  personId: string,
  spaceId: string,
) {
  return spaceMcpFreshness(spaceId).pipe(
    Effect.map((freshness) =>
      canonicalJson([freshness, mcpToolsRevision(personId)]),
    ),
  )
}

function currentSpaceRulesView(spaceId: string) {
  return SpaceRulesStore.use((store) => store.current(spaceId)).pipe(
    Effect.map((view): SpaceRulesView | null => view),
    Effect.catchIf(
      (cause) => cause.code === "rules_missing",
      () => Effect.succeed(null),
    ),
  )
}

function spaceMcpServersUnder(input: {
  readonly data: Effect.Success<ReturnType<typeof buildProjectionData>>
  readonly spaceId?: string
  readonly spaceSlug: string
  readonly among?: (server: GatewayMcpServerRecord) => boolean
}) {
  return Effect.gen(function* () {
    const among = input.among
    const declared = yield* mcpServersForSpace(input.data, input.spaceSlug)
    const enabled = yield* Effect.filter(
      among === undefined ? declared : declared.filter(among),
      (server) =>
        mcpServerEnabledForSpace({
          data: input.data,
          spaceSlug: input.spaceSlug,
          server,
        }),
    )
    return yield* withoutManagedMcpServers({
      servers: enabled,
      spaceId: input.spaceId,
    })
  })
}

function configureSpaceMcpScope(input: {
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly data: Effect.Success<ReturnType<typeof buildProjectionData>>
  readonly configuredFor: string | undefined
  readonly options: McpPreparationOptions
}) {
  return Effect.gen(function* () {
    const runtime = yield* OuterMcpRuntime
    const eventBus = yield* GatewayEventBus
    const servers = yield* spaceMcpServersUnder(input)
    const statuses = yield* runtime.configureSpace({
      personId: input.personId,
      spaceId: input.spaceId,
      rulesVersion: undefined,
      configuredFor: input.configuredFor,
      servers: yield* connectableMcpConfigs(servers, {
        ...input.options,
        spaceId: input.spaceId,
      }),
      onToolsChanged: yield* makeMcpCallableAdmission(
        input.personId,
        input.spaceSlug,
      ),
      onToolsOffered: yield* makeMcpCallableOffer(
        input.personId,
        input.spaceSlug,
      ),
      onStatusChanged: publishLiveMcpStatus({
        eventBus,
        personId: input.personId,
        spaceSlug: input.spaceSlug,
        scope: "space",
      }),
    })
    return { servers, statuses }
  })
}

function clearPinnedSpaceMcpScopes(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const runtime = yield* OuterMcpRuntime
    const held = yield* runtime.listRulesVersions({
      personId: input.personId,
      spaceId: input.spaceId,
    })
    for (const version of held)
      yield* runtime.configureSpace({
        personId: input.personId,
        spaceId: input.spaceId,
        rulesVersion: version,
        servers: [],
      })
  })
}

export function prepareSpaceMcpServersTurnedOn(spaceSlug: string) {
  return Effect.gen(function* () {
    const personId = yield* (yield* UsersAuthService).currentPersonId()
    const data = yield* buildProjectionData(
      spaceOperationContextForPerson(personId),
      undefined,
      spaceSlug,
    )
    const space = data.userSpaces.find(
      (candidate) => candidate.slug === spaceSlug,
    )
    if (space === undefined) return
    const bound = new Set(
      (yield* (yield* OuterMcpRuntime).listStatuses({
        personId,
        spaceId: space.id,
      })).flatMap((status) =>
        status.state === "closed" ? [] : [status.serverId],
      ),
    )
    const unbound = yield* Effect.filter(
      yield* mcpServersForSpace(data, spaceSlug),
      (server) =>
        bound.has(server.serverId)
          ? Effect.succeed(false)
          : mcpServerEnabledForSpace({ data, spaceSlug, server }),
    )
    if (unbound.length > 0)
      yield* prepareMcpServers(spaceSlug, { spaceId: space.id })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A Space's MCP servers could not be prepared when a plugin was turned on; its next Task's session prepares them.",
            { spaceSlug, cause: Cause.pretty(cause) },
          ),
    ),
  )
}

type CachedPreparedSpaceMcp = {
  readonly freshnessKey: string
  readonly spaceSlug: string
  readonly servers: ReadonlyArray<GatewayMcpServerRecord>
  readonly epoch: number
}

type PreparedMcpServersSuccess = Effect.Success<PreparedMcpServersNow>
type PreparedMcpServersError = Effect.Error<PreparedMcpServersNow>

type RuntimeMcpPreparationState = {
  readonly prepared: Map<string, CachedPreparedSpaceMcp>
  readonly inFlight: Map<
    string,
    Deferred.Deferred<PreparedMcpServersSuccess, PreparedMcpServersError>
  >
  epoch: number
}

const runtimeMcpPreparationStates = new WeakMap<
  Effect.Success<typeof OuterMcpRuntime>,
  RuntimeMcpPreparationState
>()

function runtimeMcpPreparationState(
  runtime: Effect.Success<typeof OuterMcpRuntime>,
) {
  let state = runtimeMcpPreparationStates.get(runtime)
  if (state === undefined) {
    state = {
      prepared: new Map(),
      inFlight: new Map(),
      epoch: 0,
    }
    runtimeMcpPreparationStates.set(runtime, state)
  }
  return state
}

function prepareMcpServersWithCache(
  spaceName: string,
  options: McpPreparationOptions,
) {
  return Effect.gen(function* () {
    if (
      options.mcpOAuthRedirectBaseUrl !== undefined ||
      options.spaceId === undefined
    )
      return yield* preparedMcpServersNow(spaceName, options)
    const spaceId = options.spaceId
    const runtime = yield* OuterMcpRuntime
    const personId = yield* (yield* UsersAuthService).currentPersonId()
    const freshnessKey = yield* spaceMcpPreparationFreshness(personId, spaceId)
    const state = runtimeMcpPreparationState(runtime)
    const cacheKey = `${personId}\u0000${spaceId}`
    const cached = state.prepared.get(cacheKey)
    if (
      cached !== undefined &&
      cached.freshnessKey === freshnessKey &&
      (yield* runtime.configuredVersion({ personId, spaceId })) !== undefined
    ) {
      yield* mcpListingReached("prepare_servers.cached")
      const statuses = yield* runtime.listStatuses({ personId, spaceId })
      return {
        personId,
        spaceId,
        spaceSlug: cached.spaceSlug,
        rulesVersion: undefined,
        servers: cached.servers,
        statusesByServerId: new Map(
          statuses.map((status) => [status.serverId, status]),
        ),
      }
    }
    const flightKey = `${cacheKey}\u0000${freshnessKey}`
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const existing = state.inFlight.get(flightKey)
        if (existing !== undefined) {
          yield* mcpListingReached("prepare_servers.coalesced")
          return yield* restore(Deferred.await(existing))
        }
        const deferred = Deferred.makeUnsafe<
          PreparedMcpServersSuccess,
          PreparedMcpServersError
        >()
        state.inFlight.set(flightKey, deferred)
        const epoch = ++state.epoch
        const runner = preparedMcpServersNow(spaceName, options).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (state.inFlight.get(flightKey) === deferred)
                state.inFlight.delete(flightKey)
              if (Exit.isSuccess(exit)) {
                const previous = state.prepared.get(cacheKey)
                if (previous === undefined || previous.epoch <= epoch) {
                  state.prepared.set(cacheKey, {
                    freshnessKey,
                    spaceSlug: exit.value.spaceSlug,
                    servers: exit.value.servers,
                    epoch,
                  })
                }
              }
            }).pipe(Effect.andThen(Deferred.done(deferred, exit))),
          ),
          Effect.ignore,
        )
        yield* Effect.forkDetach(runner)
        return yield* restore(Deferred.await(deferred))
      }),
    )
  })
}

export function prepareMcpServers(
  spaceName: string,
  options: McpPreparationOptions = {},
) {
  return Effect.gen(function* () {
    const held = yield* HeldMcpPreparations
    if (held === null)
      return yield* prepareMcpServersWithCache(spaceName, options)
    const key = canonicalJson([
      yield* (yield* UsersAuthService).currentPersonId(),
      spaceName,
      options.spaceId ?? null,
      options.taskId ?? null,
      options.mcpOAuthRedirectBaseUrl ?? null,
    ])
    const known = held.get(key)
    if (known !== undefined) return yield* known
    const created = yield* Effect.cached(
      prepareMcpServersWithCache(spaceName, options),
    )
    const existing = held.get(key)
    if (existing !== undefined) return yield* existing
    held.set(key, created)
    return yield* created
  })
}

type PreparedMcpServersNow = ReturnType<typeof preparedMcpServersNow>

export type HeldMcpPreparationMap = Map<
  string,
  Effect.Effect<
    Effect.Success<PreparedMcpServersNow>,
    Effect.Error<PreparedMcpServersNow>,
    Effect.Services<PreparedMcpServersNow>
  >
>

export const HeldMcpPreparations =
  Context.Reference<HeldMcpPreparationMap | null>(
    "@outer/distro/HeldMcpPreparations",
    { defaultValue: () => null },
  )

function preparedMcpServersNow(
  spaceName: string,
  options: McpPreparationOptions,
) {
  return Effect.gen(function* () {
    const mcp = yield* OuterMcpRepository
    const auth = yield* UsersAuthService
    const runtime = yield* OuterMcpRuntime
    const eventBus = yield* GatewayEventBus
    const personId = yield* auth.currentPersonId()
    const operationContext = spaceOperationContextForPerson(personId)
    yield* mcpListingReached("prepare_servers.account_servers")
    const allServers = yield* mcp.listMcpServers({ personId })
    const userRuntimeServers = yield* connectableMcpConfigs(allServers, {
      ...options,
      spaceId: undefined,
    })
    yield* mcpListingReached("prepare_servers.configure_account")
    yield* runtime.configureUser({
      personId,
      servers: userRuntimeServers,
      onToolsChanged: yield* makeMcpCallableAdmission(personId),
      onToolsOffered: yield* makeMcpCallableOffer(personId),
      onStatusChanged: publishLiveMcpStatus({
        eventBus,
        personId,
        scope: "user",
      }),
    })
    const spaces = yield* OuterSpacesRepository
    const space =
      options.spaceId === undefined
        ? yield* spaces.getUserSpace(
            operationContext.actingPrincipal,
            spaceName,
          )
        : yield* spaces.getUserSpaceById(
            yield* (yield* SpaceRepository).loadSpaceOwner(options.spaceId),
            options.spaceId,
          )
    if (space === null)
      return yield* new SpaceOwnerOperationError({
        code: "space_owner_mismatch",
        message: `MCP preparation requires an existing Space: ${spaceName}.`,
        spaceSlug: spaceName,
      })
    const spaceSlug = space.slug
    yield* mcpListingReached("prepare_servers.projection")
    const projected = yield* buildProjectionData(
      operationContext,
      undefined,
      spaceSlug,
    )
    yield* mcpListingReached("prepare_servers.rules")
    const current = yield* currentSpaceRulesView(space.id)
    const data =
      options.spaceId === undefined
        ? projected
        : {
            ...projected,
            userSpaces: [space],
            spaceRules: current === null ? [] : [current],
          }
    const currentVersion =
      current === null ? undefined : mcpRulesVersionOf(current)
    if (
      (yield* runtime.listRulesVersions({
        personId,
        spaceId: space.id,
      })).length > 0
    )
      yield* clearPinnedSpaceMcpScopes({
        personId,
        spaceId: space.id,
      })
    yield* mcpListingReached("prepare_servers.configure_space")
    const configured = yield* configureSpaceMcpScope({
      personId,
      spaceId: space.id,
      spaceSlug,
      data,
      configuredFor: currentVersion ?? "",
      options,
    })
    yield* mcpListingReached("prepare_servers.pinned_rules")
    yield* publishMcpStatuses({
      personId,
      spaceSlug,
      scope: "space",
      statuses: configured.statuses,
    })
    return {
      personId,
      spaceId: space.id,
      spaceSlug,
      rulesVersion: undefined,
      servers: configured.servers,
      statusesByServerId: new Map(
        configured.statuses.map((status) => [status.serverId, status]),
      ),
    }
  })
}

type RemoteMcpServerInput = {
  readonly spaceSlug: string
  readonly spaceId: string
  readonly taskId: string
  readonly serverId: string
  readonly url: string
}

function remoteMcpServerNamed(input: RemoteMcpServerInput) {
  return (server: GatewayMcpServerRecord) =>
    server.enabled &&
    server.serverId === input.serverId &&
    server.transportKind === "streamable_http" &&
    server.url === input.url
}

function grantedRemoteMcpServer(input: RemoteMcpServerInput) {
  return Effect.gen(function* () {
    const personId = yield* (yield* UsersAuthService).currentPersonId()
    const space = yield* (yield* OuterSpacesRepository).getUserSpaceById(
      yield* (yield* SpaceRepository).loadSpaceOwner(input.spaceId),
      input.spaceId,
    )
    if (space === null) return Option.none<GatewayMcpServerRecord>()
    const projected = yield* buildProjectionData(
      spaceOperationContextForPerson(personId),
      undefined,
      space.slug,
    )
    const current = yield* currentSpaceRulesView(space.id)
    const servers = yield* spaceMcpServersUnder({
      data: {
        ...projected,
        userSpaces: [space],
        spaceRules: current === null ? [] : [current],
      },
      spaceId: space.id,
      spaceSlug: space.slug,
      among: remoteMcpServerNamed(input),
    })
    return Option.fromNullishOr(servers[0])
  })
}

function preparedRemoteMcpServer(input: RemoteMcpServerInput) {
  return prepareMcpServers(input.spaceSlug, {
    taskId: input.taskId,
    spaceId: input.spaceId,
  }).pipe(
    Effect.map((prepared) =>
      Option.fromNullishOr(prepared.servers.find(remoteMcpServerNamed(input))),
    ),
  )
}

export function remoteMcpServerConfig(input: RemoteMcpServerInput) {
  return Effect.gen(function* () {
    const granted = yield* grantedRemoteMcpServer(input)
    const server = Option.isSome(granted)
      ? granted
      : yield* preparedRemoteMcpServer(input)
    if (Option.isNone(server)) return Option.none()
    const held = yield* mcpRuntimeConfigAndMissingSecrets(server.value)
    if (Option.isNone(held)) return Option.none()
    return Option.some({
      config: held.value.config,
      accountPluginId: server.value.accountPluginId,
      accountScopes: server.value.accountScopes,
      missingSecrets: held.value.missingSecrets,
      secretHeaders: new Map(
        (server.value.secretHeaders ?? []).map((entry) => [
          entry.header.toLowerCase(),
          entry.prefix,
        ]),
      ),
    })
  })
}

const spaceMcpConfigurations = new Map<
  string,
  { readonly revision: string; readonly configured: boolean }
>()

export function spaceConfiguresMcp(input: {
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const rules = yield* currentSpaceRulesView(input.spaceId)
    const revision = canonicalJson({
      projection: spaceProjectionRevision(input.spaceId),
      plugins: yield* currentActiveGatewayPluginRuntimeSourcesRevision(),
      rules: rules === null ? null : spaceRulesIdentityOf(rules.pin),
    })
    const slot = canonicalJson([input.personId, input.spaceId, input.spaceSlug])
    const held = spaceMcpConfigurations.get(slot)
    if (held?.revision === revision) return held.configured
    const data = yield* buildProjectionData(
      spaceOperationContextForPerson(input.personId),
      undefined,
      input.spaceSlug,
    )
    const demanded =
      (yield* managedMcpServerDemandsForSpace(data, input.spaceSlug)).length > 0
    const configured =
      demanded ||
      (yield* Effect.filter(
        yield* mcpServersForSpace(data, input.spaceSlug),
        (server) =>
          mcpServerEnabledForSpace({
            data,
            spaceSlug: input.spaceSlug,
            server,
          }),
      )).length > 0
    if (
      demanded ||
      managedMcpServerDemandsForUser({ data, spaceSlug: input.spaceSlug })
        .length === 0
    )
      spaceMcpConfigurations.set(slot, { revision, configured })
    return configured
  })
}

function userMcpServerRecords(
  data: Effect.Success<ReturnType<typeof buildProjectionData>>,
) {
  return Effect.gen(function* () {
    const byServerId = new Map<string, GatewayMcpServerRecord>(
      data.mcpServers.map((server) => [server.serverId, server]),
    )
    for (const server of yield* managedMcpServerRecordsForUser({ data })) {
      if (!byServerId.has(server.serverId)) {
        byServerId.set(server.serverId, server)
      }
    }
    return [...byServerId.values()]
  })
}

export function userMcpServerRecord(input: {
  readonly personId: string
  readonly serverId: string
  readonly ownerPluginId?: string
}) {
  return Effect.gen(function* () {
    const servers = yield* userMcpServerRecords(
      yield* buildProjectionData(
        spaceOperationContextForPerson(input.personId),
      ),
    )
    const found =
      servers.find((server) => server.serverId === input.serverId) ?? null
    if (
      found !== null &&
      input.ownerPluginId !== undefined &&
      found.ownerPluginId !== input.ownerPluginId
    )
      return null
    return found
  })
}

export function prepareUserMcpServers(
  options: { readonly mcpOAuthRedirectBaseUrl?: string } = {},
) {
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const runtime = yield* OuterMcpRuntime
    const eventBus = yield* GatewayEventBus
    const personId = yield* auth.currentPersonId()
    const operationContext = spaceOperationContextForPerson(personId)
    const servers = yield* userMcpServerRecords(
      yield* buildProjectionData(operationContext),
    )
    const runtimeServers = yield* connectableMcpConfigs(servers, options)
    const statuses = yield* runtime.configureUser({
      personId,
      servers: runtimeServers,
      onToolsChanged: yield* makeMcpCallableAdmission(personId),
      onToolsOffered: yield* makeMcpCallableOffer(personId),
      onStatusChanged: publishLiveMcpStatus({
        eventBus,
        personId,
        scope: "user",
      }),
    })
    yield* publishMcpStatuses({
      personId,
      scope: "user",
      statuses,
    })
    return {
      personId,
      servers,
      statusesByServerId: new Map(
        statuses.map((status) => [status.serverId, status]),
      ),
    }
  })
}

function reconcileMcpCallableSnapshot(
  personId: string,
  snapshot: Parameters<McpToolsChangedListener>[0],
  spaceSlug?: string,
) {
  return reconcileMcpCallableSnapshots(personId, [snapshot], spaceSlug).pipe(
    Effect.flatMap((results) =>
      Effect.fromNullishOr(results[0]).pipe(Effect.orDie),
    ),
  )
}

export function reconcileMcpCallableSnapshots(
  personId: string,
  snapshots: ReadonlyArray<Parameters<McpToolsChangedListener>[0]>,
  spaceSlug?: string,
) {
  return Effect.gen(function* () {
    const repository = yield* OuterSpacesRepository
    const principal = personRef(personId)
    const data = yield* buildProjectionData(
      spaceOperationContextForPerson(personId),
      undefined,
      spaceSlug,
    )
    const spaces = yield* repository.listUserSpaces(principal)
    const inputs = yield* Effect.forEach(snapshots, (snapshot) =>
      Effect.gen(function* () {
        const eligible = new Set<string>()
        for (const space of spaces) {
          if (spaceSlug !== undefined && space.slug !== spaceSlug) continue
          const server = (yield* mcpServersForSpace(data, space.slug)).find(
            (server) => server.serverId === snapshot.serverId,
          )
          if (
            server &&
            (yield* mcpServerEnabledForSpace({
              data,
              spaceSlug: space.slug,
              server,
            }))
          )
            eligible.add(space.slug)
        }
        return {
          personId,
          sourceId: snapshot.serverId,
          sourceRevision: snapshot.sourceRevision,
          metadata: {
            displayName: snapshot.serverName,
            version: snapshot.sourceVersion ?? null,
            packageId: null,
            processorId: null,
            nativeManifestDigest: null,
          },
          group: "mcp" as const,
          eligible: (slug: string) => Effect.succeed(eligible.has(slug)),
          callables: (slug: string) =>
            publishedCallablesForDynamicToolSource({
              personId,
              spaceSlug: slug,
              sourceKind: "mcp_server",
              sourceId: snapshot.serverId,
              providerId: snapshot.serverId,
              sourceName: snapshot.serverName,
              sourceRevision: snapshot.sourceRevision,
              sourceVersion: snapshot.sourceVersion,
              tools: snapshot.tools,
            }),
        }
      }),
    )
    return yield* reconcileDynamicCallableSnapshots(personId, inputs)
  })
}

function makeMcpCallableAdmission(personId: string, spaceSlug?: string) {
  return Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof reconcileMcpCallableSnapshot>>
      >()
    const listener: McpToolsChangedListener = (snapshot) =>
      Effect.runPromiseWith(context)(
        reconcileMcpCallableSnapshot(personId, snapshot, spaceSlug),
      )
    return listener
  })
}

function makeMcpCallableOffer(personId: string, spaceSlug?: string) {
  return Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof reconcileMcpCallableSnapshots>>
      >()
    const listener: McpToolsOfferedListener = (snapshots) =>
      Effect.runPromiseWith(context)(
        reconcileMcpCallableSnapshots(personId, snapshots, spaceSlug),
      )
    return listener
  })
}
