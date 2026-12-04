import { Context, Effect, Result, Schema } from "effect"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type RedactedDataCodec = Schema.Codec<{ readonly redacted: true }, unknown>
type ServiceTags = ReadonlyArray<Context.Service.Any>

type UnkeyedActionConcurrencyPolicy = Exclude<
  ActionConcurrencyPolicy,
  "serialize-by-key"
>

type DuplicateServiceKeys<
  Requires extends ServiceTags,
  Seen extends string = never,
> = Requires extends readonly [
  infer Head extends Context.Service.Any,
  ...infer Tail extends ServiceTags,
]
  ? Head["key"] extends Seen
    ? Head["key"] | DuplicateServiceKeys<Tail, Seen>
    : DuplicateServiceKeys<Tail, Seen | Head["key"]>
  : never

type DuplicateFreeRequires<Requires extends ServiceTags> = [
  DuplicateServiceKeys<Requires>,
] extends [never]
  ? Requires
  : never

export type ActionRequiredServices<Requires extends ServiceTags> =
  Context.Service.Identifier<Requires[number]>

export type ActionConcurrencyMetadata<Key extends ContextFreeCodec> =
  | { readonly policy: UnkeyedActionConcurrencyPolicy }
  | {
      readonly policy: "serialize-by-key"
      readonly key: { readonly codec: Key }
    }

export type ActionOptionalCodecMetadata<Codec extends ContextFreeCodec> =
  | { readonly codec: Codec }
  | undefined

export const ActionConcurrencyPolicySchema = Schema.Literals([
  "parallel",
  "drop-while-running",
  "replace",
  "serialize",
  "serialize-by-key",
])
export type ActionConcurrencyPolicy = Schema.Schema.Type<
  typeof ActionConcurrencyPolicySchema
>

export const ActionDefinitionIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("ActionDefinitionId"))
export type ActionDefinitionId = Schema.Schema.Type<
  typeof ActionDefinitionIdSchema
>

export const ActionExecutionIdSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
).pipe(Schema.brand("ActionExecutionId"))
export type ActionExecutionId = Schema.Schema.Type<
  typeof ActionExecutionIdSchema
>

export const ActionExecutionStateSchema = <
  Success extends ContextFreeCodec,
  ExpectedFailure extends ContextFreeCodec,
  FailurePresentation extends ContextFreeCodec,
>(
  success: Success,
  expectedFailure: ExpectedFailure,
  failurePresentation: FailurePresentation,
) =>
  Schema.Struct({
    active: Schema.Array(ActionExecutionIdSchema),
    queued: Schema.Array(ActionExecutionIdSchema),
    latest: Schema.Union([
      Schema.Struct({ _tag: Schema.Literal("none") }),
      Schema.Struct({
        _tag: Schema.Literal("succeeded"),
        executionId: ActionExecutionIdSchema,
        value: success,
      }),
      Schema.Struct({
        _tag: Schema.Literal("expected-failure"),
        executionId: ActionExecutionIdSchema,
        failure: expectedFailure,
        presentation: failurePresentation,
      }),
    ]),
  })

export type ActionExecutionState<
  Success extends ContextFreeCodec,
  ExpectedFailure extends ContextFreeCodec,
  FailurePresentation extends ContextFreeCodec,
> = Schema.Schema.Type<
  ReturnType<
    typeof ActionExecutionStateSchema<
      Success,
      ExpectedFailure,
      FailurePresentation
    >
  >
>

export const ActionDefinitionTypeId: unique symbol = Symbol(
  "@outer/constellation/ActionDefinition",
)

export interface ActionDefinition<
  Input extends ContextFreeCodec = ContextFreeCodec,
  Success extends ContextFreeCodec = ContextFreeCodec,
  Failure extends ContextFreeCodec = ContextFreeCodec,
  Requires extends ServiceTags = ServiceTags,
  Key extends ContextFreeCodec = ContextFreeCodec,
  Diagnostics extends RedactedDataCodec = RedactedDataCodec,
  FailurePresentation extends ContextFreeCodec = ContextFreeCodec,
  Idempotency extends ContextFreeCodec = never,
  OutcomeFact extends ContextFreeCodec = never,
> {
  readonly [ActionDefinitionTypeId]: typeof ActionDefinitionTypeId
  readonly id: ActionDefinitionId
  readonly input: Input
  readonly success: Success
  readonly failure: Failure
  readonly requires: Requires
  readonly concurrency: ActionConcurrencyMetadata<Key>
  readonly idempotency: ActionOptionalCodecMetadata<Idempotency>
  readonly outcomeFacts: ActionOptionalCodecMetadata<OutcomeFact>
  readonly diagnostics: { readonly codec: Diagnostics }
  readonly failurePresentation: { readonly codec: FailurePresentation }
}

type ActionConcurrencyDeclaration<
  Input extends ContextFreeCodec,
  Key extends ContextFreeCodec,
> =
  | { readonly policy: UnkeyedActionConcurrencyPolicy }
  | {
      readonly policy: "serialize-by-key"
      readonly key: {
        readonly codec: Key
        readonly select: (input: Input["Type"]) => Key["Type"]
      }
    }

type ActionIdempotencyDeclaration<
  Input extends ContextFreeCodec,
  Idempotency extends ContextFreeCodec,
> = {
  readonly codec: Idempotency
  readonly select: (input: Input["Type"]) => Idempotency["Type"]
}

type ActionOutcomeFactsDeclaration<
  Success extends ContextFreeCodec,
  OutcomeFact extends ContextFreeCodec,
> = {
  readonly codec: OutcomeFact
  readonly map: (success: Success["Type"]) => ReadonlyArray<OutcomeFact["Type"]>
}

type ActionRunInput<
  Input extends ContextFreeCodec,
  Idempotency extends ContextFreeCodec,
> = [Idempotency] extends [never]
  ? { readonly input: Input["Type"] }
  : {
      readonly input: Input["Type"]
      readonly idempotency: Idempotency["Type"]
    }

export interface ActionDefinitionConstructor {
  <
    Input extends ContextFreeCodec,
    Success extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    const Requires extends ServiceTags,
    Diagnostics extends RedactedDataCodec,
    FailurePresentation extends ContextFreeCodec,
    Key extends ContextFreeCodec = never,
    Idempotency extends ContextFreeCodec = never,
    OutcomeFact extends ContextFreeCodec = never,
  >(input: {
    readonly id: Schema.Codec.Encoded<typeof ActionDefinitionIdSchema>
    readonly input: Input
    readonly success: Success
    readonly failure: Failure
    readonly requires: Requires & DuplicateFreeRequires<NoInfer<Requires>>
    readonly concurrency: ActionConcurrencyDeclaration<Input, Key>
    readonly idempotency?: ActionIdempotencyDeclaration<Input, Idempotency>
    readonly outcomeFacts?: ActionOutcomeFactsDeclaration<Success, OutcomeFact>
    readonly diagnostics: {
      readonly codec: Diagnostics
      readonly map: (
        outcome: Result.Result<Success["Type"], Failure["Type"]>,
      ) => Diagnostics["Type"]
    }
    readonly failurePresentation: {
      readonly codec: FailurePresentation
      readonly map: (failure: Failure["Type"]) => FailurePresentation["Type"]
    }
    readonly run: (
      input: ActionRunInput<Input, Idempotency>,
    ) => Effect.Effect<
      Success["Type"],
      Failure["Type"],
      ActionRequiredServices<Requires>
    >
  }): ActionDefinition<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  >
}
