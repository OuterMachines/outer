import {
  SpaceExecutionDefaultsSchema,
  SpaceExecutionCatalogSchema,
} from "@outer/gate/contracts/execution-selection"
import {
  ProcessorAccountImportSourceSchema,
  ProcessorSetupImportSkipReasonSchema,
  ProcessorSetupStatusSchema,
} from "@outer/gate/contracts/processor-setup"
import { SpaceExecutionSetupSchema } from "@outer/gate/contracts/space-messages"
import {
  ProductPluginInstallationPhaseSchema,
  ProductPluginMarketplaceSchema,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import { SpaceIdentityPatchSchema } from "@outer/gate/contracts/spaces"
import {
  UserSetupStateSchema,
  UserSetupStateUpdateCommandSchema,
} from "@outer/gate/contracts/user-setup"
import { GatewayProviderAuthStepSchema } from "@outer/gate/contracts/users-auth"
import { Schema } from "effect"

import { PluginsCatalogSchema } from "#internal/plugins-contract"

export const OUTER_SETUP_FLOW_VERSION = 1

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))

export const SetupSpaceIdentityPatchSchema = Schema.Struct({
  displayName: SpaceIdentityPatchSchema.fields.displayName,
  spaceAvatar: SpaceIdentityPatchSchema.fields.spaceAvatar,
  spaceColor: SpaceIdentityPatchSchema.fields.spaceColor,
})
export type SetupSpaceIdentityPatch = typeof SetupSpaceIdentityPatchSchema.Type

const SetupAgentOrderSchema = Schema.Array(
  Schema.Struct({
    processorId: NonEmptyString,
    providerIds: Schema.Array(NonEmptyString),
  }),
)
export type SetupAgentOrder = typeof SetupAgentOrderSchema.Type

export const SetupMainSpaceSchema = Schema.Struct({
  slug: NonEmptyString,
  name: Schema.String,
  avatar: Schema.NullOr(Schema.String),
  color: Schema.NullOr(Schema.String),
  execution: Schema.NullOr(SpaceExecutionSetupSchema),
  catalog: Schema.optional(SpaceExecutionCatalogSchema),
  agentOrder: Schema.optional(SetupAgentOrderSchema),
  pluginIds: Schema.optional(Schema.Array(NonEmptyString)),
})
export type SetupMainSpace = typeof SetupMainSpaceSchema.Type

const SetupPluginsSchema = Schema.Struct({
  catalog: PluginsCatalogSchema,
  defaults: Schema.Array(NonEmptyString),
  selected: Schema.Array(NonEmptyString),
  downloading: Schema.Array(NonEmptyString),
  installing: Schema.optional(Schema.Array(NonEmptyString)),
  installationMessage: Schema.optional(Schema.String),
  installationProgress: Schema.optional(
    Schema.Array(
      Schema.Struct({
        pluginId: NonEmptyString,
        installingPluginId: Schema.optional(NonEmptyString),
        phase: ProductPluginInstallationPhaseSchema,
        prepared: Schema.Boolean,
      }),
    ),
  ),
  failures: Schema.optional(
    Schema.Array(
      Schema.Struct({ pluginId: NonEmptyString, message: Schema.String }),
    ),
  ),
  marketplaces: Schema.optional(Schema.Array(ProductPluginMarketplaceSchema)),
  started: Schema.Boolean,
})
export type SetupPlugins = typeof SetupPluginsSchema.Type

export const SetupProcessorsSnapshotSchema = Schema.Struct({
  status: ProcessorSetupStatusSchema,
  plugins: Schema.optional(SetupPluginsSchema),
  imported: Schema.NullOr(
    Schema.Struct({
      importedProviderIds: Schema.Array(NonEmptyString),
      skipped: Schema.Array(
        Schema.Struct({
          providerId: NonEmptyString,
          reason: ProcessorSetupImportSkipReasonSchema,
        }),
      ),
    }),
  ),
})
export type SetupProcessorsSnapshot = typeof SetupProcessorsSnapshotSchema.Type

export const OuterClientSetupUnavailable = Schema.TaggedStruct(
  "OuterClientSetupUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals([
      "setup-unavailable",
      "request-refused",
      "response-malformed",
      "not-found",
    ]),
    message: Schema.NullOr(Schema.String),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientSetupUnavailable =
  typeof OuterClientSetupUnavailable.Type

export const setupUnavailable = (
  reason: OuterClientSetupUnavailable["reason"],
  message: string | null = null,
): OuterClientSetupUnavailable => ({
  _tag: "OuterClientSetupUnavailable",
  version: 1,
  reason,
  message,
  redacted: true,
})

const SetupStateCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("state") }),
  Schema.Struct({
    kind: Schema.Literal("update_state"),
    command: UserSetupStateUpdateCommandSchema,
  }),
])

export const SetupProcessorsCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("processors") }),
  Schema.Struct({ kind: Schema.Literal("refresh_marketplaces") }),
  Schema.Struct({
    kind: Schema.Literal("download_plugins"),
    pluginIds: Schema.Array(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("import_accounts"),
    source: ProcessorAccountImportSourceSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_plugin_enabled"),
    pluginId: NonEmptyString,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("install_plugin"),
    pluginId: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("retry_download"),
    pluginId: NonEmptyString,
    packId: NonEmptyString,
    entrypoint: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("connect_token"),
    providerId: NonEmptyString,
    token: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("connect_api_key"),
    providerId: NonEmptyString,
    apiKey: NonEmptyString,
  }),
])
export type SetupProcessorsCommand = typeof SetupProcessorsCommandSchema.Type

export const SetupSignInCommandSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("start_sign_in"),
    providerId: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("poll_sign_in"),
    providerId: NonEmptyString,
    loginId: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("cancel_sign_in"),
    providerId: NonEmptyString,
    loginId: NonEmptyString,
  }),
])
export type SetupSignInCommand = typeof SetupSignInCommandSchema.Type

export const SetupSignInSchema = Schema.Struct({
  providerId: NonEmptyString,
  step: Schema.NullOr(GatewayProviderAuthStepSchema),
  processors: Schema.optional(SetupProcessorsSnapshotSchema),
})
export type SetupSignIn = typeof SetupSignInSchema.Type

export const SetupMainCommandSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("main"),
    includeModels: Schema.optional(Schema.Boolean),
    models: Schema.optional(Schema.Literal("all")),
  }),
  Schema.Struct({
    kind: Schema.Literal("save_main"),
    includeModels: Schema.optional(Schema.Boolean),
    slug: NonEmptyString,
    patch: Schema.NullOr(SetupSpaceIdentityPatchSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("set_main_defaults"),
    slug: NonEmptyString,
    defaults: SpaceExecutionDefaultsSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_person_name"),
    name: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_main_plugins"),
    slug: NonEmptyString,
    pluginIds: Schema.Array(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("set_main_agent_order"),
    slug: NonEmptyString,
    order: SetupAgentOrderSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_agent_dictation"),
    service: Schema.NullOr(NonEmptyString),
  }),
])
export type SetupMainCommand = typeof SetupMainCommandSchema.Type

export const SetupCommandSchema = Schema.Union([
  ...SetupStateCommandSchema.members,
  ...SetupProcessorsCommandSchema.members,
  ...SetupSignInCommandSchema.members,
  ...SetupMainCommandSchema.members,
])
export type SetupCommand = typeof SetupCommandSchema.Type

export const SetupGateStateSchema = Schema.Union([
  UserSetupStateSchema,
  Schema.Struct({ status: Schema.Literal("arriving") }),
  Schema.Struct({ status: Schema.Literal("arrived"), main: NonEmptyString }),
])

export const SetupResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("gate"), gate: SetupGateStateSchema }),
  Schema.Struct({ kind: Schema.Literal("state"), state: UserSetupStateSchema }),
  Schema.Struct({
    kind: Schema.Literal("processors"),
    snapshot: SetupProcessorsSnapshotSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("main"), main: SetupMainSpaceSchema }),
  Schema.Struct({
    kind: Schema.Literal("sign_in"),
    signIn: SetupSignInSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientSetupUnavailable,
  }),
])
export type SetupResult = typeof SetupResultSchema.Type
