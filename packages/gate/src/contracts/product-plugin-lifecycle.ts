import { PluginSetupStepSchema } from "@outer/gate/contracts/user-plugins"
import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "./common.js"
import {
  SpacePluginComputerSchema,
  SpacePluginGrantsSchema,
} from "@outer/gate/contracts/space-rules"

export const PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION =
  "outer.product-plugin-lifecycle.v1" as const

const Sha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)

export const ProductPluginInstallationPhaseSchema = Schema.Literals([
  "queued",
  "preparing",
  "verifying",
  "copying",
  "prepared",
  "configuring",
])

export const ProductPluginRuntimePackDownloadSchema = Schema.Struct({
  packId: GatewayNonEmptyStringSchema,
  phase: Schema.Literals([
    "resolving",
    "downloading",
    "verifying",
    "extracting",
    "publishing",
    "failed",
  ]),
  receivedBytes: NonNegativeIntegerSchema,
  expectedBytes: Schema.NullOr(NonNegativeIntegerSchema),
}).annotate({
  identifier: "ProductPluginRuntimePackDownload",
  description:
    "A runtime pack the plugin declares for this computer, downloading as part of the plugin's install; the plugin is installed once every such pack has landed.",
})

export const ProductPluginDownloadSchema = Schema.Struct({
  state: Schema.Literals(["downloading", "failed"]),
  installingPluginId: Schema.optional(GatewayNonEmptyStringSchema),
  phase: Schema.optional(ProductPluginInstallationPhaseSchema),
  prepared: Schema.optional(Schema.Boolean),
  runtimePack: Schema.optional(ProductPluginRuntimePackDownloadSchema),
  attempts: NonNegativeIntegerSchema,
  retryOffered: Schema.Boolean,
  message: Schema.NullOr(Schema.String),
}).annotate({
  identifier: "ProductPluginDownload",
  description:
    "A download in progress or one that kept failing. Failures retry quietly; retryOffered turns true only after the last quiet retry fails, and starting the download again is the retry.",
})
export type ProductPluginDownload = Schema.Schema.Type<
  typeof ProductPluginDownloadSchema
>

export const ProductPluginRoleSchema = Schema.Literals([
  "agent",
  "place",
  "space",
]).annotate({
  identifier: "ProductPluginRole",
  description:
    "Where onboarding offers a plugin: agent plugins on the Agents step and place plugins per computer (both pinned in the account Space and in the first Space), the rest in a Space's picker (pinned in that Space). A plugin pinned in the account Space is installed for the person and on in no other Space until that Space pins it.",
})
export type ProductPluginRole = Schema.Schema.Type<
  typeof ProductPluginRoleSchema
>

const SpaceTargetSchema = GatewayNonEmptyStringSchema.annotate({
  description:
    "The Space the choice is for, by slug. Omitted means the person's account Space, where the plugins installed for the person and their computers are pinned.",
})

export const ProductPluginAddedSchema = Schema.Struct({
  kind: Schema.Literals([
    "tool",
    "skill",
    "agent",
    "model_provider",
    "place",
    "mcp_server",
    "folder",
  ]),
  name: GatewayNonEmptyStringSchema,
  description: Schema.NullOr(Schema.String),
})

export const ProductPluginAboutSchema = Schema.Struct({
  version: Schema.NullOr(Schema.String),
  adds: Schema.Array(ProductPluginAddedSchema),
  setup: Schema.NullOr(
    Schema.Struct({
      label: GatewayNonEmptyStringSchema,
      description: Schema.NullOr(Schema.String),
      steps: Schema.optional(Schema.Array(PluginSetupStepSchema)),
    }),
  ),
  settings: Schema.Array(
    Schema.Struct({
      label: GatewayNonEmptyStringSchema,
      sensitive: Schema.Boolean,
    }),
  ),
}).annotate({
  identifier: "ProductPluginAbout",
  description:
    "What the package says about itself, read from the package without running it: its version, the tools, skills, agents, model providers, places, MCP servers and Folder types it adds, the setup it starts after install, and the settings it asks you for.",
})
export type ProductPluginAbout = Schema.Schema.Type<
  typeof ProductPluginAboutSchema
>

export const ProductPluginUpdateSchema = Schema.Struct({
  checksum: Sha256ContentAddressSchema,
  version: Schema.NullOr(Schema.String),
}).annotate({
  identifier: "ProductPluginUpdate",
  description:
    "A newer build of an installed plugin that the marketplace lists for this Gateway. Updating moves every Space on this Outer to it, except a Space running a Task-edited copy.",
})
export type ProductPluginUpdate = Schema.Schema.Type<
  typeof ProductPluginUpdateSchema
>

export const ProductPluginRollbackSchema = Schema.Struct({
  checksum: Sha256ContentAddressSchema,
}).annotate({
  identifier: "ProductPluginRollback",
  description:
    "The earlier build of an installed marketplace plugin this computer still holds. Going back to it moves every Space on this Outer, except a Space running a Task-edited copy.",
})
export type ProductPluginRollback = Schema.Schema.Type<
  typeof ProductPluginRollbackSchema
>

export const ProductPluginMarketplaceSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  label: GatewayNonEmptyStringSchema,
  address: GatewayNonEmptyStringSchema,
  personal: Schema.Boolean,
  lastReadAt: Schema.NullOr(GatewayNonEmptyStringSchema),
  reachable: Schema.NullOr(Schema.Boolean),
  error: Schema.NullOr(Schema.String),
}).annotate({
  identifier: "ProductPluginMarketplace",
  description:
    "A plugin marketplace this Gateway reads: when it was last read, whether its last read reached it (null before the first read), and why not. An unreachable marketplace's plugins are offered from its last read.",
})
export type ProductPluginMarketplace = Schema.Schema.Type<
  typeof ProductPluginMarketplaceSchema
>

export const ProductPluginLifecycleProjectionSchema = Schema.Struct({
  productId: GatewayNonEmptyStringSchema,
  pluginId: GatewayNonEmptyStringSchema,
  packageName: GatewayNonEmptyStringSchema,
  displayName: Schema.String,
  image: Schema.optional(Schema.String),
  description: Schema.NullOr(Schema.String),
  default: Schema.Boolean,
  role: ProductPluginRoleSchema,
  preselected: Schema.Boolean,
  installed: Schema.Boolean,
  enabled: Schema.Boolean,
  checksum: Sha256ContentAddressSchema,
  location: GatewayNonEmptyStringSchema,
  download: Schema.NullOr(ProductPluginDownloadSchema),
  asksPasswords: Schema.Boolean,
  usesAccounts: Schema.optional(
    Schema.Array(
      Schema.Struct({
        family: GatewayNonEmptyStringSchema,
        name: GatewayNonEmptyStringSchema,
      }),
    ),
  ).annotate({
    description:
      "The families of accounts another plugin owns that this plugin uses, such as Google's for Gmail. Turning it on in a Space asks the person once, <plugin> will use your <name> accounts, and sends their yes as grants.accounts; declined, it stays off.",
  }),
  grants: SpacePluginGrantsSchema,
  about: ProductPluginAboutSchema,
  update: Schema.optional(ProductPluginUpdateSchema),
  rollback: Schema.optional(ProductPluginRollbackSchema),
  managedReason: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "Why a managed policy decides this plugin here: it is not allowed, or it is required and stays on.",
  }),
  marketplace: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "The id of the marketplace the plugin comes from; absent for a plugin that ships with the app.",
  }),
}).annotate({
  description:
    "One marketplace plugin: whether it ships preinstalled by default, where onboarding offers it, whether it is installed on this Outer and, for a Space, on there, the build this computer runs, installation progress, and the person's grants.",
})
export type ProductPluginLifecycleProjection = Schema.Schema.Type<
  typeof ProductPluginLifecycleProjectionSchema
>

export const ProductPluginLifecycleSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
  productId: GatewayNonEmptyStringSchema,
  productName: GatewayNonEmptyStringSchema,
  space: Schema.NullOr(GatewayNonEmptyStringSchema),
  plugins: Schema.Array(ProductPluginLifecycleProjectionSchema),
  marketplaces: Schema.optional(Schema.Array(ProductPluginMarketplaceSchema)),
})
export type ProductPluginLifecycleSnapshot = Schema.Schema.Type<
  typeof ProductPluginLifecycleSnapshotSchema
>

export const ProductPluginLifecycleCommandInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
  commandId: GatewayNonEmptyStringSchema,
  reason: GatewayNonEmptyStringSchema,
  occurredAt: GatewayNonEmptyStringSchema,
  space: Schema.optional(SpaceTargetSchema),
  computers: Schema.optional(Schema.Array(SpacePluginComputerSchema)),
  grants: Schema.optional(SpacePluginGrantsSchema),
  purge: Schema.optional(Schema.Boolean).annotate({
    description:
      "With uninstall and no space: also delete the plugin's lines in every Space, each person's settings of it and its saved data. Without it, removing a plugin leaves its Space lines dormant, and installing it again restores them.",
  }),
}).annotate({
  description:
    "Turn a plugin on or off in a Space, or install or remove it on this Outer when space is omitted. Turning one on in a Space also installs it when an admin asks. grants records what the person allowed when turning it on, such as using saved passwords.",
})
export type ProductPluginLifecycleCommandInput = Schema.Schema.Type<
  typeof ProductPluginLifecycleCommandInputSchema
>

export const ProductPluginDownloadsInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
  occurredAt: GatewayNonEmptyStringSchema,
  space: Schema.optional(SpaceTargetSchema),
  computers: Schema.optional(Schema.Array(SpacePluginComputerSchema)),
  pluginIds: Schema.Array(GatewayNonEmptyStringSchema),
}).annotate({
  description:
    "Keep these marketplace plugins: each starts downloading at once in the background, is refused unless it matches its listed checksum, is installed on this Outer, and is turned on in the Space when space is given (computers names the computers a place plugin is for). Progress arrives as plugin.downloads.changed runtime events; failures retry quietly and a Retry (starting the download again) is offered only after the last quiet retry fails.",
})
export type ProductPluginDownloadsInput = Schema.Schema.Type<
  typeof ProductPluginDownloadsInputSchema
>

export const ProductPluginUpdatesInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
  occurredAt: GatewayNonEmptyStringSchema,
  pluginIds: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
}).annotate({
  description:
    "Update these installed plugins, or every installed plugin when pluginIds is omitted, to the newest build the marketplace lists for this Gateway, for every Space on this Outer; a Task-edited copy stays. Each update reports its progress as plugin.downloads.changed runtime events, and the answer comes once every update finished; one that failed is still offered, with its download failed and a retry offered.",
})
export type ProductPluginUpdatesInput = Schema.Schema.Type<
  typeof ProductPluginUpdatesInputSchema
>

export const ProductPluginRollbackInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
  occurredAt: GatewayNonEmptyStringSchema,
  pluginId: GatewayNonEmptyStringSchema,
}).annotate({
  description:
    "Go back to the earlier build of this marketplace plugin that this computer holds. It holds until the next Update or app update.",
})
export type ProductPluginRollbackInput = Schema.Schema.Type<
  typeof ProductPluginRollbackInputSchema
>

export const ProductPluginUpdateHistorySchema = Schema.Struct({
  updates: Schema.Array(
    Schema.Struct({
      at: GatewayNonEmptyStringSchema,
      computerId: GatewayNonEmptyStringSchema,
      moves: Schema.Array(
        Schema.Struct({
          pluginId: GatewayNonEmptyStringSchema,
          from: Sha256ContentAddressSchema,
          to: Sha256ContentAddressSchema,
        }),
      ),
    }),
  ),
}).annotate({
  description:
    "The update passes the computers of this Outer ran, newest first: when each ran, on which computer, and which plugins' builds it moved from what to what.",
})
export type ProductPluginUpdateHistory = Schema.Schema.Type<
  typeof ProductPluginUpdateHistorySchema
>

export const ProductPluginNamesSchema = Schema.Struct({
  plugins: Schema.Array(
    Schema.Struct({
      pluginId: GatewayNonEmptyStringSchema,
      name: Schema.String.annotate({
        description: "The name the person sees, such as Apple Linux VM.",
      }),
      description: Schema.NullOr(Schema.String),
      installed: Schema.Boolean,
    }),
  ),
}).annotate({
  description:
    "Every app this Outer offers, installed or not, by the id a draft or command names it with and the name the person sees.",
})
export type ProductPluginNames = Schema.Schema.Type<
  typeof ProductPluginNamesSchema
>

export const ProductPluginEditCopyInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
  occurredAt: GatewayNonEmptyStringSchema,
  space: SpaceTargetSchema,
}).annotate({
  description:
    "Make a copy of this plugin's build that Tasks in the Space can edit. The Space keeps running the installed build until a person approves a Task's edit, and from then on it runs that edit and updates leave it alone.",
})
export type ProductPluginEditCopyInput = Schema.Schema.Type<
  typeof ProductPluginEditCopyInputSchema
>

export const ProductPluginEditCopyResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
  pluginId: GatewayNonEmptyStringSchema,
  space: GatewayNonEmptyStringSchema,
  folderId: GatewayNonEmptyStringSchema,
  mentionHandle: GatewayNonEmptyStringSchema,
  checksum: Sha256ContentAddressSchema,
}).annotate({
  description:
    "The editable copy: the Folder a Task in the Space edits, and the build it was copied from.",
})
export type ProductPluginEditCopyResult = Schema.Schema.Type<
  typeof ProductPluginEditCopyResultSchema
>

export const ProductPluginMarketplaceCommandSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
    kind: Schema.Literal("add"),
    address: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
    kind: Schema.Literal("remove"),
    id: GatewayNonEmptyStringSchema,
  }),
]).annotate({
  identifier: "ProductPluginMarketplaceCommand",
  description:
    "Add a plugin marketplace by its address (an https:// URL, plain http:// on loopback or a Tailscale address, a GitHub repository as owner/name, or a folder on the Gateway's computer) or remove one by id. Its plugins are offered beside the product's, run as untrusted plugins, and are refused when the product's marketplace has a plugin with the same id. Removing a marketplace keeps its installed plugins but ends their updates.",
})
export type ProductPluginMarketplaceCommand = Schema.Schema.Type<
  typeof ProductPluginMarketplaceCommandSchema
>

export const ProductPluginLifecycleMutationResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION),
  action: Schema.Literals(["install", "uninstall", "enable", "disable"]),
  plugin: ProductPluginLifecycleProjectionSchema,
  waiting: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "Why a change to a Space has not landed yet: the computer that holds the Space's rules is not answering. The change is queued, and plugin shows the Space as it stands now.",
  }),
  runtime: Schema.NullOr(
    Schema.Struct({
      inventoryRevision: NonNegativeIntegerSchema,
      invalidatedPrincipals: Schema.Array(GatewayNonEmptyStringSchema),
      refreshedUserIds: Schema.Array(GatewayNonEmptyStringSchema),
      revokedGrantIds: Schema.Array(GatewayNonEmptyStringSchema),
    }),
  ),
})
export type ProductPluginLifecycleMutationResult = Schema.Schema.Type<
  typeof ProductPluginLifecycleMutationResultSchema
>
