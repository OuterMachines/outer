const gatewayImagePathPattern = /^\/gateway\/v1\/plugin-images\/[a-f0-9]{64}$/u
const safeInlineImagePattern =
  /^data:image\/(?:svg\+xml|png|jpeg|webp|gif|avif|x-icon);base64,[A-Za-z0-9+/]+={0,2}$/u
const MAX_INLINE_PLUGIN_IMAGE_CHARS = 700_000

export const pluginImageSource = (
  image: string | undefined,
  gatewayOrigin: string | undefined,
): string | undefined => {
  if (image === undefined) return undefined
  if (image.startsWith("https://")) {
    if (!URL.canParse(image)) return undefined
    const parsed = new URL(image)
    if (
      parsed.protocol !== "https:" ||
      parsed.username !== "" ||
      parsed.password !== ""
    )
      return undefined
    return parsed.href
  }
  if (image.startsWith("data:image/")) {
    if (
      image.length > MAX_INLINE_PLUGIN_IMAGE_CHARS ||
      !safeInlineImagePattern.test(image)
    )
      return undefined
    return image
  }
  if (
    gatewayOrigin === undefined ||
    !gatewayImagePathPattern.test(image) ||
    !URL.canParse(image, gatewayOrigin)
  )
    return undefined
  const resolved = new URL(image, gatewayOrigin)
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:")
    return undefined
  return resolved.href
}
