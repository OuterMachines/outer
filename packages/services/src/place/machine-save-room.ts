import { Effect, Option, PubSub, Ref, Stream } from "effect"
import type { PlaceProvisionReadiness } from "#services/place/host-broker"

export const MACHINE_SAVE_ROOM_REFUSAL_CODE = "machine_save_room"

const gigabytes = (bytes: number) => `${(bytes / 1_000_000_000).toFixed(1)} GB`

export const machineSaveRoomNote = (room: {
  readonly availableBytes: number
  readonly requiredBytes: number
}) =>
  `No spare VM waits ready on this computer, so each VM Task boots: the last VM to boot could not save its memory, since the disk had ${gigabytes(room.availableBytes)} free and a save needs ${gigabytes(room.requiredBytes)}. VMs save again once that much is free.`

export type MachineSaveRoom = {
  readonly refused: (note: string) => Effect.Effect<void>
  readonly found: Effect.Effect<void>
  readonly readiness: Effect.Effect<PlaceProvisionReadiness>
  readonly changes: Stream.Stream<void>
}

export const makeMachineSaveRoom: Effect.Effect<MachineSaveRoom> = Effect.gen(
  function* () {
    const refusal = yield* Ref.make(Option.none<string>())
    const changed = yield* PubSub.sliding<void>(1)
    const settle = (next: Option.Option<string>) =>
      Ref.getAndSet(refusal, next).pipe(
        Effect.flatMap((before) =>
          Option.getOrUndefined(before) === Option.getOrUndefined(next)
            ? Effect.void
            : PubSub.publish(changed, undefined).pipe(Effect.asVoid),
        ),
      )
    return {
      refused: (note) => settle(Option.some(note)),
      found: settle(Option.none()),
      readiness: Ref.get(refusal).pipe(
        Effect.map(
          Option.match({
            onNone: (): PlaceProvisionReadiness => ({
              ready: true,
            }),
            onSome: (note): PlaceProvisionReadiness => ({
              ready: true,
              note,
            }),
          }),
        ),
      ),
      changes: Stream.fromPubSub(changed),
    }
  },
)
