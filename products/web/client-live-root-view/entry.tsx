import "@outer/ui-react/styles.css"

import { Effect, Exit, Fiber } from "effect"

import { runOuterClientLiveRootView } from "@/client-live-root-view"

if (import.meta.env.DEV) {
  const { scan } = await import("react-scan")
  scan({ enabled: true })
}

class OuterClientLiveRootViewEntryDefect extends Error {
  readonly _tag = "OuterClientLiveRootViewEntryDefect"
}

const terminationEventName = "outer:client-live-root-view:terminate"
const settlementEventName = "outer:client-live-root-view:settled"
const settlementAttributeName = "data-outer-client-live-root-view-settlement"

type OuterClientLiveRootViewSettlement =
  | Readonly<{
      readonly version: 1
      readonly status: "success"
    }>
  | Readonly<{
      readonly version: 1
      readonly status: "failed"
      readonly failure: "Live Task View lifecycle failed; details redacted."
    }>

const publishSettlement = (
  settlement: OuterClientLiveRootViewSettlement,
): void => {
  const frozen = Object.freeze(settlement)
  document.documentElement.setAttribute(
    settlementAttributeName,
    JSON.stringify(frozen),
  )
  document.dispatchEvent(
    new CustomEvent(settlementEventName, { detail: frozen }),
  )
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

const stop = new AbortController()
const requestStop = () => {
  if (!stop.signal.aborted) stop.abort()
}
window.addEventListener("pagehide", requestStop, { once: true })
document.addEventListener(terminationEventName, requestStop)
import.meta.hot?.dispose(requestStop)

const applicationFiber = Effect.runFork(
  Effect.ensuring(
    Effect.suspend(() => {
      const container = document.getElementById("root")
      if (container === null) {
        return Effect.die(
          new OuterClientLiveRootViewEntryDefect(
            "The live Task View entry requires the #root container.",
          ),
        )
      }
      return runOuterClientLiveRootView({
        container,
        termination: {
          await: awaitAbort(stop.signal),
          release: Effect.void,
        },
      })
    }),
    Effect.sync(() => {
      document.removeEventListener(terminationEventName, requestStop)
      window.removeEventListener("pagehide", requestStop)
    }),
  ),
)

void Effect.runFork(
  Fiber.await(applicationFiber).pipe(
    Effect.tap((exit) =>
      Effect.sync(() =>
        publishSettlement(
          Exit.isSuccess(exit)
            ? { version: 1, status: "success" }
            : {
                version: 1,
                status: "failed",
                failure: "Live Task View lifecycle failed; details redacted.",
              },
        ),
      ),
    ),
  ),
)
