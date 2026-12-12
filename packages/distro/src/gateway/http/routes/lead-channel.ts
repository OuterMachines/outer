import {
  LEAD_CHANNEL_CLOSE,
  LEAD_CHANNEL_HELLO_WITHIN_MILLIS,
  LEAD_CHANNEL_SILENT_AFTER_MILLIS,
} from "@outer/gate/contracts/lead-channel"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import { GatewaySocketUpgrade } from "@outer/gate/http"
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
  Queue,
  Schema,
} from "effect"
import { HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"
import { LeadChannelEndpoint } from "#outer/lead/lead-channel-end"
import { unauthorized } from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { socketUpgradeResponse } from "#outer/gateway/http/socket-auth"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  LeadChannels,
  type LeadChannelClose,
  type LeadChannelLeg,
} from "#outer/lead/lead-channels"
import { runSocketRaw } from "@outer/utils/socket"

const BEFORE_HELLO_MOST = 8
const BEFORE_HELLO_BYTES_MOST = 16 * 1024

type Arrived = { joined: boolean }

const closeOf = (
  exit: Exit.Exit<void, Socket.SocketError>,
): LeadChannelClose => {
  if (Exit.isSuccess(exit)) return LEAD_CHANNEL_CLOSE.ended
  const failure = Cause.findErrorOption(exit.cause)
  if (
    Option.isSome(failure) &&
    Socket.isSocketError(failure.value) &&
    failure.value.reason._tag === "SocketCloseError"
  )
    return {
      code: failure.value.reason.code,
      reason: failure.value.reason.closeReason ?? "",
    }
  return { code: 1006, reason: "the connection dropped" }
}

function openLeadChannel(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const direct = context.pathname === "/gateway/v1/lead/direct"
    const accept = direct
      ? yield* (yield* LeadChannelEndpoint).claim(
          request.headers["x-outer-direct"] ?? "",
        )
      : undefined
    if (direct && !accept)
      return unauthorized(
        request,
        options,
        "This channel invitation is no longer pending.",
      )
    let computerId = ""
    if (!direct) {
      const decoded = yield* Schema.decodeUnknownEffect(
        ComputerAuthContextSchema,
      )(context.auth).pipe(Effect.option)
      if (Option.isNone(decoded))
        return unauthorized(
          request,
          options,
          "A channel through the lead is opened only by a paired computer.",
        )
      const auth = decoded.value
      const pair = yield* (yield* OuterComputerPairingRepository)
        .getPairedComputerByPairId(auth.computerPairId)
        .pipe(Effect.orElseSucceed(() => null))
      if (
        pair === null ||
        pair.status !== "active" ||
        pair.revokedAt !== null ||
        pair.peer.computerId !== auth.computerId
      )
        return unauthorized(
          request,
          options,
          "A channel through the lead is opened only by an active paired computer.",
        )
      computerId = auth.computerId
    }
    const channels = yield* LeadChannels
    const upgraded = yield* Effect.orDie((yield* GatewaySocketUpgrade).upgrade)
    const { write } = yield* upgraded.socket.writer
    const MAX_LEAD_CHANNEL_QUEUED_FRAMES = 512
    const MAX_LEAD_CHANNEL_QUEUED_BYTES = 16 * 1024 * 1024
    const frames = yield* Queue.bounded<Uint8Array>(
      MAX_LEAD_CHANNEL_QUEUED_FRAMES,
    )
    let queuedBytes = 0
    const ended = yield* Deferred.make<LeadChannelClose>()
    const heard = { at: yield* Clock.currentTimeMillis }
    const arrived: Arrived = { joined: false }
    const leg: LeadChannelLeg = {
      send: (message) =>
        write(message).pipe(
          Effect.ignore,
          Effect.andThen(
            Effect.suspend(() =>
              upgraded.backpressure.dropped()
                ? Deferred.succeed(ended, {
                    code: 1011,
                    reason: "transport backpressure dropped a channel frame",
                  }).pipe(Effect.asVoid)
                : Effect.void,
            ),
          ),
        ),
      buffered: upgraded.backpressure.buffered,
      close: (close) =>
        write(new Socket.CloseEvent(close.code, close.reason)).pipe(
          Effect.ignore,
        ),
    }
    const reading = runSocketRaw(upgraded.socket, (message) => {
      if (typeof message === "string") {
        Deferred.doneUnsafe(ended, Effect.succeed(LEAD_CHANNEL_CLOSE.protocol))
        return
      }
      if (
        !arrived.joined &&
        (Queue.sizeUnsafe(frames) >= BEFORE_HELLO_MOST ||
          message.byteLength > BEFORE_HELLO_BYTES_MOST)
      ) {
        Deferred.doneUnsafe(ended, Effect.succeed(LEAD_CHANNEL_CLOSE.protocol))
        return
      }
      if (
        queuedBytes + message.byteLength > MAX_LEAD_CHANNEL_QUEUED_BYTES ||
        !Queue.offerUnsafe(frames, message)
      ) {
        Deferred.doneUnsafe(ended, Effect.succeed(LEAD_CHANNEL_CLOSE.protocol))
        return
      }
      queuedBytes += message.byteLength
    }).pipe(
      Effect.exit,
      Effect.flatMap((exit) => Deferred.succeed(ended, closeOf(exit))),
    )
    const serve = Effect.gen(function* () {
      if (accept) {
        arrived.joined = true
        const taken = yield* accept({
          send: leg.send,
          take: Queue.take(frames).pipe(
            Effect.tap((message) =>
              Effect.sync(() => {
                queuedBytes -= message.byteLength
              }),
            ),
          ),
          rest: Queue.clear(frames),
          ended,
          close: (close) =>
            leg
              .close(close)
              .pipe(
                Effect.andThen(Deferred.succeed(ended, close)),
                Effect.asVoid,
              ),
        })
        if (!taken) yield* leg.close(LEAD_CHANNEL_CLOSE.gone)
        else yield* Deferred.await(ended)
        return
      }
      const first = yield* Effect.raceFirst(
        Queue.take(frames).pipe(
          Effect.tap((frame) =>
            Effect.sync(() => {
              queuedBytes = Math.max(0, queuedBytes - frame.byteLength)
            }),
          ),
          Effect.map(Option.some),
        ),
        Deferred.await(ended).pipe(Effect.as(Option.none<Uint8Array>())),
      ).pipe(
        Effect.timeoutOption(Duration.millis(LEAD_CHANNEL_HELLO_WITHIN_MILLIS)),
        Effect.map(Option.flatten),
      )
      if (Option.isNone(first)) {
        yield* leg.close(LEAD_CHANNEL_CLOSE.protocol)
        return
      }
      const arrival = yield* channels.arrive({
        computer: computerId,
        first: first.value,
        leg,
      })
      if (arrival === null) return
      arrived.joined = true
      let closeReason: LeadChannelClose = LEAD_CHANNEL_CLOSE.protocol
      const pump = Effect.forever(
        Effect.uninterruptibleMask((restore) =>
          restore(Queue.take(frames)).pipe(
            Effect.flatMap((message) =>
              Effect.gen(function* () {
                queuedBytes = Math.max(0, queuedBytes - message.byteLength)
                heard.at = yield* Clock.currentTimeMillis
                yield* channels.forward(arrival, message)
              }),
            ),
          ),
        ),
      )
      const watchdog = Effect.forever(
        Effect.gen(function* () {
          yield* Effect.sleep(Duration.seconds(5))
          const now = yield* Clock.currentTimeMillis
          if (now - heard.at <= LEAD_CHANNEL_SILENT_AFTER_MILLIS) return
          yield* leg.close(LEAD_CHANNEL_CLOSE.silent)
          yield* Deferred.succeed(ended, LEAD_CHANNEL_CLOSE.silent)
        }),
      )
      yield* Effect.raceFirst(
        Effect.all([pump, watchdog], {
          concurrency: "unbounded",
          discard: true,
        }).pipe(Effect.as(LEAD_CHANNEL_CLOSE.protocol)),
        Deferred.await(ended),
      ).pipe(
        Effect.tap((close) =>
          Effect.sync(() => {
            closeReason = close
          }),
        ),
        Effect.ensuring(
          Effect.gen(function* () {
            for (const message of yield* Queue.clear(frames)) {
              queuedBytes = Math.max(0, queuedBytes - message.byteLength)
              yield* channels.forward(arrival, message).pipe(Effect.ignore)
            }
            yield* channels.left(arrival, closeReason).pipe(Effect.ignore)
          }),
        ),
      )
    })
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.forkScoped(reading)
        yield* serve
      }),
    )
    return HttpServerResponse.empty(socketUpgradeResponse({}))
  })
}

export const leadChannelNonApiRoutes = {
  "lead.channel": openLeadChannel,
  "lead.direct": openLeadChannel,
} satisfies GatewayNonApiHandlers
