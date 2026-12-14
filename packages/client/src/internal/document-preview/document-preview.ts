import { Effect, Option, Schema } from "effect"
import { attachedBlobOf } from "#internal/attachment-blobs"

export const DocumentSourceSchema = Schema.Struct({
  src: Schema.NonEmptyString,
  mediaType: Schema.optional(Schema.String),
})
export type DocumentSource = typeof DocumentSourceSchema.Type
const DOCUMENT_PREVIEW_MAX_BYTES = 512 * 1024
export const PDF_PREVIEW_MAX_BYTES = 16 * 1024 * 1024
export const OFFICE_PREVIEW_MAX_BYTES = 50 * 1024 * 1024

export type OfficeDocumentKind = "docx" | "xlsx" | "pptx"

const officeMediaTypes = new Map<string, OfficeDocumentKind>([
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "docx",
  ],
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
    "docx",
  ],
  ["application/vnd.ms-word.document.macroenabled.12", "docx"],
  ["application/vnd.ms-word.template.macroenabled.12", "docx"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.template",
    "xlsx",
  ],
  ["application/vnd.ms-excel.sheet.macroenabled.12", "xlsx"],
  ["application/vnd.ms-excel.template.macroenabled.12", "xlsx"],
  [
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "pptx",
  ],
  [
    "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
    "pptx",
  ],
  [
    "application/vnd.openxmlformats-officedocument.presentationml.template",
    "pptx",
  ],
  ["application/vnd.ms-powerpoint.presentation.macroenabled.12", "pptx"],
  ["application/vnd.ms-powerpoint.slideshow.macroenabled.12", "pptx"],
  ["application/vnd.ms-powerpoint.template.macroenabled.12", "pptx"],
])

const officeExtensions = new Map<string, OfficeDocumentKind>([
  ["docx", "docx"],
  ["dotx", "docx"],
  ["docm", "docx"],
  ["dotm", "docx"],
  ["xlsx", "xlsx"],
  ["xltx", "xlsx"],
  ["xlsm", "xlsx"],
  ["xltm", "xlsx"],
  ["pptx", "pptx"],
  ["ppsx", "pptx"],
  ["potx", "pptx"],
  ["pptm", "pptx"],
  ["ppsm", "pptx"],
  ["potm", "pptx"],
])

export function officeDocumentKind(
  name: string,
  mediaType?: string,
): OfficeDocumentKind | undefined {
  const type = mediaType?.split(";")[0]?.trim().toLowerCase() ?? ""
  const byMedia = officeMediaTypes.get(type)
  if (byMedia !== undefined) return byMedia
  if (
    type !== "" &&
    type !== "application/octet-stream" &&
    type !== "application/zip" &&
    type !== "application/x-zip-compressed"
  ) {
    return undefined
  }
  const dot = name.lastIndexOf(".")
  if (dot <= 0) return undefined
  return officeExtensions.get(name.slice(dot + 1).toLowerCase())
}

const textExtensions = new Set([
  "txt",
  "md",
  "markdown",
  "mdx",
  "go",
  "rs",
  "py",
  "js",
  "jsx",
  "ts",
  "tsx",
  "json",
  "jsonl",
  "yaml",
  "yml",
  "toml",
  "xml",
  "html",
  "css",
  "scss",
  "sql",
  "sh",
  "bash",
  "zsh",
  "c",
  "h",
  "cpp",
  "hpp",
  "java",
  "kt",
  "swift",
  "rb",
  "php",
  "lua",
  "r",
  "csv",
  "tsv",
  "log",
  "ini",
  "cfg",
  "conf",
  "env",
  "gitignore",
  "dockerfile",
  "makefile",
  "tex",
  "diff",
  "patch",
  "svelte",
  "vue",
])

export function canPreviewDocument(name: string, mediaType?: string) {
  const type = mediaType?.split(";")[0]?.toLowerCase()
  return (
    type?.startsWith("text/") === true ||
    ["application/json", "application/xml", "application/javascript"].includes(
      type ?? "",
    ) ||
    textExtensions.has(name.split(".").at(-1)?.toLowerCase() ?? "")
  )
}

export function isDiffDocument(name: string, mediaType?: string) {
  const type = mediaType?.split(";")[0]?.trim().toLowerCase()
  return (
    type === "text/x-diff" ||
    type === "text/x-patch" ||
    /\.(diff|patch)$/iu.test(name)
  )
}

const archiveName = /\.(zip|tgz|tar|gz|bz2|tbz2?|xz|txz|zst|7z|rar)$/iu
const archiveMediaTypes = new Set([
  "application/zip",
  "application/gzip",
  "application/x-gzip",
  "application/x-tar",
  "application/x-gtar",
  "application/x-compressed-tar",
  "application/x-bzip2",
  "application/x-xz",
  "application/zstd",
  "application/x-7z-compressed",
  "application/vnd.rar",
  "application/x-rar-compressed",
])

/**
 * The word a file's card and description give for its type, such as "Diff",
 * "JSON", "Log" or "Archive". A file sent with no useful media type
 * (application/octet-stream) is named from its extension instead.
 */
export function fileTypeLabel(name: string, mediaType?: string): string {
  const type = mediaType?.split(";")[0]?.trim().toLowerCase() ?? ""
  if (isPdfDocument(name, type)) return "PDF"
  const office = officeDocumentKind(name, type)
  if (office !== undefined) return office.toUpperCase()
  if (isDiffDocument(name, type)) return "Diff"
  if (/\.md$/iu.test(name)) return "Markdown"
  if (/\.log$/iu.test(name)) return "Log"
  if (archiveName.test(name) || archiveMediaTypes.has(type)) return "Archive"
  const subtype = type.split("/")[1] ?? ""
  if (subtype !== "" && subtype !== "octet-stream") return subtype.toUpperCase()
  const dot = name.lastIndexOf(".")
  const extension = dot > 0 ? name.slice(dot + 1) : ""
  return extension.length > 0 && extension.length <= 5
    ? extension.toUpperCase()
    : "File"
}

export function isPdfDocument(name: string, mediaType?: string) {
  const type = mediaType?.split(";")[0]?.trim().toLowerCase()
  return (
    type === "application/pdf" ||
    ((!type || type === "application/octet-stream") && /\.pdf$/iu.test(name))
  )
}

export function validatePdfDocument(bytes: Uint8Array) {
  return Effect.try({
    try: () => {
      if (bytes.byteLength > PDF_PREVIEW_MAX_BYTES)
        throw new Error(
          "This PDF is too large to preview. Download or share it to open the full document.",
        )
      if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-")
        throw new Error(
          "This file could not be opened as a PDF. Download or share it to open in another app.",
        )
      return bytes
    },
    catch: (error) =>
      error instanceof Error
        ? error
        : new Error("The PDF could not be opened."),
  })
}

export function decodeDocumentText(bytes: Uint8Array) {
  return Effect.try({
    try: () => {
      if (bytes.byteLength > DOCUMENT_PREVIEW_MAX_BYTES)
        throw new Error(
          "This file is too large to preview. Download it to read the full document.",
        )
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      if (/[\u0000-\u0008\u000e-\u001f]/u.test(text))
        throw new Error(
          "This file contains binary data and cannot be previewed as text.",
        )
      return text.replace(/\r\n?/gu, "\n")
    },
    catch: (error) =>
      error instanceof Error
        ? error
        : new Error("This document could not be read."),
  })
}

function readDocumentBytes(source: DocumentSource, maximumBytes: number) {
  return Effect.tryPromise({
    try: async (signal) => {
      const url = new URL(source.src)
      if (url.protocol === "data:") {
        const comma = source.src.indexOf(",")
        if (comma < 0 || source.src.length > maximumBytes * 4)
          throw new Error("This document is too large or could not be read.")
        const data = source.src.slice(comma + 1)
        return source.src.slice(0, comma).endsWith(";base64")
          ? Uint8Array.from(atob(data), (value) => value.charCodeAt(0))
          : new TextEncoder().encode(decodeURIComponent(data))
      }
      if (!["https:", "http:", "blob:"].includes(url.protocol))
        throw new Error("This document source is unavailable.")
      const local = attachedBlobOf(source.src)
      const response = Option.isSome(local)
        ? new Response(local.value)
        : await fetch(source.src, { signal })
      if (!response.ok)
        throw new Error("The document could not be loaded. Try again.")
      if (Number(response.headers.get("content-length")) > maximumBytes)
        throw new Error(
          "This file is too large to preview. Download it to read the full document.",
        )
      const reader = response.body?.getReader?.()
      if (!reader) return new Uint8Array(await response.arrayBuffer())
      const chunks: Uint8Array[] = []
      let size = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > maximumBytes)
            throw new Error(
              "This file is too large to preview. Download it to read the full document.",
            )
          chunks.push(value)
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
      const result = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        result.set(chunk, offset)
        offset += chunk.byteLength
      }
      return result
    },
    catch: (error) =>
      error instanceof Error
        ? error
        : new Error("The document could not be loaded."),
  }).pipe(Effect.timeout("15 seconds"))
}

export function readDocumentSource(source: DocumentSource) {
  return readDocumentBytes(source, DOCUMENT_PREVIEW_MAX_BYTES).pipe(
    Effect.flatMap(decodeDocumentText),
  )
}

export function readPdfDocument(source: DocumentSource) {
  return readDocumentBytes(source, PDF_PREVIEW_MAX_BYTES).pipe(
    Effect.flatMap(validatePdfDocument),
  )
}

export function readOfficeDocument(source: DocumentSource) {
  return readDocumentBytes(source, OFFICE_PREVIEW_MAX_BYTES)
}
