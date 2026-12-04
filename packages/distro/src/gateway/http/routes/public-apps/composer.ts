import { appReachesSpace } from "#outer/apps/app-space-reach"
import {
  AppComposerQueryInputSchema,
  AppComposerQueryResultSchema,
} from "@outer/gate"
import { Effect, Option, Schema } from "effect"
import {
  badRequest,
  forbidden,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import {
  pairedSeatMutationActor,
  dispatchPairedSeatMutation,
} from "#outer/gateway/http/routes/public-apps/seat-mutation"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

const decodeComposerInput = Schema.decodeUnknownEffect(
  AppComposerQueryInputSchema,
  { onExcessProperty: "error" },
)
const decodeComposerResult = Schema.decodeUnknownEffect(
  AppComposerQueryResultSchema,
  { onExcessProperty: "error" },
)

function queryPairedComposer(context: GatewayRouteContext) {
  const { options, request } = context
  return Effect.gen(function* () {
    if (
      context.auth?.authPrincipal !== "app_token" ||
      !context.auth.personId?.trim()
    ) {
      return unauthorized(
        request,
        options,
        "Composer app queries require an active app bearer token",
      )
    }
    if (!context.auth.appScopes?.includes("composer.query")) {
      return forbidden(
        request,
        options,
        "App connection is not approved for composer.query",
      )
    }

    const input = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) => decodeComposerInput(body ?? {})),
      Effect.map(Option.some),
      Effect.catch(() => Effect.succeed(Option.none())),
    )
    if (Option.isNone(input)) {
      return badRequest(request, options, "Invalid paired Composer query")
    }

    if (
      !(yield* appReachesSpace({
        personId: context.auth.personId,
        spaceIds: context.auth.appSpaceIds ?? [],
        spaceSlug: input.value.spaceSlug,
      }))
    ) {
      return forbidden(
        request,
        options,
        "App connection is not approved for the requested Space",
      )
    }

    const operationContext = yield* authenticatedSpaceOperationContext(context)
    if (!operationContext) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }

    const owner = operationContext.actingPrincipal
    const actor = pairedSeatMutationActor({
      auth: context.auth,
      owner,
    })
    if (!actor) {
      return unauthorized(
        request,
        options,
        "Composer app queries require an active app bearer token",
      )
    }
    const outcome = yield* dispatchPairedSeatMutation({
      context,
      owner,
      mutation: {
        family: "composer",
        action: "query",
        input: input.value,
      },
      actor,
    })
    if (outcome.kind === "refused") return outcome.response
    return ok(
      request,
      options,
      yield* decodeComposerResult(outcome.representation),
    )
  })
}

export const publicAppComposerOperations = {
  "apps.pairedComposer.query": queryPairedComposer,
} satisfies GatewayOperationHandlers
