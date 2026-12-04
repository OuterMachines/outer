import { Schema } from "effect"
export const UserBudgetPolicySchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("uncapped"),
  }),
  Schema.Struct({
    state: Schema.Literal("capped"),
    limit: Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
    ),
  }),
])
export type UserBudgetPolicy = Schema.Schema.Type<typeof UserBudgetPolicySchema>

export const USER_BUDGET_SETTINGS_SCHEMA_VERSION =
  "user-budget-settings.v2" as const

const UserBudgetPolicyNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const UserBudgetPolicyNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const UserBudgetThresholdPolicySchema = Schema.Struct({
  enabled: Schema.Boolean,
  levels: Schema.Array(UserBudgetPolicyNonNegativeIntegerSchema),
})
export type UserBudgetThresholdPolicy = Schema.Schema.Type<
  typeof UserBudgetThresholdPolicySchema
>

export const UserBudgetMeterSettingsSchema = Schema.Struct({
  meter: UserBudgetPolicyNonEmptyStringSchema,
  policy: UserBudgetPolicySchema,
  threshold: UserBudgetThresholdPolicySchema,
  defaultThreshold: Schema.NullOr(UserBudgetPolicyNonNegativeIntegerSchema),
  source: Schema.Literals(["default", "user"]),
  usageToday: Schema.optional(UserBudgetPolicyNonNegativeIntegerSchema),
})
export type UserBudgetMeterSettings = Schema.Schema.Type<
  typeof UserBudgetMeterSettingsSchema
>

export const UserBudgetSettingsSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(USER_BUDGET_SETTINGS_SCHEMA_VERSION),
  personId: UserBudgetPolicyNonEmptyStringSchema,
  meters: Schema.Array(UserBudgetMeterSettingsSchema),
})
export type UserBudgetSettingsSnapshot = Schema.Schema.Type<
  typeof UserBudgetSettingsSnapshotSchema
>
