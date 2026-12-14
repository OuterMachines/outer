import {
  type AttemptStartInput,
  AttemptWithheldCallablesSchema,
  attemptWithheldCallablesBlock,
} from "@outer/gate/contracts/invocation"
import {
  type PublishedCallable,
  PublishedCallableSchema,
} from "@outer/services/tool"
import {
  type Effect,
  Context as EffectContext,
  Schema,
  type Types,
} from "effect"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

export const TaskPromptToolCatalogInputSchema = Schema.Struct({
  taskId: NonEmptyString,
  personId: NonEmptyString,
  spaceId: NonEmptyString,
})
export type TaskPromptToolCatalogInput = Schema.Schema.Type<
  typeof TaskPromptToolCatalogInputSchema
>

export const TaskPromptToolDescriptorSchema = UnknownRecordSchema
export type TaskPromptToolDescriptor = Schema.Schema.Type<
  typeof TaskPromptToolDescriptorSchema
>

export const TaskPromptToolCatalogResultSchema = Schema.Struct({
  publishedCallables: Schema.Array(PublishedCallableSchema),
  modelToolDescriptors: Schema.Array(TaskPromptToolDescriptorSchema),
  providerRefs: Schema.Array(NonEmptyString),
  /**
   * The callables a visibility policy kept from this prompt. Required,
   * not optional: a catalog that carries an EMPTY block has recorded that
   * nothing was withheld, which is a different claim from a catalog that carries
   * no block at all.
   */
  withheldCallables: AttemptWithheldCallablesSchema,
})
export type TaskPromptToolCatalogResult = Omit<
  Schema.Schema.Type<typeof TaskPromptToolCatalogResultSchema>,
  "publishedCallables"
> & {
  readonly publishedCallables: ReadonlyArray<PublishedCallable>
}

export type TaskPromptToolCatalogServiceApi = {
  readonly currentForTask: (
    input: TaskPromptToolCatalogInput,
  ) => Effect.Effect<ReadonlyArray<PublishedCallable>, Error>
  readonly listForTaskPrompt: (
    input: TaskPromptToolCatalogInput,
  ) => Effect.Effect<TaskPromptToolCatalogResult, Error>
}

export class TaskPromptToolCatalogService extends EffectContext.Service<
  TaskPromptToolCatalogService,
  TaskPromptToolCatalogServiceApi
>()("@outer/distro/TaskPromptToolCatalogService") {}

export const EMPTY_TASK_PROMPT_TOOL_CATALOG: TaskPromptToolCatalogResult = {
  publishedCallables: [],
  modelToolDescriptors: [],
  providerRefs: [],
  withheldCallables: attemptWithheldCallablesBlock({ entries: [] }),
}

export function withTaskPromptTools(
  start: AttemptStartInput,
  catalogued: TaskPromptToolCatalogResult,
): AttemptStartInput {
  const input: Types.Mutable<AttemptStartInput["input"]> = {
    ...start.input,
    toolCatalog: {
      kind: "task_prompt_tool_catalog",
      publishedCallableCount: catalogued.publishedCallables.length,
      providerRefs: catalogued.providerRefs,
    },
  }
  if (catalogued.modelToolDescriptors.length > 0)
    input.toolDescriptors = catalogued.modelToolDescriptors
  if (catalogued.publishedCallables.length > 0)
    input.publishedCallables = catalogued.publishedCallables
  const listed: Types.Mutable<AttemptStartInput> = {
    ...start,
    input,
    withheldCallables: catalogued.withheldCallables,
  }
  return listed
}
