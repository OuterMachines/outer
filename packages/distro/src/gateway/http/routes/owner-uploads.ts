import { personRef } from "@outer/gate/contracts/context-identity"
import {
  AppUploadCancelInputSchema,
  AppUploadChunkInputSchema,
  AppUploadCompleteInputSchema,
  AppUploadIdSchema,
  OwnerUploadInputSchema,
  OwnerUploadStartInputSchema,
} from "@outer/gate/contracts/apps"
import { UsersAuthService } from "@outer/gate"
import { Effect, Option, Schema } from "effect"
import { bytesOfBase64 } from "#outer/shared/base64"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  OWNER_UPLOAD_CONNECTION_ID,
  type PairedUploadAuthority,
  PairedUploadConflictError,
  PairedUploadNotFoundError,
  PairedUploadPolicyError,
  PairedUploadService,
} from "#outer/apps/paired-upload-service"
import {
  badRequest,
  notFound,
  ok,
  readJsonBody,
  refusal,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"

const decodeOwnerUpload = decodeRequest(OwnerUploadInputSchema, {
  onExcessProperty: "error",
})

function currentPersonId(context: GatewayRouteContext) {
  return context.auth?.personId
    ? Effect.succeed(context.auth.personId)
    : UsersAuthService.pipe(Effect.flatMap((auth) => auth.currentPersonId()))
}

function ownerAuthority(
  personId: string,
  approvedSpaceIds: ReadonlySet<string> | null,
): PairedUploadAuthority {
  return {
    personId,
    ownerPrincipal: personRef(personId),
    connectionId: OWNER_UPLOAD_CONNECTION_ID,
    approvedSpaceIds,
  }
}

function decodedBody<A>(
  context: GatewayRouteContext,
  schema: Schema.Decoder<A>,
) {
  return readJsonBody(context.request).pipe(
    Effect.flatMap((body) =>
      decodeRequest(schema, { onExcessProperty: "error" })(body ?? {}),
    ),
  )
}

function uploadFailure(
  context: GatewayRouteContext,
  failure:
    | PairedUploadConflictError
    | PairedUploadNotFoundError
    | PairedUploadPolicyError,
) {
  const { request, options } = context
  if (failure instanceof PairedUploadNotFoundError)
    return notFound(request, options, "Upload is unavailable")
  if (failure instanceof PairedUploadConflictError)
    return refusal(request, options, {
      status: 409,
      code: failure.code,
      message: failure.message,
    })
  if (
    failure.code === "storage_insufficient" ||
    failure.code === "storage_failure"
  )
    return refusal(request, options, {
      status: 503,
      code: failure.code,
      message: failure.message,
    })
  return failure.code === "unsafe_content"
    ? badRequest(request, options, failure.message)
    : notFound(request, options, "Upload is unavailable")
}

function namedUpload(
  input: GatewayRouteInput,
  answer: (
    authority: PairedUploadAuthority,
    uploadId: string,
  ) => GatewayRouteResult,
): GatewayRouteResult {
  return Effect.gen(function* () {
    const uploadId = Schema.decodeUnknownOption(AppUploadIdSchema)(
      routeParameter(input, "uploadId"),
    )
    if (Option.isNone(uploadId))
      return notFound(input.request, input.options, "Upload is unavailable")
    return yield* answer(
      ownerAuthority(yield* currentPersonId(input), null),
      uploadId.value,
    )
  })
}

export const ownerUploadsOperations = {
  "uploads.hold": (input) => {
    const { options, request } = input
    return Effect.gen(function* () {
      const upload = yield* decodeOwnerUpload(
        (yield* readJsonBody(request)) ?? {},
      )
      const bytes = bytesOfBase64(upload.dataBase64)
      if (Option.isNone(bytes))
        return badRequest(request, options, "Upload bytes must be base64.")
      const personId = yield* currentPersonId(input)
      const held = yield* (yield* PairedUploadService)
        .hold(ownerAuthority(personId, new Set([upload.spaceId])), {
          uploadId: upload.uploadId,
          spaceId: upload.spaceId,
          fileName: upload.fileName,
          mediaType: upload.mediaType,
          bytes: bytes.value,
        })
        .pipe(Effect.result)
      if (held._tag === "Success") return ok(request, options, held.success)
      const failure = held.failure
      if (failure instanceof PairedUploadNotFoundError)
        return notFound(request, options, "Upload is unavailable")
      if (
        failure instanceof PairedUploadPolicyError &&
        (failure.code === "storage_failure" ||
          failure.code === "storage_insufficient")
      )
        return refusal(request, options, {
          status: 503,
          code: failure.code,
          message: failure.message,
        })
      return failure instanceof PairedUploadPolicyError
        ? badRequest(request, options, failure.message)
        : yield* Effect.fail(failure)
    })
  },
  "uploads.start": (input) =>
    namedUpload(input, (authority, uploadId) =>
      Effect.gen(function* () {
        const start = yield* decodedBody(input, OwnerUploadStartInputSchema)
        return yield* (yield* PairedUploadService)
          .startInSpace(
            { ...authority, approvedSpaceIds: new Set([start.spaceId]) },
            uploadId,
            start,
          )
          .pipe(
            Effect.map((status) => ok(input.request, input.options, status)),
            Effect.catch((failure) =>
              Effect.succeed(uploadFailure(input, failure)),
            ),
          )
      }),
    ),
  "uploads.status": (input) =>
    namedUpload(input, (authority, uploadId) =>
      Effect.gen(function* () {
        return yield* (yield* PairedUploadService)
          .status(authority, uploadId)
          .pipe(
            Effect.map((status) => ok(input.request, input.options, status)),
            Effect.catch((failure) =>
              Effect.succeed(uploadFailure(input, failure)),
            ),
          )
      }),
    ),
  "uploads.append": (input) =>
    namedUpload(input, (authority, uploadId) =>
      Effect.gen(function* () {
        const chunk = yield* decodedBody(input, AppUploadChunkInputSchema)
        return yield* (yield* PairedUploadService)
          .append(authority, uploadId, chunk)
          .pipe(
            Effect.map((status) => ok(input.request, input.options, status)),
            Effect.catch((failure) =>
              Effect.succeed(uploadFailure(input, failure)),
            ),
          )
      }),
    ),
  "uploads.complete": (input) =>
    namedUpload(input, (authority, uploadId) =>
      Effect.gen(function* () {
        const completion = yield* decodedBody(
          input,
          AppUploadCompleteInputSchema,
        )
        return yield* (yield* PairedUploadService)
          .complete(authority, uploadId, completion)
          .pipe(
            Effect.map((status) => ok(input.request, input.options, status)),
            Effect.catch((failure) =>
              Effect.succeed(uploadFailure(input, failure)),
            ),
          )
      }),
    ),
  "uploads.cancel": (input) =>
    namedUpload(input, (authority, uploadId) =>
      Effect.gen(function* () {
        yield* decodedBody(input, AppUploadCancelInputSchema)
        return ok(
          input.request,
          input.options,
          yield* (yield* PairedUploadService).cancel(authority, uploadId),
        )
      }),
    ),
} satisfies GatewayOperationHandlers
