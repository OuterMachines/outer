export interface MediaImageDimensions {
  readonly width: number
  readonly height: number
}

const MAX_CACHE_ENTRIES = 2048

const decodedUrls = new Set<string>()
const knownDimensions = new Map<string, MediaImageDimensions>()

const rememberBoundedSet = (set: Set<string>, key: string) => {
  set.delete(key)
  set.add(key)
  if (set.size > MAX_CACHE_ENTRIES) {
    const oldest = set.values().next()
    if (!oldest.done) set.delete(oldest.value)
  }
}

const rememberBoundedMap = <V>(map: Map<string, V>, key: string, value: V) => {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next()
    if (!oldest.done) map.delete(oldest.value)
  }
}

export const isMediaImageDecoded = (src: string): boolean =>
  decodedUrls.has(src)

export const getKnownMediaDimensions = (
  src: string,
): MediaImageDimensions | undefined => knownDimensions.get(src)

export const rememberDecodedMediaImage = (
  src: string,
  width?: number,
  height?: number,
): void => {
  if (src.length === 0) return
  rememberBoundedSet(decodedUrls, src)
  if (
    width !== undefined &&
    height !== undefined &&
    width > 0 &&
    height > 0 &&
    Number.isFinite(width) &&
    Number.isFinite(height)
  ) {
    rememberBoundedMap(knownDimensions, src, {
      width: Math.round(width),
      height: Math.round(height),
    })
  }
}
