import { Schema } from "effect"

export const ThreadTraceJsonSchema = Schema.MutableJson
export const ThreadTraceJsonRecordSchema = Schema.Record(
  Schema.String,
  ThreadTraceJsonSchema,
)
