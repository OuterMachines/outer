import manifest from "#holo-manifest" with { type: "json" }

export const COMMAND = "holo"
export const VERSION: string =
  typeof HOLO_RELEASE_VERSION === "string"
    ? HOLO_RELEASE_VERSION
    : manifest.version
