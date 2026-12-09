import { Effect, Option } from "effect"
import { UserBudgetLedgerService } from "#outer/task/resources/user-budget-ledger"
import { userBudgetTimeZone } from "#outer/task/resources/user-budget-day"
import type { UserBudgetSettingsSnapshot } from "@outer/gate/contracts/user-budget"
import { UserBudgetPolicyService } from "#outer/task/resources/user-budget-policy-service"
import { ok, unauthorized } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"

function withUsageToday(
  snapshot: UserBudgetSettingsSnapshot,
): Effect.Effect<UserBudgetSettingsSnapshot, Error> {
  return Effect.gen(function* () {
    const ledger = yield* Effect.serviceOption(UserBudgetLedgerService)
    if (Option.isNone(ledger)) {
      return {
        ...snapshot,
        meters: snapshot.meters.map((meter) => ({
          ...meter,
          usageToday: 0,
        })),
      }
    }
    const timezone = yield* userBudgetTimeZone(snapshot.personId)
    const at = new Date()
    const meters = []
    for (const meter of snapshot.meters) {
      const used = yield* ledger.value.used({
        personId: snapshot.personId,
        meter: meter.meter,
        at,
        timezone,
      })
      meters.push({
        ...meter,
        usageToday:
          meter.policy.state === "capped"
            ? Math.min(used, meter.policy.limit)
            : used,
      })
    }
    return {
      ...snapshot,
      meters,
    }
  })
}

function readBudgetPolicy(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    if (!input.auth) {
      return unauthorized(request, options, "Missing bearer token")
    }
    const policies = yield* UserBudgetPolicyService
    const snapshot = yield* policies.getSnapshot({
      personId: input.auth.personId,
    })
    return ok(request, options, yield* withUsageToday(snapshot))
  })
}

export const userBudgetPolicyOperations = {
  "gateway.internal.budgetPolicy.get": readBudgetPolicy,
} satisfies GatewayOperationHandlers
