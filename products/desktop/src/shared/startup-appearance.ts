import type { OuterClientAppearanceReadResult } from "@outer/client/local-state-host"
import { Effect, Option, Schema } from "effect"

export const startupAppearanceArgument = "--outer-startup-appearance="

const StartupAppearanceSchema = Schema.Literals(["light", "dark"])
type StartupAppearance = Schema.Schema.Type<typeof StartupAppearanceSchema>
const RequestedStartupAppearanceSchema = Schema.Literals([
  "light",
  "dark",
  "system",
])

export const resolveStartupAppearance = (
  stored: OuterClientAppearanceReadResult,
  systemDark: boolean,
): StartupAppearance => {
  const selected =
    stored._tag === "present"
      ? stored.document.themeSelection.appearance
      : "system"
  return selected === "system" ? (systemDark ? "dark" : "light") : selected
}

export const startupBackground = (appearance: StartupAppearance): string =>
  appearance === "dark" ? "#0d0d0d" : "#fafafa"

export const startupTint = (appearance: StartupAppearance): string =>
  appearance === "dark" ? "rgb(11 11 11 / 72%)" : "rgb(254 254 254 / 72%)"

export const installStartupAppearance = (
  arguments_: ReadonlyArray<string>,
  document: Document,
) =>
  Effect.sync(() => {
    const argument = arguments_.find((value) =>
      value.startsWith(startupAppearanceArgument),
    )
    const requested = Schema.decodeUnknownOption(
      RequestedStartupAppearanceSchema,
    )(argument?.slice(startupAppearanceArgument.length))
    if (Option.isNone(requested)) return
    const systemDark =
      requested.value === "system"
        ? document.defaultView?.matchMedia("(prefers-color-scheme: dark)")
        : undefined
    const appearance = (): StartupAppearance =>
      requested.value === "system"
        ? systemDark?.matches
          ? "dark"
          : "light"
        : requested.value
    const style = document.createElement("style")
    const apply = () => {
      const root = document.documentElement
      if (root === null) return false
      if (!root.hasAttribute("data-outer-theme-contract-version")) {
        root.setAttribute("data-outer-theme-appearance", appearance())
        style.textContent = `:root:not([data-outer-theme-contract-version]) { color-scheme: ${appearance()}; }`
        if (!style.isConnected) root.append(style)
      }
      return true
    }
    systemDark?.addEventListener("change", () => {
      apply()
    })
    if (apply()) return
    const observer = new MutationObserver(() => {
      if (apply()) observer.disconnect()
    })
    observer.observe(document, { childList: true })
  })
