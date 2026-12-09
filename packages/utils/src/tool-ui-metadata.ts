import { Schema } from "effect"

const nonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const toolUiStatusLabelsSchema = Schema.Struct({
  pending: Schema.optional(nonEmptyStringSchema),
  running: Schema.optional(nonEmptyStringSchema),
  completed: Schema.optional(nonEmptyStringSchema),
  error: Schema.optional(nonEmptyStringSchema),
}).annotate({ identifier: "ToolUiStatusLabels" })

export const toolUiBaseMetadataSchema = Schema.Struct({
  toolId: Schema.optional(nonEmptyStringSchema),
  group: Schema.optional(nonEmptyStringSchema),
}).annotate({ identifier: "ToolUiBaseMetadata" })

export const toolUiDescriptorMetadataSchema = Schema.Struct({
  toolId: Schema.optional(nonEmptyStringSchema),
  group: Schema.optional(nonEmptyStringSchema),
  rendererKey: Schema.optional(nonEmptyStringSchema),
  statusLabels: Schema.optional(toolUiStatusLabelsSchema),
}).annotate({ identifier: "ToolUiDescriptorMetadata" })

export const toolUiPartMetadataSchema = Schema.Struct({
  toolId: Schema.optional(nonEmptyStringSchema),
  group: Schema.optional(nonEmptyStringSchema),
  pluginId: Schema.optional(nonEmptyStringSchema),
  serviceId: Schema.optional(nonEmptyStringSchema),
  rendererKey: Schema.optional(nonEmptyStringSchema),
  statusLabels: Schema.optional(toolUiStatusLabelsSchema),
}).annotate({ identifier: "ToolUiPartMetadata" })

export const toolChromeMetadataSchema = Schema.Struct({
  icon: Schema.optional(nonEmptyStringSchema),
  title: Schema.optional(nonEmptyStringSchema),
  subtitle: Schema.optional(nonEmptyStringSchema),
}).annotate({ identifier: "ToolChromeMetadata" })

export type ToolUiBaseMetadata = Schema.Schema.Type<
  typeof toolUiBaseMetadataSchema
>

export type ToolUiDescriptorMetadata = Schema.Schema.Type<
  typeof toolUiDescriptorMetadataSchema
>

export type ToolUiPartMetadata = Schema.Schema.Type<
  typeof toolUiPartMetadataSchema
>

export type ToolChromeMetadata = Schema.Schema.Type<
  typeof toolChromeMetadataSchema
>
