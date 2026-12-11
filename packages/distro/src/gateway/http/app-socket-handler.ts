import { GatewaySocketUpgrade } from "@outer/gate/http"
import { reconcileDynamicCallableSnapshot } from "#outer/spaces/dynamic-callable-admission"
import {
  authorizeFleetRuntimeInteraction,
  filterFleetRuntimeInteractions,
} from "#outer/gateway/http/fleet-runtime-session"
import {
  AppConnectionService,
  type GatewayAuthContext,
  GatewayEventBus,
  GatewayRequestAuth,
  RuntimeCommandService,
  type RuntimeCommandServiceApi,
  type RuntimeRpcClientMessage,
} from "@outer/gate"
import { FleetSessionVerificationService } from "#outer/fleet/session-verification-service"
import {
  SOCKET_AUTHORITY_TABLES,
  superviseFleetSocketAuthority,
} from "#outer/gateway/http/fleet-socket-lifetime"
import {
  fleetSessionAuthContext,
  fleetSessionAppConnection,
} from "#outer/gateway/http/fleet-session-auth"
import {
  makeTaskFollowWatch,
  readRootView,
  refuseRootView,
} from "#outer/gateway/http/root-view"
import {
  limitedThreadWarm,
  warmOpenedThread,
} from "#outer/execution-host/space-warm-command"
import { readTaskPlace } from "#outer/roots/root-space"
import { Clock, Effect, Option, Ref, Schema, Stream } from "effect"
import { HttpServerResponse } from "effect/http"
import { appReachesSpace } from "#outer/apps/app-space-reach"
import { ChannelReceiveSockets } from "#outer/apps/channel-receive-sockets"
import { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { nowIso } from "#outer/shared/time"
import { acknowledgeChannelOutbound } from "#outer/runtime/channel-connection"
import { channelSentRequest } from "#outer/runtime/channel-interaction-reply"
import { requireAppIngressRuntimeReady } from "#outer/gateway/http/app-ingress-readiness"
import {
  appConnectionFrame,
  appSocketAuth,
  appSpaceSlug,
  requireAppScope,
} from "#outer/gateway/http/app-socket-auth"
import {
  appSocketChannelInteractionRequest,
  appSocketChannelOutboundDelivery,
} from "#outer/gateway/http/app-socket-outbound"
import {
  eventIngressEventId,
  replayAppEvents,
  replayChannelOutbound,
} from "#outer/gateway/http/socket-replay"
import {
  type SocketCredential,
  socketUpgradeResponse,
} from "#outer/gateway/http/socket-auth"
import { runRpcSocket } from "#outer/gateway/http/socket-rpc"
import {
  type GatewaySocketHold,
  acquireGatewaySocketHold,
  holdGatewaySocketFrame,
  pacedGatewaySocketSends,
  releaseGatewaySocketHold,
} from "#outer/gateway/http/socket-hold"
import {
  jsonRpcError,
  jsonRpcNotification,
  RuntimeRpcCustomErrorCode,
  runtimeRpcNoResponse,
} from "#outer/gateway/http/runtime-rpc-dispatcher"
import {
  CONTRACT_OLDEST_REVISION,
  CONTRACT_REVISION,
  contractRevisionVerdict,
} from "@outer/gate/contracts/contract-revision"
import type { ContractSocketTranslator } from "@outer/gate/contracts/contract-translation"
import {
  type GatewayRecord,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { RuntimeEventEnvelopeSchema } from "@outer/gate/contracts/event-bus"
import type {
  GatewayAppConnectionRecord,
  GatewaySocketConnection,
} from "#outer/gateway/http/types"
import * as Crypto from "@outer/utils/crypto"

const APP_SOCKET_AUTHORITY_REUSE_MILLIS = 1_000

const decodeHeldEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(RuntimeEventEnvelopeSchema),
  { onExcessProperty: "preserve" },
)

const decodeHeldOutbound = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayRecordSchema),
  { onExcessProperty: "preserve" },
)

const AppSocketInteractionReplyIdentitySchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
})

function unregisterChannelEffect(input: {
  readonly commands: RuntimeCommandServiceApi
  readonly auth: { readonly auth: GatewayAuthContext | null }
  readonly channelId: string
}) {
  return input.commands
    .execute({
      action: "channels.unregister",
      payload: { channelId: input.channelId },
    })
    .pipe(
      Effect.provideService(GatewayRequestAuth, input.auth),
      Effect.asVoid,
      Effect.catch(() => Effect.void),
    )
}

function notificationOf(frame: { readonly type: string }) {
  const { type, ...params } = frame
  return jsonRpcNotification(type, params)
}

const APP_SOCKET_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "ping",
  "events.submit",
  "events.subscribe",
  "channels.register",
  "channels.inbound.submit",
  "channels.outbound.subscribe",
  "channels.outbound.ack",
  "tools.register_provider",
  "tool.result",
  "task.follow",
  "task.unfollow",
  "thread.opened",
  "interactions.read",
  "interactions.list",
  "interactions.reply",
  "channels.receive.ended",
])

export function serveAppSocket(input: {
  readonly credential: Extract<SocketCredential, { readonly kind: "app" }>
  readonly contract: ContractSocketTranslator | null
  readonly numbered: boolean
}) {
  return Effect.gen(function* () {
    const { contract } = input
    const appConnection = input.credential.appConnection
    const commandContext = yield* Effect.context()
    const dynamicAdmissionContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof reconcileDynamicCallableSnapshot>>
      >()
    const fleetSessions = yield* Effect.serviceOption(
      FleetSessionVerificationService,
    )
    const cryptoService = yield* Crypto.Crypto
    const socketInstanceId = `app-socket:${yield* cryptoService.randomUUIDv4}`
    const upgraded = yield* Effect.orDie((yield* GatewaySocketUpgrade).upgrade)
    const appAuth = appSocketAuth(appConnection)
    const goaway = (
      connection: GatewaySocketConnection,
      code: string,
      message: string,
    ) =>
      Effect.sync(() =>
        connection.sendJson(jsonRpcNotification("goaway", { code, message })),
      ).pipe(
        Effect.andThen(
          Effect.logInfo("Outer told an app to close its connection.", {
            code: "app_socket_goaway",
            appId: appConnection.appId,
            connectionId: appConnection.id,
            goaway: code,
            reason: message,
          }),
        ),
      )
    const currentAppConnection = Effect.gen(function* () {
      const session = appConnection.fleetSession
      if (!session || Option.isNone(fleetSessions)) return null
      const result = yield* fleetSessions.value.authorizeSocketSession({
        sessionId: session.sessionId,
        tokenDigest: session.tokenDigest,
        requiredScope: null,
        targetSpace: null,
        now: nowIso(),
      })
      if (result.kind === "refused") return null
      return fleetSessionAppConnection(yield* fleetSessionAuthContext(result))
    })
    const database = yield* SqliteGatewayDatabase
    const stillCurrent = (current: GatewayAppConnectionRecord | null) =>
      Effect.gen(function* () {
        if (
          current === null ||
          current.status !== "active" ||
          current.personId !== appConnection.personId ||
          !appConnection.scopes.every((scope) =>
            current.scopes.includes(scope),
          ) ||
          !appConnection.spaceIds.every((spaceId) =>
            current.spaceIds.includes(spaceId),
          )
        )
          return null
        for (const name of appConnection.spacesToMake) {
          if (current.spacesToMake.includes(name)) continue
          const made = yield* appReachesSpace({
            personId: current.personId,
            spaceIds: current.spaceIds,
            spaceSlug: name,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.orDie,
          )
          if (!made) return null
        }
        return current
      })
    const authorityTables = new Set(SOCKET_AUTHORITY_TABLES)
    let committedWrites = 0
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        database.onCommittedWrites((tables) => {
          if (tables.has("*")) {
            committedWrites += 1
            return
          }
          for (const table of tables) {
            if (authorityTables.has(table)) {
              committedWrites += 1
              return
            }
          }
        }),
      ),
      (stop) => Effect.sync(stop),
    )
    let checkedAuthority: {
      readonly current: GatewayAppConnectionRecord
      readonly writes: number
      readonly at: number
    } | null = null
    const requireCurrentSocketAuthority = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const known = checkedAuthority
      if (
        known !== null &&
        known.writes === committedWrites &&
        now >= known.at &&
        now - known.at < APP_SOCKET_AUTHORITY_REUSE_MILLIS
      )
        return known.current
      const writes = committedWrites
      const current = yield* stillCurrent(yield* currentAppConnection)
      if (current === null) {
        checkedAuthority = null
        return yield* Effect.fail(
          new Error("App socket authority is no longer current"),
        )
      }
      checkedAuthority = { current, writes, at: now }
      return current
    })
    const apps = yield* AppConnectionService
    const commands = yield* RuntimeCommandService
    const eventBus = yield* GatewayEventBus
    const toolProviders = yield* OuterAppToolProviderRegistry
    const receivers = yield* ChannelReceiveSockets
    const connectionRef = yield* Ref.make<GatewaySocketConnection | null>(null)
    yield* superviseFleetSocketAuthority({
      connection: Ref.get(connectionRef),
      authorize: requireCurrentSocketAuthority,
    })
    const registeredChannelIds = new Set<string>()
    let subscribedIngressEventId: string | null | undefined
    let subscribedEventsRequestId = ""
    let subscribedToChannelOutbound = false
    let eventsHeld: GatewaySocketHold | null = null
    let outboundHeld: GatewaySocketHold | null = null

    const sendEvent = (
      connection: GatewaySocketConnection,
      event: Parameters<typeof eventIngressEventId>[0],
    ) => connection.sendLive(jsonRpcNotification("runtime.event", { event }))

    const taskFollows = yield* makeTaskFollowWatch({
      connection: Ref.get(connectionRef),
      read: (rootId) =>
        currentAppConnection.pipe(
          Effect.flatMap(stillCurrent),
          Effect.flatMap((current) =>
            current === null
              ? Effect.fail(
                  refuseRootView(
                    rootId,
                    "the app socket's authority was revoked",
                  ),
                )
              : current.scopes.includes("task.observe")
                ? readRootView({
                    rootId,
                    personId: current.personId,
                    approvedSpaceIds: new Set(current.reach?.spaceIds ?? []),
                  })
                : Effect.fail(
                    refuseRootView(
                      rootId,
                      "the app may no longer observe Task",
                    ),
                  ),
          ),
        ),
      refused: (connection, error) =>
        goaway(
          connection,
          "task_view_refused",
          `root Task ${error.rootId} is no longer visible: ${error.reason}.`,
        ),
    })

    yield* eventBus.subscribe({ personId: appConnection.personId }).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const connection = yield* Ref.get(connectionRef)
          if (!connection || connection.closed) return
          yield* requireCurrentSocketAuthority
          if (event.personId !== appConnection.personId) return
          yield* taskFollows.observe(event)
          if (event.connectionId !== appConnection.id) return
          if (subscribedIngressEventId !== undefined) {
            if (
              subscribedIngressEventId &&
              eventIngressEventId(event) !== subscribedIngressEventId
            ) {
              return
            }
            if (eventsHeld === null) sendEvent(connection, event)
            else holdGatewaySocketFrame(eventsHeld, event, connection)
            return
          }
          const sendOutbound = (frame: GatewayRecord) => {
            if (outboundHeld === null) connection.sendLive(frame)
            else holdGatewaySocketFrame(outboundHeld, frame, connection)
          }
          if (
            subscribedToChannelOutbound &&
            (event.type === "runtime.app_channel.outbound_message" ||
              event.type === "runtime.app_channel.outbound_draft" ||
              event.type === "runtime.app_channel.outbound_typing" ||
              event.type === "runtime.app_channel.outbound")
          ) {
            const delivery = appSocketChannelOutboundDelivery({
              event,
              includeTyping: true,
              includeDrafts: true,
            })
            if (delivery) sendOutbound(notificationOf(delivery.frame))
          }
          const interaction = subscribedToChannelOutbound
            ? appSocketChannelInteractionRequest(event)
            : null
          if (interaction !== null) sendOutbound(notificationOf(interaction))
        }),
      ),
      Effect.forkScoped,
    )

    const replaySubscribedEvents = (connection: GatewaySocketConnection) =>
      Effect.gen(function* () {
        const replayed = yield* replayAppEvents({
          personId: appConnection.personId,
          connectionId: appConnection.id,
          ingressEventId: subscribedIngressEventId ?? null,
          requestId: subscribedEventsRequestId,
        })
        yield* pacedGatewaySocketSends(connection, replayed, (event) =>
          Effect.sync(() => sendEvent(connection, event)),
        )
        return replayed.length
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            const hold = eventsHeld
            return hold === null
              ? Effect.void
              : releaseGatewaySocketHold({
                  connection,
                  hold,
                  decode: decodeHeldEvent,
                  send: (event) =>
                    Effect.sync(() => {
                      if (
                        !subscribedIngressEventId ||
                        eventIngressEventId(event) === subscribedIngressEventId
                      )
                        sendEvent(connection, event)
                    }),
                  cleared: () => {
                    if (eventsHeld === hold) eventsHeld = null
                  },
                })
          }),
        ),
      )

    const replayOutbound = (connection: GatewaySocketConnection) =>
      Effect.gen(function* () {
        const replayed = yield* replayChannelOutbound({
          personId: appConnection.personId,
          connectionId: appConnection.id,
        })
        yield* pacedGatewaySocketSends(connection, replayed, (delivery) =>
          Effect.sync(() =>
            connection.sendLive(notificationOf(delivery.frame)),
          ),
        )
        return replayed.length
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            const hold = outboundHeld
            return hold === null
              ? Effect.void
              : releaseGatewaySocketHold({
                  connection,
                  hold,
                  decode: decodeHeldOutbound,
                  send: (frame) =>
                    Effect.sync(() => connection.sendLive(frame)),
                  cleared: () => {
                    if (outboundHeld === hold) outboundHeld = null
                  },
                })
          }),
        ),
      )

    const answer = (
      connection: GatewaySocketConnection,
      request: RuntimeRpcClientMessage,
    ) =>
      Effect.gen(function* () {
        yield* requireCurrentSocketAuthority
        switch (request.method) {
          case "initialize": {
            const verdict = contractRevisionVerdict(
              Option.fromNullishOr(request.params?.contractRevision),
            )
            if (verdict.kind === "refuse") {
              connection.sendJson(
                jsonRpcError({
                  id: request.id,
                  code: RuntimeRpcCustomErrorCode.contractRevisionRefused,
                  message: verdict.refusal.message,
                  data: verdict.refusal,
                }),
              )
              return runtimeRpcNoResponse
            }
            return {
              contractRevision: CONTRACT_REVISION,
              oldestContractRevision: CONTRACT_OLDEST_REVISION,
              capabilities: {
                runtimeEvents: true,
                taskViews: true,
                spaceViews: false,
                uploads: false,
              },
            }
          }
          case "ping":
            return { pong: true }
          case "events.submit": {
            yield* requireAppScope(
              appConnection,
              ["events.submit"],
              request.method,
            )
            yield* requireAppIngressRuntimeReady(appConnection.personId)
            const spaceSlug = yield* appSpaceSlug(
              appConnection,
              request.params.spaceSlug ?? request.params.space,
              request.method,
            )
            return yield* apps.ingestEvent({
              connectionId: appConnection.id,
              appId: appConnection.appId,
              type: request.params.type ?? "app.event",
              payload: { content: request.params.content },
              externalEventId: request.params.externalEventId,
              metadata: request.params.metadata ?? {},
              spaceSlug,
            })
          }
          case "events.subscribe": {
            yield* requireAppScope(
              appConnection,
              ["events.subscribe"],
              request.method,
            )
            eventsHeld = acquireGatewaySocketHold(eventsHeld ?? undefined)
            subscribedIngressEventId =
              request.params?.ingressEventId?.trim() || null
            subscribedEventsRequestId = String(request.id)
            const replayed = yield* replaySubscribedEvents(connection)
            return {
              subscribed: true,
              replayed,
              ...(subscribedIngressEventId
                ? { ingressEventId: subscribedIngressEventId }
                : {}),
            }
          }
          case "channels.register": {
            yield* requireAppScope(
              appConnection,
              ["channels.register"],
              request.method,
            )
            if (connection.closed) {
              return yield* Effect.fail(new Error("App socket closed"))
            }
            const registration = yield* commands.execute({
              action: "channels.register",
              payload: {
                channelId: request.params.channelId,
                displayName: request.params.displayName,
                jidPrefixes: request.params.jidPrefixes ?? [],
                capabilities: request.params.capabilities,
                eventTypes: request.params.eventTypes,
              },
            })
            const eventTypes = yield* Effect.forEach(
              request.params.eventTypes ?? [],
              (eventType) =>
                Effect.gen(function* () {
                  const descriptor = { type: eventType.type }
                  if (eventType.displayName)
                    Object.assign(descriptor, {
                      displayName: eventType.displayName,
                    })
                  if (eventType.description)
                    Object.assign(descriptor, {
                      description: eventType.description,
                    })
                  if (eventType.schema)
                    Object.assign(descriptor, { schema: eventType.schema })
                  return yield* apps.registerEventType({
                    eventTypeId: eventType.type,
                    eventType: descriptor,
                  })
                }),
            )
            if (connection.closed) {
              yield* unregisterChannelEffect({
                commands,
                auth: appAuth,
                channelId: request.params.channelId,
              }).pipe(Effect.provide(commandContext), Effect.ignore)
              return yield* Effect.fail(new Error("App socket closed"))
            }
            registeredChannelIds.add(request.params.channelId)
            yield* receivers.register({
              personId: appConnection.personId,
              channelId: request.params.channelId,
              connectionId: socketInstanceId,
              start: (params) =>
                Effect.sync(() => {
                  connection.sendJson(
                    jsonRpcNotification("channels.receive.start", params),
                  )
                }),
              stop: (receiveId) =>
                Effect.sync(() => {
                  connection.sendJson(
                    jsonRpcNotification("channels.receive.stop", {
                      receiveId,
                    }),
                  )
                }),
            })
            return {
              ...recordOf(registration),
              eventTypes: eventTypes.map((result) => result.eventType),
            }
          }
          case "channels.inbound.submit": {
            yield* requireAppScope(
              appConnection,
              ["channels.inbound.submit"],
              request.method,
            )
            return yield* commands.execute({
              action: "channels.inbound.submit",
              payload: {
                channelId: request.params.channelId,
                chatJid: request.params.chatJid,
                chatType: request.params.chatType,
                channelName: request.params.channelName,
                metadata: request.params.metadata,
                message: request.params.message,
              },
            })
          }
          case "channels.outbound.subscribe": {
            yield* requireAppScope(
              appConnection,
              ["channels.outbound.subscribe"],
              request.method,
            )
            outboundHeld = acquireGatewaySocketHold(outboundHeld ?? undefined)
            subscribedToChannelOutbound = true
            const replayed = yield* replayOutbound(connection)
            return { subscribed: true, replayed }
          }
          case "channels.outbound.ack": {
            yield* requireAppScope(
              appConnection,
              ["channels.outbound.subscribe"],
              request.method,
            )
            yield* acknowledgeChannelOutbound({
              personId: appConnection.personId,
              connectionId: appConnection.id,
              outboundId: request.params.id,
              platformMessageId: request.params.platformMessageId,
            })
            return { acknowledged: true, id: request.params.id }
          }
          case "tools.register_provider": {
            yield* requireAppScope(
              appConnection,
              ["tools.provide"],
              request.method,
            )
            if (connection.closed) {
              return yield* Effect.fail(new Error("App socket closed"))
            }
            const provider = yield* toolProviders.registerProvider(
              {
                personId: appConnection.personId,
                connectionId: appConnection.id,
                appId: appConnection.appId,
                appName: appConnection.name,
                scopes: appConnection.scopes,
                socketInstanceId,
                beforePublish: (snapshot) =>
                  reconcileDynamicCallableSnapshot({
                    personId: appConnection.personId,
                    sourceId: snapshot.sourceId,
                    sourceRevision: snapshot.sourceRevision,
                    metadata: snapshot.metadata,
                    group: "app",
                    eligible: (_spaceSlug, spaceId) =>
                      Effect.succeed(
                        snapshot.spaceIds === null ||
                          snapshot.spaceIds.some(
                            (approved) => approved === spaceId,
                          ),
                      ),
                    callables: snapshot.callables,
                  }).pipe(
                    Effect.provideContext(dynamicAdmissionContext),
                    Effect.mapError((cause) =>
                      cause instanceof Error ? cause : new Error(String(cause)),
                    ),
                  ),
                sendToolCall: (call) =>
                  Effect.sync(() =>
                    connection.sendJson(jsonRpcNotification("tool.call", call)),
                  ),
              },
              request.params,
            )
            if (connection.closed) {
              yield* toolProviders
                .unregisterConnection({
                  personId: appConnection.personId,
                  connectionId: appConnection.id,
                  socketInstanceId,
                })
                .pipe(Effect.ignore)
              return yield* Effect.fail(new Error("App socket closed"))
            }
            return {
              callableAdmission: provider.callableAdmission,
              providerId: provider.providerId,
              serverId: provider.serverId,
              serverName: provider.serverName,
              tools: provider.tools,
              socketInstanceId: provider.socketInstanceId,
            }
          }
          case "tool.result": {
            yield* requireAppScope(
              appConnection,
              ["tools.provide"],
              request.method,
            )
            yield* toolProviders.resolveResult(
              {
                personId: appConnection.personId,
                connectionId: appConnection.id,
                socketInstanceId,
              },
              request.params,
            )
            return { received: true }
          }
          case "channels.receive.ended": {
            yield* requireAppScope(
              appConnection,
              ["channels.inbound.submit"],
              request.method,
            )
            yield* receivers.ended(socketInstanceId, request.params)
            return { received: true }
          }
          case "task.follow": {
            yield* requireAppScope(
              appConnection,
              ["task.observe"],
              request.method,
            )
            yield* taskFollows.follow(request.params.rootId)
            return { followed: true, rootId: request.params.rootId }
          }
          case "thread.opened": {
            yield* requireAppScope(
              appConnection,
              ["task.observe"],
              request.method,
            )
            const taskId = request.params.taskId
            yield* limitedThreadWarm(
              appConnection.personId,
              Effect.gen(function* () {
                const rootId = (yield* readTaskPlace(taskId))?.rootId ?? taskId
                yield* readRootView({
                  rootId,
                  personId: appConnection.personId,
                  approvedSpaceIds: new Set(
                    appConnection.reach?.spaceIds ?? [],
                  ),
                })
                yield* warmOpenedThread({
                  personId: appConnection.personId,
                  taskId,
                })
              }).pipe(Effect.ignore),
            ).pipe(Effect.forkDetach)
            return { opened: true }
          }
          case "task.unfollow": {
            yield* requireAppScope(
              appConnection,
              ["task.observe"],
              request.method,
            )
            yield* taskFollows.unfollow(request.params.rootId)
            return { unfollowed: true, rootId: request.params.rootId }
          }
          case "interactions.read":
          case "interactions.list": {
            const current = yield* requireCurrentSocketAuthority
            yield* requireAppScope(
              current,
              ["interactions.read"],
              request.method,
            )
            const currentAuth = appSocketAuth(current)
            if (request.method === "interactions.read")
              yield* authorizeFleetRuntimeInteraction(
                currentAuth.auth,
                request.params.requestId,
                "read",
              )
            const data = yield* commands
              .execute({ action: request.method, payload: request.params })
              .pipe(Effect.provideService(GatewayRequestAuth, currentAuth))
            const latest = yield* requireCurrentSocketAuthority
            yield* requireAppScope(
              latest,
              ["interactions.read"],
              request.method,
            )
            if (request.method === "interactions.read")
              yield* authorizeFleetRuntimeInteraction(
                appSocketAuth(latest).auth,
                request.params.requestId,
                "read",
              )
            return request.method === "interactions.list"
              ? yield* filterFleetRuntimeInteractions(
                  appSocketAuth(latest).auth,
                  data,
                )
              : data
          }
          case "interactions.reply": {
            const current = yield* requireCurrentSocketAuthority
            yield* requireAppScope(
              current,
              ["interactions.reply", "channels.interactions.reply"],
              request.method,
            )
            const reply = yield* Schema.decodeUnknownEffect(
              AppSocketInteractionReplyIdentitySchema,
            )(request.params)
            const sentToChat = yield* channelSentRequest({
              personId: current.personId,
              connectionId: current.id,
              requestId: reply.requestId,
            })
            if (Option.isNone(sentToChat))
              yield* authorizeFleetRuntimeInteraction(
                appSocketAuth(current).auth,
                reply.requestId,
                "reply",
              )
            return yield* commands
              .execute({
                action: "interactions.reply",
                payload: request.params,
              })
              .pipe(
                Effect.provideService(
                  GatewayRequestAuth,
                  appSocketAuth(current),
                ),
              )
          }
          default:
            return yield* Effect.fail(
              new Error(
                APP_SOCKET_METHODS.has(request.method)
                  ? `${request.method} is not served on this socket.`
                  : `${request.method} needs a runtime lease; an app's socket ticket does not carry runtime requests.`,
              ),
            )
        }
      }).pipe(Effect.provideService(GatewayRequestAuth, appAuth))

    const openedAt = yield* Clock.currentTimeMillis
    yield* runRpcSocket({
      socket: upgraded.socket,
      backpressure: upgraded.backpressure,
      contract,
      numbered: input.numbered,
      fairnessKey: `app:${appConnection.id}`,
      onOpen(connection) {
        Effect.runSync(Ref.set(connectionRef, connection))
        connection.sendJson(
          jsonRpcNotification("ready", {
            connection: appConnectionFrame(appConnection),
          }),
        )
      },
      handle: answer,
      onClose(ending) {
        const channelIds = [...registeredChannelIds]
        registeredChannelIds.clear()
        return Effect.gen(function* () {
          yield* Effect.forEach(
            channelIds,
            (channelId) =>
              unregisterChannelEffect({
                commands,
                auth: appAuth,
                channelId,
              }).pipe(Effect.provide(commandContext), Effect.ignore),
            { discard: true },
          )
          yield* receivers.disconnect(socketInstanceId).pipe(Effect.ignore)
          yield* toolProviders
            .unregisterConnection({
              personId: appConnection.personId,
              connectionId: appConnection.id,
              socketInstanceId,
            })
            .pipe(Effect.ignore)
          const closedAt = yield* Clock.currentTimeMillis
          const fields = {
            code: "app_socket_closed",
            appId: appConnection.appId,
            connectionId: appConnection.id,
            channels: channelIds,
            closedBy: ending.closedBy,
            closeCode: ending.code,
            closeReason: ending.reason,
            openMs: closedAt - openedAt,
          }
          if (
            ending.closedBy === "client" &&
            channelIds.length === 0 &&
            (ending.code === null ||
              ending.code === 1000 ||
              ending.code === 1001 ||
              ending.code === 1005)
          ) {
            yield* Effect.logDebug(
              "An app's connection to Outer closed.",
              fields,
            )
            return
          }
          yield* Effect.logInfo("An app's connection to Outer closed.", fields)
        })
      },
    }).pipe(Effect.provideService(GatewayRequestAuth, appAuth))
    return HttpServerResponse.empty(
      socketUpgradeResponse(input.credential.presented),
    )
  })
}

function recordOf(value: unknown): GatewayRecord {
  return Schema.decodeUnknownOption(
    Schema.Record(Schema.String, Schema.Unknown),
  )(value).pipe(Option.getOrElse(() => ({})))
}
