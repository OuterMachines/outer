export const PLUGIN_IMAGE_ROUTE_PREFIX = "/gateway/v1/plugin-images/" as const

const pluginImagePathPattern = /^\/gateway\/v1\/plugin-images\/([a-f0-9]{64})$/u

export const pluginImagePath = (sha256: string) =>
  `${PLUGIN_IMAGE_ROUTE_PREFIX}${sha256}`

export const pluginImageSha256 = (pathname: string) =>
  pluginImagePathPattern.exec(pathname)?.[1]
