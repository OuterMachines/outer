export interface FoundCount {
  readonly count: number
  readonly position: number
}

export interface FindEngine {
  readonly search: (
    query: string,
    listener: (found: FoundCount) => void,
  ) => void
  readonly step: (direction: "up" | "down") => void
  readonly end: () => void
}

export const FOUND_HIGHLIGHT = "outer-found"
export const FOUND_CURRENT_HIGHLIGHT = "outer-found-current"

const MARKDOWN_MARKS = "[*_`~]*"

const patternLetters = (text: string) =>
  Array.from(text.trim().replace(/\s+/gu, " ")).map((letter) =>
    /\s/u.test(letter)
      ? "\\s+"
      : letter.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&"),
  )

export const findPatternOf = (query: string, source: "markdown" | "page") => {
  const letters = patternLetters(
    source === "markdown" ? query.replace(/[*_`~]/gu, "") : query,
  )
  return letters.length === 0
    ? undefined
    : new RegExp(
        letters.join(source === "markdown" ? MARKDOWN_MARKS : ""),
        "giu",
      )
}

export const highlightNamed = (name: string) => {
  if (typeof CSS === "undefined" || typeof Highlight === "undefined")
    return undefined
  const held = CSS.highlights.get(name)
  if (held !== undefined) return held
  const made = new Highlight()
  CSS.highlights.set(name, made)
  return made
}
