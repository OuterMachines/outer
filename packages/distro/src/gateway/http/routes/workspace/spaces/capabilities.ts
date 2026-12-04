import { SpaceProjectionService } from "@outer/gate"
import { Effect } from "effect"
import { ok, unauthorized } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"

function readSpaceCapabilities(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const spaces = yield* SpaceProjectionService
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    const spaceSlug = routeParameter(input, "spaceSlug")
    return ok(
      request,
      options,
      yield* spaces.capabilities(operationContext, spaceSlug),
    )
  })
}

export const spaceCapabilityOperations = {
  "users.me.spaces.capabilities.get": standingSpaceNamed(readSpaceCapabilities),
} satisfies GatewayOperationHandlers
