import {
  decodePeerMessage,
  PeerFieldsNotUnderstood,
} from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import { ComputerLeadPeerReplySchema } from "@outer/gate/contracts/computer-lead"
import { Effect, Result } from "effect"
import { answerLeadAsks, receiveLeadGrants } from "#outer/fleet/computer-lead"
import {
  badRequest,
  fieldsNotUnderstoodResponse,
  jsonResponse,
  readJsonBody,
} from "#outer/gateway/http/responses"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

const decodeLeadPeer = decodePeerMessage("computer-lead.request")

function leadFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A lead request")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeLeadPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.result,
    )
    if (Result.isFailure(asked))
      return asked.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, asked.failure)
        : badRequest(
            request,
            options,
            "Name the person and the seats asked for or granted.",
          )
    const reply = (answer: typeof ComputerLeadPeerReplySchema.Type) =>
      encodePeerReply("computer-lead.reply", answer, request.headers).pipe(
        Effect.map((encoded) => jsonResponse(request, options, encoded)),
      )
    if (asked.success.personId !== checked.auth.personId)
      return yield* reply({
        kind: "refused",
        message: "A computer asks the lead only for its own person's seats.",
      })
    if (asked.success.kind === "ask")
      return yield* reply({
        kind: "answers",
        answers: yield* answerLeadAsks({
          personId: asked.success.personId,
          asker: checked.auth.computerId,
          asks: asked.success.asks,
        }),
      })
    return yield* reply(
      yield* receiveLeadGrants({
        personId: asked.success.personId,
        from: checked.auth.computerId,
        grants: asked.success.grants,
      }),
    )
  })
}

export const computerLeadNonApiRoutes = {
  "computers.computerLead": leadFromPeer,
} satisfies GatewayNonApiHandlers
