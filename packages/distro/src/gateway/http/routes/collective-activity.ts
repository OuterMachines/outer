import { personRef } from "@outer/gate/contracts/context-identity"
import { UsersAuthService } from "@outer/gate"
import { Effect } from "effect"
import {
  CollectiveActivityError,
  CollectiveActivityService,
} from "#outer/collectives/collective-activity-service"
import { ok, refusal } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

function currentActor(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const users = yield* UsersAuthService
    const personId = context.auth?.personId ?? (yield* users.currentPersonId())
    return personRef(personId)
  })
}

function errorResponse(
  context: GatewayRouteContext,
  error: CollectiveActivityError,
) {
  return refusal(context.request, context.options, {
    status:
      error.code === "collective_activity_authority_refused"
        ? 403
        : error.code === "collective_activity_input_invalid"
          ? 400
          : 409,
    code: error.code,
    message: error.message,
  })
}

export const collectiveActivityOperations = {
  "gateway.internal.collective.activity": (input) =>
    Effect.gen(function* () {
      const service = yield* CollectiveActivityService
      const actor = yield* currentActor(input)
      const snapshot = yield* service.listForActor({ actor })
      return ok(input.request, input.options, snapshot)
    }).pipe(
      Effect.catch((error) =>
        error instanceof CollectiveActivityError
          ? Effect.succeed(errorResponse(input, error))
          : Effect.fail(error),
      ),
    ),
} satisfies GatewayOperationHandlers
