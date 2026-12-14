import { Option } from "effect"

const MAX_STREAMED_FILE_URLS = 64
const attachedBlobs = new Map<string, Blob>()
const streamedUrls = {
  message: new Set<string>(),
  folder: new Set<string>(),
}

export const attachedBlobOf = (source: string) =>
  Option.fromUndefinedOr(attachedBlobs.get(source))

export function forgetAttachedBlob(source: string) {
  if (!attachedBlobs.delete(source)) return
  streamedUrls.message.delete(source)
  streamedUrls.folder.delete(source)
  URL.revokeObjectURL(source)
}

export function rememberAttachedBlob(blob: Blob) {
  const source = URL.createObjectURL(blob)
  attachedBlobs.set(source, blob)
  return source
}

export function rememberStreamedBlob(
  blob: Blob,
  kind: keyof typeof streamedUrls,
) {
  const source = rememberAttachedBlob(blob)
  const urls = streamedUrls[kind]
  urls.add(source)
  for (const oldest of urls) {
    if (urls.size <= MAX_STREAMED_FILE_URLS) break
    forgetAttachedBlob(oldest)
  }
  return source
}

export function clearAttachedBlobs() {
  for (const source of attachedBlobs.keys()) forgetAttachedBlob(source)
}
