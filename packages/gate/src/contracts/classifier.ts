import { Schema } from "effect"

export const CLASSIFIER_CANDIDATES_MAX = 128

export const ClassifierSelectionModeSchema = Schema.Literals([
  "auto",
  "none",
  "selected",
])

export const ClassifierServiceModelSchema = Schema.Struct({
  modelId: Schema.String,
  displayName: Schema.String,
})

export const ClassifierServiceRecordSchema = Schema.Struct({
  classifierServiceId: Schema.String,
  pluginId: Schema.String,
  pluginDisplayName: Schema.String,
  displayName: Schema.String,
  description: Schema.optional(Schema.String),
  models: Schema.optional(Schema.Array(ClassifierServiceModelSchema)),
  defaultModel: Schema.optional(Schema.String),
  status: Schema.Literals(["available", "unavailable"]),
  available: Schema.Boolean,
  reason: Schema.optional(Schema.String),
}).annotate({
  identifier: "ClassifierServiceRecord",
  description:
    "One classifier service a plugin supplies: its id, its plugin, its models, and whether it can score items for the person now, with the reason when it cannot.",
})
export type ClassifierServiceRecord = Schema.Schema.Type<
  typeof ClassifierServiceRecordSchema
>

export const ClassifierSelectionSchema = Schema.Struct({
  selectedClassifierServiceId: Schema.NullOr(Schema.String),
  selectionMode: ClassifierSelectionModeSchema,
  services: Schema.Array(ClassifierServiceRecordSchema),
  fallback: Schema.optional(Schema.String).annotate({
    description:
      "Why classification uses another service than the one chosen for this Space: the chosen one is unavailable here. Absent when it uses the chosen one.",
  }),
}).annotate({
  identifier: "ClassifierSelection",
  description:
    "The classifier services the person's plugins supply and the one a Space's agent classifies with by default: selected names it, none disables external classification, and auto takes the first available.",
})
export type ClassifierSelection = Schema.Schema.Type<
  typeof ClassifierSelectionSchema
>

export const CLASSIFIER_MCP_METHOD = "outer/classify" as const

export const McpClassifyCandidateSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  context: Schema.String,
})

export const McpClassifyRequestSchema = Schema.Struct({
  callId: Schema.optional(Schema.NonEmptyString),
  handleId: Schema.optional(Schema.NonEmptyString),
  rubric: Schema.NonEmptyString,
  subject: Schema.String,
  candidates: Schema.Array(McpClassifyCandidateSchema).check(
    Schema.isMaxLength(CLASSIFIER_CANDIDATES_MAX),
  ),
  service: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.String),
})
  .check(
    Schema.makeFilter((request) =>
      request.callId === undefined && request.handleId === undefined
        ? "A classify request must name either callId or handleId."
        : undefined,
    ),
  )
  .annotate({
    identifier: "McpClassifyRequest",
    description:
      "A plugin server's request to score candidates against a subject using either the plugin's configured classifier override or the Space agent's default classifier, authorized by either an active callId or a live Gateway handleId.",
  })
export type McpClassifyRequest = Schema.Schema.Type<
  typeof McpClassifyRequestSchema
>

export const McpClassifyScoreSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  score: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  urgent: Schema.optional(Schema.Boolean),
  reason: Schema.optional(Schema.String),
})
export type McpClassifyScore = Schema.Schema.Type<typeof McpClassifyScoreSchema>

export const McpClassifyResultSchema = Schema.Struct({
  scores: Schema.Array(McpClassifyScoreSchema),
  model: Schema.String,
  classifierServiceId: Schema.String,
}).annotate({
  identifier: "McpClassifyResult",
  description:
    "Relevance and urgency scores returned by the Space's classifier service or fallback scorer.",
})
export type McpClassifyResult = Schema.Schema.Type<
  typeof McpClassifyResultSchema
>
