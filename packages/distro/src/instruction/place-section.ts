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

export const PLACES_USE_ID = "outer.places.use"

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
            ...(offered.unbound ? [] : [`on the computer ${offered.hostName}`]),
          ]
    return `${input.nameOf(entry)}${about.length === 0 ? "" : ` (${about.join(", ")})`}`
  }
  const listed = input.placed.map(
    (entry, index) =>
      `${named(entry)}${index === 0 ? ", the Space's default" : ""}`,
  )
  if (listed.length === 0 && input.unplaced.length === 0) return []
  const order =
    listed.length === 0
      ? "No place of this Space can take its Tasks right now."
      : `This Space's places, in the order its Tasks try them: ${listed.join("; ")}.`
  const skipped =
    input.unplaced.length === 0
      ? ""
      : ` Also attached, but its Tasks are not placed there: ${input.unplaced
          .map(({ entry, reason }) => `${named(entry)} (${reason})`)
          .join("; ")}.`
  return [
    {
      contributionId: "outer.places",
      version: "11",
      content: `${order}${skipped}`,
    },
    {
      contributionId: PLACES_USE_ID,
      version: "3",
      content: `Your shell and file tools, a program's run() and read(), and every tool of a plugin's server act in your place in use, unless a call names another place with its place argument; places use changes the place in use, and places says what each place is and has. Work in your checkout: anything you write elsewhere in a place stays there after you end, and deleting it is your job.`,
    },
  ]
}
