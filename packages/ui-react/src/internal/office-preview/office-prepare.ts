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
  readonly uncompressedSize: number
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
  let totalUncompressed = 0
  let cursor = cdOffset
  const cdEnd = cdOffset + cdSize

  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== CD_SIGNATURE) {
      throw new OfficePreviewError("office-invalid")
    }
    const flags = view.getUint16(cursor + 8, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength
    if (recordEnd > cdEnd) throw new OfficePreviewError("office-invalid")

    if (uncompressedSize === ZIP64_SENTINEL_32) {
      throw new OfficePreviewError("office-too-large-expanded")
    }
    totalUncompressed += uncompressedSize
    const name = decoder.decode(new Uint8Array(bytes, cursor + 46, nameLength))
    entries.push({
      name,
      uncompressedSize,
      encrypted: (flags & 1) !== 0,
    })
    cursor = recordEnd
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
  if (totalUncompressed > maxExpanded) {
    throw new OfficePreviewError("office-too-large-expanded")
  }
  if (
    kind === "xlsx" &&
    totalUncompressed > Math.max(bytes.byteLength * 200, 8 * 1024 * 1024)
  ) {
    throw new OfficePreviewError("office-too-large-expanded")
  }
  if (entries.some((entry) => entry.encrypted)) {
    throw new OfficePreviewError("encryption-unsupported")
  }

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
