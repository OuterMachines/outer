import { Schema } from "effect"

import { Protocol } from "#services/protocol/index"

export const RuntimeClassifierCandidateSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  context: Schema.String,
})

export const RuntimeClassifyInputSchema = Schema.Struct({
  rubric: Schema.NonEmptyString,
  subject: Schema.String,
  candidates: Schema.Array(RuntimeClassifierCandidateSchema),
  model: Schema.optional(Schema.String),
})

export const RuntimeClassifyScoreSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  score: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  urgent: Schema.optional(Schema.Boolean),
  reason: Schema.optional(Schema.String),
})

export const RuntimeClassifyResultSchema = Schema.Struct({
  scores: Schema.Array(RuntimeClassifyScoreSchema),
  model: Schema.String,
  backend: Schema.String,
})

export const ClassifierProtocol = Protocol.make({
  id: "outer.classifier",
  version: "1.0.0",
  summary:
    "Scores relevance and urgency of a subject against candidate contexts under a rubric.",
  operations: {
    score: {
      summary:
        "Score each candidate against the subject under the rubric, returning calibrated 0..1 relevance scores.",
      request: RuntimeClassifyInputSchema,
      response: RuntimeClassifyResultSchema,
    },
  },
  authority: [{ kind: "model_spend" }],
})

export {
  RuntimeClassifierService,
  type RuntimeClassifierCandidate,
  type RuntimeClassifierServiceApi,
  type RuntimeClassifyInput,
  type RuntimeClassifyResult,
  type RuntimeClassifyScore,
} from "#services/classifier/service"
