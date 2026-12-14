export type SupportedImageMime =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp"

export type BinaryFileDetection =
  | { readonly kind: "image"; readonly mimeType: SupportedImageMime }
  | { readonly kind: "binary"; readonly description: string }

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>) =>
  bytes.length >= prefix.length &&
  prefix.every((value, index) => bytes[index] === value)

function mimeEssence(mime: string): string {
  return mime.split(";", 1)[0]?.trim().toLowerCase() ?? ""
}

export function isPdfAttachment(mime: string): boolean {
  return mimeEssence(mime) === "application/pdf"
}

export function isMedia(mime: string): boolean {
  const essence = mimeEssence(mime)
  return essence.startsWith("image/") || essence === "application/pdf"
}

export function isImageAttachment(mime: string): boolean {
  const essence = mimeEssence(mime)
  return (
    essence.startsWith("image/") &&
    essence !== "image/svg+xml" &&
    essence !== "image/vnd.fastbidsheet"
  )
}

export function sniffSupportedImageMime(
  bytes: Uint8Array,
): SupportedImageMime | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png"
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff]) && bytes[3] !== 0xf7) {
    return "image/jpeg"
  }
  if (
    bytes.length >= 6 &&
    startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif"
  }
  if (
    bytes.length >= 12 &&
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])
  ) {
    return "image/webp"
  }
  return undefined
}

export function sniffAttachmentMime(
  bytes: Uint8Array,
  fallback: string,
): string {
  const supported = sniffSupportedImageMime(bytes)
  if (supported !== undefined) return supported
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg"
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif"
  if (startsWith(bytes, [0x42, 0x4d])) return "image/bmp"
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return "application/pdf"
  }

  return fallback
}

const KNOWN_BINARY_MAGICS: ReadonlyArray<{
  readonly offset?: number
  readonly bytes: ReadonlyArray<number>
  readonly description: string
}> = [
  { bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], description: "PDF document" },
  {
    offset: 4,
    bytes: [0x66, 0x74, 0x79, 0x70],
    description: "ISO BMFF media file",
  },
  {
    bytes: [0x1a, 0x45, 0xdf, 0xa3],
    description: "Matroska or WebM media file",
  },
  { bytes: [0x50, 0x4b, 0x03, 0x04], description: "ZIP archive" },
  { bytes: [0x50, 0x4b, 0x05, 0x06], description: "ZIP archive" },
  { bytes: [0x1f, 0x8b, 0x08], description: "GZIP archive" },
  { bytes: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], description: "XZ archive" },
  { bytes: [0x28, 0xb5, 0x2f, 0xfd], description: "Zstandard archive" },
  { bytes: [0x7f, 0x45, 0x4c, 0x46], description: "ELF executable" },
  { bytes: [0xfe, 0xed, 0xfa, 0xce], description: "Mach-O binary" },
  { bytes: [0xce, 0xfa, 0xed, 0xfe], description: "Mach-O binary" },
  { bytes: [0xfe, 0xed, 0xfa, 0xcf], description: "Mach-O binary" },
  { bytes: [0xcf, 0xfa, 0xed, 0xfe], description: "Mach-O binary" },
  { bytes: [0xca, 0xfe, 0xba, 0xbe], description: "Mach-O binary" },
  { bytes: [0xbe, 0xba, 0xfe, 0xca], description: "Mach-O binary" },
  { bytes: [0x00, 0x61, 0x73, 0x6d], description: "WebAssembly binary" },
  {
    bytes: [
      0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61,
      0x74, 0x20, 0x33, 0x00,
    ],
    description: "SQLite database",
  },
  { bytes: [0x49, 0x49, 0x2a, 0x00], description: "TIFF image" },
  { bytes: [0x4d, 0x4d, 0x00, 0x2a], description: "TIFF image" },
  { bytes: [0x00, 0x00, 0x01, 0x00], description: "ICO image" },
  { bytes: [0x4f, 0x67, 0x67, 0x53, 0x00], description: "Ogg media file" },
  { bytes: [0x66, 0x4c, 0x61, 0x43], description: "FLAC audio file" },
  {
    offset: 257,
    bytes: [0x75, 0x73, 0x74, 0x61, 0x72],
    description: "TAR archive",
  },
]

const ALLOWED_TEXT_CONTROLS = new Set([
  0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1b,
])

const BINARY_EXTENSION_DESCRIPTIONS = new Map<string, string>([
  [".png", "PNG image"],
  [".jpg", "JPEG image"],
  [".jpeg", "JPEG image"],
  [".gif", "GIF image"],
  [".webp", "WebP image"],
  [".bmp", "BMP image"],
  [".ico", "ICO image"],
  [".tiff", "TIFF image"],
  [".tif", "TIFF image"],
  [".avif", "AVIF image"],
  [".heic", "HEIC image"],
  [".pdf", "PDF document"],
  [".mp4", "MP4 video"],
  [".mov", "QuickTime video"],
  [".m4v", "MP4 video"],
  [".webm", "WebM video"],
  [".mkv", "Matroska video"],
  [".avi", "AVI video"],
  [".mp3", "MP3 audio"],
  [".wav", "WAV audio"],
  [".ogg", "Ogg audio"],
  [".flac", "FLAC audio"],
  [".m4a", "M4A audio"],
  [".zip", "ZIP archive"],
  [".gz", "GZIP archive"],
  [".tgz", "gzipped TAR archive"],
  [".bz2", "BZIP2 archive"],
  [".xz", "XZ archive"],
  [".zst", "Zstandard archive"],
  [".tar", "TAR archive"],
  [".wasm", "WebAssembly binary"],
  [".sqlite", "SQLite database"],
  [".db", "binary database"],
  [".exe", "executable binary"],
  [".dll", "shared library"],
  [".dylib", "Mach-O dynamic library"],
  [".so", "shared library"],
  [".node", "native binary addon"],
  [".woff", "WOFF font"],
  [".woff2", "WOFF2 font"],
  [".ttf", "TrueType font"],
  [".otf", "OpenType font"],
])

function extensionDescription(filePath: string): string | undefined {
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"))
  const base = slash >= 0 ? filePath.slice(slash + 1) : filePath
  const dot = base.lastIndexOf(".")
  if (dot <= 0) return undefined
  return BINARY_EXTENSION_DESCRIPTIONS.get(base.slice(dot).toLowerCase())
}

function specificMagicDescription(bytes: Uint8Array): string | undefined {
  for (const magic of KNOWN_BINARY_MAGICS) {
    const slice =
      magic.offset === undefined ? bytes : bytes.subarray(magic.offset)
    if (startsWith(slice, magic.bytes)) return magic.description
  }
  if (
    bytes.length >= 26 &&
    startsWith(bytes, [0x42, 0x4d]) &&
    bytes[6] === 0 &&
    bytes[7] === 0 &&
    bytes[8] === 0 &&
    bytes[9] === 0
  ) {
    return "BMP image"
  }
  if (
    bytes.length >= 12 &&
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    (startsWith(bytes.subarray(8), [0x57, 0x41, 0x56, 0x45]) ||
      startsWith(bytes.subarray(8), [0x41, 0x56, 0x49, 0x20]))
  ) {
    return startsWith(bytes.subarray(8), [0x57, 0x41, 0x56, 0x45])
      ? "WAV audio"
      : "AVI video"
  }
  if (
    bytes.length >= 4 &&
    startsWith(bytes, [0x42, 0x5a, 0x68]) &&
    bytes[3] !== undefined &&
    bytes[3] >= 0x31 &&
    bytes[3] <= 0x39
  ) {
    return "BZIP2 archive"
  }
  if (
    bytes.length >= 10 &&
    startsWith(bytes, [0x49, 0x44, 0x33]) &&
    bytes[3] !== undefined &&
    bytes[3] <= 0x04 &&
    bytes[4] === 0x00
  ) {
    return "MP3 audio"
  }
  return undefined
}

export function decodeTextFile(
  bytes: Uint8Array,
  filePath = "",
):
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly detected: BinaryFileDetection } {
  if (bytes.length === 0) return { ok: true, text: "" }
  const imageMime = sniffSupportedImageMime(bytes)
  if (imageMime !== undefined) {
    return { ok: false, detected: { kind: "image", mimeType: imageMime } }
  }
  const magic = specificMagicDescription(bytes)
  if (magic !== undefined) {
    return { ok: false, detected: { kind: "binary", description: magic } }
  }
  const hinted = extensionDescription(filePath)
  if (bytes.includes(0)) {
    return {
      ok: false,
      detected: { kind: "binary", description: hinted ?? "binary data" },
    }
  }
  const sampleLimit = Math.min(bytes.length, 8192)
  for (let index = 0; index < sampleLimit; index++) {
    const byte = bytes[index]
    if (byte === undefined) break
    if (byte < 0x20 && !ALLOWED_TEXT_CONTROLS.has(byte)) {
      return {
        ok: false,
        detected: { kind: "binary", description: hinted ?? "binary data" },
      }
    }
  }
  try {
    return {
      ok: true,
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    }
  } catch {
    return {
      ok: false,
      detected: {
        kind: "binary",
        description: hinted ?? "non-UTF-8 binary data",
      },
    }
  }
}
