import {
  inspectionEvents,
  type InspectorConnection,
} from "@outer/api-client/inspector/transport"
import { portableSnapshot } from "@outer/api-client/inspector/capture"
import { Deferred, Effect, Fiber, Schema, Semaphore, Stream } from "effect"
import { driverError, type Observation } from "#environment-driver/contracts"
import * as Crypto from "@outer/utils/crypto"

export function makeAttachments(input: {
  readonly connection: InspectorConnection
  readonly append: (
    kind: string,
    value: Schema.Json,
  ) => Effect.Effect<Observation>
}) {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope
    const crypto = yield* Crypto.Crypto
    const serial = yield* Semaphore.make(1)
    const subscriptions = new Map<
      string,
      {
        readonly taskId: string
        readonly attemptId?: string
        readonly fiber: Fiber.Fiber<void>
        state: "attaching" | "attached" | "disconnected"
      }
    >()
    const status = Effect.sync(() =>
      [...subscriptions].map(([subscriptionId, value]) => ({
        subscriptionId,
        taskId: value.taskId,
        attemptId: value.attemptId ?? null,
        state: value.state,
      })),
    )
    const detach = (subscriptionId: string) =>
      serial.withPermits(1)(
        Effect.gen(function* () {
          const entry = subscriptions.get(subscriptionId)
          if (entry === undefined)
            return yield* driverError(
              "unavailable",
              "The inspection subscription is not attached.",
            )
          subscriptions.delete(subscriptionId)
          yield* Fiber.interrupt(entry.fiber)
          yield* input.append("inspection_detached", {
            subscriptionId,
            taskId: entry.taskId,
          })
          return { subscriptionId, detached: true }
        }),
      )
    const close = Effect.suspend(() =>
      Effect.forEach([...subscriptions.keys()], detach, { discard: true }),
    ).pipe(Effect.orDie)
    yield* Effect.addFinalizer(() => close)
    const attach = (selection: {
      readonly taskId: string
      readonly attemptId?: string
    }) =>
      serial.withPermits(1)(
        Effect.gen(function* () {
          if (subscriptions.size >= 8)
            return yield* driverError(
              "limit_exceeded",
              "Detach an inspector before opening more than eight subscriptions.",
            )
          const subscriptionId = `inspection_${yield* crypto.randomUUIDv4}`
          const ready = yield* Deferred.make<
            void,
            ReturnType<typeof driverError>
          >()
          const query = new URLSearchParams()
          if (selection.attemptId !== undefined)
            query.set("attemptId", selection.attemptId)
          const route = `/gateway/v1/internal/tasks/${encodeURIComponent(selection.taskId)}/inspection/watch?${query}`
          const disconnected = Effect.gen(function* () {
            const entry = subscriptions.get(subscriptionId)
            if (entry !== undefined) entry.state = "disconnected"
            yield* input.append("inspection_gap", {
              subscriptionId,
              reason: "stream_ended",
            })
            yield* Deferred.fail(
              ready,
              driverError(
                "unavailable",
                "The inspection stream ended before its first snapshot.",
              ),
            )
          })
          const fiber = yield* Effect.scoped(
            inspectionEvents(input.connection, route).pipe(
              Stream.runForEach((frame) =>
                Effect.gen(function* () {
                  const portable =
                    frame.kind === "snapshot"
                      ? { ...frame, snapshot: portableSnapshot(frame.snapshot) }
                      : frame
                  const value = yield* Schema.decodeUnknownEffect(Schema.Json)({
                    subscriptionId,
                    frame: portable,
                  })
                  yield* input.append("inspection_frame", value)
                  if (frame.kind === "snapshot") {
                    const entry = subscriptions.get(subscriptionId)
                    if (entry !== undefined) entry.state = "attached"
                    yield* Deferred.succeed(ready, undefined)
                  }
                }),
              ),
              Effect.andThen(disconnected),
              Effect.catch(() => disconnected),
            ),
          ).pipe(Effect.forkIn(scope))
          subscriptions.set(subscriptionId, {
            ...selection,
            fiber,
            state: "attaching",
          })
          yield* Deferred.await(ready).pipe(
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () =>
                Effect.fail(
                  driverError(
                    "deadline_exceeded",
                    "Inspection did not attach before its deadline.",
                  ),
                ),
            }),
            Effect.onError(() =>
              Effect.gen(function* () {
                subscriptions.delete(subscriptionId)
                yield* Fiber.interrupt(fiber)
              }),
            ),
          )
          return { subscriptionId, ...selection, state: "attached" }
        }),
      )
    return { attach, detach, status, close }
  })
}
