import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import { Schema } from "effect"

const RetiredPromptFieldsSchema = Schema.Struct({
  roleRef: Schema.optional(Schema.Never),
  roleLabel: Schema.optional(Schema.Never),
  roleId: Schema.optional(Schema.Never),
  agentId: Schema.optional(Schema.Never),
  agentLabel: Schema.optional(Schema.Never),
  model: Schema.optional(Schema.Never),
  modelRouteRef: Schema.optional(Schema.Never),
  processorId: Schema.optional(Schema.Never),
  effort: Schema.optional(Schema.Never),
  speedEnabled: Schema.optional(Schema.Never),
  variant: Schema.optional(Schema.Never),
  serviceTier: Schema.optional(Schema.Never),
})
const PromptPartSelectionSchema = Schema.Struct({
  ...RetiredPromptFieldsSchema.fields,
  type: Schema.optional(Schema.String.check(Schema.isPattern(/^(?!role$)/u))),
  kind: Schema.optional(Schema.String.check(Schema.isPattern(/^(?!role$)/u))),
})
const PromptSelectionSchema = Schema.Struct({
  ...RetiredPromptFieldsSchema.fields,
  parts: Schema.optional(Schema.Array(PromptPartSelectionSchema)),
  transcriptParts: Schema.optional(Schema.Array(PromptPartSelectionSchema)),
})
const decodeNestedSelection = Schema.decodeUnknownSync(
  Schema.Struct({
    executionSelection: Schema.optional(Schema.Never),
  }),
)
const decodePrompt = Schema.decodeUnknownSync(PromptSelectionSchema)
const decodeRecord = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown),
)
const decodeSelection = Schema.decodeUnknownSync(ExecutionSelectionTupleSchema)

export function validatePromptSelection<T>(input: T): T {
  decodePrompt(input)
  const record = decodeRecord(input)
  if (record.executionSelection !== undefined) {
    decodeSelection(record.executionSelection, { onExcessProperty: "error" })
  }
  if (record.input !== undefined) {
    validatePromptSelection(record.input)
    if (record.executionSelection !== undefined)
      decodeNestedSelection(record.input)
  }
  return input
}
