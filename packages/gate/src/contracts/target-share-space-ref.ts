import { Schema } from "effect"

const TargetShareSpaceIdSchema = Schema.Trim.check(Schema.isMinLength(1))

export const TargetShareSpaceRefSchema = Schema.Struct({
  kind: Schema.Literal("space"),
  spaceId: TargetShareSpaceIdSchema,
})
