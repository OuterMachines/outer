import { OuterUsersRepository } from "#outer/users/repository"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { RUNTIME_EVENT_PAYLOAD_SCHEMAS } from "@outer/gate/contracts/runtime-event-payloads"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import {
  limitedThreadWarm,
  warmOpenedThread,
  warmVisitedSpace,
} from "#outer/execution-host/space-warm-command"
import {
  spaceVisited,
  spaceStartupSubscriptionStatus,
} from "#outer/spaces/space-startup"
import { superviseFleetSocketAuthority } from "#outer/gateway/http/fleet-socket-lifetime"
import { GATEWAY_SOCKET_NUMBERED_FROM_REVISION } from "#outer/gateway/http/socket-transport"
import {
  currentFleetRuntimeSocketAuth,
  authorizeFleetRuntimeMessage,
  authorizeFleetRuntimeEvent,
  filterFleetRuntimeInteractions,
} from "#outer/gateway/http/fleet-runtime-session"
import { makeSpaceViewWatch } from "#outer/gateway/http/space-view"
import { GatewaySocketUpgrade } from "@outer/gate/http"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  OWNER_UPLOAD_CONNECTION_ID,
  type PairedUploadAuthority,
  PairedUploadService,
} from "#outer/apps/paired-upload-service"
import {
  RUNTIME_EVENT_ACCESS_TOKEN_REVOKED,
  RUNTIME_EVENT_SPACE_STARTUP,
} from "@outer/gate/contracts/runtime-rpc"
import { runtimeTokenLeaseIsCurrent } from "#outer/users/runtime-token-lease"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  CONTRACT_OLDEST_REVISION,
  CONTRACT_REVISION,
  CONTRACT_REVISION_QUERY,
  contractRevisionVerdict,
  parseContractRevision,
} from "@outer/gate/contracts/contract-revision"
import {
  type ContractSocketTranslator,
  makeContractSocketTranslator,
} from "@outer/gate/contracts/contract-translation"
import {
  type GatewayAuthContext,
  GatewayEventBus,
  GatewayRequestAuth,
  type JsonRpcId,
  RuntimeCommandService,
  type RuntimeEventEnvelope,
  type RuntimeRpcClientMessage,
  UserRuntimeService,
} from "@outer/gate"
import { Effect, Option, Ref, Schema, Semaphore, Stream } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import { nowIso } from "#outer/shared/time"
import { requestUrl } from "#outer/gateway/http/fields"
import {
  jsonRpcError,
  jsonRpcNotification,
  RuntimeRpcCustomErrorCode,
  runtimeRpcNoResponse,
} from "#outer/gateway/http/runtime-rpc-dispatcher"
import { serveAppSocket } from "#outer/gateway/http/app-socket-handler"
import { contractRevisionRefusedSocketResponse } from "#outer/gateway/http/contract-revision"
import { runRpcSocket } from "#outer/gateway/http/socket-rpc"
import {
  hostRuntimeSocketCanUseActiveRuntime,
  runtimeSocketEventEndsRuntime,
  runtimeSocketEventIsLifecycle,
  runtimeSocketEventIsUserNotice,
  runtimeSocketRuntimeChange,
  runtimeSocketShouldDeliverEvent,
  runtimeTokenMatchesCurrentRuntime,
} from "#outer/gateway/http/runtime-socket-state"
import {
  resolveSocketCredential,
  type SocketCredential,
  socketUpgradeResponse,
} from "#outer/gateway/http/socket-auth"
import type { GatewaySocketConnection } from "#outer/gateway/http/types"

const declaredRuntimeEventPayloads = new Map<string, Schema.Decoder<unknown>>(
  Object.entries(RUNTIME_EVENT_PAYLOAD_SCHEMAS),
)

function carriesOnlyDeclaredPayload(event: RuntimeEventEnvelope) {
  const declared = declaredRuntimeEventPayloads.get(event.type)
  return (
    declared !== undefined &&
    Option.isSome(
      Schema.decodeUnknownOption(declared)(event.properties ?? {}, {
        onExcessProperty: "error",
      }),
    )
  )
}

const MAX_RUNTIME_SOCKET_SENT_EVENT_IDS = 2_000

function runtimeSocketMarkEventSent(
  sentEventIds: Set<string>,
  eventId: string,
): boolean {
  if (sentEventIds.has(eventId)) return false
  sentEventIds.add(eventId)
  if (sentEventIds.size > MAX_RUNTIME_SOCKET_SENT_EVENT_IDS) {
    const first = sentEventIds.values().next()
    if (!first.done) {
      sentEventIds.delete(first.value)
    }
  }
  return true
}

type SocketPath = "runtime" | "app"

export function handleRuntimeSocket(
  request: HttpServerRequest.HttpServerRequest,
) {
  return handleGatewaySocket(request, "runtime")
}

export function handleAppSocket(request: HttpServerRequest.HttpServerRequest) {
  return handleGatewaySocket(request, "app")
}

function handleGatewaySocket(
  request: HttpServerRequest.HttpServerRequest,
  path: SocketPath,
) {
  return Effect.gen(function* () {
    const url = requestUrl(request)
    const revision = contractRevisionVerdict(
      parseContractRevision(url.searchParams.get(CONTRACT_REVISION_QUERY)),
    )
    if (revision.kind === "refuse")
      return contractRevisionRefusedSocketResponse(revision.refusal)
    const contract =
      revision.kind === "translate"
        ? makeContractSocketTranslator({
            socket: path,
            app: revision.app,
            gateway: CONTRACT_REVISION,
          })
        : null
    const numbered =
      (revision.kind === "translate" ? revision.app : CONTRACT_REVISION) >=
      GATEWAY_SOCKET_NUMBERED_FROM_REVISION
    const credential = yield* resolveSocketCredential(request, url)
    if (credential === null) return HttpServerResponse.empty({ status: 401 })
    return credential.kind === "app"
      ? yield* serveAppSocket({ credential, contract, numbered })
      : yield* serveRuntimeSocket({ credential, contract, numbered })
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(HttpServerResponse.empty({ status: 401 })),
    ),
  )
}

function serveRuntimeSocket(input: {
  readonly credential: Extract<SocketCredential, { readonly kind: "runtime" }>
  readonly contract: ContractSocketTranslator | null
  readonly numbered: boolean
}) {
  return Effect.gen(function* () {
    const { contract } = input
    const authBinding = input.credential.binding
    const runtimeSocketClientKind = input.credential.clientKind
    const leaseTokenId =
      authBinding.auth.authPrincipal === "runtime"
        ? authBinding.auth.tokenId
        : null
    const usersRepo = yield* OuterUsersRepository
    const leaseIsCurrent = () =>
      leaseTokenId === null
        ? Effect.succeed(true)
        : runtimeTokenLeaseIsCurrent(leaseTokenId).pipe(
            Effect.provideService(OuterUsersRepository, usersRepo),
          )
    if (!(yield* leaseIsCurrent())) {
      return HttpServerResponse.empty({ status: 401 })
    }
    const userRuntime = yield* UserRuntimeService
    const disconnectContext = yield* Effect.context()
    const runtimeSocketConnectionId = `runtime-socket:${crypto.randomUUID()}`
    const currentRuntime = yield* userRuntime.get(authBinding.auth.personId)
    if (
      !currentRuntime ||
      !runtimeTokenMatchesCurrentRuntime({
        tokenRuntimeInstanceId: authBinding.runtimeInstanceId,
        currentRuntime,
      })
    ) {
      return HttpServerResponse.empty({ status: 401 })
    }
    const commands = yield* RuntimeCommandService
    const uploads = yield* PairedUploadService
    const eventBus = yield* GatewayEventBus
    const isHostRuntimeSocket =
      authBinding.transportMode === "direct" &&
      !authBinding.auth.fleetSession &&
      runtimeSocketClientKind === "runtime"
    if (isHostRuntimeSocket && currentRuntime.runtimeInstanceId) {
      yield* userRuntime
        .reportReady({
          personId: authBinding.auth.personId,
          runtimeInstanceId: currentRuntime.runtimeInstanceId,
          socketConnectionId: runtimeSocketConnectionId,
          socketClientKind: runtimeSocketClientKind,
        })
        .pipe(Effect.ignore)
    }
    const runtimeInstanceIdRef = yield* Ref.make(
      currentRuntime.runtimeInstanceId,
    )
    const rebinding = yield* Semaphore.make(1)
    const pairingRepo = yield* Effect.serviceOption(
      OuterComputerPairingRepository,
    )
    const requireCurrentSocketAuth = () =>
      Effect.gen(function* () {
        if (!(yield* leaseIsCurrent())) {
          return yield* Effect.fail(
            new Error("The sign-in this socket was leased under was revoked"),
          )
        }
        if (
          authBinding.auth.authPrincipal === "computer_token" &&
          authBinding.auth.computerPairId &&
          Option.isSome(pairingRepo)
        ) {
          const pair = yield* pairingRepo.value
            .getPairedComputerByPairId(authBinding.auth.computerPairId)
            .pipe(Effect.orElseSucceed(() => null))
          if (pair === null || pair.status !== "active") {
            return yield* Effect.fail(
              new Error(
                "The paired computer for this socket is no longer active",
              ),
            )
          }
        }
        const current: GatewayAuthContext = authBinding.auth.fleetSession
          ? yield* currentFleetRuntimeSocketAuth(authBinding.auth)
          : authBinding.auth
        return current
      })
    const serverConnected = (
      eventId: string,
      runtimeInstanceId: string | null,
    ) =>
      jsonRpcNotification("runtime.event", {
        event: createRuntimeEvent({
          eventId,
          type: "server.connected",
          occurredAt: nowIso(),
          personId: authBinding.auth.personId,
          source: "runtime_socket",
          requestId: runtimeSocketConnectionId,
          properties: {
            runtimeInstanceId,
            socketConnectionId: runtimeSocketConnectionId,
            socketClientKind: runtimeSocketClientKind,
            authPersonId: authBinding.auth.personId,
            authPrincipal:
              authBinding.auth.authPrincipal === "room_token"
                ? "runtime"
                : authBinding.auth.authPrincipal,
            transportMode: authBinding.transportMode,
          },
        }),
      })
    const connectionRef = yield* Ref.make<GatewaySocketConnection | null>(null)
    const followRuntime = () =>
      rebinding.withPermits(1)(
        Effect.gen(function* () {
          const activeRuntime = yield* userRuntime.get(
            authBinding.auth.personId,
          )
          const change = runtimeSocketRuntimeChange({
            activeRuntime,
            runtimeInstanceId: yield* Ref.get(runtimeInstanceIdRef),
            socketClientKind: runtimeSocketClientKind,
          })
          if (change === "rebind" && activeRuntime?.runtimeInstanceId) {
            yield* Ref.set(
              runtimeInstanceIdRef,
              activeRuntime.runtimeInstanceId,
            )
            const connection = yield* Ref.get(connectionRef)
            connection?.sendJson(
              serverConnected(
                `${runtimeSocketConnectionId}:server-connected:${activeRuntime.runtimeInstanceId}`,
                activeRuntime.runtimeInstanceId,
              ),
            )
          }
          return { change, activeRuntime }
        }),
      )
    const socketCanUseRuntime = () =>
      Effect.gen(function* () {
        const { change, activeRuntime } = yield* followRuntime()
        if (!isHostRuntimeSocket) return change !== "close"
        return hostRuntimeSocketCanUseActiveRuntime({
          activeRuntime,
          runtimeInstanceId: yield* Ref.get(runtimeInstanceIdRef),
          socketConnectionId: runtimeSocketConnectionId,
        })
      })
    const socketRuntimeIsCurrent = () =>
      Effect.gen(function* () {
        yield* requireCurrentSocketAuth()
        return yield* socketCanUseRuntime()
      })
    const rejectStaleRuntimeFrame = (
      connection: GatewaySocketConnection,
      requestId: JsonRpcId,
    ) => {
      connection.sendJson({
        ...jsonRpcError({
          id: requestId,
          code: RuntimeRpcCustomErrorCode.runtimeInstanceMismatch,
          message: "Runtime command socket instance mismatch",
        }),
      })
    }
    const uploadAuthority = (
      currentAuth: GatewayAuthContext,
    ): PairedUploadAuthority => ({
      personId: currentAuth.personId,
      ownerPrincipal: personRef(currentAuth.personId),
      connectionId: currentAuth.fleetSession
        ? (currentAuth.appConnectionId ?? "")
        : OWNER_UPLOAD_CONNECTION_ID,
      approvedSpaceIds: currentAuth.fleetSession
        ? new Set(currentAuth.appSpaceIds ?? [])
        : null,
    })
    if (authBinding.auth.fleetSession)
      yield* superviseFleetSocketAuthority({
        connection: Ref.get(connectionRef),
        authorize: requireCurrentSocketAuth(),
      })
    const watchedSpacesRef = yield* Ref.make<ReadonlyMap<string, string>>(
      new Map(),
    )
    const sentEventIds = new Set<string>()
    const spaceViews = yield* makeSpaceViewWatch({
      personId: authBinding.auth.personId,
      connection: Ref.get(connectionRef),
    })
    const sendRuntimeEventFrameOnce = (
      connection: GatewaySocketConnection,
      event: RuntimeEventEnvelope,
      lane: "live" | "notice",
      resolvedAuth?: Effect.Success<
        ReturnType<typeof requireCurrentSocketAuth>
      >,
    ) =>
      Effect.gen(function* () {
        const currentAuth = resolvedAuth ?? (yield* requireCurrentSocketAuth())
        if (
          currentAuth.fleetSession &&
          !(yield* authorizeFleetRuntimeEvent(currentAuth, event))
        )
          return
        if (
          (event.type.startsWith("runtime.interaction.") ||
            event.type.startsWith("runtime.mcp_elicitation.")) &&
          !carriesOnlyDeclaredPayload(event)
        ) {
          yield* Effect.logWarning(
            `The runtime socket did not show ${event.type} event ${event.eventId}: its properties are not exactly the payload its contract declares.`,
          )
          return
        }
        if (!runtimeSocketMarkEventSent(sentEventIds, event.eventId)) return
        const frame = jsonRpcNotification("runtime.event", { event })
        if (lane === "live") connection.sendLive(frame)
        else connection.sendJson(frame)
      })
    yield* eventBus.subscribe({ personId: authBinding.auth.personId }).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const connection = yield* Ref.get(connectionRef)
          if (!connection || connection.closed) return
          if (
            event.type === RUNTIME_EVENT_ACCESS_TOKEN_REVOKED &&
            event.personId === authBinding.auth.personId
          ) {
            if (yield* leaseIsCurrent()) return
            connection.revoke(
              1008,
              "authentication_revoked",
              jsonRpcNotification("goaway", {
                code: "authentication_revoked",
                message: "The sign-in this socket was leased under was revoked",
              }),
            )
            return
          }
          if (
            runtimeSocketEventIsLifecycle({
              event,
              personId: authBinding.auth.personId,
            }) &&
            (runtimeSocketEventEndsRuntime({
              event,
              runtimeInstanceId: yield* Ref.get(runtimeInstanceIdRef),
            }) ||
              (yield* followRuntime()).change === "close")
          ) {
            connection.sendJson(
              jsonRpcNotification("goaway", {
                code: "runtime_instance_mismatch",
                message: "Runtime command socket instance mismatch",
              }),
            )
            connection.close(1012, "runtime_instance_mismatch")
            return
          }
          const authority = yield* Effect.exit(requireCurrentSocketAuth())
          if (authority._tag === "Failure") {
            connection.revoke(1008, "fleet_authority_revoked")
            return
          }

          yield* spaceViews.observe(event)
          const watchedSpaceIds = new Set(
            (yield* Ref.get(watchedSpacesRef)).values(),
          )
          if (
            !runtimeSocketShouldDeliverEvent({
              event,
              personId: authBinding.auth.personId,
              watchedSpaceIds,
            })
          ) {
            return
          }
          yield* sendRuntimeEventFrameOnce(
            connection,
            event,
            runtimeSocketEventIsUserNotice({
              event,
              personId: authBinding.auth.personId,
            })
              ? "notice"
              : "live",
            authority.value,
          )
        }),
      ),
      Effect.forkScoped,
    )
    const handle = (
      connection: GatewaySocketConnection,
      request: RuntimeRpcClientMessage,
    ) =>
      Effect.gen(function* () {
        const currentAuth = yield* requireCurrentSocketAuth().pipe(
          Effect.tapError(() =>
            Effect.sync(() =>
              connection.revoke(1008, "fleet_authority_revoked"),
            ),
          ),
        )
        if (currentAuth.fleetSession)
          yield* authorizeFleetRuntimeMessage({ auth: currentAuth, request })
        return yield* answerRuntimeRequest(
          connection,
          request,
          currentAuth,
        ).pipe(Effect.provideService(GatewayRequestAuth, { auth: currentAuth }))
      })
    const answerRuntimeRequest = (
      connection: GatewaySocketConnection,
      request: RuntimeRpcClientMessage,
      currentAuth: GatewayAuthContext,
    ) =>
      Effect.gen(function* () {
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
                taskViews: false,
                spaceViews: !authBinding.auth.fleetSession,
                uploads: true,
              },
            }
          }
          case "ping": {
            if (isHostRuntimeSocket && currentRuntime.runtimeInstanceId) {
              yield* userRuntime.heartbeat({
                personId: authBinding.auth.personId,
                runtimeInstanceId: currentRuntime.runtimeInstanceId,
                socketConnectionId: runtimeSocketConnectionId,
              })
            }
            return { pong: true }
          }
          case "space.follow": {
            yield* spaceViews.follow(request.params)
            return { followed: true }
          }
          case "space.unfollow": {
            yield* spaceViews.unfollow(request.params.spaceSlug)
            return { unfollowed: true }
          }
          case "space.subscribe": {
            const spaceId = yield* standingSpaceIdOf(
              authBinding.auth.personId,
              request.params.spaceSlug,
            )
            if (Option.isNone(spaceId)) return { subscribed: true }
            const visit = {
              personId: authBinding.auth.personId,
              spaceId: spaceId.value,
            }
            yield* Ref.update(watchedSpacesRef, (spaces) =>
              new Map(spaces).set(request.params.spaceSlug, spaceId.value),
            )
            const startup = yield* spaceStartupSubscriptionStatus(visit)
            yield* sendRuntimeEventFrameOnce(
              connection,
              createRuntimeEvent({
                ...visit,
                type: RUNTIME_EVENT_SPACE_STARTUP,
                source: "space-startup",
                properties: {
                  spaceId: visit.spaceId,
                  ...startup,
                },
              }),
              "live",
            )
            yield* spaceVisited(visit)
            yield* warmVisitedSpace(visit).pipe(Effect.forkDetach)
            return { subscribed: true }
          }
          case "thread.opened": {
            yield* limitedThreadWarm(
              authBinding.auth.personId,
              warmOpenedThread({
                personId: authBinding.auth.personId,
                taskId: request.params.taskId,
              }),
            ).pipe(Effect.forkDetach)
            return { opened: true }
          }
          case "space.unsubscribe": {
            yield* Ref.update(watchedSpacesRef, (spaces) => {
              const next = new Map(spaces)
              next.delete(request.params.spaceSlug)
              return next
            })
            return { unsubscribed: true }
          }
          case "upload.abort": {
            if (!(yield* socketRuntimeIsCurrent())) {
              rejectStaleRuntimeFrame(connection, request.id)
              return runtimeRpcNoResponse
            }
            return yield* uploads.cancel(
              uploadAuthority(currentAuth),
              request.params.uploadId,
            )
          }
          case "upload.chunk": {
            if (!(yield* socketRuntimeIsCurrent())) {
              rejectStaleRuntimeFrame(connection, request.id)
              return runtimeRpcNoResponse
            }
            const { uploadId, ...chunk } = request.params
            return yield* uploads.append(
              uploadAuthority(currentAuth),
              uploadId,
              chunk,
            )
          }
          case "upload.finish": {
            if (!(yield* socketRuntimeIsCurrent())) {
              rejectStaleRuntimeFrame(connection, request.id)
              return runtimeRpcNoResponse
            }
            const { uploadId, ...finish } = request.params
            return yield* uploads.complete(
              uploadAuthority(currentAuth),
              uploadId,
              finish,
            )
          }
          case "upload.start": {
            if (!(yield* socketRuntimeIsCurrent())) {
              rejectStaleRuntimeFrame(connection, request.id)
              return runtimeRpcNoResponse
            }
            return yield* uploads.start(
              uploadAuthority(currentAuth),
              request.params,
            )
          }
          case "events.submit":
          case "events.subscribe":
          case "channels.outbound.subscribe":
          case "channels.outbound.ack":
          case "tools.register_provider":
          case "tool.result":
          case "task.follow":
          case "task.unfollow":
          case "channels.receive.ended":
            return yield* Effect.fail(
              new Error(
                `${request.method} is an app's socket request; open the socket with the app's socket ticket.`,
              ),
            )
          default: {
            if (!(yield* socketCanUseRuntime())) {
              rejectStaleRuntimeFrame(connection, request.id)
              return runtimeRpcNoResponse
            }
            const data = yield* commands.execute({
              action: request.method,
              payload: request.params ?? {},
            })
            if (
              currentAuth.fleetSession &&
              request.method === "interactions.list"
            )
              return yield* filterFleetRuntimeInteractions(currentAuth, data)
            return data
          }
        }
      })
    const upgraded = yield* Effect.orDie((yield* GatewaySocketUpgrade).upgrade)
    yield* runRpcSocket({
      socket: upgraded.socket,
      backpressure: upgraded.backpressure,
      contract,
      numbered: input.numbered,
      fairnessKey: `person:${authBinding.auth.personId}`,
      connection: {
        connectionId: runtimeSocketConnectionId,
        personId: authBinding.auth.personId,
      },
      onOpen(connection) {
        Effect.runSync(Ref.set(connectionRef, connection))
        connection.sendJson(
          serverConnected(
            `${runtimeSocketConnectionId}:server-connected`,
            currentRuntime.runtimeInstanceId,
          ),
        )
        if (leaseTokenId !== null) {
          Effect.runFork(
            leaseIsCurrent().pipe(
              Effect.tap((current) =>
                current || connection.closed
                  ? Effect.void
                  : Effect.sync(() =>
                      connection.revoke(
                        1008,
                        "authentication_revoked",
                        jsonRpcNotification("goaway", {
                          code: "authentication_revoked",
                          message:
                            "The sign-in this socket was leased under was revoked",
                        }),
                      ),
                    ),
              ),
              Effect.provideContext(disconnectContext),
              Effect.ignore,
            ),
          )
        }
      },
      handle,
      onClose() {
        if (!isHostRuntimeSocket) return
        if (!currentRuntime.runtimeInstanceId) return
        const disconnect = userRuntime
          .reportSocketDisconnected({
            personId: authBinding.auth.personId,
            runtimeInstanceId: currentRuntime.runtimeInstanceId,
            socketConnectionId: runtimeSocketConnectionId,
          })
          .pipe(
            Effect.provideService(
              GatewayRequestAuth,
              GatewayRequestAuth.of({ auth: authBinding.auth }),
            ),
            Effect.ignore,
          )
        Effect.runFork(disconnect.pipe(Effect.provide(disconnectContext)))
      },
    }).pipe(
      Effect.provideService(
        GatewayRequestAuth,
        GatewayRequestAuth.of({ auth: authBinding.auth }),
      ),
    )
    return HttpServerResponse.empty(
      socketUpgradeResponse(input.credential.presented),
    )
  })
}
