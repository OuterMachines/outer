import { Schema } from "effect"
import type { BoundedJsonSchema } from "#services/trigger/protocol"

export const TRIGGER_DELIVERED_FILES_MAX = 100
export const TRIGGER_DELIVERED_TRANSCRIPT_MAX_LENGTH = 16_384
export const TRIGGER_DELIVERED_UNTRANSCRIBED_MAX_LENGTH = 1_024

export const TriggerDeliveredFileSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  mediaType: Schema.NonEmptyString,
  sizeBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  sha256: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  placeholder: Schema.optional(Schema.String),
  transcript: Schema.optional(Schema.String),
  untranscribed: Schema.optional(Schema.String),
})
export type TriggerDeliveredFile = Schema.Schema.Type<
  typeof TriggerDeliveredFileSchema
>

export const triggerDeliveredFilesJsonSchema = {
  type: "array",
  maxItems: TRIGGER_DELIVERED_FILES_MAX,
  items: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 160 },
      mediaType: { type: "string", minLength: 1, maxLength: 255 },
      sizeBytes: { type: "integer", minimum: 0 },
      sha256: {
        type: "string",
        maxLength: 71,
        pattern: "^sha256:[a-f0-9]{64}$",
      },
      placeholder: { type: "string", maxLength: 512 },
      transcript: {
        type: "string",
        maxLength: TRIGGER_DELIVERED_TRANSCRIPT_MAX_LENGTH,
      },
      untranscribed: {
        type: "string",
        maxLength: TRIGGER_DELIVERED_UNTRANSCRIBED_MAX_LENGTH,
      },
    },
    required: ["name", "mediaType", "sizeBytes", "sha256"],
    additionalProperties: false,
  },
} as const satisfies BoundedJsonSchema
