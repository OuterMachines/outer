import { RUNTIME_EVENT_SPACE_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import { SharedSpaceRoleSchema } from "@outer/gate/contracts/shared-spaces"
import { GatewayEventBus } from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  Predicate,
  Schema,
} from "effect"
import { outerJoinedRemoteSpaces } from "#outer/database/shared-space-schema"
import type { PeerTls } from "#outer/fleet/peer-dial"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  buildLocalRoomCapabilities,
  executeGuestRoomEgressCall,
} from "#outer/spaces/shared-rooms/guest-room-egress"
import {
  exchangeRemoteRoomSession,
  findJoinedRemoteSpaceRow,
} from "#outer/spaces/shared-rooms/guest-room-proxy"
import {
  RoomServerEgressAbortFrameSchema,
  RoomServerEgressOpenFrameSchema,
  type RoomClientFrame,
} from "#outer/spaces/shared-rooms/room-member-bridge"

type RemoteRoomSocketSignal = {
  readonly spaceId: string
  readonly taskId?: string | undefined
  readonly catalog: boolean
}

type SignalListener = (signal: RemoteRoomSocketSignal) => Effect.Effect<void>

const RoomSocketServerFrameSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("room.ready"),
      spaceId: Schema.String,
      role: SharedSpaceRoleSchema,
    }),
    Schema.Struct({
      type: Schema.Literal("room.changed"),
      spaceId: Schema.String,
      eventType: Schema.String,
      taskId: Schema.optional(Schema.String),
    }),
    Schema.Struct({
      type: Schema.Literal("room.role"),
      spaceId: Schema.String,
      role: SharedSpaceRoleSchema,
    }),
    Schema.Struct({
      type: Schema.Literal("room.revoked"),
      spaceId: Schema.String,
    }),
    RoomServerEgressOpenFrameSchema,
    RoomServerEgressAbortFrameSchema,
  ]),
)

const decodeRoomFrame = Schema.decodeUnknownOption(RoomSocketServerFrameSchema)

type ManagedRoomConnection = {
  readonly key: string
  readonly personId: string
  readonly spaceId: string
  readonly fiber: Fiber.Fiber<void>
  open: boolean
}

const activeConnections = new Map<string, ManagedRoomConnection>()
const signalListeners = new Map<string, Set<SignalListener>>()

function connectionKey(personId: string, spaceId: string): string {
  return `${personId}::${spaceId}`
}

type PinnedWebSocketConstructor = new (
  url: string,
  options: {
    readonly protocols: ReadonlyArray<string>
    readonly tls: PeerTls
  },
) => WebSocket

const takesPinnedOptions = (
  constructor: unknown,
): constructor is PinnedWebSocketConstructor =>
  Predicate.isFunction(constructor)

function wsOriginFromHttp(httpOrigin: string): string {
  if (httpOrigin.startsWith("https://")) {
    return `wss://${httpOrigin.slice("https://".length)}`
  }
  if (httpOrigin.startsWith("http://")) {
    return `ws://${httpOrigin.slice("http://".length)}`
  }
  return httpOrigin
}

function publishSpaceChanged(personId: string, spaceId: string) {
  return Effect.gen(function* () {
    const bus = yield* Effect.serviceOption(GatewayEventBus)
    if (Option.isNone(bus)) return
    yield* bus.value
      .publish(
        createRuntimeEvent({
          personId,
          type: RUNTIME_EVENT_SPACE_CHANGED,
          source: "shared-spaces-socket",
          spaceId,
          properties: { spaceId },
        }),
      )
      .pipe(Effect.ignore)
  })
}

function notifyListeners(
  personId: string,
  spaceId: string,
  signal: RemoteRoomSocketSignal,
) {
  const listeners = signalListeners.get(connectionKey(personId, spaceId))
  if (listeners === undefined || listeners.size === 0) return Effect.void
  return Effect.forEach(
    [...listeners],
    (listener) => listener(signal).pipe(Effect.ignore),
    { concurrency: "unbounded", discard: true },
  )
}

export function isRemoteRoomBridgeConnected(
  personId: string,
  spaceId: string,
): boolean {
  return activeConnections.get(connectionKey(personId, spaceId))?.open === true
}

function runManagedRoomSocketLoop(input: {
  readonly personId: string
  readonly spaceId: string
  readonly state: { open: boolean }
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    let backoffMs = 500

    while (true) {
      input.state.open = false
      const row = yield* findJoinedRemoteSpaceRow(
        input.personId,
        input.spaceId,
      ).pipe(Effect.orElseSucceed(() => null))
      if (row === null) return

      const session = yield* exchangeRemoteRoomSession({
        row,
        wantSocketTicket: true,
        timeoutMs: 6_000,
      }).pipe(Effect.result)

      if (session._tag === "Failure") {
        yield* publishSpaceChanged(input.personId, input.spaceId)
        yield* notifyListeners(input.personId, input.spaceId, {
          spaceId: input.spaceId,
          catalog: true,
        })
        if (session.failure.code === "revoked") {
          yield* Effect.sleep(Duration.millis(8_000))
        } else {
          yield* Effect.sleep(Duration.millis(backoffMs))
          backoffMs = Math.min(5_000, backoffMs * 2)
        }
        continue
      }

      backoffMs = 500
      const ticket = session.success.exchanged.socketTicket
      if (!ticket) {
        yield* Effect.sleep(Duration.millis(2_000))
        continue
      }

      const dialed = session.success.target
      const wsUrl = `${wsOriginFromHttp(dialed.url)}/gateway/v1/rooms/${encodeURIComponent(input.spaceId)}/socket`
      const subprotocol = `outer.room-ticket.v1.${encodeURIComponent(ticket)}`

      const closed = yield* Deferred.make<{ readonly code: number }>()
      const services = yield* Effect.context<SqliteGatewayDatabase>()

      const inFlightEgress = new Map<string, AbortController>()

      const runWithServices = <A, E>(
        effect: Effect.Effect<A, E, SqliteGatewayDatabase>,
      ) => {
        Effect.runFork(Effect.provide(effect, services).pipe(Effect.ignore))
      }

      const runOneSocket = Effect.acquireUseRelease(
        Effect.sync(() => {
          const PinnedWebSocket = WebSocket
          const socket =
            dialed.tls !== undefined && takesPinnedOptions(PinnedWebSocket)
              ? new PinnedWebSocket(wsUrl, {
                  protocols: [subprotocol],
                  tls: dialed.tls,
                })
              : new WebSocket(wsUrl, [subprotocol])
          const sendClientFrame = (frame: RoomClientFrame) => {
            if (socket.readyState !== WebSocket.OPEN) return
            try {
              socket.send(JSON.stringify(frame))
            } catch {
              // Socket closed concurrently.
            }
          }
          const pushCapabilities = () => {
            runWithServices(
              buildLocalRoomCapabilities(input.personId).pipe(
                Effect.tap((capabilities) =>
                  Effect.sync(() => {
                    sendClientFrame(capabilities)
                  }),
                ),
              ),
            )
          }
          socket.addEventListener("open", () => {
            input.state.open = true
            pushCapabilities()
            runWithServices(
              Effect.all([
                publishSpaceChanged(input.personId, input.spaceId),
                notifyListeners(input.personId, input.spaceId, {
                  spaceId: input.spaceId,
                  catalog: true,
                }),
              ]).pipe(Effect.asVoid),
            )
          })
          socket.addEventListener("message", (event) => {
            if (!Predicate.isString(event.data)) return
            const decoded = decodeRoomFrame(event.data)
            if (Option.isNone(decoded)) return
            const frame = decoded.value
            if (frame.type === "room.ready") {
              pushCapabilities()
              return
            }
            if (frame.type === "room.changed") {
              const catalog = frame.eventType === RUNTIME_EVENT_SPACE_CHANGED
              const nextSignal: RemoteRoomSocketSignal =
                frame.taskId === undefined
                  ? { spaceId: input.spaceId, catalog }
                  : { spaceId: input.spaceId, taskId: frame.taskId, catalog }
              runWithServices(
                notifyListeners(input.personId, input.spaceId, nextSignal),
              )
              return
            }
            if (frame.type === "room.role") {
              const nextRole = frame.role
              if (nextRole !== "contributor") {
                for (const controller of inFlightEgress.values()) {
                  controller.abort(new Error("Role downgraded to viewer."))
                }
                inFlightEgress.clear()
              } else {
                pushCapabilities()
              }
              runWithServices(
                Effect.gen(function* () {
                  const nowIso = new Date(
                    yield* Clock.currentTimeMillis,
                  ).toISOString()
                  yield* database.db
                    .update(outerJoinedRemoteSpaces)
                    .set({
                      role: nextRole,
                      status: "connected",
                      updatedAt: nowIso,
                    })
                    .where(
                      and(
                        eq(outerJoinedRemoteSpaces.personId, input.personId),
                        eq(outerJoinedRemoteSpaces.spaceId, input.spaceId),
                      ),
                    )
                  yield* publishSpaceChanged(input.personId, input.spaceId)
                  yield* notifyListeners(input.personId, input.spaceId, {
                    spaceId: input.spaceId,
                    catalog: true,
                  })
                }),
              )
              return
            }
            if (frame.type === "room.revoked") {
              for (const controller of inFlightEgress.values()) {
                controller.abort(new Error("Shared Space access revoked."))
              }
              inFlightEgress.clear()
              runWithServices(
                Effect.gen(function* () {
                  const nowIso = new Date(
                    yield* Clock.currentTimeMillis,
                  ).toISOString()
                  yield* database.db
                    .update(outerJoinedRemoteSpaces)
                    .set({ status: "revoked", updatedAt: nowIso })
                    .where(
                      and(
                        eq(outerJoinedRemoteSpaces.personId, input.personId),
                        eq(outerJoinedRemoteSpaces.spaceId, input.spaceId),
                      ),
                    )
                  yield* publishSpaceChanged(input.personId, input.spaceId)
                  yield* notifyListeners(input.personId, input.spaceId, {
                    spaceId: input.spaceId,
                    catalog: true,
                  })
                }),
              )
              return
            }
            if (frame.type === "room.egress.abort") {
              const controller = inFlightEgress.get(frame.callId)
              if (controller !== undefined) {
                inFlightEgress.delete(frame.callId)
                controller.abort(new Error("Model call canceled by room."))
              }
              return
            }
            if (frame.type === "room.egress.open") {
              const previous = inFlightEgress.get(frame.callId)
              if (previous !== undefined) {
                sendClientFrame({
                  type: "room.egress.error",
                  callId: frame.callId,
                  message: "Duplicate model egress call id.",
                  status: 409,
                })
                return
              }
              if (inFlightEgress.size >= 64) {
                sendClientFrame({
                  type: "room.egress.error",
                  callId: frame.callId,
                  message:
                    "Too many concurrent model egress calls on this room connection.",
                  status: 429,
                })
                return
              }
              const controller = new AbortController()
              inFlightEgress.set(frame.callId, controller)
              runWithServices(
                executeGuestRoomEgressCall({
                  personId: input.personId,
                  spaceId: input.spaceId,
                  frame,
                  sendFrame: sendClientFrame,
                  signal: controller.signal,
                }).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      if (inFlightEgress.get(frame.callId) === controller) {
                        inFlightEgress.delete(frame.callId)
                      }
                    }),
                  ),
                ),
              )
            }
          })
          socket.addEventListener("close", (event) => {
            input.state.open = false
            Deferred.doneUnsafe(
              closed,
              Effect.succeed({ code: event.code ?? 1006 }),
            )
          })
          socket.addEventListener("error", () => {
            input.state.open = false
            Deferred.doneUnsafe(closed, Effect.succeed({ code: 1006 }))
          })
          return socket
        }),
        () => Deferred.await(closed),
        (socket) =>
          Effect.sync(() => {
            input.state.open = false
            for (const controller of inFlightEgress.values()) {
              controller.abort(new Error("Room socket closed."))
            }
            inFlightEgress.clear()
            try {
              if (
                socket.readyState === WebSocket.OPEN ||
                socket.readyState === WebSocket.CONNECTING
              ) {
                socket.close(1000, "closed")
              }
            } catch {
              // Ignore close errors.
            }
          }),
      )

      const result = yield* runOneSocket
      if (result.code === 4403) {
        yield* Effect.sleep(Duration.millis(8_000))
      } else {
        yield* Effect.sleep(Duration.millis(backoffMs))
        backoffMs = Math.min(5_000, backoffMs * 2)
      }
    }
  })
}

export function ensureRemoteRoomConnection(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const key = connectionKey(input.personId, input.spaceId)
    if (activeConnections.has(key)) return
    const state = { open: false }
    let connectionEntry: ManagedRoomConnection | undefined
    const loop = runManagedRoomSocketLoop({
      personId: input.personId,
      spaceId: input.spaceId,
      state,
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (
            connectionEntry !== undefined &&
            activeConnections.get(key) === connectionEntry
          ) {
            activeConnections.delete(key)
          }
        }),
      ),
      Effect.ignore,
    )
    const fiber = yield* Effect.forkDetach(loop)
    connectionEntry = {
      key,
      personId: input.personId,
      spaceId: input.spaceId,
      fiber,
      get open() {
        return state.open
      },
      set open(value: boolean) {
        state.open = value
      },
    }
    activeConnections.set(key, connectionEntry)
  })
}

export function stopRemoteRoomConnection(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const key = connectionKey(input.personId, input.spaceId)
    const existing = activeConnections.get(key)
    if (existing === undefined) return
    activeConnections.delete(key)
    yield* Fiber.interrupt(existing.fiber).pipe(Effect.ignore)
  })
}

export function watchRemoteRoomSocket(input: {
  readonly personId: string
  readonly spaceId: string
  readonly onSignal: SignalListener
}) {
  return Effect.gen(function* () {
    const key = connectionKey(input.personId, input.spaceId)
    yield* ensureRemoteRoomConnection({
      personId: input.personId,
      spaceId: input.spaceId,
    })
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        let listeners = signalListeners.get(key)
        if (listeners === undefined) {
          listeners = new Set()
          signalListeners.set(key, listeners)
        }
        listeners.add(input.onSignal)
      }),
      () => Effect.never,
      () =>
        Effect.sync(() => {
          const listeners = signalListeners.get(key)
          if (listeners !== undefined) {
            listeners.delete(input.onSignal)
            if (listeners.size === 0) signalListeners.delete(key)
          }
        }),
    )
  })
}
