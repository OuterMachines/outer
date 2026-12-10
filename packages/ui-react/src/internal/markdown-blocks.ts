const REFERENCE_OR_FOOTNOTE_DEF = /^[ ]{0,3}\[[^\]\n]+\]:[ \t]/mu
const FENCE_OPEN = /^[ ]{0,3}(`{3,}|~{3,})/u
const DIRECTIVE_OPEN =
  /^[ ]{0,3}(:{3,})([a-z][a-z0-9_-]*)(?:\[[^\]]*\])?[ \t]*$/iu
const DIRECTIVE_CLOSE = /^[ ]{0,3}(:{3,})[ \t]*$/u
const LIST_OR_QUOTE_OR_INDENT =
  /^(?:[ ]{0,3}(?:>|[-*+][ \t]|\d+[.)][ \t])|[ \t]{4}|\t)/u
const TABLE_LINE = /\|/u
const MIN_SPLIT_LENGTH = 240

/**
 * Splits a Markdown document into independent top-level blocks at safe blank
 * lines so unchanged blocks can be cached and skipped on re-renders.
 * Falls back to a single-element array when constructs could span blank lines
 * (reference definitions, footnotes, or short single-block text).
 */
export function splitMarkdownBlocks(source: string): ReadonlyArray<string> {
  if (
    source.length < MIN_SPLIT_LENGTH ||
    !source.includes("\n\n") ||
    REFERENCE_OR_FOOTNOTE_DEF.test(source)
  ) {
    return [source]
  }

  const lines = source.split("\n")
  const blocks: Array<string> = []
  let current: Array<string> = []
  let activeFenceChar: "`" | "~" | ":" | undefined
  let activeFenceLength = 0
  let inContiguousStructure = false

  const flush = () => {
    if (current.length === 0) return
    const text = current.join("\n")
    if (text.trim().length > 0) blocks.push(text)
    current = []
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()

    if (activeFenceChar !== undefined) {
      current.push(line)
      if (activeFenceChar === ":") {
        const closeMatch = DIRECTIVE_CLOSE.exec(line)
        if (
          closeMatch !== null &&
          (closeMatch[1]?.length ?? 0) >= activeFenceLength
        ) {
          activeFenceChar = undefined
          activeFenceLength = 0
        }
        continue
      }
      const closeMatch = FENCE_OPEN.exec(line)
      if (
        closeMatch !== null &&
        closeMatch[1]?.[0] === activeFenceChar &&
        (closeMatch[1]?.length ?? 0) >= activeFenceLength &&
        trimmed.slice(closeMatch[1]?.length ?? 0).trim().length === 0
      ) {
        activeFenceChar = undefined
        activeFenceLength = 0
      }
      continue
    }

    const fenceMatch = FENCE_OPEN.exec(line)
    if (fenceMatch !== null) {
      const fence = fenceMatch[1] ?? "```"
      activeFenceChar = fence[0] === "~" ? "~" : "`"
      activeFenceLength = fence.length
      inContiguousStructure = false
      current.push(line)
      continue
    }

    const directiveMatch = DIRECTIVE_OPEN.exec(line)
    if (directiveMatch !== null) {
      activeFenceChar = ":"
      activeFenceLength = directiveMatch[1]?.length ?? 3
      inContiguousStructure = false
      current.push(line)
      continue
    }

    if (trimmed.length === 0) {
      const nextLine = lines[i + 1]
      const nextContinuesStructure =
        nextLine !== undefined &&
        (LIST_OR_QUOTE_OR_INDENT.test(nextLine) ||
          (inContiguousStructure && TABLE_LINE.test(nextLine)))
      if (nextContinuesStructure) {
        current.push(line)
        continue
      }
      flush()
      inContiguousStructure = false
      continue
    }

    inContiguousStructure =
      LIST_OR_QUOTE_OR_INDENT.test(line) || TABLE_LINE.test(line)
    current.push(line)
  }

  flush()
  return blocks.length === 0 ? [source] : blocks
}
