import { GrantConsequenceClassSchema } from "@outer/gate/contracts/grant-principal"
import { Schema } from "effect"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const InstructionCallableRefSchema = NonEmptyStringSchema
const InstructionResourceRefSchema = NonEmptyStringSchema

export const InstructionGrantClassInputSchema = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      callableRef: InstructionCallableRefSchema,
      version: NonEmptyStringSchema,
    }),
  ),
  resources: Schema.Array(
    Schema.Struct({
      resourceRef: InstructionResourceRefSchema,
      capabilities: Schema.Array(NonEmptyStringSchema),
    }),
  ),
  consequences: Schema.Array(GrantConsequenceClassSchema),
})
export type InstructionGrantClassInput = Schema.Schema.Type<
  typeof InstructionGrantClassInputSchema
>

export const PromptContributionSchema = Schema.Struct({
  contributionId: NonEmptyStringSchema,
  version: NonEmptyStringSchema,
  content: NonEmptyStringSchema,
}).annotate({
  identifier: "PromptContribution",
  description:
    "One section of a Space's system prompt: its id, the version it was read at and its text, placed as written.",
})
export type PromptContribution = Schema.Schema.Type<
  typeof PromptContributionSchema
>
