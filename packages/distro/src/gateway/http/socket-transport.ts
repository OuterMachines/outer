import { gatewayStandsDown } from "#outer/lead/stand-down"
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  FiberSet,
  Option,
  Predicate,
  Queue,
  Schema,
} from "effect"
import { HttpServerError } from "effect/http"
import { Socket } from "effect/socket"
import type { GatewaySocketConnection } from "#outer/gateway/http/types"
import type { GatewaySocketBackpressure } from "@outer/gate/http"
import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import type { ContractSocketTranslator } from "@outer/gate/contracts/contract-translation"
import { runSocketRaw } from "@outer/utils/socket"

type OutboundFrame = {
  readonly text: string
  readonly bytes: number
  readonly event: boolean
  readonly seq: number
}

export const GATEWAY_SOCKET_NUMBERED_FROM_REVISION = 3

export const GATEWAY_SOCKET_EVENT_BACKLOG_BYTES = 8 * 1024 * 1024

const GATEWAY_SOCKET_UNDELIVERED_REPLY_BYTES = 16 * 1024 * 1024

const GATEWAY_SOCKET_FLUSH_MOST = Duration.seconds(60)

const GATEWAY_SOCKET_WRITABLE_RECHECK = Duration.millis(100)

export const GATEWAY_SOCKET_EVENT_BACKLOG_CLOSE = {
  code: 1008,
  reason: "event backlog exceeded",
} as const

const GATEWAY_SOCKET_REPLY_BACKLOG_CLOSE = {
  code: 1008,
  reason: "reply backlog exceeded",
} as const

const GATEWAY_SOCKET_REQUESTS_IN_FLIGHT = 4

export const GATEWAY_SOCKET_REQUESTS_WAITING = 1024

const GATEWAY_SOCKET_TURN_BUDGET_MILLIS = 4

const GATEWAY_SOCKET_FREE_PING_MILLIS = 1000

type StartWaiter = {
  readonly startOne: () => "started" | "skipped"
  readonly stillWaiting: () => boolean
  queued: boolean
}

const waitingKeys = new Map<string, Array<StartWaiter>>()

let turnPending = false

let iterationSpent = 0

let iterationResetPending = false

const chargeStart = (millis: number) => {
  iterationSpent += millis
  if (iterationResetPending) return
  iterationResetPending = true
  setImmediate(() => {
    iterationResetPending = false
    iterationSpent = 0
  })
}

const scheduleTurn = () => {
  if (turnPending) return
  turnPending = true
  setImmediate(runTurn)
}

const runTurn = () => {
  turnPending = false
  const began = performance.now()
  while (
    waitingKeys.size > 0 &&
    performance.now() - began < GATEWAY_SOCKET_TURN_BUDGET_MILLIS
  ) {
    const front = waitingKeys.entries().next()
    if (front.done === true) break
    const [key, waiters] = front.value
    const next = waiters.shift()
    if (next !== undefined) {
      next.queued = false
      next.startOne()
      if (next.stillWaiting()) waitForStartTurn(key, next)
    }
    const current = waitingKeys.get(key)
    waitingKeys.delete(key)
    if (current !== undefined && current.length > 0)
      waitingKeys.set(key, current)
  }
  chargeStart(performance.now() - began)
  if (waitingKeys.size > 0) scheduleTurn()
}

const mayStartAtOnce = (key: string) =>
  !waitingKeys.has(key) && iterationSpent < GATEWAY_SOCKET_TURN_BUDGET_MILLIS

const waitForStartTurn = (key: string, waiter: StartWaiter) => {
  if (waiter.queued) return
  waiter.queued = true
  const waiters = waitingKeys.get(key)
  if (waiters === undefined) waitingKeys.set(key, [waiter])
  else waiters.push(waiter)
  scheduleTurn()
}

const leaveStartTurns = (key: string, waiter: StartWaiter) => {
  if (!waiter.queued) return
  waiter.queued = false
  const waiters = waitingKeys.get(key)
  if (waiters === undefined) return
  const at = waiters.indexOf(waiter)
  if (at !== -1) waiters.splice(at, 1)
  if (waiters.length === 0) waitingKeys.delete(key)
}

const PING_FRAME_MOST_BYTES = 512

const decodePingProbe = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.optional(Schema.Unknown),
      type: Schema.optional(Schema.Unknown),
    }),
  ),
)

const isPingFrame = (message: string | Uint8Array) =>
  Predicate.isString(message) &&
  message.length <= PING_FRAME_MOST_BYTES &&
  message.includes('"ping"') &&
  Option.exists(
    decodePingProbe(message),
    (frame) => frame.method === "ping" || frame.type === "ping",
  )

const GATEWAY_SOCKET_REQUESTS_WAITING_BYTES = 16 * 1024 * 1024

const messageSize = (message: string | Uint8Array) =>
  Predicate.isString(message) ? message.length : message.byteLength

const GATEWAY_SOCKET_WRITER_FAILED_CLOSE = {
  code: 1011,
  reason: "socket_writer_failed",
} as const

export type GatewaySocketEnding = {
  readonly closedBy: "gateway" | "client" | "transport"
  readonly code: number | null
  readonly reason: string
}

function endingOf<E>(
  exit: Exit.Exit<void, E | Socket.SocketError>,
): GatewaySocketEnding {
  if (Exit.isSuccess(exit))
    return { closedBy: "client", code: null, reason: "" }
  if (Cause.hasInterruptsOnly(exit.cause))
    return exit.cause.reasons.some(
      (reason) =>
        reason._tag === "Interrupt" &&
        reason.annotations.has(HttpServerError.ClientAbort.key),
    )
      ? {
          closedBy: "client",
          code: null,
          reason:
            "the connection went away: the client ended it, or answered no ping for the server's idle timeout",
        }
      : { closedBy: "gateway", code: null, reason: "interrupted" }
  const failure = Cause.findErrorOption(exit.cause)
  if (Option.isNone(failure))
    return { closedBy: "transport", code: null, reason: "defect" }
  const error = failure.value
  if (Socket.SocketError.is(error))
    return error.reason._tag === "SocketCloseError"
      ? {
          closedBy: "client",
          code: error.reason.code,
          reason: error.reason.closeReason ?? "",
        }
      : { closedBy: "transport", code: null, reason: error.reason.message }
  return {
    closedBy: "transport",
    code: null,
    reason: Predicate.isError(error) ? error.message : "handler failed",
  }
}

const BROADCAST_MEMO_CAP = 1024
const broadcastMemo = new Map<string, GatewayUnknownValue>()
const broadcastTexts = new WeakMap<object, string>()

const broadcastText = (frame: JsonObject) =>
  broadcastTexts.get(frame) ?? JSON.stringify(frame)

type GatewaySocketPosition = {
  readonly personId: string
  readonly queuedSeq: () => number
}

const queuedPositions = new Map<string, GatewaySocketPosition>()

export function gatewaySocketPosition(input: {
  readonly connectionId: string
  readonly personId: string
}): GatewaySocketPosition | null {
  const position = queuedPositions.get(input.connectionId)
  return position === undefined || position.personId !== input.personId
    ? null
    : position
}

const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

export function socketMessageToText(message: string | Uint8Array): string {
  return Predicate.isString(message)
    ? message
    : new TextDecoder().decode(message)
}

type JsonObject = { readonly [key: string]: GatewayUnknownValue }

const isJsonObject = (frame: GatewayUnknownValue): frame is JsonObject =>
  Predicate.isObject(frame) && !Array.isArray(frame)

const isNotification = (frame: GatewayUnknownValue): frame is JsonObject =>
  isJsonObject(frame) &&
  Object.hasOwn(frame, "method") &&
  !Object.hasOwn(frame, "id")

const isAnswer = (frame: GatewayUnknownValue): frame is JsonObject =>
  isJsonObject(frame) && Object.hasOwn(frame, "id")

const withSeq = (frame: JsonObject, seq: number) =>
  JSON.stringify(
    Object.hasOwn(frame, "seq") ? { ...frame, seq } : { seq, ...frame },
  )

export function runGatewaySocket<E, R, CloseE = never, CloseR = never>(input: {
  readonly socket: Socket.Socket
  readonly backpressure?: GatewaySocketBackpressure
  readonly numbered: boolean
  readonly connection?: {
    readonly connectionId: string
    readonly personId: string
  }
  readonly onOpen?: (connection: GatewaySocketConnection) => void
  readonly onMessage: (
    connection: GatewaySocketConnection,
    message: string | Uint8Array,
  ) => Effect.Effect<void, E, R>
  readonly onClose?: (
    ending: GatewaySocketEnding,
  ) => void | Effect.Effect<void, CloseE, CloseR>
  readonly onFailure?: (cause: Cause.Cause<E | Socket.SocketError>) => void
  readonly refuse?: (
    connection: GatewaySocketConnection,
    message: string | Uint8Array,
  ) => void
  readonly contract: ContractSocketTranslator | null
  readonly fairnessKey: string
}): Effect.Effect<void, never, R | CloseR> {
  return Effect.gen(function* () {
    const traced = Effect.runSyncWith(yield* Effect.context())
    const translate = (data: GatewayRecord): GatewayUnknownValue => {
      const route = input.contract?.response(data) ?? null
      if (route === null) return data
      const memoized =
        route.memo === null ? undefined : broadcastMemo.get(route.memo)
      return traced(
        Effect.sync(() => {
          if (memoized !== undefined) return memoized
          const translated = route.translate()
          if (translated === null) return null
          if (route.memo !== null) {
            if (isJsonObject(translated.frame))
              broadcastTexts.set(
                translated.frame,
                JSON.stringify(translated.frame),
              )
            broadcastMemo.set(route.memo, translated.frame)
            if (broadcastMemo.size > BROADCAST_MEMO_CAP) {
              const oldest = broadcastMemo.keys().next()
              if (!oldest.done) broadcastMemo.delete(oldest.value)
            }
          }
          return translated.frame
        }).pipe(
          Effect.withSpan("gateway.contract.frame", {
            attributes: {
              memo:
                route.memo === null
                  ? "none"
                  : memoized === undefined
                    ? "miss"
                    : "hit",
            },
          }),
        ),
      )
    }
    const inbound = (message: string | Uint8Array): string | Uint8Array => {
      const translator = input.contract
      if (translator === null) return message
      const decoded = decodeJsonText(socketMessageToText(message))
      if (Option.isNone(decoded)) return message
      const upgraded = translator.request(decoded.value)
      return upgraded === decoded.value ? message : JSON.stringify(upgraded)
    }
    const { write } = yield* input.socket.writer
    const writeNow = (message: string | Socket.CloseEvent) =>
      Effect.runSync(write(message).pipe(Effect.catchCause(() => Effect.void)))
    let handedBytes = 0
    const handedEnds: Array<number> = []
    const outbound: Array<OutboundFrame> = []
    const queuedReplySizes: Array<number> = []
    let queuedReplyHead = 0
    const clearReplySizes = () => {
      queuedReplySizes.length = 0
      queuedReplyHead = 0
    }
    const wake = yield* Queue.sliding<true>(1)
    let moved: Deferred.Deferred<void> | null = null
    const largestQueuedEvents: Array<number> = []
    let closed = false
    let flushing: Socket.CloseEvent | null = null
    let flushUntil = 0
    let flushStarted: Deferred.Deferred<void> | null = null
    const writing = () => !closed || flushing !== null
    let ending: GatewaySocketEnding | undefined
    let queuedSeq = 0
    let writtenSeq = 0
    let queuedEventBytes = 0
    let undeliveredReplyBytes = 0
    const backpressure = input.backpressure
    const transportBuffered = () => backpressure?.buffered() ?? 0
    const transportBusy = () => transportBuffered() > 0
    const transportDropped = () => backpressure?.dropped() ?? false
    const signalMoved = () => {
      const waiting = moved
      if (waiting === null) return
      moved = null
      Deferred.doneUnsafe(waiting, Effect.void)
    }
    const writeDirect = (text: string) => {
      handedEnds.length = 0
      writeNow(text)
      if (transportBusy()) {
        handedBytes += Buffer.byteLength(text)
        handedEnds.push(handedBytes)
      }
      signalMoved()
      if (transportDropped() && !closed)
        shutdown(
          new Socket.CloseEvent(
            GATEWAY_SOCKET_EVENT_BACKLOG_CLOSE.code,
            GATEWAY_SOCKET_EVENT_BACKLOG_CLOSE.reason,
          ),
          "discard",
        )
    }
    const writeFrame = (frame: OutboundFrame) => {
      if (!transportBusy()) handedEnds.length = 0
      handedBytes += frame.bytes
      handedEnds.push(handedBytes)
      writeNow(frame.text)
      signalMoved()
      return !transportDropped()
    }
    const behindFrameInFlight = () => {
      const sent = handedBytes - transportBuffered()
      while (handedEnds.length > 0 && (handedEnds[0] ?? 0) <= sent)
        handedEnds.shift()
      const inFlightEnd = handedEnds[0]
      return inFlightEnd === undefined ? 0 : handedBytes - inFlightEnd
    }
    const isOpen = () => !closed
    const acceptingWaits = () => writing() && transportBusy()
    let strandedLogged = false
    const transportAccepting =
      backpressure === undefined
        ? Effect.void
        : Effect.gen(function* () {
            while (acceptingWaits()) {
              const ending = flushing
              if (ending === null) {
                flushStarted ??= Deferred.makeUnsafe<void>()
                const woken = yield* Effect.raceFirst(
                  backpressure.writable,
                  Deferred.await(flushStarted),
                ).pipe(Effect.timeoutOption(GATEWAY_SOCKET_WRITABLE_RECHECK))
                if (
                  Option.isNone(woken) &&
                  !strandedLogged &&
                  outbound.length > 0 &&
                  transportBuffered() === 0
                ) {
                  strandedLogged = true
                  yield* Effect.logWarning(
                    "A gateway socket's transport drained without its drain signal while frames waited; the writer's timed re-check found it and writes on.",
                    { queuedFrames: outbound.length },
                  )
                }
                continue
              }
              const left = flushUntil - (yield* Clock.currentTimeMillis)
              const woke =
                left > 0
                  ? yield* backpressure.writable.pipe(
                      Effect.timeoutOption(
                        Math.min(
                          left,
                          Duration.toMillis(GATEWAY_SOCKET_FLUSH_MOST),
                        ),
                      ),
                    )
                  : Option.none()
              if (
                Option.isNone(woke) &&
                (yield* Clock.currentTimeMillis) >= flushUntil &&
                flushing === ending
              ) {
                endFlush(ending)
                return
              }
            }
          })
    const sentBytes = () => handedBytes - transportBuffered()
    const drained: Effect.Effect<void> = Effect.suspend(() => {
      const target = handedBytes + queuedEventBytes + undeliveredReplyBytes
      return Effect.gen(function* () {
        while (isOpen() && sentBytes() < target) {
          if (outbound.length > 0) {
            moved ??= Deferred.makeUnsafe<void>()
            yield* Deferred.await(moved)
          } else if (backpressure !== undefined)
            yield* backpressure.writable.pipe(
              Effect.timeoutOption(GATEWAY_SOCKET_WRITABLE_RECHECK),
            )
          else return
        }
      })
    })
    const shutdown = (
      closeEvent: Socket.CloseEvent,
      delivery: "flush" | "write-now" | "discard",
    ) => {
      if (closed) return
      closed = true
      ending ??= {
        closedBy: "gateway",
        code: closeEvent.code,
        reason: closeEvent.reason ?? "",
      }
      if (
        backpressure !== undefined &&
        delivery !== "write-now" &&
        ((delivery === "flush" && outbound.length > 0) || transportBusy())
      ) {
        if (delivery === "discard") {
          outbound.length = 0
          clearReplySizes()
          queuedEventBytes = 0
          undeliveredReplyBytes = 0
          largestQueuedEvents.length = 0
        }
        flushing = closeEvent
        flushUntil = Date.now() + Duration.toMillis(GATEWAY_SOCKET_FLUSH_MOST)
        if (flushStarted !== null)
          Deferred.doneUnsafe(flushStarted, Effect.void)
        signalMoved()
        Effect.runSync(Queue.offer(wake, true))
        return
      }
      const queued = delivery === "discard" ? [] : [...outbound]
      outbound.length = 0
      clearReplySizes()
      queuedEventBytes = 0
      undeliveredReplyBytes = 0
      largestQueuedEvents.length = 0
      for (const frame of queued) if (!writeFrame(frame)) break
      writeNow(closeEvent)
      signalMoved()
      Effect.runSync(Queue.offer(wake, true))
    }
    const endFlush = (closeEvent: Socket.CloseEvent) => {
      flushing = null
      outbound.length = 0
      clearReplySizes()
      queuedEventBytes = 0
      undeliveredReplyBytes = 0
      largestQueuedEvents.length = 0
      writeNow(closeEvent)
      signalMoved()
    }
    const closeWith = (close: {
      readonly code: number
      readonly reason: string
    }) =>
      shutdown(
        new Socket.CloseEvent(close.code, close.reason),
        input.numbered ? "discard" : "flush",
      )
    const written = (frame: OutboundFrame) => {
      if (writeFrame(frame)) {
        if (frame.event) writtenSeq = frame.seq
        return
      }
      if (closed && flushing === null) return
      traced(
        Effect.logWarning(
          "Bun dropped a frame for a gateway socket whose buffer passed its limit; the connection is closed rather than skip it.",
          { bytes: frame.bytes, buffered: transportBuffered() },
        ),
      )
      const backlogClose = new Socket.CloseEvent(
        GATEWAY_SOCKET_EVENT_BACKLOG_CLOSE.code,
        GATEWAY_SOCKET_EVENT_BACKLOG_CLOSE.reason,
      )
      if (flushing === null) shutdown(backlogClose, "discard")
      else endFlush(backlogClose)
    }
    const enqueue = (frame: OutboundFrame) => {
      if (outbound.length === 0 && !transportBusy()) {
        written(frame)
        return
      }
      outbound.push(frame)
      if (frame.event) {
        queuedEventBytes += frame.bytes
        while ((largestQueuedEvents.at(-1) ?? Infinity) < frame.bytes)
          largestQueuedEvents.pop()
        largestQueuedEvents.push(frame.bytes)
      } else {
        undeliveredReplyBytes += frame.bytes
        queuedReplySizes.push(frame.bytes)
      }
      Effect.runSync(Queue.offer(wake, true))
    }
    const pushEvent = (frame: JsonObject) => {
      const seq = queuedSeq + 1
      const text = input.numbered ? withSeq(frame, seq) : broadcastText(frame)
      if (outbound.length === 0 && !transportBusy()) {
        queuedSeq = seq
        writtenSeq = seq
        writeDirect(text)
        return true
      }
      const bytes = Buffer.byteLength(text)
      const behind = queuedEventBytes + behindFrameInFlight()
      const largest = Math.max(largestQueuedEvents[0] ?? 0, bytes)
      if (
        behind > 0 &&
        behind + bytes - largest > GATEWAY_SOCKET_EVENT_BACKLOG_BYTES
      ) {
        traced(
          Effect.logWarning(
            "A gateway socket client fell more than 8 MiB of events behind; its connection is closed and it connects again.",
            { queuedFrames: outbound.length, behind },
          ),
        )
        closeWith(GATEWAY_SOCKET_EVENT_BACKLOG_CLOSE)
        return false
      }
      queuedSeq = seq
      enqueue({ text, bytes, event: true, seq })
      return true
    }
    const oldestQueuedReplyBytes = () => queuedReplySizes[queuedReplyHead] ?? 0
    const answer = (frame: JsonObject, startSeq: number) => {
      const text = input.numbered
        ? withSeq(frame, startSeq)
        : JSON.stringify(frame)
      const bytes = Buffer.byteLength(text)
      if (
        undeliveredReplyBytes > 0 &&
        undeliveredReplyBytes - oldestQueuedReplyBytes() + bytes >
          GATEWAY_SOCKET_UNDELIVERED_REPLY_BYTES
      ) {
        closeWith(GATEWAY_SOCKET_REPLY_BACKLOG_CLOSE)
        return false
      }
      enqueue({
        text,
        bytes,
        event: false,
        seq: 0,
      })
      return true
    }
    const send = (data: GatewayRecord, startSeq: number) => {
      if (closed) return false
      const notification = isNotification(data)
      const reply = !notification && isAnswer(data)
      const frame = translate(data)
      if (frame === null) return true
      if (isJsonObject(frame)) {
        if (notification) return pushEvent(frame)
        if (reply) return answer(frame, startSeq)
      }
      const text = JSON.stringify(frame)
      enqueue({
        text,
        bytes: Buffer.byteLength(text),
        event: false,
        seq: 0,
      })
      return true
    }
    const revoke = (code: number, reason: string, goaway?: GatewayRecord) => {
      outbound.length = 0
      clearReplySizes()
      queuedEventBytes = 0
      undeliveredReplyBytes = 0
      largestQueuedEvents.length = 0
      if (closed) return
      queuedSeq = writtenSeq
      if (goaway !== undefined) send(goaway, writtenSeq)
      shutdown(new Socket.CloseEvent(code, reason), "flush")
    }
    const connectionAt = (startSeq: number): GatewaySocketConnection => ({
      get closed() {
        return closed
      },
      drained,
      queued: () =>
        queuedEventBytes + undeliveredReplyBytes + transportBuffered(),
      sendJson: (data) => send(data, startSeq),
      sendLive: (data) => send(data, startSeq),
      close(code, reason) {
        shutdown(new Socket.CloseEvent(code, reason), "flush")
      },
      revoke,
    })
    const connection = connectionAt(0)
    const registered = input.connection
    if (registered !== undefined)
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          queuedPositions.set(registered.connectionId, {
            personId: registered.personId,
            queuedSeq: () => queuedSeq,
          }),
        ),
        () =>
          Effect.sync(() => queuedPositions.delete(registered.connectionId)),
      )

    yield* Effect.gen(function* () {
      yield* Queue.take(wake)
      while (writing() && outbound.length > 0) {
        yield* transportAccepting
        const next = outbound.shift()
        if (!writing() || next === undefined) continue
        if (next.event) queuedEventBytes -= next.bytes
        else {
          undeliveredReplyBytes -= next.bytes
          queuedReplyHead += 1
          if (
            queuedReplyHead > 1024 &&
            queuedReplyHead * 2 > queuedReplySizes.length
          ) {
            queuedReplySizes.splice(0, queuedReplyHead)
            queuedReplyHead = 0
          }
        }
        if (next.event && largestQueuedEvents[0] === next.bytes)
          largestQueuedEvents.shift()
        written(next)
      }
      if (flushing !== null && outbound.length === 0) {
        yield* transportAccepting
        const finished = flushing
        if (finished !== null) endFlush(finished)
      }
    }).pipe(
      Effect.forever,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logError(
              "A gateway socket writer failed; the connection is closed.",
              { reason: Cause.pretty(cause) },
            ).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  const failed = new Socket.CloseEvent(
                    GATEWAY_SOCKET_WRITER_FAILED_CLOSE.code,
                    GATEWAY_SOCKET_WRITER_FAILED_CLOSE.reason,
                  )
                  if (flushing === null) shutdown(failed, "write-now")
                  else endFlush(failed)
                }),
              ),
            ),
      ),
      Effect.forkScoped,
    )

    const waitingRequests: Array<string | Uint8Array> = []
    let waitingRequestBytes = 0
    let requestsInFlight = 0
    const requestFibers = yield* FiberSet.make<void, never>()
    const runRequest = yield* FiberSet.runtime(requestFibers)<R>()
    const runHandler = (
      message: string | Uint8Array,
      ended: () => void = () => undefined,
    ) =>
      runRequest(
        input.onMessage(connectionAt(queuedSeq), inbound(message)).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.sync(() => input.onFailure?.(cause)),
          ),
          Effect.ensuring(Effect.sync(ended)),
        ),
      )
    const startRequest = (message: string | Uint8Array) => {
      requestsInFlight += 1
      runHandler(message, () => {
        requestsInFlight -= 1
        askForStartTurn()
      })
    }
    const startWaiter: StartWaiter = {
      queued: false,
      startOne: () => {
        const next = waitingRequests[0]
        if (
          closed ||
          next === undefined ||
          requestsInFlight >= GATEWAY_SOCKET_REQUESTS_IN_FLIGHT
        )
          return "skipped"
        waitingRequests.shift()
        waitingRequestBytes -= messageSize(next)
        startRequest(next)
        return "started"
      },
      stillWaiting: () =>
        !closed &&
        waitingRequests.length > 0 &&
        requestsInFlight < GATEWAY_SOCKET_REQUESTS_IN_FLIGHT,
    }
    const askForStartTurn = () => {
      if (closed) {
        waitingRequests.length = 0
        waitingRequestBytes = 0
        leaveStartTurns(input.fairnessKey, startWaiter)
        return
      }
      if (startWaiter.stillWaiting())
        waitForStartTurn(input.fairnessKey, startWaiter)
    }
    let freePingAt = Number.NEGATIVE_INFINITY
    const receiveRequest = (message: string | Uint8Array) => {
      if (closed) return
      const now = Date.now()
      if (
        now - freePingAt >= GATEWAY_SOCKET_FREE_PING_MILLIS &&
        isPingFrame(message)
      ) {
        freePingAt = now
        runHandler(message)
        return
      }
      if (
        waitingRequests.length === 0 &&
        requestsInFlight < GATEWAY_SOCKET_REQUESTS_IN_FLIGHT &&
        mayStartAtOnce(input.fairnessKey)
      ) {
        const began = performance.now()
        startRequest(message)
        chargeStart(performance.now() - began)
        return
      }
      const size = messageSize(message)
      if (
        waitingRequests.length >= GATEWAY_SOCKET_REQUESTS_WAITING ||
        waitingRequestBytes + size > GATEWAY_SOCKET_REQUESTS_WAITING_BYTES
      ) {
        input.refuse?.(connectionAt(queuedSeq), inbound(message))
        return
      }
      waitingRequests.push(message)
      waitingRequestBytes += size
      askForStartTurn()
    }

    yield* gatewayStandsDown.pipe(
      Effect.andThen(
        Effect.sync(() =>
          shutdown(new Socket.CloseEvent(1012, "copy_stood_down"), "write-now"),
        ),
      ),
      Effect.forkScoped,
    )
    yield* runSocketRaw(input.socket, receiveRequest, {
      onOpen: Effect.sync(() => {
        input.onOpen?.(connection)
      }),
    }).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          ending ??= endingOf(exit)
          if (Exit.isFailure(exit)) input.onFailure?.(exit.cause)
        }),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.void,
      ),
      Effect.ensuring(
        Effect.sync(() => {
          closed = true
          flushing = null
          leaveStartTurns(input.fairnessKey, startWaiter)
          signalMoved()
        }).pipe(
          Effect.andThen(FiberSet.clear(requestFibers)),
          Effect.andThen(
            Effect.suspend(() => {
              const cleanup = input.onClose?.(
                ending ?? {
                  closedBy: "gateway",
                  code: null,
                  reason: "interrupted",
                },
              )
              return cleanup === undefined ? Effect.void : cleanup
            }).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.void
                  : Effect.logWarning(
                      "A gateway socket's close cleanup failed; the connection is closed anyway.",
                      cause,
                    ),
              ),
            ),
          ),
        ),
      ),
    )
  }).pipe(Effect.scoped, Effect.orDie)
}
