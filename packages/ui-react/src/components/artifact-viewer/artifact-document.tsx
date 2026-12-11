import { Effect } from "effect"

export type ArtifactViewerTheme = "light" | "dark"

export type ArtifactHostColors = Partial<
  Record<
    | "background"
    | "surface"
    | "text"
    | "muted"
    | "faint"
    | "border"
    | "positive"
    | "attention"
    | "critical",
    string
  >
>

export type ArtifactDocumentPrepare = (
  document: string,
  theme: ArtifactViewerTheme,
  colors: ArtifactHostColors,
) => string

export type ArtifactDocumentLoad =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly src?: string }
  | {
      readonly kind: "ready"
      readonly src: string
      readonly document: string
      readonly theme: ArtifactViewerTheme
      readonly colors: ArtifactHostColors
    }

export const ARTIFACT_FRAME_SANDBOX = "allow-scripts"

const channels = (color: string) =>
  (color.match(/[\d.]+/gu) ?? []).map((part) => Number(part))

const opaqueBackground = (element: Element) => {
  let current: Element | null = element
  while (current !== null) {
    const color = getComputedStyle(current).backgroundColor
    const [red, green, blue, alpha] = channels(color)
    if (
      red !== undefined &&
      green !== undefined &&
      blue !== undefined &&
      (alpha === undefined || alpha > 0.5)
    )
      return { color, red, green, blue }
    current = current.parentElement
  }
  return undefined
}

const backgroundTheme = (element: Element): ArtifactViewerTheme => {
  const background = opaqueBackground(element)
  return background === undefined
    ? matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light"
    : (0.2126 * background.red +
          0.7152 * background.green +
          0.0722 * background.blue) /
          255 <
        0.5
      ? "dark"
      : "light"
}

const themeColor = (style: CSSStyleDeclaration, name: string) => {
  const value = style.getPropertyValue(name).trim()
  return value.length === 0 ? undefined : value
}

const hostColors = (element: Element): ArtifactHostColors => {
  const style = getComputedStyle(element)
  const background = opaqueBackground(element)?.color
  const text = themeColor(style, "--outer-foreground-base")
  const entries: ReadonlyArray<
    readonly [keyof ArtifactHostColors, string | undefined]
  > = [
    ["background", background],
    [
      "surface",
      background === undefined || text === undefined
        ? undefined
        : `color-mix(in srgb, ${text} 6%, ${background})`,
    ],
    ["text", text],
    ["muted", themeColor(style, "--outer-foreground-muted")],
    ["faint", themeColor(style, "--outer-foreground-subtle")],
    ["border", themeColor(style, "--outer-border-base")],
    ["positive", themeColor(style, "--outer-positive-solid")],
    ["attention", themeColor(style, "--outer-attention-solid")],
    ["critical", themeColor(style, "--outer-critical-solid")],
  ]
  return Object.fromEntries(
    entries.flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  )
}

const readSource = (src: string) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(src, { signal })
    if (!response.ok) {
      throw new Error(`Artifact request failed (HTTP ${response.status})`)
    }
    return await response.text()
  })

export const loadArtifactDocument = (
  element: Element,
  src: string,
  settle: (load: ArtifactDocumentLoad) => void,
) => {
  let cancelled = false
  const theme = backgroundTheme(element)
  const colors = hostColors(element)
  settle({ kind: "loading" })
  const fiber = Effect.runFork(
    readSource(src).pipe(
      Effect.match({
        onSuccess: (document) => {
          if (!cancelled)
            settle({ kind: "ready", src, document, theme, colors })
        },
        onFailure: () => {
          if (!cancelled) settle({ kind: "failed", src })
        },
      }),
    ),
  )
  return () => {
    cancelled = true
    fiber.interruptUnsafe()
  }
}
