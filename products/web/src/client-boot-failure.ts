import { Cause, Clock, Effect } from "effect"

import {
  OuterClientHostSessionRouterStopped,
  OuterClientHostSessionStartFailed,
} from "@/client-host-session"
import { OuterClientLiveGatewaySessionError } from "@/client-live-gateway-session"

const unexplainedFailure =
  "Something went wrong while connecting to Outer on this computer."
const appearanceFailure = "Outer couldn't prepare how this window looks."

const startupFailureTitle = "Outer couldn't start"
const sessionFailureTitle = "Outer lost its connection"
const routerStoppedTitle = "Outer stopped switching pages"
const routerStoppedFailure =
  "Try again to reload the window. Your Spaces and Tasks keep running."
const lostSessionReloadKey = "outer.web.lost-session-reload-at"
const lostSessionReloadSpacingMillis = 60_000

type ShownFailure =
  | { readonly kind: "router-stopped"; readonly log: string }
  | {
      readonly kind: "start-failed"
      readonly detail: string
      readonly log: string
    }
  | {
      readonly kind: "session"
      readonly detail: string
      readonly log: string
    }

const shownFailure = (cause: Cause.Cause<unknown>): ShownFailure => {
  const failure = Cause.squash(cause)
  if (failure instanceof OuterClientHostSessionRouterStopped)
    return { kind: "router-stopped", log: failure.message }
  if (failure instanceof OuterClientHostSessionStartFailed)
    return {
      kind: "start-failed",
      detail:
        failure.gatewayMessage ??
        (failure.failure.kind === "appearance"
          ? appearanceFailure
          : unexplainedFailure),
      log: failure.message,
    }
  if (failure instanceof OuterClientLiveGatewaySessionError)
    return {
      kind: "session",
      detail: failure.gatewayMessage ?? unexplainedFailure,
      log: failure.code,
    }
  return {
    kind: "session",
    detail: unexplainedFailure,
    log: Cause.pretty(cause).split("\n")[0] ?? "",
  }
}

const bootFailureTitle = (failure: ShownFailure, booting: boolean): string => {
  if (failure.kind === "router-stopped") return routerStoppedTitle
  if (booting || failure.kind === "start-failed") return startupFailureTitle
  return sessionFailureTitle
}

const presentFailure = (boot: HTMLElement, title: string, detail: string) => {
  const heading = document.createElement("h1")
  heading.textContent = title
  const message = document.createElement("p")
  message.textContent = detail
  const retry = document.createElement("button")
  retry.type = "button"
  retry.textContent = "Try again"
  retry.addEventListener("click", () => window.location.reload())
  boot.dataset.state = "failed"
  boot.removeAttribute("aria-hidden")
  boot.setAttribute("role", "alert")
  boot.append(heading, message, retry)
}

const sessionGone = (cause: Cause.Cause<unknown>): boolean => {
  const failure = Cause.squash(cause)
  return (
    failure instanceof OuterClientLiveGatewaySessionError &&
    failure.code === "session-gone"
  )
}

const reloadForLostSession: Effect.Effect<boolean> = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis
  const previous = yield* Effect.try(() =>
    window.sessionStorage.getItem(lostSessionReloadKey),
  )
  if (
    previous !== null &&
    now - Number(previous) < lostSessionReloadSpacingMillis
  )
    return false
  yield* Effect.try(() =>
    window.sessionStorage.setItem(lostSessionReloadKey, String(now)),
  )
  console.error(
    "Outer's window reloaded: the Gateway no longer knows this window's session (session-gone)",
  )
  window.location.reload()
  return true
}).pipe(Effect.orElseSucceed(() => false))

const presentSessionFailure = (
  cause: Cause.Cause<unknown>,
): Effect.Effect<void> =>
  Effect.sync(() => {
    const failure = shownFailure(cause)
    const existing = document.getElementById("outer-boot")
    const title = bootFailureTitle(failure, existing !== null)
    const detail =
      failure.kind === "router-stopped" ? routerStoppedFailure : failure.detail
    console.error(
      `Outer's window showed "${title}": ${detail} (${failure.log})`,
    )
    if (existing !== null) {
      if (existing.dataset.state !== "failed")
        presentFailure(existing, title, detail)
      return
    }
    const restored = document.createElement("div")
    restored.id = "outer-boot"
    restored.append(document.createElement("span"))
    document.body.append(restored)
    presentFailure(restored, title, detail)
  })

export const showSessionFailure = (
  cause: Cause.Cause<unknown>,
): Effect.Effect<void> =>
  (sessionGone(cause) ? reloadForLostSession : Effect.succeed(false)).pipe(
    Effect.flatMap((reloaded) =>
      reloaded ? Effect.void : presentSessionFailure(cause),
    ),
  )
