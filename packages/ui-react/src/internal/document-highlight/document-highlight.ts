import { Effect, type Cause } from "effect"

const plainLanguages = new Set(["plain", "plaintext", "text", "txt"])

export type DocumentToken = {
  readonly content: string
  readonly offset: number
  readonly color: string | undefined
  readonly italic: boolean
  readonly bold: boolean
}

export type DocumentHighlight = ReadonlyArray<ReadonlyArray<DocumentToken>>

export function highlightDocument(
  text: string,
  name: string,
): Effect.Effect<DocumentHighlight | undefined, Cause.UnknownError> {
  if (text.length > 100_000)
    return Effect.succeed<DocumentHighlight | undefined>(undefined)
  return Effect.gen(function* () {
    const [highlights, light, dark] = yield* Effect.tryPromise(() =>
      Promise.all([
        import("@pierre/highlights"),
        import("@pierre/highlights/themes/github-light"),
        import("@pierre/highlights/themes/github-dark"),
      ]),
    )
    const language = name.toLowerCase().split(".").at(-1) ?? ""
    if (
      plainLanguages.has(language) ||
      !highlights.isSupportedLanguage(language)
    )
      return undefined
    const { tokens } = yield* Effect.try(() =>
      highlights.codeToTokens(text, {
        lang: language,
        themes: { light: light.default, dark: dark.default },
        defaultColor: "light-dark()",
      }),
    )
    return tokens.map((line) =>
      line.map((token) => ({
        content: token.content,
        offset: token.offset,
        color: token.htmlStyle?.color,
        italic: token.htmlStyle?.["font-style"] === "italic",
        bold: Number(token.htmlStyle?.["font-weight"] ?? 400) >= 600,
      })),
    )
  })
}
