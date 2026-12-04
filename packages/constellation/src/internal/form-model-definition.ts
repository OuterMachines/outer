import { Context, Option, Predicate, Schema } from "effect"

import { type ActionDefinition } from "#contracts/action"
import {
  type FormModelDefinition,
  type FormModelDefinitionId,
  FormModelDefinitionIdSchema,
  FormModelDefinitionTypeId,
  type FormModelDraftDeclaration,
} from "#contracts/form-model"
import { type ResourceDefinition } from "#contracts/resource"
import { type ViewStateDefinition } from "#contracts/view-state"
import { inspectActionDefinition } from "#internal/action-definition"
import { inspectResourceDefinition } from "#internal/resource-definition"
import { inspectViewStateDefinition } from "#internal/view-state-definition"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type RedactedDataCodec = Schema.Codec<{ readonly redacted: true }, unknown>
type CanonicalResourceKeyCodec = Schema.Codec<unknown, string>
type ServiceTags = ReadonlyArray<Context.Service.Any>

type ComposableActionDefinition = ActionDefinition<
  ContextFreeCodec,
  ContextFreeCodec,
  ContextFreeCodec,
  ServiceTags,
  ContextFreeCodec,
  RedactedDataCodec,
  ContextFreeCodec,
  ContextFreeCodec,
  ContextFreeCodec
>

type ComposableResourceDefinition = ResourceDefinition<
  ContextFreeCodec,
  ContextFreeCodec,
  ContextFreeCodec,
  ServiceTags,
  CanonicalResourceKeyCodec,
  "request" | "observer",
  ContextFreeCodec
>

// The submission value is produced only by decoding the current model through
// the submit Action input schema, so the model state must be admissible as
// that schema's encoded side.
type FormSubmissionProof<
  Model extends ViewStateDefinition,
  Submit extends ComposableActionDefinition,
> = [Model["state"]["Type"]] extends [Schema.Codec.Encoded<Submit["input"]>]
  ? []
  : [never]

const GenuineViewStateDefinitionSchema = Schema.declare<ViewStateDefinition>(
  (value): value is ViewStateDefinition =>
    Predicate.isObject(value) &&
    Option.isSome(inspectViewStateDefinition(value)),
  { identifier: "GenuineViewStateDefinition" },
)
const GenuineActionDefinitionSchema =
  Schema.declare<ComposableActionDefinition>(
    (value): value is ComposableActionDefinition =>
      Predicate.isObject(value) &&
      Option.isSome(inspectActionDefinition(value)),
    { identifier: "GenuineActionDefinition" },
  )
const GenuineResourceDefinitionSchema =
  Schema.declare<ComposableResourceDefinition>(
    (value): value is ComposableResourceDefinition =>
      Predicate.isObject(value) &&
      Option.isSome(inspectResourceDefinition(value)),
    { identifier: "GenuineResourceDefinition" },
  )

const FormModelStaticDeclarationSchema = Schema.Struct({
  id: FormModelDefinitionIdSchema,
  model: GenuineViewStateDefinitionSchema,
  submit: GenuineActionDefinitionSchema,
  draft: Schema.optional(
    Schema.Struct({
      resource: GenuineResourceDefinitionSchema,
      action: GenuineActionDefinitionSchema,
    }),
  ),
})

class FormModelDefinitionImplementation<
  Model extends ViewStateDefinition,
  Submit extends ComposableActionDefinition,
  Draft extends FormModelDraftDeclaration | undefined,
> implements FormModelDefinition<Model, Submit, Draft> {
  readonly [FormModelDefinitionTypeId]: typeof FormModelDefinitionTypeId =
    FormModelDefinitionTypeId

  constructor(
    readonly id: FormModelDefinitionId,
    readonly model: Model,
    readonly submit: Submit,
    readonly draft: Draft,
  ) {}
}

export function makeFormModelDefinition<
  Model extends ViewStateDefinition,
  Submit extends ComposableActionDefinition,
>(
  input: {
    readonly id: Schema.Codec.Encoded<typeof FormModelDefinitionIdSchema>
    readonly model: Model
    readonly submit: Submit
  },
  ...proof: FormSubmissionProof<Model, Submit>
): FormModelDefinition<Model, Submit, undefined>
export function makeFormModelDefinition<
  Model extends ViewStateDefinition,
  Submit extends ComposableActionDefinition,
  Draft extends FormModelDraftDeclaration,
>(
  input: {
    readonly id: Schema.Codec.Encoded<typeof FormModelDefinitionIdSchema>
    readonly model: Model
    readonly submit: Submit
    readonly draft: Draft
  },
  ...proof: FormSubmissionProof<Model, Submit>
): FormModelDefinition<Model, Submit, Draft>
export function makeFormModelDefinition(
  input: {
    readonly id: string
    readonly model: ViewStateDefinition
    readonly submit: ComposableActionDefinition
    readonly draft?: FormModelDraftDeclaration
  },
  ...proof: never[]
): FormModelDefinition {
  void proof
  const declaration = Schema.decodeUnknownSync(
    FormModelStaticDeclarationSchema,
  )(input, { onExcessProperty: "error" })

  return new FormModelDefinitionImplementation(
    declaration.id,
    input.model,
    input.submit,
    input.draft,
  )
}
