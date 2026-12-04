import type { PairedComputerExchangeState } from "@outer/gate/contracts/computer-pairing"

type ComputerExchangeSummary = {
  readonly state: PairedComputerExchangeState
  readonly label: string
  readonly signal: "running" | "attention"
}

const EXCHANGE_LABEL = {
  catching_up: "Syncing",
  out_of_step: "Out of step",
} satisfies Readonly<Record<PairedComputerExchangeState, string>>

export const computerExchangeSummaryOf = (
  state: PairedComputerExchangeState,
): ComputerExchangeSummary => ({
  state,
  label: EXCHANGE_LABEL[state],
  signal: state === "out_of_step" ? "attention" : "running",
})
