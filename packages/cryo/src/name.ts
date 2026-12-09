import manifest from "#cryo-manifest" with { type: "json" }

declare const CRYO_RELEASE_VERSION: string | undefined

export const COMMAND = "cryo"
export const VERSION: string =
  typeof CRYO_RELEASE_VERSION === "string"
    ? CRYO_RELEASE_VERSION
    : manifest.version
