import type { ComputerReadinessState } from "@outer/gate/contracts/computer-pairing"

export type ComputerReadinessSummary = {
  readonly state: ComputerReadinessState
  readonly label: string
  readonly signal: "running" | "attention"
  readonly transitional: boolean
}

const READINESS_LABEL = {
  starting: "Starting up",
  updating: "Updating",
  unreachable: "No access",
} satisfies Readonly<Record<ComputerReadinessState, string>>

export const computerReadinessSummaryOf = (
  state: ComputerReadinessState,
): ComputerReadinessSummary => ({
  state,
  label: READINESS_LABEL[state],
  signal: state === "unreachable" ? "attention" : "running",
  transitional: state !== "unreachable",
})

export const computerReadinessSummary = (
  state: ComputerReadinessState | undefined,
) => (state === undefined ? undefined : computerReadinessSummaryOf(state))

export const computerReadinessTransitional = (
  state: ComputerReadinessState | undefined,
) => state === "starting" || state === "updating"
