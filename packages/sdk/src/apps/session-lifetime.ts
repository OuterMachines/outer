import { Effect, Ref, Schema } from "effect"

export class AppSessionDisposed extends Schema.TaggedError<AppSessionDisposed>()(
  "AppSessionDisposed",
  { message: Schema.String },
) {}

export const makeAppSessionLifetime = Effect.gen(function* () {
  const current = yield* Ref.make<AbortController | null>(new AbortController())
  const abort = (controller: AbortController | null) =>
    Effect.sync(() => controller?.abort())
  return {
    signal: Ref.get(current).pipe(
      Effect.flatMap((controller) =>
        controller === null
          ? Effect.fail(
              new AppSessionDisposed({
                message: "The SDK client is disposed.",
              }),
            )
          : Effect.succeed(controller.signal),
      ),
    ),
    reset: Ref.modify(current, (controller) => [
      controller,
      controller === null ? null : new AbortController(),
    ]).pipe(Effect.flatMap(abort)),
    close: Ref.getAndSet(current, null).pipe(Effect.flatMap(abort)),
  }
})
