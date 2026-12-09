import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import { Context, type Effect } from "effect"

export class RevokedPeerContact extends Context.Service<
  RevokedPeerContact,
  {
    readonly heard: (pair: GatewayPairedComputer) => Effect.Effect<void>
  }
>()("@outer/distro/RevokedPeerContact") {}
