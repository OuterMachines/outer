import { Schema } from "effect"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"

export const COMPUTER_LEAD_MAX_COMPUTERS = 64

export const ComputerLeadOrderSchema = Schema.Array(ComputerIdSchema).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(COMPUTER_LEAD_MAX_COMPUTERS),
)

export const ComputerLeadTermReasonSchema = Schema.Literals([
  "ranked",
  "away",
  "removed",
  "returned",
  "handed-over",
])

export const ComputerLeadTermRefSchema = Schema.Struct({
  term: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  lead: ComputerIdSchema,
  entryId: Schema.NullOr(Schema.NonEmptyString),
})

export const ComputerLeadReportSchema = Schema.Struct({
  lead: ComputerLeadTermRefSchema,
  unheard: Schema.Array(ComputerIdSchema).check(
    Schema.isMaxLength(COMPUTER_LEAD_MAX_COMPUTERS),
  ),
  cutOff: Schema.Boolean,
})

export const ComputerLeadOverviewSchema = Schema.Struct({
  order: Schema.Array(ComputerIdSchema),
  chosen: Schema.Boolean,
  on: Schema.Boolean,
  acting: Schema.NullOr(ComputerIdSchema),
  term: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  since: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(ComputerLeadTermReasonSchema),
  away: Schema.NullOr(ComputerIdSchema),
}).annotate({
  description:
    "The person's lead computer: order is every computer of the person, lead first, then who takes over in turn; chosen says whether the person set it on the Computers page; on says whether every computer speaks the lead protocol, so the lead decides; acting is the computer leading now, with its term, since when and why, and away names the computer it leads in place of.",
})
export type ComputerLeadOverview = Schema.Schema.Type<
  typeof ComputerLeadOverviewSchema
>

export const ComputerLeadOrderInputSchema = Schema.Struct({
  order: ComputerLeadOrderSchema,
})
export type ComputerLeadOrderInput = Schema.Schema.Type<
  typeof ComputerLeadOrderInputSchema
>

export const ComputerLeadOrderResultSchema = Schema.Struct({
  lead: ComputerLeadOverviewSchema,
})
export type ComputerLeadOrderResult = Schema.Schema.Type<
  typeof ComputerLeadOrderResultSchema
>

export const ComputerLeadTakeOverModeSchema = Schema.Literals([
  "temporary",
  "permanent",
])
export type ComputerLeadTakeOverMode = Schema.Schema.Type<
  typeof ComputerLeadTakeOverModeSchema
>

export const ComputerLeadTakeOverInputSchema = Schema.Struct({
  mode: ComputerLeadTakeOverModeSchema,
}).annotate({
  description:
    "How this computer takes over as lead: temporary leads right away and hands lead back once a higher-ranked computer reconnects; permanent leads right away and promotes this computer to first in the person's lead order.",
})
export type ComputerLeadTakeOverInput = Schema.Schema.Type<
  typeof ComputerLeadTakeOverInputSchema
>

export const ComputerLeadTakeOverResultSchema = Schema.Struct({
  lead: ComputerLeadOverviewSchema,
})
export type ComputerLeadTakeOverResult = Schema.Schema.Type<
  typeof ComputerLeadTakeOverResultSchema
>

const OfflineResources = {
  spaceId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  folderIds: Schema.Array(
    Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  ).check(Schema.isMaxLength(64), Schema.isUnique()),
  placeIds: Schema.Array(
    Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  ).check(Schema.isMaxLength(32), Schema.isUnique()),
}

export const ComputerOfflineInputSchema = Schema.Struct({
  peer: ComputerIdSchema,
  enabled: Schema.Boolean,
  ...OfflineResources,
})
export type ComputerOfflineInput = typeof ComputerOfflineInputSchema.Type

export const ComputerOfflineResultSchema = Schema.Struct({
  saved: Schema.Literal(true),
})

export const ComputerOfflineViewSchema = Schema.Struct({
  host: ComputerIdSchema,
  peer: ComputerIdSchema,
  ...OfflineResources,
  expiresAt: Schema.NullOr(Schema.Int),
  state: Schema.Literals(["pending", "active", "expired", "withdrawn"]),
})
export type ComputerOfflineView = typeof ComputerOfflineViewSchema.Type

const OfflineChoiceSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
})

export const ComputerOfflineChoiceSchema = Schema.Struct({
  spaceId: Schema.String,
  name: Schema.String,
  folders: Schema.Array(OfflineChoiceSchema),
  places: Schema.Array(OfflineChoiceSchema),
})
export type ComputerOfflineChoice = typeof ComputerOfflineChoiceSchema.Type
