import JSZip from "jszip"
import { SaxesParser } from "saxes"
import { OfficePreviewError } from "#internal/office-preview/office-errors"
import {
  OFFICE_PREVIEW_MAX_ENTRIES,
  OFFICE_PREVIEW_MAX_EXPANDED_BYTES,
  OFFICE_PREVIEW_MAX_SPREADSHEET_EXPANDED_BYTES,
  type OfficeDocumentKind,
  type WorkbookView,
} from "#internal/office-preview/office-protocol"
import { columnDigitWidth } from "#internal/office-preview/sheet-sizing"

type ZipEntryInfo = {
  readonly name: string
  readonly method: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly dataOffset: number
  readonly encrypted: boolean
}

const EOCD_SIGNATURE = 0x06054b50
const CD_SIGNATURE = 0x02014b50
const ZIP64_SENTINEL_16 = 0xffff
const ZIP64_SENTINEL_32 = 0xffffffff

type ZipDirectorySummary = {
  readonly entries: ReadonlyArray<ZipEntryInfo>
  readonly totalUncompressed: number
}

/**
 * Inspects a ZIP archive's Central Directory before inflating anything so zip bombs,
 * excessive entry counts, or encrypted ZIP containers are caught immediately.
 */
function inspectZipCentralDirectory(bytes: ArrayBuffer): ZipDirectorySummary {
  if (bytes.byteLength < 22) throw new OfficePreviewError("office-invalid")
  const view = new DataView(bytes)
  const minOffset = Math.max(0, bytes.byteLength - 65_557)
  let eocd = -1
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      const commentLength = view.getUint16(offset + 20, true)
      if (offset + 22 + commentLength === bytes.byteLength) {
        eocd = offset
        break
      }
    }
  }
  if (eocd < 0) throw new OfficePreviewError("office-not-open-xml")

  const entryCount = view.getUint16(eocd + 10, true)
  const cdSize = view.getUint32(eocd + 12, true)
  const cdOffset = view.getUint32(eocd + 16, true)

  if (
    entryCount === ZIP64_SENTINEL_16 ||
    cdSize === ZIP64_SENTINEL_32 ||
    cdOffset === ZIP64_SENTINEL_32
  ) {
    throw new OfficePreviewError("office-too-large-expanded")
  }
  if (entryCount > OFFICE_PREVIEW_MAX_ENTRIES) {
    throw new OfficePreviewError("office-too-many-entries")
  }
  if (cdOffset + cdSize > eocd) {
    throw new OfficePreviewError("office-invalid")
  }

  const decoder = new TextDecoder()
  const entries: Array<ZipEntryInfo> = []
  const ranges: Array<{ readonly start: number; readonly end: number }> = []
  let totalUncompressed = 0
  let cursor = cdOffset
  const cdEnd = cdOffset + cdSize

  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== CD_SIGNATURE) {
      throw new OfficePreviewError("office-invalid")
    }
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength
    if (recordEnd > cdEnd) throw new OfficePreviewError("office-invalid")

    if (
      compressedSize === ZIP64_SENTINEL_32 ||
      uncompressedSize === ZIP64_SENTINEL_32 ||
      localHeaderOffset === ZIP64_SENTINEL_32
    ) {
      throw new OfficePreviewError("office-too-large-expanded")
    }
    if (
      localHeaderOffset + 30 > cdOffset ||
      view.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      throw new OfficePreviewError("office-invalid")
    }
    const localNameLength = view.getUint16(localHeaderOffset + 26, true)
    const localExtraLength = view.getUint16(localHeaderOffset + 28, true)
    const dataOffset =
      localHeaderOffset + 30 + localNameLength + localExtraLength
    const localEnd = dataOffset + compressedSize
    if (localEnd > cdOffset) {
      throw new OfficePreviewError("office-invalid")
    }
    ranges.push({ start: localHeaderOffset, end: localEnd })
    totalUncompressed += uncompressedSize
    const name = decoder.decode(new Uint8Array(bytes, cursor + 46, nameLength))
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      dataOffset,
      encrypted: (flags & 1) !== 0,
    })
    cursor = recordEnd
  }

  if (cursor !== cdEnd) {
    throw new OfficePreviewError("office-invalid")
  }

  ranges.sort((left, right) => left.start - right.start)
  for (let index = 1; index < ranges.length; index += 1) {
    if (ranges[index - 1]!.end > ranges[index]!.start) {
      throw new OfficePreviewError("office-invalid")
    }
  }

  return { entries, totalUncompressed }
}

function xmlParser(): SaxesParser<{ readonly xmlns: true }> {
  const parser = new SaxesParser({ xmlns: true })
  parser.on("doctype", () => {
    throw new OfficePreviewError("office-xml-declarations")
  })
  return parser
}

function workbookColumnDigitWidth(xml: string): number {
  const fonts: Array<{ family?: string; points?: number }> = []
  let depth = 0
  let section = ""
  let fontId: number | undefined
  const parser = xmlParser()
  parser.on("opentag", (tag) => {
    depth += 1
    if (depth === 2) section = tag.local
    if (section === "fonts") {
      if (depth === 3 && tag.local === "font") fonts.push({})
      const font = fonts[fonts.length - 1]
      if (depth === 4 && font) {
        const value = tag.attributes.val?.value
        if (tag.local === "name" && value !== undefined) {
          font.family = value.replace(
            /_x([a-f0-9]{4})_/giu,
            (_match: string, code: string) =>
              String.fromCharCode(Number.parseInt(code, 16)),
          )
        }
        if (tag.local === "sz" && value !== undefined) {
          font.points = Number(value)
        }
      }
    }
    if (
      depth === 3 &&
      section === "cellXfs" &&
      tag.local === "xf" &&
      fontId === undefined
    ) {
      const apply = tag.attributes.applyFont?.value
      fontId =
        apply === undefined || ["1", "true", "on"].includes(apply)
          ? Number(tag.attributes.fontId?.value)
          : 0
    }
  })
  parser.on("closetag", () => {
    depth -= 1
  })
  parser.write(xml).close()
  const font = fonts[fontId ?? 0] ?? fonts[0]
  return columnDigitWidth(font?.family, font?.points)
}

async function verifyBoundedInflation(
  bytes: ArrayBuffer,
  entries: ReadonlyArray<ZipEntryInfo>,
  maxExpanded: number,
): Promise<void> {
  if (typeof DecompressionStream !== "function") return
  let actualExpanded = 0
  for (const entry of entries) {
    if (entry.method === 0) {
      actualExpanded += entry.compressedSize
      if (actualExpanded > maxExpanded) {
        throw new OfficePreviewError("office-too-large-expanded")
      }
      continue
    }
    if (entry.method !== 8) continue
    const slice = new Uint8Array(bytes, entry.dataOffset, entry.compressedSize)
    const stream = new Blob([slice])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"))
    const reader = stream.getReader()
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        actualExpanded += chunk.value.byteLength
        if (actualExpanded > maxExpanded) {
          await reader.cancel().catch(() => undefined)
          throw new OfficePreviewError("office-too-large-expanded")
        }
      }
    } catch (error) {
      if (error instanceof OfficePreviewError) throw error
      throw new OfficePreviewError("office-invalid")
    } finally {
      reader.releaseLock()
    }
  }
}

async function extractWorkbookView(archive: JSZip): Promise<WorkbookView> {
  let stylesPath = "xl/styles.xml"
  let themePath = "xl/theme/theme1.xml"
  const relsXml = await archive
    .file("xl/_rels/workbook.xml.rels")
    ?.async("string")
  if (relsXml) {
    try {
      const relationships = xmlParser()
      relationships.on("opentag", (tag) => {
        if (tag.local !== "Relationship") return
        const type = tag.attributes.Type?.value ?? ""
        const target = tag.attributes.Target?.value ?? ""
        const segments = target.startsWith("/") ? [] : ["xl"]
        for (const segment of target.split("/")) {
          if (segment === "..") segments.pop()
          else if (segment && segment !== ".") segments.push(segment)
        }
        const resolved = segments.join("/")
        if (type.endsWith("/styles")) stylesPath = resolved
        if (type.endsWith("/theme")) themePath = resolved
      })
      relationships.write(relsXml).close()
    } catch {
      // Fall back to default styles/theme part locations when rels are malformed.
    }
  }

  const theme = (await archive.file(themePath)?.async("string")) ?? ""
  const typeface = (font: string, fallback: string) =>
    new RegExp(
      `<(?:[\\w.-]+:)?${font}\\b[^>]*>\\s*<(?:[\\w.-]+:)?latin\\b[^>]*\\btypeface\\s*=\\s*["']([^"']+)["']`,
      "u",
    ).exec(theme)?.[1] ?? fallback
  const themeFonts = {
    major: typeface("majorFont", "Calibri Light"),
    minor: typeface("minorFont", "Calibri"),
  }

  let digitWidth = columnDigitWidth()
  const stylesXml = await archive.file(stylesPath)?.async("string")
  if (stylesXml) {
    try {
      digitWidth = workbookColumnDigitWidth(stylesXml)
    } catch {
      digitWidth = columnDigitWidth()
    }
  }

  return { digitWidth, themeFonts }
}

const ROOT_ENTRY_BY_KIND = {
  docx: "word/document.xml",
  xlsx: "xl/workbook.xml",
  pptx: "ppt/presentation.xml",
} as const satisfies Record<OfficeDocumentKind, string>

/**
 * Validates that `bytes` is a safe, bounded Open XML archive for `kind`, and
 * extracts spreadsheet theme/column metrics when opening an `.xlsx` workbook.
 */
export async function prepareOfficeArchive(
  bytes: ArrayBuffer,
  kind: OfficeDocumentKind,
): Promise<{
  readonly bytes: ArrayBuffer
  readonly view: WorkbookView | undefined
}> {
  const { entries, totalUncompressed } = inspectZipCentralDirectory(bytes)
  const maxExpanded =
    kind === "xlsx"
      ? OFFICE_PREVIEW_MAX_SPREADSHEET_EXPANDED_BYTES
      : OFFICE_PREVIEW_MAX_EXPANDED_BYTES
  const effectiveMaxExpanded =
    kind === "xlsx"
      ? Math.min(maxExpanded, Math.max(bytes.byteLength * 200, 8 * 1024 * 1024))
      : maxExpanded
  if (totalUncompressed > effectiveMaxExpanded) {
    throw new OfficePreviewError("office-too-large-expanded")
  }
  if (entries.some((entry) => entry.encrypted)) {
    throw new OfficePreviewError("encryption-unsupported")
  }
  await verifyBoundedInflation(bytes, entries, effectiveMaxExpanded)

  const rootEntry = ROOT_ENTRY_BY_KIND[kind]
  const hasRoot = entries.some(
    (entry) => entry.name.toLowerCase() === rootEntry.toLowerCase(),
  )
  if (!hasRoot) {
    throw new OfficePreviewError("office-not-open-xml")
  }

  if (kind !== "xlsx") {
    return { bytes, view: undefined }
  }

  const archive = await JSZip.loadAsync(bytes).catch(() => {
    throw new OfficePreviewError("office-invalid")
  })
  const view = await extractWorkbookView(archive)
  return { bytes, view }
}
