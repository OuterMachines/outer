import { personRef } from "@outer/gate/contracts/context-identity"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { USER_DAILY_USD_MICROS_METER } from "#outer/task/resources/user-budget-policy"
import type { AccountBudget } from "@outer/gate/contracts/account-settings"
import {
  USER_BUDGET_SETTINGS_SCHEMA_VERSION,
  UserBudgetSettingsSnapshotSchema,
  type UserBudgetMeterSettings,
  type UserBudgetPolicy,
  type UserBudgetSettingsSnapshot,
  type UserBudgetThresholdPolicy,
} from "@outer/gate/contracts/user-budget"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { AccountSettingsReader } from "#outer/users/account-files"
import {
  USER_DEFAULT_BUDGET_LIMITS,
  type UserDefaultBudgetMeter,
  userDefaultBudgetPolicy,
  userDefaultBudgetThreshold,
} from "#outer/task/resources/user-budget-policy"

export type UserBudgetPolicyServiceApi = {
  readonly getSnapshot: (input: {
    readonly personId: string
  }) => Effect.Effect<UserBudgetSettingsSnapshot, Error>
  readonly resolveLimit: (input: {
    readonly personId: string
    readonly meter: string
  }) => Effect.Effect<number | null, Error>
  readonly resolveThreshold: (input: {
    readonly personId: string
    readonly meter: string
  }) => Effect.Effect<UserBudgetThresholdPolicy, Error>
  readonly resolveTimeZone: (input: {
    readonly personId: string
  }) => Effect.Effect<string | null, Error>
}

export class UserBudgetPolicyService extends Context.Service<
  UserBudgetPolicyService,
  UserBudgetPolicyServiceApi
>()("@outer/distro/UserBudgetPolicyService") {}

const decodeSnapshot = Schema.decodeUnknownEffect(
  UserBudgetSettingsSnapshotSchema,
)

function isKnownBudgetMeter(meter: string): meter is UserDefaultBudgetMeter {
  return Object.hasOwn(USER_DEFAULT_BUDGET_LIMITS, meter)
}

function knownBudgetMeters(): ReadonlyArray<UserDefaultBudgetMeter> {
  return Object.keys(USER_DEFAULT_BUDGET_LIMITS).filter(isKnownBudgetMeter)
}

function normalizedThreshold(
  input: UserBudgetThresholdPolicy,
): UserBudgetThresholdPolicy {
  return {
    enabled: input.enabled,
    levels: [...new Set(input.levels)].toSorted((left, right) => left - right),
  }
}

function meterSettings(
  meter: UserDefaultBudgetMeter,
  budget: AccountBudget | undefined,
): UserBudgetMeterSettings {
  const threshold = userDefaultBudgetThreshold(meter)
  const policy: UserBudgetPolicy = budget?.policy ??
    userDefaultBudgetPolicy(meter) ?? { state: "uncapped" }
  return {
    meter,
    policy,
    threshold: normalizedThreshold(
      budget?.threshold ?? {
        enabled: true,
        levels: threshold === null ? [] : [threshold],
      },
    ),
    defaultThreshold: threshold,
    source: budget === undefined ? "default" : "user",
  }
}

export const userBudgetPolicyServiceLayer = Layer.effect(
  UserBudgetPolicyService,
  Effect.gen(function* () {
    const reader = yield* AccountSettingsReader
    const managedPolicies = yield* Effect.serviceOption(ManagedPolicy)
    const budgetsOf = (personId: string) =>
      Effect.gen(function* () {
        const settings = yield* reader.settingsFor(personId)
        const budgets = settings?.budgets ?? {}
        if (Option.isNone(managedPolicies)) return budgets
        const { policy } = yield* managedPolicies.value.forSpaceOwner(
          personRef(personId),
        )
        const daily = policy?.limits.dailyUsdPerPerson
        if (daily === undefined) return budgets
        const limit = Math.round(daily * 1_000_000)
        const held = budgets[USER_DAILY_USD_MICROS_METER]
        return held?.policy?.state === "capped" && held.policy.limit <= limit
          ? budgets
          : {
              ...budgets,
              [USER_DAILY_USD_MICROS_METER]: {
                ...held,
                policy: { state: "capped" as const, limit },
              },
            }
      })
    const settingForMeter = (input: {
      readonly personId: string
      readonly meter: string
    }) =>
      Effect.gen(function* () {
        const meter = input.meter
        if (!isKnownBudgetMeter(meter))
          return yield* Effect.fail(
            new Error(`Unknown user budget meter '${meter}'.`),
          )
        return meterSettings(meter, (yield* budgetsOf(input.personId))[meter])
      })
    return UserBudgetPolicyService.of({
      getSnapshot: (input) =>
        budgetsOf(input.personId).pipe(
          Effect.flatMap((budgets) =>
            decodeSnapshot({
              schemaVersion: USER_BUDGET_SETTINGS_SCHEMA_VERSION,
              personId: input.personId,
              meters: knownBudgetMeters().map((meter) =>
                meterSettings(meter, budgets[meter]),
              ),
            }),
          ),
        ),
      resolveLimit: (input) =>
        settingForMeter(input).pipe(
          Effect.map((settings) =>
            settings.policy.state === "capped" ? settings.policy.limit : null,
          ),
        ),
      resolveThreshold: (input) =>
        settingForMeter(input).pipe(
          Effect.map((settings) => settings.threshold),
        ),
      resolveTimeZone: (input) =>
        reader
          .settingsFor(input.personId)
          .pipe(Effect.map((settings) => settings?.timeZone ?? null)),
    })
  }),
)
