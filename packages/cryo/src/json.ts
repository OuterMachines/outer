import { Schema } from "effect"

export type CryoJsonValue = Schema.Json
export type CryoJsonObject = Schema.JsonObject
export type CryoStore = Record<string, CryoJsonValue>

export const decodeJsonValue = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Json),
)

export const decodeJsonObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.JsonObject),
)

export const decodeJsonString = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.String),
)

export const isJsonObject = Schema.is(Schema.JsonObject)
