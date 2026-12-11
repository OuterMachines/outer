// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import { inspectPresentation, type DeckSnapshot } from "@betteroffice/pptx"
import { Function as Fn, Option, Schema } from "effect"

export type FontStyle = { readonly bold: boolean; readonly italic: boolean }

export type DeckFamily = {
  readonly name: string
  readonly styles: ReadonlyArray<FontStyle>
}

export type FallbackScript =
  | "hebrew"
  | "arabic"
  | "cjk-jp"
  | "cjk-kr"
  | "cjk-sc"

export type DeckText = {
  readonly families: ReadonlyArray<DeckFamily>
  readonly scripts: ReadonlyArray<FallbackScript>
  readonly hidden: ReadonlyArray<boolean>
}

const RunStyle = Schema.Struct({
  bold: Schema.optional(Schema.NullOr(Schema.Boolean)),
  italic: Schema.optional(Schema.NullOr(Schema.Boolean)),
  fontFamily: Schema.optional(Schema.NullOr(Schema.String)),
})

const Body = Schema.Struct({
  paragraphs: Schema.Array(
    Schema.Struct({
      properties: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            defaultRun: Schema.optional(Schema.NullOr(RunStyle)),
          }),
        ),
      ),
      runs: Schema.Array(
        Schema.Struct({
          text: Schema.String,
          properties: Schema.optional(Schema.NullOr(RunStyle)),
        }),
      ),
    }),
  ),
})

type TableType = {
  readonly rows?:
    | ReadonlyArray<{
        readonly cells: ReadonlyArray<{
          readonly text?: typeof Body.Type | null | undefined
        }>
      }>
    | undefined
}

type Drawing = {
  readonly text?: typeof Body.Type | null | undefined
  readonly children?: ReadonlyArray<Drawing> | undefined
  readonly data?: TableType | null | undefined
}

const Table = Schema.Struct({
  rows: Schema.optional(
    Schema.Array(
      Schema.Struct({
        cells: Schema.Array(
          Schema.Struct({ text: Schema.optional(Schema.NullOr(Body)) }),
        ),
      }),
    ),
  ),
})

const Drawing: Schema.Codec<Drawing> = Schema.Struct({
  text: Schema.optional(Schema.NullOr(Body)),
  children: Schema.optional(
    Schema.Array(Schema.suspend((): Schema.Codec<Drawing> => Drawing)),
  ),
  data: Schema.optional(Schema.NullOr(Table)),
})

const ThemeFont = Schema.Struct({ latin: Schema.String })

const Inspected = Schema.Struct({
  slides: Schema.Array(
    Schema.Struct({
      hidden: Schema.optional(Schema.Boolean),
      drawings: Schema.Array(Drawing),
    }).pipe(Schema.encodeKeys({ drawings: "shapes" })),
  ),
  layouts: Schema.optional(
    Schema.Array(
      Schema.Struct({ drawings: Schema.Array(Drawing) }).pipe(
        Schema.encodeKeys({ drawings: "shapes" }),
      ),
    ),
  ),
  masters: Schema.optional(
    Schema.Array(
      Schema.Struct({
        drawings: Schema.Array(Drawing),
        textStyles: Schema.optional(
          Schema.NullOr(
            Schema.Record(
              Schema.String,
              Schema.Array(
                Schema.Struct({
                  defaultRun: Schema.optional(Schema.NullOr(RunStyle)),
                }),
              ),
            ),
          ),
        ),
      }).pipe(Schema.encodeKeys({ drawings: "shapes" })),
    ),
  ),
  themes: Schema.optional(
    Schema.Array(
      Schema.Struct({
        theme: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              fontScheme: Schema.optional(
                Schema.NullOr(
                  Schema.Struct({
                    majorFont: ThemeFont,
                    minorFont: ThemeFont,
                  }),
                ),
              ),
            }),
          ),
        ),
      }),
    ),
  ),
})

const decodeInspected = Schema.decodeUnknownOption(Inspected)

const scriptRanges: ReadonlyArray<readonly [FallbackScript, RegExp]> = [
  ["hebrew", /[\u0590-\u05FF\uFB1D-\uFB4F]/u],
  [
    "arabic",
    /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/u,
  ],
  ["cjk-jp", /[\u3040-\u30FF\u31F0-\u31FF\uFF66-\uFF9F]/u],
  ["cjk-kr", /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u],
]

const hanRange =
  /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/u

function scripts(text: string): Array<FallbackScript> {
  const found = scriptRanges.flatMap((entry) =>
    entry[1].test(text) ? [entry[0]] : [],
  )
  return hanRange.test(text) &&
    !found.some((script) => script.startsWith("cjk-"))
    ? [...found, "cjk-sc"]
    : found
}

export function deckText(bytes: Uint8Array, snapshot: DeckSnapshot): DeckText {
  return Fn.pipe(
    withoutMedia(bytes),
    inspectPresentation,
    decodeInspected,
    Option.match({
      onNone: () => fromSnapshot(snapshot),
      onSome: (inspected) => {
        const schemes =
          inspected.themes?.flatMap((theme) =>
            theme.theme?.fontScheme ? [theme.theme.fontScheme] : [],
          ) ?? []
        const minor = schemes[0]?.minorFont.latin ?? ""

        const drawings = [
          ...inspected.slides.flatMap((slide) => slide.drawings),
          ...(inspected.layouts ?? []).flatMap((layout) => layout.drawings),
          ...(inspected.masters ?? []).flatMap((master) => master.drawings),
        ]

        const defaults = (inspected.masters ?? []).flatMap((master) =>
          Object.values(master.textStyles ?? {}).flatMap((levels) =>
            levels.flatMap((level) =>
              level.defaultRun ? [{ text: "", style: level.defaultRun }] : [],
            ),
          ),
        )

        return summarize(
          [...drawings.flatMap(drawingRuns), ...defaults].flatMap((run) => {
            const family = run.style?.fontFamily
            if (
              !schemes.length ||
              (family && !family.startsWith("+mn") && !family.startsWith("+mj"))
            ) {
              return [run]
            }
            return schemes.map((scheme) => ({
              ...run,
              style: {
                ...run.style,
                fontFamily: family?.startsWith("+mj")
                  ? scheme.majorFont.latin
                  : scheme.minorFont.latin,
              },
            }))
          }),
          (family) => (family?.startsWith("+") ? "" : (family ?? "")),
          minor,
          inspected.slides.map((slide) => slide.hidden ?? false),
        )
      },
    }),
  )
}

type Entry = {
  readonly name: string
  readonly record: number
  readonly length: number
  readonly local: number
}

function withoutMedia(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = endOfDirectory(view)
  if (end === undefined) return bytes

  const count = view.getUint16(end + 10, true)
  const directory = view.getUint32(end + 16, true)
  if (count === 0xffff || directory === 0xffffffff || directory > end) {
    return bytes
  }

  const entries = readEntries(view, directory, end, count)
  if (
    !entries ||
    !entries.some((entry) => entry.name.startsWith("ppt/media/"))
  ) {
    return bytes
  }

  const starts = entries
    .map((entry) => entry.local)
    .sort((left, right) => left - right)
  for (let index = 1; index < starts.length; index += 1) {
    if (starts[index - 1] === starts[index]) return bytes
  }

  const kept = entries
    .filter((entry) => !entry.name.startsWith("ppt/media/"))
    .map((entry) => ({
      entry,
      start: entry.local,
      end: starts.find((start) => start > entry.local) ?? directory,
    }))

  const locals = offsets(kept.map((part) => part.end - part.start))
  const records = offsets(kept.map((part) => part.entry.length))
  const size = locals[locals.length - 1] ?? 0
  const directorySize = records[records.length - 1] ?? 0
  if (size > bytes.byteLength || size + directorySize + 22 > bytes.byteLength) {
    return bytes
  }
  const out = new Uint8Array(size + directorySize + 22)
  const writer = new DataView(out.buffer)

  for (let index = 0; index < kept.length; index++) {
    const part = kept[index]
    if (!part) continue
    const local = locals[index] ?? 0
    const record = size + (records[index] ?? 0)
    out.set(bytes.subarray(part.start, part.end), local)
    out.set(
      bytes.subarray(part.entry.record, part.entry.record + part.entry.length),
      record,
    )
    writer.setUint32(record + 42, local, true)
  }

  const tail = size + directorySize
  out.set(bytes.subarray(end, end + 22), tail)
  writer.setUint16(tail + 8, kept.length, true)
  writer.setUint16(tail + 10, kept.length, true)
  writer.setUint32(tail + 12, directorySize, true)
  writer.setUint32(tail + 16, size, true)
  writer.setUint16(tail + 20, 0, true)

  return out
}

function offsets(lengths: ReadonlyArray<number>): Array<number> {
  return lengths.reduce(
    (list, length) => {
      list.push((list[list.length - 1] ?? 0) + length)
      return list
    },
    [0],
  )
}

function endOfDirectory(view: DataView): number | undefined {
  const last = view.byteLength - 22
  const first = Math.max(0, last - 0xffff)
  for (let at = last; at >= first; at--) {
    if (view.getUint32(at, true) === 0x06054b50) return at
  }
  return undefined
}

function readEntries(
  view: DataView,
  directory: number,
  end: number,
  count: number,
): Array<Entry> | undefined {
  const decoder = new TextDecoder()
  let at = directory
  const entries: Array<Entry> = []
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) {
      return undefined
    }
    const nameLength = view.getUint16(at + 28, true)
    const length =
      46 +
      nameLength +
      view.getUint16(at + 30, true) +
      view.getUint16(at + 32, true)
    const local = view.getUint32(at + 42, true)
    if (at + length > end || local + 30 > directory) return undefined
    const name = decoder.decode(
      new Uint8Array(view.buffer, view.byteOffset + at + 46, nameLength),
    )
    entries.push({ name, record: at, length, local })
    at += length
  }
  return entries
}

type Run = {
  readonly text: string
  readonly style: typeof RunStyle.Type | null | undefined
}

function drawingRuns(drawing: Drawing): Array<Run> {
  return [
    ...bodyRuns(drawing.text),
    ...(drawing.data?.rows ?? []).flatMap((row) =>
      row.cells.flatMap((cell) => bodyRuns(cell.text)),
    ),
    ...(drawing.children ?? []).flatMap(drawingRuns),
  ]
}

function bodyRuns(body: typeof Body.Type | null | undefined): Array<Run> {
  return (body?.paragraphs ?? []).flatMap((paragraph) =>
    paragraph.runs.map((run) => ({
      text: run.text,
      style: {
        fontFamily:
          run.properties?.fontFamily ??
          paragraph.properties?.defaultRun?.fontFamily,
        bold: run.properties?.bold ?? paragraph.properties?.defaultRun?.bold,
        italic:
          run.properties?.italic ?? paragraph.properties?.defaultRun?.italic,
      },
    })),
  )
}

function fromSnapshot(snapshot: DeckSnapshot): DeckText {
  const runs = (
    drawings: DeckSnapshot["slides"][number]["shapes"],
  ): Array<Run> =>
    drawings.flatMap((drawing) => [
      ...drawing.textStories.flatMap((story) =>
        story.paragraphs.flatMap((paragraph) =>
          paragraph.runs.map((run) => ({ text: run.text, style: run.style })),
        ),
      ),
      ...runs(drawing.children),
    ])

  return summarize(
    snapshot.slides.flatMap((slide) => runs(slide.shapes)),
    (family) => family ?? "",
    "",
    snapshot.slides.map(() => false),
  )
}

function summarize(
  runs: ReadonlyArray<Run>,
  resolve: (family: string | null | undefined) => string,
  theme: string,
  hidden: ReadonlyArray<boolean>,
): DeckText {
  const families = new Map<
    string,
    { name: string; weight: number; styles: Map<string, FontStyle> }
  >()
  const body = theme.trim().toLowerCase()
  const text = runs.map((run) => run.text).join("")

  for (const run of runs) {
    const name = resolve(run.style?.fontFamily).trim()
    if (!name) continue
    const style = {
      bold: run.style?.bold ?? false,
      italic: run.style?.italic ?? false,
    }
    const key = name.toLowerCase()
    const family = families.get(key) ?? {
      name,
      weight: 0,
      styles: new Map<string, FontStyle>(),
    }
    family.weight += run.text.length
    family.styles.set(`${String(style.bold)}|${String(style.italic)}`, style)
    families.set(key, family)
  }

  return {
    families: [...families.entries()]
      .sort((left, right) => rank(right, body) - rank(left, body))
      .map((entry) => ({
        name: entry[1].name,
        styles: [...entry[1].styles.values()].sort(
          (left, right) => styleRank(left) - styleRank(right),
        ),
      })),
    scripts: scripts(text),
    hidden,
  }
}

function rank(
  entry: readonly [string, { readonly weight: number }],
  body: string,
): number {
  return entry[0] === body ? Number.POSITIVE_INFINITY : entry[1].weight
}

function styleRank(style: FontStyle): number {
  return (style.bold ? 1 : 0) + (style.italic ? 2 : 0)
}
