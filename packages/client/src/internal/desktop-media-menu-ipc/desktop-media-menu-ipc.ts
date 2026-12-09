import { Schema } from "effect"

export const clientMediaMenuChannel = "outer:client:media-menu:open"

export const ClientMediaMenuRequestSchema = Schema.Struct({
  kind: Schema.Literals(["image", "video"]),
  name: Schema.NonEmptyString,
  mediaType: Schema.String,
  bytes: Schema.Uint8Array,
})
export type ClientMediaMenuRequest = typeof ClientMediaMenuRequestSchema.Type
