import { Effect, Option, Schema } from "effect"

type LeftOut = ReadonlyArray<string>

export type CheckoutHolds = (held: LeftOut | null) => Effect.Effect<LeftOut>

export type CheckoutFolders = ReadonlyMap<string, CheckoutHolds>

export type PlaceHolds = "all" | ReadonlyMap<string, LeftOut>

export type CheckedOutPlaces = Map<string, PlaceHolds>

export const CheckoutMarksSchema = Schema.fromJsonString(
  Schema.Array(Schema.String),
)

const PartialMarkSchema = Schema.fromJsonString(
  Schema.Struct({
    place: Schema.String,
    folders: Schema.Array(
      Schema.Struct({
        folderId: Schema.String,
        leftOut: Schema.Array(Schema.String),
      }),
    ),
  }),
)

const readPartialMark = Schema.decodeUnknownOption(PartialMarkSchema)

export function checkedOutPlacesOf(
  marks: ReadonlyArray<string>,
): CheckedOutPlaces {
  const places: CheckedOutPlaces = new Map()
  for (const mark of marks) {
    const partial = Option.getOrUndefined(readPartialMark(mark))
    if (partial === undefined) places.set(mark, "all")
    else
      places.set(
        partial.place,
        new Map(partial.folders.map((held) => [held.folderId, held.leftOut])),
      )
  }
  return places
}

export function checkoutMarksOf(
  places: CheckedOutPlaces,
): ReadonlyArray<string> {
  return [...places].map(([place, holds]) =>
    holds === "all"
      ? place
      : JSON.stringify({
          place,
          folders: [...holds].map(([folderId, leftOut]) => ({
            folderId,
            leftOut,
          })),
        }),
  )
}

export function holdsAfter(before: PlaceHolds, asked: CheckoutFolders) {
  return before === "all"
    ? Effect.succeed(before)
    : Effect.forEach(asked, ([folderId, holds]) =>
        Effect.map(
          holds(before.get(folderId) ?? null),
          (leftOut) => [folderId, leftOut] as const,
        ),
      ).pipe(Effect.map((next): PlaceHolds => new Map([...before, ...next])))
}

export function leftOutOf(holds: PlaceHolds, folderId: string): LeftOut | null {
  return holds === "all" ? [] : (holds.get(folderId) ?? null)
}

export function inLeftOut(leftOut: LeftOut, path: string) {
  return leftOut.some(
    (folderPath) => path === folderPath || path.startsWith(`${folderPath}/`),
  )
}
