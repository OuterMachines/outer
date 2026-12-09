import { Context, Effect, Option, Result, Schema } from "effect"

import {
  type ActionConcurrencyMetadata,
  type ActionConcurrencyPolicy,
  type ActionDefinition,
  type ActionDefinitionId,
  ActionDefinitionIdSchema,
  ActionDefinitionTypeId,
  type ActionOptionalCodecMetadata,
  type ActionRequiredServices,
} from "#contracts/action"
import type { RuntimeIdentity } from "#internal/runtime-identity"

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

const ActionRequiredServiceKeysSchema = Schema.Array(Schema.String).check(
  Schema.makeFilter((keys) =>
    keys.some((key, index) => keys.indexOf(key) !== index)
      ? "Expected duplicate-free Action service tags"
      : undefined,
  ),
)

const ActionUnkeyedConcurrencySchema = Schema.Struct({
  policy: Schema.Literals([
    "parallel",
    "drop-while-running",
    "replace",
    "serialize",
  ]),
})
const ActionKeyedConcurrencySchema = Schema.Struct({
  policy: Schema.Literal("serialize-by-key"),
  key: Schema.Struct({
    codec: Schema.Unknown,
    select: Schema.Unknown,
  }),
})
const ActionOptionalSelectorSchema = Schema.Struct({
  codec: Schema.Unknown,
  select: Schema.Unknown,
})
const ActionOptionalMapperSchema = Schema.Struct({
  codec: Schema.Unknown,
  map: Schema.Unknown,
})
const ActionStaticDeclarationSchema = Schema.Struct({
  id: ActionDefinitionIdSchema,
  input: Schema.Unknown,
  success: Schema.Unknown,
  failure: Schema.Unknown,
  requires: Schema.Array(Schema.Unknown),
  concurrency: Schema.Union([
    ActionUnkeyedConcurrencySchema,
    ActionKeyedConcurrencySchema,
  ]),
  idempotency: Schema.optional(ActionOptionalSelectorSchema),
  outcomeFacts: Schema.optional(ActionOptionalMapperSchema),
  diagnostics: ActionOptionalMapperSchema,
  failurePresentation: ActionOptionalMapperSchema,
  run: Schema.Unknown,
})

const ActionDefinitionInspectionTypeId = Symbol(
  "@outer/constellation/ActionDefinitionInspection",
)

export interface ActionDefinitionInspection<
  Input extends ContextFreeCodec,
  Success extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends ContextFreeCodec,
  Diagnostics extends RedactedDataCodec,
  FailurePresentation extends ContextFreeCodec,
  Idempotency extends ContextFreeCodec,
  OutcomeFact extends ContextFreeCodec,
> {
  readonly concurrency: ActionConcurrencyDeclaration<Input, Key>
  readonly idempotency:
    | ActionIdempotencyDeclaration<Input, Idempotency>
    | undefined
  readonly outcomeFacts:
    | ActionOutcomeFactsDeclaration<Success, OutcomeFact>
    | undefined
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
}

class ActionDefinitionImplementation<
  Input extends ContextFreeCodec,
  Success extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends ContextFreeCodec,
  Diagnostics extends RedactedDataCodec,
  FailurePresentation extends ContextFreeCodec,
  Idempotency extends ContextFreeCodec,
  OutcomeFact extends ContextFreeCodec,
> implements ActionDefinition<
  Input,
  Success,
  Failure,
  Requires,
  Key,
  Diagnostics,
  FailurePresentation,
  Idempotency,
  OutcomeFact
> {
  readonly [ActionDefinitionTypeId]: typeof ActionDefinitionTypeId =
    ActionDefinitionTypeId
  readonly #inspection: ActionDefinitionInspection<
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

  constructor(
    readonly id: ActionDefinitionId,
    readonly input: Input,
    readonly success: Success,
    readonly failure: Failure,
    readonly requires: Requires,
    readonly concurrency: ActionConcurrencyMetadata<Key>,
    readonly idempotency: ActionOptionalCodecMetadata<Idempotency>,
    readonly outcomeFacts: ActionOptionalCodecMetadata<OutcomeFact>,
    readonly diagnostics: { readonly codec: Diagnostics },
    readonly failurePresentation: { readonly codec: FailurePresentation },
    inspection: ActionDefinitionInspection<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
  ) {
    this.#inspection = inspection
  }

  [ActionDefinitionInspectionTypeId](): ActionDefinitionInspection<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  > {
    return this.#inspection
  }
}

export const makeActionDefinition = <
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
> => {
  const declaration = Schema.decodeUnknownSync(ActionStaticDeclarationSchema)(
    input,
    { onExcessProperty: "error" },
  )
  Schema.decodeUnknownSync(ActionRequiredServiceKeysSchema)(
    input.requires.map((service) => service.key),
    { onExcessProperty: "error" },
  )

  const concurrency: ActionConcurrencyMetadata<Key> =
    input.concurrency.policy === "serialize-by-key"
      ? {
          policy: "serialize-by-key",
          key: { codec: input.concurrency.key.codec },
        }
      : { policy: input.concurrency.policy }
  const idempotency = input.idempotency
    ? { codec: input.idempotency.codec }
    : undefined
  const outcomeFacts = input.outcomeFacts
    ? { codec: input.outcomeFacts.codec }
    : undefined

  return new ActionDefinitionImplementation(
    declaration.id,
    input.input,
    input.success,
    input.failure,
    input.requires,
    concurrency,
    idempotency,
    outcomeFacts,
    { codec: input.diagnostics.codec },
    { codec: input.failurePresentation.codec },
    {
      concurrency: input.concurrency,
      idempotency: input.idempotency,
      outcomeFacts: input.outcomeFacts,
      diagnostics: input.diagnostics,
      failurePresentation: input.failurePresentation,
      run: input.run,
    },
  )
}

export function inspectActionDefinition<
  Input extends ContextFreeCodec,
  Success extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends ContextFreeCodec,
  Diagnostics extends RedactedDataCodec,
  FailurePresentation extends ContextFreeCodec,
  Idempotency extends ContextFreeCodec,
  OutcomeFact extends ContextFreeCodec,
>(
  candidate: ActionDefinition<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  >,
): Option.Option<
  ActionDefinitionInspection<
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
>
export function inspectActionDefinition(
  candidate: RuntimeIdentity,
): Option.Option<object>
export function inspectActionDefinition(
  candidate: RuntimeIdentity,
): Option.Option<object> {
  return candidate instanceof ActionDefinitionImplementation
    ? Option.some(candidate[ActionDefinitionInspectionTypeId]())
    : Option.none()
}
