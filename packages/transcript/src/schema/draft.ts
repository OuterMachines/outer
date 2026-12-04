import { Schema } from "effect"
import {
  ActivityStatus,
  AttachmentPayload,
  Audience,
  BlockKind,
  ItemRole,
  ItemType,
  NonNegativeInteger,
  PartAttachmentRef,
  PartFinalPayload,
  PartFormat,
  PartRole,
  PartType,
  ProviderCorrelation,
  TranscriptPartFields,
  TurnStatus,
  UnknownRecord,
} from "./event.js"
import {
  ActivityID,
  IsoTimestamp,
  ItemID,
  PartID,
  TranscriptEventID,
  TurnID,
} from "./ids.js"

export const TurnStartedDraft = Schema.Struct({
  type: Schema.Literal("turn.started"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  createdAt: IsoTimestamp,
})
export type TurnStartedDraft = Schema.Schema.Type<typeof TurnStartedDraft>

export const ItemStartedDraft = Schema.Struct({
  type: Schema.Literal("item.started"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  itemID: ItemID,
  itemType: ItemType,
  itemIndex: NonNegativeInteger,
  role: ItemRole,
  metadata: Schema.optional(UnknownRecord),
  createdAt: IsoTimestamp,
})
export type ItemStartedDraft = Schema.Schema.Type<typeof ItemStartedDraft>

export const PartStartedDraft = Schema.Struct({
  type: Schema.Literal("part.started"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  itemID: ItemID,
  partID: PartID,
  partType: PartType,
  role: PartRole,
  audience: Audience,
  format: Schema.optional(PartFormat),
  partOrder: NonNegativeInteger,
  contentIndex: NonNegativeInteger,
  provider: Schema.optional(ProviderCorrelation),
  fields: Schema.optional(TranscriptPartFields),
  createdAt: IsoTimestamp,
})
export type PartStartedDraft = Schema.Schema.Type<typeof PartStartedDraft>

export const PartBlockCompletedDraft = Schema.Struct({
  type: Schema.Literal("part.block.completed"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  itemID: ItemID,
  partID: PartID,
  partType: PartType,
  contentIndex: NonNegativeInteger,
  provider: Schema.optional(ProviderCorrelation),
  blockIndex: NonNegativeInteger,
  blockKind: BlockKind,
  text: Schema.String,
  completedAt: IsoTimestamp,
})
export type PartBlockCompletedDraft = Schema.Schema.Type<
  typeof PartBlockCompletedDraft
>

export const PartCompletedDraft = Schema.Struct({
  type: Schema.Literal("part.completed"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  itemID: ItemID,
  partID: PartID,
  fields: Schema.optional(TranscriptPartFields),
  final: PartFinalPayload,
  completedAt: IsoTimestamp,
})
export type PartCompletedDraft = Schema.Schema.Type<typeof PartCompletedDraft>

export const AttachmentCreatedDraft = Schema.Struct({
  type: Schema.Literal("attachment.created"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  itemID: Schema.optional(ItemID),
  partID: Schema.optional(PartID),
  attachment: AttachmentPayload,
  createdAt: IsoTimestamp,
})
export type AttachmentCreatedDraft = Schema.Schema.Type<
  typeof AttachmentCreatedDraft
>

export const PartAttachmentAttachedDraft = Schema.Struct({
  type: Schema.Literal("part.attachment.attached"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  itemID: ItemID,
  partID: PartID,
  attachment: PartAttachmentRef,
  attachedAt: IsoTimestamp,
})
export type PartAttachmentAttachedDraft = Schema.Schema.Type<
  typeof PartAttachmentAttachedDraft
>

export const ItemCompletedDraft = Schema.Struct({
  type: Schema.Literal("item.completed"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  itemID: ItemID,
  completedAt: IsoTimestamp,
})
export type ItemCompletedDraft = Schema.Schema.Type<typeof ItemCompletedDraft>

export const ItemMetadataUpdatedDraft = Schema.Struct({
  type: Schema.Literal("item.metadata.updated"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  itemID: ItemID,
  runID: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  metadata: UnknownRecord,
  updatedAt: IsoTimestamp,
})
export type ItemMetadataUpdatedDraft = Schema.Schema.Type<
  typeof ItemMetadataUpdatedDraft
>

export const TurnCompletedDraft = Schema.Struct({
  type: Schema.Literal("turn.completed"),
  eventID: TranscriptEventID,
  turnID: TurnID,
  status: TurnStatus,
  completedAt: IsoTimestamp,
})
export type TurnCompletedDraft = Schema.Schema.Type<typeof TurnCompletedDraft>

export const ActivityUpdatedDraft = Schema.Struct({
  type: Schema.Literal("activity.updated"),
  eventID: TranscriptEventID,
  turnID: Schema.optional(TurnID),
  itemID: Schema.optional(ItemID),
  activityID: ActivityID,
  status: ActivityStatus,
  message: Schema.optional(Schema.String),
  metadata: Schema.optional(UnknownRecord),
  updatedAt: IsoTimestamp,
})
export type ActivityUpdatedDraft = Schema.Schema.Type<
  typeof ActivityUpdatedDraft
>

export const TranscriptEventDraft = Schema.Union([
  TurnStartedDraft,
  ItemStartedDraft,
  PartStartedDraft,
  PartBlockCompletedDraft,
  AttachmentCreatedDraft,
  PartAttachmentAttachedDraft,
  PartCompletedDraft,
  ItemCompletedDraft,
  ItemMetadataUpdatedDraft,
  TurnCompletedDraft,
  ActivityUpdatedDraft,
])
export type TranscriptEventDraft = Schema.Schema.Type<
  typeof TranscriptEventDraft
>
