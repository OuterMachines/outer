import {
  type OuterClientRouteHostFailure,
  type OuterClientRouteDirective,
  makeOuterClientDesktopRouteDirectiveSourceLayer,
} from "@outer/client/router-host"
import { Effect, Layer, Queue, Stream } from "effect"

const directiveSourceFailure = (): OuterClientRouteHostFailure => ({
  version: 1,
  _tag: "route-host-failure",
  reason: "directive-source-failed",
  redacted: true,
})

export const makeDesktopClientRouteDirectiveSourceLayer = Layer.unwrap(
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<OuterClientRouteDirective>()
    const unsubscribe = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          window.outer.subscribeToClientRouteDirectives((directive) => {
            Queue.offerUnsafe(queue, directive)
          }),
        catch: directiveSourceFailure,
      }),
      (remove) =>
        Effect.sync(() => {
          remove()
        }).pipe(Effect.ensuring(Queue.shutdown(queue))),
    )
    void unsubscribe
    return makeOuterClientDesktopRouteDirectiveSourceLayer({
      initialDirective: Effect.tryPromise({
        try: () => window.outer.getClientRouteDirectiveSnapshot(),
        catch: directiveSourceFailure,
      }),
      directives: Stream.fromQueue(queue),
      directivesInstalled: Effect.tryPromise({
        try: () => window.outer.installClientRouteDirectives(),
        catch: directiveSourceFailure,
      }),
    })
  }),
)
