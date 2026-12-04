import { Schema } from "effect"

export const EVIDENCE_SEARCH_PROTOCOL_VERSION = "2.0.0" as const
export const EVIDENCE_SEARCH_SETTINGS_SCHEMA_VERSION =
  "evidence-search-provider-settings.v1" as const
export const EVIDENCE_SEARCH_RANK_REQUEST_SCHEMA_VERSION =
  "evidence-search-rank-request.v1" as const
export const EVIDENCE_SEARCH_RANK_RESPONSE_SCHEMA_VERSION =
  "evidence-search-rank-response.v1" as const
export const EVIDENCE_SEARCH_PROTOCOL_ERROR_SCHEMA_VERSION =
  "evidence-search-protocol-error.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = NonNegativeIntegerSchema.check(
  Schema.isGreaterThanOrEqualTo(1),
)

export const EvidenceSearchProviderSettingsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EVIDENCE_SEARCH_SETTINGS_SCHEMA_VERSION),
})
export type EvidenceSearchProviderSettings = Schema.Schema.Type<
  typeof EvidenceSearchProviderSettingsSchema
>

export const EvidenceSearchTextFieldSchema = Schema.Struct({
  name: NonEmptyStringSchema,
  text: NonEmptyStringSchema,
})
export type EvidenceSearchTextField = Schema.Schema.Type<
  typeof EvidenceSearchTextFieldSchema
>

export const EvidenceSearchCandidateSchema = Schema.Struct({
  candidateId: NonEmptyStringSchema,
  sourceKind: NonEmptyStringSchema,
  lastActivityAt: NonEmptyStringSchema,
  fields: Schema.Array(EvidenceSearchTextFieldSchema).check(
    Schema.isMinLength(1),
  ),
})
export type EvidenceSearchCandidate = Schema.Schema.Type<
  typeof EvidenceSearchCandidateSchema
>

export const EvidenceSearchHighlightSchema = Schema.Struct({
  field: NonEmptyStringSchema,
  start: NonNegativeIntegerSchema,
  end: PositiveIntegerSchema,
  text: NonEmptyStringSchema,
}).check(
  Schema.makeFilter((highlight) =>
    highlight.end > highlight.start
      ? undefined
      : "Highlight end must be greater than start",
  ),
)
export type EvidenceSearchHighlight = Schema.Schema.Type<
  typeof EvidenceSearchHighlightSchema
>

export const EvidenceSearchRankRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EVIDENCE_SEARCH_RANK_REQUEST_SCHEMA_VERSION),
  query: NonEmptyStringSchema,
  candidates: Schema.Array(EvidenceSearchCandidateSchema),
})
export type EvidenceSearchRankRequest = Schema.Schema.Type<
  typeof EvidenceSearchRankRequestSchema
>

export const EvidenceSearchRankedCandidateSchema = Schema.Struct({
  candidateId: NonEmptyStringSchema,
  score: Schema.Number.check(
    Schema.isFinite(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(1),
  ),
  excerpts: Schema.Array(NonEmptyStringSchema),
  highlights: Schema.Array(EvidenceSearchHighlightSchema),
})
export type EvidenceSearchRankedCandidate = Schema.Schema.Type<
  typeof EvidenceSearchRankedCandidateSchema
>

export const EvidenceSearchRankResponseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EVIDENCE_SEARCH_RANK_RESPONSE_SCHEMA_VERSION),
  ranked: Schema.Array(EvidenceSearchRankedCandidateSchema),
}).check(
  Schema.makeFilter((response) =>
    new Set(response.ranked.map((entry) => entry.candidateId)).size ===
    response.ranked.length
      ? undefined
      : "Ranked candidates must be unique.",
  ),
)
export type EvidenceSearchRankResponse = Schema.Schema.Type<
  typeof EvidenceSearchRankResponseSchema
>

export const EvidenceSearchProtocolErrorCodeSchema = Schema.Literals([
  "invalid_request",
  "ranking_unavailable",
])
export type EvidenceSearchProtocolErrorCode = Schema.Schema.Type<
  typeof EvidenceSearchProtocolErrorCodeSchema
>

export const EvidenceSearchProtocolErrorSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EVIDENCE_SEARCH_PROTOCOL_ERROR_SCHEMA_VERSION),
  kind: Schema.Literal("evidence_search_protocol_error"),
  code: EvidenceSearchProtocolErrorCodeSchema,
  message: NonEmptyStringSchema,
  retryable: Schema.Boolean,
})
export type EvidenceSearchProtocolError = Schema.Schema.Type<
  typeof EvidenceSearchProtocolErrorSchema
>
