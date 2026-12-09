import type { ComputerOuterApartState } from "#internal/computers-contract"

type ComputerOuterApartMark = {
  readonly label: string
  readonly signal: "running" | "attention"
}

const APART_MARK = {
  updating: { label: "Updating", signal: "running" },
  unanswered: { label: "Needs update", signal: "attention" },
  refused: { label: "Needs update", signal: "attention" },
  this_older: { label: "Update this computer", signal: "attention" },
  this_updating: { label: "Updating", signal: "running" },
} satisfies Readonly<Record<ComputerOuterApartState, ComputerOuterApartMark>>

export const computerOuterApartMarkOf = (
  state: ComputerOuterApartState,
): ComputerOuterApartMark => APART_MARK[state]

export const computerOuterApartActionOf = (state: ComputerOuterApartState) =>
  state === "refused" ? "Ask again" : "Update this computer"

export const computerOuterApartSentence = (input: {
  readonly state: ComputerOuterApartState
  readonly name: string
}) => {
  const { name } = input
  switch (input.state) {
    case "updating":
      return `${name} is updating Outer. Some features will be unavailable until it finishes.`
    case "unanswered":
      return `${name} runs an older Outer. Open Outer on ${name} and update it there to restore all features.`
    case "refused":
      return `${name} has not started its update. Open Outer on ${name} and update it there, or install a newer version on it.`
    case "this_older":
      return `Update Outer on this computer to use all features with ${name}.`
    case "this_updating":
      return `This computer is updating Outer. Some features with ${name} will be unavailable until it finishes.`
    default:
      return input.state satisfies never
  }
}

export const computersApartSentence = (count: number) =>
  count === 1
    ? "One computer has limited access to features until Outer is updated."
    : `${count} computers have limited access to features until Outer is updated.`
