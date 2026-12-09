import { Schema } from "effect"

const RestackAdmissionNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const RestackAdmissionMetadataSchema = Schema.Struct({
  kind: Schema.Literal("dependency_content_changed"),
  upstreamTaskId: RestackAdmissionNonEmptyStringSchema,
  latestRevisionId: RestackAdmissionNonEmptyStringSchema,
})
type RestackAdmissionMetadata = Schema.Schema.Type<
  typeof RestackAdmissionMetadataSchema
>

export type { RestackAdmissionMetadata }
