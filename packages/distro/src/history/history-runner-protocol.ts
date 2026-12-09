import { Schema } from "effect"

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const Names = Schema.NullOr(Schema.Array(Schema.String))

const HistoryAudienceSchema = Schema.Literals(["space", "person"])

const Scope = {
  file: Schema.String,
  spaces: Names,
  audience: HistoryAudienceSchema,
  excludeRoots: Schema.optionalKey(Schema.Array(Schema.String)),
}

export const HistoryRunnerRequestSchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("query"),
    ...Scope,
    sql: Schema.String,
    maxRows: Count,
    maxBytes: Count,
  }),
  Schema.Struct({
    mode: Schema.Literal("search"),
    ...Scope,
    match: Schema.String,
    taskIds: Names,
    kinds: Names,
    after: Schema.NullOr(Schema.String),
    before: Schema.NullOr(Schema.String),
    limit: Count,
  }),
  Schema.Struct({
    mode: Schema.Literal("tasks"),
    ...Scope,
    match: Schema.String,
    rootId: Schema.NullOr(Schema.String),
    limit: Count,
  }),
])
export type HistoryRunnerRequest = Schema.Schema.Type<
  typeof HistoryRunnerRequestSchema
>

export const HistoryRunnerAnswerSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    columns: Schema.Array(Schema.String),
    rows: Schema.Array(Schema.Array(Schema.Json)),
    truncated: Schema.Boolean,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: Schema.Literals(["refused", "failed"]),
    reason: Schema.String,
  }),
])
export type HistoryRunnerAnswer = Schema.Schema.Type<
  typeof HistoryRunnerAnswerSchema
>
