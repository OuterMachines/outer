import { Effect } from "effect"
import { jsonResponse, ok, unauthorized } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"
import {
  readSpaceDocumentAsset,
  readSpaceDocuments,
  spaceDocumentsErrorStatus,
  type SpaceDocumentsError,
} from "#outer/spaces/space-documents"

function refused(context: GatewayRouteContext, error: SpaceDocumentsError) {
  return jsonResponse(
    context.request,
    context.options,
    {
      _tag: "SpaceDocumentsError",
      name: "SpaceDocumentsError",
      data: { code: error.code, message: error.message },
    },
    spaceDocumentsErrorStatus(error),
  )
}

function principalRefusal(input: GatewayRouteInput) {
  return unauthorized(
    input.request,
    input.options,
    "A stable authenticated Space principal is required.",
  )
}

function readDocumentAsset(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return principalRefusal(input)
    return yield* readSpaceDocumentAsset({
      context: operationContext,
      spaceSlug: routeParameter(input, "spaceSlug"),
      path: routeParameter(input, "assetPath"),
    }).pipe(
      Effect.map((asset) => ok(input.request, input.options, asset)),
      Effect.catchTag("SpaceDocumentsError", (error) =>
        Effect.succeed(refused(input, error)),
      ),
    )
  })
}

function readDocuments(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return principalRefusal(input)
    return yield* readSpaceDocuments({
      context: operationContext,
      spaceSlug: routeParameter(input, "spaceSlug"),
    }).pipe(
      Effect.map((documents) => ok(input.request, input.options, documents)),
      Effect.catchTag("SpaceDocumentsError", (error) =>
        Effect.succeed(refused(input, error)),
      ),
    )
  })
}

export const spaceDocumentsOperations = {
  "spaces.documents.get": standingSpaceNamed(readDocuments),
  "spaces.documents.asset": standingSpaceNamed(readDocumentAsset),
} satisfies GatewayOperationHandlers
