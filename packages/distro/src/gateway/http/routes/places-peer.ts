import {
  PLACE_PEER_COPY_CHANGES,
  type PlacePeerRequest,
} from "@outer/gate/contracts/place-peer"
import type { GatewayUnknownValue } from "@outer/gate"
import {
  decodePeerMessage,
  peerCallKindUnknown,
  PeerFieldsNotUnderstood,
  peerWireFromOlder,
} from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import { Effect, Option, Predicate, Schema, Stream, Result } from "effect"
import { HttpServerResponse, type HttpServerRequest } from "effect/http"
import {
  answerPlaceFromPeer,
  answerPlaceNoticeFromPeer,
} from "#outer/execution-host/places-host"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import {
  badRequest,
  fieldsNotUnderstoodResponse,
  headersFor,
  jsonResponse,
  peerCallUnknownResponse,
  readJsonBody,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

const decodePlaceCall = decodePeerMessage("place.request")
const decodePlaceCopy = decodePeerMessage("place-copy.request")
const COPY_CHANGES: ReadonlySet<unknown> = new Set(PLACE_PEER_COPY_CHANGES)

const decodePlace = (
  body: GatewayUnknownValue,
  agreed: number,
): Effect.Effect<
  PlacePeerRequest,
  Schema.SchemaError | PeerFieldsNotUnderstood
> =>
  copyChangeIn(peerWireFromOlder("place-copy.request", agreed, body))
    ? decodePlaceCopy(body, agreed)
    : decodePlaceCall(body, agreed)

function copyChangeIn(body: GatewayUnknownValue): boolean {
  return (
    Predicate.hasProperty(body, "action") &&
    Predicate.hasProperty(body.action, "kind") &&
    COPY_CHANGES.has(body.action.kind)
  )
}
const decodeNotice = decodePeerMessage("place-notice.request")

function placeFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A call to a place")
    if ("refused" in checked) return checked.refused
    const body = yield* readJsonBody(request)
    const agreed = askedPeerProtocol(request.headers)
    const unknownCall = copyChangeIn(
      peerWireFromOlder("place-copy.request", agreed, body),
    )
      ? null
      : peerCallKindUnknown(
          "place.request",
          peerWireFromOlder("place.request", agreed, body),
        )
    if (unknownCall !== null)
      return peerCallUnknownResponse(request, options, `place ${unknownCall}`)
    const asked = yield* decodePlace(
      body,
      askedPeerProtocol(request.headers),
    ).pipe(Effect.result)
    if (Result.isFailure(asked))
      return asked.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, asked.failure)
        : badRequest(
            request,
            options,
            "Name the person, the Task, the place and one step of its call.",
          )
    if (yield* callerLeft(request))
      return yield* Effect.logInfo(
        "A call to a place came from a computer that had stopped waiting for it, so nothing ran.",
        { fromComputer: checked.auth.computerId, taskId: asked.success.taskId },
      ).pipe(
        Effect.as(
          jsonResponse(
            request,
            options,
            {
              kind: "refused",
              message:
                "The call came after its computer stopped waiting for it, so nothing ran.",
            },
            409,
          ),
        ),
      )
    const answer = answerPlaceFromPeer({
      personId: checked.auth.personId,
      fromComputer: checked.auth.computerId,
      request: asked.success,
    }).pipe(
      Effect.flatMap((reply) =>
        encodePeerReply("place.reply", reply, request.headers),
      ),
      Effect.map((reply) => JSON.stringify(reply)),
    )
    const services = yield* Effect.context<Effect.Services<typeof answer>>()
    return HttpServerResponse.stream(
      Stream.concat(
        Stream.make(TAKEN_AT_ONCE),
        Stream.fromEffect(answer.pipe(Effect.provide(services))),
      ).pipe(Stream.encodeText),
      {
        contentType: "application/json",
        headers: headersFor(request, options),
      },
    )
  })
}

const TAKEN_AT_ONCE = " "

const callerLeft = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.sleep("1 millis").pipe(
    Effect.map(
      () =>
        Predicate.hasProperty(request.source, "signal") &&
        request.source.signal instanceof AbortSignal &&
        request.source.signal.aborted,
    ),
  )

function placeNoticeFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A place's notice")
    if ("refused" in checked) return checked.refused
    const told = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeNotice(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(told))
      return badRequest(
        request,
        options,
        "Name the person, the Task and what ended.",
      )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "place-notice.reply",
        yield* answerPlaceNoticeFromPeer({
          personId: checked.auth.personId,
          request: told.value,
        }),
        request.headers,
      ),
    )
  })
}

export const placesPeerNonApiRoutes = {
  "computers.places": placeFromPeer,
  "computers.placeNotices": placeNoticeFromPeer,
} satisfies GatewayNonApiHandlers
