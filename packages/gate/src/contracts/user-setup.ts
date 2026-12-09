import { Schema } from "effect"

export const USER_SETUP_STATE_SCHEMA_VERSION = "user-setup-state.v1" as const
export const USER_SETUP_SUBJECT = "setup"

const IsoTimestampSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "User setup timestamps must be canonical UTC ISO instants."
  }),
)

export const UserSetupFlowVersionSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

export const UserSetupStatusSchema = Schema.Literals([
  "pending",
  "skipped",
  "completed",
])
export type UserSetupStatus = Schema.Schema.Type<typeof UserSetupStatusSchema>

export const UserSetupStateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(USER_SETUP_STATE_SCHEMA_VERSION),
  status: UserSetupStatusSchema,
  flowVersion: Schema.NullOr(UserSetupFlowVersionSchema),
  completedAt: Schema.NullOr(IsoTimestampSchema),
  skippedAt: Schema.NullOr(IsoTimestampSchema),
}).check(
  Schema.makeFilter((state) => {
    if (state.status === "completed")
      return state.completedAt !== null && state.flowVersion !== null
        ? undefined
        : "Completed setup records its completion instant and flow version."
    if (state.status === "skipped")
      return state.skippedAt !== null &&
        state.completedAt === null &&
        state.flowVersion !== null
        ? undefined
        : "Skipped setup records its skip instant and flow version only."
    return state.completedAt === null &&
      state.skippedAt === null &&
      state.flowVersion === null
      ? undefined
      : "Pending setup carries no instants or flow version."
  }),
)
export type UserSetupState = Schema.Schema.Type<typeof UserSetupStateSchema>

export const UserSetupStateUpdateCommandSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("complete"),
    flowVersion: UserSetupFlowVersionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("skip"),
    flowVersion: UserSetupFlowVersionSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("reset") }),
])
export type UserSetupStateUpdateCommand = Schema.Schema.Type<
  typeof UserSetupStateUpdateCommandSchema
>

export const pendingUserSetupState: UserSetupState = {
  schemaVersion: USER_SETUP_STATE_SCHEMA_VERSION,
  status: "pending",
  flowVersion: null,
  completedAt: null,
  skippedAt: null,
}
