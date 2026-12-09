import { sql } from "drizzle-orm"
import {
  check,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export const outerComputerAvailability = sqliteTable(
  "outer_computer_availability",
  {
    computerId: text("computer_id").notNull(),
    hourStartMillis: integer("hour_start_millis").notNull(),
    reachableMillis: integer("reachable_millis").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.computerId, table.hourStartMillis] }),
    check(
      "outer_computer_availability_hour_check",
      sql`${table.hourStartMillis} >= 0 AND ${table.hourStartMillis} % 3600000 = 0`,
    ),
    check(
      "outer_computer_availability_reachable_check",
      sql`${table.reachableMillis} >= 0 AND ${table.reachableMillis} <= 3600000`,
    ),
  ],
)

export const computerAvailabilityTables = { outerComputerAvailability } as const
