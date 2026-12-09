import { Context, Schema } from "effect"

import { type ActionDefinition } from "#contracts/action"
import { type ResourceDefinition } from "#contracts/resource"
import { type ViewStateDefinition } from "#contracts/view-state"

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

export const FormModelDefinitionIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("FormModelDefinitionId"))
export type FormModelDefinitionId = Schema.Schema.Type<
  typeof FormModelDefinitionIdSchema
>

export const FormModelDefinitionTypeId: unique symbol = Symbol(
  "@outer/constellation/FormModelDefinition",
)

export interface FormModelDraftDeclaration<
  DraftResource extends ComposableResourceDefinition =
    ComposableResourceDefinition,
  DraftAction extends ComposableActionDefinition = ComposableActionDefinition,
> {
  readonly resource: DraftResource
  readonly action: DraftAction
}

export interface FormModelDefinition<
  Model extends ViewStateDefinition = ViewStateDefinition,
  Submit extends ComposableActionDefinition = ComposableActionDefinition,
  Draft extends FormModelDraftDeclaration | undefined =
    | FormModelDraftDeclaration
    | undefined,
> {
  readonly [FormModelDefinitionTypeId]: typeof FormModelDefinitionTypeId
  readonly id: FormModelDefinitionId
  readonly model: Model
  readonly submit: Submit
  readonly draft: Draft
}

type FormSubmissionProof<
  Model extends ViewStateDefinition,
  Submit extends ComposableActionDefinition,
> = [Model["state"]["Type"]] extends [Schema.Codec.Encoded<Submit["input"]>]
  ? []
  : [never]

export interface FormModelDefinitionConstructor {
  <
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
  <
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
}
