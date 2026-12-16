import type { ComputerServiceName } from "@outer/gate/contracts/lead-computer-services"
import type {
  PEER_ASKED_REPLIES,
  PeerWireType,
} from "@outer/gate/contracts/peer-wire"
import { Context, Data, type Duration, Effect } from "effect"
import type { ComputerServiceCallName } from "#outer/fleet/computer-services-host"

export class ComputerServiceUnavailable extends Data.TaggedError(
  "ComputerServiceUnavailable",
)<{
  readonly message: string
  readonly reached: "no" | "unknown"
  readonly older?: true
  readonly reconnecting?: true
}> {}

export type ComputerServiceAsk<N extends ComputerServiceCallName> = {
  readonly personId: string
  readonly computerId: string
  readonly computerName: string
  readonly service: ComputerServiceName
  readonly name: N
  readonly value: PeerWireType<N>
  readonly within: Duration.Duration
  readonly lane?: "calls" | "bulk"
  readonly what: string
  readonly cannot: string
  readonly changes: boolean
}

type ComputerServiceReply<N extends ComputerServiceCallName> = PeerWireType<
  (typeof PEER_ASKED_REPLIES)[N]
>

export class ComputerServiceCalls extends Context.Service<
  ComputerServiceCalls,
  {
    readonly offers: (input: {
      readonly personId: string
      readonly computerId: string
      readonly service: ComputerServiceName
    }) => Effect.Effect<boolean>
    readonly ask: <N extends ComputerServiceCallName>(
      input: ComputerServiceAsk<N>,
    ) => Effect.Effect<ComputerServiceReply<N>, ComputerServiceUnavailable>
  }
>()("@outer/distro/ComputerServiceCalls") {}

export const askComputerService = <N extends ComputerServiceCallName>(
  input: ComputerServiceAsk<N>,
): Effect.Effect<
  ComputerServiceReply<N>,
  ComputerServiceUnavailable,
  ComputerServiceCalls
> => Effect.flatMap(ComputerServiceCalls, (services) => services.ask(input))
