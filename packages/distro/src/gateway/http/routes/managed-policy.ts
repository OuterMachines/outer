import { Effect } from "effect"
import { ok, unauthorized } from "#outer/gateway/http/responses"
import type { GatewayOperationHandlers } from "#outer/gateway/http/routes/context"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"

export const managedPolicyOperations = {
  "gateway.internal.managedPolicy.get": (input) => {
    const { request, options } = input
    return Effect.gen(function* () {
      if (!input.auth?.personId)
        return unauthorized(request, options, "Missing bearer token")
      return ok(request, options, yield* (yield* ManagedPolicy).state)
    })
  },
} satisfies GatewayOperationHandlers
