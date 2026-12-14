import type { TaskPlaceEntry } from "@outer/gate/contracts/place"
import type { PromptContribution } from "@outer/gate/contracts/worker-instruction"
import {
  type OfferedPlaces,
  offeredFor,
} from "@outer/gate/contracts/space-places"

type UnplacedPlace = {
  readonly entry: TaskPlaceEntry
  readonly reason: string
}

export const ATTEMPT_PLACE_ID = "outer.places.use"

export const PROGRAM_ATTEMPT_PLACE: PromptContribution = {
  contributionId: ATTEMPT_PLACE_ID,
  version: "6",
  content:
    "run() and read() use this Attempt’s Place. List alternatives with tools.places.list({}). A named call leaves the default unchanged. The Task holds each on-demand VM from first use until release, settlement or cancellation. Clean up outside your checkout.",
}

export function placeSection(input: {
  readonly placed: ReadonlyArray<TaskPlaceEntry>
  readonly unplaced: ReadonlyArray<UnplacedPlace>
  readonly offered: OfferedPlaces
  readonly nameOf: (entry: TaskPlaceEntry) => string
}): ReadonlyArray<PromptContribution> {
  const named = (entry: TaskPlaceEntry) => {
    const offered = offeredFor(input.offered, entry)
    const about =
      offered === null
        ? []
        : [
            ...(offered.displayName === entry.placeId
              ? []
              : [offered.displayName]),
            ...(offered.unbound ? [] : [offered.hostName]),
          ]
    return `${input.nameOf(entry)}${about.length === 0 ? "" : ` (${about.join(", ")})`}`
  }
  const listed = input.placed.map(
    (entry, index) => `${named(entry)}${index === 0 ? ", default" : ""}`,
  )
  if (listed.length === 0 && input.unplaced.length === 0) return []
  const order =
    listed.length === 0
      ? "No attached place can take Tasks now."
      : `Space places (order): ${listed.join("; ")}.`
  const skipped =
    input.unplaced.length === 0
      ? ""
      : ` Unplaced: ${input.unplaced
          .map(({ entry, reason }) => `${named(entry)} (${reason})`)
          .join("; ")}.`
  return [
    {
      contributionId: "outer.places",
      version: "12",
      content: `${order}${skipped}`,
    },
    {
      contributionId: ATTEMPT_PLACE_ID,
      version: "5",
      content:
        "Calls default to this Attempt's Place. Naming another applies only to that call. Clean up outside your checkout.",
    },
  ]
}
