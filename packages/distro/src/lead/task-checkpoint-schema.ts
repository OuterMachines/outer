import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

// A Journal record's feed position can arrive after its Task was folded locally.
export const taskCheckpointStates = sqliteTable(
  "outer_task_checkpoint_states",
  {
    recordId: text("record_id").primaryKey(),
    before: text("before_digest"),
    after: text("after_digest").notNull(),
    beforeShared: text("before_shared_digest"),
    afterShared: text("after_shared_digest").notNull(),
  },
)

export const taskCheckpointChecks = sqliteTable(
  "outer_task_checkpoint_checks",
  {
    owner: text("owner").notNull(),
    revision: integer("revision").notNull(),
    chain: text("chain").notNull(),
    computer: text("computer").notNull(),
    digest: text("digest"),
    state: text("state", {
      enum: ["waiting", "healing", "published", "verified", "mismatch"],
    }).notNull(),
    tasksJson: text("tasks_json"),
    lastChecked: integer("last_checked").notNull().default(0),
  },
  (row) => [
    primaryKey({ columns: [row.owner, row.revision, row.chain, row.computer] }),
    index("outer_task_checkpoint_checks_work_idx").on(
      row.owner,
      row.state,
      row.revision,
    ),
  ],
)
