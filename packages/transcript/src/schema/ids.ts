import { Schema } from "effect"

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))

export const TranscriptEventID = NonEmptyString.pipe(
  Schema.brand("TranscriptEventID"),
)
export type TranscriptEventID = Schema.Schema.Type<typeof TranscriptEventID>

export const TurnID = NonEmptyString.pipe(Schema.brand("TurnID"))
export type TurnID = Schema.Schema.Type<typeof TurnID>

export const ItemID = NonEmptyString.pipe(Schema.brand("TranscriptItemID"))
export type ItemID = Schema.Schema.Type<typeof ItemID>

export const PartID = NonEmptyString.pipe(Schema.brand("TranscriptPartID"))
export type PartID = Schema.Schema.Type<typeof PartID>

export const AttachmentID = NonEmptyString.pipe(
  Schema.brand("TranscriptAttachmentID"),
)
export type AttachmentID = Schema.Schema.Type<typeof AttachmentID>

export const ActivityID = NonEmptyString.pipe(
  Schema.brand("TranscriptActivityID"),
)
export type ActivityID = Schema.Schema.Type<typeof ActivityID>

export const IsoTimestamp = NonEmptyString.pipe(Schema.brand("IsoTimestamp"))
export type IsoTimestamp = Schema.Schema.Type<typeof IsoTimestamp>

export const makeTranscriptEventID = (value: string): TranscriptEventID =>
  TranscriptEventID.make(value)

export const makeTurnID = (value: string): TurnID => TurnID.make(value)

export const makeItemID = (value: string): ItemID => ItemID.make(value)

export const makePartID = (value: string): PartID => PartID.make(value)

export const makeAttachmentID = (value: string): AttachmentID =>
  AttachmentID.make(value)

export const makeActivityID = (value: string): ActivityID =>
  ActivityID.make(value)

export const makeIsoTimestamp = (value: string): IsoTimestamp =>
  IsoTimestamp.make(value)
