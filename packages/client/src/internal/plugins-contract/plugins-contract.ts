import type { SpacePluginGrants } from "@outer/gate/contracts/plugin-folders"
import { ProductPluginRoleSchema } from "@outer/gate/contracts/product-plugin-lifecycle"
import { UserPluginAccountsSchema } from "@outer/gate/contracts/user-plugins"
import { Schema } from "effect"

import { OuterIdentityColorIdSchema } from "#internal/identity-palette"

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))

export const OuterPluginsSurfaceId = "outer.plugins" as const

export const OuterPluginsSurfaceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})
export type OuterPluginsSurfaceInput =
  typeof OuterPluginsSurfaceInputSchema.Type

const PluginSettingScalarSchema = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.Boolean,
  Schema.Array(Schema.String),
])

export const PluginSettingItemSchema = Schema.Record(
  Schema.String,
  PluginSettingScalarSchema,
)
export type PluginSettingItem = typeof PluginSettingItemSchema.Type

export const PluginSettingValueSchema = Schema.Union([
  PluginSettingScalarSchema,
  Schema.Array(PluginSettingItemSchema),
])
export type PluginSettingValue = typeof PluginSettingValueSchema.Type

const PluginSettingFieldTypeSchema = Schema.Literals([
  "text",
  "textarea",
  "number",
  "switch",
  "select",
  "string_array",
  "places",
])

export const PluginSettingItemFieldSchema = Schema.Struct({
  key: NonEmptyString,
  label: NonEmptyString,
  type: PluginSettingFieldTypeSchema,
  description: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  options: Schema.optional(
    Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  ),
})

const PluginSettingFieldSchema = Schema.Struct({
  key: NonEmptyString,
  label: NonEmptyString,
  type: Schema.Union([PluginSettingFieldTypeSchema, Schema.Literal("array")]),
  scope: Schema.optional(Schema.Literals(["space", "account"])),
  description: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  sensitive: Schema.Boolean,
  options: Schema.optional(
    Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  ),
  value: Schema.optional(PluginSettingValueSchema),
  saved: Schema.Boolean,
  item: Schema.optional(
    Schema.Struct({
      label: NonEmptyString,
      nameKey: Schema.optional(Schema.String),
      fields: Schema.Array(PluginSettingItemFieldSchema),
      blank: PluginSettingItemSchema,
    }),
  ),
})
export type PluginSettingField = typeof PluginSettingFieldSchema.Type

const PluginAboutSchema = Schema.Struct({
  adds: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals([
        "tool",
        "skill",
        "agent",
        "model_provider",
        "place",
        "mcp_server",
        "folder",
      ]),
      name: NonEmptyString,
      description: Schema.NullOr(Schema.String),
    }),
  ),
  setup: Schema.NullOr(
    Schema.Struct({
      label: NonEmptyString,
      description: Schema.NullOr(Schema.String),
      steps: Schema.optional(
        Schema.Array(
          Schema.Struct({
            text: Schema.String,
            link: Schema.optional(
              Schema.Struct({
                label: NonEmptyString,
                url: Schema.optional(NonEmptyString),
                plugin: Schema.optional(NonEmptyString),
              }),
            ),
          }),
        ),
      ),
    }),
  ),
  settings: Schema.Array(
    Schema.Struct({ label: NonEmptyString, sensitive: Schema.Boolean }),
  ),
  asksPasswords: Schema.Boolean,
  usesAccounts: Schema.optional(
    Schema.Array(
      Schema.Struct({ family: NonEmptyString, name: NonEmptyString }),
    ),
  ),
})
export type PluginAbout = typeof PluginAboutSchema.Type

const PluginListingSchema = Schema.Struct({
  id: NonEmptyString,
  managedReason: Schema.optional(NonEmptyString),
  pluginId: Schema.optional(NonEmptyString),
  name: NonEmptyString,
  description: Schema.String,
  image: Schema.optional(NonEmptyString),
  attachmentTarget: Schema.optional(Schema.Literals(["space", "computer"])),
  role: Schema.optional(ProductPluginRoleSchema),
  default: Schema.optional(Schema.Boolean),
  local: Schema.optional(Schema.Boolean),
  marketplace: Schema.optional(NonEmptyString),
  /** One or two characters drawn on the plugin's mark. */
  monogram: NonEmptyString,
  color: Schema.optional(OuterIdentityColorIdSchema),
  /** Category ids the listing belongs to, for the chip filter. */
  categories: Schema.Array(NonEmptyString),
  settings: Schema.optional(Schema.Array(PluginSettingFieldSchema)),
  version: Schema.optional(NonEmptyString),
  about: Schema.optional(PluginAboutSchema),
  setup: Schema.optional(
    Schema.Struct({
      label: NonEmptyString,
      description: Schema.NullOr(Schema.String),
      state: Schema.Literals(["needed", "ready"]),
      spaceFields: Schema.optional(Schema.Array(NonEmptyString)),
      spaceAvatar: Schema.optional(Schema.Boolean),
      auto: Schema.optional(Schema.Boolean),
      account: Schema.optional(NonEmptyString),
      steps: Schema.optional(
        Schema.Array(
          Schema.Struct({
            text: Schema.String,
            link: Schema.optional(
              Schema.Struct({
                label: NonEmptyString,
                url: Schema.optional(NonEmptyString),
                plugin: Schema.optional(NonEmptyString),
              }),
            ),
          }),
        ),
      ),
    }),
  ),
  linkAction: Schema.optional(NonEmptyString),
  accounts: Schema.optional(UserPluginAccountsSchema),
  enabledIn: Schema.optional(Schema.Array(NonEmptyString)),
  update: Schema.optional(
    Schema.Struct({ version: Schema.optional(NonEmptyString) }),
  ),
  rollback: Schema.optional(Schema.Struct({})),
  download: Schema.optional(
    Schema.Struct({
      state: Schema.Literals(["downloading", "failed"]),
      percent: Schema.Number,
      detail: Schema.String,
      failure: Schema.NullOr(Schema.String),
    }),
  ),
  permissions: Schema.optional(
    Schema.Struct({
      application: NonEmptyString,
      grantable: Schema.Boolean,
      items: Schema.Array(
        Schema.Struct({
          permission: Schema.Literals(["accessibility", "screen_recording"]),
          state: Schema.Literals(["granted", "missing", "unchecked"]),
        }),
      ),
    }),
  ),
})
export type PluginListing = typeof PluginListingSchema.Type

const PluginMarketplaceStatusSchema = Schema.Struct({
  id: NonEmptyString,
  label: NonEmptyString,
  address: NonEmptyString,
  personal: Schema.Boolean,
  lastReadAt: Schema.NullOr(NonEmptyString),
  reachable: Schema.NullOr(Schema.Boolean),
  error: Schema.NullOr(Schema.String),
})
export type PluginMarketplaceStatus = typeof PluginMarketplaceStatusSchema.Type

const PluginCategorySchema = Schema.Struct({
  id: NonEmptyString,
  label: NonEmptyString,
})

const PluginMarketplaceSectionSchema = Schema.Struct({
  id: NonEmptyString,
  label: NonEmptyString,
  plugins: Schema.Array(PluginListingSchema),
})

/** The plugin catalog as the marketplace and the plugins sidebar read it. */
export const PluginsCatalogSchema = Schema.Struct({
  version: Schema.Literal(1),
  /** Installed plugin ids, in the sidebar's order. */
  installed: Schema.Array(NonEmptyString),
  inSpaces: Schema.optional(Schema.Array(NonEmptyString)),
  spaces: Schema.optional(
    Schema.Array(
      Schema.Struct({
        slug: NonEmptyString,
        name: Schema.String,
        id: Schema.optional(NonEmptyString),
        avatar: Schema.optional(NonEmptyString),
      }),
    ),
  ),
  categories: Schema.Array(PluginCategorySchema),
  sections: Schema.Array(PluginMarketplaceSectionSchema),
  folders: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: NonEmptyString,
        path: NonEmptyString,
        error: Schema.NullOr(Schema.String),
      }),
    ),
  ),
  marketplaces: Schema.optional(Schema.Array(PluginMarketplaceStatusSchema)),
})
export type PluginsCatalog = typeof PluginsCatalogSchema.Type
export type PluginsCatalogEncoded = typeof PluginsCatalogSchema.Encoded

export const grantsWithAccounts = (
  grants: SpacePluginGrants,
  accounts: ReadonlyArray<string> | undefined,
): SpacePluginGrants =>
  accounts === undefined || accounts.length === 0
    ? grants
    : {
        ...grants,
        accounts: [...new Set([...(grants.accounts ?? []), ...accounts])],
      }
