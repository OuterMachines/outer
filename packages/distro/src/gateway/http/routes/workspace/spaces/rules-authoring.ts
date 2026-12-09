import { Effect } from "effect"
import {
  spaceRulesAuthoringPlace,
  spaceRulesAuthoringJsonSchema,
} from "#outer/spaces/rules-authoring"
import { jsonResponse } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"

function readSpaceRulesSchema(input: GatewayRouteInput) {
  return Effect.sync(() =>
    jsonResponse(
      input.request,
      input.options,
      spaceRulesAuthoringJsonSchema({
        place: spaceRulesAuthoringPlace({ plan: input.plan }),
      }),
    ),
  )
}

export const spaceRulesAuthoringOperations = {
  "spaces.rulesSchema.get": readSpaceRulesSchema,
} satisfies GatewayOperationHandlers
