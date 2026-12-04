import {
  parsePlaceName,
  TaskPlaceRequestSchema,
} from "@outer/gate/contracts/place"
import {
  PLACES_WAIT_SOURCE,
  type TaskOrigin,
  type TaskTurn,
} from "@outer/gate/contracts/task"
import { Option, Schema } from "effect"

const PlacesWaitSchema = Schema.Struct({
  placesWait: Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
})

const decodePlacesWait = Schema.decodeUnknownOption(PlacesWaitSchema)
const decodePlaceRequest = Schema.decodeUnknownOption(TaskPlaceRequestSchema)

export function placesWaitOrigin(input: {
  readonly personId: string
  readonly names: ReadonlyArray<string>
  readonly at: string
}): TaskOrigin {
  return {
    kind: "system",
    personId: input.personId,
    source: PLACES_WAIT_SOURCE,
    occurredAt: input.at,
    metadata: { placesWait: [...input.names] },
  }
}

export function placesWaitTurnText(names: ReadonlyArray<string>) {
  return `Your places wait for ${names.join(" or ")} has ended: one of them is up, or a message came first. This turn's line about the place in use says which places are up.`
}

export function placesWaitedOn(
  turns: ReadonlyArray<Pick<TaskTurn, "turnId" | "sequence" | "origin">>,
  carried: ReadonlySet<string>,
) {
  const last = turns.reduce<
    Pick<TaskTurn, "turnId" | "sequence" | "origin"> | undefined
  >(
    (latest, turn) =>
      latest === undefined || turn.sequence > latest.sequence ? turn : latest,
    undefined,
  )
  if (
    last === undefined ||
    last.origin.source !== PLACES_WAIT_SOURCE ||
    (carried.size > 0 && !carried.has(last.turnId))
  )
    return undefined
  return Option.getOrUndefined(
    Option.map(
      decodePlacesWait(last.origin.metadata),
      (wait) => wait.placesWait,
    ),
  )
}

export function placesWaitRequest(names: ReadonlyArray<string>) {
  const entries = names.map((name) => {
    const { place } = parsePlaceName(name)
    const at = place.lastIndexOf("@")
    return at <= 0
      ? { placeId: place }
      : { placeId: place.slice(0, at), computer: place.slice(at + 1) }
  })
  const [first, ...fallbacks] = entries
  return first === undefined
    ? Option.none()
    : decodePlaceRequest({
        ...first,
        ...(fallbacks.length === 0 ? {} : { fallbacks }),
      })
}
