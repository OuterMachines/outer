import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "./common.js"

export const PLUGIN_SPACE_USAGE_SCHEMA_VERSION =
  "plugin-space-usage.v1" as const

const PluginSpaceUsagePluginIdSchema = GatewayNonEmptyStringSchema
const PluginSpaceUsageSpaceSlugSchema = GatewayNonEmptyStringSchema
const PluginSpaceUsageContributionIdsSchema = Schema.Array(
  GatewayNonEmptyStringSchema,
)

function ascendingUnique(values: ReadonlyArray<string>) {
  for (let index = 1; index < values.length; index += 1) {
    if (values[index - 1]! >= values[index]!) return false
  }
  return true
}

export const PluginSpaceEnablementSchema = Schema.Struct({
  spaceSlug: PluginSpaceUsageSpaceSlugSchema,
  displayName: Schema.String,
  contributionIds: PluginSpaceUsageContributionIdsSchema,
}).check(
  Schema.makeFilter((enablement) =>
    ascendingUnique(enablement.contributionIds)
      ? undefined
      : `Space "${enablement.spaceSlug}" repeats or misorders its enabled contribution ids.`,
  ),
)
export type PluginSpaceEnablement = Schema.Schema.Type<
  typeof PluginSpaceEnablementSchema
>

export const PluginSpaceUsageSchema = Schema.Struct({
  pluginId: PluginSpaceUsagePluginIdSchema,
  displayName: Schema.String,
  enabledIn: Schema.Array(PluginSpaceEnablementSchema),
}).check(
  Schema.makeFilter((plugin) =>
    ascendingUnique(plugin.enabledIn.map((entry) => entry.spaceSlug))
      ? undefined
      : `Plugin "${plugin.pluginId}" repeats or misorders an enabling Space.`,
  ),
)
export type PluginSpaceUsage = Schema.Schema.Type<typeof PluginSpaceUsageSchema>

export const PluginSpaceUsageResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PLUGIN_SPACE_USAGE_SCHEMA_VERSION),
  plugins: Schema.Array(PluginSpaceUsageSchema),
}).check(
  Schema.makeFilter((result) => {
    if (!ascendingUnique(result.plugins.map((plugin) => plugin.pluginId))) {
      return "A plugin usage read repeats or misorders a plugin."
    }
    return undefined
  }),
)
export type PluginSpaceUsageResult = Schema.Schema.Type<
  typeof PluginSpaceUsageResultSchema
>

export const decodePluginSpaceUsageResult = Schema.decodeUnknownSync(
  PluginSpaceUsageResultSchema,
)
