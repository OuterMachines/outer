import { Schema } from "effect"

export const IMAGE_REFERENCES_MAX = 5

export const ImageSelectionModeSchema = Schema.Literals([
  "auto",
  "none",
  "selected",
])

export const ImageServiceModelSchema = Schema.Struct({
  modelId: Schema.String,
  displayName: Schema.String,
})

export const ImageServiceRecordSchema = Schema.Struct({
  imageServiceId: Schema.String,
  pluginId: Schema.String,
  pluginDisplayName: Schema.String,
  displayName: Schema.String,
  description: Schema.optional(Schema.String),
  models: Schema.optional(Schema.Array(ImageServiceModelSchema)),
  defaultModel: Schema.optional(Schema.String),
  status: Schema.Literals(["available", "unavailable"]),
  available: Schema.Boolean,
  reason: Schema.optional(Schema.String),
}).annotate({
  identifier: "ImageServiceRecord",
  description:
    "One image service a plugin supplies: its id, its plugin, its models and whether it can make images for the person now, with the reason when it cannot.",
})
export type ImageServiceRecord = Schema.Schema.Type<
  typeof ImageServiceRecordSchema
>

export const ImageSelectionSchema = Schema.Struct({
  selectedImageServiceId: Schema.NullOr(Schema.String),
  selectionMode: ImageSelectionModeSchema,
  services: Schema.Array(ImageServiceRecordSchema),
  fallback: Schema.optional(Schema.String).annotate({
    description:
      "Why images use another service than the one chosen for this Space: the chosen one is unavailable here. Absent when they use the chosen one.",
  }),
}).annotate({
  identifier: "ImageSelection",
  description:
    "The image services the person's plugins supply and the one a Space's agent makes images with: selected names it, none makes none, and auto takes the first available.",
})
export type ImageSelection = Schema.Schema.Type<typeof ImageSelectionSchema>

export const IMAGE_MCP_METHOD = "outer/image"

export const McpImageRequestSchema = Schema.Struct({
  callId: Schema.NonEmptyString,
  prompt: Schema.NonEmptyString,
  transparentBackground: Schema.optional(Schema.Boolean),
  referenceImagePaths: Schema.optional(
    Schema.Array(Schema.NonEmptyString).check(
      Schema.isMaxLength(IMAGE_REFERENCES_MAX),
    ),
  ),
  place: Schema.optional(Schema.NonEmptyString),
}).annotate({
  identifier: "McpImageRequest",
  description:
    "A plugin MCP server can request one image from the Task’s Space with a prompt and up to five reference images. Paths are absolute or relative to the Task folder. The Gateway looks in the named Place. If none is named, it checks the folder where the Attempt runs and then the selected Place. It never follows links. It saves the image under .outer/files/ where the Attempt runs. The active call ID identifies the Task and person. The request cannot select a Space, person or service.",
})
export type McpImageRequest = Schema.Schema.Type<typeof McpImageRequestSchema>

export const ImageMadeSchema = Schema.Struct({
  path: Schema.NonEmptyString,
  mimeType: Schema.NonEmptyString,
  sizeBytes: Schema.Number,
  model: Schema.String,
  imageServiceId: Schema.String,
}).annotate({
  identifier: "ImageMade",
  description:
    "An image the Space's image service made for a Task: its path relative to the Task's folder, its media type and size, and the model and service that made it.",
})
export type ImageMade = Schema.Schema.Type<typeof ImageMadeSchema>
