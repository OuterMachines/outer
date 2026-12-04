import { Schema } from "effect"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const TaskGraphLabelSchema = NonEmptyStringSchema.pipe(
  Schema.brand("TaskGraphLabel"),
)
