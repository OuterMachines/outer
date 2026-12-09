import { RuntimeEventEnvelopeSchema } from "@outer/gate"
import { Schema } from "effect"

export const RunTraceContextSchema = Schema.Struct({
  accepted: Schema.Literal(true),
  eventId: Schema.String,
  runId: Schema.String,
  threadId: Schema.String,
  spaceId: Schema.String,
  generationId: Schema.String,
  itemId: Schema.String,
  prompt: Schema.String,
  createdAt: Schema.String,
  status: Schema.Literal("queued"),
  events: Schema.Array(RuntimeEventEnvelopeSchema),
})
export type RunTraceContext = Schema.Schema.Type<typeof RunTraceContextSchema>
