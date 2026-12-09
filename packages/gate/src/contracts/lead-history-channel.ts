import {
  LeadCursorSchema,
  LeadFeedEntrySchema,
} from "@outer/gate/contracts/lead"
import {
  LEAD_MAX_WATCH_ENTRIES,
  LeadBackfillAnswerSchema,
  LeadBackfillSchema,
} from "@outer/gate/contracts/lead-verbs"
import { Schema } from "effect"

export const LeadHistoryRequestSchema = Schema.Union([
  Schema.Struct({
    after: LeadCursorSchema,
    until: LeadCursorSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("backfill"),
    request: LeadBackfillSchema,
  }),
]).annotate({
  identifier: "LeadHistoryRequest",
  description:
    "A computer's request on a history channel to another computer of the same owner: either send consecutive feed entries from after up to until for chain verification, or serve a newest-first historical backfill page or on-demand Task below a tip snapshot cut.",
})
export type LeadHistoryRequest = Schema.Schema.Type<
  typeof LeadHistoryRequestSchema
>

export const LeadHistoryRefusalSchema = Schema.Literals([
  "invalid",
  "not_served",
  "unavailable",
  "diverged",
  "behind",
])
export type LeadHistoryRefusal = Schema.Schema.Type<
  typeof LeadHistoryRefusalSchema
>

export const LeadHistoryFrameSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("entries"),
    entries: Schema.Array(LeadFeedEntrySchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(LEAD_MAX_WATCH_ENTRIES),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("done"),
    cursor: LeadCursorSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("backfill_batch"),
    answer: LeadBackfillAnswerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    reason: LeadHistoryRefusalSchema,
    message: Schema.String,
  }),
]).annotate({
  identifier: "LeadHistoryFrame",
  description:
    "A peer sends consecutive revisions ending with the requested cursor, a backfill_batch answer for a backfill request, or refuses if it cannot supply the requested history.",
})
export type LeadHistoryFrame = Schema.Schema.Type<typeof LeadHistoryFrameSchema>
