import { Schema } from "effect"
import { AttachmentID } from "./ids.js"

export const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
export type UnknownRecord = Schema.Schema.Type<typeof UnknownRecord>

export const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
export type NonNegativeInteger = Schema.Schema.Type<typeof NonNegativeInteger>

export const TurnStatus = Schema.Union([
  Schema.Literal("streaming"),
  Schema.Literal("completed"),
  Schema.Literal("failed"),
])
export type TurnStatus = Schema.Schema.Type<typeof TurnStatus>

export const ActivityStatus = Schema.Union([
  Schema.Literal("pending"),
  Schema.Literal("running"),
  Schema.Literal("completed"),
  Schema.Literal("failed"),
  Schema.Literal("cancelled"),
])
export type ActivityStatus = Schema.Schema.Type<typeof ActivityStatus>

export const AttachmentKind = Schema.Union([
  Schema.Literal("image"),
  Schema.Literal("file"),
  Schema.Literal("audio"),
  Schema.Literal("resource"),
])
export type AttachmentKind = Schema.Schema.Type<typeof AttachmentKind>

export const AttachmentVisibility = Schema.Union([
  Schema.Literal("model"),
  Schema.Literal("transcript"),
])
export type AttachmentVisibility = Schema.Schema.Type<
  typeof AttachmentVisibility
>

export const ItemType = Schema.Union([
  Schema.Literal("assistant_message"),
  Schema.Literal("user_message"),
  Schema.Literal("tool_invocation"),
  Schema.Literal("proposition"),
  Schema.Literal("system"),
])
export type ItemType = Schema.Schema.Type<typeof ItemType>

export const ItemRole = Schema.Union([
  Schema.Literal("user"),
  Schema.Literal("assistant"),
  Schema.Literal("system"),
  Schema.Literal("tool"),
])
export type ItemRole = Schema.Schema.Type<typeof ItemRole>

export const PartType = Schema.Union([
  Schema.Literal("text"),
  Schema.Literal("reasoning_summary"),
  Schema.Literal("reasoning_raw"),
  Schema.Literal("tool_call"),
  Schema.Literal("tool_result"),
  Schema.Literal("shell_command"),
  Schema.Literal("patch"),
  Schema.Literal("media"),
  Schema.Literal("artifact"),
  Schema.Literal("proposition"),
])
export type PartType = Schema.Schema.Type<typeof PartType>

export const PartRole = Schema.Union([
  Schema.Literal("answer"),
  Schema.Literal("trace"),
  Schema.Literal("step"),
  Schema.Literal("reasoning"),
  Schema.Literal("tool"),
  Schema.Literal("artifact"),
])
export type PartRole = Schema.Schema.Type<typeof PartRole>

export const Audience = Schema.Union([
  Schema.Literal("user"),
  Schema.Literal("debug"),
  Schema.Literal("internal"),
])
export type Audience = Schema.Schema.Type<typeof Audience>

export const PartFormat = Schema.Union([
  Schema.Literal("markdown"),
  Schema.Literal("plain"),
  Schema.Literal("json"),
  Schema.Literal("ansi"),
])
export type PartFormat = Schema.Schema.Type<typeof PartFormat>

export const TranscriptPartFieldName = Schema.Union([
  Schema.Literal("text"),
  Schema.Literal("input"),
  Schema.Literal("output"),
  Schema.Literal("metadata"),
])
export type TranscriptPartFieldName = Schema.Schema.Type<
  typeof TranscriptPartFieldName
>

export const TranscriptPartFields = Schema.Struct({
  text: Schema.optional(Schema.String),
  input: Schema.optional(Schema.String),
  output: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.String),
})
export type TranscriptPartFields = Schema.Schema.Type<
  typeof TranscriptPartFields
>

export const PartFinalPayload = UnknownRecord
export type PartFinalPayload = Schema.Schema.Type<typeof PartFinalPayload>

/**
 * The kind of a completed content block. A block is the smallest unit of text
 * that crosses the record boundary: a paragraph closed by a blank line or by
 * the fence that follows it, or a fenced code block closed by its fence.
 */
export const BlockKind = Schema.Union([
  Schema.Literal("paragraph"),
  Schema.Literal("code_block"),
])
export type BlockKind = Schema.Schema.Type<typeof BlockKind>

export const ProviderCorrelation = Schema.Struct({
  itemId: Schema.optional(Schema.String),
  contentIndex: Schema.optional(NonNegativeInteger),
  outputIndex: Schema.optional(NonNegativeInteger),
})
export type ProviderCorrelation = Schema.Schema.Type<typeof ProviderCorrelation>

export const AttachmentPayload = Schema.Struct({
  attachmentID: AttachmentID,
  kind: AttachmentKind,
  mime: Schema.String.check(Schema.isMinLength(1)),
  url: Schema.String.check(Schema.isMinLength(1)),
  filename: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  visibility: Schema.optional(Schema.Array(AttachmentVisibility)),
  metadata: Schema.optional(UnknownRecord),
})
export type AttachmentPayload = Schema.Schema.Type<typeof AttachmentPayload>

export const PartAttachmentRef = Schema.Struct({
  attachmentID: AttachmentID,
  visibility: Schema.optional(Schema.Array(AttachmentVisibility)),
  metadata: Schema.optional(UnknownRecord),
})
export type PartAttachmentRef = Schema.Schema.Type<typeof PartAttachmentRef>
