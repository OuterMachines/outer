import { Effect, Option, Stream } from "effect"
import type { MessageFileStoreApi } from "#outer/conversation/message-file-store"

interface ImageDimensions {
  readonly width: number
  readonly height: number
}

const IMAGE_DIMENSIONS_HEADER_BYTES = 256 * 1024
const DIMENSIONS_CACHE_LIMIT = 4096

const dimensionsCache = new Map<string, Option.Option<ImageDimensions>>()

function rememberDimensions(
  sha256: string,
  value: Option.Option<ImageDimensions>,
) {
  dimensionsCache.delete(sha256)
  dimensionsCache.set(sha256, value)
  if (dimensionsCache.size > DIMENSIONS_CACHE_LIMIT) {
    const oldest = dimensionsCache.keys().next()
    if (!oldest.done) dimensionsCache.delete(oldest.value)
  }
}

const dataViewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

function tiffOrientationSwapsAxes(
  bytes: Uint8Array,
  tiff: number,
  end: number,
): boolean {
  if (end - tiff < 8) return false
  const data = dataViewOf(bytes)
  const littleEndian = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49
  if (!littleEndian && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d))
    return false
  const ifd = tiff + data.getUint32(tiff + 4, littleEndian)
  if (ifd + 2 > end) return false
  const entries = data.getUint16(ifd, littleEndian)
  for (let index = 0; index < entries; index += 1) {
    const entry = ifd + 2 + index * 12
    if (entry + 12 > end) return false
    if (data.getUint16(entry, littleEndian) === 0x0112) {
      const orientation = data.getUint16(entry + 8, littleEndian)
      return orientation >= 5 && orientation <= 8
    }
  }
  return false
}

function exifOrientationSwapsAxes(
  bytes: Uint8Array,
  start: number,
  end: number,
): boolean {
  const limit = Math.min(end, bytes.length)
  if (
    limit - start < 14 ||
    String.fromCharCode(...bytes.subarray(start, start + 4)) !== "Exif"
  )
    return false
  return tiffOrientationSwapsAxes(bytes, start + 6, limit)
}

function readPng(bytes: Uint8Array): ImageDimensions | undefined {
  if (bytes.length < 24) return undefined
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  )
    return undefined
  const data = dataViewOf(bytes)
  const dimensions = { width: data.getUint32(16), height: data.getUint32(20) }
  for (let offset = 8; offset + 8 <= bytes.length; ) {
    const end = offset + 12 + data.getUint32(offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    if (end > bytes.length || type === "IDAT") break
    if (type === "eXIf") {
      if (!tiffOrientationSwapsAxes(bytes, offset + 8, end - 4)) break
      return { width: dimensions.height, height: dimensions.width }
    }
    offset = end
  }
  return dimensions
}

function readGif(bytes: Uint8Array): ImageDimensions | undefined {
  if (bytes.length < 10) return undefined
  if (
    bytes[0] !== 0x47 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x38
  )
    return undefined
  const data = dataViewOf(bytes)
  return { width: data.getUint16(6, true), height: data.getUint16(8, true) }
}

function readWebp(bytes: Uint8Array): ImageDimensions | undefined {
  if (bytes.length < 16) return undefined
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  )
    return undefined
  const data = dataViewOf(bytes)
  const chunk = String.fromCharCode(
    bytes[12] ?? 0,
    bytes[13] ?? 0,
    bytes[14] ?? 0,
    bytes[15] ?? 0,
  )
  switch (chunk) {
    case "VP8 ":
      if (bytes.length < 30) return undefined
      return {
        width: data.getUint16(26, true) & 0x3fff,
        height: data.getUint16(28, true) & 0x3fff,
      }
    case "VP8L": {
      if (bytes.length < 25) return undefined
      const packed = data.getUint32(21, true)
      return {
        width: (packed & 0x3fff) + 1,
        height: ((packed >>> 14) & 0x3fff) + 1,
      }
    }
    case "VP8X":
      if (bytes.length < 30) return undefined
      return {
        width:
          ((bytes[24] ?? 0) |
            ((bytes[25] ?? 0) << 8) |
            ((bytes[26] ?? 0) << 16)) +
          1,
        height:
          ((bytes[27] ?? 0) |
            ((bytes[28] ?? 0) << 8) |
            ((bytes[29] ?? 0) << 16)) +
          1,
      }
    default:
      return undefined
  }
}

function readJpeg(bytes: Uint8Array): ImageDimensions | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8)
    return undefined
  const data = dataViewOf(bytes)
  let offset = 2
  let rotated = false
  let frame: ImageDimensions | undefined
  while (offset + 9 <= bytes.length) {
    if (bytes[offset] !== 0xff) break
    const marker = bytes[offset + 1] ?? 0
    if (marker === 0xff) {
      offset += 1
      continue
    }
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      const height = data.getUint16(offset + 5)
      const width = data.getUint16(offset + 7)
      frame ??= { width, height }
    }
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    const length = data.getUint16(offset + 2)
    if (marker === 0xe1 && !rotated)
      rotated = exifOrientationSwapsAxes(bytes, offset + 4, offset + 2 + length)
    if (frame !== undefined && rotated)
      return { width: frame.height, height: frame.width }
    if (length < 2) break
    offset += 2 + length
  }
  return frame
}

function readImageDimensions(
  bytes: Uint8Array,
): Option.Option<ImageDimensions> {
  const dimensions =
    readPng(bytes) ?? readGif(bytes) ?? readWebp(bytes) ?? readJpeg(bytes)
  if (
    dimensions === undefined ||
    !Number.isInteger(dimensions.width) ||
    !Number.isInteger(dimensions.height) ||
    dimensions.width < 1 ||
    dimensions.height < 1
  )
    return Option.none()
  return Option.some(dimensions)
}

export function readStoredImageDimensions(
  store: Pick<MessageFileStoreApi, "streamRange">,
  file: {
    readonly sha256: string
    readonly mediaType: string
    readonly sizeBytes: number
  },
): Effect.Effect<Option.Option<ImageDimensions>> {
  if (!file.mediaType.startsWith("image/") || file.sizeBytes <= 0)
    return Effect.succeed(Option.none())
  const cached = dimensionsCache.get(file.sha256)
  if (cached !== undefined) {
    rememberDimensions(file.sha256, cached)
    return Effect.succeed(cached)
  }
  const length = Math.min(file.sizeBytes, IMAGE_DIMENSIONS_HEADER_BYTES)
  return Stream.runCollect(store.streamRange(file, { offset: 0, length })).pipe(
    Effect.map((chunks) => {
      let total = 0
      for (const chunk of chunks) total += chunk.byteLength
      const header = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        header.set(chunk, offset)
        offset += chunk.byteLength
      }
      const parsed = readImageDimensions(header)
      rememberDimensions(file.sha256, parsed)
      return parsed
    }),
    Effect.orElseSucceed(() => Option.none<ImageDimensions>()),
  )
}
