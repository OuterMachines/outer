import { Context } from "effect"

export const PersonWaitsForLead = Context.Reference<boolean>(
  "@outer/distro/PersonWaitsForLead",
  { defaultValue: () => false },
)

export const LeadWaitForbidden = Context.Reference<boolean>(
  "@outer/distro/LeadWaitForbidden",
  { defaultValue: () => false },
)
