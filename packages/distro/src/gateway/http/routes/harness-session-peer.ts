import {
  decodePeerMessage,
  peerCallKindUnknown,
  PeerFieldsNotUnderstood,
  peerWireFromOlder,
} from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import { Effect, Option, Result } from "effect"
import { keepCarryRefused } from "#outer/fleet/carry-left-behind"
import { pairedComputerOf } from "#outer/fleet/computer-peer-request"
import { answerHarnessSessionFromPeer } from "#outer/fleet/harness-session-carry"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import {
  badRequest,
  fieldsNotUnderstoodResponse,
  jsonResponse,
  peerCallUnknownResponse,
  readJsonBody,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

const decodeSession = decodePeerMessage("harness-session.request")

function harnessSessionFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A harness session")
    if ("refused" in checked) return checked.refused
    const body = yield* readJsonBody(request)
    const unknownCall = peerCallKindUnknown(
      "harness-session.request",
      peerWireFromOlder(
        "harness-session.request",
        askedPeerProtocol(request.headers),
        body,
      ),
    )
    if (unknownCall !== null)
      return peerCallUnknownResponse(
        request,
        options,
        `harness session ${unknownCall}`,
      )
    const asked = yield* decodeSession(
      body,
      askedPeerProtocol(request.headers),
    ).pipe(Effect.result)
    if (
      Result.isFailure(asked) &&
      asked.failure instanceof PeerFieldsNotUnderstood
    ) {
      const from = yield* pairedComputerOf({
        personId: checked.auth.personId,
        computerId: checked.auth.computerId,
      })
      yield* keepCarryRefused({
        body,
        fromComputer: Option.match(from, {
          onNone: () => "the computer it ran on before",
          onSome: (pair) => pair.peer.displayName,
        }),
      })
      return fieldsNotUnderstoodResponse(request, options, asked.failure)
    }
    if (Result.isFailure(asked))
      return badRequest(
        request,
        options,
        "Name the person, the Task and one step of handing its harness session over.",
      )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "harness-session.reply",
        yield* answerHarnessSessionFromPeer({
          personId: checked.auth.personId,
          fromComputer: checked.auth.computerId,
          request: asked.success,
        }),
        request.headers,
      ),
    )
  })
}

export const harnessSessionPeerNonApiRoutes = {
  "computers.harnessSessions": harnessSessionFromPeer,
} satisfies GatewayNonApiHandlers
