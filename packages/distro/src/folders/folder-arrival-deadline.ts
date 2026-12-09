import { Clock, Context, Duration, Effect, Option } from "effect"

export const FolderArrivalDeadline = Context.Reference<number | null>(
  "@outer/distro/FolderArrivalDeadline",
  { defaultValue: () => null },
)

const PERSON_READ_ARRIVAL_WAIT_MILLIS = 3_000

export const FOLDER_STILL_ARRIVING_HERE =
  "This version's files are still arriving at this computer, so they are not shown yet; a later read shows them."

export const withPersonReadArrivalDeadline = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      effect.pipe(
        Effect.provideService(
          FolderArrivalDeadline,
          now + PERSON_READ_ARRIVAL_WAIT_MILLIS,
        ),
      ),
    ),
  )

export const beyondArrivalDeadline = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => effect.pipe(Effect.provideService(FolderArrivalDeadline, null))

export const arrivalWaitLeft = Effect.gen(function* () {
  const deadline = yield* FolderArrivalDeadline
  if (deadline === null) return Option.none<Duration.Duration>()
  return Option.some(
    Duration.millis(Math.max(0, deadline - (yield* Clock.currentTimeMillis))),
  )
})

export const withinArrivalDeadline = <A, E, R, F>(
  effect: Effect.Effect<A, E, R>,
  stillArriving: () => F,
) =>
  Effect.gen(function* () {
    const left = yield* arrivalWaitLeft
    if (Option.isNone(left)) return yield* effect
    const done = yield* effect.pipe(Effect.timeoutOption(left.value))
    if (Option.isSome(done)) return done.value
    return yield* Effect.fail(stillArriving())
  })
