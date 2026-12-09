import { Effect, Result, Semaphore } from "effect"
import {
  absentFromListing,
  heldAmong,
  type PlaceCopyChanges,
  placeCopyChanges,
  type PlaceCopyListing,
  placeCopyListing,
} from "#outer/folders/copy-on-edit/place-copies"
import type { PlaceCopyCaptured } from "#outer/place/session-attach"
import type { TaskCopyFold } from "#outer/folders/copy-on-edit/task-copy-places"

const FULL_LISTING = "outer:full-listing"

export type PlaceCopyPosition = {
  readonly cursor: string | null | undefined
  readonly listing: PlaceCopyListing
  readonly full: boolean
}

type HeldCopy = PlaceCopyPosition

export function makePlaceCopyReturn<E>(input: {
  readonly capture: (
    since: (folderId: string) => string | null | undefined,
  ) => Effect.Effect<ReadonlyArray<PlaceCopyCaptured>, E>
  readonly copyBack: (copy: {
    readonly folderId: string
    readonly changes: PlaceCopyChanges
  }) => Effect.Effect<void, E>
  readonly placeBase?: (copy: {
    readonly folderId: string
    readonly changes: PlaceCopyChanges
  }) => Effect.Effect<void, E>
  readonly unheld?: (copy: {
    readonly folderId: string
    readonly paths: ReadonlyArray<string>
  }) => Effect.Effect<{
    readonly expected: ReadonlyArray<string>
    readonly drifted: ReadonlyArray<string>
  }>
  readonly refused: (message: string) => E
  readonly ignored?: (copy: {
    readonly folderId: string
    readonly paths: ReadonlyArray<{
      readonly path: string
      readonly directory: boolean
    }>
  }) => Effect.Effect<ReadonlySet<string>>
  readonly given?: ReadonlyArray<{
    readonly folderId: string
    readonly given: PlaceCopyListing
    readonly from?: PlaceCopyPosition | undefined
  }>
  readonly fold?: (copy: {
    readonly folderId: string
    readonly held: PlaceCopyListing
    readonly changes: PlaceCopyChanges
  }) => Effect.Effect<{
    readonly taken: PlaceCopyChanges
    readonly clashes: ReadonlyArray<string>
    readonly combined: ReadonlyArray<string>
    readonly version: number
    readonly undo: Effect.Effect<void>
  }>
}) {
  return Effect.gen(function* () {
    const held = new Map<string, HeldCopy>(
      (input.given ?? []).map((copy) => [
        copy.folderId,
        copy.from === undefined
          ? { cursor: null, listing: new Map(copy.given), full: false }
          : {
              cursor: copy.from.cursor,
              listing: new Map(copy.from.listing),
              full: copy.from.full,
            },
      ]),
    )
    const gate = yield* Semaphore.make(1)
    const returnOnce = input
      .capture((folderId) => {
        const copy = held.get(folderId)
        if (copy === undefined) return null
        return copy.full ? FULL_LISTING : copy.cursor
      })
      .pipe(
        Effect.flatMap((captured) =>
          Effect.forEach(
            captured,
            (copy): Effect.Effect<TaskCopyFold, E> =>
              Effect.gen(function* () {
                const before: HeldCopy = held.get(copy.folderId) ?? {
                  cursor: null,
                  listing: placeCopyListing(copy.given),
                  full: false,
                }
                const refuse = (message: string) =>
                  Effect.sync(() =>
                    held.set(copy.folderId, { ...before, full: true }),
                  ).pipe(Effect.andThen(Effect.fail(input.refused(message))))
                if (before.full && copy.returned.kind === "changes")
                  return yield* refuse(
                    "The Task's place answered with changes when its whole listing was asked, so nothing it changed was taken back.",
                  )
                const planned = placeCopyChanges(
                  before.listing,
                  copy.returned,
                  input.ignored === undefined
                    ? undefined
                    : yield* input.ignored({
                        folderId: copy.folderId,
                        paths:
                          copy.returned.kind === "full"
                            ? absentFromListing(
                                before.listing,
                                copy.returned.entries,
                              )
                            : heldAmong(before.listing, copy.returned.removed),
                      }),
                )
                if (Result.isFailure(planned))
                  return yield* refuse(planned.failure)
                const changes = planned.success
                if (changes.unheld.length > 0) {
                  const sorted =
                    input.unheld === undefined
                      ? { expected: changes.unheld, drifted: [] }
                      : yield* input.unheld({
                          folderId: copy.folderId,
                          paths: changes.unheld,
                        })
                  if (sorted.expected.length > 0)
                    yield* Effect.logInfo(
                      "A place named as removed paths the Task's copy had removed there itself; they are left out.",
                      {
                        folderId: copy.folderId,
                        paths: sorted.expected.slice(0, 20),
                        count: sorted.expected.length,
                      },
                    )
                  if (sorted.drifted.length > 0)
                    yield* Effect.logWarning(
                      "A place named as removed paths the Task's copy neither held for it nor removed there, so its record and the copy's record of that place differ; they are left out.",
                      {
                        folderId: copy.folderId,
                        paths: sorted.drifted.slice(0, 20),
                        count: sorted.drifted.length,
                      },
                    )
                }
                const folded =
                  input.fold === undefined
                    ? {
                        taken: {
                          removed: changes.removed,
                          changed: changes.changed,
                        },
                        clashes: [],
                        combined: [],
                        version: 0,
                        undo: Effect.void,
                      }
                    : yield* input.fold({
                        folderId: copy.folderId,
                        held: before.listing,
                        changes,
                      })
                const kept = folded.clashes.map(
                  (clashing) =>
                    [clashing, before.listing.get(clashing)] as const,
                )
                if (
                  folded.taken.removed.length > 0 ||
                  folded.taken.changed.length > 0
                )
                  yield* input
                    .copyBack({
                      folderId: copy.folderId,
                      changes: folded.taken,
                    })
                    .pipe(
                      Effect.tapError(() =>
                        Effect.sync(() =>
                          held.set(copy.folderId, { ...before, full: true }),
                        ).pipe(Effect.andThen(folded.undo)),
                      ),
                    )
                const clashing = new Set(folded.clashes)
                const placeBase = {
                  removed: [
                    ...changes.removed.filter((gone) => !clashing.has(gone)),
                    ...kept.flatMap(([path, entry]) =>
                      entry === undefined ? [path] : [],
                    ),
                  ],
                  changed: [
                    ...changes.changed.filter(
                      (entry) => !clashing.has(entry.path),
                    ),
                    ...kept.flatMap(([, entry]) =>
                      entry === undefined ? [] : [entry],
                    ),
                  ],
                }
                if (
                  input.placeBase !== undefined &&
                  (placeBase.removed.length > 0 || placeBase.changed.length > 0)
                )
                  yield* input
                    .placeBase({ folderId: copy.folderId, changes: placeBase })
                    .pipe(
                      Effect.tapError(() =>
                        Effect.sync(() =>
                          held.set(copy.folderId, { ...before, full: true }),
                        ),
                      ),
                    )
                const listing = changes.settle()
                for (const [clashing, entry] of kept)
                  if (entry === undefined) listing.delete(clashing)
                  else listing.set(clashing, entry)
                held.set(copy.folderId, {
                  cursor: copy.cursor,
                  listing,
                  full: false,
                })
                return {
                  folderId: copy.folderId,
                  taken: [
                    ...folded.taken.removed,
                    ...folded.taken.changed.map((entry) => entry.path),
                  ],
                  clashes: folded.clashes,
                  combined: folded.combined,
                  version: folded.version,
                } satisfies TaskCopyFold
              }).pipe(Effect.uninterruptible),
          ),
        ),
        Effect.withSpan("copy_on_edit.place.bring_back"),
      )
    return {
      syncNow: gate.withPermits(1)(returnOnce),
      wholeNow: (folderId: string) =>
        gate.withPermits(1)(
          Effect.suspend(() => {
            const copy = held.get(folderId)
            if (copy !== undefined) held.set(folderId, { ...copy, full: true })
            return returnOnce
          }),
        ),
      listing: (folderId: string) => held.get(folderId)?.listing,
      position: (folderId: string) => held.get(folderId),
    }
  })
}
