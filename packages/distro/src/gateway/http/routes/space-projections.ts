import type { SpaceOperationContext } from "@outer/gate"
import { spaceSlugOrMain } from "#outer/spaces/designations"
import {
  pluginSpaceUsage,
  spaceHealth,
  spaceLastMessage,
} from "#outer/spaces/services/space-projection-lazy-operations"
import { projectAuthenticatedPersonalTree } from "#outer/spaces/services/space-projection-runtime"
import {
  SpaceModelCatalogInputSchema,
  SpaceProjectionService,
} from "@outer/gate"
import { Effect } from "effect"
import type { HttpServerResponse } from "effect/http"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { ok, unauthorized } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

function spaceProjection<E, R>(
  input: GatewayRouteInput,
  project: (
    operationContext: SpaceOperationContext,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return unauthorized(
        input.request,
        input.options,
        "A stable authenticated Space principal is required.",
      )
    }
    return yield* project(operationContext)
  })
}

export const spaceProjectionsOperations = {
  "spaces.personalTree.get": (input) =>
    spaceProjection(input, (operationContext) =>
      projectAuthenticatedPersonalTree(operationContext).pipe(
        Effect.map((tree) => ok(input.request, input.options, tree)),
      ),
    ),
  "spaces.list": (input) =>
    spaceProjection(input, (operationContext) =>
      Effect.gen(function* () {
        const spaces = yield* SpaceProjectionService
        return ok(
          input.request,
          input.options,
          yield* spaces.list(operationContext),
        )
      }),
    ),
  "spaces.pluginUsage": (input) =>
    spaceProjection(input, (operationContext) =>
      pluginSpaceUsage(operationContext).pipe(
        Effect.map((usage) => ok(input.request, input.options, usage)),
      ),
    ),
  "spaces.lastMessage": (input) =>
    spaceProjection(input, (operationContext) =>
      spaceLastMessage(
        operationContext,
        input.url.searchParams.get("spaceSlug") ?? undefined,
      ).pipe(
        Effect.map((lastMessage) =>
          ok(input.request, input.options, lastMessage),
        ),
      ),
    ),
  "spaces.health": (input) =>
    spaceProjection(input, (operationContext) =>
      spaceHealth(operationContext).pipe(
        Effect.map((health) => ok(input.request, input.options, health)),
      ),
    ),
  "spaces.model": (input) =>
    spaceProjection(input, (operationContext) =>
      Effect.gen(function* () {
        const spaces = yield* SpaceProjectionService
        return ok(
          input.request,
          input.options,
          yield* spaces.modelCatalog(
            operationContext,
            yield* decodeRequest(SpaceModelCatalogInputSchema)({
              spaceSlug: yield* spaceSlugOrMain(
                operationContext.actingPrincipal.contextIdentityId,
                input.url.searchParams.get("spaceSlug"),
              ),
            }),
          ),
        )
      }),
    ),
} satisfies GatewayOperationHandlers
