// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type {
  DisplayPage,
  DisplayPrimitive,
  GlyphRunPrimitive,
} from "@betteroffice/docx/layout/render"

export function withWholeMissingGlyphs(
  page: DisplayPage,
  measure: OffscreenCanvasRenderingContext2D,
): DisplayPage {
  const regions = [
    page.primitives,
    page.header?.primitives,
    page.footer?.primitives,
    ...(page.noteAreas ?? []).map((area) => area.primitives),
  ]

  if (!regions.some((primitives) => primitives?.some(missing))) return page

  const join = (primitives: ReadonlyArray<DisplayPrimitive>) => {
    const joined: Array<DisplayPrimitive> = []
    for (const primitive of primitives) {
      const previous = joined[joined.length - 1]
      if (
        missing(previous) &&
        (missing(primitive) || joins(previous, primitive)) &&
        continues(previous, primitive)
      ) {
        const merged: GlyphRunPrimitive = {
          ...previous,
          text: previous.text + primitive.text,
          glyphs: [
            ...previous.glyphs,
            ...shifted(primitive.glyphs, previous.text),
          ],
          docEnd: primitive.docEnd ?? previous.docEnd,
        }
        joined[joined.length - 1] = merged
      } else {
        joined.push(primitive)
      }
    }
    return joined.map((primitive) =>
      missing(primitive) ? fitted(primitive, measure) : primitive,
    )
  }

  const markCount = page.watermarkPrimitiveCount ?? 0
  const marks = join(page.primitives.slice(0, markCount))
  const next: DisplayPage = {
    ...page,
    primitives: [...marks, ...join(page.primitives.slice(markCount))],
    watermarkPrimitiveCount:
      page.watermarkPrimitiveCount === undefined ? undefined : marks.length,
    header: page.header
      ? { ...page.header, primitives: join(page.header.primitives) }
      : undefined,
    footer: page.footer
      ? { ...page.footer, primitives: join(page.footer.primitives) }
      : undefined,
    noteAreas: page.noteAreas?.map((area) =>
      area.primitives ? { ...area, primitives: join(area.primitives) } : area,
    ),
  }
  return next
}

function missing(
  primitive: DisplayPrimitive | undefined,
): primitive is GlyphRunPrimitive {
  return (
    primitive?.kind === "glyphRun" &&
    !primitive.rtl &&
    primitive.glyphs.some((glyph) => !glyph.id)
  )
}

function joins(
  previous: GlyphRunPrimitive,
  next: DisplayPrimitive,
): next is GlyphRunPrimitive {
  return (
    next.kind === "glyphRun" &&
    !next.rtl &&
    (/^(?:\u200D|\uFE0E|\uFE0F)+$/u.test(next.text) ||
      (previous.text.endsWith("\u200D") &&
        /^\p{Extended_Pictographic}[\uFE0E\uFE0F]?$/u.test(next.text)))
  )
}

function continues(
  previous: GlyphRunPrimitive,
  next: GlyphRunPrimitive,
): boolean {
  return (
    previous.docEnd !== undefined &&
    previous.docEnd === next.docStart &&
    previous.glyphs[0]?.y === next.glyphs[0]?.y &&
    (joins(previous, next) || styleSignature(previous) === styleSignature(next))
  )
}

function styleSignature(run: GlyphRunPrimitive): string {
  return JSON.stringify({
    ...run,
    text: undefined,
    glyphs: undefined,
    docStart: undefined,
    docEnd: undefined,
    logicalOrder: undefined,
  })
}

function shifted(glyphs: GlyphRunPrimitive["glyphs"], before: string) {
  const offset = new TextEncoder().encode(before).length
  return glyphs.map((glyph) => ({ ...glyph, cluster: glyph.cluster + offset }))
}

function fitted(
  run: GlyphRunPrimitive,
  measure: OffscreenCanvasRenderingContext2D,
): GlyphRunPrimitive {
  const first = run.glyphs[0]
  const last = run.glyphs[run.glyphs.length - 1]
  if (!first || !last) return run

  const room = last.x + (last.advance ?? 0) - first.x
  const font = run.fallbackFont ?? `${String(run.size)}px sans-serif`
  measure.font = font
  const width = measure.measureText(run.text).width
  if (width <= room || room <= 0) return run

  return {
    ...run,
    fallbackFont: font.replace(
      /(\d+(?:\.\d+)?)px/u,
      (_, size) => `${String((Number(size) * room) / width)}px`,
    ),
  }
}
