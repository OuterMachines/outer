import { Effect } from "effect"
import { SpaceServiceCatalog } from "#outer/plugins/space-service-catalog"
import { ok } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"

function searchServices(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const catalog = yield* SpaceServiceCatalog
    return ok(
      input.request,
      input.options,
      yield* catalog.search({
        query:
          input.url.searchParams.get("q") ??
          input.url.searchParams.get("query"),
      }),
    )
  })
}

function inspectService(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const catalog = yield* SpaceServiceCatalog
    return ok(
      input.request,
      input.options,
      yield* catalog.inspect(
        encodeURIComponent(routeParameter(input, "serviceId")),
      ),
    )
  })
}

export const serviceOperations = {
  "services.search": searchServices,
  "services.inspect": inspectService,
} satisfies GatewayOperationHandlers
