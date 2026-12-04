import {
  decodePeerMessage,
  PeerFieldsNotUnderstood,
} from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import { personRef } from "@outer/gate/contracts/context-identity"
import { type TaskCreatePeerReply } from "@outer/gate/contracts/task-graph"
import { Effect, Result } from "effect"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import {
  badRequest,
  fieldsNotUnderstoodResponse,
  jsonResponse,
  readJsonBody,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { createTaskForPerson } from "#outer/task/composition/task-create-person"

const decodeCreate = decodePeerMessage("task-create.request")

function taskCreateFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A create call")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeCreate(body, askedPeerProtocol(request.headers)),
      ),
      Effect.result,
    )
    if (Result.isFailure(asked))
      return asked.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, asked.failure)
        : badRequest(
            request,
            options,
            "Send the person's create call, whether they typed it, and when.",
          )
    const created = yield* createTaskForPerson({
      personId: checked.auth.personId,
      person: personRef(checked.auth.personId),
      call: asked.success.call,
      sentByPerson: asked.success.sentByPerson,
      requestedAt: asked.success.requestedAt,
      onManagerComputer: true,
    }).pipe(Effect.result)
    const reply: TaskCreatePeerReply = Result.isSuccess(created)
      ? { kind: "created", created: created.success }
      : {
          kind: "refused",
          code: created.failure.code,
          message: created.failure.message,
        }
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply("task-create.reply", reply, request.headers),
    )
  })
}

export const taskCreatePeerNonApiRoutes = {
  "computers.taskCreate": taskCreateFromPeer,
} satisfies GatewayNonApiHandlers
