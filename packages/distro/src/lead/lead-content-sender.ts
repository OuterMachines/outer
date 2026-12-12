import { LEAD_CONTENT_REQUESTS_AT_ONCE } from "@outer/gate/contracts/lead-content-channel"
import { Deferred, Effect, Option, Queue } from "effect"
import { LeadChannelLost, type LeadChannel } from "#outer/lead/lead-channel-end"

export type LeadContentSender = {
  readonly control: (frame: Uint8Array) => Effect.Effect<boolean>
  readonly data: (frame: Uint8Array) => Effect.Effect<boolean>
  readonly stopped: Deferred.Deferred<void, LeadChannelLost>
}

const CONTROL_FRAMES_QUEUED_MOST = 4 * LEAD_CONTENT_REQUESTS_AT_ONCE

export const leadContentSender = (channel: LeadChannel) =>
  Effect.gen(function* () {
    const controls = yield* Queue.unbounded<Uint8Array>()
    const data = yield* Queue.bounded<Uint8Array>(1)
    const wake = yield* Queue.sliding<void>(1)
    const stopped = yield* Deferred.make<void, LeadChannelLost>()
    const shut = Effect.all(
      [Queue.shutdown(controls), Queue.shutdown(data), Queue.shutdown(wake)],
      { discard: true },
    )
    const offered = (queue: Queue.Queue<Uint8Array>, frame: Uint8Array) =>
      Effect.gen(function* () {
        const taken = yield* Queue.offer(queue, frame)
        yield* Queue.offer(wake, undefined)
        return taken
      })
    const control = (frame: Uint8Array) =>
      Effect.gen(function* () {
        if ((yield* Queue.size(controls)) < CONTROL_FRAMES_QUEUED_MOST)
          return yield* offered(controls, frame)
        yield* Deferred.fail(
          stopped,
          new LeadChannelLost({
            message: `${channel.peer} read none of the last ${CONTROL_FRAMES_QUEUED_MOST} control frames this computer sent on a content channel, so this computer ended the channel.`,
            reached: "unknown",
          }),
        )
        yield* shut
        return false
      })
    const pump = Effect.gen(function* () {
      while (true) {
        const next = yield* Queue.poll(controls)
        if (Option.isSome(next)) {
          yield* channel.send(next.value, "control")
          continue
        }
        const more = yield* Queue.poll(data)
        if (Option.isSome(more)) {
          yield* channel.send(more.value)
          continue
        }
        yield* Queue.take(wake)
      }
    })
    yield* pump.pipe(
      Effect.catch((lost) => Deferred.fail(stopped, lost)),
      Effect.ensuring(
        Effect.andThen(shut, Deferred.succeed(stopped, undefined)),
      ),
      Effect.forkScoped,
    )
    return {
      control,
      data: (frame) => offered(data, frame),
      stopped,
    } satisfies LeadContentSender
  })
