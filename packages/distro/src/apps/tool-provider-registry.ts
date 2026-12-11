import { durableIdentityDigest } from "#outer/crypto/hash"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import { reviseProjectionData } from "#outer/spaces/services/space-projection-invalidation"
import type {
  CallableSourceMetadata,
  SpaceCallableReconciliationResult,
} from "@outer/gate/contracts/callable-admission"
import type {
  AppSocketToolResultPayload,
  AppSocketToolsRegisterProviderPayload,
} from "@outer/sdk/gate/transport"
import {
  appSocketToolDefinitionSchema,
  type AppSocketToolProviderRegistrationResult,
} from "@outer/sdk/gate/transport"
import { executionSelectionContentDigest } from "@outer/services/effort/execution-selection"
import { coreToolNameRefusal } from "@outer/gate/contracts/task-tools"
import type { PublishedCallable } from "@outer/services/tool"
import {
  Data,
  Deferred,
  Duration,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect"
import { publishedCallablesForDynamicToolSource } from "#outer/apps/dynamic-tool-callables"
import {
  OuterAppsRepository,
  type OuterAppsRepositoryApi,
} from "#outer/apps/repository"
import * as Crypto from "@outer/utils/crypto"

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

const AppToolDefinitionSchema = appSocketToolDefinitionSchema
type AppToolDefinition = Schema.Schema.Type<typeof AppToolDefinitionSchema>

const AppToolCallResultSchema = Schema.Struct({
  content: Schema.Array(UnknownRecordSchema),
  structuredContent: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  isError: Schema.optional(Schema.Boolean),
})
type AppToolCallResult = Schema.Schema.Type<typeof AppToolCallResultSchema>

type RegisteredAppToolProvider = {
  readonly sourceRevision: string
  readonly sourceVersion?: string
  readonly toolRevisions: ReadonlyMap<string, string>
  readonly personId: string
  readonly connectionId: string
  readonly appId: string
  readonly appName: string
  readonly scopes: ReadonlyArray<string>
  readonly providerId: string
  readonly serverId: string
  readonly serverName: string
  readonly tools: ReadonlyArray<AppToolDefinition>
  readonly sendToolCall: (
    frame: AppToolCallFrame,
  ) => Effect.Effect<boolean, Error>
  readonly socketInstanceId: string
  readonly registrationRef: string
}

type PendingAppToolCall = {
  readonly personId: string
  readonly connectionId: string
  readonly socketInstanceId: string
  readonly serverId: string
  readonly deferred: Deferred.Deferred<AppToolCallResult, Error>
}

type AppToolSocketIdentity = {
  readonly personId: string
  readonly connectionId: string
  readonly socketInstanceId: string
}

export class AppToolProviderError extends Data.TaggedError(
  "AppToolProviderError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type PendingAppToolProviderWaiter = {
  readonly personId: string
  readonly spaceSlug?: string | null
  readonly spaceId?: string
  readonly deferred: Deferred.Deferred<
    ReadonlyArray<AppToolProviderServerStatus>
  >
}

export const AppToolCallFrameSchema = Schema.Struct({
  callId: Schema.String,
  providerId: Schema.String,
  toolName: Schema.String,
  arguments: UnknownRecordSchema,
  runId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  chatJid: Schema.optional(Schema.String),
  spaceSlug: Schema.optional(Schema.String),
})
export type AppToolCallFrame = Schema.Schema.Type<typeof AppToolCallFrameSchema>

export type RegisterAppToolProviderInput = {
  readonly personId: string
  readonly connectionId: string
  readonly appId: string
  readonly appName: string
  readonly scopes: ReadonlyArray<string>
  readonly socketInstanceId?: string
  readonly beforePublish?: (input: {
    readonly spaceIds: ReadonlyArray<string> | null
    readonly sourceId: string
    readonly sourceRevision: string
    readonly metadata: CallableSourceMetadata
    readonly callables: (spaceSlug: string) => ReadonlyArray<PublishedCallable>
  }) => Effect.Effect<SpaceCallableReconciliationResult, Error>
  readonly sendToolCall: (
    frame: AppToolCallFrame,
  ) => Effect.Effect<boolean, Error>
}

export const AppToolProviderServerStatusSchema = Schema.Struct({
  sourceRevision: Schema.optional(Schema.String),
  sourceVersion: Schema.optional(Schema.String),
  serverId: Schema.String,
  serverName: Schema.String,
  providerId: Schema.String,
  state: Schema.Literal("ready"),
  sourceKind: Schema.optional(Schema.Literal("app_socket_provider")),
  capabilities: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        toolRevision: Schema.optional(Schema.String),
        serverId: Schema.String,
        serverName: Schema.String,
        name: Schema.String,
        description: Schema.String,
        inputSchema: UnknownRecordSchema,
        outputSchema: Schema.optional(UnknownRecordSchema),
        effects: AppToolDefinitionSchema.fields.effects,
        annotations: AppToolDefinitionSchema.fields.annotations,
        metadata: Schema.optional(UnknownRecordSchema),
      }),
    ),
    resources: Schema.Array(Schema.Never),
    prompts: Schema.Array(Schema.Never),
  }),
})
export type AppToolProviderServerStatus = Schema.Schema.Type<
  typeof AppToolProviderServerStatusSchema
>

export type AdministrativeAppCallableSource = {
  readonly sourceRevision?: string
  readonly sourceVersion?: string
  readonly sourceKind: "app_socket_provider"
  readonly sourceId: string
  readonly providerId: string
  readonly sourceName: string
  readonly available: boolean
  readonly unavailableReason: string | null
  readonly tools: ReadonlyArray<{
    readonly name: string
    readonly callable: PublishedCallable | null
    readonly attemptContextRequired: boolean
  }>
}

export class AppToolProviderRefused extends Data.TaggedError(
  "AppToolProviderRefused",
)<{
  readonly code:
    | "provider_not_connected"
    | "provider_not_approved"
    | "tool_not_found"
  readonly message: string
}> {}

export type OuterAppToolProviderRegistryApi = {
  readonly registerProvider: (
    connection: RegisterAppToolProviderInput,
    registration: AppSocketToolsRegisterProviderPayload,
  ) => Effect.Effect<
    AppSocketToolProviderRegistrationResult,
    AppToolProviderError
  >
  readonly unregisterConnection: (input: {
    readonly personId: string
    readonly connectionId: string
    readonly socketInstanceId?: string
  }) => Effect.Effect<void>
  readonly unregisterUser: (input: {
    readonly personId: string
  }) => Effect.Effect<void>
  readonly resolveResult: (
    sender: AppToolSocketIdentity,
    result: AppSocketToolResultPayload,
  ) => Effect.Effect<void>
  readonly hasServer: (input: {
    readonly personId: string
    readonly serverId: string
    readonly spaceSlug?: string | null
    readonly spaceId?: string
  }) => Effect.Effect<boolean>
  readonly listServers: (input: {
    readonly personId: string
    readonly spaceSlug?: string | null
    readonly spaceId?: string
  }) => Effect.Effect<ReadonlyArray<AppToolProviderServerStatus>>
  readonly awaitServers: (input: {
    readonly personId: string
    readonly spaceSlug?: string | null
    readonly spaceId?: string
    readonly timeoutMs: number
  }) => Effect.Effect<ReadonlyArray<AppToolProviderServerStatus>>
  readonly listAdministrativeCallables?: (input: {
    readonly personId: string
    readonly spaceSlug: string
    readonly spaceId?: string
  }) => Effect.Effect<ReadonlyArray<AdministrativeAppCallableSource>>
  readonly listPublishedCallables?: (input: {
    readonly personId: string
    readonly spaceSlug: string
    readonly spaceId?: string
  }) => Effect.Effect<ReadonlyArray<PublishedCallable>>
  readonly callTool: (input: {
    readonly personId: string
    readonly spaceSlug: string
    readonly spaceId?: string
    readonly serverId: string
    readonly toolName: string
    readonly args: Schema.Schema.Type<typeof UnknownRecordSchema>
    readonly runId?: string
    readonly threadId?: string
    readonly chatJid?: string
  }) => Effect.Effect<AppToolCallResult, Error>
}

export class OuterAppToolProviderRegistry extends EffectContext.Service<
  OuterAppToolProviderRegistry,
  OuterAppToolProviderRegistryApi
>()("@outer/distro/OuterAppToolProviderRegistry") {}

function normalizeProviderId(value: string): string {
  const normalized = value.trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9._:-]{0,127}$/.test(normalized)) {
    throw new Error("Provider id must be a stable identifier")
  }
  return normalized
}

function normalizeToolName(value: string): string {
  const normalized = value.trim()
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(normalized)) {
    throw new Error("Tool name must be a stable identifier")
  }
  return normalized
}

function defaultInputSchema() {
  return {
    type: "object",
    additionalProperties: false,
  }
}

function defaultServerId(connectionId: string, providerId: string): string {
  return `app-tools:${connectionId}:${providerId}`
}

type QueriedSpace =
  | { readonly kind: "any" }
  | { readonly kind: "named"; readonly spaceId: Option.Option<string> }

function queriedSpace(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly personId: string
    readonly spaceSlug?: string | null
    readonly spaceId?: string
  },
) {
  if (input.spaceId !== undefined)
    return Effect.succeed<QueriedSpace>({
      kind: "named",
      spaceId: Option.some(input.spaceId),
    })
  return input.spaceSlug
    ? standingSpaceIdOf(input.personId, input.spaceSlug).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.orDie,
        Effect.map((spaceId): QueriedSpace => ({ kind: "named", spaceId })),
      )
    : Effect.succeed<QueriedSpace>({ kind: "any" })
}

function reachCoversSpace(
  reach: { readonly spaceIds: ReadonlyArray<string> } | null,
  space: QueriedSpace,
): boolean {
  if (space.kind === "any" || reach === null) return true
  return Option.match(space.spaceId, {
    onNone: () => false,
    onSome: (spaceId) =>
      reach.spaceIds.some((approved) => approved === spaceId),
  })
}

function serverStatus(
  provider: RegisteredAppToolProvider,
): AppToolProviderServerStatus {
  return {
    serverId: provider.serverId,
    serverName: provider.serverName,
    providerId: provider.providerId,
    state: "ready",
    sourceKind: "app_socket_provider",
    sourceRevision: provider.sourceRevision,
    sourceVersion: provider.sourceVersion,
    capabilities: {
      tools: provider.tools.map((tool) => ({
        serverId: provider.serverId,
        serverName: provider.serverName,
        name: tool.name,
        toolRevision: provider.toolRevisions.get(tool.name),
        description:
          tool.description ?? `Tool provided by ${provider.serverName}`,
        inputSchema: tool.inputSchema ?? defaultInputSchema(),
        outputSchema: tool.outputSchema,
        effects: tool.effects,
        annotations: tool.annotations,
        metadata: tool.metadata,
      })),
      resources: [],
      prompts: [],
    },
  }
}

function toolIsTaskVisible(tool: AppToolDefinition): boolean {
  const metadata = tool.metadata
  if (!metadata) return true
  if (metadata.requiresAttemptContext === true) return false
  if (metadata.executionContext === "attempt") return false
  return true
}

function providerApprovedForSpace(input: {
  readonly apps: OuterAppsRepositoryApi
  readonly provider: RegisteredAppToolProvider
  readonly space: QueriedSpace
}) {
  return Effect.gen(function* () {
    const connection = yield* input.apps.getConnection({
      personId: input.provider.personId,
      connectionId: input.provider.connectionId,
    })
    return Boolean(
      connection &&
      connection.personId === input.provider.personId &&
      connection.status === "active" &&
      connection.scopes.includes("tools.provide") &&
      reachCoversSpace(connection.reach, input.space),
    )
  })
}

function visibleServerStatuses(input: {
  readonly apps: OuterAppsRepositoryApi
  readonly database: SqliteGatewayDatabaseService
  readonly providers: Map<string, RegisteredAppToolProvider>
  readonly personId: string
  readonly spaceSlug?: string | null
  readonly spaceId?: string
}) {
  return Effect.gen(function* () {
    const space = yield* queriedSpace(input.database, input)
    const statuses: AppToolProviderServerStatus[] = []
    for (const provider of input.providers.values()) {
      if (provider.personId !== input.personId) continue
      if (
        !(yield* providerApprovedForSpace({
          apps: input.apps,
          provider,
          space,
        }))
      ) {
        continue
      }
      statuses.push(serverStatus(provider))
    }
    return statuses
  })
}

export const outerAppToolProviderRegistryLayer = Layer.effect(
  OuterAppToolProviderRegistry,
  Effect.gen(function* () {
    const apps = yield* OuterAppsRepository
    const database = yield* SqliteGatewayDatabase
    const cryptoService = yield* Crypto.Crypto
    const providers = new Map<string, RegisteredAppToolProvider>()
    const registrations = yield* Semaphore.make(1)
    const pendingCalls = new Map<string, PendingAppToolCall>()
    const pendingProviderWaiters: PendingAppToolProviderWaiter[] = []

    const removeProviders = (input: {
      readonly personId: string
      readonly connectionId?: string
      readonly socketInstanceId?: string
    }) =>
      Effect.gen(function* () {
        const disconnectedServerIds = new Set<string>()
        for (const [serverId, provider] of providers.entries()) {
          if (
            provider.personId === input.personId &&
            (!input.connectionId ||
              provider.connectionId === input.connectionId) &&
            (!input.socketInstanceId ||
              provider.socketInstanceId === input.socketInstanceId)
          ) {
            providers.delete(serverId)
            disconnectedServerIds.add(serverId)
          }
        }
        for (const [callId, pending] of pendingCalls.entries()) {
          if (
            pending.personId !== input.personId ||
            (input.connectionId &&
              pending.connectionId !== input.connectionId) ||
            (input.socketInstanceId &&
              pending.socketInstanceId !== input.socketInstanceId)
          )
            continue
          pendingCalls.delete(callId)
          yield* Deferred.fail(
            pending.deferred,
            new Error(`App tool provider "${pending.serverId}" disconnected`),
          )
        }
        if (disconnectedServerIds.size > 0) {
          yield* reviseProjectionData("account")
        }
      })

    const notifyProviderWaiters = () =>
      Effect.gen(function* () {
        for (
          let index = pendingProviderWaiters.length - 1;
          index >= 0;
          index--
        ) {
          const waiter = pendingProviderWaiters[index]!
          const servers = yield* visibleServerStatuses({
            apps,
            database,
            providers,
            personId: waiter.personId,
            spaceSlug: waiter.spaceSlug,
            ...(waiter.spaceId === undefined
              ? {}
              : { spaceId: waiter.spaceId }),
          })
          if (servers.length === 0) continue
          const currentIndex = pendingProviderWaiters.indexOf(waiter)
          if (currentIndex >= 0) pendingProviderWaiters.splice(currentIndex, 1)
          yield* Deferred.succeed(waiter.deferred, servers)
        }
      })

    const projectedCallable = (
      provider: RegisteredAppToolProvider,
      spaceSlug: string,
      toolName: string,
    ) => {
      const tool = provider.tools.find((tool) => tool.name === toolName)
      if (!tool) return undefined
      return publishedCallablesForDynamicToolSource({
        personId: provider.personId,
        spaceSlug,
        sourceKind: "app_socket_provider",
        sourceId: provider.serverId,
        providerId: provider.providerId,
        sourceName: provider.serverName,
        sourceRevision: provider.sourceRevision,
        sourceVersion: provider.sourceVersion,
        tools: [
          {
            ...tool,
            toolRevision: provider.toolRevisions.get(tool.name),
          },
        ],
      })[0]
    }

    return OuterAppToolProviderRegistry.of({
      registerProvider: (connection, registration) =>
        Effect.gen(function* () {
          const current = yield* apps.getConnection({
            personId: connection.personId,
            connectionId: connection.connectionId,
          })
          if (
            !current ||
            current.status !== "active" ||
            current.appId !== connection.appId ||
            !current.scopes.includes("tools.provide")
          ) {
            return yield* Effect.fail(
              new AppToolProviderError({
                message:
                  "The current authenticated app connection is not approved for tools.provide.",
              }),
            )
          }
          const providerId = normalizeProviderId(registration.providerId)
          const currentConnection = {
            ...connection,
            scopes: current.scopes,
          }
          const serverId = defaultServerId(connection.connectionId, providerId)
          const socketInstanceId =
            connection.socketInstanceId ??
            `app-socket:${yield* cryptoService.randomUUIDv4}`
          const names = new Set<string>()
          const tools: AppToolDefinition[] = []
          for (const candidate of registration.tools) {
            const tool = yield* Schema.decodeUnknownEffect(
              AppToolDefinitionSchema,
              {
                onExcessProperty: "error",
              },
            )(candidate)
            if (
              normalizeToolName(tool.name) !== tool.name ||
              names.has(tool.name)
            ) {
              return yield* Effect.fail(
                new AppToolProviderError({
                  message:
                    "App tool names must be exact unique stable identifiers.",
                }),
              )
            }
            const refusal = coreToolNameRefusal({
              owner: `App "${current.name}"`,
              tool: tool.name,
            })
            if (refusal !== undefined)
              return yield* Effect.fail(
                new AppToolProviderError({ message: refusal }),
              )
            names.add(tool.name)
            tools.push(tool)
          }
          if (tools.length === 0)
            return yield* Effect.fail(
              new AppToolProviderError({
                message:
                  "An app tool provider must register at least one tool.",
              }),
            )
          const existing = providers.get(serverId)
          if (
            existing &&
            (existing.personId !== connection.personId ||
              existing.connectionId !== connection.connectionId ||
              existing.providerId !== providerId)
          )
            return yield* Effect.fail(
              new AppToolProviderError({
                message: `App tool provider server id "${serverId}" is in use.`,
              }),
            )
          const toolRevisions = new Map<string, string>()
          for (const tool of tools) {
            const content = yield* Schema.decodeUnknownEffect(Schema.Json)(tool)
            toolRevisions.set(
              tool.name,
              yield* executionSelectionContentDigest(content).pipe(
                Effect.provideService(Crypto.Crypto, cryptoService),
              ),
            )
          }
          const sourceRevision = yield* executionSelectionContentDigest({
            version: current.appVersion ?? null,
            tools: [...toolRevisions].sort(([left], [right]) =>
              left.localeCompare(right),
            ),
          }).pipe(Effect.provideService(Crypto.Crypto, cryptoService))
          const registrationRef = `sha256:${yield* durableIdentityDigest("outer.app-tool-registration.v1", [canonicalJson({ personId: connection.personId, appId: connection.appId, connectionId: connection.connectionId, socketInstanceId, providerId, serverId, tools })]).pipe(Effect.provideService(Crypto.Crypto, cryptoService))}`
          const provider: RegisteredAppToolProvider = {
            ...currentConnection,
            sourceRevision,
            ...(current.appVersion
              ? { sourceVersion: current.appVersion }
              : {}),
            toolRevisions,
            socketInstanceId,
            registrationRef,
            providerId,
            serverId,
            serverName: registration.displayName?.trim() || current.name,
            tools,
          }
          const callableAdmission = yield* (
            connection.beforePublish?.({
              sourceId: serverId,
              sourceRevision,
              metadata: {
                displayName: provider.serverName,
                version: provider.sourceVersion ?? null,
                packageId: null,
                processorId: null,
                nativeManifestDigest: null,
              },
              spaceIds: current.reach?.spaceIds ?? null,
              callables: (spaceSlug) =>
                tools.flatMap((tool) => {
                  const callable = projectedCallable(
                    provider,
                    spaceSlug,
                    tool.name,
                  )
                  return callable ? [callable] : []
                }),
            }) ?? Effect.succeed(undefined)
          )
          providers.set(serverId, provider)
          yield* reviseProjectionData("account")
          yield* notifyProviderWaiters()
          return {
            ...(callableAdmission ? { callableAdmission } : {}),
            providerId,
            serverId,
            serverName: provider.serverName,
            tools,
            socketInstanceId,
          }
        }).pipe(
          (effect) => Semaphore.withPermit(registrations, effect),
          Effect.mapError((cause) =>
            cause instanceof AppToolProviderError
              ? cause
              : new AppToolProviderError({
                  message: "App tool provider registration failed.",
                  cause,
                }),
          ),
        ),
      unregisterConnection: (input) =>
        Semaphore.withPermit(registrations, removeProviders(input)),
      unregisterUser: (input) =>
        Semaphore.withPermit(registrations, removeProviders(input)),
      resolveResult: (sender, result) =>
        Effect.gen(function* () {
          const pending = pendingCalls.get(result.callId)
          if (
            !pending ||
            pending.personId !== sender.personId ||
            pending.connectionId !== sender.connectionId ||
            pending.socketInstanceId !== sender.socketInstanceId
          )
            return
          pendingCalls.delete(result.callId)
          if (result.ok) {
            yield* Deferred.succeed(pending.deferred, {
              content: result.content ?? [],
              isError: result.isError,
              ...(result.structuredContent === undefined
                ? {}
                : { structuredContent: result.structuredContent }),
            })
          } else {
            yield* Deferred.fail(
              pending.deferred,
              new Error(result.error?.message ?? "App tool call failed"),
            )
          }
        }),
      hasServer: (input) =>
        Effect.gen(function* () {
          const provider = providers.get(input.serverId)
          if (!provider || provider.personId !== input.personId) return false
          return yield* providerApprovedForSpace({
            apps,
            provider,
            space: yield* queriedSpace(database, input),
          })
        }),
      listServers: (input) =>
        visibleServerStatuses({
          apps,
          database,
          providers,
          personId: input.personId,
          spaceSlug: input.spaceSlug,
          ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
        }),
      awaitServers: (input) =>
        Effect.gen(function* () {
          const existing = yield* visibleServerStatuses({
            apps,
            database,
            providers,
            personId: input.personId,
            spaceSlug: input.spaceSlug,
            ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
          })
          if (existing.length > 0) return existing
          const deferred =
            yield* Deferred.make<ReadonlyArray<AppToolProviderServerStatus>>()
          const waiter: PendingAppToolProviderWaiter = {
            personId: input.personId,
            spaceSlug: input.spaceSlug,
            ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
            deferred,
          }
          pendingProviderWaiters.push(waiter)
          const removeWaiter = Effect.sync(() => {
            const index = pendingProviderWaiters.indexOf(waiter)
            if (index >= 0) pendingProviderWaiters.splice(index, 1)
          })
          return yield* Deferred.await(deferred).pipe(
            Effect.race(
              Effect.sleep(Duration.millis(input.timeoutMs)).pipe(
                Effect.andThen(
                  visibleServerStatuses({
                    apps,
                    database,
                    providers,
                    personId: input.personId,
                    spaceSlug: input.spaceSlug,
                    ...(input.spaceId === undefined
                      ? {}
                      : { spaceId: input.spaceId }),
                  }),
                ),
              ),
            ),
            Effect.ensuring(removeWaiter),
          )
        }),
      listAdministrativeCallables: (input) =>
        Effect.gen(function* () {
          const sources: Array<AdministrativeAppCallableSource> = []
          const space = yield* queriedSpace(database, input)
          for (const provider of providers.values()) {
            if (provider.personId !== input.personId) continue
            const available = yield* providerApprovedForSpace({
              apps,
              provider,
              space,
            })
            sources.push({
              sourceKind: "app_socket_provider",
              sourceId: provider.serverId,
              providerId: provider.providerId,
              sourceName: provider.serverName,
              sourceRevision: provider.sourceRevision,
              sourceVersion: provider.sourceVersion,
              available,
              unavailableReason: available
                ? null
                : "connection_not_enabled_for_space",
              tools: provider.tools.map((tool) => ({
                name: tool.name,
                callable:
                  projectedCallable(provider, input.spaceSlug, tool.name) ??
                  null,
                attemptContextRequired: !toolIsTaskVisible(tool),
              })),
            })
          }
          return sources
        }),
      listPublishedCallables: (input) =>
        Effect.gen(function* () {
          const statuses = yield* visibleServerStatuses({
            apps,
            database,
            providers,
            personId: input.personId,
            spaceSlug: input.spaceSlug,
            ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
          })
          const callables: PublishedCallable[] = []
          for (const status of statuses) {
            const provider = providers.get(status.serverId)
            for (const tool of status.capabilities.tools.filter(
              toolIsTaskVisible,
            )) {
              const callable = provider
                ? projectedCallable(provider, input.spaceSlug, tool.name)
                : publishedCallablesForDynamicToolSource({
                    personId: input.personId,
                    spaceSlug: input.spaceSlug,
                    sourceKind: "app_socket_provider",
                    sourceId: status.serverId,
                    providerId: status.providerId,
                    sourceName: status.serverName,
                    tools: [tool],
                  })[0]
              if (!callable) continue
              callables.push(callable)
            }
          }
          return callables
        }),
      callTool: (input) =>
        Effect.gen(function* () {
          const provider = providers.get(input.serverId)
          if (!provider || provider.personId !== input.personId) {
            return yield* new AppToolProviderRefused({
              code: "provider_not_connected",
              message: `App tool provider "${input.serverId}" is not connected`,
            })
          }
          if (
            !(yield* providerApprovedForSpace({
              apps,
              provider,
              space: yield* queriedSpace(database, input),
            }))
          ) {
            return yield* new AppToolProviderRefused({
              code: "provider_not_approved",
              message: `App tool provider "${input.serverId}" is not approved for space "${input.spaceSlug}"`,
            })
          }
          if (!provider.tools.some((tool) => tool.name === input.toolName)) {
            return yield* new AppToolProviderRefused({
              code: "tool_not_found",
              message: `App tool provider "${input.serverId}" does not expose tool "${input.toolName}"`,
            })
          }

          const callId = `app-tool-call:${yield* cryptoService.randomUUIDv4}`
          const deferred = yield* Deferred.make<AppToolCallResult, Error>()
          pendingCalls.set(callId, {
            personId: provider.personId,
            connectionId: provider.connectionId,
            socketInstanceId: provider.socketInstanceId,
            serverId: input.serverId,
            deferred,
          })
          return yield* Effect.gen(function* () {
            const sent = yield* provider.sendToolCall({
              callId,
              providerId: provider.providerId,
              toolName: input.toolName,
              arguments: input.args,
              runId: input.runId,
              threadId: input.threadId,
              chatJid: input.chatJid,
              spaceSlug: input.spaceSlug,
            })
            if (!sent) {
              return yield* Effect.fail(
                new Error("Failed to send app tool call"),
              )
            }
            return yield* Deferred.await(deferred)
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                pendingCalls.delete(callId)
              }),
            ),
          )
        }),
    })
  }),
)
