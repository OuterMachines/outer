import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export const outerPlaceVms = sqliteTable(
  "outer_place_vms",
  {
    name: text("name").primaryKey(),
    placeId: text("place_id").notNull(),
    spaceId: text("space_id").notNull(),
    personId: text("person_id").notNull(),
    madeBy: text("made_by").notNull(),
    restricted: integer("restricted", { mode: "boolean" }).notNull(),
    madeAtMillis: integer("made_at_millis").notNull(),
    goneAtMillis: integer("gone_at_millis"),
  },
  (table) => [
    index("outer_place_vms_space_idx").on(table.spaceId, table.placeId),
  ],
)

export const outerPlaceVmHolds = sqliteTable(
  "outer_place_vm_holds",
  {
    vmName: text("vm_name").notNull(),
    taskId: text("task_id").notNull(),
    kind: text("kind", { enum: ["use", "claim"] }).notNull(),
    heldAtMillis: integer("held_at_millis").notNull(),
    usedAtMillis: integer("used_at_millis").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.vmName, table.taskId] }),
    index("outer_place_vm_holds_task_idx").on(table.taskId),
    check(
      "outer_place_vm_holds_kind_check",
      sql`${table.kind} IN ('use', 'claim')`,
    ),
  ],
)

export const placeVmTables = { outerPlaceVms, outerPlaceVmHolds } as const
