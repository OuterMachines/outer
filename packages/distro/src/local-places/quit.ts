import { markLocalPlacesStopping } from "@outer/services/host-process"
import { Deferred, Duration, Effect, Option } from "effect"
import { JoinedPlaces } from "#outer/joined-places/service"
import { GATEWAY_QUIT_REASON } from "#outer/local-places/quit-reason"
import { LocalPlacesQuit } from "#outer/local-places/service"

const QUIT_REASON = "Outer quit"
const PLACES_READY_WAIT = Duration.seconds(10)

export const endPlacesBeforeGoingAway = (signal: AbortSignal | undefined) =>
  Effect.gen(function* () {
    const quitting = signal?.reason === GATEWAY_QUIT_REASON
    yield* markLocalPlacesStopping(quitting ? "quit" : "silent")
    if (!quitting) return
    const localQuit = yield* LocalPlacesQuit
    const joined = yield* Effect.serviceOption(JoinedPlaces)
    const ready = Option.isSome(yield* Deferred.poll(localQuit))
    if (!ready)
      yield* Effect.logInfo(
        "Outer quit while it was starting, so it tells this computer's places to stop as soon as it can reach them.",
      )
    const [local, control] = yield* Effect.all(
      [
        Deferred.await(localQuit).pipe(Effect.timeoutOption(PLACES_READY_WAIT)),
        Option.isSome(joined)
          ? Deferred.await(joined.value.control).pipe(
              Effect.timeoutOption(PLACES_READY_WAIT),
            )
          : Effect.succeedNone,
      ],
      { concurrency: "unbounded" },
    )
    const [, released] = yield* Effect.all(
      [
        Option.isSome(local) ? local.value.quit(QUIT_REASON) : Effect.void,
        Option.isSome(control)
          ? control.value.quit(QUIT_REASON)
          : Effect.succeed(0),
      ],
      { concurrency: "unbounded" },
    )
    if (Option.isNone(local))
      yield* Effect.logWarning(
        `Outer quit before it could reach this computer's places within ${Duration.format(PLACES_READY_WAIT)}, so they stop on their own once they cannot reach a Gateway.`,
      )
    yield* Effect.logInfo(
      "Outer quit, so every place of this computer was told to stop and joined machines were released.",
      { joined: released, waited: !ready },
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("This computer's places could not all be stopped.", {
        cause,
      }),
    ),
  )
