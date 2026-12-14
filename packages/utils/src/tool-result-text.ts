import { Option, Predicate, Schema } from "effect"

type Json = Schema.Json
type JsonFields = { readonly [key: string]: Json }

const JsonFieldsSchema = Schema.Record(Schema.String, Schema.Json)
const decodeJsonFields = Schema.decodeUnknownOption(JsonFieldsSchema)

const OuterToolOutputSchema = Schema.Struct({
  summary: Schema.String,
  body: Schema.optional(Schema.String),
})
const decodeOuterToolOutput = Schema.decodeUnknownOption(OuterToolOutputSchema)

const CalledToolOutputSchema = Schema.Struct({
  callableAddress: Schema.String,
  toolName: Schema.String,
  result: Schema.optional(Schema.Json),
})
const decodeCalledToolOutput = Schema.decodeUnknownOption(
  CalledToolOutputSchema,
)

const ToolErrorSchema = Schema.Struct({
  error: Schema.Struct({
    message: Schema.String,
    details: Schema.optional(Schema.Json),
  }),
})
const decodeToolError = Schema.decodeUnknownOption(ToolErrorSchema)

const ENVELOPE_FIELDS: ReadonlySet<string> = new Set([
  "summary",
  "body",
  "output",
])
const STATED_VALUE_MIN_LENGTH = 8
const OPENS_A_WORD = /[\s(["'`]/u
const CLOSES_A_WORD = /[\s)\]"'`]/u
const ENDS_A_CLAUSE = /[.,:;!?]/u
const WHITESPACE = /\s/u
const DIGIT = /\d/u
const NUMBER_OPENS = /[\s([:,]/u
const NUMBER_CLOSES = /[\s)\]:,;]/u

type Place = "field" | "entry"

function startsAWord(text: string, at: number) {
  return at === 0 || OPENS_A_WORD.test(text.charAt(at - 1))
}

function endsAWord(text: string, at: number) {
  if (at === text.length) return true
  const next = text.charAt(at)
  if (CLOSES_A_WORD.test(next)) return true
  const after = text.charAt(at + 1)
  if (next === ":" && DIGIT.test(after)) return true
  return (
    ENDS_A_CLAUSE.test(next) &&
    (at + 1 === text.length || WHITESPACE.test(after))
  )
}

function wordIn(stated: string, value: string) {
  let from = stated.indexOf(value)
  while (from !== -1) {
    if (startsAWord(stated, from) && endsAWord(stated, from + value.length))
      return true
    from = stated.indexOf(value, from + 1)
  }
  return false
}

function statedIn(stated: string, value: string, place: Place) {
  if (value.length < STATED_VALUE_MIN_LENGTH) return false
  if (place === "entry" && !WHITESPACE.test(value)) return false
  return wordIn(stated, value)
}

function numberIn(stated: string, value: number) {
  const digits = String(value)
  let from = stated.indexOf(digits)
  while (from !== -1) {
    const end = from + digits.length
    if (
      (from === 0 || NUMBER_OPENS.test(stated.charAt(from - 1))) &&
      (end === stated.length ||
        NUMBER_CLOSES.test(stated.charAt(end)) ||
        (stated.charAt(end) === "." && !DIGIT.test(stated.charAt(end + 1))))
    )
      return true
    from = stated.indexOf(digits, from + 1)
  }
  return false
}

function entryStatedWhole(entry: Json, stated: string) {
  const fields = decodeJsonFields(entry)
  if (Option.isNone(fields)) return false
  const values = Object.values(fields.value)
  return (
    values.length > 0 &&
    values.every((value) =>
      Predicate.isString(value)
        ? value.length >= STATED_VALUE_MIN_LENGTH && wordIn(stated, value)
        : Predicate.isNumber(value) && numberIn(stated, value),
    )
  )
}

function emptyLike(value: Json): Json {
  if (Array.isArray(value)) return []
  return Predicate.isObject(value) ? {} : null
}

function compactValue(
  value: Json,
  stated: string,
  place: Place,
): Json | undefined {
  if (value === null || value === "") return undefined
  if (Array.isArray(value)) {
    if (value.every((entry) => entryStatedWhole(entry, stated)))
      return undefined
    return value.map(
      (entry) => compactValue(entry, stated, "entry") ?? emptyLike(entry),
    )
  }
  const fields = decodeJsonFields(value)
  if (Option.isNone(fields)) return value
  const given = Object.entries(fields.value)
  const kept: Array<readonly [string, Json]> = []
  for (const [key, entry] of given) {
    if (Predicate.isString(entry) && statedIn(stated, entry, place)) continue
    const compacted = compactValue(entry, stated, place)
    if (compacted !== undefined) kept.push([key, compacted])
  }
  const onlyItsKind =
    kept.length === 1 && kept[0]?.[0] === "kind" && given.length > 1
  return kept.length === 0 || onlyItsKind ? undefined : Object.fromEntries(kept)
}

function valueLine(value: Json | undefined, stated: string) {
  if (value === undefined) return undefined
  const compacted = compactValue(value, stated, "field")
  if (compacted === undefined) return undefined
  if (Predicate.isString(compacted))
    return compacted === stated.trim() ? undefined : compacted
  return JSON.stringify(compacted)
}

function linesText(lines: ReadonlyArray<string | undefined>) {
  return lines
    .filter((line): line is string => line !== undefined && line.length > 0)
    .join("\n")
}

const readPage = Schema.decodeUnknownOption(
  Schema.Struct({
    firstLine: Schema.Int,
    lastLine: Schema.Int,
    lines: Schema.Int,
    text: Schema.String,
    path: Schema.String,
  }),
)

function numberedRead(result: Json | undefined) {
  const parsed = readPage(result)
  if (Option.isNone(parsed)) return undefined
  const { firstLine, lastLine, lines, text } = parsed.value
  if (firstLine < 1 || lastLine < firstLine || lastLine > lines)
    return undefined
  const page = text.split("\n")
  if (lastLine < lines && page.pop() !== "") return undefined
  if (page.length !== lastLine - firstLine + 1) return undefined
  return page
    .map((line, index) => String(firstLine + index) + "\t" + line)
    .join("\n")
}

function outerToolText(
  output: Schema.Schema.Type<typeof OuterToolOutputSchema>,
  fields: JsonFields,
) {
  const summary = output.summary.trim()
  const body =
    output.body === undefined || output.body.trim() === summary
      ? undefined
      : output.body
  const stated = linesText([summary, body])
  const rest: JsonFields = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !ENVELOPE_FIELDS.has(key)),
  )
  const called = decodeCalledToolOutput(fields.output)
  const result = Option.isSome(called) ? called.value.result : fields.output
  const numbered =
    Option.isSome(called) && called.value.toolName === "task_files"
      ? numberedRead(result)
      : undefined
  return linesText([
    summary,
    body,
    numbered ?? valueLine(result, stated),
    valueLine(rest, stated),
  ])
}

export function toolResultText(payload: Json): string {
  const fields = decodeJsonFields(payload)
  if (Option.isSome(fields)) {
    const output = decodeOuterToolOutput(payload)
    if (Option.isSome(output)) return outerToolText(output.value, fields.value)
    const failure = decodeToolError(payload)
    if (Option.isSome(failure)) {
      const message = failure.value.error.message.trim()
      return linesText([
        message,
        valueLine(failure.value.error.details, message),
      ])
    }
  }
  return valueLine(payload, "") ?? JSON.stringify(payload)
}
