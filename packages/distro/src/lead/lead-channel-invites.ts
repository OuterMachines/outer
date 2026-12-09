import type { LeadOwner } from "@outer/gate/contracts/lead"
import type {
  LeadChannelInvite,
  LeadChannelOffer,
} from "@outer/gate/contracts/lead-channel"
import { Context, type Effect } from "effect"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"

export const LEAD_CHANNEL_OFFERS_HERE: ReadonlyArray<LeadChannelOffer> = [
  "places",
  "services",
  "content",
  "history",
]

type LeadChannelInvitesApi = {
  readonly invited: (input: {
    readonly owner: LeadOwner
    readonly lead: GatewayPairedComputer
    readonly invite: LeadChannelInvite
  }) => Effect.Effect<void>
}

export class LeadChannelInvites extends Context.Service<
  LeadChannelInvites,
  LeadChannelInvitesApi
>()("@outer/distro/LeadChannelInvites") {}
