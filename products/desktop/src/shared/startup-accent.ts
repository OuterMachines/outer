import { Effect, Option, Schema } from "effect"
import { flow } from "effect/Function"

export const startupAccentChannel = "outer:startup-accent"

const startupAccentArgument = "--outer-startup-accent="

const identityAccentProperty = "--outer-identity-accent"

export const StartupAccentSchema = Schema.String.check(
  Schema.isPattern(/^#[0-9a-f]{6}$/i),
)

export const decodeStartupAccent = flow(
  Schema.decodeUnknownOption(StartupAccentSchema),
  Option.map((accent) => accent.toLowerCase()),
)

export const startupAccentArguments = (
  accent: string | undefined,
): ReadonlyArray<string> =>
  accent === undefined ? [] : [`${startupAccentArgument}${accent}`]

export const installStartupAccent = (
  arguments_: ReadonlyArray<string>,
  document: Document,
  report: (accent: string) => void,
) =>
  Effect.sync(() => {
    const saved = decodeStartupAccent(
      arguments_
        .find((value) => value.startsWith(startupAccentArgument))
        ?.slice(startupAccentArgument.length),
    )
    let reported: string | undefined
    const observeRoot = (root: HTMLElement) => {
      if (Option.isSome(saved))
        root.style.setProperty(identityAccentProperty, saved.value)
      const check = () => {
        const accent = decodeStartupAccent(
          root.style.getPropertyValue(identityAccentProperty).trim(),
        )
        if (Option.isNone(accent) || accent.value === reported) return
        reported = accent.value
        report(accent.value)
      }
      new MutationObserver(check).observe(root, {
        attributes: true,
        attributeFilter: ["style"],
      })
      check()
    }
    const root = document.documentElement
    if (root !== null) return observeRoot(root)
    const observer = new MutationObserver(() => {
      const next = document.documentElement
      if (next === null) return
      observer.disconnect()
      observeRoot(next)
    })
    observer.observe(document, { childList: true })
  })
