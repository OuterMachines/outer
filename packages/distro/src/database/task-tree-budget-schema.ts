import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export const outerTaskAncestry = sqliteTable(
  "outer_task_ancestry",
  {
    taskId: text("task_id").notNull(),
    ancestorId: text("ancestor_id").notNull(),
    depth: integer("depth").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.ancestorId] }),
    index("outer_task_ancestry_ancestor_idx").on(
      table.ancestorId,
      table.taskId,
    ),
  ],
)

const outerTaskOwnSpend = sqliteTable(
  "outer_task_own_spend",
  {
    taskId: text("task_id").notNull(),
    meter: text("meter").notNull(),
    used: real("used").notNull(),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.meter] })],
)

export const outerTaskTreeSpend = sqliteTable(
  "outer_task_tree_spend",
  {
    taskId: text("task_id").notNull(),
    meter: text("meter").notNull(),
    used: real("used").notNull(),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.meter] })],
)

export const outerTaskBudgetOwners = sqliteTable(
  "outer_task_budget_owners",
  {
    taskId: text("task_id").primaryKey(),
    timed: integer("timed").notNull().default(0),
  },
  (table) => [
    index("outer_task_budget_owners_timed_idx")
      .on(table.taskId)
      .where(sql`${table.timed} = 1`),
  ],
)

export const outerTaskBudgetSpent = sqliteTable("outer_task_budget_spent", {
  taskId: text("task_id").primaryKey(),
})

export const outerTaskBudgetWatch = sqliteTable("outer_task_budget_watch", {
  taskId: text("task_id").primaryKey(),
})

export const outerTaskBudgetPaused = sqliteTable("outer_task_budget_paused", {
  taskId: text("task_id").primaryKey(),
  attemptId: text("attempt_id").notNull(),
})

export const outerTaskBudgetGone = sqliteTable("outer_task_budget_gone", {
  taskId: text("task_id").primaryKey(),
})

export const outerTaskBudgetLinks = sqliteTable(
  "outer_task_budget_links",
  {
    taskId: text("task_id").notNull(),
    aboveId: text("above_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.aboveId] }),
    index("outer_task_budget_links_above_idx").on(table.aboveId, table.taskId),
  ],
)

export const TASK_BUDGET_CREATORS_KEY = "taskBudgetCreatorIds"

export const TASK_BUDGET_PAUSED = "task_budget_paused"

export const TASK_BUDGET_DECLINED_KEY = "taskBudgetDeclined"

const KEEP_SHORTEST_DEPTH =
  "ON CONFLICT (task_id, ancestor_id) DO UPDATE SET depth = excluded.depth WHERE excluded.depth < outer_task_ancestry.depth"

const unwatched = (taskId: string) =>
  `NOT EXISTS (SELECT 1 FROM outer_task_budget_watch AS watched WHERE watched.task_id = ${taskId})`

const watchOwner = (taskId: string) =>
  `INSERT INTO outer_task_budget_watch (task_id) SELECT ${taskId} WHERE EXISTS (SELECT 1 FROM outer_task_budget_owners WHERE task_id = ${taskId}) AND ${unwatched(taskId)};`

const watchOwnersAbove = (taskId: string) =>
  `INSERT INTO outer_task_budget_watch (task_id) SELECT above.ancestor_id FROM outer_task_ancestry AS above JOIN outer_task_budget_owners AS owner ON owner.task_id = above.ancestor_id WHERE above.task_id = ${taskId} AND ${unwatched("above.ancestor_id")};`

type Row = "NEW" | "OLD"

const spend = (input: {
  readonly row: Row
  readonly meter: string
  readonly amount: string
  readonly when: string
}) => {
  const signed = input.row === "OLD" ? `-(${input.amount})` : input.amount
  return `INSERT INTO outer_task_own_spend (task_id, meter, used) SELECT ${input.row}.task_id, '${input.meter}', ${signed} WHERE ${input.when} ON CONFLICT (task_id, meter) DO UPDATE SET used = used + excluded.used; INSERT INTO outer_task_tree_spend (task_id, meter, used) SELECT above.ancestor_id, '${input.meter}', ${signed} FROM outer_task_ancestry AS above WHERE above.task_id = ${input.row}.task_id AND ${input.when} ON CONFLICT (task_id, meter) DO UPDATE SET used = used + excluded.used;`
}

const attemptMillis = (row: Row) =>
  `CAST(round(max(0, (min(julianday(${row}.ended_at), coalesce(julianday(json_extract(${row}.view_json, '$.execution.deadlineAt')), julianday(${row}.ended_at))) - julianday(${row}.started_at)) * 86400000)) AS INTEGER)`

const debitSpend = (row: Row) =>
  `${spend({ row, meter: "tokens", amount: `coalesce(${row}.tokens, 0)`, when: `${row}.task_id IS NOT NULL` })} ${spend({ row, meter: "turns", amount: `coalesce(${row}.iterations, 0)`, when: `${row}.task_id IS NOT NULL` })}`

const usdSpend = (row: Row) =>
  spend({
    row,
    meter: "usd",
    amount: `${row}.amount`,
    when: `${row}.meter = 'billing.usd_micros'`,
  })

const timeSpend = (row: Row) =>
  spend({
    row,
    meter: "time",
    amount: attemptMillis(row),
    when: `${row}.ended_at IS NOT NULL`,
  })

const ownLinks = `INSERT OR IGNORE INTO outer_task_budget_links (task_id, above_id) SELECT NEW.task_id, NEW.parent_id WHERE NEW.parent_id IS NOT NULL AND NEW.parent_id <> NEW.task_id; INSERT OR IGNORE INTO outer_task_budget_links (task_id, above_id) SELECT NEW.task_id, creator.value FROM json_each(json_extract(NEW.definition_json, '$.metadata.${TASK_BUDGET_CREATORS_KEY}')) AS creator WHERE creator.type = 'text' AND creator.value <> NEW.task_id;`

const budgeted = (row: Row) =>
  `json_extract(${row}.definition_json, '$.budgets') IS NOT NULL`

const timed = (row: Row) =>
  `json_extract(${row}.definition_json, '$.budgets.time') IS NOT NULL`

const replaceBudgetOwner = `DELETE FROM outer_task_budget_owners WHERE task_id = NEW.task_id AND NOT (${budgeted("NEW")}); INSERT INTO outer_task_budget_owners (task_id, timed) SELECT NEW.task_id, ${timed("NEW")} WHERE ${budgeted("NEW")} ON CONFLICT (task_id) DO UPDATE SET timed = excluded.timed; INSERT INTO outer_task_budget_watch (task_id) SELECT NEW.task_id WHERE ${budgeted("NEW")} AND ${unwatched("NEW.task_id")};`

const pausedRow = `INSERT OR REPLACE INTO outer_task_budget_paused (task_id, attempt_id) SELECT NEW.task_id, NEW.attempt_id WHERE NEW.outcome = 'waiting' AND EXISTS (SELECT 1 FROM json_each(NEW.view_json, '$.settlement.diagnostics') AS diagnostic WHERE json_extract(diagnostic.value, '$.code') = '${TASK_BUDGET_PAUSED}') AND NOT EXISTS (SELECT 1 FROM outer_execution_attempts AS later WHERE later.task_id = NEW.task_id AND later.number > NEW.number);`

const trigger = (input: {
  readonly name: string
  readonly tableName: string
  readonly event: string
  readonly body: string
}) => ({
  id: `task.tree-budget.trigger.${input.name}`,
  object: {
    type: "trigger" as const,
    name: input.name,
    tableName: input.tableName,
  },
  statement: sql.raw(
    `CREATE TRIGGER ${input.name} ${input.event} BEGIN ${input.body} END`,
  ),
})

const taskTreeBudgetDrizzleModule = currentSchemaModuleFromDrizzleTables({
  id: "task.tree-budget",
  owner: "@outer/distro/task",
  tables: [
    outerTaskAncestry,
    outerTaskOwnSpend,
    outerTaskTreeSpend,
    outerTaskBudgetOwners,
    outerTaskBudgetLinks,
    outerTaskBudgetWatch,
    outerTaskBudgetPaused,
    outerTaskBudgetGone,
    outerTaskBudgetSpent,
  ],
})

export const taskTreeBudgetCurrentSchemaModule: CurrentSchemaModule = {
  ...taskTreeBudgetDrizzleModule,
  statements: [
    ...taskTreeBudgetDrizzleModule.statements,
    trigger({
      name: "outer_task_tree_spend_on_ancestry",
      tableName: "outer_task_ancestry",
      event: "AFTER INSERT ON outer_task_ancestry",
      body: `INSERT INTO outer_task_tree_spend (task_id, meter, used) SELECT NEW.ancestor_id, own.meter, own.used FROM outer_task_own_spend AS own WHERE own.task_id = NEW.task_id ON CONFLICT (task_id, meter) DO UPDATE SET used = used + excluded.used; ${watchOwner("NEW.ancestor_id")}`,
    }),
    trigger({
      name: "outer_task_tree_spend_on_ancestry_delete",
      tableName: "outer_task_ancestry",
      event: "AFTER DELETE ON outer_task_ancestry",
      body: "INSERT INTO outer_task_tree_spend (task_id, meter, used) SELECT OLD.ancestor_id, own.meter, -own.used FROM outer_task_own_spend AS own WHERE own.task_id = OLD.task_id ON CONFLICT (task_id, meter) DO UPDATE SET used = used + excluded.used;",
    }),
    trigger({
      name: "outer_task_ancestry_on_link",
      tableName: "outer_task_budget_links",
      event: "AFTER INSERT ON outer_task_budget_links",
      body: `INSERT INTO outer_task_ancestry (task_id, ancestor_id, depth) SELECT below.task_id, above.ancestor_id, below.depth + above.depth + 1 FROM outer_task_ancestry AS below JOIN outer_task_ancestry AS above ON above.task_id = NEW.above_id WHERE below.ancestor_id = NEW.task_id AND above.ancestor_id <> below.task_id ${KEEP_SHORTEST_DEPTH};`,
    }),
    trigger({
      name: "outer_task_ancestry_on_insert",
      tableName: "outer_tasks",
      event: "AFTER INSERT ON outer_tasks",
      body: `INSERT OR IGNORE INTO outer_task_ancestry (task_id, ancestor_id, depth) VALUES (NEW.task_id, NEW.task_id, 0); INSERT INTO outer_task_ancestry (task_id, ancestor_id, depth) SELECT below.task_id, NEW.task_id, below.depth + 1 FROM outer_task_budget_links AS link JOIN outer_task_ancestry AS below ON below.ancestor_id = link.task_id WHERE link.above_id = NEW.task_id AND below.task_id <> NEW.task_id ${KEEP_SHORTEST_DEPTH}; DELETE FROM outer_task_budget_gone WHERE task_id = NEW.task_id; ${ownLinks} ${replaceBudgetOwner}`,
    }),
    trigger({
      name: "outer_task_ancestry_on_parent",
      tableName: "outer_tasks",
      event:
        "AFTER UPDATE OF parent_id ON outer_tasks WHEN NEW.parent_id IS NOT NULL AND NEW.parent_id IS NOT OLD.parent_id",
      body: ownLinks,
    }),
    trigger({
      name: "outer_task_ancestry_on_creators",
      tableName: "outer_tasks",
      event: `AFTER UPDATE OF definition_json ON outer_tasks WHEN json_extract(NEW.definition_json, '$.metadata.${TASK_BUDGET_CREATORS_KEY}') IS NOT json_extract(OLD.definition_json, '$.metadata.${TASK_BUDGET_CREATORS_KEY}')`,
      body: ownLinks,
    }),
    trigger({
      name: "outer_task_budget_owners_on_update",
      tableName: "outer_tasks",
      event:
        "AFTER UPDATE OF definition_json ON outer_tasks WHEN json_extract(NEW.definition_json, '$.budgets') IS NOT json_extract(OLD.definition_json, '$.budgets')",
      body: replaceBudgetOwner,
    }),
    trigger({
      name: "outer_task_budget_on_settlement",
      tableName: "outer_tasks",
      event:
        "AFTER UPDATE OF settlement_json ON outer_tasks WHEN (NEW.settlement_json IS NULL) IS NOT (OLD.settlement_json IS NULL)",
      body: `DELETE FROM outer_task_budget_paused WHERE task_id = NEW.task_id AND NEW.settlement_json IS NOT NULL; ${watchOwnersAbove("NEW.task_id")}`,
    }),
    trigger({
      name: "outer_task_ancestry_on_delete",
      tableName: "outer_tasks",
      event: "AFTER DELETE ON outer_tasks",
      body: `${watchOwnersAbove("OLD.task_id")} INSERT OR IGNORE INTO outer_task_budget_gone (task_id) VALUES (OLD.task_id); DELETE FROM outer_task_budget_links WHERE task_id = OLD.task_id; DELETE FROM outer_task_ancestry WHERE ancestor_id = OLD.task_id; DELETE FROM outer_task_tree_spend WHERE task_id = OLD.task_id; DELETE FROM outer_task_budget_owners WHERE task_id = OLD.task_id; DELETE FROM outer_task_budget_watch WHERE task_id = OLD.task_id; DELETE FROM outer_task_budget_paused WHERE task_id = OLD.task_id;`,
    }),
    trigger({
      name: "outer_task_budget_watch_on_spend",
      tableName: "outer_task_tree_spend",
      event: "AFTER INSERT ON outer_task_tree_spend",
      body: watchOwner("NEW.task_id"),
    }),
    trigger({
      name: "outer_task_budget_watch_on_spend_update",
      tableName: "outer_task_tree_spend",
      event: "AFTER UPDATE OF used ON outer_task_tree_spend",
      body: watchOwner("NEW.task_id"),
    }),
    trigger({
      name: "outer_task_budget_watch_on_declined",
      tableName: "outer_tasks",
      event: `AFTER UPDATE OF definition_json ON outer_tasks WHEN json_extract(NEW.definition_json, '$.metadata.${TASK_BUDGET_DECLINED_KEY}') IS NOT json_extract(OLD.definition_json, '$.metadata.${TASK_BUDGET_DECLINED_KEY}')`,
      body: watchOwner("NEW.task_id"),
    }),
    trigger({
      name: "outer_task_spend_on_debit",
      tableName: "outer_resource_debits",
      event: "AFTER INSERT ON outer_resource_debits",
      body: debitSpend("NEW"),
    }),
    trigger({
      name: "outer_task_spend_on_debit_update",
      tableName: "outer_resource_debits",
      event:
        "AFTER UPDATE OF task_id, tokens, iterations ON outer_resource_debits",
      body: `${debitSpend("OLD")} ${debitSpend("NEW")}`,
    }),
    trigger({
      name: "outer_task_spend_on_debit_delete",
      tableName: "outer_resource_debits",
      event: "AFTER DELETE ON outer_resource_debits",
      body: debitSpend("OLD"),
    }),
    trigger({
      name: "outer_task_spend_on_usd",
      tableName: "outer_user_budget_ledger",
      event: "AFTER INSERT ON outer_user_budget_ledger",
      body: usdSpend("NEW"),
    }),
    trigger({
      name: "outer_task_spend_on_usd_update",
      tableName: "outer_user_budget_ledger",
      event:
        "AFTER UPDATE OF task_id, meter, amount ON outer_user_budget_ledger",
      body: `${usdSpend("OLD")} ${usdSpend("NEW")}`,
    }),
    trigger({
      name: "outer_task_spend_on_usd_delete",
      tableName: "outer_user_budget_ledger",
      event: "AFTER DELETE ON outer_user_budget_ledger",
      body: usdSpend("OLD"),
    }),
    trigger({
      name: "outer_task_spend_on_attempt",
      tableName: "outer_execution_attempts",
      event: "AFTER INSERT ON outer_execution_attempts",
      body: `${timeSpend("NEW")} DELETE FROM outer_task_budget_paused WHERE task_id = NEW.task_id AND (SELECT earlier.number FROM outer_execution_attempts AS earlier WHERE earlier.attempt_id = outer_task_budget_paused.attempt_id) < NEW.number; ${pausedRow}`,
    }),
    trigger({
      name: "outer_task_budget_paused_on_attempt",
      tableName: "outer_execution_attempts",
      event:
        "AFTER UPDATE OF outcome, view_json ON outer_execution_attempts WHEN NEW.outcome = 'waiting' OR OLD.outcome = 'waiting'",
      body: `DELETE FROM outer_task_budget_paused WHERE attempt_id = NEW.attempt_id; ${pausedRow}`,
    }),
    trigger({
      name: "outer_task_spend_on_attempt_update",
      tableName: "outer_execution_attempts",
      event:
        "AFTER UPDATE OF task_id, started_at, ended_at, view_json ON outer_execution_attempts",
      body: `${timeSpend("OLD")} ${timeSpend("NEW")}`,
    }),
    trigger({
      name: "outer_task_spend_on_attempt_delete",
      tableName: "outer_execution_attempts",
      event: "AFTER DELETE ON outer_execution_attempts",
      body: `${timeSpend("OLD")} DELETE FROM outer_task_budget_paused WHERE attempt_id = OLD.attempt_id;`,
    }),
  ],
}
