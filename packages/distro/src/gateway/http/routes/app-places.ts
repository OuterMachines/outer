import { AppPlacesPairInputSchema } from "@outer/gate/contracts/app-place"
import { Effect, Option, Schema } from "effect"
import { AppPlaces } from "#outer/app-places/app-places"
import {
  badRequest,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { standingSpaceOf } from "#outer/spaces/designations"

function personOf(input: GatewayRouteInput) {
  return input.auth?.personId || null
}

function listAppPlaces(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = personOf(input)
    if (personId === null)
      return unauthorized(
        input.request,
        input.options,
        "Missing authenticated user.",
      )
    return yield* (yield* AppPlaces).list(personId).pipe(
      Effect.map((listed) => ok(input.request, input.options, listed)),
      Effect.catch((cause) =>
        Effect.succeed(badRequest(input.request, input.options, cause.message)),
      ),
    )
  })
}

function listAppPlacesInSpace(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = personOf(input)
    if (personId === null)
      return unauthorized(
        input.request,
        input.options,
        "Missing authenticated user.",
      )
    const space = yield* standingSpaceOf(
      personId,
      routeParameter(input, "spaceSlug"),
    )
    if (Option.isNone(space))
      return notFound(input.request, input.options, "No such Space.")
    const places = yield* (yield* AppPlaces).inSpace({
      personId,
      spaceId: space.value.id,
    })
    return ok(input.request, input.options, { places })
  })
}

function pairAppPlace(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = personOf(input)
    if (personId === null)
      return unauthorized(
        input.request,
        input.options,
        "Missing authenticated user.",
      )
    const body = yield* readJsonBody(input.request)
    return yield* Schema.decodeUnknownEffect(AppPlacesPairInputSchema)(
      body,
    ).pipe(
      Effect.mapError(
        () => new Error("Name the plugin whose app to pair, as pluginId."),
      ),
      Effect.flatMap((asked) =>
        AppPlaces.use((places) =>
          places.pair({ personId, pluginId: asked.pluginId }),
        ).pipe(
          Effect.map((paired) =>
            ok(input.request, input.options, {
              pluginId: asked.pluginId,
              ...paired,
            }),
          ),
        ),
      ),
      Effect.catch((cause) =>
        Effect.succeed(badRequest(input.request, input.options, cause.message)),
      ),
    )
  })
}

export const appPlacesOperations = {
  "appPlaces.list": listAppPlaces,
  "appPlaces.space": listAppPlacesInSpace,
  "apps.appPlaces.space": listAppPlacesInSpace,
  "appPlaces.pair": pairAppPlace,
} satisfies GatewayOperationHandlers
