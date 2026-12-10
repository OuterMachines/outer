// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import {
  buildResidentRegionLayoutRequest,
  getLayoutKernelInputs,
  workerLayoutComputation,
} from "@betteroffice/docx/editor"
import { createRustMeasureSource } from "@betteroffice/docx/layout"
import {
  applyFrameDelta,
  decodeFrameDelta,
  encodeDisplayListFrameExtras,
  GlyphCache,
  rasterizeDisplayPageToBackBuffer,
  type DisplayPage,
  type RetainedFrame,
} from "@betteroffice/docx/layout/render"
import {
  createYrsPositionProjection,
  createYrsSession,
  type YrsPositionProjection,
} from "@betteroffice/docx/yrs"
import { Schema } from "effect"
import { loadFace, sheetFace, wordFonts } from "#internal/office-preview/fonts"
import { OfficePreviewError } from "#internal/office-preview/office-errors"
import {
  maxImageSide,
  type VectorBitmap,
} from "#internal/office-preview/vector-pictures"
import { withWholeMissingGlyphs } from "#internal/office-preview/word-glyphs"
import { createBitmapImageResolver } from "#internal/office-preview/word-images"
import {
  layerFont,
  type WordPageSize,
  type WordSpan,
} from "#internal/office-preview/word-protocol"
import {
  pageText,
  positionTarget,
  type TextMeasure,
} from "#internal/office-preview/word-text"

const isBundledWordScript = Schema.is(
  Schema.Literals(["cjk-sc", "cjk-tc", "cjk-jp", "cjk-kr", "arabic", "hebrew"]),
)

const FontRequirements = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      key: Schema.String,
      family: Schema.String,
      bold: Schema.Boolean,
      italic: Schema.Boolean,
      scripts: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
)

const decodeFontRequirements = Schema.decodeUnknownSync(FontRequirements)

const decodeLayoutReply = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ provisional: Schema.optional(Schema.Boolean) }),
  ),
)

const firstPages = 3
const stepBudget = 24
const keptAround = 10

type Lazy<T> = { value: T | undefined }

export async function openWordDocument(
  bytes: Uint8Array,
  fonts: FontFaceSet | undefined,
) {
  const session = await createYrsSession()
  const document = session.openDocx(bytes, true, { mediaTokens: true }).document
  const settings = document.package.settings

  const measure = createRustMeasureSource({
    engine: {
      registerFont: (font) => session.registerFont(font),
      registerSubstituteFont: (id, family) =>
        session.registerSubstituteFont(id, family),
      clearFonts: () => session.clearFonts(),
    },
    bundled: wordFonts(),
  })

  measure.setCompat(settings?.compatibilityFlags)

  const request = buildResidentRegionLayoutRequest(document, 0, {
    themeColors: Object.fromEntries(
      Object.entries(document.package.theme?.colorScheme ?? {}).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    defaultTabStopTwips: settings?.defaultTabStop ?? null,
    numericIds: {},
    mediaTokens: true,
  })

  const requirements = decodeFontRequirements(
    session.layoutFontRequirementsJson(JSON.stringify(request)),
  ).map(({ scripts, ...requirement }) =>
    scripts === undefined
      ? requirement
      : { ...requirement, scripts: scripts.filter(isBundledWordScript) },
  )

  await Promise.all([
    measure.prepareFontRequirements(requirements),
    fonts ? addCanvasFaces(fonts, requirements) : undefined,
  ])

  const measurement = measure.measurementConfigForRequirements(requirements)
  if (!measurement) {
    throw new OfficePreviewError(
      "parse-failed",
      "Could not prepare fonts for this Word document.",
    )
  }

  const input = JSON.stringify({ ...request, measurement })
  const resolvedCommentIds = (document.package.document.comments ?? [])
    .filter(
      (comment) =>
        (comment.done || comment.status === "resolved") &&
        comment.parentId === undefined,
    )
    .map((comment) => comment.id)

  const display = (previous: RetainedFrame | null, reply: string) => {
    const layout = workerLayoutComputation(reply).layout
    session.setDisplayWindow(0, firstPages)
    const headersFooters = getLayoutKernelInputs(layout)?.headersFooters
    const extras = encodeDisplayListFrameExtras({
      measured: [],
      options: {},
      layout,
      fontChains: measurement.fontChains,
      headersFooters,
      resolvedCommentIds,
    })
    return applyFrameDelta(
      previous,
      decodeFrameDelta(
        session.buildDisplayListFrame(extras, previous?.frameEpoch ?? 0),
      ),
    )
  }

  const prefix = session.layoutDocumentWithRegionsPrefixRetainedJson(
    input,
    firstPages,
  )
  const retained = { frame: display(null, prefix) }

  if (retained.frame.displayList.pages.length === 0) {
    throw new OfficePreviewError(
      "parse-failed",
      "This Word document has no pages to preview.",
    )
  }

  const layout = {
    loading: decodeLayoutReply(prefix).provisional ?? false,
    begun: false,
    cost: 3,
  }

  const built = (index: number) => {
    const page = retained.frame.displayList.pages[index]
    if (!page?.unbuilt) return page
    retained.frame = applyFrameDelta(
      retained.frame,
      decodeFrameDelta(
        session.buildDisplayPagesFrame([index], retained.frame.frameEpoch),
      ),
    )
    return retained.frame.displayList.pages[index]
  }

  const release = (paintedIndex: number) => {
    if (layout.loading) return
    const far = retained.frame.displayList.pages.flatMap((page, index) =>
      !page.unbuilt && Math.abs(paintedIndex - index) > keptAround
        ? [index]
        : [],
    )
    if (far.length === 0) return
    const frame = session.releaseDisplayPagesFrame(
      far,
      retained.frame.frameEpoch,
    )
    if (frame) {
      retained.frame = applyFrameDelta(retained.frame, decodeFrameDelta(frame))
    }
  }

  const complete = (reply: string) => {
    const before = retained.frame.displayList.pages
    retained.frame = display(retained.frame, reply)
    layout.loading = false
    const pages = retained.frame.displayList.pages
    return {
      done: true as const,
      pages: pages.map(pageSize),
      kept: pages.map((page, index) => {
        const was = before[index]
        return was === page || (Boolean(was?.unbuilt) && Boolean(page.unbuilt))
      }),
    }
  }

  const glyphCache = new GlyphCache({
    provider: (font, glyph) => {
      if (glyph === 0) throw new Error("No bundled face has this glyph")
      return session.outlineGlyphJson(font, glyph)
    },
  })
  const images = createBitmapImageResolver((token) =>
    session.mediaSource(token),
  )
  const surface = new OffscreenCanvas(1, 1)
  const fitting = new OffscreenCanvas(1, 1).getContext("2d")
  const painted = new WeakMap<DisplayPage, DisplayPage>()
  const textMeasure = layerMeasure()
  const texts = new WeakMap<DisplayPage, ReadonlyArray<WordSpan>>()
  const projection: Lazy<YrsPositionProjection | null> = { value: undefined }

  return {
    pages: () => retained.frame.displayList.pages,
    loading: () => layout.loading,
    built,
    step: () => {
      if (!layout.loading) {
        const pages = retained.frame.displayList.pages
        return {
          done: true as const,
          pages: pages.map(pageSize),
          kept: pages.map(() => true),
        }
      }
      if (!layout.begun) {
        layout.begun = true
        const begun = session.beginRegionLayout(input)
        return begun.layoutJson === undefined
          ? { done: false as const }
          : complete(begun.layoutJson)
      }
      const blocks = Math.min(
        8192,
        Math.max(1, Math.round(stepBudget / layout.cost)),
      )
      const started = performance.now()
      const progress = session.resumeRegionLayout(blocks)
      layout.cost =
        layout.cost * 0.7 + ((performance.now() - started) / blocks) * 0.3
      return progress.layoutJson === undefined
        ? { done: false as const }
        : complete(progress.layoutJson)
    },
    paint: async (
      index: number,
      scale: number,
      ratio: number,
      signal: AbortSignal,
    ) => {
      if (signal.aborted) return undefined
      release(index)
      const page = built(index)
      if (!page) return undefined

      const paintable =
        painted.get(page) ??
        (fitting ? withWholeMissingGlyphs(page, fitting) : page)
      painted.set(page, paintable)

      const context = surface.getContext("2d")
      const width = Math.ceil(page.width * ratio * scale)
      const height = Math.ceil(page.height * ratio * scale)
      if (surface.width !== width) surface.width = width
      if (surface.height !== height) surface.height = height
      if (context) context.imageSmoothingQuality = "medium"

      await rasterizeDisplayPageToBackBuffer(
        surface,
        paintable,
        { glyphCache, resolveImage: images.resolve },
        ratio,
        scale,
      )

      const vectors = images.vectors(pictureSizes(paintable, ratio * scale))
      images.trim()
      if (signal.aborted) return undefined
      return { bitmap: surface.transferToImageBitmap(), vectors }
    },
    vectors: (bitmaps: ReadonlyArray<VectorBitmap>) => images.provide(bitmaps),
    text: (index: number) => {
      const page = built(index)
      if (!page || !textMeasure) return []
      const cached = texts.get(page)
      if (cached) return cached
      const spans = pageText(page, textMeasure)
      texts.set(page, spans)
      return spans
    },
    target: (name: string) => {
      projection.value ??= createYrsPositionProjection(session, "body")
      const position = projection.value?.bookmarkPosition(name) ?? undefined
      if (position !== undefined) {
        return positionTarget(retained.frame.displayList.pages, position, built)
      }
      return name === "_top" ? { index: 0, y: 0 } : undefined
    },
  }
}

async function addCanvasFaces(
  fonts: FontFaceSet,
  requirements: ReadonlyArray<{
    readonly family: string
    readonly bold: boolean
    readonly italic: boolean
  }>,
) {
  const faces = new Map<string, Promise<FontFace>>()
  for (const { family, bold, italic } of requirements) {
    const face = sheetFace(family, bold, italic)
    if (!face || face.script?.startsWith("cjk-")) continue
    const key = `${family}\u0000${String(face.weight)}\u0000${face.style}`
    if (faces.has(key)) continue
    faces.set(
      key,
      loadFace(face).then((source) =>
        new FontFace(family, source, {
          weight: face.weight === 700 ? "700" : "400",
          style: face.style === "italic" ? "italic" : "normal",
        }).load(),
      ),
    )
  }
  await Promise.all(
    [...faces.values()].map((face) =>
      face.then((loaded) => void fonts.add(loaded)).catch(() => undefined),
    ),
  )
}

function pictureSizes(page: DisplayPage, density: number) {
  const sizes = new Map<string, { width: number; height: number }>()
  const primitives = [
    ...page.primitives,
    ...(page.header?.primitives ?? []),
    ...(page.footer?.primitives ?? []),
    ...(page.noteAreas ?? []).flatMap((area) => area.primitives ?? []),
  ]
  for (const primitive of primitives) {
    if (primitive.kind !== "image") continue
    const width = (primitive.contentFrame?.w ?? primitive.w) * density
    const height = (primitive.contentFrame?.h ?? primitive.h) * density
    const shrink = Math.min(1, maxImageSide / Math.max(width, height))
    const previous = sizes.get(primitive.relId)
    sizes.set(primitive.relId, {
      width: Math.max(previous?.width ?? 1, Math.round(width * shrink)),
      height: Math.max(previous?.height ?? 1, Math.round(height * shrink)),
    })
  }
  return sizes
}

export function pageSize(page: DisplayPage): WordPageSize {
  return {
    width: page.width,
    height: page.height,
    background: page.background,
  }
}

function layerMeasure(): TextMeasure | undefined {
  const context = new OffscreenCanvas(1, 1).getContext("2d")
  if (!context) return undefined
  const size = 100
  context.font = `${String(size)}px ${layerFont}`
  const metrics = context.measureText("Hg")
  return {
    width: (text) => context.measureText(text).width / size,
    ascent: metrics.fontBoundingBoxAscent / size,
    descent: metrics.fontBoundingBoxDescent / size,
  }
}
