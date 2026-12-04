import { sql } from "drizzle-orm"
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerFleetFeedCursors = sqliteTable(
  "outer_fleet_feed_cursors",
  {
    pairId: text("pair_id").primaryKey(),
    peerComputerId: text("peer_computer_id").notNull(),
    run: text("run").notNull(),
    position: integer("position").notNull(),
    askedJson: text("asked_json").notNull(),
    catchUpJson: text("catch_up_json"),
    updatedAtMillis: integer("updated_at_millis").notNull(),
  },
  (table) => [
    check(
      "outer_fleet_feed_cursors_position_check",
      sql`${table.position} >= 0`,
    ),
  ],
)

export const fleetFeedCursorTables = { outerFleetFeedCursors } as const
