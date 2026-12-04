import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { Schema } from "effect"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"

export const COMPUTER_LEAD_PATH = "/gateway/v1/computers/computer-lead"
export const COMPUTER_LEAD_MAX_COMPUTERS = 64
export const COMPUTER_LEAD_MAX_SEATS = 256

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
export type ComputerLeadTermReason = Schema.Schema.Type<
  typeof ComputerLeadTermReasonSchema
>

export const ComputerLeadTermRefSchema = Schema.Struct({
  term: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  lead: ComputerIdSchema,
  entryId: Schema.NullOr(Schema.NonEmptyString),
})
export type ComputerLeadTermRef = Schema.Schema.Type<
  typeof ComputerLeadTermRefSchema
>

export const ComputerLeadReportSchema = Schema.Struct({
  lead: ComputerLeadTermRefSchema,
  unheard: Schema.Array(ComputerIdSchema).check(
    Schema.isMaxLength(COMPUTER_LEAD_MAX_COMPUTERS),
  ),
  cutOff: Schema.Boolean,
})
export type ComputerLeadReport = Schema.Schema.Type<
  typeof ComputerLeadReportSchema
>

export const ComputerLeadSeatFamilySchema = Schema.Literals(["folder", "task"])

export const ComputerLeadPurposeSchema = Schema.Literals([
  "away",
  "removed",
  "placement",
  "person",
])
export type ComputerLeadPurpose = Schema.Schema.Type<
  typeof ComputerLeadPurposeSchema
>

export const ComputerLeadSeatSchema = Schema.Struct({
  family: ComputerLeadSeatFamilySchema,
  objectId: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  spaceId: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  holder: ComputerIdSchema,
})
export type ComputerLeadSeat = Schema.Schema.Type<typeof ComputerLeadSeatSchema>

export const ComputerLeadAskSchema = Schema.Struct({
  seat: ComputerLeadSeatSchema,
  purpose: ComputerLeadPurposeSchema,
})
export type ComputerLeadAsk = Schema.Schema.Type<typeof ComputerLeadAskSchema>

export const ComputerLeadGrantSchema = Schema.Struct({
  seat: ComputerLeadSeatSchema,
  purpose: ComputerLeadPurposeSchema,
  taker: ComputerIdSchema,
  term: ComputerLeadTermRefSchema,
}).annotate(KEPT_EXACT_CONTRACT_BODY)
export type ComputerLeadGrant = Schema.Schema.Type<
  typeof ComputerLeadGrantSchema
>

export const ComputerLeadAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("granted"),
    grant: ComputerLeadGrantSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    seat: ComputerLeadSeatSchema,
    message: Schema.String,
    possibleAt: Schema.NullOr(Schema.String),
  }),
])
export type ComputerLeadAnswer = Schema.Schema.Type<
  typeof ComputerLeadAnswerSchema
>

export const ComputerLeadPeerRequestSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ask"),
    personId: Schema.NonEmptyString,
    asks: Schema.Array(ComputerLeadAskSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(COMPUTER_LEAD_MAX_SEATS),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("grants"),
    personId: Schema.NonEmptyString,
    grants: Schema.Array(ComputerLeadGrantSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(COMPUTER_LEAD_MAX_SEATS),
    ),
  }),
])
export type ComputerLeadPeerRequest = Schema.Schema.Type<
  typeof ComputerLeadPeerRequestSchema
>

export const ComputerLeadPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("answers"),
    answers: Schema.Array(ComputerLeadAnswerSchema).check(
      Schema.isMaxLength(COMPUTER_LEAD_MAX_SEATS),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("taken") }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Schema.String }),
])
export type ComputerLeadPeerReply = Schema.Schema.Type<
  typeof ComputerLeadPeerReplySchema
>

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
