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
  readSpacePluginView,
  readSpacePluginViewPage,
  readSpacePluginViews,
  spacePluginViewsErrorStatus,
  type SpacePluginViewsError,
} from "#outer/spaces/space-plugin-views"

function refused(context: GatewayRouteContext, error: SpacePluginViewsError) {
  return jsonResponse(
    context.request,
    context.options,
    {
      _tag: "SpacePluginViewsError",
      name: "SpacePluginViewsError",
      data: { code: error.code, message: error.message },
    },
    spacePluginViewsErrorStatus(error),
  )
}

function principalRefusal(input: GatewayRouteInput) {
  return unauthorized(
    input.request,
    input.options,
    "A stable authenticated Space principal is required.",
  )
}

function listViews(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return principalRefusal(input)
    return yield* readSpacePluginViews({
      context: operationContext,
      spaceSlug: routeParameter(input, "spaceSlug"),
    }).pipe(
      Effect.map((views) => ok(input.request, input.options, views)),
      Effect.catchTag("SpacePluginViewsError", (error) =>
        Effect.succeed(refused(input, error)),
      ),
    )
  })
}

function readView(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return principalRefusal(input)
    return yield* readSpacePluginView({
      context: operationContext,
      spaceSlug: routeParameter(input, "spaceSlug"),
      pluginId: routeParameter(input, "pluginId"),
    }).pipe(
      Effect.map((view) => ok(input.request, input.options, view)),
      Effect.catchTag("SpacePluginViewsError", (error) =>
        Effect.succeed(refused(input, error)),
      ),
    )
  })
}

function readPage(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return principalRefusal(input)
    return yield* readSpacePluginViewPage({
      context: operationContext,
      spaceSlug: routeParameter(input, "spaceSlug"),
      pluginId: routeParameter(input, "pluginId"),
      pageId: routeParameter(input, "pageId"),
    }).pipe(
      Effect.map((page) => ok(input.request, input.options, page)),
      Effect.catchTag("SpacePluginViewsError", (error) =>
        Effect.succeed(refused(input, error)),
      ),
    )
  })
}

export const spacePluginViewsOperations = {
  "spaces.pluginViews.list": standingSpaceNamed(listViews),
  "spaces.pluginViews.get": standingSpaceNamed(readView),
  "spaces.pluginViews.pages.get": standingSpaceNamed(readPage),
} satisfies GatewayOperationHandlers
