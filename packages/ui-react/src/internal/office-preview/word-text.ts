// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import {
  fontSizePxFromShorthand,
  glyphRunRect,
  textRunRect,
  type DisplayPage,
  type DisplayPrimitive,
  type GeoRect,
  type GlyphRunPrimitive,
  type TextRunPrimitive,
} from "@betteroffice/docx/layout/render"
import { wordLink } from "#internal/office-preview/links"
import {
  lineHeight,
  type WordSpan,
} from "#internal/office-preview/word-protocol"

export type TextMeasure = {
  readonly width: (text: string) => number
  readonly ascent: number
  readonly descent: number
}

export function pageText(
  page: DisplayPage,
  measure: TextMeasure,
): Array<WordSpan> {
  const body = page.primitives.slice(
    Math.min(page.watermarkPrimitiveCount ?? 0, page.primitives.length),
  )
  const notes = (page.noteAreas ?? []).map((area) => area.primitives ?? [])

  return [
    page.header?.primitives ?? [],
    body,
    ...notes,
    page.footer?.primitives ?? [],
  ].flatMap((region) => regionText(region, page, measure))
}

export function positionTarget(
  pages: ReadonlyArray<DisplayPage>,
  position: number,
  build: (index: number) => DisplayPage | undefined,
): { readonly index: number; readonly y: number } | undefined {
  for (let index = 0; index < pages.length; index++) {
    const listed = pages[index]
    if (!listed) continue
    const page = listed.unbuilt
      ? (listed.positionSpan?.[1] ?? -1) >= position
        ? build(index)
        : undefined
      : listed
    if (!page) continue
    const matches = bodyAfter(page, position).sort(
      (left, right) => left.start - right.start,
    )
    const first = matches[0]
    if (first) return { index, y: first.y }
  }
  return undefined
}

function bodyAfter(page: DisplayPage, position: number) {
  return page.primitives.flatMap((primitive) => {
    const piece = toPiece(primitive)
    return piece?.start !== undefined && piece.start >= position
      ? [{ start: piece.start, y: piece.rect.y }]
      : []
  })
}

type Piece = {
  readonly text: string
  readonly rect: GeoRect
  readonly baseline: number
  readonly size: number
  readonly dir: "ltr" | "rtl"
  readonly href: string | undefined
  readonly title: string | undefined
  readonly rotation: number
  readonly line: string
  readonly marker: boolean
  readonly start: number | undefined
  readonly end: number | undefined
}

function regionText(
  primitives: ReadonlyArray<DisplayPrimitive>,
  page: DisplayPage,
  measure: TextMeasure,
): Array<WordSpan> {
  const groups: Array<Array<Piece>> = []
  for (const primitive of primitives) {
    const piece = toPiece(primitive)
    if (!piece) continue
    const line = groups[groups.length - 1]
    const first = line?.[0]
    if (
      line &&
      first &&
      first.line === piece.line &&
      Math.abs(first.baseline - piece.baseline) < first.size * 0.6
    ) {
      line.push(piece)
    } else {
      groups.push([piece])
    }
  }
  const lines = groups.map((line) => mergeLine(logical(line)))

  return lines.flatMap((line, index) => {
    const next = lines[index + 1]?.[0]
    const last = line[line.length - 1]
    const wraps = Boolean(
      next && last?.end !== undefined && next.start === last.end,
    )

    return line.map((piece, at) => {
      const following = line[at + 1]
      if (!following) {
        return toSpan(piece, page, measure, wraps ? undefined : "br")
      }
      return toSpan(
        piece,
        page,
        measure,
        separated(piece, following) ? "tab" : undefined,
      )
    })
  })
}

function separated(previous: Piece, next: Piece): boolean {
  if (/\s$/u.test(previous.text) || /^\s/u.test(next.text)) return false
  if (previous.marker) return true
  const gap = Math.max(
    next.rect.x - (previous.rect.x + previous.rect.w),
    previous.rect.x - (next.rect.x + next.rect.w),
  )
  return gap > next.size * 0.35
}

function toPiece(primitive: DisplayPrimitive): Piece | undefined {
  if (primitive.kind === "glyphRun") return glyphPiece(primitive)
  if (primitive.kind === "text") return textPiece(primitive)
  return undefined
}

function glyphPiece(primitive: GlyphRunPrimitive): Piece | undefined {
  if (
    !primitive.text ||
    primitive.glyphs.length === 0 ||
    primitive.decorative
  ) {
    return undefined
  }
  const base =
    primitive.glyphs.find((glyph) => glyph.advance) ?? primitive.glyphs[0]
  return {
    ...common(primitive),
    text: primitive.text,
    rect: glyphRunRect(primitive),
    baseline: base?.y ?? 0,
    size: primitive.size,
  }
}

function textPiece(primitive: TextRunPrimitive): Piece | undefined {
  if (!primitive.text || primitive.decorative) return undefined
  return {
    ...common(primitive),
    text: primitive.text,
    rect: textRunRect(primitive),
    baseline: primitive.baselineY,
    size: fontSizePxFromShorthand(primitive.font),
  }
}

function common(primitive: GlyphRunPrimitive | TextRunPrimitive) {
  const link = wordLink(primitive.href)
  const cellKey =
    primitive.cell?.cellId ??
    `${String(primitive.cell?.row ?? "")},${String(primitive.cell?.col ?? "")}`
  return {
    dir:
      primitive.rtl || (primitive.bidiLevel ?? 0) % 2 === 1
        ? ("rtl" as const)
        : ("ltr" as const),
    href: link ? primitive.href : undefined,
    title:
      primitive.linkTitle ??
      primitive.tooltip ??
      (link?.kind === "external" ? link.url : undefined),
    rotation: primitive.rotationDeg ?? 0,
    line: `${String(primitive.lineIndex ?? "")}|${cellKey}`,
    marker: primitive.listMarker ?? false,
    start: primitive.docStart,
    end: primitive.docEnd,
  }
}

function logical(line: Array<Piece>): Array<Piece> {
  if (line.some((piece) => piece.start === undefined)) return line
  return [...line].sort((left, right) => (left.start ?? 0) - (right.start ?? 0))
}

function mergeLine(line: Array<Piece>): Array<Piece> {
  const merged: Array<Piece> = []
  for (const piece of line) {
    const previous = merged[merged.length - 1]
    if (!previous || !joins(previous, piece)) {
      merged.push(piece)
      continue
    }
    const left = Math.min(previous.rect.x, piece.rect.x)
    const right = Math.max(
      previous.rect.x + previous.rect.w,
      piece.rect.x + piece.rect.w,
    )
    merged[merged.length - 1] = {
      ...previous,
      text: previous.text + piece.text,
      rect: { ...previous.rect, x: left, w: right - left },
      end: piece.end,
    }
  }
  return merged
}

function joins(previous: Piece, piece: Piece): boolean {
  if (previous.marker || piece.marker) return false
  if (
    previous.href !== piece.href ||
    previous.dir !== piece.dir ||
    previous.title !== piece.title
  ) {
    return false
  }
  if (
    previous.rotation !== 0 ||
    piece.rotation !== 0 ||
    Math.abs(previous.size - piece.size) > 0.01
  ) {
    return false
  }
  if (previous.end === undefined || previous.end !== piece.start) return false
  const gap =
    piece.dir === "rtl"
      ? previous.rect.x - (piece.rect.x + piece.rect.w)
      : piece.rect.x - (previous.rect.x + previous.rect.w)
  return Math.abs(gap) < piece.size * 0.35
}

function toSpan(
  piece: Piece,
  page: DisplayPage,
  measure: TextMeasure,
  after: WordSpan["after"],
): WordSpan {
  const natural = measure.width(piece.text)
  const stretch =
    natural > 0 && piece.rect.w > 0 ? piece.rect.w / (natural * piece.size) : 1
  const above = (lineHeight + measure.ascent - measure.descent) / 2
  const top = piece.baseline - piece.size * above
  const width = piece.rect.w / piece.size
  const middle = (piece.rect.y + piece.rect.h / 2 - top) / piece.size
  const rotation =
    piece.rotation === 0
      ? ""
      : `translate(${String(width / 2)}em, ${String(middle)}em) rotate(${String(piece.rotation)}deg) translate(${String(-width / 2)}em, ${String(-middle)}em) `

  return {
    text: piece.text,
    left: piece.rect.x / page.width,
    top: top / page.height,
    size: piece.size / page.width,
    transform: `${rotation}scaleX(${String(stretch)})`,
    dir: piece.dir,
    link: wordLink(piece.href),
    title: piece.title,
    after,
  }
}
