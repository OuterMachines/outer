import { decodePeerMessage } from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import { Effect, Option } from "effect"
import { SeatHandOver } from "#outer/fleet/seat-hand-over"
import {
  badRequest,
  jsonResponse,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import type {
  GatewayNonApiHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { localTokenAuthError } from "#outer/gateway/http/routes/core"

const decodeHandOver = decodePeerMessage("seat-hand-over.request")

const fromThisComputersDesktop = (input: GatewayRouteInput, what: string) =>
  localTokenAuthError({ ...input, auth: null }) === null
    ? Option.none()
    : Option.some(
        unauthorized(
          input.request,
          input.options,
          `Only the desktop app on this computer ${what}.`,
        ),
      )

export const seatHandOverNonApiRoutes = {
  "desktop.seatsHandOver": (input) =>
    Effect.gen(function* () {
      const refused = fromThisComputersDesktop(
        input,
        "hands its seats to the person's other computers",
      )
      if (Option.isSome(refused)) return refused.value
      const seats = yield* Effect.serviceOption(SeatHandOver)
      if (Option.isNone(seats))
        return notFound(
          input.request,
          input.options,
          "This Gateway holds no seats to hand over.",
        )
      return ok(
        input.request,
        input.options,
        yield* seats.value.handOver("this computer sleeps"),
      )
    }),
  "desktop.seatsTakeBack": (input) =>
    Effect.gen(function* () {
      const refused = fromThisComputersDesktop(
        input,
        "asks back the seats of the Tasks chosen for it",
      )
      if (Option.isSome(refused)) return refused.value
      const seats = yield* Effect.serviceOption(SeatHandOver)
      if (Option.isNone(seats))
        return notFound(
          input.request,
          input.options,
          "This Gateway holds no seats to ask back.",
        )
      yield* seats.value.takeBack("this computer woke")
      return ok(input.request, input.options, { asked: true })
    }),
  "computers.seatsHandedOver": (context) =>
    Effect.gen(function* () {
      const { request, options } = context
      const checked = yield* peerAuthenticated(context, "A seat hand-over")
      if ("refused" in checked) return checked.refused
      const asked = yield* readJsonBody(request).pipe(
        Effect.flatMap((body) =>
          decodeHandOver(body, askedPeerProtocol(request.headers)),
        ),
        Effect.option,
      )
      if (Option.isNone(asked))
        return badRequest(
          request,
          options,
          "Name each seat parked for this computer and where its park is.",
        )
      const seats = yield* Effect.serviceOption(SeatHandOver)
      if (Option.isNone(seats))
        return notFound(request, options, "This Gateway takes no seats.")
      return jsonResponse(
        request,
        options,
        yield* encodePeerReply(
          "seat-hand-over.reply",
          yield* seats.value.received({
            fromComputerId: checked.auth.computerId,
            request: asked.value,
          }),
          request.headers,
        ),
      )
    }),
} satisfies GatewayNonApiHandlers
