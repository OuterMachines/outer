const gatewayImagePathPattern = /^\/gateway\/v1\/plugin-images\/[a-f0-9]{64}$/u
const directImagePattern = /^(?:https:\/\/|data:image\/)/u

export const pluginImageSource = (
  image: string | undefined,
  gatewayOrigin: string | undefined,
): string | undefined => {
  if (image === undefined) return undefined
  if (directImagePattern.test(image)) return image
  if (
    gatewayOrigin === undefined ||
    !gatewayImagePathPattern.test(image) ||
    !URL.canParse(image, gatewayOrigin)
  )
    return undefined
  return new URL(image, gatewayOrigin).href
}
