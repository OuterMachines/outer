import { Context, Effect, Schema, Scope } from "effect"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type CanonicalResourceKeyCodec = Schema.Codec<unknown, string>
type ServiceTags = ReadonlyArray<Context.Service.Any>

type Equal<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false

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

type ClosedTaggedFactCodec<Facts extends ContextFreeCodec> =
  Facts["Type"] extends { readonly _tag: infer Tag extends string }
    ? string extends Tag
      ? never
      : Facts
    : never

type ExactAcquireEffect<AcquireEffect, Success, Failure, Services> =
  Equal<Effect.Success<AcquireEffect>, Success> extends true
    ? Equal<Effect.Error<AcquireEffect>, Failure> extends true
      ? Equal<Effect.Services<AcquireEffect>, Services> extends true
        ? true
        : false
      : false
    : false

type ExactAcquireProof<AcquireEffect, Success, Failure, Services> =
  ExactAcquireEffect<AcquireEffect, Success, Failure, Services> extends true
    ? []
    : [never]

interface ResourceKeyDeclaration<
  Input extends ContextFreeCodec,
  Key extends CanonicalResourceKeyCodec,
> {
  readonly codec: Key
  readonly select: (input: Input["Type"]) => Key["Type"]
}

interface ResourceRequestAcquireInput<
  Input extends ContextFreeCodec,
  Key extends CanonicalResourceKeyCodec,
> {
  readonly input: Input["Type"]
  readonly key: Key["Type"]
}

interface ResourceObserverAcquireInput<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Key extends CanonicalResourceKeyCodec,
> extends ResourceRequestAcquireInput<Input, Key> {
  readonly publish: ResourceObserverPublisher<Schema.Codec.Encoded<Value>>
}

interface ResourceDefinitionCommonAuthorInput<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
> {
  readonly id: Schema.Codec.Encoded<typeof ResourceDefinitionIdSchema>
  readonly input: Input
  readonly value: Value
  readonly failure: Failure
  readonly requires: Requires & DuplicateFreeRequires<NoInfer<Requires>>
  readonly key: ResourceKeyDeclaration<Input, Key>
}

export type ResourceRequiredServices<Requires extends ServiceTags> =
  Context.Service.Identifier<Requires[number]>

export const ResourceDefinitionIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("ResourceDefinitionId"))
export type ResourceDefinitionId = Schema.Schema.Type<
  typeof ResourceDefinitionIdSchema
>

export const ResourceDefinitionTypeId: unique symbol = Symbol(
  "@outer/constellation/ResourceDefinition",
)

export interface ResourceObserverPublisher<ValueEncoded> {
  readonly initial: (encoded: ValueEncoded) => Effect.Effect<void>
  readonly replay: (encoded: ValueEncoded) => Effect.Effect<void>
  readonly drain: Effect.Effect<void>
  readonly live: (encoded: ValueEncoded) => Effect.Effect<void>
  readonly reconnecting: Effect.Effect<void>
}

export interface ResourceDefinition<
  Input extends ContextFreeCodec = ContextFreeCodec,
  Value extends ContextFreeCodec = ContextFreeCodec,
  Failure extends ContextFreeCodec = ContextFreeCodec,
  Requires extends ServiceTags = ServiceTags,
  Key extends CanonicalResourceKeyCodec = CanonicalResourceKeyCodec,
  Mode extends "request" | "observer" = "request" | "observer",
  Facts extends ContextFreeCodec = never,
> {
  readonly [ResourceDefinitionTypeId]: typeof ResourceDefinitionTypeId
  readonly id: ResourceDefinitionId
  readonly input: Input
  readonly value: Value
  readonly failure: Failure
  readonly requires: Requires
  readonly key: { readonly codec: Key }
  readonly mode: Mode
  readonly refreshOn: Mode extends "observer"
    ? "none"
    : [Facts] extends [never]
      ? "none"
      : { readonly facts: Facts }
  readonly lifetime: "surface"
  readonly activation: "attached"
  readonly cache: "scope-local"
  readonly retry: "none"
  readonly supervision: "interest-bound"
  readonly replacement: "release-then-acquire"
  readonly previous: Mode extends "request"
    ? "discard"
    : "retain-stale-same-key"
}

export interface ResourceDefinitionConstructor {
  <
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    const Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    AcquireEffect,
  >(
    input: ResourceDefinitionCommonAuthorInput<
      Input,
      Value,
      Failure,
      Requires,
      Key
    > & {
      readonly mode: "request"
      readonly refreshOn: "none"
      readonly acquire: (
        input: ResourceRequestAcquireInput<Input, Key>,
      ) => AcquireEffect
    },
    ...proof: ExactAcquireProof<
      AcquireEffect,
      Value["Type"],
      Failure["Type"],
      ResourceRequiredServices<Requires> | Scope.Scope
    >
  ): ResourceDefinition<Input, Value, Failure, Requires, Key, "request">
  <
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    const Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Facts extends ContextFreeCodec,
    AcquireEffect,
  >(
    input: ResourceDefinitionCommonAuthorInput<
      Input,
      Value,
      Failure,
      Requires,
      Key
    > & {
      readonly mode: "request"
      readonly refreshOn: {
        readonly facts: Facts & ClosedTaggedFactCodec<NoInfer<Facts>>
      }
      readonly acquire: (
        input: ResourceRequestAcquireInput<Input, Key>,
      ) => AcquireEffect
    },
    ...proof: ExactAcquireProof<
      AcquireEffect,
      Value["Type"],
      Failure["Type"],
      ResourceRequiredServices<Requires> | Scope.Scope
    >
  ): ResourceDefinition<Input, Value, Failure, Requires, Key, "request", Facts>
  <
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    const Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    AcquireEffect,
  >(
    input: ResourceDefinitionCommonAuthorInput<
      Input,
      Value,
      Failure,
      Requires,
      Key
    > & {
      readonly mode: "observer"
      readonly refreshOn: "none"
      readonly acquire: (
        input: ResourceObserverAcquireInput<Input, Value, Key>,
      ) => AcquireEffect
    },
    ...proof: ExactAcquireProof<
      AcquireEffect,
      void,
      Failure["Type"],
      ResourceRequiredServices<Requires> | Scope.Scope
    >
  ): ResourceDefinition<Input, Value, Failure, Requires, Key, "observer">
}

export const ResourceStateSchema = <
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
>(
  value: Value,
  failure: Failure,
) =>
  Schema.Union([
    Schema.Struct({ status: Schema.Literal("disabled") }),
    Schema.Struct({ status: Schema.Literal("pending") }),
    Schema.Struct({
      status: Schema.Literal("ready"),
      value,
      freshness: Schema.Literals(["fresh", "stale"]),
    }),
    Schema.Struct({
      status: Schema.Literal("refreshing"),
      value,
      freshness: Schema.Literal("stale"),
    }),
    Schema.Struct({
      status: Schema.Literal("failed"),
      failure,
      previous: Schema.optional(value),
    }),
  ])

export type ResourceState<
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
> = Schema.Schema.Type<ReturnType<typeof ResourceStateSchema<Value, Failure>>>
