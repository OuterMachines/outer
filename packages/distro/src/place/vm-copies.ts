import { Effect, Option, type Scope } from "effect"

const vmCopies = { running: 0, awaitingFirst: 0 }

const FIRST_COPY_HOLD = "2 minutes"
const COPY_POLL = "250 millis"

export const awaitingFirstVmCopy: Effect.Effect<
  Effect.Effect<void>,
  never,
  Scope.Scope
> = Effect.gen(function* () {
  const awaiting = { pending: true }
  vmCopies.awaitingFirst += 1
  const copied = Effect.sync(() => {
    if (!awaiting.pending) return
    awaiting.pending = false
    vmCopies.awaitingFirst -= 1
  })
  yield* Effect.addFinalizer(() => copied)
  yield* copied.pipe(Effect.delay(FIRST_COPY_HOLD), Effect.forkScoped)
  return copied
})

export const whileVmCopying = <A, E, R>(copy: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      vmCopies.running += 1
    }),
    () => copy,
    () =>
      Effect.sync(() => {
        vmCopies.running -= 1
      }),
  )

const vmCopiesWaiting = () => vmCopies.running > 0 || vmCopies.awaitingFirst > 0

export const untilNoVmCopies = Effect.gen(function* () {
  while (vmCopiesWaiting()) yield* Effect.sleep(COPY_POLL)
})

const untilVmCopyStarts = Effect.gen(function* () {
  while (!vmCopiesWaiting()) yield* Effect.sleep(COPY_POLL)
})

export const whileNoVmCopies = <A, E, R>(read: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    while (true) {
      yield* untilNoVmCopies
      const finished = yield* Effect.raceFirst(
        read.pipe(Effect.map(Option.some)),
        untilVmCopyStarts.pipe(Effect.as(Option.none<A>())),
      )
      if (Option.isSome(finished)) return finished.value
    }
  })
