import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerTaskErasures = sqliteTable(
  "outer_task_erasures",
  {
    taskId: text("task_id").primaryKey(),
    rootId: text("root_id").notNull(),
    spaceId: text("space_id").notNull(),
    subtreeTaskId: text("subtree_task_id").notNull(),
    erasedAt: text("erased_at").notNull(),
  },
  (table) => [index("outer_task_erasures_root_idx").on(table.rootId)],
)

export const taskErasureCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "task.erasure",
    owner: "@outer/distro/task",
    tables: [outerTaskErasures],
  })
