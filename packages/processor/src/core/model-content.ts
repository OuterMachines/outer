import { Option, Schema } from "effect"
import type { ProcessorPlainValue } from "./types.js"

const ProcessorModelImageDetailSchema = Schema.Literals(["auto", "low", "high"])

const ProcessorModelInputTextContentSchema = Schema.Struct({
  type: Schema.Literal("input_text"),
  text: Schema.String,
})

const ProcessorModelInputImageContentSchema = Schema.Struct({
  type: Schema.Literal("input_image"),
  imageUrl: Schema.NonEmptyString,
  mime: Schema.NonEmptyString,
  detail: Schema.optional(ProcessorModelImageDetailSchema),
})

const ProcessorAttachmentRefKindSchema = Schema.Literals([
  "file",
  "image",
  "audio",
  "resource",
])

const ProcessorAttachmentRefSchema = Schema.Struct({
  type: Schema.Literal("attachment"),
  attachmentId: Schema.NonEmptyString,
  kind: ProcessorAttachmentRefKindSchema,
  mime: Schema.String,
  filename: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  source: Schema.optional(Schema.Unknown),
})

export const ProcessorModelContentSchema = Schema.Union([
  ProcessorModelInputTextContentSchema,
  ProcessorModelInputImageContentSchema,
])

export type ProcessorAttachmentRef = Schema.Schema.Type<
  typeof ProcessorAttachmentRefSchema
>
export type ProcessorModelInputTextContent = Schema.Schema.Type<
  typeof ProcessorModelInputTextContentSchema
>
export type ProcessorModelInputImageContent = Schema.Schema.Type<
  typeof ProcessorModelInputImageContentSchema
>
export type ProcessorModelContent = Schema.Schema.Type<
  typeof ProcessorModelContentSchema
>

export const TOOL_FILE_REFERENCE_PREFIX = "outer-tool-file:"
export const TOOL_RESULT_IMAGE_MAX_BYTES = 3_932_160
export const TOOL_RESULT_IMAGES_MAX = 8
export const TOOL_RESULT_IMAGES_MAX_TOTAL_BYTES = 12_582_912
export const TURN_IMAGES_MAX = 20
export const TURN_IMAGES_MAX_TOTAL_BYTES = 8_388_608
export const REQUEST_IMAGES_MAX = 20
export const REQUEST_IMAGES_AGED_STEP = 10
export const REQUEST_IMAGES_MAX_TOTAL_BYTES = 8_388_608
export const REQUEST_IMAGES_AGED_STEP_BYTES = 4_194_304

export function toolFileReference(path: string): string {
  return `${TOOL_FILE_REFERENCE_PREFIX}${path}`
}

export function toolFileReferencePath(url: string): string | undefined {
  return url.startsWith(TOOL_FILE_REFERENCE_PREFIX)
    ? url.slice(TOOL_FILE_REFERENCE_PREFIX.length)
    : undefined
}

const decodeModelContentOption = Schema.decodeUnknownOption(
  ProcessorModelContentSchema,
)

export function decodeProcessorModelContentOption(
  value: ProcessorPlainValue,
): Option.Option<ProcessorModelContent> {
  return decodeModelContentOption(value)
}
