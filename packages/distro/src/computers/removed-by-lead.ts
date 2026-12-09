import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import { Context, type Effect } from "effect"

export class RemovedByLead extends Context.Service<
  RemovedByLead,
  {
    readonly told: (lead: GatewayPairedComputer) => Effect.Effect<boolean>
    readonly found: (personId: string) => Effect.Effect<void>
    readonly stopped: (personId: string) => Effect.Effect<boolean>
  }
>()("@outer/distro/RemovedByLead") {}
