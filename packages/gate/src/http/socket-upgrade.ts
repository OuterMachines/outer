import { BunHttpServerRequest } from "@effect/platform-bun"
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Predicate,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import type { NonEmptyReadonlyArray } from "effect/Array"
import { HttpServerError, HttpServerRequest } from "effect/http"
import { Socket } from "effect/socket"

export const GATEWAY_SOCKET_MAX_MESSAGE_BYTES = 16 * 1024 * 1024
const GATEWAY_SOCKET_MAX_QUEUED_FRAMES = 4_096
const GATEWAY_SOCKET_MAX_QUEUED_BYTES = 32 * 1024 * 1024

function frameByteLength(message: Uint8Array | string): number {
  return typeof message === "string"
    ? Buffer.byteLength(message, "utf8")
    : message.byteLength
}

export type GatewaySocketBackpressure = {
  readonly buffered: () => number
  readonly writable: Effect.Effect<void>
  readonly dropped: () => boolean
}

export type GatewaySynchronousSocket = {
  readonly socket: Socket.Socket
  readonly backpressure: GatewaySocketBackpressure
}

export class GatewaySocketUpgrade extends Context.Service<
  GatewaySocketUpgrade,
  {
    readonly upgrade: Effect.Effect<
      GatewaySynchronousSocket,
      HttpServerError.HttpServerError,
      HttpServerRequest.HttpServerRequest | Scope.Scope
    >
  }
>()("@outer/gate/GatewaySocketUpgrade") {}

type BunGatewaySocketContext = {
  readonly deferred: Deferred.Deferred<BunGatewayWebSocket>
  readonly closed: Deferred.Deferred<void, Socket.SocketError>
  readonly buffer: Array<Uint8Array | string>
  closeError: Socket.SocketError | undefined
  run: (message: Uint8Array | string) => void
  onClose: (error: Socket.SocketError) => void
  drained: () => void
}

type SocketFrames = NonEmptyReadonlyArray<Uint8Array | string>

type BunGatewayWebSocket = {
  readonly data: BunGatewaySocketContext
  readonly sendText: (message: string, compress?: boolean) => number
  readonly sendBinary: (message: Uint8Array, compress?: boolean) => number
  readonly close: (code?: number, reason?: string) => void
  readonly getBufferedAmount: () => number
}

type BunUpgradeServer = {
  readonly upgrade: (
    request: Request,
    options: { readonly data: BunGatewaySocketContext },
  ) => boolean
}

const BunUpgradeRequestSchema = Schema.Struct({
  bunServer: Schema.declare<BunUpgradeServer>(
    (value): value is BunUpgradeServer =>
      Predicate.hasProperty(value, "upgrade") &&
      Predicate.isFunction(value.upgrade),
  ),
})

function upgradeRefused(
  request: HttpServerRequest.HttpServerRequest,
  description: string,
) {
  return new HttpServerError.HttpServerError({
    reason: new HttpServerError.RequestParseError({ request, description }),
  })
}

function bunWebSocketSocket(ws: BunGatewayWebSocket): GatewaySynchronousSocket {
  const semaphore = Semaphore.makeUnsafe(1)
  const waiting = new Set<() => void>()
  let dropped = false
  ws.data.drained = () => {
    const woken = [...waiting]
    waiting.clear()
    for (const wake of woken) wake()
  }
  const write = (chunk: Uint8Array | string | Socket.CloseEvent) =>
    Effect.sync(() => {
      if (Predicate.isString(chunk)) {
        if (ws.sendText(chunk) === 0 && chunk.length > 0) dropped = true
      } else if (Socket.isCloseEvent(chunk)) ws.close(chunk.code, chunk.reason)
      else if (ws.sendBinary(chunk) === 0 && chunk.length > 0) dropped = true
    })
  const writeAll = (chunks: SocketFrames) =>
    Effect.sync(() => {
      for (const chunk of chunks) {
        if (Predicate.isString(chunk)) {
          if (ws.sendText(chunk) === 0 && chunk.length > 0) dropped = true
        } else if (ws.sendBinary(chunk) === 0 && chunk.length > 0)
          dropped = true
      }
    })
  const markClosed = (error: Socket.SocketError) => {
    Deferred.doneUnsafe(ws.data.closed, Exit.fail(error))
  }
  const reader = Effect.gen(function* () {
    yield* Effect.acquireRelease(semaphore.take(1), () => semaphore.release(1))
    const scope = yield* Effect.scope
    let buffer = ws.data.buffer.splice(0)
    let bufferedBytes = buffer.reduce(
      (total, message) => total + frameByteLength(message),
      0,
    )
    let error = ws.data.closeError
    if (error !== undefined && buffer.length === 0) return yield* error
    let waiter:
      | ((effect: Effect.Effect<SocketFrames, Socket.SocketError>) => void)
      | undefined
    const takeBuffer = (): SocketFrames | undefined => {
      const [first, ...rest] = buffer
      if (first === undefined) return undefined
      buffer = []
      bufferedBytes = 0
      return [first, ...rest]
    }
    const wake = () => {
      const resume = waiter
      if (resume === undefined) return
      const frames = takeBuffer()
      if (frames !== undefined) {
        waiter = undefined
        resume(Effect.succeed(frames))
      } else if (error !== undefined) {
        waiter = undefined
        resume(Effect.fail(error))
      }
    }
    ws.data.run = (message) => {
      const nextBytes = bufferedBytes + frameByteLength(message)
      if (
        buffer.length >= GATEWAY_SOCKET_MAX_QUEUED_FRAMES ||
        nextBytes > GATEWAY_SOCKET_MAX_QUEUED_BYTES
      ) {
        const closeError = new Socket.SocketError({
          reason: new Socket.SocketCloseError({ code: 1009 }),
        })
        markClosed(closeError)
        error ??= closeError
        buffer = []
        bufferedBytes = 0
        ws.close(1009, "Inbound message queue exceeded limit")
        wake()
        return
      }
      buffer.push(message)
      bufferedBytes = nextBytes
      wake()
    }
    ws.data.onClose = (closeError) => {
      markClosed(closeError)
      error ??= closeError
      wake()
    }
    yield* Scope.addFinalizerExit(scope, (exit) =>
      Effect.sync(() => {
        error ??= new Socket.SocketError({
          reason: new Socket.SocketCloseError({ code: 1006 }),
        })
        wake()
        ws.data.run = (message) => {
          ws.data.buffer.push(message)
        }
        ws.data.onClose = markClosed
        ws.close(Exit.isSuccess(exit) ? 1000 : 1011)
      }),
    )
    const pull = Effect.callback<SocketFrames, Socket.SocketError>((resume) => {
      const frames = takeBuffer()
      if (frames !== undefined) return resume(Effect.succeed(frames))
      if (error !== undefined) return resume(Effect.fail(error))
      waiter = resume
      return Effect.sync(() => {
        if (waiter === resume) waiter = undefined
      })
    })
    return { pull, upgrade: Socket.SocketUpgradeError.unsupported }
  })
  return {
    socket: Socket.make({
      reader,
      writer: Effect.succeed({ write, writeAll }),
    }),
    backpressure: {
      buffered: () => ws.getBufferedAmount(),
      dropped: () => dropped,
      writable: Effect.raceFirst(
        Effect.callback<void>((resume) => {
          const wake = () => {
            waiting.delete(wake)
            resume(Effect.void)
          }
          waiting.add(wake)
          if (ws.getBufferedAmount() === 0) wake()
          return Effect.sync(() => {
            waiting.delete(wake)
          })
        }),
        Deferred.await(ws.data.closed).pipe(Effect.ignore),
      ),
    },
  }
}

export function gatewaySocketDrained(ws: { readonly data: unknown }) {
  if (
    Predicate.hasProperty(ws.data, "drained") &&
    Predicate.isFunction(ws.data.drained)
  )
    ws.data.drained()
}

export const bunGatewaySocketUpgrade = GatewaySocketUpgrade.of({
  upgrade: Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const server = Schema.decodeUnknownOption(BunUpgradeRequestSchema)(request)
    if (server._tag === "None")
      return yield* Effect.fail(
        upgradeRefused(
          request,
          "The gateway socket upgrade requires the Bun HTTP server.",
        ),
      )
    const buffer: Array<Uint8Array | string> = []
    let preAttachBytes = 0
    const closed = Deferred.makeUnsafe<void, Socket.SocketError>()
    const context: BunGatewaySocketContext = {
      deferred: Deferred.makeUnsafe<BunGatewayWebSocket>(),
      closed,
      buffer,
      closeError: undefined,
      run: (message) => {
        const nextBytes = preAttachBytes + frameByteLength(message)
        if (
          buffer.length >= GATEWAY_SOCKET_MAX_QUEUED_FRAMES ||
          nextBytes > GATEWAY_SOCKET_MAX_QUEUED_BYTES
        ) {
          context.closeError = new Socket.SocketError({
            reason: new Socket.SocketCloseError({ code: 1009 }),
          })
          buffer.length = 0
          preAttachBytes = 0
          Deferred.doneUnsafe(closed, Exit.fail(context.closeError))
          return
        }
        buffer.push(message)
        preAttachBytes = nextBytes
      },
      onClose: (error) => {
        Deferred.doneUnsafe(closed, Exit.fail(error))
      },
      drained: () => undefined,
    }
    if (
      !server.value.bunServer.upgrade(
        BunHttpServerRequest.toBunServerRequest(request),
        { data: context },
      )
    )
      return yield* Effect.fail(
        upgradeRefused(request, "Not an upgradeable ServerRequest"),
      )
    return bunWebSocketSocket(yield* Deferred.await(context.deferred))
  }),
})
