import { OuterUserRuntimeRepository } from "#outer/runtime/user-runtime-repository"
import { SpaceProjectionQueryService } from "#outer/spaces/runtime-graph/services"
import { GatewayEventBus } from "@outer/gate"
import type { PluginRuntimeProtocolProviderTarget } from "@outer/gate/contracts"
import { ProcessorProtocol } from "@outer/services/processor"
import {
  Cause,
  Clock,
  Data,
  Deferred,
  Duration,
  Effect,
  Context as EffectContext,
  Exit,
  Layer,
  Option,
  Predicate,
  Ref,
  type Schema,
  Scope,
  type Types,
} from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { registerPluginPlaces } from "#outer/execution-host/plugin-registration"
import { announceOfferedPlacesChanged } from "#outer/execution-host/offered-places-announcement"
import {
  providerCapabilities,
  providerCapabilityDeclarations,
} from "#outer/plugins/runtime-source-schema"
import { type GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { resolvedPluginSettings } from "#outer/plugins/plugin-secret-settings"
import {
  pluginAccountNotYetHere,
  pluginAccountRows,
  pluginAccountsDeclaration,
  spacePluginAccount,
} from "#outer/plugins/plugin-accounts"
import {
  awaitManagedAppAccounts,
  clearManagedAppProblem,
  type ManagedAppAccount,
  noteManagedAppProblem,
  stopWatchingManagedAppAccounts,
  watchManagedAppAccounts,
} from "#outer/runtime/services/plugin-runtime/managed-app-account-waits"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { personRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { personMainMount } from "#outer/spaces/main-mount"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  ManagedAppRuntimeStatusSchema,
  ManagedAppRuntimeStatusValueSchema,
} from "@outer/gate/contracts/runtime-event-payloads"
import {
  PluginArtifactHost,
  pluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { buildArtifactServiceContext } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import {
  type ActivePluginManagedApp,
  ManagedAppCannotStart,
  type ManagedAppSpaceSettings,
  managedAppMetadataForSource,
  startPluginManagedApp,
  stopPluginManagedApp,
} from "#outer/runtime/services/plugin-runtime/managed-app-runtime"
import { PluginRuntimeLogger } from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"

type ManagedAppSupervisor = {
  readonly generation: number
  readonly artifactFingerprint: string | null
  readonly sourceConfigurationFingerprint: string
  readonly retryNow: Ref.Ref<Deferred.Deferred<void>>
  readonly startSettled: Ref.Ref<Deferred.Deferred<void>>
}

type PluginRuntimeRegistry = {
  readonly managedApps: Map<string, ActivePluginManagedApp>
  readonly managedAppSupervisors: Map<string, ManagedAppSupervisor>
  readonly managedAppSupervisorScopes: Map<string, Scope.Closeable>
  readonly managedAppStatuses: Map<string, ManagedAppRuntimeStatus>
  readonly gatewayServices: Map<string, GatewayPluginRuntimeSource>
  readonly userRuntimeActivations: Set<string>
  readonly userServices: Map<string, GatewayPluginRuntimeSource>
  readonly userRuntimeGenerations: Map<string, number>
}

type ManagedAppRuntimeStatusValue = Schema.Schema.Type<
  typeof ManagedAppRuntimeStatusValueSchema
>

type ManagedAppRuntimeStatus = Schema.Schema.Type<
  typeof ManagedAppRuntimeStatusSchema
>

export class OuterPluginUserRuntimeRegistry extends EffectContext.Service<
  OuterPluginUserRuntimeRegistry,
  Ref.Ref<PluginRuntimeRegistry>
>()("@outer/distro/OuterPluginUserRuntimeRegistry") {}

const MANAGED_APP_FIRST_RETRY_MILLIS = 1_000
const MANAGED_APP_LONGEST_RETRY_MILLIS = 5 * 60_000
const MANAGED_APP_STEADY_RUN_MILLIS = 60_000
const USER_RUNTIME_START_CONCURRENCY = 4

function managedAppKey(input: {
  readonly personId: string
  readonly pluginId: string
  readonly appId: string
}) {
  return `${input.personId}\u0000${input.pluginId}\u0000${input.appId}`
}

const appsHeldElsewhere = new Set<string>()

function placementKey(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return `${input.personId}\u0000${input.pluginId}`
}

function stopPluginManagedApps(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const registryRef = yield* OuterPluginUserRuntimeRegistry
    const prefix = `${placementKey(input)}\u0000`
    const keys = [...(yield* Ref.get(registryRef)).managedApps.keys()].filter(
      (key) => key.startsWith(prefix),
    )
    let stopped = 0
    for (const key of keys) {
      const app = yield* takeManagedApp({ key })
      yield* forgetManagedAppSupervisor({ registryRef, key })
      if (app === null) continue
      yield* closeManagedApp(app)
      yield* Ref.update(registryRef, (current) => {
        const managedAppStatuses = new Map(current.managedAppStatuses)
        managedAppStatuses.delete(key)
        return { ...current, managedAppStatuses }
      })
      stopped += 1
    }
    return stopped
  })
}

export function placePluginManagedApps(input: {
  readonly personId: string
  readonly pluginId: string
  readonly here: boolean
}) {
  return Effect.gen(function* () {
    const key = placementKey(input)
    if (input.here) {
      appsHeldElsewhere.delete(key)
      return 0
    }
    const newly = !appsHeldElsewhere.has(key)
    appsHeldElsewhere.add(key)
    const stopped = yield* stopPluginManagedApps(input)
    if (newly || stopped > 0)
      yield* Effect.logInfo(
        "Another computer holds this plugin's channel receiver, so its apps do not run on this computer.",
        {
          code: "managed_apps_held_elsewhere",
          personId: input.personId,
          pluginId: input.pluginId,
          stopped,
        },
      )
    return stopped
  })
}

function closeManagedApp(app: ActivePluginManagedApp) {
  return stopPluginManagedApp(app)
}

function managedAppSupervisorScopeForUser(input: {
  readonly registryRef: Ref.Ref<PluginRuntimeRegistry>
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const createdScope = yield* Scope.make()
    const scope = yield* Ref.modify(input.registryRef, (current) => {
      const existing = current.managedAppSupervisorScopes.get(input.personId)
      if (existing) return [existing, current] as const
      const managedAppSupervisorScopes = new Map(
        current.managedAppSupervisorScopes,
      )
      managedAppSupervisorScopes.set(input.personId, createdScope)
      return [createdScope, { ...current, managedAppSupervisorScopes }] as const
    })
    if (scope !== createdScope) {
      yield* Scope.close(createdScope, Exit.void).pipe(Effect.ignore)
    }
    return scope
  })
}

function closeManagedAppSupervisorScope(
  scope: Scope.Closeable | null | undefined,
) {
  return scope ? Scope.close(scope, Exit.void).pipe(Effect.ignore) : Effect.void
}

function closeAllManagedAppSupervisorScopes(
  registryRef: Ref.Ref<PluginRuntimeRegistry>,
) {
  return Ref.modify(registryRef, (current) => {
    const scopes = [...current.managedAppSupervisorScopes.values()]
    return [
      scopes,
      { ...current, managedAppSupervisorScopes: new Map() },
    ] as const
  }).pipe(
    Effect.flatMap((scopes) =>
      Effect.forEach(scopes, closeManagedAppSupervisorScope, {
        concurrency: "unbounded",
        discard: true,
      }),
    ),
  )
}

function takeManagedApp(input: { readonly key: string }) {
  return Effect.gen(function* () {
    const registryRef = yield* OuterPluginUserRuntimeRegistry
    return yield* Ref.modify(registryRef, (current) => {
      const app = current.managedApps.get(input.key) ?? null
      if (!app) return [null, current] as const
      const managedApps = new Map(current.managedApps)
      managedApps.delete(input.key)
      return [app, { ...current, managedApps }] as const
    })
  })
}

function userRuntimeGeneration(
  registry: PluginRuntimeRegistry,
  personId: string,
) {
  return registry.userRuntimeGenerations.get(personId) ?? 0
}

function userRuntimeActivationKey(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly sourceConfigurationFingerprint: string
  readonly activationEvent: string
}) {
  return [
    input.personId,
    input.source.pluginKey ?? input.source.pluginId,
    input.activationEvent,
    input.source.artifactFingerprint ?? "unfingerprinted",
    input.sourceConfigurationFingerprint,
  ].join("\u0000")
}

function recordField(value: unknown) {
  return Predicate.isObject(value) ? value : null
}

function stringField(
  value: GatewayPluginRuntimeSource["providers"][number] | null | undefined,
  field: string,
) {
  const next = value?.[field]
  return Predicate.isString(next) && next.trim() ? next.trim() : null
}

function recordId(
  record: GatewayPluginRuntimeSource["providers"][number],
  fields: ReadonlyArray<string>,
) {
  for (const field of fields) {
    const value = stringField(record, field)
    if (value) return value
  }
  return null
}

function startOnGatewayStart(
  record: GatewayPluginRuntimeSource["providers"][number],
) {
  if (record.startOnGatewayStart === true) return true
  const lifecycle = recordField(record.lifecycle)
  return (
    lifecycle?.startOnGatewayStart === true ||
    lifecycle?.start === "onGatewayStart"
  )
}

function stringArrayField(
  value: GatewayPluginRuntimeSource["providers"][number],
  field: string,
): ReadonlyArray<string> {
  const next = value[field]
  return Array.isArray(next) ? next.filter(Predicate.isString) : []
}

function serviceRuntimeMetadata(
  record: GatewayPluginRuntimeSource["providers"][number],
) {
  const direct = recordField(record.runtimeMetadata)
  if (direct) return direct
  const nestedMetadata = recordField(record.metadata)
  const nestedRuntimeMetadata = recordField(nestedMetadata?.runtimeMetadata)
  if (nestedRuntimeMetadata) return nestedRuntimeMetadata
  for (const provide of Array.isArray(record.capabilities)
    ? record.capabilities
    : []) {
    const provideRecord = recordField(provide)
    if (provideRecord?.type !== "metadata") continue
    const metadata = recordField(provideRecord.metadata)
    const runtimeMetadata = recordField(metadata?.runtimeMetadata)
    if (runtimeMetadata) return runtimeMetadata
  }
  return {}
}

function gatewayServiceTargets(
  source: GatewayPluginRuntimeSource,
  input?: { readonly includeExplicitOnly?: boolean },
): ReadonlyArray<PluginRuntimeProtocolProviderTarget> {
  const collections: ReadonlyArray<{
    readonly kind: PluginRuntimeProtocolProviderTarget["kind"]
    readonly fields: ReadonlyArray<string>
    readonly records: ReadonlyArray<
      GatewayPluginRuntimeSource["providers"][number]
    >
  }> = [
    {
      kind: "workspace",
      fields: ["providerId", "id"],
      records: providerCapabilityDeclarations(
        source.providers,
        "workspace_provider",
      ),
    },
    {
      kind: "place",
      fields: ["providerId", "id"],
      records: providerCapabilities(source.providers, "place"),
    },
    {
      kind: "transcription",
      fields: ["transcriptionServiceId", "id"],
      records: providerCapabilities(source.providers, "transcription_service"),
    },
    {
      kind: "image",
      fields: ["imageServiceId", "id"],
      records: providerCapabilities(source.providers, "image_service"),
    },
    {
      kind: "classifier",
      fields: ["classifierServiceId", "id"],
      records: providerCapabilities(source.providers, "classifier_service"),
    },
    {
      kind: "passwordSource",
      fields: ["passwordSourceId", "id"],
      records: providerCapabilities(source.providers, "password_source"),
    },
    {
      kind: "modelProvider",
      fields: ["providerId", "id"],
      records: providerCapabilities(source.providers, "model_provider"),
    },
    {
      kind: "processor",
      fields: ["processorId", "providerId", "id"],
      records: providerCapabilities(source.providers, "processor").filter(
        isProcessor,
      ),
    },
    {
      kind: "managedMcp",
      fields: ["serverId", "id"],
      records: providerCapabilities(source.providers, "managed_mcp_server"),
    },
    {
      kind: "provider",
      fields: ["providerId", "serviceId", "id"],
      records: source.providers,
    },
  ]
  return collections.flatMap((collection) =>
    collection.records.flatMap((record) => {
      const scopePolicy = stringField(record, "scopePolicy")
      if (scopePolicy !== "gateway-scoped") return []
      if (input?.includeExplicitOnly && !startOnGatewayStart(record)) return []
      const id = recordId(record, collection.fields)
      return id ? [{ kind: collection.kind, providerId: id }] : []
    }),
  )
}

function isProcessor(
  record: GatewayPluginRuntimeSource["providers"][number],
): boolean {
  const protocol = recordField(record.protocol)
  return stringField(protocol, "id") === ProcessorProtocol.id
}

function userServiceTargets(
  source: GatewayPluginRuntimeSource,
): ReadonlyArray<PluginRuntimeProtocolProviderTarget> {
  return source.providers.flatMap((record) => {
    const scopePolicy = stringField(record, "scopePolicy")
    const scope = stringField(record, "scope")
    if (scopePolicy === "gateway-scoped" || scope === "gateway") return []
    const activationEvents = stringArrayField(record, "activationEvents")
    if (!activationEvents.includes("onUserRuntimeStart")) return []
    const id = recordId(record, ["providerId", "serviceId", "id"])
    return id ? [{ kind: "provider", providerId: id }] : []
  })
}

function sourceServiceIds(
  source: GatewayPluginRuntimeSource,
): ReadonlyArray<string> {
  return source.providers.flatMap((service) => {
    const id = recordId(service, ["serviceId", "id"])
    return id ? [id] : []
  })
}

function sourceOnlyService(
  record: GatewayPluginRuntimeSource["providers"][number],
) {
  return record.sourceOnly === true
}

function serviceTargetLogLabel(target: PluginRuntimeProtocolProviderTarget) {
  return `${target.kind}:${target.providerId}`
}

function userServiceServiceBindings(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
}) {
  return Effect.gen(function* () {
    const spacesService = yield* Effect.serviceOption(
      SpaceProjectionQueryService,
    )
    if (Option.isNone(spacesService)) return []
    const spaces = spacesService.value
    const recordsById = new Map<
      string,
      GatewayPluginRuntimeSource["providers"][number]
    >()
    for (const service of input.source.providers) {
      if (sourceOnlyService(service)) continue
      const serviceId = recordId(service, ["serviceId", "id"])
      if (serviceId) {
        recordsById.set(serviceId, service)
      }
    }
    const operationContext = spaceOperationContextForPerson(input.personId)
    const runtimeBindings = yield* spaces
      .providerRuntimeBindings(operationContext, {
        providerIds: [...recordsById.keys()],
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new Error(
              `The Space bindings of plugin ${input.source.pluginId}'s services could not be read, so its user services are not started without them: ${cause.message}`,
              { cause },
            ),
        ),
      )
    const spacesByServiceId = new Map(
      runtimeBindings.providers.map((provider) => [
        provider.providerId,
        provider.spaces,
      ]),
    )
    return [...recordsById.entries()].map(([serviceId, record]) => {
      return {
        serviceId,
        runtimeMetadata: serviceRuntimeMetadata(record),
        spaces: (spacesByServiceId.get(serviceId) ?? []).map((space) => ({
          ...space,
          accessRoots: [...space.accessRoots],
        })),
      }
    })
  })
}

function gatewayServiceKey(input: {
  readonly source: GatewayPluginRuntimeSource
  readonly target?: PluginRuntimeProtocolProviderTarget
}) {
  return [
    input.source.pluginKey ?? input.source.pluginId,
    input.target?.kind ?? "activation",
    input.target?.providerId ?? "onGatewayStart",
  ].join("\u0000")
}

function userServiceKey(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly target: PluginRuntimeProtocolProviderTarget
  readonly contextFingerprint: string
}) {
  return [
    input.personId,
    input.source.pluginKey ?? input.source.pluginId,
    input.target.kind,
    input.target.providerId,
    input.contextFingerprint,
  ].join("\u0000")
}

class ManagedAppGotNoConfig extends Data.TaggedError("ManagedAppGotNoConfig")<{
  readonly message: string
}> {}

function errorFields(error: unknown) {
  return Predicate.isError(error)
    ? {
        errorCode: error.name,
        errorMessage: error.message,
      }
    : { errorMessage: String(error) }
}

function managedAppStatusInput(input: {
  readonly key: string
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly appId: string
  readonly status: ManagedAppRuntimeStatusValue
  readonly generation?: number
  readonly sourceConfigurationFingerprint?: string
  readonly pid?: number
  readonly exitCode?: number
  readonly error?: unknown
  readonly waitingFor?: ReadonlyArray<string>
}) {
  let result: Omit<ManagedAppRuntimeStatus, "updatedAt"> = {
    key: input.key,
    personId: input.personId,
    pluginId: input.source.pluginId,
    appId: input.appId,
    status: input.status,
  }
  if (input.source.pluginKey)
    result = { ...result, pluginKey: input.source.pluginKey }
  if (input.source.artifactFingerprint)
    result = {
      ...result,
      artifactFingerprint: input.source.artifactFingerprint,
    }
  if (Predicate.isNumber(input.generation))
    result = { ...result, generation: input.generation }
  if (input.sourceConfigurationFingerprint)
    result = {
      ...result,
      sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
    }
  if (Predicate.isNumber(input.pid)) result = { ...result, pid: input.pid }
  if (Predicate.isNumber(input.exitCode))
    result = { ...result, exitCode: input.exitCode }
  if (input.error) result = { ...result, ...errorFields(input.error) }
  if (input.waitingFor !== undefined)
    result = { ...result, waitingFor: input.waitingFor }
  return result
}

function recordManagedAppStatus(
  input: Omit<ManagedAppRuntimeStatus, "updatedAt">,
) {
  return Effect.gen(function* () {
    const registryRef = yield* OuterPluginUserRuntimeRegistry
    const eventBus = yield* GatewayEventBus
    const updatedAt = yield* Clock.currentTimeMillis
    const status = { ...input, updatedAt }
    yield* Ref.update(registryRef, (current) => {
      const managedAppStatuses = new Map(current.managedAppStatuses)
      managedAppStatuses.set(input.key, status)
      return { ...current, managedAppStatuses }
    })
    yield* eventBus
      .publish(
        createRuntimeEvent({
          personId: input.personId,
          type: "runtime.managed_app.status",
          source: "plugin_user_runtime",
          properties: status,
        }),
      )
      .pipe(Effect.catch(() => Effect.void))
  })
}

function sameSourceFingerprint(
  status: ManagedAppRuntimeStatus,
  source: GatewayPluginRuntimeSource,
) {
  return (
    (status.artifactFingerprint ?? null) ===
    (source.artifactFingerprint ?? null)
  )
}

function runtimeSourceConfigurationFingerprint(
  source: GatewayPluginRuntimeSource,
) {
  return sha256Hex([
    canonicalJson({
      pluginId: source.pluginId,
      pluginKey: source.pluginKey ?? null,
      serviceSettings: source.serviceSettings,
      userSettings: source.userSettings,
      providers: source.providers,
      auxiliaryInstallables: source.auxiliaryInstallables,
      bundleManifest: source.bundleManifest ?? null,
    }),
  ]).pipe(Effect.map((hash) => `sha256:${hash}`))
}

export function pluginSpaceSettingsFor(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
}) {
  return Effect.gen(function* () {
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    const spaces = yield* Effect.serviceOption(OuterSpacesRepository)
    if (Option.isNone(loaded) || Option.isNone(spaces)) return []
    const own = yield* loaded.value.ownSpacesOf(input.personId)
    const places = (input.source.pinnedIn ?? []).filter(
      (place) => !place.account && own.has(place.spaceId),
    )
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const main = Option.isNone(database)
      ? undefined
      : yield* personMainMount(
          database.value.db,
          personRef(input.personId).contextIdentityId,
        ).pipe(Effect.orElseSucceed(() => undefined))
    const plugin = (yield* loaded.value.current).plugins.find(
      (candidate) => candidate.pluginId === input.source.pluginId,
    )
    const rules = yield* Effect.serviceOption(SpaceRulesStore)
    const accountOf = (spaceId: string) =>
      plugin === undefined ||
      !("artifact" in plugin) ||
      Option.isNone(pluginAccountsDeclaration(plugin)) ||
      Option.isNone(rules)
        ? Effect.succeed(undefined)
        : spacePluginAccount({
            spaceId,
            pluginId: plugin.pluginId,
            name: plugin.artifact.manifest.displayName,
          }).pipe(
            Effect.provideService(SpaceRulesStore, rules.value),
            Effect.map(({ account }) =>
              account === null || account.problem !== null
                ? null
                : { accountId: account.accountId, identity: account.identity },
            ),
          )
    const held = yield* Effect.forEach(places, (place) =>
      Effect.gen(function* () {
        const space = yield* spaces.value
          .getUserSpaceById(personRef(input.personId), place.spaceId)
          .pipe(Effect.orElseSucceed(() => null))
        if (space === null) return []
        const settings =
          place.options === null
            ? {}
            : yield* resolvedPluginSettings({
                pluginId: input.source.pluginId,
                spaceId: place.spaceId,
                settings: place.options,
              })
        const account = yield* accountOf(place.spaceId)
        const entry: Types.Mutable<ManagedAppSpaceSettings> = {
          spaceId: space.id,
          spaceSlug: space.slug,
          spaceName: space.displayName,
          spaceDescription: space.description ?? null,
          settings,
        }
        if (account !== undefined) entry.account = account
        if (main?.spaceId === space.id) entry.main = true
        return [entry]
      }),
    )
    return held
      .flat()
      .sort((left, right) => left.spaceId.localeCompare(right.spaceId))
  })
}

function managedAppConfigurationFingerprint(input: {
  readonly source: GatewayPluginRuntimeSource
  readonly spaces: ReadonlyArray<ManagedAppSpaceSettings>
  readonly notYetHere: ReadonlyArray<ManagedAppAccount>
}) {
  return runtimeSourceConfigurationFingerprint(input.source).pipe(
    Effect.flatMap((sourceFingerprint) =>
      input.spaces.length === 0
        ? Effect.succeed(sourceFingerprint)
        : sha256Hex([
            canonicalJson(
              input.notYetHere.length === 0
                ? { sourceFingerprint, spaces: input.spaces }
                : {
                    sourceFingerprint,
                    spaces: input.spaces,
                    notYetHere: input.notYetHere.map(
                      (account) => account.accountId,
                    ),
                  },
            ),
          ]).pipe(Effect.map((hash) => `sha256:${hash}`)),
    ),
  )
}

function managedAppAccountsOf(
  spaces: ReadonlyArray<ManagedAppSpaceSettings>,
): ReadonlyArray<ManagedAppAccount> {
  const byId = new Map<string, ManagedAppAccount>()
  for (const space of spaces)
    if (space.account !== undefined && space.account !== null)
      byId.set(space.account.accountId, {
        accountId: space.account.accountId,
        identity: space.account.identity,
      })
  return [...byId.values()].toSorted((left, right) =>
    left.accountId.localeCompare(right.accountId),
  )
}

export function managedAppAccountsNotYetHere(input: {
  readonly personId: string
  readonly pluginId: string
  readonly accounts: ReadonlyArray<ManagedAppAccount>
}) {
  return Effect.gen(function* () {
    if (input.accounts.length === 0) return []
    const rows = yield* pluginAccountRows(input.personId, input.pluginId)
    return yield* Effect.filter(
      input.accounts,
      (account) => {
        const row = rows.find(
          (candidate) => candidate.accountId === account.accountId,
        )
        return row === undefined
          ? Effect.succeed(true)
          : pluginAccountNotYetHere(row).pipe(Effect.orElseSucceed(() => true))
      },
      { concurrency: "unbounded" },
    )
  })
}

function userServiceContextConfigurationFingerprint(input: {
  readonly source: GatewayPluginRuntimeSource
  readonly services: ReadonlyArray<unknown>
}) {
  return sha256Hex([
    canonicalJson({
      source: {
        pluginId: input.source.pluginId,
        pluginKey: input.source.pluginKey ?? null,
        serviceSettings: input.source.serviceSettings,
        userSettings: input.source.userSettings,
        providers: input.source.providers,
        auxiliaryInstallables: input.source.auxiliaryInstallables,
        bundleManifest: input.source.bundleManifest ?? null,
      },
      services: input.services,
    }),
  ]).pipe(Effect.map((hash) => `sha256:${hash}`))
}

function sameSourceConfigurationFingerprint(input: {
  readonly status: ManagedAppRuntimeStatus
  readonly sourceConfigurationFingerprint: string
}) {
  return (
    (input.status.sourceConfigurationFingerprint ?? null) ===
    input.sourceConfigurationFingerprint
  )
}

function managedAppStartupSkipped(input: {
  readonly status: ManagedAppRuntimeStatus | undefined
  readonly source: GatewayPluginRuntimeSource
  readonly sourceConfigurationFingerprint: string
  readonly generation: number
}) {
  return (
    input.status?.status === "skipped" &&
    input.status.generation === input.generation &&
    sameSourceFingerprint(input.status, input.source) &&
    sameSourceConfigurationFingerprint({
      status: input.status,
      sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
    })
  )
}

function supervisorMatches(input: {
  readonly supervisor: ManagedAppSupervisor
  readonly source: GatewayPluginRuntimeSource
  readonly sourceConfigurationFingerprint: string
  readonly generation: number
}) {
  return (
    input.supervisor.generation === input.generation &&
    input.supervisor.artifactFingerprint ===
      (input.source.artifactFingerprint ?? null) &&
    input.supervisor.sourceConfigurationFingerprint ===
      input.sourceConfigurationFingerprint
  )
}

function retryManagedAppNow(supervisor: ManagedAppSupervisor) {
  return Ref.get(supervisor.retryNow).pipe(
    Effect.flatMap((retryNow) => Deferred.succeed(retryNow, undefined)),
    Effect.asVoid,
  )
}

function claimManagedAppSupervisor(input: {
  readonly registryRef: Ref.Ref<PluginRuntimeRegistry>
  readonly key: string
  readonly source: GatewayPluginRuntimeSource
  readonly sourceConfigurationFingerprint: string
  readonly generation: number
}) {
  return Effect.gen(function* () {
    const supervisor: ManagedAppSupervisor = {
      generation: input.generation,
      artifactFingerprint: input.source.artifactFingerprint ?? null,
      sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
      retryNow: yield* Ref.make(yield* Deferred.make<void>()),
      startSettled: yield* Ref.make(yield* Deferred.make<void>()),
    }
    const claimed = yield* Ref.modify(
      input.registryRef,
      (
        current,
      ): readonly [
        {
          readonly claimed: ManagedAppSupervisor | null
          readonly existing: ManagedAppSupervisor | null
        },
        PluginRuntimeRegistry,
      ] => {
        const existing = current.managedAppSupervisors.get(input.key) ?? null
        if (existing && supervisorMatches({ ...input, supervisor: existing }))
          return [{ claimed: null, existing }, current]
        const managedAppSupervisors = new Map(current.managedAppSupervisors)
        managedAppSupervisors.set(input.key, supervisor)
        return [
          { claimed: supervisor, existing },
          { ...current, managedAppSupervisors },
        ]
      },
    )
    if (claimed.existing) yield* retryManagedAppNow(claimed.existing)
    return claimed.claimed
  })
}

function forgetManagedAppSupervisor(input: {
  readonly registryRef: Ref.Ref<PluginRuntimeRegistry>
  readonly key: string
}) {
  return Ref.update(input.registryRef, (current) => {
    if (!current.managedAppSupervisors.has(input.key)) return current
    const managedAppSupervisors = new Map(current.managedAppSupervisors)
    managedAppSupervisors.delete(input.key)
    return { ...current, managedAppSupervisors }
  })
}

function settleManagedAppStart(supervisor: ManagedAppSupervisor) {
  return Ref.get(supervisor.startSettled).pipe(
    Effect.flatMap((settled) => Deferred.succeed(settled, undefined)),
    Effect.asVoid,
  )
}

export function startingPluginManagedApps(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const registryRef = yield* Effect.serviceOption(
      OuterPluginUserRuntimeRegistry,
    )
    if (Option.isNone(registryRef)) return Option.none<Effect.Effect<void>>()
    const registry = yield* Ref.get(registryRef.value)
    const prefix = `${input.personId}\u0000${input.pluginId}\u0000`
    const pending: Array<Deferred.Deferred<void>> = []
    for (const [key, supervisor] of registry.managedAppSupervisors) {
      if (!key.startsWith(prefix)) continue
      const settled = yield* Ref.get(supervisor.startSettled)
      if (!(yield* Deferred.isDone(settled))) pending.push(settled)
    }
    return pending.length === 0
      ? Option.none<Effect.Effect<void>>()
      : Option.some(
          Effect.forEach(pending, (settled) => Deferred.await(settled), {
            discard: true,
          }),
        )
  })
}

function releaseManagedAppSupervisor(input: {
  readonly registryRef: Ref.Ref<PluginRuntimeRegistry>
  readonly key: string
  readonly supervisor: ManagedAppSupervisor
}) {
  return Ref.update(input.registryRef, (current) => {
    if (current.managedAppSupervisors.get(input.key) !== input.supervisor)
      return current
    const managedAppSupervisors = new Map(current.managedAppSupervisors)
    managedAppSupervisors.delete(input.key)
    return { ...current, managedAppSupervisors }
  })
}

function managedAppSupervisorIsCurrent(input: {
  readonly registry: PluginRuntimeRegistry
  readonly key: string
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly sourceConfigurationFingerprint: string
  readonly generation: number
}) {
  const status = input.registry.managedAppStatuses.get(input.key)
  return (
    userRuntimeGeneration(input.registry, input.personId) ===
      input.generation &&
    status?.generation === input.generation &&
    sameSourceFingerprint(status, input.source) &&
    sameSourceConfigurationFingerprint({
      status,
      sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
    })
  )
}

function registerManagedAppForSupervisor(input: {
  readonly registryRef: Ref.Ref<PluginRuntimeRegistry>
  readonly key: string
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly sourceConfigurationFingerprint: string
  readonly generation: number
  readonly app: ActivePluginManagedApp
}) {
  return Ref.modify(input.registryRef, (current) => {
    if (!managedAppSupervisorIsCurrent({ ...input, registry: current })) {
      return [false, current] as const
    }
    const managedApps = new Map(current.managedApps)
    managedApps.set(input.key, input.app)
    return [true, { ...current, managedApps }] as const
  })
}

function removeManagedAppIfTracked(input: {
  readonly registryRef: Ref.Ref<PluginRuntimeRegistry>
  readonly key: string
  readonly app: ActivePluginManagedApp
}) {
  return Ref.modify(input.registryRef, (current) => {
    if (current.managedApps.get(input.key) !== input.app) {
      return [false, current] as const
    }
    const managedApps = new Map(current.managedApps)
    managedApps.delete(input.key)
    return [true, { ...current, managedApps }] as const
  })
}

function takeManagedAppForSupervisor(input: {
  readonly registryRef: Ref.Ref<PluginRuntimeRegistry>
  readonly key: string
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly sourceConfigurationFingerprint: string
  readonly generation: number
}) {
  const result = (current: boolean, app: ActivePluginManagedApp | null) => ({
    current,
    app,
  })
  return Ref.modify(input.registryRef, (current) => {
    if (!managedAppSupervisorIsCurrent({ ...input, registry: current })) {
      return [result(false, null), current] as const
    }
    const app = current.managedApps.get(input.key) ?? null
    if (!app) return [result(true, app), current] as const
    const managedApps = new Map(current.managedApps)
    managedApps.delete(input.key)
    return [result(true, app), { ...current, managedApps }] as const
  })
}

function runningManagedAppMatches(input: {
  readonly status: ManagedAppRuntimeStatus | undefined
  readonly source: GatewayPluginRuntimeSource
  readonly sourceConfigurationFingerprint: string
  readonly generation: number
}) {
  return (
    input.status?.status === "running" &&
    input.status.generation === input.generation &&
    sameSourceFingerprint(input.status, input.source) &&
    sameSourceConfigurationFingerprint({
      status: input.status,
      sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
    })
  )
}

type ManagedAppSupervisorInput = {
  readonly settled: Effect.Effect<void>
  readonly key: string
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly spaces: ReadonlyArray<ManagedAppSpaceSettings>
  readonly appId: string
  readonly metadata: Parameters<typeof startPluginManagedApp>[0]["metadata"]
  readonly generation: number
  readonly sourceConfigurationFingerprint: string
}

type ManagedAppRun =
  | { readonly kind: "ended" }
  | { readonly kind: "exited"; readonly ranForMillis: number }
  | { readonly kind: "failed"; readonly impossible: boolean }

const managedAppRunEnded: ManagedAppRun = { kind: "ended" }

function runManagedAppOnce(input: ManagedAppSupervisorInput) {
  return Effect.gen(function* () {
    const registryRef = yield* OuterPluginUserRuntimeRegistry
    const runtimeLogger = yield* PluginRuntimeLogger
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    yield* recordManagedAppStatus(
      managedAppStatusInput({
        key: input.key,
        personId: input.personId,
        source: input.source,
        appId: input.appId,
        status: "starting",
        generation: input.generation,
        sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
      }),
    )
    const beforeStart = yield* Ref.get(registryRef)
    if (
      userRuntimeGeneration(beforeStart, input.personId) !== input.generation
    ) {
      yield* recordManagedAppStatus(
        managedAppStatusInput({
          key: input.key,
          personId: input.personId,
          source: input.source,
          appId: input.appId,
          status: "stopped",
          generation: input.generation,
          sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
        }),
      )
      return managedAppRunEnded
    }
    let spawnedAppAccepted = true
    const app = yield* startPluginManagedApp({
      personId: input.personId,
      source: input.source,
      spaces: input.spaces,
      metadata: input.metadata,
      onSpawned: (app) =>
        registerManagedAppForSupervisor({
          ...input,
          registryRef,
          app,
        }).pipe(
          Effect.tap((registered) =>
            Effect.sync(() => {
              spawnedAppAccepted = registered
            }),
          ),
          Effect.flatMap((registered) =>
            registered ? Effect.void : closeManagedApp(app),
          ),
        ),
    })
    const registered = app
      ? yield* registerManagedAppForSupervisor({
          ...input,
          registryRef,
          app,
        })
      : managedAppSupervisorIsCurrent({
          ...input,
          registry: yield* Ref.get(registryRef),
        })
    if (!registered) {
      if (app) {
        if (spawnedAppAccepted) {
          yield* closeManagedApp(app)
        }
        yield* removeManagedAppIfTracked({
          registryRef,
          key: input.key,
          app,
        })
      }
      return managedAppRunEnded
    }
    if (!app) {
      const accounts = managedAppAccountsOf(input.spaces)
      if (accounts.length > 0)
        return yield* new ManagedAppGotNoConfig({
          message: `The ${input.source.pluginId} plugin gave its app no configuration, though this computer holds the accounts its Spaces use (${accounts.map((account) => account.accountId).join(", ")}); the plugin's warnings in the Gateway log say why.`,
        })
      yield* recordManagedAppStatus(
        managedAppStatusInput({
          key: input.key,
          personId: input.personId,
          source: input.source,
          appId: input.appId,
          status: "skipped",
          generation: input.generation,
          sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
        }),
      )
      return managedAppRunEnded
    }
    yield* clearManagedAppProblem({
      personId: input.personId,
      pluginId: input.source.pluginId,
    })
    yield* recordManagedAppStatus(
      managedAppStatusInput({
        key: input.key,
        personId: input.personId,
        source: input.source,
        appId: input.appId,
        status: "running",
        generation: input.generation,
        pid: Number(app.handle.pid),
        sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
      }),
    )
    yield* input.settled
    yield* runtimeLogger.info({
      phase: "host.ready",
      pluginKey: input.source.pluginKey,
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint,
      scopeKey,
      target: `managedApp:${input.appId}`,
      operation: "start",
      pid: Number(app.handle.pid),
      message: "Managed app supervisor is tracking process.",
    })
    const runningSince = yield* Clock.currentTimeMillis
    const exitCode = yield* app.handle.exitCode
    const ranForMillis = (yield* Clock.currentTimeMillis) - runningSince
    const trackedExit = yield* removeManagedAppIfTracked({
      registryRef,
      key: input.key,
      app,
    })
    if (!trackedExit) return managedAppRunEnded
    yield* recordManagedAppStatus(
      managedAppStatusInput({
        key: input.key,
        personId: input.personId,
        source: input.source,
        appId: input.appId,
        status: "exited",
        generation: input.generation,
        pid: Number(app.handle.pid),
        exitCode,
        sourceConfigurationFingerprint: input.sourceConfigurationFingerprint,
      }),
    )
    return { kind: "exited", ranForMillis } satisfies ManagedAppRun
  }).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const runtimeLogger = yield* PluginRuntimeLogger
        const failed = yield* takeManagedAppForSupervisor({
          ...input,
          registryRef: yield* OuterPluginUserRuntimeRegistry,
        })
        if (!failed.current) return managedAppRunEnded
        if (failed.app) {
          yield* closeManagedApp(failed.app)
        }
        yield* noteManagedAppProblem({
          personId: input.personId,
          pluginId: input.source.pluginId,
          message: errorFields(error).errorMessage,
        })
        yield* recordManagedAppStatus(
          managedAppStatusInput({
            key: input.key,
            personId: input.personId,
            source: input.source,
            appId: input.appId,
            status: "failed",
            generation: input.generation,
            error,
            sourceConfigurationFingerprint:
              input.sourceConfigurationFingerprint,
          }),
        )
        yield* runtimeLogger.error({
          phase: "host.spawn",
          pluginKey: input.source.pluginKey,
          pluginId: input.source.pluginId,
          artifactFingerprint: input.source.artifactFingerprint,
          scopeKey: pluginArtifactScopeKey({
            scope: "user",
            personId: input.personId,
          }),
          target: `managedApp:${input.appId}`,
          operation: "start",
          message: `Managed app supervisor failed for "${input.source.pluginId}:${input.appId}".`,
          ...errorFields(error),
        })
        return {
          kind: "failed",
          impossible: error instanceof ManagedAppCannotStart,
        } satisfies ManagedAppRun
      }),
    ),
  )
}

function managedAppRetryMillis(failures: number) {
  return Math.min(
    MANAGED_APP_FIRST_RETRY_MILLIS * 2 ** Math.min(failures - 1, 16),
    MANAGED_APP_LONGEST_RETRY_MILLIS,
  )
}

function superviseManagedApp(
  input: Omit<ManagedAppSupervisorInput, "settled"> & {
    readonly supervisor: ManagedAppSupervisor
  },
) {
  return Effect.gen(function* () {
    const registryRef = yield* OuterPluginUserRuntimeRegistry
    const runtimeLogger = yield* PluginRuntimeLogger
    const settled = settleManagedAppStart(input.supervisor)
    const startsUntilSettled = Effect.gen(function* () {
      let failures = 0
      while (true) {
        const run = yield* runManagedAppOnce({ ...input, settled })
        yield* settled
        if (run.kind === "ended") return
        if (run.kind === "failed" && run.impossible) return
        failures =
          run.kind === "exited" &&
          run.ranForMillis >= MANAGED_APP_STEADY_RUN_MILLIS
            ? 1
            : failures + 1
        const retryMillis = managedAppRetryMillis(failures)
        const retryNow = yield* Deferred.make<void>()
        yield* Ref.set(input.supervisor.retryNow, retryNow)
        yield* runtimeLogger.info({
          phase: "host.spawn",
          pluginKey: input.source.pluginKey,
          pluginId: input.source.pluginId,
          artifactFingerprint: input.source.artifactFingerprint,
          scopeKey: pluginArtifactScopeKey({
            scope: "user",
            personId: input.personId,
          }),
          target: `managedApp:${input.appId}`,
          operation: "retry",
          message: `Managed app starts again in ${retryMillis / 1000} seconds, or sooner if it is asked for.`,
        })
        yield* Effect.raceFirst(
          Effect.sleep(Duration.millis(retryMillis)),
          Deferred.await(retryNow),
        )
        yield* Ref.set(
          input.supervisor.startSettled,
          yield* Deferred.make<void>(),
        )
        if (
          !managedAppSupervisorIsCurrent({
            ...input,
            registry: yield* Ref.get(registryRef),
          })
        )
          return
      }
    })
    yield* startsUntilSettled.pipe(
      Effect.ensuring(settled),
      Effect.ensuring(
        releaseManagedAppSupervisor({
          registryRef,
          key: input.key,
          supervisor: input.supervisor,
        }),
      ),
    )
  })
}

function demandGatedManagedAppIds(
  metadataByAppId: ReadonlyMap<
    string,
    Parameters<typeof startPluginManagedApp>[0]["metadata"]
  >,
) {
  return [...metadataByAppId]
    .filter(([, metadata]) => metadata.lifecycleScope !== "user")
    .map(([appId]) => appId.toLowerCase())
}

function demandedManagedAppIds(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly demandGatedAppIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    if (input.demandGatedAppIds.length === 0) {
      return new Set<string>()
    }
    const spacesService = yield* Effect.serviceOption(
      SpaceProjectionQueryService,
    )
    if (Option.isNone(spacesService)) return new Set<string>()
    const serviceIds = sourceServiceIds(input.source)
    if (serviceIds.length === 0) return new Set<string>()
    const operationContext = spaceOperationContextForPerson(input.personId)
    const demand = yield* spacesService.value
      .serviceFacetDemand(operationContext, {
        serviceIds,
        facetTypes: ["managed_app_server"],
        lifecycleScopes: ["space"],
      })
      .pipe(Effect.catch(() => Effect.succeed({ demands: [] })))
    const demandGatedAppIds = new Set(input.demandGatedAppIds)
    return new Set(
      demand.demands.flatMap((entry) => {
        const appId = entry.facetId.toLowerCase()
        return demandGatedAppIds.has(appId) ? [appId] : []
      }),
    )
  })
}

function startPluginManagedApps(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
}) {
  return Effect.gen(function* () {
    const registryRef = yield* OuterPluginUserRuntimeRegistry
    const runtimeLogger = yield* PluginRuntimeLogger
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const metadataByAppId = managedAppMetadataForSource(input.source)
    if (metadataByAppId.size === 0) return 0
    if (
      appsHeldElsewhere.has(
        placementKey({
          personId: input.personId,
          pluginId: input.source.pluginId,
        }),
      )
    )
      return 0
    const spaces = yield* pluginSpaceSettingsFor(input)
    const accounts = managedAppAccountsOf(spaces)
    const watched = {
      personId: input.personId,
      pluginId: input.source.pluginId,
    }
    if (accounts.length === 0) yield* stopWatchingManagedAppAccounts(watched)
    else yield* watchManagedAppAccounts({ ...watched, accounts })
    const notYetHere = yield* Effect.cached(
      managedAppAccountsNotYetHere({ ...watched, accounts }),
    )
    let checkedAccounts = false
    const sourceConfigurationFingerprint =
      yield* managedAppConfigurationFingerprint({
        source: input.source,
        spaces,
        notYetHere: [],
      })
    const demandedAppIds = yield* demandedManagedAppIds({
      personId: input.personId,
      source: input.source,
      demandGatedAppIds: demandGatedManagedAppIds(metadataByAppId),
    })
    const userRuntimes = yield* Effect.serviceOption(OuterUserRuntimeRepository)
    const currentRuntimeInstanceId = Option.isSome(userRuntimes)
      ? (yield* userRuntimes.value.getUserRuntime(input.personId))
          ?.runtimeInstanceId
      : undefined
    let started = 0
    for (const [appId, metadata] of metadataByAppId) {
      if (
        metadata.lifecycleScope !== "user" &&
        !demandedAppIds.has(appId.toLowerCase())
      ) {
        continue
      }
      yield* ensurePluginUserServiceTargetForSource({
        personId: input.personId,
        source: input.source,
        target: { kind: "provider", providerId: metadata.serviceId },
      })
      let existing = yield* Ref.get(registryRef)
      const generation = userRuntimeGeneration(existing, input.personId)
      const key = managedAppKey({
        personId: input.personId,
        pluginId: input.source.pluginId,
        appId,
      })
      const activeApp = existing.managedApps.get(key)
      const activeStatus = existing.managedAppStatuses.get(key)
      if (activeApp) {
        const credentialCurrent =
          activeApp.runtimeInstanceId === currentRuntimeInstanceId
        if (
          credentialCurrent &&
          runningManagedAppMatches({
            status: activeStatus,
            source: input.source,
            sourceConfigurationFingerprint,
            generation,
          })
        ) {
          yield* runtimeLogger.debug({
            phase: "host.spawn",
            pluginKey: input.source.pluginKey,
            pluginId: input.source.pluginId,
            artifactFingerprint: input.source.artifactFingerprint,
            scopeKey,
            target: `managedApp:${appId}`,
            operation: "start",
            message:
              "Managed app already matches the current runtime source; skipping start.",
          })
          continue
        }
        const staleApp = yield* takeManagedApp({ key })
        yield* forgetManagedAppSupervisor({ registryRef, key })
        if (staleApp) {
          yield* closeManagedApp(staleApp)
          yield* runtimeLogger.info({
            phase: "host.recycle",
            pluginKey: input.source.pluginKey,
            pluginId: input.source.pluginId,
            artifactFingerprint: input.source.artifactFingerprint,
            scopeKey,
            target: `managedApp:${appId}`,
            operation: "restart",
            message: credentialCurrent
              ? "Managed app stopped because its runtime source configuration changed."
              : "Managed app stopped because its credential belongs to an earlier user runtime.",
          })
        }
        existing = yield* Ref.get(registryRef)
      }
      const missing = yield* notYetHere
      checkedAccounts = true
      if (missing.length > 0) {
        yield* awaitManagedAppAccounts({ ...watched, accounts, missing })
        const waitingFingerprint = yield* managedAppConfigurationFingerprint({
          source: input.source,
          spaces,
          notYetHere: missing,
        })
        const current = (yield* Ref.get(registryRef)).managedAppStatuses.get(
          key,
        )
        if (
          current?.status === "scheduled" &&
          current.sourceConfigurationFingerprint === waitingFingerprint
        )
          continue
        yield* recordManagedAppStatus(
          managedAppStatusInput({
            key,
            personId: input.personId,
            source: input.source,
            appId,
            status: "scheduled",
            generation,
            sourceConfigurationFingerprint: waitingFingerprint,
            waitingFor: missing.map((account) => account.identity),
          }),
        )
        yield* runtimeLogger.info({
          phase: "host.spawn",
          pluginKey: input.source.pluginKey,
          pluginId: input.source.pluginId,
          artifactFingerprint: input.source.artifactFingerprint,
          scopeKey,
          target: `managedApp:${appId}`,
          operation: "wait",
          message: `Managed app waits for ${missing.map((account) => account.accountId).join(", ")} to reach this computer before it starts.`,
        })
        continue
      }
      if (
        managedAppStartupSkipped({
          status: existing.managedAppStatuses.get(key),
          source: input.source,
          sourceConfigurationFingerprint,
          generation,
        })
      ) {
        yield* runtimeLogger.debug({
          phase: "host.spawn",
          pluginKey: input.source.pluginKey,
          pluginId: input.source.pluginId,
          artifactFingerprint: input.source.artifactFingerprint,
          scopeKey,
          target: `managedApp:${appId}`,
          operation: "skip",
          message:
            "Managed app startup already skipped for this runtime generation; skipping duplicate.",
        })
        continue
      }
      const supervisor = yield* claimManagedAppSupervisor({
        registryRef,
        key,
        source: input.source,
        sourceConfigurationFingerprint,
        generation,
      })
      if (supervisor === null) {
        yield* runtimeLogger.debug({
          phase: "host.spawn",
          pluginKey: input.source.pluginKey,
          pluginId: input.source.pluginId,
          artifactFingerprint: input.source.artifactFingerprint,
          scopeKey,
          target: `managedApp:${appId}`,
          operation: "schedule",
          message:
            "Managed app startup already in hand; a start waiting to be tried again is tried now.",
        })
        continue
      }
      yield* recordManagedAppStatus(
        managedAppStatusInput({
          key,
          personId: input.personId,
          source: input.source,
          appId,
          status: "scheduled",
          generation,
          sourceConfigurationFingerprint,
        }),
      )
      yield* runtimeLogger.info({
        phase: "host.spawn",
        pluginKey: input.source.pluginKey,
        pluginId: input.source.pluginId,
        artifactFingerprint: input.source.artifactFingerprint,
        scopeKey,
        target: `managedApp:${appId}`,
        operation: "schedule",
        message: "Managed app startup scheduled.",
      })
      const supervisorScope = yield* managedAppSupervisorScopeForUser({
        registryRef,
        personId: input.personId,
      })
      yield* Effect.forkIn(
        superviseManagedApp({
          key,
          personId: input.personId,
          source: input.source,
          spaces,
          appId,
          metadata,
          generation,
          sourceConfigurationFingerprint,
          supervisor,
        }),
        supervisorScope,
      ).pipe(Effect.asVoid)
      started += 1
    }
    if (accounts.length > 0) {
      const missing = checkedAccounts ? yield* notYetHere : []
      if (missing.length === 0) yield* stopWatchingManagedAppAccounts(watched)
    }
    return started
  })
}

function ensurePluginUserServiceTargetForSource(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly target: PluginRuntimeProtocolProviderTarget
}) {
  return Effect.gen(function* () {
    const registryRef = yield* OuterPluginUserRuntimeRegistry
    const artifactHost = yield* PluginArtifactHost
    const runtimeLogger = yield* PluginRuntimeLogger
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const logTarget = serviceTargetLogLabel(input.target)
    const services = yield* userServiceServiceBindings({
      personId: input.personId,
      source: input.source,
    })
    const contextFingerprint =
      yield* userServiceContextConfigurationFingerprint({
        source: input.source,
        services,
      })
    const key = userServiceKey({
      personId: input.personId,
      source: input.source,
      target: input.target,
      contextFingerprint,
    })
    const current = yield* Ref.get(registryRef)
    if (current.userServices.has(key)) return 0
    const contextStartedAt = yield* Clock.currentTimeMillis
    yield* runtimeLogger.info({
      phase: "service.call.start",
      pluginKey: input.source.pluginKey,
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint,
      scopeKey,
      target: logTarget,
      operation: "buildContext",
      message: "Plugin user service context build starting.",
    })
    const context = yield* buildArtifactServiceContext({
      source: input.source,
      personId: input.personId,
      extra: {
        services,
        executionHostControlPlane: true,
      },
    }).pipe(
      Effect.tapError((error) =>
        Effect.gen(function* () {
          yield* runtimeLogger.error({
            phase: "service.call.fail",
            pluginKey: input.source.pluginKey,
            pluginId: input.source.pluginId,
            artifactFingerprint: input.source.artifactFingerprint,
            scopeKey,
            target: logTarget,
            operation: "buildContext",
            durationMs: (yield* Clock.currentTimeMillis) - contextStartedAt,
            message: "Plugin user service context build failed.",
            ...errorFields(error),
          })
        }),
      ),
    )
    yield* runtimeLogger.info({
      phase: "service.call.ok",
      pluginKey: input.source.pluginKey,
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint,
      scopeKey,
      target: logTarget,
      operation: "buildContext",
      durationMs: (yield* Clock.currentTimeMillis) - contextStartedAt,
      message: "Plugin user service context built.",
    })
    const resolveStartedAt = yield* Clock.currentTimeMillis
    yield* runtimeLogger.info({
      phase: "service.call.start",
      pluginKey: input.source.pluginKey,
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint,
      scopeKey,
      target: logTarget,
      operation: "resolveProvider",
      message: "Plugin user service resolve starting.",
    })
    const response = yield* artifactHost
      .resolveProvider({
        source: input.source,
        scopeKey,
        target: input.target,
        context,
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.gen(function* () {
            yield* runtimeLogger.error({
              phase: "service.call.fail",
              pluginKey: input.source.pluginKey,
              pluginId: input.source.pluginId,
              artifactFingerprint: input.source.artifactFingerprint,
              scopeKey,
              target: logTarget,
              operation: "resolveProvider",
              durationMs: (yield* Clock.currentTimeMillis) - resolveStartedAt,
              message: "Plugin user service resolve failed.",
              ...errorFields(error),
            })
          }),
        ),
      )
    if (!response.ok) {
      yield* runtimeLogger.error({
        phase: "service.call.fail",
        pluginKey: input.source.pluginKey,
        pluginId: input.source.pluginId,
        artifactFingerprint: input.source.artifactFingerprint,
        scopeKey,
        target: logTarget,
        operation: "resolveProvider",
        durationMs: (yield* Clock.currentTimeMillis) - resolveStartedAt,
        message: "Plugin user service resolve failed.",
        errorCode: response.error.code,
        errorMessage: response.error.message,
      })
      return yield* Effect.fail(new Error(response.error.message))
    }
    yield* runtimeLogger.info({
      phase: "service.call.ok",
      pluginKey: input.source.pluginKey,
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint,
      scopeKey,
      target: logTarget,
      operation: "resolveProvider",
      durationMs: (yield* Clock.currentTimeMillis) - resolveStartedAt,
      message: "Plugin user service resolved.",
    })
    yield* Ref.update(registryRef, (state) => {
      const userServices = new Map(state.userServices)
      userServices.set(key, input.source)
      return { ...state, userServices }
    })
    return 1
  })
}

export function ensurePluginGatewayServicesForSource(input: {
  readonly source: GatewayPluginRuntimeSource
  readonly requiredServiceId?: string | null
}) {
  return Effect.gen(function* () {
    const registryRef = yield* OuterPluginUserRuntimeRegistry
    const artifactHost = yield* PluginArtifactHost
    const scopeKey = pluginArtifactScopeKey({ scope: "gateway" })
    let started = 0

    for (const target of gatewayServiceTargets(input.source, {
      includeExplicitOnly: !input.requiredServiceId,
    })) {
      if (
        input.requiredServiceId &&
        target.providerId !== input.requiredServiceId
      ) {
        continue
      }
      const key = gatewayServiceKey({ source: input.source, target })
      const current = yield* Ref.get(registryRef)
      if (current.gatewayServices.has(key)) continue
      const response = yield* artifactHost.resolveProvider({
        source: input.source,
        scopeKey,
        target,
        context: {
          pluginId: input.source.pluginId,
          scope: "gateway",
          executionHostControlPlane: true,
        },
      })
      if (!response.ok) {
        return yield* Effect.fail(new Error(response.error.message))
      }
      yield* Ref.update(registryRef, (state) => {
        const gatewayServices = new Map(state.gatewayServices)
        gatewayServices.set(key, input.source)
        return { ...state, gatewayServices }
      })
      started += 1
    }

    return started
  })
}

function ensurePluginUserServicesForSource(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
}) {
  return Effect.gen(function* () {
    let started = 0

    for (const target of userServiceTargets(input.source)) {
      started += yield* ensurePluginUserServiceTargetForSource({
        personId: input.personId,
        source: input.source,
        target,
      })
    }

    return started
  })
}

function ensurePluginUserActivationForSource(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly activationEvent: "onUserRuntimeStart"
}) {
  return Effect.gen(function* () {
    if (!input.source.activationEvents?.includes(input.activationEvent)) {
      return 0
    }

    const registryRef = yield* OuterPluginUserRuntimeRegistry
    const sourceConfigurationFingerprint =
      yield* runtimeSourceConfigurationFingerprint(input.source)
    const key = userRuntimeActivationKey({
      ...input,
      sourceConfigurationFingerprint,
    })
    const alreadyActivated = yield* Ref.modify(registryRef, (state) => {
      if (state.userRuntimeActivations.has(key)) {
        return [true, state]
      }
      const userRuntimeActivations = new Set(state.userRuntimeActivations)
      userRuntimeActivations.add(key)
      return [false, { ...state, userRuntimeActivations }]
    })
    if (alreadyActivated) return 0

    const artifactHost = yield* PluginArtifactHost
    const activation = artifactHost.activate({
      source: input.source,
      scopeKey: pluginArtifactScopeKey({
        scope: "user",
        personId: input.personId,
      }),
      activationEvent: input.activationEvent,
      context: {
        personId: input.personId,
        pluginId: input.source.pluginId,
        executionHostControlPlane: true,
      },
    })
    const activationExit = yield* Effect.exit(activation)
    if (activationExit._tag === "Failure") {
      yield* Ref.update(registryRef, (state) => {
        const userRuntimeActivations = new Set(state.userRuntimeActivations)
        userRuntimeActivations.delete(key)
        return { ...state, userRuntimeActivations }
      })
      return yield* Effect.failCause(activationExit.cause)
    }
    if (!activationExit.value.ok) {
      yield* Ref.update(registryRef, (state) => {
        const userRuntimeActivations = new Set(state.userRuntimeActivations)
        userRuntimeActivations.delete(key)
        return { ...state, userRuntimeActivations }
      })
      return yield* Effect.fail(
        new Error(
          `Plugin artifact "${input.source.pluginId}" failed to activate: ${activationExit.value.error.message}`,
        ),
      )
    }

    return 1
  })
}

export function registerPluginUserPlaces(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const sources = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )
    const artifactHost = yield* PluginArtifactHost
    const localComputer = yield* LocalComputerIdentity
    const { registered, unregistered } = yield* registerPluginPlaces({
      sources,
      host: artifactHost,
      scopeKey,
      computer: yield* localComputer.current(),
    })
    if (registered + unregistered > 0) yield* announceOfferedPlacesChanged
    return { sources, registered }
  })
}

function startPluginUserRuntimeSource(input: {
  readonly personId: string
  readonly scopeKey: string
  readonly source: GatewayPluginRuntimeSource
}) {
  const { scopeKey, source } = input
  return Effect.gen(function* () {
    const runtimeLogger = yield* PluginRuntimeLogger
    const eventBus = yield* GatewayEventBus
    const sourceStartedAt = yield* Clock.currentTimeMillis
    yield* runtimeLogger.debug({
      phase: "plugin.activate",
      pluginKey: source.pluginKey,
      pluginId: source.pluginId,
      artifactFingerprint: source.artifactFingerprint,
      scopeKey,
      target: "userRuntime",
      operation: "onUserRuntimeStart",
      message: "Plugin user runtime source startup started.",
    })
    let sourceStarted = 0
    sourceStarted += yield* startPluginManagedApps({
      personId: input.personId,
      source,
    })
    if (source.activationEvents?.includes("onUserRuntimeStart")) {
      sourceStarted += yield* ensurePluginUserServicesForSource({
        personId: input.personId,
        source,
      })
    }
    if (!source.activationEvents?.includes("onUserRuntimeStart")) {
      const completedLog =
        sourceStarted > 0 ? runtimeLogger.info : runtimeLogger.debug
      yield* completedLog({
        phase: "plugin.activate",
        pluginKey: source.pluginKey,
        pluginId: source.pluginId,
        artifactFingerprint: source.artifactFingerprint,
        scopeKey,
        target: "userRuntime",
        operation: "onUserRuntimeStart",
        durationMs: (yield* Clock.currentTimeMillis) - sourceStartedAt,
        message:
          sourceStarted > 0
            ? "Plugin user runtime source startup completed with managed app services only."
            : "Plugin user runtime source startup skipped; no startup activation or managed app services.",
      })
      return sourceStarted
    }
    sourceStarted += yield* ensurePluginUserActivationForSource({
      personId: input.personId,
      source,
      activationEvent: "onUserRuntimeStart",
    })
    if (sourceStarted > 0) {
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: input.personId,
          type: "runtime.plugin_runtime.started",
          source: "plugin_user_runtime",
          properties: {
            pluginId: source.pluginId,
            started: sourceStarted,
          },
        }),
      )
    }
    const completedLog =
      sourceStarted > 0 ? runtimeLogger.info : runtimeLogger.debug
    yield* completedLog({
      phase: "plugin.activate",
      pluginKey: source.pluginKey,
      pluginId: source.pluginId,
      artifactFingerprint: source.artifactFingerprint,
      scopeKey,
      target: "userRuntime",
      operation: "onUserRuntimeStart",
      durationMs: (yield* Clock.currentTimeMillis) - sourceStartedAt,
      message: "Plugin user runtime source startup completed.",
    })
    return sourceStarted
  }).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const runtimeLogger = yield* PluginRuntimeLogger
        yield* runtimeLogger.error({
          phase: "plugin.activate",
          pluginKey: source.pluginKey,
          pluginId: source.pluginId,
          artifactFingerprint: source.artifactFingerprint,
          scopeKey,
          operation: "onUserRuntimeStart",
          message:
            "Plugin user runtime startup failed; continuing with remaining plugins.",
          ...errorFields(error),
        })
        const eventBus = yield* GatewayEventBus
        yield* eventBus.publish(
          createRuntimeEvent({
            personId: input.personId,
            type: "runtime.plugin_runtime.start_failed",
            source: "plugin_user_runtime",
            properties: {
              pluginId: source.pluginId,
              error: error instanceof Error ? error.message : String(error),
            },
          }),
        )
        return 0
      }),
    ),
  )
}

export function startPluginUserRuntime(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const runtimeLogger = yield* PluginRuntimeLogger
    const runtimeStartedAt = yield* Clock.currentTimeMillis
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const { sources, registered } = yield* registerPluginUserPlaces(input)
    yield* runtimeLogger.debug({
      phase: "plugin.activate",
      scopeKey,
      target: "userRuntime",
      operation: "startUserRuntime",
      message: "Plugin user runtime startup started.",
    })
    const results = yield* Effect.forEach(
      sources,
      (source) =>
        startPluginUserRuntimeSource({
          personId: input.personId,
          scopeKey,
          source,
        }),
      { concurrency: USER_RUNTIME_START_CONCURRENCY },
    )
    const started = results.reduce((total, result) => total + result, 0)
    const completedLog =
      started > 0 || registered > 0 ? runtimeLogger.info : runtimeLogger.debug
    yield* completedLog({
      phase: "plugin.activate",
      scopeKey,
      target: "userRuntime",
      operation: "startUserRuntime",
      durationMs: (yield* Clock.currentTimeMillis) - runtimeStartedAt,
      message: "Plugin user runtime startup completed.",
    })

    return {
      personId: input.personId,
      started,
      stopped: 0,
      placesRegistered: registered,
    }
  })
}

export function retirePluginBuilds(input: {
  readonly pluginKeys: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    if (input.pluginKeys.length === 0) return
    const artifactHost = yield* PluginArtifactHost
    yield* Effect.forEach(
      input.pluginKeys,
      (pluginKey) =>
        artifactHost
          .retireBuild({ pluginKey })
          .pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A replaced plugin build could not be stopped; it stops when the Gateway restarts.",
                    { pluginKey },
                    cause,
                  ),
            ),
          ),
      { discard: true },
    )
    const retired = new Set(input.pluginKeys)
    yield* Ref.update(yield* OuterPluginUserRuntimeRegistry, (state) => ({
      ...state,
      userRuntimeActivations: new Set(
        [...state.userRuntimeActivations].filter(
          (key) => !retired.has(key.split("\u0000")[1] ?? ""),
        ),
      ),
    }))
  })
}

export function reloadPluginUserRuntime(input: {
  readonly personId: string
  readonly spaceId: string
  readonly pluginIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const changed = new Set(input.pluginIds)
    const sources = (yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )).filter((source) => changed.has(source.pluginId))
    const artifactHost = yield* PluginArtifactHost
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const spaceScopeKey = pluginArtifactScopeKey({
      scope: "space",
      personId: input.personId,
      spaceId: input.spaceId,
    })
    yield* Effect.forEach(
      sources,
      (source) =>
        Effect.all(
          [
            artifactHost.deactivate({ source, scopeKey }),
            artifactHost.deactivate({ source, scopeKey: spaceScopeKey }),
          ],
          { discard: true },
        ).pipe(Effect.ignore),
      { concurrency: USER_RUNTIME_START_CONCURRENCY, discard: true },
    )
    const forgotten = new Set(
      sources.map((source) => source.pluginKey ?? source.pluginId),
    )
    yield* Ref.update(yield* OuterPluginUserRuntimeRegistry, (state) => ({
      ...state,
      userRuntimeActivations: new Set(
        [...state.userRuntimeActivations].filter((key) => {
          const [personId, pluginKey] = key.split("\u0000")
          return !(
            personId === input.personId &&
            pluginKey !== undefined &&
            forgotten.has(pluginKey)
          )
        }),
      ),
    }))
    const results = yield* Effect.forEach(
      sources,
      (source) =>
        startPluginUserRuntimeSource({
          personId: input.personId,
          scopeKey,
          source,
        }),
      { concurrency: USER_RUNTIME_START_CONCURRENCY },
    )
    return {
      sources,
      started: results.reduce((total, result) => total + result, 0),
    }
  })
}

export function restartChangedPluginManagedApps(input: {
  readonly personId: string
  readonly pluginId?: string
}) {
  return Effect.gen(function* () {
    const userRuntimes = yield* Effect.serviceOption(OuterUserRuntimeRepository)
    if (Option.isNone(userRuntimes)) return 0
    const runtime = yield* userRuntimes.value.getUserRuntime(input.personId)
    if (runtime?.ready !== true) return 0
    const sources = (yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )).filter(
      (source) =>
        input.pluginId === undefined || source.pluginId === input.pluginId,
    )
    const started = yield* Effect.forEach(sources, (source) =>
      startPluginManagedApps({ personId: input.personId, source }),
    )
    return started.reduce((total, count) => total + count, 0)
  })
}

export function stopPluginUserRuntime(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const registryRef = yield* OuterPluginUserRuntimeRegistry
    const supervisorScope = yield* Ref.modify(registryRef, (state) => {
      const managedAppSupervisorScopes = new Map(
        state.managedAppSupervisorScopes,
      )
      const supervisorScope =
        managedAppSupervisorScopes.get(input.personId) ?? null
      managedAppSupervisorScopes.delete(input.personId)
      const userRuntimeGenerations = new Map(state.userRuntimeGenerations)
      userRuntimeGenerations.set(
        input.personId,
        (userRuntimeGenerations.get(input.personId) ?? 0) + 1,
      )
      return [
        supervisorScope,
        { ...state, managedAppSupervisorScopes, userRuntimeGenerations },
      ] as const
    })
    yield* closeManagedAppSupervisorScope(supervisorScope)

    const current = yield* Ref.get(registryRef)
    const selectedApps = [...current.managedApps.values()].filter((app) =>
      app.key.startsWith(`${input.personId}\u0000`),
    )

    yield* Effect.forEach(selectedApps.reverse(), closeManagedApp, {
      concurrency: "unbounded",
      discard: true,
    })

    yield* Ref.update(registryRef, (state) => {
      const managedApps = new Map(state.managedApps)
      const managedAppStatuses = new Map(
        [...state.managedAppStatuses.entries()].filter(
          ([key]) => !key.startsWith(`${input.personId}\u0000`),
        ),
      )
      const nextGeneration =
        state.userRuntimeGenerations.get(input.personId) ?? 0
      for (const app of selectedApps) {
        managedApps.delete(app.key)
        const existing = state.managedAppStatuses.get(app.key)
        let stopped: ManagedAppRuntimeStatus = {
          key: app.key,
          personId: input.personId,
          pluginId: app.pluginId,
          appId: app.appId,
          status: "stopped",
          generation: nextGeneration,
          updatedAt: Date.now(),
        }
        if (existing?.pluginKey)
          stopped = { ...stopped, pluginKey: existing.pluginKey }
        if (existing?.artifactFingerprint)
          stopped = {
            ...stopped,
            artifactFingerprint: existing.artifactFingerprint,
          }
        if (existing?.sourceConfigurationFingerprint)
          stopped = {
            ...stopped,
            sourceConfigurationFingerprint:
              existing.sourceConfigurationFingerprint,
          }
        managedAppStatuses.set(app.key, stopped)
      }
      const userServices = new Map(
        [...state.userServices.entries()].filter(
          ([key]) => !key.startsWith(`${input.personId}\u0000`),
        ),
      )
      const userRuntimeActivations = new Set(
        [...state.userRuntimeActivations].filter(
          (key) => !key.startsWith(`${input.personId}\u0000`),
        ),
      )
      return {
        ...state,
        managedApps,
        managedAppStatuses,
        userRuntimeActivations,
        userServices,
      }
    })
    const artifactHost = yield* PluginArtifactHost
    yield* artifactHost
      .closeUserScopes({ personId: input.personId })
      .pipe(Effect.catch(() => Effect.void))
    if (selectedApps.length > 0) {
      const eventBus = yield* GatewayEventBus
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: input.personId,
          type: "runtime.plugin_runtime.stopped",
          source: "plugin_user_runtime",
          properties: {
            stopped: selectedApps.length,
            managedApps: selectedApps.map((app) => ({
              pluginId: app.pluginId,
              appId: app.appId,
            })),
          },
        }),
      )
    }

    return {
      personId: input.personId,
      started: 0,
      stopped: selectedApps.length,
    }
  })
}

export const outerPluginUserRuntimeRegistryLayer = Layer.effect(
  OuterPluginUserRuntimeRegistry,
  Effect.gen(function* () {
    const initial: PluginRuntimeRegistry = {
      managedApps: new Map(),
      managedAppSupervisors: new Map(),
      managedAppSupervisorScopes: new Map(),
      managedAppStatuses: new Map(),
      gatewayServices: new Map(),
      userRuntimeActivations: new Set<string>(),
      userServices: new Map(),
      userRuntimeGenerations: new Map(),
    }
    const registryRef = yield* Ref.make(initial)
    yield* Effect.addFinalizer((_exit) =>
      closeAllManagedAppSupervisorScopes(registryRef).pipe(
        Effect.andThen(Ref.get(registryRef)),
        Effect.andThen((current) =>
          Effect.forEach(
            [...current.managedApps.values()].reverse(),
            closeManagedApp,
            {
              concurrency: "unbounded",
              discard: true,
            },
          ),
        ),
        Effect.andThen(() =>
          Ref.set(registryRef, {
            managedApps: new Map(),
            managedAppSupervisors: new Map(),
            managedAppSupervisorScopes: new Map(),
            managedAppStatuses: new Map(),
            gatewayServices: new Map(),
            userRuntimeActivations: new Set<string>(),
            userServices: new Map(),
            userRuntimeGenerations: new Map(),
          }),
        ),
        Effect.ignore,
      ),
    )
    return registryRef
  }),
)
