import {
  LEAD_CONNECTION_CLOSE,
  LEAD_CONNECTION_INBOUND_BYTES,
  LEAD_CONNECTION_INBOUND_FRAMES,
  LEAD_CONNECTION_MAX_MESSAGE_BYTES,
} from "@outer/gate/contracts/lead-connection"
import { personRef } from "@outer/gate/contracts/context-identity"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import { getBearerToken } from "@outer/gate"
import { GatewaySocketUpgrade } from "@outer/gate/http"
import { Deferred, Effect, Fiber, Option, Queue, Schema } from "effect"
import { HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"
import { unauthorized } from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { socketUpgradeResponse } from "#outer/gateway/http/socket-auth"
import { revokedComputerProof } from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LeadMembers } from "#outer/lead/lead-members"
import {
  refuseRemovedConnection,
  serveLeadConnection,
} from "#outer/lead/lead-connection-server"
import { asReadOnlySqliteWork } from "#outer/database/sqlite-transaction"
import { runSocketRaw } from "@outer/utils/socket"

function openLeadConnection(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      ComputerAuthContextSchema,
    )(context.auth).pipe(Effect.option)
    if (Option.isNone(decoded)) {
      const revoked = yield* revokedComputerProof(
        getBearerToken(request.headers.authorization) ?? "",
      )
      if (
        revoked !== null &&
        (yield* (yield* LeadMembers).removed({
          computer: revoked.peer.computerId,
          owner: personRef(revoked.personId),
        }))
      )
        return yield* upgradedLeadConnection((socket) =>
          refuseRemovedConnection({
            computer: revoked.peer.computerId,
            personId: revoked.personId,
            ...socket,
          }),
        )
      return unauthorized(
        request,
        options,
        "A connection to the lead is opened only by a paired computer.",
      )
    }
    const auth = decoded.value
    const pair = yield* (yield* OuterComputerPairingRepository)
      .getPairedComputerByPairId(auth.computerPairId)
      .pipe(
        asReadOnlySqliteWork,
        Effect.orElseSucceed(() => null),
      )
    if (
      pair === null ||
      pair.status !== "active" ||
      pair.revokedAt !== null ||
      pair.peer.computerId !== auth.computerId
    )
      return unauthorized(
        request,
        options,
        "A connection to the lead is opened only by an active paired computer.",
      )
    return yield* upgradedLeadConnection((socket) =>
      serveLeadConnection({ auth, ...socket }),
    )
  })
}

type SocketEndedWith = { code: number | null }

function upgradedLeadConnection<R>(
  serve: (socket: {
    readonly send: (text: string) => Effect.Effect<void>
    readonly close: (close: {
      readonly code: number
      readonly reason: string
    }) => Effect.Effect<void>
    readonly backpressure: {
      readonly buffered: () => number
      readonly writable: Effect.Effect<void>
      readonly dropped: () => boolean
    }
    readonly frames: Queue.Queue<string>
    readonly inbound: { bytes: number }
    readonly ended: Deferred.Deferred<void>
    readonly endedWith: SocketEndedWith
  }) => Effect.Effect<void, never, R>,
) {
  return Effect.gen(function* () {
    const upgraded = yield* Effect.orDie((yield* GatewaySocketUpgrade).upgrade)
    const { write } = yield* upgraded.socket.writer
    const frames = yield* Queue.bounded<string>(LEAD_CONNECTION_INBOUND_FRAMES)
    const ended = yield* Deferred.make<void>()
    const overflow = yield* Deferred.make<{
      readonly code: number
      readonly reason: string
    }>()
    const inbound = { bytes: 0 }
    const endedWith: SocketEndedWith = { code: null }
    const closeWith = (close: {
      readonly code: number
      readonly reason: string
    }) =>
      write(new Socket.CloseEvent(close.code, close.reason)).pipe(Effect.ignore)
    const connection = yield* Effect.raceAll([
      runSocketRaw(upgraded.socket, (message) => {
        if (typeof message !== "string") return
        const bytes = Buffer.byteLength(message, "utf8")
        if (bytes > LEAD_CONNECTION_MAX_MESSAGE_BYTES) {
          Deferred.doneUnsafe(
            overflow,
            Effect.succeed(LEAD_CONNECTION_CLOSE.tooLarge),
          )
          return
        }
        if (
          inbound.bytes + bytes > LEAD_CONNECTION_INBOUND_BYTES ||
          !Queue.offerUnsafe(frames, message)
        ) {
          Deferred.doneUnsafe(
            overflow,
            Effect.succeed(LEAD_CONNECTION_CLOSE.backlog),
          )
          return
        }
        inbound.bytes += bytes
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (
              Socket.isSocketError(error) &&
              error.reason._tag === "SocketCloseError"
            )
              endedWith.code = error.reason.code
          }),
        ),
        Effect.ignore,
        Effect.ensuring(Deferred.succeed(ended, undefined)),
      ),
      Deferred.await(overflow).pipe(
        Effect.flatMap(closeWith),
        Effect.andThen(Deferred.succeed(ended, undefined)),
      ),
      serve({
        send: (text) => write(text).pipe(Effect.ignore),
        close: closeWith,
        backpressure: upgraded.backpressure,
        frames,
        inbound,
        ended,
        endedWith,
      }),
    ]).pipe(Effect.forkDetach)
    yield* Fiber.join(connection)
    return HttpServerResponse.empty(socketUpgradeResponse({}))
  })
}

export const leadConnectionNonApiRoutes = {
  "lead.connection": openLeadConnection,
} satisfies GatewayNonApiHandlers
