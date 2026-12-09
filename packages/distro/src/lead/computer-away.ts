import type { LeadComputerState } from "@outer/gate/contracts/lead-computer-status"
import { Context, type Effect } from "effect"

export type PairedComputer = {
  readonly personId: string
  readonly computerId: string
}

export type AwayJudgement = {
  readonly state?: LeadComputerState
  readonly since?: number
  readonly away: boolean
  readonly heard: boolean
  readonly ready: boolean
  readonly leadLost: boolean
  readonly leadComing: boolean
}

type ComputerAwayApi = {
  readonly pairs: Effect.Effect<ReadonlyArray<PairedComputer>>
  readonly judged: (
    computerId: string,
    personId?: string,
  ) => Effect.Effect<AwayJudgement>
}

export class ComputerAway extends Context.Service<
  ComputerAway,
  ComputerAwayApi
>()("@outer/distro/ComputerAway") {}
