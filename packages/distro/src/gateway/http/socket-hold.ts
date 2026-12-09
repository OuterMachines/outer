import type { RuntimeEventEnvelope } from "@outer/gate"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import { Cause, Effect, Option } from "effect"
import {
  GATEWAY_SOCKET_EVENT_BACKLOG_BYTES,
  GATEWAY_SOCKET_EVENT_BACKLOG_CLOSE,
} from "#outer/gateway/http/socket-transport"
import type { GatewaySocketConnection } from "#outer/gateway/http/types"

const GATEWAY_SOCKET_PACED_BYTES = 1024 * 1024

const GATEWAY_SOCKET_HELD_FRAME_LOST_CLOSE = {
  code: 1011,
  reason: "held frame lost",
} as const

type Held = { readonly text: string; readonly bytes: number }

export type GatewaySocketHold = {
  readonly held: Array<Held>
  bytes: number
  users: number
  releasing: boolean
}

export const acquireGatewaySocketHold = (
  current: GatewaySocketHold | undefined,
): GatewaySocketHold => {
  if (current === undefined)
    return { held: [], bytes: 0, users: 1, releasing: false }
  current.users += 1
  return current
}

export const holdGatewaySocketFrame = (
  hold: GatewaySocketHold,
  frame: GatewayRecord | RuntimeEventEnvelope,
  connection: GatewaySocketConnection,
) => {
  const text = JSON.stringify(frame)
  const bytes = Buffer.byteLength(text)
  hold.held.push({ text, bytes })
  hold.bytes += bytes
  if (hold.bytes > GATEWAY_SOCKET_EVENT_BACKLOG_BYTES)
    connection.close(
      GATEWAY_SOCKET_EVENT_BACKLOG_CLOSE.code,
      GATEWAY_SOCKET_EVENT_BACKLOG_CLOSE.reason,
    )
}

const pace = (connection: GatewaySocketConnection) =>
  connection.queued() > GATEWAY_SOCKET_PACED_BYTES
    ? connection.drained
    : Effect.void

export const pacedGatewaySocketSends = <A, B, E, R>(
  connection: GatewaySocketConnection,
  frames: Iterable<A>,
  send: (frame: A) => Effect.Effect<B, E, R>,
) =>
  Effect.gen(function* () {
    for (const frame of frames) {
      yield* pace(connection)
      yield* send(frame)
    }
  })

type HoldRelease<A, B, E, R> = {
  readonly connection: GatewaySocketConnection
  readonly hold: GatewaySocketHold
  readonly decode: (text: string) => Option.Option<A>
  readonly send: (frame: A) => Effect.Effect<B, E, R>
  readonly cleared: () => void
}

const releaseHeld = <A, B, E, R>(input: HoldRelease<A, B, E, R>) =>
  Effect.gen(function* () {
    while (input.hold.releasing) {
      if (input.hold.users !== 0) {
        input.hold.releasing = false
        return
      }
      if (input.hold.held.length === 0 || input.connection.closed) {
        input.hold.releasing = false
        input.cleared()
        return
      }
      yield* pace(input.connection)
      if (input.hold.users !== 0) {
        input.hold.releasing = false
        return
      }
      const next = input.hold.held.shift()
      if (next === undefined) continue
      input.hold.bytes -= next.bytes
      const frame = input.decode(next.text)
      if (Option.isNone(frame)) {
        yield* Effect.logError(
          "A held socket frame could not be read back, so the connection is closed and its client reads again.",
          { bytes: next.bytes },
        )
        input.hold.held.length = 0
        input.hold.bytes = 0
        input.connection.close(
          GATEWAY_SOCKET_HELD_FRAME_LOST_CLOSE.code,
          GATEWAY_SOCKET_HELD_FRAME_LOST_CLOSE.reason,
        )
        continue
      }
      yield* input.send(frame.value)
    }
  }).pipe(
    Effect.interruptible,
    Effect.onError(() =>
      Effect.sync(() => {
        input.hold.releasing = false
        if (input.hold.users === 0) input.cleared()
      }),
    ),
  )

export const releaseGatewaySocketHold = <A, B, E, R>(
  input: HoldRelease<A, B, E, R>,
) =>
  Effect.suspend(() => {
    input.hold.users -= 1
    if (input.hold.releasing) return Effect.void
    input.hold.releasing = true
    return releaseHeld(input).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "Held socket frames could not all be sent, so the connection is closed and its client reads again.",
              cause,
            ).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  input.hold.held.length = 0
                  input.hold.bytes = 0
                  input.connection.close(
                    GATEWAY_SOCKET_HELD_FRAME_LOST_CLOSE.code,
                    GATEWAY_SOCKET_HELD_FRAME_LOST_CLOSE.reason,
                  )
                }),
              ),
            ),
      ),
    )
  })
