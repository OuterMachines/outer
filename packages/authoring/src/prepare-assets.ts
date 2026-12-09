import { Context, Schema } from "effect"

const RelativePath = Schema.String.check(
  Schema.isPattern(/^(?![/.])(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9@_./-]+$/u),
  Schema.isMaxLength(512),
)
export const PluginBuildAssetSchema = Schema.Struct({
  kind: Schema.Literals(["copy", "bundle", "directory"]),
  fromPackage: Schema.NonEmptyString,
  path: RelativePath,
  target: Schema.Union([Schema.Literal("."), RelativePath]),
  resolve: Schema.optional(Schema.Literal(true)),
  when: Schema.Array(Schema.NonEmptyString).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(8),
  ),
  include: Schema.optional(
    Schema.Array(
      Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.*-]+$/u)),
    ).check(Schema.isMaxLength(32)),
  ),
  moduleLookup: Schema.optional(Schema.NonEmptyString),
})
export type PluginBuildAsset = Schema.Schema.Type<typeof PluginBuildAssetSchema>
export const PluginPrepareDefinitionSchema = Schema.Struct({
  assets: Schema.optional(
    Schema.Array(PluginBuildAssetSchema).check(Schema.isMaxLength(64)),
  ),
})
export const PluginBuildAssets = Context.Reference<
  ReadonlyArray<PluginBuildAsset>
>("@outer/authoring/PluginBuildAssets", { defaultValue: () => [] })
