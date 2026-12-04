import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import { GatewaySocketUpgrade } from "@outer/gate/http"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Deferred, Effect, Option, Queue, Schema } from "effect"
import { HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"
import {
  acceptFeedSocket,
  encodeFeedSocketWaiting,
  FEED_SOCKET_WAITING,
  FEED_SOCKET_WAITING_STATUS,
  feedSocketWaitsUntil,
} from "#outer/fleet/feed-socket"
import { gatewayStoodDown } from "#outer/fleet/gateway-instance"
import {
  answerPeerProtocol,
  askedPeerProtocol,
} from "#outer/fleet/peer-protocol"
import { jsonResponse, unauthorized } from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { socketUpgradeResponse } from "#outer/gateway/http/socket-auth"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { runSocketRaw } from "@outer/utils/socket"

function openFeedSocket(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      ComputerAuthContextSchema,
    )(context.auth).pipe(Effect.option)
    if (Option.isNone(decoded))
      return unauthorized(
        request,
        options,
        "A feed socket is opened only by a paired computer.",
      )
    const auth = decoded.value
    const database = yield* SqliteGatewayDatabase
    const local = yield* (yield* LocalComputerIdentity).current()
    const protocol = yield* answerPeerProtocol({
      database,
      headers: request.headers,
      asking: auth.computerId,
      answering: Effect.succeed(local.computerId),
    })
    if (protocol !== null) return jsonResponse(request, options, protocol, 426)
    const stoodDown = gatewayStoodDown()
    if (Option.isSome(stoodDown))
      return jsonResponse(
        request,
        options,
        { code: "copy_stood_down", message: stoodDown.value.sentence },
        409,
      )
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
        "A feed socket is opened only by an active paired computer.",
      )
    const waiting = yield* feedSocketWaitsUntil(database, pair.pairId)
    const now = yield* Clock.currentTimeMillis
    if (Option.isSome(waiting))
      return HttpServerResponse.text(
        yield* encodeFeedSocketWaiting({
          code: FEED_SOCKET_WAITING,
          message:
            "This computer could not read a frame on its last feed socket from the computer asking, so it takes a new socket from it only after a wait.",
        }),
        {
          contentType: "application/json",
          status: FEED_SOCKET_WAITING_STATUS,
          headers: {
            "retry-after": String(
              Math.max(1, Math.ceil((waiting.value - now) / 1000)),
            ),
          },
        },
      )
    const upgraded = yield* Effect.orDie((yield* GatewaySocketUpgrade).upgrade)
    const { write } = yield* upgraded.socket.writer
    const frames = yield* Queue.unbounded<string>()
    const ended = yield* Deferred.make<void>()
    yield* Effect.raceFirst(
      runSocketRaw(upgraded.socket, (message) => {
        if (typeof message === "string") Queue.offerUnsafe(frames, message)
      }).pipe(
        Effect.ignore,
        Effect.ensuring(Deferred.succeed(ended, undefined)),
      ),
      acceptFeedSocket({
        pair,
        auth,
        local: local.computerId,
        agreed: askedPeerProtocol(request.headers),
        link: {
          send: (text) => write(text).pipe(Effect.ignore),
          close: write(new Socket.CloseEvent(1000)).pipe(Effect.ignore),
        },
        frames,
        ended,
      }),
    )
    return HttpServerResponse.empty(socketUpgradeResponse({}))
  })
}

export const fleetFeedSocketNonApiRoutes = {
  "computers.factSync.feed": openFeedSocket,
} satisfies GatewayNonApiHandlers
