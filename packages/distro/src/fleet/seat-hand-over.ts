import type {
  SeatHandOverPeerReply,
  SeatHandOverPeerRequest,
} from "@outer/gate/contracts/fleet-seat"
import { Clock, Context, Effect, Layer, Option } from "effect"

export const HANDING_OVER_FOR_MILLIS = 90_000

export type SeatHandOverReport = {
  readonly handed: number
  readonly taken: number
  readonly left: number
  readonly kept: number
  readonly computers: ReadonlyArray<string>
  readonly reasons: ReadonlyArray<string>
}

type SeatHandOverServed = {
  readonly handOver: (why: string) => Effect.Effect<SeatHandOverReport>
  readonly takeBack: (why: string) => Effect.Effect<void>
  readonly received: (input: {
    readonly fromComputerId: string
    readonly request: SeatHandOverPeerRequest
  }) => Effect.Effect<SeatHandOverPeerReply>
}

export const NOTHING_HANDED: SeatHandOverReport = {
  handed: 0,
  taken: 0,
  left: 0,
  kept: 0,
  computers: [],
  reasons: [],
}

export class SeatHandOver extends Context.Service<
  SeatHandOver,
  {
    readonly handOver: (why: string) => Effect.Effect<SeatHandOverReport>
    readonly takeBack: (why: string) => Effect.Effect<void>
    readonly received: (input: {
      readonly fromComputerId: string
      readonly request: SeatHandOverPeerRequest
    }) => Effect.Effect<SeatHandOverPeerReply>
    readonly handingOver: Effect.Effect<boolean>
    readonly stayedPastHandingOver: Effect.Effect<boolean>
    readonly handedOver: Effect.Effect<void>
    readonly back: Effect.Effect<void>
    readonly serve: (served: SeatHandOverServed) => Effect.Effect<void>
  }
>()("@outer/distro/SeatHandOver") {}

export const seatHandOverLayer = Layer.sync(SeatHandOver, () => {
  let served: SeatHandOverServed | undefined
  let handedOverAt: number | undefined
  return SeatHandOver.of({
    handOver: (why) =>
      Effect.suspend(() =>
        served === undefined
          ? Effect.succeed(NOTHING_HANDED)
          : served.handOver(why),
      ),
    takeBack: (why) =>
      Effect.suspend(() =>
        served === undefined ? Effect.void : served.takeBack(why),
      ),
    received: (input) =>
      Effect.suspend(() =>
        served === undefined
          ? Effect.succeed({
              taken: [],
              left: input.request.seats.map((seat) => ({
                family: seat.family,
                spaceId: seat.spaceId,
                objectId: seat.objectId,
                reason: "This computer has not started taking seats yet.",
              })),
            })
          : served.received(input),
      ),
    handingOver: Clock.currentTimeMillis.pipe(
      Effect.map(
        (now) =>
          handedOverAt !== undefined &&
          now - handedOverAt < HANDING_OVER_FOR_MILLIS,
      ),
    ),
    stayedPastHandingOver: Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        if (
          handedOverAt === undefined ||
          now - handedOverAt < HANDING_OVER_FOR_MILLIS
        )
          return false
        handedOverAt = undefined
        return true
      }),
    ),
    handedOver: Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        handedOverAt = now
      }),
    ),
    back: Effect.sync(() => {
      handedOverAt = undefined
    }),
    serve: (next) =>
      Effect.sync(() => {
        served = next
      }),
  })
})

export const handOverSeatsBeforeGoingAway = (why: string) =>
  Effect.serviceOption(SeatHandOver).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(NOTHING_HANDED),
        onSome: (seats) => seats.handOver(why),
      }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not hand its seats to the person's other computers; each waits for its lease.",
        { why, cause },
      ).pipe(Effect.as(NOTHING_HANDED)),
    ),
  )
