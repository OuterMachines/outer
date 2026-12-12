import { SignedComputerAddressesSchema } from "@outer/gate/contracts/computer-addresses"
import {
  LeadRevisionSchema,
  LeadVersionSchema,
} from "@outer/gate/contracts/lead"
import {
  LeadComputerSyncCatchingUpSchema,
  LeadComputerSyncFaultSchema,
} from "@outer/gate/contracts/lead-connection"
import { LeadChannelOfferSchema } from "@outer/gate/contracts/lead-channel"
import { Schema } from "effect"

export const LEAD_COMPUTER_STATUS_SCHEMA = "computer-status.v1" as const

export { leadComputerStatusKey } from "@outer/gate/contracts/lead"

export const LeadComputerStateSchema = Schema.Literals([
  "starting",
  "ready",
  "updating",
])
export type LeadComputerState = Schema.Schema.Type<
  typeof LeadComputerStateSchema
>

export const LeadComputerGoingSchema = Schema.Struct({
  kind: Schema.Literals(["sleep", "stopping"]),
  at: Schema.String,
}).annotate({
  description:
    "What a computer said before it went: sleep, from the desktop app's notice that the computer is about to sleep, or stopping, from its Gateway stopping to restart, quit or update, and when it said so. It is cleared when the computer is back. Other computers read it with the lead's statement of the computer's connection to judge whether it is away.",
})
export type LeadComputerGoing = Schema.Schema.Type<
  typeof LeadComputerGoingSchema
>

export const LeadComputerStatusValueSchema = Schema.Struct({
  schema: Schema.Literal(LEAD_COMPUTER_STATUS_SCHEMA),
  state: LeadComputerStateSchema,
  release: Schema.NullOr(Schema.Struct({ version: Schema.String })),
  since: Schema.String,
  addresses: Schema.NullOr(SignedComputerAddressesSchema),
  offers: Schema.Array(LeadChannelOfferSchema),
  offlineProtocol: Schema.optionalKey(Schema.Literal(1)),
  going: Schema.optionalKey(LeadComputerGoingSchema),
  historyComplete: Schema.optionalKey(Schema.Boolean),
  syncFaults: Schema.optionalKey(Schema.Array(LeadComputerSyncFaultSchema)),
  syncCatchingUp: Schema.optionalKey(LeadComputerSyncCatchingUpSchema),
}).annotate({
  description:
    "A computer's status object, written by that computer only: whether its Gateway is starting, ready or running an update on probation, the Outer release it runs, since when its state holds, the addresses it is reached at, signed by its computer key, which every other computer of the owner dials it by, and the services it offers through its lead, which another computer of the owner may open a byte channel to.",
})
export type LeadComputerStatusValue = Schema.Schema.Type<
  typeof LeadComputerStatusValueSchema
>

export const LeadComputerStatusViewSchema = Schema.Struct({
  state: LeadComputerStateSchema,
  release: Schema.NullOr(Schema.Struct({ version: Schema.String })),
  since: Schema.String,
  offers: Schema.optionalKey(Schema.Array(LeadChannelOfferSchema)),
  syncFaults: Schema.optionalKey(Schema.Array(LeadComputerSyncFaultSchema)),
  syncCatchingUp: Schema.optionalKey(LeadComputerSyncCatchingUpSchema),
  version: LeadVersionSchema,
  revision: LeadRevisionSchema,
}).annotate({
  description:
    "This computer's status as its lead holds it: what the status object says, the services it offers through its lead, its version (the id of the write that set it) and the revision of the lead's feed that write took.",
})
export type LeadComputerStatusView = Schema.Schema.Type<
  typeof LeadComputerStatusViewSchema
>
