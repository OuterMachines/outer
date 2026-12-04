import { UsersAuthService } from "@outer/gate"
import {
  SpaceDesignateInputSchema,
  SpaceMountUnderInputSchema,
} from "@outer/gate/contracts/space-refs"
import { Effect } from "effect"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { ok, readJsonBody } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { routeParameter } from "#outer/gateway/http/routes/context"
import {
  designateBot,
  mountSpaceUnder,
  spaceDesignations,
  undesignateBot,
} from "#outer/spaces/designations"

function currentPersonId(context: GatewayRouteContext) {
  return context.auth?.personId
    ? Effect.succeed(context.auth.personId)
    : UsersAuthService.pipe(Effect.flatMap((auth) => auth.currentPersonId()))
}

const decodeDesignation = decodeRequest(SpaceDesignateInputSchema, {
  onExcessProperty: "error",
})
const decodeMount = decodeRequest(SpaceMountUnderInputSchema, {
  onExcessProperty: "error",
})

function answered<A, E, R>(
  input: GatewayRouteInput,
  effect: Effect.Effect<A, E, R>,
) {
  return effect.pipe(
    Effect.map((value) => ok(input.request, input.options, value)),
  )
}

export const spaceDesignationsOperations = {
  "gateway.internal.bots.list": (input) =>
    Effect.gen(function* () {
      const personId = yield* currentPersonId(input)
      return yield* answered(input, spaceDesignations(personId))
    }),
  "gateway.internal.bots.designate": (input) =>
    Effect.gen(function* () {
      const personId = yield* currentPersonId(input)
      const body = yield* decodeDesignation(yield* readJsonBody(input.request))
      return yield* answered(
        input,
        designateBot({
          personId,
          spaceSlug: routeParameter(input, "spaceSlug"),
          main: body.main === true,
          look: body.look,
        }),
      )
    }),
  "gateway.internal.bots.undesignate": (input) =>
    Effect.gen(function* () {
      const personId = yield* currentPersonId(input)
      return yield* answered(
        input,
        undesignateBot({
          personId,
          spaceSlug: routeParameter(input, "spaceSlug"),
        }),
      )
    }),
  "gateway.internal.mounts.set": (input) =>
    Effect.gen(function* () {
      const personId = yield* currentPersonId(input)
      const body = yield* decodeMount(yield* readJsonBody(input.request))
      return yield* answered(
        input,
        mountSpaceUnder({
          personId,
          spaceSlug: routeParameter(input, "spaceSlug"),
          parentSpaceSlug: body.parentSpaceSlug,
        }),
      )
    }),
} satisfies GatewayOperationHandlers
