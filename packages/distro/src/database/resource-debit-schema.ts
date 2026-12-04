import { index, real, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerResourceDebits = sqliteTable(
  "outer_resource_debits",
  {
    debitId: text("debit_id").primaryKey(),
    subjectKind: text("subject_kind").notNull(),
    personId: text("person_id").notNull(),
    spaceId: text("space_id"),
    threadId: text("thread_id"),
    runId: text("run_id"),
    orchestrationRunId: text("orchestration_run_id"),
    computerId: text("computer_id"),
    tokens: real("tokens"),
    inputTokens: real("input_tokens"),
    outputTokens: real("output_tokens"),
    reasoningTokens: real("reasoning_tokens"),
    freshTokens: real("fresh_tokens"),
    reusedTokens: real("reused_tokens"),
    cacheWriteTokens: real("cache_write_tokens"),
    engineTokens: real("engine_tokens"),
    wallClockMs: real("wall_clock_ms"),
    childRuns: real("child_runs"),
    iterations: real("iterations"),
    occurredAt: text("occurred_at").notNull(),
    source: text("source").notNull(),
    evidenceJson: text("evidence_json"),
    subjectMetadataJson: text("subject_metadata_json"),
    metadataJson: text("metadata_json"),
    createdAt: text("created_at").notNull(),
    rootId: text("root_id"),
    taskId: text("task_id"),
    attemptId: text("attempt_id"),
    attributionSchemaVersion: text("attribution_schema_version").notNull(),
  },
  (table) => [
    index("idx_outer_resource_debits_user_created").on(
      table.personId,
      table.createdAt,
    ),
    index("idx_outer_resource_debits_user_space").on(
      table.personId,
      table.spaceId,
    ),
    index("idx_outer_resource_debits_user_task").on(
      table.personId,
      table.taskId,
    ),
    index("idx_outer_resource_debits_user_root").on(
      table.personId,
      table.rootId,
    ),
  ],
)

export type OuterResourceDebitRow = typeof outerResourceDebits.$inferSelect
