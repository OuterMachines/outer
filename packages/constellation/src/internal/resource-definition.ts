import { Context, Effect, Option, Schema, Scope } from "effect"

import {
  type ResourceDefinition,
  type ResourceDefinitionId,
  ResourceDefinitionIdSchema,
  ResourceDefinitionTypeId,
  type ResourceObserverPublisher,
  type ResourceRequiredServices,
} from "#contracts/resource"
import type { RuntimeIdentity } from "#internal/runtime-identity"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type CanonicalResourceKeyCodec = Schema.Codec<unknown, string>
type ServiceTags = ReadonlyArray<Context.Service.Any>
type StaticFunctionResult =
  | object
  | string
  | number
  | bigint
  | boolean
  | symbol
  | null
  | undefined
  | void
type StaticFunction = (...args: never[]) => StaticFunctionResult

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

const ContextFreeCodecSchema = Schema.declare<ContextFreeCodec>(
  (value): value is ContextFreeCodec => Schema.isSchema(value),
  { identifier: "ContextFreeResourceCodec" },
)
const CanonicalResourceKeyCodecSchema =
  Schema.declare<CanonicalResourceKeyCodec>(
    (value): value is CanonicalResourceKeyCodec => Schema.isSchema(value),
    { identifier: "CanonicalResourceKeyCodec" },
  )
const ResourceServiceTagSchema = Schema.declare<Context.Service.Any>(
  Context.isKey,
  { identifier: "ResourceServiceTag" },
)
const StaticFunctionSchema = Schema.declare<StaticFunction>(
  (value): value is StaticFunction => typeof value === "function",
  { identifier: "ResourceStaticFunction" },
)

const ResourceStaticCommonFields = {
  id: ResourceDefinitionIdSchema,
  input: ContextFreeCodecSchema,
  value: ContextFreeCodecSchema,
  failure: ContextFreeCodecSchema,
  requires: Schema.Array(ResourceServiceTagSchema),
  key: Schema.Struct({
    codec: CanonicalResourceKeyCodecSchema,
    select: StaticFunctionSchema,
  }),
}

const ResourceRequestWithoutFactsDeclarationSchema = Schema.Struct({
  ...ResourceStaticCommonFields,
  mode: Schema.Literal("request"),
  refreshOn: Schema.Literal("none"),
  acquire: StaticFunctionSchema,
})
const ResourceRequestWithFactsDeclarationSchema = Schema.Struct({
  ...ResourceStaticCommonFields,
  mode: Schema.Literal("request"),
  refreshOn: Schema.Struct({ facts: ContextFreeCodecSchema }),
  acquire: StaticFunctionSchema,
})
const ResourceObserverDeclarationSchema = Schema.Struct({
  ...ResourceStaticCommonFields,
  mode: Schema.Literal("observer"),
  refreshOn: Schema.Literal("none"),
  acquire: StaticFunctionSchema,
})
const ResourceStaticDeclarationSchema = Schema.Union([
  ResourceRequestWithoutFactsDeclarationSchema,
  ResourceRequestWithFactsDeclarationSchema,
  ResourceObserverDeclarationSchema,
])

const ResourceRequiredServiceKeysSchema = Schema.Array(Schema.String).check(
  Schema.makeFilter((keys) =>
    keys.some((key, index) => keys.indexOf(key) !== index)
      ? "Expected duplicate-free Resource service tags"
      : undefined,
  ),
)

type RuntimeResourceAuthorInput = {
  readonly id: string
  readonly input: ContextFreeCodec
  readonly value: ContextFreeCodec
  readonly failure: ContextFreeCodec
  readonly requires: ServiceTags
  readonly key: {
    readonly codec: CanonicalResourceKeyCodec
    readonly select: StaticFunction
  }
  readonly acquire: StaticFunction
} & (
  | {
      readonly mode: "request"
      readonly refreshOn: "none" | { readonly facts: ContextFreeCodec }
    }
  | { readonly mode: "observer"; readonly refreshOn: "none" }
)

export type ResourceDefinitionInspection<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
  Mode extends "request" | "observer",
> = {
  readonly key: ResourceKeyDeclaration<Input, Key>
} & (Mode extends "request"
  ? {
      readonly mode: "request"
      readonly acquire: (
        input: ResourceRequestAcquireInput<Input, Key>,
      ) => Effect.Effect<
        Value["Type"],
        Failure["Type"],
        ResourceRequiredServices<Requires> | Scope.Scope
      >
    }
  : {
      readonly mode: "observer"
      readonly acquire: (
        input: ResourceObserverAcquireInput<Input, Value, Key>,
      ) => Effect.Effect<
        void,
        Failure["Type"],
        ResourceRequiredServices<Requires> | Scope.Scope
      >
    })

interface OpaqueResourceDefinitionInspection {
  readonly mode: "request" | "observer"
  readonly key: {
    readonly codec: CanonicalResourceKeyCodec
    readonly select: StaticFunction
  }
  readonly acquire: StaticFunction
}

interface RuntimeResourceDefinition {
  readonly [ResourceDefinitionTypeId]: typeof ResourceDefinitionTypeId
  readonly id: ResourceDefinitionId
  readonly input: ContextFreeCodec
  readonly value: ContextFreeCodec
  readonly failure: ContextFreeCodec
  readonly requires: ServiceTags
  readonly key: { readonly codec: CanonicalResourceKeyCodec }
  readonly mode: "request" | "observer"
  readonly refreshOn: "none" | { readonly facts: ContextFreeCodec }
  readonly lifetime: "surface"
  readonly activation: "attached"
  readonly cache: "scope-local"
  readonly retry: "none"
  readonly supervision: "interest-bound"
  readonly replacement: "release-then-acquire"
  readonly previous: "discard" | "retain-stale-same-key"
}

const ResourceDefinitionInspectionTypeId = Symbol(
  "@outer/constellation/ResourceDefinitionInspection",
)

class ResourceDefinitionImplementation {
  readonly [ResourceDefinitionTypeId]: typeof ResourceDefinitionTypeId =
    ResourceDefinitionTypeId
  readonly lifetime = "surface" as const
  readonly activation = "attached" as const
  readonly cache = "scope-local" as const
  readonly retry = "none" as const
  readonly supervision = "interest-bound" as const
  readonly replacement = "release-then-acquire" as const
  readonly #inspection: OpaqueResourceDefinitionInspection

  constructor(
    readonly id: ResourceDefinitionId,
    readonly input: ContextFreeCodec,
    readonly value: ContextFreeCodec,
    readonly failure: ContextFreeCodec,
    readonly requires: ServiceTags,
    readonly key: { readonly codec: CanonicalResourceKeyCodec },
    readonly mode: "request" | "observer",
    readonly refreshOn: "none" | { readonly facts: ContextFreeCodec },
    readonly previous: "discard" | "retain-stale-same-key",
    inspection: OpaqueResourceDefinitionInspection,
  ) {
    this.#inspection = inspection
  }

  [ResourceDefinitionInspectionTypeId](): OpaqueResourceDefinitionInspection {
    return this.#inspection
  }
}

export function makeResourceDefinition<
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
export function makeResourceDefinition<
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
export function makeResourceDefinition<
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
export function makeResourceDefinition(
  input: RuntimeResourceAuthorInput,
  ...proof: never[]
): RuntimeResourceDefinition {
  void proof
  const declaration = Schema.decodeUnknownSync(ResourceStaticDeclarationSchema)(
    input,
    { onExcessProperty: "error" },
  )
  Schema.decodeUnknownSync(ResourceRequiredServiceKeysSchema)(
    declaration.requires.map((service) => service.key),
    { onExcessProperty: "error" },
  )

  return new ResourceDefinitionImplementation(
    declaration.id,
    input.input,
    input.value,
    input.failure,
    input.requires,
    { codec: input.key.codec },
    input.mode,
    input.refreshOn,
    input.mode === "request" ? "discard" : "retain-stale-same-key",
    {
      mode: input.mode,
      key: input.key,
      acquire: input.acquire,
    },
  )
}

export function inspectResourceDefinition<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
  Mode extends "request" | "observer",
  Facts extends ContextFreeCodec,
>(
  candidate: ResourceDefinition<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  >,
): Option.Option<
  ResourceDefinitionInspection<Input, Value, Failure, Requires, Key, Mode>
>
export function inspectResourceDefinition(
  candidate: RuntimeIdentity,
): Option.Option<OpaqueResourceDefinitionInspection>
export function inspectResourceDefinition(
  candidate: RuntimeIdentity,
): Option.Option<OpaqueResourceDefinitionInspection> {
  return candidate instanceof ResourceDefinitionImplementation
    ? Option.some(candidate[ResourceDefinitionInspectionTypeId]())
    : Option.none()
}
