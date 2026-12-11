import { sql } from "drizzle-orm"
import {
  check,
  index,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"

export const outerRequestTaskProjection = sqliteTable(
  "outer_request_task_projection",
  {
    requestTaskId: text("request_task_id").primaryKey(),
    interactionId: text("interaction_id").notNull().unique(),
    addressingJson: text("addressing_json").notNull(),
    rootId: text("root_id").notNull(),
    taskId: text("task_id").notNull(),
    attemptId: text("attempt_id"),
    personId: text("person_id").notNull(),
    spaceId: text("space_id")
      .notNull()
      .references(() => outerUserSpaces.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    payloadJson: text("payload_json").notNull(),
    responseJson: text("response_json"),
    heldByTaskId: text("held_by_task_id"),
    shownAt: text("shown_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("outer_request_task_projection_user_status_created_idx").on(
      table.personId,
      table.status,
      table.createdAt,
    ),
    index("outer_request_task_projection_task_status_idx").on(
      table.taskId,
      table.status,
    ),
    index("outer_request_task_projection_attempt_idx").on(table.attemptId),
    index("outer_request_task_projection_held_by_idx").on(table.heldByTaskId),
    index("outer_request_task_projection_held_updated_idx").on(
      table.heldByTaskId,
      table.updatedAt,
    ),
    index("outer_request_task_projection_root_held_updated_idx").on(
      table.rootId,
      table.heldByTaskId,
      table.updatedAt,
    ),
    index("outer_request_task_projection_space_held_updated_idx").on(
      table.spaceId,
      table.heldByTaskId,
      table.updatedAt,
    ),
    check(
      "outer_request_task_projection_status_check",
      sql`${table.status} IN ('pending', 'resolved', 'expired')`,
    ),
  ],
)

export const outerPluginVersionAnswers = sqliteTable(
  "outer_plugin_version_answers",
  {
    requestTaskId: text("request_task_id")
      .primaryKey()
      .references(() => outerRequestTaskProjection.requestTaskId, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
  },
)

export const outerTaskPrivateStateRetirements = sqliteTable(
  "outer_task_private_state_retirements",
  {
    taskId: text("task_id").primaryKey(),
    recordedAt: text("recorded_at").notNull(),
  },
  (table) => [
    index("outer_task_private_state_retirements_recorded_idx").on(
      table.recordedAt,
      table.taskId,
    ),
  ],
)

// Local recovery for an input already heard under a subsequently fenced claim.
export const outerTaskSourceEventRepairs = sqliteTable(
  "outer_task_source_event_repairs",
  {
    recordId: text("record_id").primaryKey(),
    taskId: text("task_id").notNull(),
    spaceId: text("space_id").notNull(),
  },
)

export const outerTaskTriggerSources = sqliteTable(
  "outer_task_trigger_sources",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => taskRows.taskId, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    triggerKey: text("trigger_key").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceRef: text("source_ref").notNull(),
    spaceId: text("space_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.triggerKey] }),
    index("outer_task_trigger_sources_source_idx").on(
      table.sourceKind,
      table.sourceRef,
    ),
  ],
)

export const outerAdmitSubmissionCommands = sqliteTable(
  "outer_admit_submission_commands",
  {
    commandKey: text("command_key").primaryKey(),
    rootId: text("root_id")
      .notNull()
      .references(() => taskRows.taskId, { onDelete: "cascade" }),
    scopeKey: text("scope_key").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    commandFingerprint: text("command_fingerprint").notNull(),
    stateJson: text("state_json").notNull(),
    createdAt: text("created_at").notNull(),
    committedAt: text("committed_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_admit_submission_commands_scope_idempotency_uidx").on(
      table.scopeKey,
      table.idempotencyKey,
    ),
    index("outer_admit_submission_commands_idempotency_idx").on(
      table.idempotencyKey,
    ),
    index("outer_admit_submission_commands_task_idx").on(table.rootId),
  ],
)
