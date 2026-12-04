import { sql } from "drizzle-orm"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export const outerTaskRaises = sqliteTable(
  "outer_task_raises",
  {
    raiseId: text("raise_id").primaryKey(),
    kind: text("kind").notNull(),
    origin: text("origin").notNull(),
    raiserTaskId: text("raiser_task_id")
      .notNull()
      .references(() => taskRows.taskId, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    raiserAttemptId: text("raiser_attempt_id"),
    raiserPersonId: text("raiser_person_id").notNull(),
    spaceId: text("space_id").notNull(),
    failedAttemptId: text("failed_attempt_id"),
    addresseePersonId: text("addressee_person_id"),
    summary: text("summary").notNull(),
    detail: text("detail"),
    count: integer("count").notNull(),
    firstAt: text("first_at").notNull(),
    lastAt: text("last_at").notNull(),
    state: text("state").notNull(),
    closedReason: text("closed_reason"),
    routeJson: text("route_json").notNull(),
    requestTaskId: text("request_task_id"),
    cardOpen: integer("card_open", { mode: "boolean" }).notNull(),
    expiresAt: text("expires_at"),
  },
  (table) => [
    index("outer_task_raises_raiser_state_idx").on(
      table.raiserTaskId,
      table.state,
    ),
    index("outer_task_raises_state_last_idx").on(table.state, table.lastAt),
    index("outer_task_raises_card_idx").on(table.cardOpen, table.state),
    check(
      "outer_task_raises_state_check",
      sql`${table.state} IN ('open', 'with_person', 'handled', 'closed')`,
    ),
    check(
      "outer_task_raises_kind_check",
      sql`${table.kind} IN ('approval', 'question', 'problem')`,
    ),
  ],
)
