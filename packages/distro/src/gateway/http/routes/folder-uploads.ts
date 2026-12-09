import { PeerFieldsNotUnderstood } from "@outer/gate/contracts/peer-wire"
import { decodePeerMessage } from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import { AppUploadIdSchema } from "@outer/gate/contracts/apps"
import {
  type FolderUploadAnswer,
  FolderUploadInputSchema,
} from "@outer/gate/contracts/folder-upload"
import { UsersAuthService } from "@outer/gate"
import { Effect, Option, Schema, Result } from "effect"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import {
  badRequest,
  fieldsNotUnderstoodResponse,
  jsonResponse,
  notFound,
  ok,
  readJsonBody,
  refusal,
} from "#outer/gateway/http/responses"
import {
  type GatewayNonApiHandlers,
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import {
  answerFolderUploadFromPeer,
  folderUploadStep,
} from "#outer/folders/folder-uploads"

type Refused = Extract<FolderUploadAnswer, { kind: "refused" }>

const REFUSAL_STATUS = {
  not_found: 404,
  chunk_conflict: 409,
  content_changed: 409,
  idempotency_conflict: 409,
  incomplete: 409,
  expired: 404,
  space_forbidden: 403,
  storage_failure: 503,
  storage_insufficient: 503,
  unsafe_content: 400,
  invalid_upload: 400,
  not_created: 409,
  unreachable: 503,
  needs_update: 409,
} as const satisfies Record<Refused["code"], 400 | 403 | 404 | 409 | 503>

function currentPersonId(context: GatewayRouteContext) {
  return context.auth?.personId
    ? Effect.succeed(context.auth.personId)
    : UsersAuthService.pipe(Effect.flatMap((auth) => auth.currentPersonId()))
}

const decodeStep = decodeRequest(FolderUploadInputSchema, {
  onExcessProperty: "error",
})

function folderUploadsStep(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const uploadId = Schema.decodeUnknownOption(AppUploadIdSchema)(
      routeParameter(input, "uploadId"),
    )
    if (Option.isNone(uploadId))
      return notFound(request, options, "Upload is unavailable")
    const body = yield* decodeStep((yield* readJsonBody(request)) ?? {})
    const answer = yield* folderUploadStep({
      personId: yield* currentPersonId(input),
      computer: body.computer,
      uploadId: uploadId.value,
      step: body.step,
    })
    if (answer.kind === "refused")
      return refusal(request, options, {
        status: REFUSAL_STATUS[answer.code],
        code: answer.code,
        message: answer.message,
      })
    return ok(request, options, answer)
  })
}

export const folderUploadsOperations = {
  "folderUploads.step": folderUploadsStep,
} satisfies GatewayOperationHandlers

const decodePeerStep = decodePeerMessage("folder-upload.request")

function folderUploadFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A folder upload")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodePeerStep(body, askedPeerProtocol(request.headers)),
      ),
      Effect.result,
    )
    if (Result.isFailure(asked))
      return asked.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, asked.failure)
        : badRequest(
            request,
            options,
            "Name the person, the upload and one step of it.",
          )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "folder-upload.reply",
        yield* answerFolderUploadFromPeer({
          personId: checked.auth.personId,
          request: asked.success,
        }),
        request.headers,
      ),
    )
  })
}

export const folderUploadsNonApiRoutes = {
  "computers.folderUpload": folderUploadFromPeer,
} satisfies GatewayNonApiHandlers
