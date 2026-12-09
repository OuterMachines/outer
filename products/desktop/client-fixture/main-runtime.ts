import {
  loadDesktopClientPhysicalMainWindow,
  type DesktopClientPhysicalMainFailure,
  type DesktopClientPhysicalMainWindow,
} from "@main/services/client-physical-main"
import { Cause, Deferred, Effect, Exit, Scope } from "effect"

export interface DesktopClientFixtureMainDependencies {
  readonly application: {
    readonly on: (
      event: "before-quit",
      listener: (event: { readonly preventDefault: () => void }) => void,
    ) => void
    readonly removeListener: (
      event: "before-quit",
      listener: (event: { readonly preventDefault: () => void }) => void,
    ) => void
    readonly whenReady: () => Promise<void>
  }
  readonly acquirePhysicalMain: Effect.Effect<
    DesktopClientPhysicalMainWindow,
    DesktopClientPhysicalMainFailure,
    Scope.Scope
  >
  readonly rendererDevelopmentUrl?: string
  readonly rendererHtmlPath: string
}

export const runDesktopClientFixtureMain = (
  dependencies: DesktopClientFixtureMainDependencies,
): Effect.Effect<void, DesktopClientPhysicalMainFailure> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make("sequential")
      const body = yield* Effect.exit(
        restore(
          Scope.provide(scope)(
            Effect.gen(function* () {
              yield* Effect.promise(() => dependencies.application.whenReady())
              const stopped = yield* Deferred.make<void>()
              const stop = () => Deferred.doneUnsafe(stopped, Effect.void)
              const beforeQuit = (event: {
                readonly preventDefault: () => void
              }) => {
                event.preventDefault()
                stop()
              }
              yield* Effect.acquireRelease(
                Effect.sync(() =>
                  dependencies.application.on("before-quit", beforeQuit),
                ),
                () =>
                  Effect.sync(() =>
                    dependencies.application.removeListener(
                      "before-quit",
                      beforeQuit,
                    ),
                  ),
              )
              const window = yield* dependencies.acquirePhysicalMain
              yield* Effect.acquireRelease(
                Effect.sync(() => window.on("closed", stop)),
                () => Effect.sync(() => window.removeListener("closed", stop)),
              )
              yield* loadDesktopClientPhysicalMainWindow({
                window,
                rendererDevelopmentUrl: dependencies.rendererDevelopmentUrl,
                rendererDevelopmentPath: "/client-fixture/renderer/index.html",
                rendererHtmlPath: dependencies.rendererHtmlPath,
              })
              yield* Deferred.await(stopped)
            }),
          ),
        ),
      )
      const cleanup = yield* Effect.exit(Scope.close(scope, body))
      if (Exit.isFailure(body)) {
        return yield* Effect.failCause(
          Exit.isFailure(cleanup)
            ? Cause.combine(body.cause, cleanup.cause)
            : body.cause,
        )
      }
      if (Exit.isFailure(cleanup)) return yield* Effect.failCause(cleanup.cause)
      return undefined
    }),
  )
