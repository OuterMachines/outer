type StatementToken =
  | { readonly kind: "name"; readonly text: string; readonly bare: boolean }
  | { readonly kind: "semicolon" }
  | { readonly kind: "other" }

type StatementRefusal =
  | "empty"
  | "more_than_one_statement"
  | "not_a_select"
  | "names_a_hidden_table"

const WORD_START = /[A-Za-z_\u0080-\u{10FFFF}]/u
const WORD_PART = /[A-Za-z0-9_$\u0080-\u{10FFFF}]/u
const PARAMETER_PART = /[A-Za-z0-9_$:\u0080-\u{10FFFF}]/u
const SPACE = /\s/u

const READABLE_MODULES = new Set(["json_each", "json_tree"])
const ALWAYS_DENIED = new Set([
  "dbstat",
  "carray",
  "bytecode",
  "tables_used",
  "fts3_tokenizer",
  "load_extension",
])
const DENIED_PREFIXES = ["sqlite_", "pragma_"]

function closingQuote(
  source: string,
  from: number,
  quote: string,
  doubled: boolean,
) {
  let at = from
  while (at < source.length) {
    if (source[at] === quote) {
      if (doubled && source[at + 1] === quote) {
        at += 2
        continue
      }
      return at
    }
    at += 1
  }
  return source.length
}

function codePointAt(source: string, at: number) {
  return String.fromCodePoint(source.codePointAt(at) ?? 0)
}

function statementTokens(source: string) {
  const tokens: Array<StatementToken> = []
  let at = 0
  while (at < source.length) {
    const char = codePointAt(source, at)
    const next = source[at + char.length]
    if (SPACE.test(char)) {
      at += char.length
    } else if (char === "-" && next === "-") {
      const end = source.indexOf("\n", at)
      at = end === -1 ? source.length : end + 1
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", at + 2)
      at = end === -1 ? source.length : end + 2
    } else if (char === "'" || char === '"' || char === "`") {
      const end = closingQuote(source, at + 1, char, true)
      tokens.push({
        kind: "name",
        text: source.slice(at + 1, end).replaceAll(`${char}${char}`, char),
        bare: false,
      })
      at = end + 1
    } else if (char === "[") {
      const end = closingQuote(source, at + 1, "]", false)
      tokens.push({
        kind: "name",
        text: source.slice(at + 1, end),
        bare: false,
      })
      at = end + 1
    } else if ((char === "x" || char === "X") && next === "'") {
      const end = closingQuote(source, at + 2, "'", false)
      tokens.push({ kind: "other" })
      at = end + 1
    } else if (char === ";") {
      tokens.push({ kind: "semicolon" })
      at += 1
    } else if (char === "?" || char === ":" || char === "@" || char === "$") {
      at += 1
      while (at < source.length && PARAMETER_PART.test(codePointAt(source, at)))
        at += codePointAt(source, at).length
      tokens.push({ kind: "other" })
    } else if (WORD_START.test(char)) {
      const start = at
      while (at < source.length && WORD_PART.test(codePointAt(source, at)))
        at += codePointAt(source, at).length
      tokens.push({ kind: "name", text: source.slice(start, at), bare: true })
    } else {
      at += char.length
      tokens.push({ kind: "other" })
    }
  }
  return tokens
}

function deniedName(name: string, denied: ReadonlySet<string>) {
  const folded = name.toLowerCase()
  if (READABLE_MODULES.has(folded)) return false
  return (
    denied.has(folded) ||
    ALWAYS_DENIED.has(folded) ||
    DENIED_PREFIXES.some((prefix) => folded.startsWith(prefix))
  )
}

export function statementRefusal(input: {
  readonly source: string
  readonly deniedNames: ReadonlyArray<string>
}): StatementRefusal | undefined {
  const tokens = statementTokens(input.source)
  const end = tokens.findIndex((token) => token.kind === "semicolon")
  const statement = end === -1 ? tokens : tokens.slice(0, end)
  if (statement.length === 0) return "empty"
  if (
    end !== -1 &&
    tokens.slice(end + 1).some((token) => token.kind !== "semicolon")
  )
    return "more_than_one_statement"
  const first = statement[0]!
  if (
    first.kind !== "name" ||
    !first.bare ||
    !["select", "with"].includes(first.text.toLowerCase())
  )
    return "not_a_select"
  const denied = new Set(input.deniedNames.map((name) => name.toLowerCase()))
  return statement.some(
    (token) => token.kind === "name" && deniedName(token.text, denied),
  )
    ? "names_a_hidden_table"
    : undefined
}
