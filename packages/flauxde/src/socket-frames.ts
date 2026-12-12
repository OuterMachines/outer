import { type Cause, Effect, Fiber, Queue, Stream } from "effect"
import * as Socket from "effect/socket/Socket"

const SOCKET_FRAME_QUEUE_CAPACITY = 256

export const runSocketString = <A, E = never, R = never>(
  socket: Socket.Socket,
  handler: (frame: string) => Effect.Effect<A, E, R> | void,
): Effect.Effect<void, Socket.SocketError | E, R> =>
  Effect.scoped(
    Effect.gen(function* () {
      const queue = yield* Queue.bounded<string, Cause.Done>(
        SOCKET_FRAME_QUEUE_CAPACITY,
      )
      const worker = yield* Stream.fromQueue(queue).pipe(
        Stream.runForEach((frame): Effect.Effect<void, E, R> => {
          const result = handler(frame)
          return Effect.isEffect(result) ? Effect.asVoid(result) : Effect.void
        }),
        Effect.forkScoped,
      )
      const pull = yield* Socket.readerString(socket)
      const read: Effect.Effect<void, Socket.SocketError | E> = Effect.gen(
        function* () {
          while (true) {
            const frames = yield* pull
            for (const frame of frames) {
              yield* Queue.offer(queue, frame)
            }
          }
        },
      ).pipe(
        Effect.catch(
          (error): Effect.Effect<void, Socket.SocketError | E> =>
            error.reason._tag === "SocketCloseError"
              ? Queue.end(queue).pipe(Effect.andThen(Fiber.join(worker)))
              : Queue.shutdown(queue).pipe(Effect.andThen(Effect.fail(error))),
        ),
      )
      return yield* Effect.raceFirst(read, Fiber.join(worker))
    }),
  )
