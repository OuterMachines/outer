import { SpaceIdentityPatchSchema } from "@outer/gate/contracts/spaces"
import { SpaceMessageActionOperationSchema } from "@outer/gate/contracts/space-messages"
import { AccountFolderDefinitionSchema } from "@outer/gate/contracts/account-folders"
import { ConfigDraftPersonSubmissionFields } from "@outer/gate/contracts/config-draft"
import {
  ComputerRemoveInputSchema,
  ComputerJoinInputSchema,
  ComputerJoinStartedSchema,
  ComputerUpdateOuterInputSchema,
  ComputerJoinStatusInputSchema,
  ComputerJoinStatusSchema,
  ComputerPairingOverviewSchema,
} from "@outer/gate/contracts/computer-pairing"
import {
  FolderAuthoritySchema,
  FolderCaptureSourceSchema,
  SpaceFolderAttachmentInputSchema,
  SpaceFolderKindListResultSchema,
  SpaceFolderRevocationInputSchema,
  SpaceFolderIdSchema,
} from "@outer/gate/contracts/space-folders"
import { Schema } from "effect"

const executionOperations = SpaceMessageActionOperationSchema.pipe(
  Schema.toTaggedUnion("kind"),
).cases

export const AppSpaceExecutionSettingsInputSchema = Schema.Union([
  executionOperations.configure_place_permissions,
  executionOperations.configure_web_access,
  executionOperations.configure_computer_ports,
  executionOperations.select_execution,
  executionOperations.set_defaults,
  executionOperations.clear_defaults,
  executionOperations.attach_place,
  executionOperations.detach_place,
  executionOperations.set_default_place,
  executionOperations.set_place_order,
  executionOperations.set_manager_computers,
  executionOperations.configure_place,
  executionOperations.retry_vm_setup,
])

export const APP_MANAGEMENT_SCOPES = [
  "folders.read",
  "folders.manage",
  "computers.read",
  "computers.manage",
  "product-plugins.read",
  "product-plugins.manage",
  "providers.read",
  "providers.manage",
  "devices.manage",
  "secrets.manage",
] as const

export const AppFolderEntrySchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  displayName: Schema.String,
  mentionHandle: Schema.String,
  kindId: Schema.String,
  family: Schema.String,
  owned: Schema.Boolean,
  generation: Schema.Int,
  spaceIds: Schema.Array(Schema.String),
  authority: Schema.optional(FolderAuthoritySchema),
  source: Schema.optional(FolderCaptureSourceSchema),
  preparation: Schema.optional(
    Schema.Struct({
      state: Schema.Literals(["preparing", "failed"]),
      message: Schema.optional(Schema.String),
    }),
  ),
})

export const AppFoldersSnapshotSchema = Schema.Struct({
  folders: Schema.Array(AppFolderEntrySchema),
  kinds: SpaceFolderKindListResultSchema.fields.kinds,
})
export type AppFoldersSnapshot = typeof AppFoldersSnapshotSchema.Type
export type AppFolderEntry = typeof AppFolderEntrySchema.Type

export const AppConfigDraftSubmitInputSchema = Schema.Struct(
  ConfigDraftPersonSubmissionFields,
).annotate({
  identifier: "AppConfigDraftSubmitInput",
  description:
    "A drafted change the paired app's person submits: the Gateway applies it as the person and answers its card.",
})
export type AppConfigDraftSubmitInput =
  typeof AppConfigDraftSubmitInputSchema.Type

export const AppFolderCreateInputSchema = Schema.Struct({
  definition: AccountFolderDefinitionSchema,
  attachTo: Schema.Array(Schema.String),
})

export const AppFolderCommandSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    definition: AccountFolderDefinitionSchema,
  }),
  Schema.Struct({
    action: Schema.Literals(["attach", "detach"]),
    input: SpaceFolderAttachmentInputSchema,
  }),
  Schema.Struct({
    action: Schema.Literal("remove"),
    input: SpaceFolderRevocationInputSchema,
  }),
])
export type AppFolderCommand = typeof AppFolderCommandSchema.Type

export const AppFolderCommandResultSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
})

export const AppComputerCommandSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("update"),
    input: ComputerUpdateOuterInputSchema,
  }),
  Schema.Struct({
    action: Schema.Literal("remove"),
    input: ComputerRemoveInputSchema,
  }),
  Schema.Struct({
    action: Schema.Literal("join"),
    input: ComputerJoinInputSchema,
  }),
  Schema.Struct({
    action: Schema.Literal("join-status"),
    input: ComputerJoinStatusInputSchema,
  }),
])
export type AppComputerCommand = typeof AppComputerCommandSchema.Type

export const AppComputerCommandResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("updated"),
    overview: ComputerPairingOverviewSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("joining"),
    join: ComputerJoinStartedSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("join-status"),
    join: ComputerJoinStatusSchema,
  }),
])

export const AppSpaceProfilePatchSchema = Schema.Struct({
  ...SpaceIdentityPatchSchema.fields,
  description: Schema.optional(Schema.NullOr(Schema.String)),
})
