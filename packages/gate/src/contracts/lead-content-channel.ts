import { LeadContentAddressSchema } from "@outer/gate/contracts/lead"
import { LEAD_MAX_CONTENT_BYTES } from "@outer/gate/contracts/lead-verbs"
import { Schema } from "effect"

export const LEAD_CONTENT_FRAME = {
  control: 0x00,
  data: 0x01,
  end: 0x02,
  more: 0x03,
} as const

export const LEAD_CONTENT_DATA_BYTES = 262_144
export const LEAD_CONTENT_REQUESTS_AT_ONCE = 64
export const LEAD_CONTENT_WINDOW_BYTES = 2_097_152

export const LeadContentRequestIdSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 4_294_967_295 }),
)

const LeadContentSizeSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(LEAD_MAX_CONTENT_BYTES),
)

export const LeadContentForSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("carry"),
    task: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  }),
  Schema.Struct({
    kind: Schema.Literal("folder"),
  }),
]).annotate({
  description:
    "What the content is put for, when it is a piece of a Task's carry or a Folder's files: the lead uses it to refuse puts when it keeps no files and to decide what to let go of for carries. It grants nothing and is never trusted for access.",
})
export type LeadContentFor = Schema.Schema.Type<typeof LeadContentForSchema>

export const LeadContentRequestSchema = Schema.Union([
  Schema.Struct({
    id: LeadContentRequestIdSchema,
    put: Schema.Struct({
      address: LeadContentAddressSchema,
      size: LeadContentSizeSchema,
      offset: LeadContentSizeSchema,
      for: Schema.optionalKey(LeadContentForSchema),
    }),
  }),
  Schema.Struct({
    id: LeadContentRequestIdSchema,
    get: Schema.Struct({
      folderId: Schema.optionalKey(
        Schema.NonEmptyString.check(Schema.isMaxLength(512)),
      ),
      address: LeadContentAddressSchema,
      offset: LeadContentSizeSchema,
      length: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      ),
    }),
  }),
  Schema.Struct({
    id: LeadContentRequestIdSchema,
    cancel: Schema.Literal(true),
  }),
]).annotate({
  description:
    "A request on a content channel, as a control frame. put: the host grants room for the put's data with more frames, and the requester sends no more of it than granted, as data frames of at most 256 KiB under the same id, then an end frame; the host answers once, held or refused, after the end or as soon as it refuses. The host grants only what it can hold: at most 8 MiB of a channel's puts and 4 MiB of its gets at once, so a get never waits on room puts hold, and at most 2 MiB of puts granted and not yet sent. A put whose offset is its size sends no data and asks how much the lead holds: held and complete, or refused offset_mismatch with the count held. get: the host answers content with the object's size, then sends data frames from offset (length bytes, or to the end) and an end frame, or answers refused; it sends at most 2 MiB of a get beyond what the requester has taken, and the requester grants more with more frames as it takes. cancel: the requester wants no more of that id; the host stops sending for it, lets go of what it held for it and answers nothing more. Many requests are in flight on one channel and their data frames interleave; each end sends its control frames ahead of data it has not yet sent.",
})
export type LeadContentRequest = Schema.Schema.Type<
  typeof LeadContentRequestSchema
>

export const LeadContentRefusalSchema = Schema.Literals([
  "invalid",
  "not_served",
  "offset_mismatch",
  "digest_mismatch",
  "too_large",
  "not_lead",
  "missing",
  "not_held",
  "not_kept",
  "too_many",
  "failed",
])
export type LeadContentRefusal = Schema.Schema.Type<
  typeof LeadContentRefusalSchema
>

export const LeadContentAnswerSchema = Schema.Union([
  Schema.Struct({
    id: LeadContentRequestIdSchema,
    outcome: Schema.Literal("held"),
    held: LeadContentSizeSchema,
    complete: Schema.Boolean,
  }),
  Schema.Struct({
    id: LeadContentRequestIdSchema,
    outcome: Schema.Literal("content"),
    size: LeadContentSizeSchema,
    offset: LeadContentSizeSchema,
  }),
  Schema.Struct({
    id: LeadContentRequestIdSchema,
    outcome: Schema.Literal("refused"),
    reason: LeadContentRefusalSchema,
    message: Schema.String,
    held: Schema.optionalKey(LeadContentSizeSchema),
  }),
]).annotate({
  description:
    "The host's one answer to a request, as a control frame. held: the exact count the lead holds of this owner's upload, complete once all of it is held and its sha256 is the address. content: the get's data frames follow. refused: offset_mismatch gives in held the count to continue from; missing, the lead does not hold it for this owner; not_held, a computer that is not the lead does not hold it; not_lead, a put reached a computer that does not lead this owner; too_many, more requests than a channel takes at once; invalid, the request or its data broke the channel's rules, such as data beyond what the host granted; failed, answering failed here.",
})
export type LeadContentAnswer = Schema.Schema.Type<
  typeof LeadContentAnswerSchema
>
