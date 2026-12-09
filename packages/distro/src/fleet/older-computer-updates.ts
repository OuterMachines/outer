import type {
  OuterRelease,
  PairedComputerUpdateState,
} from "@outer/gate/contracts/computer-pairing"

const UNDERWAY_THERE: ReadonlySet<string> = new Set([
  "checking",
  "downloading",
  "downloaded",
])

const FOUND_NOTHING_TO_INSTALL: ReadonlySet<string> = new Set([
  "up-to-date",
  "idle",
  "failed",
  "unavailable",
])

export function olderComputerUpdateState(input: {
  readonly release: OuterRelease | undefined
  readonly answering: boolean
}): PairedComputerUpdateState {
  const { release } = input
  if (
    release?.updateRequested === true ||
    UNDERWAY_THERE.has(release?.update?.status ?? "")
  )
    return "updating"
  if (!input.answering || release?.update === undefined) return "unanswered"
  return FOUND_NOTHING_TO_INSTALL.has(release.update.status)
    ? "refused"
    : "unanswered"
}
