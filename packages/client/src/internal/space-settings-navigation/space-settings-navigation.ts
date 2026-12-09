import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import { Schema } from "effect"

export const SpaceSettingsSectionSchema = Schema.Literals([
  "general",
  "agents",
  "places",
  "plugins",
  "sharing",
  "usage",
])
export type SpaceSettingsSection = typeof SpaceSettingsSectionSchema.Type

export const OuterSpaceSettingsSurfaceId = "outer.space-settings" as const

export const OuterSpaceSettingsSurfaceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: OuterNameSchema,
  section: SpaceSettingsSectionSchema,
  plugin: Schema.optional(Schema.String),
})
export type OuterSpaceSettingsSurfaceInput =
  typeof OuterSpaceSettingsSurfaceInputSchema.Type
