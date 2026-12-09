import { decodeRequest } from "#outer/gateway/http/request-decode"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type AppUploadId,
  AppUploadCancelInputSchema,
  AppUploadChunkInputSchema,
  AppUploadCompleteInputSchema,
  AppUploadIdSchema,
  AppUploadStartInputSchema,
} from "@outer/gate"
import { Effect, Option, Schema } from "effect"
import type { SeatMutationActor } from "#outer/fleet/seat-mutation-service"
import { type PairedUploadAuthority } from "#outer/apps/paired-upload-service"
import {
  pairedSeatMutationActor,
  respondPairedSeatMutation,
} from "#outer/gateway/http/routes/public-apps/seat-mutation"
import {
  notFound,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"

function uploadIdOf(input: GatewayRouteInput) {
  return Schema.decodeUnknownOption(AppUploadIdSchema)(
    routeParameter(input, "uploadId"),
  )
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

export function pairedUploadAuthorityFromContext(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const auth = context.auth
    if (
      auth?.authPrincipal !== "app_token" ||
      !auth.personId?.trim() ||
      !auth.appConnectionId?.trim()
    ) {
      return null
    }
    return {
      personId: auth.personId,
      ownerPrincipal: personRef(auth.personId),
      connectionId: auth.appConnectionId,
      approvedSpaceIds: new Set(auth.appSpaceIds ?? []),
    } satisfies PairedUploadAuthority
  })
}

function pairedUploadRoute(
  context: GatewayRouteContext,
  answer: (
    authority: PairedUploadAuthority,
    actor: SeatMutationActor,
  ) => GatewayRouteResult,
): GatewayRouteResult {
  const { request, options } = context
  return Effect.gen(function* () {
    const authority = yield* pairedUploadAuthorityFromContext(context)
    if (!authority) {
      return unauthorized(
        request,
        options,
        "Upload routes require an active app bearer token",
      )
    }
    const actor = pairedSeatMutationActor({
      auth: context.auth,
      owner: authority.ownerPrincipal,
      upload: authority,
    })
    if (!actor) {
      return unauthorized(
        request,
        options,
        "Upload routes require an active app bearer token",
      )
    }
    return yield* answer(authority, actor)
  })
}

function namedUploadRoute(
  input: GatewayRouteInput,
  answer: (
    authority: PairedUploadAuthority,
    actor: SeatMutationActor,
    uploadId: AppUploadId,
  ) => GatewayRouteResult,
): GatewayRouteResult {
  return pairedUploadRoute(input, (authority, actor) => {
    const uploadId = uploadIdOf(input)
    return Option.isNone(uploadId)
      ? Effect.succeed(notFound(input.request, input.options))
      : answer(authority, actor, uploadId.value)
  })
}

export const publicAppUploadOperations = {
  "apps.appUploads.start": (input) =>
    pairedUploadRoute(input, (authority, actor) =>
      Effect.gen(function* () {
        const start = yield* decodedBody(input, AppUploadStartInputSchema)
        return yield* respondPairedSeatMutation({
          context: input,
          owner: authority.ownerPrincipal,
          mutation: {
            family: "upload",
            action: "start",
            input: start,
          },
          actor,
        })
      }),
    ),
  "apps.appUploads.append": (input) =>
    namedUploadRoute(input, (authority, actor, uploadId) =>
      Effect.gen(function* () {
        const chunk = yield* decodedBody(input, AppUploadChunkInputSchema)
        return yield* respondPairedSeatMutation({
          context: input,
          owner: authority.ownerPrincipal,
          mutation: {
            family: "upload",
            action: "append",
            uploadId,
            input: chunk,
          },
          actor,
        })
      }),
    ),
  "apps.appUploads.complete": (input) =>
    namedUploadRoute(input, (authority, actor, uploadId) =>
      Effect.gen(function* () {
        const completion = yield* decodedBody(
          input,
          AppUploadCompleteInputSchema,
        )
        return yield* respondPairedSeatMutation({
          context: input,
          owner: authority.ownerPrincipal,
          mutation: {
            family: "upload",
            action: "complete",
            uploadId,
            input: completion,
          },
          actor,
        })
      }),
    ),
  "apps.appUploads.cancel": (input) =>
    namedUploadRoute(input, (authority, actor, uploadId) =>
      Effect.gen(function* () {
        const cancellation = yield* decodedBody(
          input,
          AppUploadCancelInputSchema,
        )
        return yield* respondPairedSeatMutation({
          context: input,
          owner: authority.ownerPrincipal,
          mutation: {
            family: "upload",
            action: "cancel",
            uploadId,
            input: cancellation,
          },
          actor,
        })
      }),
    ),
} satisfies GatewayOperationHandlers
