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
