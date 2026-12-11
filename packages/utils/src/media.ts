const startsWith = (bytes: Uint8Array, prefix: number[]) =>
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

export function sniffAttachmentMime(
  bytes: Uint8Array,
  fallback: string,
): string {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png"
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg"
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif"
  if (startsWith(bytes, [0x42, 0x4d])) return "image/bmp"
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return "application/pdf"
  }
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])
  ) {
    return "image/webp"
  }

  return fallback
}
