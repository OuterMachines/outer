import type { CurrentSchemaDataStep } from "@outer/effect-drizzle-sqlite/current-schema"
import { or, sql } from "drizzle-orm"
import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

const tasks = sqliteTable("outer_tasks", {
  taskId: text("task_id").primaryKey(),
  definitionJson: text("definition_json").notNull(),
})

export const removeOutwardEffectsAndReach: CurrentSchemaDataStep = (tx) =>
  Effect.gen(function* () {
    yield* tx
      .update(tasks)
      .set({
        definitionJson: sql`json_remove(${tasks.definitionJson}, '$.outwardEffects', '$.reach')`,
      })
      .where(
        or(
          sql`json_type(${tasks.definitionJson}, '$.outwardEffects') is not null`,
          sql`json_type(${tasks.definitionJson}, '$.reach') is not null`,
        ),
      )
      .run()
  })
