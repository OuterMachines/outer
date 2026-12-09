import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const ATTEMPT_OUTCOMES = [
  "succeeded",
  "waiting",
  "stopped",
  "failed",
  "could-not-start",
  "crashed",
  "canceled",
] as const

export const WAITING_REASONS = [
  "host",
  "room",
  "model",
  "space",
  "owner",
  "setup",
] as const

export const HARNESS_SESSION_ORIGINS = [
  "kept",
  "opened_ahead",
  "resumed",
  "rebuilt",
  "spare",
  "started",
] as const

export const INPUT_KINDS = ["turn", "result", "event", "answer"] as const

export const INPUT_STATES = ["queued", "consumed", "withdrawn"] as const

export const executionAttempts = sqliteTable(
  "outer_execution_attempts",
  {
    attemptId: text("attempt_id").primaryKey(),
    taskId: text("task_id").notNull(),
    number: integer("number").notNull(),
    placeId: text("place_id"),
    executorId: text("executor_id"),
    modelId: text("model_id"),
    effort: text("effort"),
    speed: text("speed"),
    goalRevision: text("goal_revision"),
    account: text("account"),
    computerId: text("computer_id").notNull(),
    promptRef: text("prompt_ref"),
    grantId: text("grant_id"),
    startedAt: text("started_at").notNull(),
    resumedAt: text("resumed_at"),
    waitedFor: text("waited_for", { enum: WAITING_REASONS }),
    waitedUntil: text("waited_until"),
    harnessSession: text("harness_session", { enum: HARNESS_SESSION_ORIGINS }),
    placeSessionOpened: integer("place_session_opened", { mode: "boolean" }),
    endedAt: text("ended_at"),
    outcome: text("outcome", { enum: ATTEMPT_OUTCOMES }),
    resultRef: text("result_ref"),
    viewJson: text("view_json"),
  },
  (table) => [
    uniqueIndex("outer_execution_attempts_task_number_uidx").on(
      table.taskId,
      table.number,
    ),
    uniqueIndex("outer_execution_attempts_live_uidx")
      .on(table.taskId)
      .where(sql`${table.outcome} IS NULL`),
    index("outer_execution_attempts_computer_live_idx")
      .on(table.computerId)
      .where(sql`${table.outcome} IS NULL`),
    check(
      "outer_execution_attempts_outcome_check",
      sql`${table.outcome} IS NULL OR ${table.outcome} IN ('succeeded', 'waiting', 'stopped', 'failed', 'could-not-start', 'crashed', 'canceled')`,
    ),
    check(
      "outer_execution_attempts_ended_check",
      sql`(${table.outcome} IS NULL) = (${table.endedAt} IS NULL)`,
    ),
  ],
)

export const executionInputs = sqliteTable(
  "outer_execution_inputs",
  {
    taskId: text("task_id").notNull(),
    kind: text("kind", { enum: INPUT_KINDS }).notNull(),
    ref: text("ref").notNull(),
    acceptOrder: integer("accept_order").notNull(),
    state: text("state", { enum: INPUT_STATES }).notNull(),
    attemptId: text("attempt_id").references(
      () => executionAttempts.attemptId,
      { onDelete: "restrict" },
    ),
    meantFor: text("meant_for"),
    consumedAt: text("consumed_at"),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.kind, table.ref] }),
    index("outer_execution_inputs_unread_idx").on(
      table.taskId,
      table.state,
      table.acceptOrder,
    ),
    index("outer_execution_inputs_attempt_idx").on(table.attemptId),
    check(
      "outer_execution_inputs_kind_check",
      sql`${table.kind} IN ('turn', 'result', 'event', 'answer')`,
    ),
    check(
      "outer_execution_inputs_state_check",
      sql`${table.state} IN ('queued', 'consumed', 'withdrawn')`,
    ),
    check(
      "outer_execution_inputs_consumer_check",
      sql`(${table.state} = 'consumed') = (${table.attemptId} IS NOT NULL)`,
    ),
  ],
)

export const executionGrants = sqliteTable(
  "outer_execution_grants",
  {
    grantId: text("grant_id").primaryKey(),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => executionAttempts.attemptId, { onDelete: "restrict" }),
    toolsJson: text("tools_json").notNull(),
    foldersJson: text("folders_json").notNull(),
    modelRoute: text("model_route"),
    budgetsJson: text("budgets_json").notNull(),
    authorityRefsJson: text("authority_refs_json").notNull(),
    issuedAt: text("issued_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_execution_grants_attempt_uidx").on(table.attemptId),
  ],
)

export const executionInstances = sqliteTable(
  "outer_execution_instances",
  {
    instanceId: text("instance_id").primaryKey(),
    harness: text("harness").notNull(),
    configurationDigest: text("configuration_digest"),
    keptForTaskId: text("kept_for_task_id"),
    pool: text("pool"),
    processesJson: text("processes_json").notNull(),
    liveAttemptId: text("live_attempt_id"),
    lastUsedAt: text("last_used_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_execution_instances_live_uidx")
      .on(table.liveAttemptId)
      .where(sql`${table.liveAttemptId} IS NOT NULL`),
    check(
      "outer_execution_instances_owner_check",
      sql`${table.keptForTaskId} IS NULL OR ${table.pool} IS NULL`,
    ),
  ],
)

export const executionStoredValues = sqliteTable(
  "outer_execution_stored_values",
  {
    taskId: text("task_id").notNull(),
    key: text("key").notNull(),
    valueJson: text("value_json").notNull(),
    attemptId: text("attempt_id").notNull(),
    storedAt: text("stored_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.key] })],
)

export const executionHarnessHeads = sqliteTable(
  "outer_execution_harness_heads",
  {
    taskId: text("task_id").primaryKey(),
    entryId: text("entry_id").notNull(),
  },
)

export const executionDependencies = sqliteTable(
  "outer_execution_dependencies",
  {
    dependentTaskId: text("dependent_task_id").notNull(),
    sourceTaskId: text("source_task_id").notNull(),
    deadline: text("deadline"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.dependentTaskId, table.sourceTaskId],
    }),
    index("outer_execution_dependencies_source_idx").on(table.sourceTaskId),
  ],
)

export const executionTurnEndRequests = sqliteTable(
  "outer_execution_turn_end_requests",
  {
    attemptId: text("attempt_id").primaryKey(),
    taskId: text("task_id").notNull(),
    settle: integer("settle", { mode: "boolean" }).notNull(),
    reply: text("reply"),
    requestedAt: text("requested_at").notNull(),
  },
  (table) => [
    index("outer_execution_turn_end_requests_task_idx").on(table.taskId),
  ],
)

export const executionSettleRequests = sqliteTable(
  "outer_execution_settle_requests",
  {
    taskId: text("task_id").primaryKey(),
    reason: text("reason").notNull(),
    endsStanding: integer("ends_standing", { mode: "boolean" }).notNull(),
    personId: text("person_id"),
    requestedAt: text("requested_at").notNull(),
  },
)

export const executionCoreCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "execution.core",
    owner: "@outer/distro/execution",
    tables: [
      executionAttempts,
      executionInputs,
      executionGrants,
      executionInstances,
      executionStoredValues,
      executionHarnessHeads,
      executionDependencies,
      executionTurnEndRequests,
      executionSettleRequests,
    ],
  })
