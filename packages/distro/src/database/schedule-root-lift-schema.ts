import { index, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerScheduleRootLifts = sqliteTable(
  "outer_schedule_root_lifts",
  {
    taskId: text("task_id").primaryKey(),
    spaceId: text("space_id").notNull(),
    liftedTo: text("lifted_to"),
  },
  (table) => [index("outer_schedule_root_lifts_space_idx").on(table.spaceId)],
)
