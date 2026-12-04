import { Schema } from "effect"

export const FOLDER_INSTRUCTIONS_DEFAULT_MAX_BYTES = 32_768
export const FOLDER_INSTRUCTIONS_LARGEST_MAX_BYTES = 262_144

export const FolderInstructionsMaxBytesSchema = Schema.Int.check(
  Schema.isBetween({
    minimum: 0,
    maximum: FOLDER_INSTRUCTIONS_LARGEST_MAX_BYTES,
  }),
)
