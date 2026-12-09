import {
  QuestionFieldSchema,
  QuestionValuesSchema,
} from "@outer/gate/contracts/question"
import { Schema } from "effect"

export const NativeInputRequestSchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
  message: Schema.NonEmptyString,
  fields: Schema.Array(QuestionFieldSchema),
})
export type NativeInputRequest = Schema.Schema.Type<
  typeof NativeInputRequestSchema
>

export const NativeInputAnswerSchema = Schema.Struct({
  decision: Schema.Literals(["submit", "decline", "cancel"]),
  values: Schema.optional(QuestionValuesSchema),
})
export type NativeInputAnswer = Schema.Schema.Type<
  typeof NativeInputAnswerSchema
>
