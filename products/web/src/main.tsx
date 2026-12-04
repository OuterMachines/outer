import "@outer/ui-react/styles.css"

import { Cause, Effect, Exit, Fiber } from "effect"

import { showSessionFailure } from "@/client-boot-failure"
import { runDesktopShellChrome } from "@/client-desktop-shell"
import {
  outerClientHostSessionSettlementAttribute,
  outerClientHostSessionSettlementEvent,
  outerClientHostSessionTerminationEvent,
  runOuterClientHostSession,
} from "@/client-host-session"
import type { OuterClientHostSessionEntrySettlement } from "@/client-host-session-acceptance"

if (import.meta.env.DEV) {
  const { scan } = await import("react-scan")
  scan({ enabled: true })
}

class OuterClientHostSessionEntryDefect extends Error {
  readonly _tag = "OuterClientHostSessionEntryDefect"
}

const publishSettlement = (
  settlement: OuterClientHostSessionEntrySettlement,
): void => {
  const frozen = Object.freeze(settlement)
  document.documentElement.setAttribute(
    outerClientHostSessionSettlementAttribute,
    JSON.stringify(frozen),
  )
  document.dispatchEvent(
    new CustomEvent(outerClientHostSessionSettlementEvent, { detail: frozen }),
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

const retireBootLoaderOnceTheAppDraws = () => {
  const boot = document.getElementById("outer-boot")
  if (boot === null) return
  const retire = () => {
    if (document.querySelector("main") === null) return false
    boot.remove()
    return true
  }
  if (retire()) return
  const observer = new MutationObserver(() => {
    if (retire()) observer.disconnect()
  })
  observer.observe(document.body, { childList: true, subtree: true })
}

retireBootLoaderOnceTheAppDraws()

const stop = new AbortController()
const requestStop = () => {
  if (!stop.signal.aborted) stop.abort()
}
window.addEventListener("pagehide", requestStop, { once: true })
window.addEventListener("pageshow", (event) => {
  if (event.persisted) window.location.reload()
})
document.addEventListener(outerClientHostSessionTerminationEvent, requestStop)
import.meta.hot?.dispose(requestStop)

const applicationFiber = Effect.runFork(
  Effect.ensuring(
    Effect.suspend(() => {
      const container = document.getElementById("root")
      if (container === null) {
        return Effect.die(
          new OuterClientHostSessionEntryDefect(
            "The client host session entry requires the #root container.",
          ),
        )
      }
      return Effect.scoped(
        Effect.forkScoped(runDesktopShellChrome).pipe(
          Effect.andThen(
            runOuterClientHostSession({
              container,
              termination: {
                await: awaitAbort(stop.signal),
                release: Effect.void,
              },
            }),
          ),
        ),
      )
    }),
    Effect.sync(() => {
      document.removeEventListener(
        outerClientHostSessionTerminationEvent,
        requestStop,
      )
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
                failure:
                  "Client host session lifecycle failed; details redacted.",
              },
        ),
      ),
    ),
    Effect.tap((exit) =>
      Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
        ? showSessionFailure(exit.cause)
        : Effect.void,
    ),
  ),
)
