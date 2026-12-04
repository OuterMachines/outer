import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerUserSetupState = sqliteTable("outer_user_setup_state", {
  personId: text("person_id").primaryKey(),
  status: text("status").notNull(),
  flowVersion: integer("flow_version"),
  completedAt: text("completed_at"),
  skippedAt: text("skipped_at"),
  updatedAt: text("updated_at").notNull(),
})
