import { decodeRequest } from "#outer/gateway/http/request-decode"
import { UsersAuthService } from "@outer/gate"
import { UserSetupStateUpdateCommandSchema } from "@outer/gate/contracts/user-setup"
import { Clock, Effect } from "effect"
import { ok, readJsonBody } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { recordUserSetup } from "#outer/users/user-setup-journal"
import { UserSetupRepository } from "#outer/users/user-setup-repository"

function currentPersonId(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const users = yield* UsersAuthService
    return context.auth?.personId ?? (yield* users.currentPersonId())
  })
}

export const userSetupOperations = {
  "gateway.internal.userSetup.get": (input) =>
    Effect.gen(function* () {
      const repository = yield* UserSetupRepository
      const personId = yield* currentPersonId(input)
      return ok(input.request, input.options, yield* repository.get(personId))
    }),
  "gateway.internal.userSetup.update": (input) =>
    Effect.gen(function* () {
      const personId = yield* currentPersonId(input)
      const command = yield* decodeRequest(UserSetupStateUpdateCommandSchema, {
        onExcessProperty: "error",
      })(yield* readJsonBody(input.request))
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      return ok(
        input.request,
        input.options,
        yield* recordUserSetup({ personId, command, at }),
      )
    }),
} satisfies GatewayOperationHandlers
