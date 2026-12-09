import { Schema } from "effect"

import { Protocol } from "#services/protocol/index"

export const RuntimeImageReferenceSchema = Schema.Struct({
  path: Schema.String,
  mimeType: Schema.String,
})

export const RuntimeImageInputSchema = Schema.Struct({
  prompt: Schema.String,
  transparentBackground: Schema.optional(Schema.Boolean),
  references: Schema.optional(Schema.Array(RuntimeImageReferenceSchema)),
  model: Schema.optional(Schema.String),
  outputDirectory: Schema.String,
})

export const RuntimeImageResultSchema = Schema.Struct({
  path: Schema.String,
  mimeType: Schema.String,
  model: Schema.String,
  backend: Schema.String,
  revisedPrompt: Schema.optional(Schema.String),
})

export const ImageProtocol = Protocol.make({
  id: "outer.image",
  version: "1.0.0",
  summary: "Makes an image from a prompt, or edits reference images.",
  operations: {
    makeImage: {
      summary:
        "Make one image from a prompt and any reference images, and write it into the output directory.",
      request: RuntimeImageInputSchema,
      response: RuntimeImageResultSchema,
    },
  },
  authority: [
    {
      kind: "fs",
      access: "read",
      path: { kind: "parameter", parameter: "referenceImagePaths" },
    },
    {
      kind: "fs",
      access: "read_write",
      path: { kind: "parameter", parameter: "outputDirectory" },
    },
    { kind: "model_spend" },
  ],
})

export {
  RuntimeImageService,
  type RuntimeImageInput,
  type RuntimeImageReference,
  type RuntimeImageResult,
  type RuntimeImageServiceApi,
} from "#services/image/service"
