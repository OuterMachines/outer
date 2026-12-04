import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "./common.js"

export const SPACE_LAST_MESSAGE_SCHEMA_VERSION =
  "space-last-message.v1" as const

export const SpaceLastMessageSchema = Schema.Struct({
  spaceSlug: GatewayNonEmptyStringSchema,
  lastMessageAt: Schema.NullOr(GatewayNonEmptyStringSchema),
})
export type SpaceLastMessage = Schema.Schema.Type<typeof SpaceLastMessageSchema>

export const SpaceLastMessageResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_LAST_MESSAGE_SCHEMA_VERSION),
  spaces: Schema.Array(SpaceLastMessageSchema),
})
export type SpaceLastMessageResult = Schema.Schema.Type<
  typeof SpaceLastMessageResultSchema
>
