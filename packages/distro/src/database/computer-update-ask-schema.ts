import { sql } from "drizzle-orm"
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerComputerUpdateAsks = sqliteTable(
  "outer_computer_update_asks",
  {
    computerId: text("computer_id").primaryKey(),
    offered: text("offered"),
    outcome: text("outcome", {
      enum: ["accepted", "refused", "unanswered"],
    }).notNull(),
    askedAtMillis: integer("asked_at_millis").notNull(),
    tries: integer("tries").notNull(),
    nextAskAtMillis: integer("next_ask_at_millis"),
  },
  (table) => [
    check(
      "outer_computer_update_asks_outcome_check",
      sql`${table.outcome} IN ('accepted', 'refused', 'unanswered')`,
    ),
    check("outer_computer_update_asks_tries_check", sql`${table.tries} >= 1`),
  ],
)

export const computerUpdateAskTables = { outerComputerUpdateAsks } as const
