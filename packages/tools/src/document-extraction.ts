import fs from "fs"
import JSZip from "jszip"
import path from "path"
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs"
import * as XLSX from "xlsx"
import { Schema } from "effect"

export type DocumentKind =
  | "text"
  | "markdown"
  | "code"
  | "pdf"
  | "docx"
  | "pptx"
  | "xlsx"
  | "xls"

export type DocumentUnitKind = "line" | "page" | "paragraph" | "slide" | "sheet"

const DocumentMetadataSchema = Schema.Record(Schema.String, Schema.Unknown)
type DocumentMetadata = Schema.Schema.Type<typeof DocumentMetadataSchema>

export type ExtractedDocumentUnit = {
  index: number
  label: string
  text: string
  meta?: DocumentMetadata
}

export type ExtractedDocument = {
  kind: DocumentKind
  unitKind: DocumentUnitKind
  fullText: string
  units: ExtractedDocumentUnit[]
  meta: DocumentMetadata
}

const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx", ".markdown"])
const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".yaml",
  ".yml",
  ".html",
  ".css",
  ".scss",
  ".py",
  ".rb",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".swift",
  ".sh",
  ".sql",
  ".toml",
  ".xml",
])
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".text",
  ".csv",
  ".log",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
])
const KNOWN_BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".svg",
  ".zip",
  ".tar",
  ".gz",
  ".7z",
  ".mp3",
  ".wav",
  ".mp4",
  ".mov",
  ".avi",
  ".exe",
  ".bin",
  ".dll",
])

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x9;/g, "\t")
    .replace(/&#xA;/g, "\n")
    .replace(/&#(\d+);/g, (_match, digits: string) =>
      String.fromCodePoint(Number.parseInt(digits, 10)),
    )
    .replace(/&#x([0-9a-f]+);/gi, (_match, digits: string) =>
      String.fromCodePoint(Number.parseInt(digits, 16)),
    )
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

function trimTrailingEmptyLines(lines: string[]): string[] {
  const trimmed = [...lines]
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === "") {
    trimmed.pop()
  }
  return trimmed
}

function isLikelyTextBuffer(buffer: Buffer): boolean {
  if (buffer.length === 0) return true
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096))
  let nonPrintableCount = 0
  for (const byte of sample) {
    if (byte === 0) return false
    if (byte < 9 || (byte > 13 && byte < 32)) {
      nonPrintableCount += 1
    }
  }
  return nonPrintableCount / sample.length <= 0.3
}

function extractDocxInlineText(xml: string): string {
  const parts: string[] = []
  const pattern =
    /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>/g

  for (const match of xml.matchAll(pattern)) {
    if (typeof match[1] === "string") {
      parts.push(decodeXmlEntities(match[1]))
      continue
    }
    if (match[0].startsWith("<w:tab")) {
      parts.push("\t")
      continue
    }
    parts.push("\n")
  }

  return parts.join("").trim()
}

function extractDocxParagraphBlockText(blockXml: string): string {
  return extractDocxInlineText(blockXml)
}

function extractDocxTableText(tableXml: string): string {
  const rows = Array.from(tableXml.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g))
    .map((rowMatch) => {
      const cells = Array.from(rowMatch[0].matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/g))
        .map((cellMatch) => {
          const cellBlocks = extractDocxBlockUnits(cellMatch[0]).map((unit) =>
            unit.text.replace(/\n+/g, " ").trim(),
          )
          return cellBlocks.filter(Boolean).join(" ")
        })
        .filter(Boolean)
      return cells.join(" | ").trim()
    })
    .filter(Boolean)

  if (rows.length === 0) return ""
  return ["[Table]", ...rows, "[/Table]"].join("\n")
}

function extractDocxBlockUnits(xml: string): ExtractedDocumentUnit[] {
  const bodyMatch = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/)
  const bodyXml = bodyMatch?.[1] || xml
  const blockMatches =
    bodyXml.match(/<w:p\b[\s\S]*?<\/w:p>|<w:tbl\b[\s\S]*?<\/w:tbl>/g) || []

  const units = blockMatches
    .map((blockXml) =>
      blockXml.startsWith("<w:tbl")
        ? extractDocxTableText(blockXml)
        : extractDocxParagraphBlockText(blockXml),
    )
    .map((text) => text.trim())
    .filter(Boolean)

  return units.map((text, index) => ({
    index: index + 1,
    label: `Paragraph ${index + 1}`,
    text,
  }))
}

async function loadZipDocument(filePath: string): Promise<JSZip> {
  const data = await fs.promises.readFile(filePath)
  return JSZip.loadAsync(data)
}

async function extractTextDocument(
  filePath: string,
  kind: "text" | "markdown" | "code",
): Promise<ExtractedDocument> {
  const rawText = await fs.promises.readFile(filePath, "utf8")
  const lines = trimTrailingEmptyLines(rawText.split(/\r?\n/))
  const units = lines.map((line, index) => ({
    index: index + 1,
    label: `Line ${index + 1}`,
    text: line,
  }))

  return {
    kind,
    unitKind: "line",
    fullText: rawText,
    units,
    meta: {
      lineCount: units.length,
    },
  }
}

async function extractPdfDocument(
  filePath: string,
): Promise<ExtractedDocument> {
  const data = new Uint8Array(await fs.promises.readFile(filePath))
  const source = { data, disableWorker: true }
  const loadingRoot = getDocument(source)
  const pdf = await loadingRoot.promise
  const units: ExtractedDocumentUnit[] = []

  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const textContent = await page.getTextContent()
      const text = normalizeWhitespace(
        textContent.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" "),
      )
      units.push({
        index: pageNumber,
        label: `Page ${pageNumber}`,
        text,
      })
    }
  } finally {
    await loadingRoot.destroy()
  }

  return {
    kind: "pdf",
    unitKind: "page",
    fullText: units
      .map((unit) => unit.text)
      .join("\n\n")
      .trim(),
    units,
    meta: {
      pageCount: pdf.numPages,
    },
  }
}

async function extractDocxDocument(
  filePath: string,
): Promise<ExtractedDocument> {
  const zip = await loadZipDocument(filePath)
  const documentXml = await zip.file("word/document.xml")?.async("text")

  if (!documentXml) {
    throw new Error(
      `Archive entry "word/document.xml" not found in ${filePath}`,
    )
  }

  const units = extractDocxBlockUnits(documentXml)

  return {
    kind: "docx",
    unitKind: "paragraph",
    fullText: units
      .map((unit) => unit.text)
      .join("\n\n")
      .trim(),
    units,
    meta: {
      paragraphCount: units.length,
    },
  }
}

function extractPptxText(xml: string): string {
  return Array.from(xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g))
    .map((match) => decodeXmlEntities(match[1] || ""))
    .filter((value) => value.trim())
    .join("\n")
    .trim()
}

function sortArchiveEntriesByTrailingNumber(
  entries: string[],
  suffix: string,
): string[] {
  return [...entries].sort((left, right) => {
    const leftNumber = Number.parseInt(
      left.match(new RegExp(`${suffix}(\\d+)\\.xml$`))?.[1] || "0",
      10,
    )
    const rightNumber = Number.parseInt(
      right.match(new RegExp(`${suffix}(\\d+)\\.xml$`))?.[1] || "0",
      10,
    )
    return leftNumber - rightNumber
  })
}

async function extractPptxDocument(
  filePath: string,
): Promise<ExtractedDocument> {
  const zip = await loadZipDocument(filePath)
  const slideEntries = sortArchiveEntriesByTrailingNumber(
    Object.keys(zip.files).filter((name) =>
      /ppt\/slides\/slide\d+\.xml$/.test(name),
    ),
    "slide",
  )
  const noteEntries = sortArchiveEntriesByTrailingNumber(
    Object.keys(zip.files).filter((name) =>
      /ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name),
    ),
    "notesSlide",
  )

  const notesBySlide = new Map<number, string>()
  for (const noteEntry of noteEntries) {
    const noteXml = await zip.file(noteEntry)?.async("text")
    if (!noteXml) continue
    const noteNumber = Number.parseInt(
      noteEntry.match(/notesSlide(\d+)\.xml$/)?.[1] || "0",
      10,
    )
    if (!noteNumber) continue
    notesBySlide.set(noteNumber, extractPptxText(noteXml))
  }

  const units: ExtractedDocumentUnit[] = []
  for (const [index, slideEntry] of slideEntries.entries()) {
    const slideXml = await zip.file(slideEntry)?.async("text")
    if (!slideXml) continue
    const slideText = extractPptxText(slideXml)
    const notesText = notesBySlide.get(index + 1)
    const combined = [slideText, notesText && `[Notes]\n${notesText}`]
      .filter(Boolean)
      .join("\n\n")
      .trim()
    units.push({
      index: index + 1,
      label: `Slide ${index + 1}`,
      text: combined,
    })
  }

  return {
    kind: "pptx",
    unitKind: "slide",
    fullText: units
      .map((unit) => unit.text)
      .join("\n\n")
      .trim(),
    units,
    meta: {
      slideCount: units.length,
    },
  }
}

function extractWorkbookDocument(
  filePath: string,
  kind: "xlsx" | "xls",
): ExtractedDocument {
  const workbook = XLSX.readFile(filePath, {
    cellDates: true,
  })

  const units = workbook.SheetNames.map((sheetName, index) => {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) {
      return {
        index: index + 1,
        label: `Sheet ${index + 1}: ${sheetName}`,
        text: "",
        meta: {
          sheetName,
        },
      }
    }
    const rows = XLSX.utils.sheet_to_json<
      (string | number | boolean | Date | null)[]
    >(sheet, {
      header: 1,
      blankrows: false,
      defval: null,
      raw: false,
    })
    const text = rows
      .map((row) =>
        row
          .map((value) =>
            value === null || value === undefined ? "" : String(value),
          )
          .join("\t")
          .trimEnd(),
      )
      .filter(Boolean)
      .join("\n")
      .trim()

    return {
      index: index + 1,
      label: `Sheet ${index + 1}: ${sheetName}`,
      text,
      meta: {
        sheetName,
      },
    }
  })

  return {
    kind,
    unitKind: "sheet",
    fullText: units
      .map((unit) => unit.text)
      .join("\n\n")
      .trim(),
    units,
    meta: {
      sheetCount: units.length,
      sheetNames: workbook.SheetNames,
    },
  }
}

function resolveTextDocumentKind(
  filePath: string,
): "text" | "markdown" | "code" {
  const extension = path.extname(filePath).toLowerCase()
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown"
  if (CODE_EXTENSIONS.has(extension)) return "code"
  return "text"
}

export async function extractDocument(
  filePath: string,
): Promise<ExtractedDocument> {
  const extension = path.extname(filePath).toLowerCase()

  if (extension === ".pdf") {
    return extractPdfDocument(filePath)
  }
  if (extension === ".docx") {
    return extractDocxDocument(filePath)
  }
  if (extension === ".pptx") {
    return extractPptxDocument(filePath)
  }
  if (extension === ".xlsx") {
    return extractWorkbookDocument(filePath, "xlsx")
  }
  if (extension === ".xls") {
    return extractWorkbookDocument(filePath, "xls")
  }

  const buffer = await fs.promises.readFile(filePath)
  if (!isLikelyTextBuffer(buffer) || KNOWN_BINARY_EXTENSIONS.has(extension)) {
    throw new Error(
      `Unsupported document type for ${filePath}. Use a text, code, markdown, PDF, DOCX, PPTX, XLSX, or XLS file.`,
    )
  }

  if (
    extension === "" ||
    TEXT_EXTENSIONS.has(extension) ||
    MARKDOWN_EXTENSIONS.has(extension) ||
    CODE_EXTENSIONS.has(extension)
  ) {
    return extractTextDocument(filePath, resolveTextDocumentKind(filePath))
  }

  return extractTextDocument(filePath, "text")
}
