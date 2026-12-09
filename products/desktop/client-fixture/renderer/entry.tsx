import "@outer/ui-react/styles.css"

import { Effect, Exit, Fiber } from "effect"

import {
  readOuterClientSetupFixtureOptions,
  readOuterClientSpaceThreadFixtureOptions,
  runOuterClientOnboardingFixture,
} from "@outer/client/fixture-shell"

import { runOuterDesktopClientFixture } from "#client-fixture-runtime"
import { makeDesktopNativeWindowSubstrateLifecycle } from "@outer/client/desktop-shell"
import { makeOuterClientDesktopAppearanceEnvironmentLayer } from "@outer/client/desktop-shell"
import { makeOuterClientDesktopLocalStateHostLayer } from "@outer/client/desktop-shell"

if (import.meta.env.DEV) {
  const { scan } = await import("react-scan")
  scan({ enabled: true })
}

class OuterDesktopClientFixtureEntryDefect extends Error {
  readonly _tag = "OuterDesktopClientFixtureEntryDefect"
}

const awaitAbort = (signal: AbortSignal): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (signal.aborted) {
      resume(Effect.void)
      return Effect.void
    }
    const onAbort = () => resume(Effect.void)
    signal.addEventListener("abort", onAbort, { once: true })
    return Effect.sync(() => signal.removeEventListener("abort", onAbort))
  })

// The fixture opens on the first fixture Space so the Space Thread is visible
// immediately; later navigation keeps its own hash.
if (window.location.hash === "") {
  window.location.hash = "#/spaces/outer"
}

void Effect.runFork(
  Effect.suspend(() => {
    const container = document.getElementById("root")
    if (container === null) {
      return Effect.die(
        new OuterDesktopClientFixtureEntryDefect(
          "The Desktop client fixture entry requires the #root container.",
        ),
      )
    }
    const stop = new AbortController()
    const substrate = makeDesktopNativeWindowSubstrateLifecycle()
    const requestStop = () => {
      substrate.requestClose()
      stop.abort()
    }
    window.addEventListener("pagehide", requestStop, { once: true })
    import.meta.hot?.dispose(requestStop)
    return Effect.scoped(
      Effect.gen(function* () {
        const substrateWorker = yield* Effect.forkChild(substrate.run)
        const body = yield* Effect.exit(
          Effect.raceFirst(
            runOuterClientOnboardingFixture({
              container,
              search: window.location.search,
              enabled: import.meta.env.MODE === "onboarding",
              runApplication: (target) =>
                runOuterDesktopClientFixture({
                  ...target,
                  // Set the storage keys in devtools (a query cannot reach the
                  // packaged renderer) to stream turns or preload a long history.
                  spaceThread: readOuterClientSpaceThreadFixtureOptions({
                    search: window.location.search,
                    storage: window.localStorage,
                  }),
                  setup: readOuterClientSetupFixtureOptions({
                    localRuntimeIds: import.meta.env.OUTER_LOCAL_RUNTIME_IDS,
                    search: window.location.search,
                    storage: window.localStorage,
                    onboarding: import.meta.env.MODE === "onboarding",
                  }),
                  termination: {
                    await: awaitAbort(stop.signal),
                    release: Effect.sync(() =>
                      window.removeEventListener("pagehide", requestStop),
                    ),
                  },
                }),
            }).pipe(
              Effect.provide([
                makeOuterClientDesktopAppearanceEnvironmentLayer,
                makeOuterClientDesktopLocalStateHostLayer,
              ]),
            ),
            Fiber.join(substrateWorker).pipe(
              Effect.flatMap(() =>
                Effect.die(
                  new OuterDesktopClientFixtureEntryDefect(
                    "The Desktop native window substrate completed while the fixture remained live.",
                  ),
                ),
              ),
            ),
          ),
        )
        substrate.requestClose()
        yield* Fiber.interrupt(substrateWorker)
        yield* Fiber.await(substrateWorker)
        if (Exit.isFailure(body)) yield* Effect.failCause(body.cause)
      }),
    ).pipe(
      Effect.raceFirst(awaitAbort(stop.signal)),
      Effect.ensuring(
        Effect.sync(() => window.removeEventListener("pagehide", requestStop)),
      ),
    )
  }),
)
