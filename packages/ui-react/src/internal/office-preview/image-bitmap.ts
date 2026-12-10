const MAX_PREVIEW_PIXELS = 16_777_216
const HEADER_READ_BYTES = 65_536

type Dimensions = { readonly width: number; readonly height: number }

function readPngDimensions(bytes: Uint8Array): Dimensions | undefined {
  if (bytes.length < 24) return undefined
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    return undefined
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) }
}

function readGifDimensions(bytes: Uint8Array): Dimensions | undefined {
  if (bytes.length < 10) return undefined
  if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46)
    return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint16(6, true), height: view.getUint16(8, true) }
}

function readBmpDimensions(bytes: Uint8Array): Dimensions | undefined {
  if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d)
    return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return view.getUint32(14, true) === 12
    ? { width: view.getUint16(18, true), height: view.getUint16(20, true) }
    : {
        width: view.getInt32(18, true),
        height: Math.abs(view.getInt32(22, true)),
      }
}

function readJpegDimensions(bytes: Uint8Array): Dimensions | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8)
    return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
    if (offset >= bytes.length) break
    const marker = bytes[offset] ?? 0
    offset += 1
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01) continue
    if (marker >= 0xd0 && marker <= 0xd7) continue
    if (offset + 2 > bytes.length) break
    const length = view.getUint16(offset, false)
    if (length < 2 || offset + length > bytes.length) break
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSof && length >= 7) {
      return {
        height: view.getUint16(offset + 3, false),
        width: view.getUint16(offset + 5, false),
      }
    }
    offset += length
  }
  return undefined
}

function readWebpDimensions(bytes: Uint8Array): Dimensions | undefined {
  if (bytes.length < 30) return undefined
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return undefined
  }
  const chunk = String.fromCharCode(
    bytes[12] ?? 0,
    bytes[13] ?? 0,
    bytes[14] ?? 0,
    bytes[15] ?? 0,
  )
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (chunk === "VP8X" && bytes.length >= 30) {
    const width =
      1 +
      ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16))
    const height =
      1 +
      ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16))
    return { width, height }
  }
  if (chunk === "VP8L" && bytes.length >= 25) {
    const bits = view.getUint32(21, true)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  if (chunk === "VP8 " && bytes.length >= 30) {
    return {
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
    }
  }
  return undefined
}

function readImageDimensions(bytes: Uint8Array): Dimensions | undefined {
  return (
    readPngDimensions(bytes) ??
    readJpegDimensions(bytes) ??
    readGifDimensions(bytes) ??
    readWebpDimensions(bytes) ??
    readBmpDimensions(bytes)
  )
}

export async function officeImageBitmap(blob: Blob): Promise<ImageBitmap> {
  let bytes = new Uint8Array(
    await blob.slice(0, HEADER_READ_BYTES).arrayBuffer(),
  )
  let size = readImageDimensions(bytes)
  if (
    !size &&
    blob.size > bytes.length &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8
  ) {
    bytes = new Uint8Array(await blob.arrayBuffer())
    size = readImageDimensions(bytes)
  }
  if (
    !size ||
    size.width <= 0 ||
    size.height <= 0 ||
    size.width > MAX_PREVIEW_PIXELS / size.height
  ) {
    throw new Error("This embedded image exceeds the preview pixel limit.")
  }
  return createImageBitmap(blob)
}
