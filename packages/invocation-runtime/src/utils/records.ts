import { Schema } from "effect"

export const plainObjectSchema = Schema.Record(Schema.String, Schema.Unknown)
