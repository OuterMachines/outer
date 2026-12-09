import { Effect, FiberSet } from "effect"
import * as Socket from "effect/socket/Socket"

export const runSocketString = <A, E = never, R = never>(
  socket: Socket.Socket,
  handler: (frame: string) => Effect.Effect<A, E, R> | void,
): Effect.Effect<void, Socket.SocketError | E, R> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fibers = yield* FiberSet.make<A, E>()
      const fork = yield* FiberSet.runtime(fibers)<R>()
      const pull = yield* Socket.readerString(socket)
      const read = Effect.gen(function* () {
        while (true) {
          const frames = yield* pull
          for (const frame of frames) {
            const result = handler(frame)
            if (Effect.isEffect(result)) fork(result)
          }
        }
      })
      return yield* Effect.raceFirst(read, FiberSet.join(fibers))
    }),
  )
