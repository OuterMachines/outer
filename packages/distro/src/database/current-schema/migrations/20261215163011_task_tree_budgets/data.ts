import type { CurrentSchemaDataStep } from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

const task = sqliteTable("outer_tasks", {
  id: text("task_id").primaryKey(),
  parent: text("parent_id"),
  definition: text("definition_json").notNull(),
})
const debit = sqliteTable("outer_resource_debits", {
  id: text("debit_id").primaryKey(),
  task: text("task_id"),
  tokens: real("tokens"),
  iterations: real("iterations"),
})
const ledger = sqliteTable("outer_user_budget_ledger", {
  id: text("entry_id").primaryKey(),
  task: text("task_id").notNull(),
  meter: text("meter").notNull(),
  amount: integer("amount").notNull(),
})
const attempt = sqliteTable("outer_execution_attempts", {
  id: text("attempt_id").primaryKey(),
  task: text("task_id").notNull(),
  number: integer("number").notNull(),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
  outcome: text("outcome"),
  view: text("view_json"),
})
const own = sqliteTable("outer_task_own_spend", {
  task: text("task_id").notNull(),
  meter: text("meter").notNull(),
  used: real("used").notNull(),
})
const ancestry = sqliteTable("outer_task_ancestry", {
  task: text("task_id").notNull(),
  ancestor: text("ancestor_id").notNull(),
  depth: integer("depth").notNull(),
})
const owners = sqliteTable("outer_task_budget_owners", {
  task: text("task_id").primaryKey(),
  timed: integer("timed").notNull(),
})
const watch = sqliteTable("outer_task_budget_watch", {
  task: text("task_id").primaryKey(),
})
const paused = sqliteTable("outer_task_budget_paused", {
  task: text("task_id").primaryKey(),
  attempt: text("attempt_id").notNull(),
})
const links = sqliteTable("outer_task_budget_links", {
  task: text("task_id").notNull(),
  above: text("above_id").notNull(),
})

export const backfillTaskTreeBudgets: CurrentSchemaDataStep = (tx) =>
  Effect.gen(function* () {
    yield* tx.run(sql`
      INSERT INTO ${own} (task_id, meter, used)
      SELECT ${debit.task}, 'tokens', sum(coalesce(${debit.tokens}, 0)) FROM ${debit}
       WHERE ${debit.task} IS NOT NULL GROUP BY ${debit.task}
      HAVING sum(coalesce(${debit.tokens}, 0)) <> 0`)
    yield* tx.run(sql`
      INSERT INTO ${own} (task_id, meter, used)
      SELECT ${debit.task}, 'turns', sum(coalesce(${debit.iterations}, 0)) FROM ${debit}
       WHERE ${debit.task} IS NOT NULL GROUP BY ${debit.task}
      HAVING sum(coalesce(${debit.iterations}, 0)) <> 0`)
    yield* tx.run(sql`
      INSERT INTO ${own} (task_id, meter, used)
      SELECT ${ledger.task}, 'usd', sum(${ledger.amount}) FROM ${ledger}
       WHERE ${ledger.meter} = 'billing.usd_micros' GROUP BY ${ledger.task}
      HAVING sum(${ledger.amount}) <> 0`)
    yield* tx.run(sql`
      INSERT INTO ${own} (task_id, meter, used)
      SELECT ${attempt.task}, 'time',
             sum(CAST(round(max(0, (min(julianday(${attempt.endedAt}), coalesce(julianday(json_extract(${attempt.view}, '$.execution.deadlineAt')), julianday(${attempt.endedAt}))) - julianday(${attempt.startedAt})) * 86400000)) AS INTEGER))
        FROM ${attempt} WHERE ${attempt.endedAt} IS NOT NULL GROUP BY ${attempt.task}`)
    yield* tx.run(sql`
      INSERT OR IGNORE INTO ${links} (task_id, above_id)
      SELECT ${task.id}, ${task.parent} FROM ${task}
       WHERE ${task.parent} IS NOT NULL AND ${task.parent} <> ${task.id}`)
    yield* tx.run(sql`
      INSERT OR IGNORE INTO ${ancestry} (task_id, ancestor_id, depth)
      WITH RECURSIVE up(task_id, ancestor_id, depth) AS (
        SELECT ${task.id}, ${task.id}, 0 FROM ${task}
        UNION
        SELECT up.task_id, link.above_id, up.depth + 1
          FROM up
          JOIN outer_task_budget_links AS link ON link.task_id = up.ancestor_id
          JOIN outer_tasks AS above ON above.task_id = link.above_id
         WHERE up.depth < 4096 AND link.above_id <> up.task_id
      )
      SELECT task_id, ancestor_id, min(depth) FROM up GROUP BY task_id, ancestor_id`)
    yield* tx.run(sql`
      INSERT OR IGNORE INTO ${owners} (task_id, timed)
      SELECT ${task.id}, json_extract(${task.definition}, '$.budgets.time') IS NOT NULL FROM ${task}
       WHERE json_extract(${task.definition}, '$.budgets') IS NOT NULL`)
    yield* tx.run(sql`
      INSERT OR IGNORE INTO ${watch} (task_id) SELECT ${owners.task} FROM ${owners}`)
    yield* tx.run(sql`
      INSERT OR REPLACE INTO ${paused} (task_id, attempt_id)
      SELECT ${attempt.task}, ${attempt.id} FROM ${attempt}
       WHERE ${attempt.outcome} = 'waiting'
         AND EXISTS (SELECT 1 FROM json_each(${attempt.view}, '$.settlement.diagnostics') AS diagnostic
                      WHERE json_extract(diagnostic.value, '$.code') = 'task_budget_paused')
         AND NOT EXISTS (SELECT 1 FROM outer_execution_attempts AS later
                          WHERE later.task_id = ${attempt.task} AND later.number > ${attempt.number})`)
  })
