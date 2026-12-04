import { Schema } from "effect"

export const EVIDENCE_SEARCH_MAX_TITLE_BYTES = 512
export const EVIDENCE_SEARCH_MAX_BODY_BYTES = 256 * 1024

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

const EvidenceSearchSummaryContentSchema = Schema.Struct({
  kind: Schema.Literal("summary"),
  title: Schema.optional(NonEmptyStringSchema),
  body: NonEmptyStringSchema,
})
const EvidenceSearchArtifactTextContentSchema = Schema.Struct({
  kind: Schema.Literal("artifact_text"),
  mediaType: NonEmptyStringSchema,
  text: NonEmptyStringSchema,
})
export const EvidenceSearchAdmittedContentSchema = Schema.Union([
  EvidenceSearchSummaryContentSchema,
  EvidenceSearchArtifactTextContentSchema,
])
export type EvidenceSearchAdmittedContent = Schema.Schema.Type<
  typeof EvidenceSearchAdmittedContentSchema
>
