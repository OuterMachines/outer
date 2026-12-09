import {
  UserBudgetPolicySchema,
  type UserBudgetPolicy,
} from "@outer/gate/contracts/user-budget"
export {
  UserBudgetPolicySchema,
  type UserBudgetPolicy,
} from "@outer/gate/contracts/user-budget"
import type { TaskResourceState } from "@outer/gate/contracts/task"
import { Schema } from "effect"

export const USER_DAILY_USD_MICROS_METER = "billing.usd_micros" as const
export const USER_DAILY_VM_SECONDS_METER = "vm.seconds" as const
export const USER_DEFAULT_DAILY_VM_SECONDS_THRESHOLD = 28_800
export const OUTER_USER_DEFAULT_DAILY_VM_SECONDS_ENV =
  "OUTER_USER_DEFAULT_DAILY_VM_SECONDS"

export const USER_DEFAULT_BUDGET_LIMITS = {
  [USER_DAILY_USD_MICROS_METER]: null,
  [USER_DAILY_VM_SECONDS_METER]: USER_DEFAULT_DAILY_VM_SECONDS_THRESHOLD,
} as const

export type UserDefaultBudgetMeter = keyof typeof USER_DEFAULT_BUDGET_LIMITS

const UserDefaultBudgetMeterSchema = Schema.Literals([
  USER_DAILY_USD_MICROS_METER,
  USER_DAILY_VM_SECONDS_METER,
])

const USER_DEFAULT_BUDGET_ENV = {
  [USER_DAILY_USD_MICROS_METER]: null,
  [USER_DAILY_VM_SECONDS_METER]: OUTER_USER_DEFAULT_DAILY_VM_SECONDS_ENV,
}

function parseEnvLimit(value: string | undefined): number | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

export function validateUserBudgetPolicy(
  policy: UserBudgetPolicy,
): UserBudgetPolicy {
  if (policy.state === "uncapped") return policy
  if (
    policy.limit === 1_000_000_000 ||
    policy.limit === Number.MAX_SAFE_INTEGER
  ) {
    throw new Error(
      "User budget policy must use the explicit uncapped state instead of a sentinel numeric limit.",
    )
  }
  return policy
}

export function userDefaultBudgetPolicy(
  meter: string,
  env: NodeJS.ProcessEnv = process.env,
): UserBudgetPolicy | null {
  if (!Schema.is(UserDefaultBudgetMeterSchema)(meter)) return null
  const envName = USER_DEFAULT_BUDGET_ENV[meter]
  const configuredLimit = envName === null ? null : parseEnvLimit(env[envName])
  if (configuredLimit === null) {
    return { state: "uncapped" }
  }
  return validateUserBudgetPolicy({
    state: "capped",
    limit: configuredLimit,
  })
}

export function userDefaultBudgetLimit(
  meter: string,
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  const policy = userDefaultBudgetPolicy(meter, env)
  return policy?.state === "capped" ? policy.limit : null
}

export function userDefaultBudgetThreshold(meter: string): number | null {
  return Schema.is(UserDefaultBudgetMeterSchema)(meter)
    ? USER_DEFAULT_BUDGET_LIMITS[meter]
    : null
}

export function defaultUserBudgetTaskResources(
  env: NodeJS.ProcessEnv = process.env,
): TaskResourceState {
  return {
    budgets: Object.keys(USER_DEFAULT_BUDGET_LIMITS).flatMap((meter) => {
      const limit = userDefaultBudgetLimit(meter, env)
      return limit === null
        ? []
        : [
            {
              meter,
              limit,
              used: 0,
            },
          ]
    }),
    locks: [],
  }
}
