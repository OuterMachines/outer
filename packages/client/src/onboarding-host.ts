import type { ContractRevisionRefusal } from "@outer/gate/contracts/contract-revision"
import { Context, Effect, Ref, Schema } from "effect"

const Text = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(2048))
const Password = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2048),
)
export const OnboardingCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("status") }),
  Schema.Struct({
    kind: Schema.Literal("create"),
    userId: Text,
    password: Password,
    setupCode: Schema.optional(Text),
  }),
  Schema.Struct({
    kind: Schema.Literal("signup"),
    userId: Text,
    password: Password,
    inviteCode: Schema.optional(Text),
  }),
  Schema.Struct({
    kind: Schema.Literal("connect"),
    url: Text,
    userId: Text,
    password: Password,
  }),
  Schema.Struct({
    kind: Schema.Literal("join"),
    address: Text,
    code: Schema.String.check(Schema.isMaxLength(2048)),
  }),
  Schema.Struct({ kind: Schema.Literal("continue") }),
])
export const OnboardingResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("starting"),
    message: Schema.String,
    stage: Schema.optional(
      Schema.Struct({
        current: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
        total: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
      }),
    ),
    progress: Schema.optional(
      Schema.Struct({
        completed: Schema.Number.check(
          Schema.isInt(),
          Schema.isGreaterThanOrEqualTo(0),
        ),
        total: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("welcome"),
    setupRequired: Schema.Boolean,
    setupCodeRequired: Schema.optional(Schema.Boolean),
    signupAllowed: Schema.optional(Schema.Boolean),
    inviteRequired: Schema.optional(Schema.Boolean),
    inviteCode: Schema.optional(Text),
    address: Schema.optional(Text),
    otherOuterOffered: Schema.optional(Schema.Boolean),
    suggestedAddress: Schema.optional(Text),
  }),
  Schema.Struct({
    kind: Schema.Literal("ready"),
    botName: Schema.optional(Text),
  }),
  Schema.Struct({ kind: Schema.Literal("failed"), message: Schema.String }),
])
export const onboardingContractUpdateMessage = (input: {
  readonly update: ContractRevisionRefusal["code"]
  readonly computer: string
}) =>
  input.update === "update_app"
    ? `This app needs an update to connect to ${input.computer}. Update it, then try again.`
    : `Outer on ${input.computer} needs an update to connect to this app. Update it there, then try again.`
export type OnboardingCommand = Schema.Schema.Type<
  typeof OnboardingCommandSchema
>
export type OnboardingResult = Schema.Schema.Type<typeof OnboardingResultSchema>
export const OnboardingAccountHistorySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create"),
    setupRequired: Schema.Boolean,
    userId: Text,
  }),
  Schema.Struct({
    kind: Schema.Literal("connect"),
    setupRequired: Schema.Boolean,
    userId: Text,
    url: Text,
  }),
  Schema.Struct({
    kind: Schema.Literal("join"),
    setupRequired: Schema.Boolean,
    address: Text,
  }),
])
export type OnboardingAccountHistory =
  typeof OnboardingAccountHistorySchema.Type

export const makeOnboardingAccountHistory = Effect.gen(function* () {
  const setupRequired = yield* Ref.make(false)
  const account = yield* Ref.make<OnboardingAccountHistory | undefined>(
    undefined,
  )
  return {
    read: Ref.get(account),
    record: (command: OnboardingCommand, result: OnboardingResult) =>
      Effect.gen(function* () {
        if (result.kind === "welcome")
          yield* Ref.set(setupRequired, result.setupRequired)
        if (result.kind !== "starting" && result.kind !== "ready") return
        if (
          command.kind !== "create" &&
          command.kind !== "connect" &&
          command.kind !== "join"
        )
          return
        const required = yield* Ref.get(setupRequired)
        const entry: OnboardingAccountHistory =
          command.kind === "join"
            ? {
                kind: "join",
                setupRequired: required,
                address: command.address,
              }
            : command.kind === "create"
              ? {
                  kind: "create",
                  setupRequired: required,
                  userId: command.userId,
                }
              : {
                  kind: "connect",
                  setupRequired: required,
                  userId: command.userId,
                  url: command.url,
                }
        yield* Ref.set(account, entry)
      }),
  }
})

export class OuterClientOnboardingHost extends Context.Service<
  OuterClientOnboardingHost,
  {
    readonly command: (
      input: OnboardingCommand,
    ) => Effect.Effect<OnboardingResult>
  }
>()("@outer/client/OnboardingHost") {}
