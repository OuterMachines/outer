import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import { Context as EffectContext, Schema } from "effect"
import type { GatewayServiceEffect } from "./common.js"
import {
  GatewayNonEmptyStringSchema,
  GatewayOptionalRecordSchema,
  GatewayRecordSchema,
} from "./common.js"
import { TaskViewSchema } from "./task.js"

const CommandPromptPartInputSchema = GatewayRecordSchema

export const GatewayCommandSurfaceSchema = Schema.Literals([
  "palette",
  "prompt",
])

export const GatewayCommandSourceSchema = Schema.Literals([
  "command",
  "skill",
  "service",
])

export const GatewayCommandRequirementSchema = Schema.Literals([
  "source_thread",
  "source_thread_history",
  "ui.side_panel",
])

export const GatewayCommandPromptTemplateActionSchema = Schema.Struct({
  type: Schema.Literal("prompt.template"),
})

/**
 * Task command actions are the first-party command substrate. They let palette
 * and prompt commands inspect Task without creating an invisible
 * Session product object. No command action creates Task: a text-first send
 * is one Intent Ingress submission to the sole accepted-turn writer, so the
 * predecessor "task.submit" form action does not exist.
 */
export const GatewayCommandTaskInspectActionSchema = Schema.Struct({
  type: Schema.Literal("task.inspect"),
  limit: Schema.optional(Schema.Number),
})

export const GatewayCommandPluginInstallActionSchema = Schema.Struct({
  type: Schema.Literal("plugin.install"),
})

export const GatewayCommandContributionEnableActionSchema = Schema.Struct({
  type: Schema.Literal("contribution.enable"),
})

export const GatewayCommandCatalogKindSchema = Schema.Literals([
  "plugins",
  "contributions",
  "tools",
  "skills",
  "mcps",
  "apps",
])

export const GatewayCommandCatalogListActionSchema = Schema.Struct({
  type: Schema.Literal("catalog.list"),
  kind: GatewayCommandCatalogKindSchema,
})

export const GatewayCommandActionTypeSchema = Schema.Literals([
  "prompt.template",
  "task.inspect",
  "plugin.install",
  "contribution.enable",
  "catalog.list",
])
const CommandsProviderIdSchema = GatewayNonEmptyStringSchema

export const GatewayCommandEntrypointSchema = Schema.Union([
  Schema.StructWithRest(
    Schema.Struct({
      kind: Schema.Literal("prompt"),
      actionType: GatewayCommandActionTypeSchema,
    }),
    [GatewayRecordSchema],
  ),
  Schema.StructWithRest(
    Schema.Struct({
      kind: Schema.Literal("no-view"),
      actionType: GatewayCommandActionTypeSchema,
    }),
    [GatewayRecordSchema],
  ),
  Schema.StructWithRest(
    Schema.Struct({
      kind: Schema.Literal("view"),
      providerId: CommandsProviderIdSchema,
    }),
    [GatewayRecordSchema],
  ),
])

export const GatewayCommandActionSchema = Schema.Union([
  GatewayCommandPromptTemplateActionSchema,
  GatewayCommandTaskInspectActionSchema,
  GatewayCommandPluginInstallActionSchema,
  GatewayCommandContributionEnableActionSchema,
  GatewayCommandCatalogListActionSchema,
])

const GatewayCommandInfoFields = {
  id: GatewayNonEmptyStringSchema,
  name: GatewayNonEmptyStringSchema,
  title: Schema.String,
  description: Schema.optional(Schema.String),
  source: GatewayCommandSourceSchema,
  surfaces: Schema.Array(GatewayCommandSurfaceSchema),
  requirements: Schema.optional(Schema.Array(GatewayCommandRequirementSchema)),
  action: GatewayCommandActionSchema,
}

export const GatewayCommandInfoSchema = Schema.StructWithRest(
  Schema.Struct(GatewayCommandInfoFields),
  [GatewayRecordSchema],
)

export const GatewayCommandDefinitionSchema = Schema.StructWithRest(
  Schema.Struct({
    ...GatewayCommandInfoFields,
    entrypoint: GatewayCommandEntrypointSchema,
  }),
  [GatewayRecordSchema],
)
const CommandsSpaceSlugSchema = GatewayNonEmptyStringSchema
const CommandsTaskIdSchema = GatewayNonEmptyStringSchema
const CommandsOptionalChannelIdSchema = Schema.optional(Schema.String)
const CommandsOptionalSpaceSlugSchema = Schema.optional(Schema.String)
const CommandsOptionalSpaceIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const CommandsOptionalThreadIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)

export const CommandListInputSchema = Schema.Struct({
  surface: Schema.optional(GatewayCommandSurfaceSchema),
  sessionId: Schema.optional(Schema.Never),
  threadId: CommandsOptionalThreadIdSchema,
  spaceSlug: CommandsOptionalSpaceSlugSchema,
  spaceId: CommandsOptionalSpaceIdSchema,
  channelId: CommandsOptionalChannelIdSchema,
  chatJid: Schema.optional(Schema.String),
})
const CommandsOptionalAgentIdSchema = Schema.optional(Schema.Never)

export const CommandExecuteInputSchema = Schema.Struct({
  surface: Schema.optional(GatewayCommandSurfaceSchema),
  command: GatewayNonEmptyStringSchema,
  arguments: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.Never),
  threadId: CommandsOptionalThreadIdSchema,
  spaceSlug: CommandsOptionalSpaceSlugSchema,
  spaceId: CommandsOptionalSpaceIdSchema,
  channelId: CommandsOptionalChannelIdSchema,
  chatJid: Schema.optional(Schema.String),
  itemID: Schema.optional(Schema.String),
  idempotencyKey: Schema.optional(Schema.String),
  agentId: CommandsOptionalAgentIdSchema,
  agentLabel: Schema.optional(Schema.Never),
  roleRef: Schema.optional(Schema.Never),
  roleLabel: Schema.optional(Schema.Never),
  executionSelection: Schema.optional(ExecutionSelectionTupleSchema),
  crawl: Schema.optional(Schema.Boolean),
  parts: Schema.optional(Schema.Array(CommandPromptPartInputSchema)),
  metadata: GatewayOptionalRecordSchema,
})
const CommandsUserIdSchema = GatewayNonEmptyStringSchema

export const CommandCatalogListInputSchema = Schema.Struct({
  userId: CommandsUserIdSchema,
})

export const GatewayCommandHandlerRegistrationSchema = Schema.StructWithRest(
  Schema.Struct({
    actionType: GatewayCommandActionTypeSchema,
  }),
  [GatewayRecordSchema],
)
export const GatewayCommandSurfaceProjectionSchema = Schema.StructWithRest(
  Schema.Struct({
    surface: Schema.optional(GatewayCommandSurfaceSchema),
    commands: Schema.Array(GatewayCommandDefinitionSchema),
    hasThread: Schema.Boolean,
    hasTranscriptHistory: Schema.Boolean,
  }),
  [GatewayRecordSchema],
)

export const GatewayCommandExecutionRequestSchema = Schema.StructWithRest(
  Schema.Struct({
    command: GatewayCommandDefinitionSchema,
    input: CommandExecuteInputSchema,
  }),
  [GatewayRecordSchema],
)
const CommandsNullableSpaceSlugSchema = Schema.NullOr(Schema.String)

export const CommandListResultSchema = Schema.StructWithRest(
  Schema.Struct({
    sessionId: Schema.optional(Schema.Never),
    spaceSlug: CommandsNullableSpaceSlugSchema,
    commands: Schema.Array(GatewayCommandInfoSchema),
  }),
  [GatewayRecordSchema],
)
const CommandsAddressSchema = GatewayNonEmptyStringSchema

export const CommandTaskSubmittedResultSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("task.submitted"),
    accepted: Schema.Literal(true),
    taskId: CommandsTaskIdSchema,
    address: CommandsAddressSchema,
    task: TaskViewSchema,
    message: Schema.String,
  }),
  [GatewayRecordSchema],
)

export const CommandTaskInspectedResultSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("task.inspected"),
    spaceSlug: CommandsSpaceSlugSchema,
    limit: Schema.Number,
    task: Schema.Array(TaskViewSchema),
    message: Schema.String,
  }),
  [GatewayRecordSchema],
)

const CommandsPluginIdSchema = GatewayNonEmptyStringSchema

export const CommandPluginInstalledResultSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("plugin.installed"),
    pluginId: CommandsPluginIdSchema,
    status: Schema.Literal("active"),
    queuedForProcessorRun: Schema.Boolean,
    message: Schema.String,
  }),
  [GatewayRecordSchema],
)
const CommandsContributionIdSchema = GatewayNonEmptyStringSchema

export const CommandContributionEnabledResultSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("contribution.enabled"),
    contributionId: CommandsContributionIdSchema,
    spaceSlug: CommandsSpaceSlugSchema,
    queuedForProcessorRun: Schema.Boolean,
    message: Schema.String,
  }),
  [GatewayRecordSchema],
)

export const CommandCatalogListedItemSchema = Schema.StructWithRest(
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    name: Schema.String,
    description: Schema.optional(Schema.NullOr(Schema.String)),
    status: Schema.optional(Schema.NullOr(Schema.String)),
    enabled: Schema.optional(Schema.Boolean),
    installed: Schema.optional(Schema.Boolean),
    source: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  [GatewayRecordSchema],
)

export const CommandCatalogListedResultSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("catalog.listed"),
    kind: GatewayCommandCatalogKindSchema,
    filter: GatewayNonEmptyStringSchema,
    spaceSlug: CommandsSpaceSlugSchema,
    items: Schema.Array(CommandCatalogListedItemSchema),
    message: Schema.String,
  }),
  [GatewayRecordSchema],
)
export const CommandExecuteResultSchema = Schema.Union([
  CommandTaskSubmittedResultSchema,
  CommandTaskInspectedResultSchema,
  CommandPluginInstalledResultSchema,
  CommandContributionEnabledResultSchema,
  CommandCatalogListedResultSchema,
])

export const GatewayCommandExecutionResultSchema = CommandExecuteResultSchema

export type GatewayCommandSurface = Schema.Schema.Type<
  typeof GatewayCommandSurfaceSchema
>
export type GatewayCommandInfo = Schema.Schema.Type<
  typeof GatewayCommandInfoSchema
>
export type GatewayCommandAction = Schema.Schema.Type<
  typeof GatewayCommandActionSchema
>
export type GatewayCommandRequirement = Schema.Schema.Type<
  typeof GatewayCommandRequirementSchema
>
export type GatewayCommandActionType = Schema.Schema.Type<
  typeof GatewayCommandActionTypeSchema
>
export type GatewayCommandEntrypoint = Schema.Schema.Type<
  typeof GatewayCommandEntrypointSchema
>
export type GatewayCommandDefinition = Schema.Schema.Type<
  typeof GatewayCommandDefinitionSchema
>
export type GatewayCommandHandlerRegistration = Schema.Schema.Type<
  typeof GatewayCommandHandlerRegistrationSchema
>
export type GatewayCommandSurfaceProjection = Schema.Schema.Type<
  typeof GatewayCommandSurfaceProjectionSchema
>
export type GatewayCommandExecutionRequest = Schema.Schema.Type<
  typeof GatewayCommandExecutionRequestSchema
>
export type GatewayCommandExecutionResult = Schema.Schema.Type<
  typeof GatewayCommandExecutionResultSchema
>
export type GatewayCommandCatalogKind = Schema.Schema.Type<
  typeof GatewayCommandCatalogKindSchema
>
export type CommandListInput = Schema.Schema.Type<typeof CommandListInputSchema>
export type CommandExecuteInput = Schema.Schema.Type<
  typeof CommandExecuteInputSchema
>
export type CommandCatalogListInput = Schema.Schema.Type<
  typeof CommandCatalogListInputSchema
>
export type CommandListResult = Schema.Schema.Type<
  typeof CommandListResultSchema
>
export type CommandExecuteResult = Schema.Codec.Encoded<
  typeof CommandExecuteResultSchema
>
export type CommandRegistryServiceApi = {
  readonly list: (
    input: CommandListInput,
  ) => GatewayServiceEffect<CommandListResult>
}

export type CommandExecutionServiceApi = {
  readonly execute: (
    input: CommandExecuteInput,
  ) => GatewayServiceEffect<CommandExecuteResult>
}

export class CommandRegistryService extends EffectContext.Service<
  CommandRegistryService,
  CommandRegistryServiceApi
>()("@outer/gate/CommandRegistryService") {}

export class CommandExecutionService extends EffectContext.Service<
  CommandExecutionService,
  CommandExecutionServiceApi
>()("@outer/gate/CommandExecutionService") {}
