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
      return `Installing a newer Outer. This computer and ${name} exchange nothing until it finishes.`
    case "unanswered":
      return `${name} runs an older Outer, so it and this computer exchange nothing. Outer keeps asking it to update; if it stays this way, open Outer on ${name} and update it there.`
    case "refused":
      return `${name} runs an older Outer and did not start an update, so it and this computer exchange nothing. Open Outer on ${name} and update it there, or install the newer Outer on it.`
    case "this_older":
      return `This computer runs an older Outer than ${name}, so the two exchange nothing.`
    case "this_updating":
      return `This computer is installing a newer Outer. It and ${name} exchange nothing until it finishes.`
    default:
      return input.state satisfies never
  }
}

export const computersApartSentence = (count: number) =>
  count === 1
    ? "1 computer exchanges nothing with this one until Outer is updated."
    : `${count} computers exchange nothing with this one until Outer is updated.`
