import { Schema } from "effect"
import {
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"

const Text = GatewayNonEmptyStringSchema

export const PluginFolderSettingSchema = Schema.Struct({
  id: Text,
  computerId: Text,
  path: Text,
  installations: Schema.optional(Schema.Record(Text, Text)),
})
export type PluginFolderSetting = Schema.Schema.Type<
  typeof PluginFolderSettingSchema
>

export const PluginMarketplaceSettingSchema = Schema.Struct({
  address: Text,
  addedAt: Text,
}).annotate({
  identifier: "PluginMarketplaceSetting",
  description:
    "A plugin marketplace the person added, by the address its marketplace.json is read from.",
})
export type PluginMarketplaceSetting = Schema.Schema.Type<
  typeof PluginMarketplaceSettingSchema
>

export const PluginFolderEntrySchema = Schema.Struct({
  entry: Text,
  name: Text,
  description: Schema.String,
  version: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["prepared", "source"]),
  pluginId: Schema.NullOr(Text),
  installed: Schema.Boolean,
})

export const PluginFoldersSnapshotSchema = Schema.Struct({
  folders: Schema.Array(
    Schema.Struct({
      id: Text,
      path: Text,
      error: Schema.NullOr(Schema.String),
      plugins: Schema.Array(PluginFolderEntrySchema),
    }),
  ),
})
export type PluginFoldersSnapshot = Schema.Schema.Type<
  typeof PluginFoldersSnapshotSchema
>

export const PluginFolderCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("add"), path: Text }),
  Schema.Struct({ kind: Schema.Literal("remove"), id: Text }),
  Schema.Struct({
    kind: Schema.Literal("install"),
    id: Text,
    entry: Text,
    space: Schema.optional(Text),
  }),
])
export type PluginFolderCommand = Schema.Schema.Type<
  typeof PluginFolderCommandSchema
>

export const SpacePluginComputerSchema = Schema.Union([
  Schema.Struct({ computer: ComputerIdSchema }),
  Schema.Struct({ kind: Schema.Literals(["mac", "linux"]) }),
]).annotate({
  description:
    "A computer a plugin line is for: one computer by its id, or every computer of a kind the person has.",
})
export type SpacePluginComputer = Schema.Schema.Type<
  typeof SpacePluginComputerSchema
>

export const SpacePluginGrantsSchema = Schema.Struct({
  passwords: Schema.optional(Schema.Literal(true)),
  accounts: Schema.optional(
    Schema.Array(
      Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_.-]{0,63}$/u)),
    ).check(Schema.isMaxLength(8)),
  ).annotate({
    description:
      "The families of accounts another plugin owns that the person let this plugin use when they turned it on, such as google for Gmail. Without its family here, the plugin is given no account of it.",
  }),
}).annotate({
  description:
    "Capabilities the person granted this plugin when they turned it on. passwords lets the plugin's tool servers use saved passwords; accounts lets it use the person's accounts of those families.",
})
export type SpacePluginGrants = Schema.Schema.Type<
  typeof SpacePluginGrantsSchema
>

export const AccountPluginSettingSchema = Schema.Struct({
  computers: Schema.optional(Schema.Array(SpacePluginComputerSchema)),
  setupComputers: Schema.optional(
    Schema.Union([
      Schema.Literal("every"),
      Schema.Array(ComputerIdSchema),
    ]).annotate({
      description:
        "Which of the person's computers set this plugin up: every one, later ones included, or the ones named. An empty list offers it on each of them. Leaving it out follows the plugin's own newComputers.",
    }),
  ),
  grants: Schema.optional(SpacePluginGrantsSchema),
  options: Schema.optional(GatewayRecordSchema),
  providers: Schema.optional(Schema.Record(Text, Schema.Boolean)),
}).annotate({
  identifier: "AccountPluginSetting",
  description:
    "The person's own settings of one installed plugin: which of their computers it is for and sets itself up on, what they granted it, its settings outside any Space and which of its providers are on.",
})
export type AccountPluginSetting = Schema.Schema.Type<
  typeof AccountPluginSettingSchema
>
