import {
  decodePeerMessage,
  PeerFieldsNotUnderstood,
} from "@outer/gate/contracts/peer-wire"
import { Effect, Fiber, Result, Stream } from "effect"
import { HttpServerResponse } from "effect/http"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import {
  badRequest,
  fieldsNotUnderstoodResponse,
  headersFor,
  readJsonBody,
} from "#outer/gateway/http/responses"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

const decodeRequest = decodePeerMessage("task-branch.request")
const encoder = new TextEncoder()
const STARTED = encoder.encode(" ")

function answerTaskBranch(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A Task's branch")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeRequest(body, askedPeerProtocol(request.headers)),
      ),
      Effect.result,
    )
    if (Result.isFailure(asked))
      return asked.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, asked.failure)
        : badRequest(request, options, "Name the branch and what to do.")
    const runtime = yield* SpaceFolderRuntimeService
    const running = yield* runtime
      .answerTaskBranch({
        action: asked.success.action,
        computerId: checked.auth.computerId,
      })
      .pipe(
        Effect.flatMap((reply) =>
          encodePeerReply("task-branch.reply", reply, request.headers),
        ),
        Effect.map((reply) => encoder.encode(JSON.stringify(reply))),
        Effect.forkDetach,
      )
    return HttpServerResponse.stream(
      Stream.concat(
        Stream.succeed(STARTED),
        Stream.fromEffect(Fiber.join(running)),
      ),
      {
        contentType: "application/json",
        headers: headersFor(request, options),
      },
    )
  })
}

export const taskBranchNonApiRoutes = {
  "computers.taskBranch": answerTaskBranch,
} satisfies GatewayNonApiHandlers
