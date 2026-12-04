import type { CurrentSchemaDataStep } from "@outer/effect-drizzle-sqlite/current-schema"
import { eq, sql } from "drizzle-orm"
import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

const tasks = sqliteTable("outer_tasks", {
  taskId: text("task_id").primaryKey(),
  definitionJson: text("definition_json").notNull(),
  settlementJson: text("settlement_json"),
  revisionJson: text("revision_json"),
})

export const eventTasksGone: CurrentSchemaDataStep = (tx) =>
  Effect.gen(function* () {
    yield* tx
      .update(tasks)
      .set({
        definitionJson: sql`json_remove(${tasks.definitionJson}, '$.external')`,
      })
      .where(
        eq(
          sql`json_extract(${tasks.definitionJson}, '$.external.kind')`,
          "event",
        ),
      )
      .run()
    yield* tx
      .update(tasks)
      .set({
        settlementJson: sql`json_remove(${tasks.settlementJson}, '$.externalResult')`,
      })
      .where(
        eq(
          sql`json_extract(${tasks.settlementJson}, '$.externalResult.kind')`,
          "event",
        ),
      )
      .run()
    yield* tx
      .update(tasks)
      .set({
        revisionJson: sql`json_remove(${tasks.revisionJson}, '$.settlement.externalResult')`,
      })
      .where(
        eq(
          sql`json_extract(${tasks.revisionJson}, '$.settlement.externalResult.kind')`,
          "event",
        ),
      )
      .run()
  })
