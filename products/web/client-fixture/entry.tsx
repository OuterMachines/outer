import type { OnboardingContinuation } from "@outer/client/onboarding"
import type { OnboardingAccountHistory } from "@outer/client/onboarding-host"
import "@outer/ui-react/styles.css"

import { Effect } from "effect"

import {
  readOuterClientSetupFixtureOptions,
  readOuterClientSpaceThreadFixtureOptions,
  runOuterClientOnboardingFixture,
} from "@outer/client/fixture-shell"

import { runOuterWebClientFixture } from "#client-fixture-runtime"
import { makeOuterClientWebAppearanceEnvironmentLayer } from "@/client-appearance-environment"
import { makeOuterClientWebLocalStateHostLayer } from "@/client-local-state-host"

if (import.meta.env.DEV) {
  const { scan } = await import("react-scan")
  scan({ enabled: true })
}

class OuterWebClientFixtureEntryDefect extends Error {
  readonly _tag = "OuterWebClientFixtureEntryDefect"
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
// immediately; deep links and later navigation keep their own hash.
if (window.location.hash === "") {
  window.location.hash = "#/spaces/outer"
}

void Effect.runFork(
  Effect.suspend(() => {
    const container = document.getElementById("root")
    if (container === null) {
      return Effect.die(
        new OuterWebClientFixtureEntryDefect(
          "The Web client fixture entry requires the #root container.",
        ),
      )
    }
    const stop = new AbortController()
    const requestStop = () => stop.abort()
    window.addEventListener("pagehide", requestStop, { once: true })
    import.meta.hot?.dispose(requestStop)
    const application = (target: {
      readonly container: Element
      readonly onReady: () => void
      readonly onboardingContinuation?: OnboardingContinuation
      readonly onboardingAccountHistory?: OnboardingAccountHistory
    }) =>
      runOuterWebClientFixture({
        ...target,
        // `?stream` appends a turn every second and `?preload` seeds a long
        // history (or the matching storage keys), for live appends and scale.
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
      })
    return Effect.raceFirst(
      runOuterClientOnboardingFixture({
        container,
        search: window.location.search,
        enabled: import.meta.env.MODE === "onboarding",
        runApplication: application,
      }).pipe(
        Effect.provide([
          makeOuterClientWebAppearanceEnvironmentLayer,
          makeOuterClientWebLocalStateHostLayer,
        ]),
      ),
      awaitAbort(stop.signal),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => window.removeEventListener("pagehide", requestStop)),
      ),
    )
  }).pipe(Effect.tapCause(Effect.logError)),
)
