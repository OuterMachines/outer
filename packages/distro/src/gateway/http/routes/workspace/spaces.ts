import { Effect, Option } from "effect"
import { standingSpaceOf } from "#outer/spaces/designations"
import type {
  GatewayRouteHandler,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"

const SPACE_ROUTE_PATH =
  /^(\/gateway\/v1\/internal\/users\/me\/spaces\/)([^/]+)(\/.*)?$/

function spaceNamedBySlug(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    const route = input.pathname.match(SPACE_ROUTE_PATH)
    const named = input.params.spaceSlug
    if (!personId || !route || named === undefined) return input
    const space = yield* standingSpaceOf(personId, named)
    if (Option.isNone(space) || space.value.slug === named) return input
    return {
      ...input,
      pathname: `${route[1]}${encodeURIComponent(space.value.slug)}${route[3] ?? ""}`,
      params: { ...input.params, spaceSlug: space.value.slug },
    }
  })
}

export function standingSpaceNamed(
  handler: GatewayRouteHandler,
): GatewayRouteHandler {
  return (input) => Effect.flatMap(spaceNamedBySlug(input), handler)
}
