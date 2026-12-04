import { ContextIdentityOwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { GoalContentSchema } from "@outer/gate/contracts/root-goal"
import { Schema } from "effect"

const Reference = Schema.Trim.check(Schema.isMinLength(1))
const Timestamp = Reference.check(
  Schema.makeFilter((value) => {
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) &&
      new Date(timestamp).toISOString() === value
      ? undefined
      : "A Task time is a canonical ISO timestamp."
  }),
)

export const RequestRefusalSchema = Schema.Struct({
  code: Schema.Literals(["base_changed", "not_authorized", "failed"]),
  message: Reference,
})
export type RequestRefusal = Schema.Schema.Type<typeof RequestRefusalSchema>

export const RequestAppliedSchema = Schema.Struct({
  refusal: Schema.NullOr(RequestRefusalSchema),
})
export type RequestApplied = Schema.Schema.Type<typeof RequestAppliedSchema>

export const RequestReviewRiskSchema = Schema.Literals([
  "low",
  "medium",
  "high",
  "critical",
])
export type RequestReviewRisk = Schema.Schema.Type<
  typeof RequestReviewRiskSchema
>

export const RequestReviewClaritySchema = Schema.Literals([
  "unknown",
  "low",
  "medium",
  "high",
])
export type RequestReviewClarity = Schema.Schema.Type<
  typeof RequestReviewClaritySchema
>

export const RequestReviewerSchema = Schema.Struct({
  id: Reference,
  goal: GoalContentSchema,
  answers: Schema.Struct({
    risk: Schema.Array(RequestReviewRiskSchema),
    clarity: Schema.Array(RequestReviewClaritySchema),
  }),
})
export type RequestReviewer = Schema.Schema.Type<typeof RequestReviewerSchema>

export const RequestReviewerAssignmentSchema = Schema.Struct({
  pluginId: Reference,
  id: Reference,
  answers: RequestReviewerSchema.fields.answers,
  person: ContextIdentityOwnerPrincipalRefSchema,
})
export type RequestReviewerAssignment = Schema.Schema.Type<
  typeof RequestReviewerAssignmentSchema
>

export const RequestTaskSchema = Schema.Struct({
  kind: Schema.Literal("request"),
  requestId: Reference,
  askingTaskId: Reference,
  askingAttemptId: Schema.NullOr(Reference),
  author: ContextIdentityOwnerPrincipalRefSchema,
  bodyRef: Reference,
  expiresAt: Timestamp,
  appliedByDomain: Schema.Boolean,
  reviewer: Schema.optional(RequestReviewerAssignmentSchema),
})
export type RequestTask = Schema.Codec.Encoded<typeof RequestTaskSchema>

export const ExternalTaskSchema = Schema.Union([RequestTaskSchema])
export type ExternalTask = Schema.Codec.Encoded<typeof ExternalTaskSchema>

export const RequestTaskResultSchema = Schema.Struct({
  kind: Schema.Literal("request"),
  outcome: Schema.Literals([
    "answered",
    "skipped",
    "expired",
    "no_longer_needed",
  ]),
  bodyRef: Schema.NullOr(Reference),
  applied: Schema.optional(RequestAppliedSchema),
  answeredBy: Schema.optional(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("reviewer"),
        taskId: Reference,
        attemptId: Reference,
      }),
      Schema.Struct({
        kind: Schema.Literal("person"),
        taskId: Reference,
        settlementRef: Reference,
      }),
      Schema.Struct({
        kind: Schema.Literal("task"),
        taskId: Reference,
        attemptId: Reference,
      }),
    ]),
  ),
})
export type RequestTaskResult = Schema.Codec.Encoded<
  typeof RequestTaskResultSchema
>

export const ExternalTaskResultSchema = Schema.Union([RequestTaskResultSchema])
export type ExternalTaskResult = Schema.Codec.Encoded<
  typeof ExternalTaskResultSchema
>

export const RequestReviewVerdictSchema = Schema.Struct({
  outcome: Schema.Literals(["allow", "deny"]),
  risk_level: Schema.optional(RequestReviewRiskSchema),
  user_authorization: Schema.optional(RequestReviewClaritySchema),
  rationale: Schema.optional(Schema.String),
})
export type RequestReviewVerdict = Schema.Schema.Type<
  typeof RequestReviewVerdictSchema
>

export const RequestPassedOnSchema = Schema.Struct({
  reviewerTaskId: Schema.NullOr(Reference),
  code: Schema.Literals([
    "declined",
    "reviewer_unavailable",
    "reviewer_failed",
    "verdict_invalid",
  ]),
  reason: Reference,
})
export type RequestPassedOn = Schema.Schema.Type<typeof RequestPassedOnSchema>
