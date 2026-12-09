import { Schema } from "effect"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))

export const GatewayIdentitySchema = Schema.Struct({
  id: NonEmptyTrimmedString,
  name: NonEmptyTrimmedString,
  version: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
})

export const GatewayDefinitionSchema = Schema.Struct({
  identity: GatewayIdentitySchema,
  modules: Schema.Array(Schema.Unknown),
})
