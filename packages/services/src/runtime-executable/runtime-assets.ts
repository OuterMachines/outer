import { Schema } from "effect"

export const RUNTIME_ASSETS_SCHEMA_VERSION = "outer.runtime-assets.v1" as const

const ArtifactPath = Schema.NonEmptyString.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(
    /^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*\/\/)(?!.*\/$)[^\u0000\\]+$/u,
  ),
)

export const RuntimeAssetManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_ASSETS_SCHEMA_VERSION),
  entryPath: ArtifactPath,
  assets: Schema.Array(ArtifactPath).check(
    Schema.isMaxLength(4096),
    Schema.makeFilter((assets) =>
      new Set(assets).size === assets.length
        ? undefined
        : "Runtime asset paths must be unique.",
    ),
  ),
})
