import { Option, Schema } from "effect"

export type RowRecordFormat = "csv" | "tsv" | "jsonl"

export type RowMergeOutcome =
  | { readonly kind: "merged"; readonly text: string }
  | { readonly kind: "clash"; readonly rows: ReadonlyArray<string> }
  | { readonly kind: "unsupported"; readonly reason: string }

export const ROW_MERGE_BYTES_MAX = 8 * 1024 * 1024

const ROW_NAMED_CHARACTERS = 80

const EXTENSIONS: ReadonlyArray<readonly [string, RowRecordFormat]> = [
  [".csv", "csv"],
  [".tsv", "tsv"],
  [".tab", "tsv"],
  [".jsonl", "jsonl"],
  [".ndjson", "jsonl"],
]

export function rowRecordFormat(path: string): RowRecordFormat | null {
  const lower = path.toLowerCase()
  return (
    EXTENSIONS.find(([extension]) => lower.endsWith(extension))?.[1] ?? null
  )
}

type Parsed = {
  readonly header: string | null
  readonly rows: ReadonlyArray<string>
  readonly eol: string
  readonly finalEol: boolean
}

function csvRecords(text: string) {
  const records: Array<string> = []
  let start = 0
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '"') quoted = !quoted
    else if (character === "\n" && !quoted) {
      records.push(text.slice(start, index).replace(/\r$/u, ""))
      start = index + 1
    }
  }
  if (start < text.length) records.push(text.slice(start).replace(/\r$/u, ""))
  return { records, balanced: !quoted }
}

function lineRecords(text: string) {
  const lines = text.split("\n").map((line) => line.replace(/\r$/u, ""))
  if (lines.at(-1) === "") lines.pop()
  return lines
}

function parsed(format: RowRecordFormat, text: string): Parsed | null {
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const finalEol = text.endsWith("\n")
  const split =
    format === "csv"
      ? csvRecords(text)
      : { records: lineRecords(text), balanced: true }
  if (!split.balanced) return null
  const records = split.records.filter(
    (record) => format !== "jsonl" || record.trim() !== "",
  )
  if (format === "jsonl") return { header: null, rows: records, eol, finalEol }
  const [header = null, ...rows] = records
  return { header, rows, eol, finalEol }
}

function firstField(format: RowRecordFormat, row: string) {
  if (format === "tsv") return row.split("\t")[0] ?? ""
  if (!row.startsWith('"')) return row.split(",")[0] ?? ""
  let field = ""
  for (let index = 1; index < row.length; index += 1) {
    const character = row[index]
    if (character === '"') {
      if (row[index + 1] === '"') {
        field += '"'
        index += 1
      } else return field
    } else field += character
  }
  return field
}

const decodeKeyedJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ id: Schema.Union([Schema.String, Schema.Number]) }),
  ),
)

function jsonKey(row: string) {
  return Option.match(decodeKeyedJson(row), {
    onNone: () => null,
    onSome: (value) => `id:${JSON.stringify(value.id)}`,
  })
}

type Keyed = {
  readonly order: ReadonlyArray<string>
  readonly rows: Map<string, string>
}

function keyed(
  rows: ReadonlyArray<string>,
  keyOf: (row: string) => string | null,
): Keyed | null {
  const order: Array<string> = []
  const byKey = new Map<string, string>()
  for (const row of rows) {
    const key = keyOf(row)
    if (key === null || byKey.has(key)) return null
    order.push(key)
    byKey.set(key, row)
  }
  return { order, rows: byKey }
}

function keyedAll(
  format: RowRecordFormat,
  sides: ReadonlyArray<ReadonlyArray<string>>,
) {
  const byField = (row: string) =>
    format === "jsonl" ? jsonKey(row) : `field:${firstField(format, row)}`
  const byRow = (row: string) => `row:${row}`
  for (const keyOf of [byField, byRow]) {
    const all = sides.map((rows) => keyed(rows, keyOf))
    if (all.every((side): side is Keyed => side !== null)) return all
  }
  return null
}

function named(row: string) {
  return row.length <= ROW_NAMED_CHARACTERS
    ? row
    : `${row.slice(0, ROW_NAMED_CHARACTERS)}...`
}

export function mergeRows(input: {
  readonly path: string
  readonly base: string | null
  readonly ours: string
  readonly theirs: string
}): RowMergeOutcome {
  const format = rowRecordFormat(input.path)
  if (format === null)
    return { kind: "unsupported", reason: "not a row-record file" }
  if (
    [input.base ?? "", input.ours, input.theirs].some(
      (text) => text.length > ROW_MERGE_BYTES_MAX,
    )
  )
    return { kind: "unsupported", reason: "too large to merge row by row" }
  const base = parsed(format, input.base ?? "")
  const ours = parsed(format, input.ours)
  const theirs = parsed(format, input.theirs)
  if (base === null || ours === null || theirs === null)
    return { kind: "unsupported", reason: "a quoted field is not closed" }
  const headers = [base.header, ours.header, theirs.header].filter(
    (header) => header !== null,
  )
  const header = ours.header ?? theirs.header
  if (headers.some((other) => other !== header))
    return { kind: "unsupported", reason: "the header row differs" }
  const sides = keyedAll(format, [base.rows, ours.rows, theirs.rows])
  if (sides === null) return { kind: "unsupported", reason: "its rows repeat" }
  const [was, mine, other] = sides
  if (was === undefined || mine === undefined || other === undefined)
    return { kind: "unsupported", reason: "its rows could not be read" }
  const clashes: Array<string> = []
  const chosen = new Map<string, string | undefined>()
  for (const key of new Set([...was.order, ...mine.order, ...other.order])) {
    const before = was.rows.get(key)
    const left = mine.rows.get(key)
    const right = other.rows.get(key)
    if (left === right) chosen.set(key, left)
    else if (left === before) chosen.set(key, right)
    else if (right === before) chosen.set(key, left)
    else clashes.push(named(left ?? right ?? before ?? key))
  }
  if (clashes.length > 0) return { kind: "clash", rows: clashes }
  const result = mine.order.filter((key) => chosen.get(key) !== undefined)
  let after: string | null = null
  for (const key of other.order) {
    if (!mine.rows.has(key) && !was.rows.has(key)) {
      let at = after === null ? 0 : result.indexOf(after) + 1
      while (
        at < result.length &&
        !was.rows.has(result[at] ?? "") &&
        !other.rows.has(result[at] ?? "")
      )
        at += 1
      result.splice(at, 0, key)
    }
    if (result.includes(key)) after = key
  }
  const records = [
    ...(header === null ? [] : [header]),
    ...result.flatMap((key) => {
      const row = chosen.get(key)
      return row === undefined ? [] : [row]
    }),
  ]
  const eol = ours.eol
  const finalEol = ours.finalEol || theirs.finalEol || records.length === 0
  return {
    kind: "merged",
    text:
      records.length === 0 ? "" : `${records.join(eol)}${finalEol ? eol : ""}`,
  }
}

const utf8 = new TextDecoder("utf-8", { fatal: true })

function textOf(bytes: Uint8Array) {
  try {
    return utf8.decode(bytes)
  } catch {
    return null
  }
}

export function mergeRowBytes(input: {
  readonly path: string
  readonly base: Uint8Array | null
  readonly ours: Uint8Array
  readonly theirs: Uint8Array
}):
  | { readonly kind: "merged"; readonly bytes: Uint8Array }
  | Exclude<RowMergeOutcome, { readonly kind: "merged" }> {
  const base = input.base === null ? null : textOf(input.base)
  const ours = textOf(input.ours)
  const theirs = textOf(input.theirs)
  if (
    (input.base !== null && base === null) ||
    ours === null ||
    theirs === null
  )
    return { kind: "unsupported", reason: "it is not UTF-8 text" }
  const merged = mergeRows({ path: input.path, base, ours, theirs })
  return merged.kind === "merged"
    ? { kind: "merged", bytes: new TextEncoder().encode(merged.text) }
    : merged
}
