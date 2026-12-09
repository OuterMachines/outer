import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const taskBranchArrivals = sqliteTable(
  "outer_task_branch_arrivals",
  {
    arrivalId: text("arrival_id").primaryKey(),
    parentTaskId: text("parent_task_id").notNull(),
    folderId: text("folder_id").notNull(),
    childTaskId: text("child_task_id").notNull(),
    proposalVersionId: text("proposal_version_id").notNull(),
    baseVersionId: text("base_version_id").notNull(),
    versionId: text("version_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("outer_task_branch_arrivals_parent_idx").on(
      table.parentTaskId,
      table.folderId,
    ),
    uniqueIndex("outer_task_branch_arrivals_proposal_uidx").on(
      table.parentTaskId,
      table.proposalVersionId,
    ),
  ],
)

export const taskBranchLandings = sqliteTable(
  "outer_task_branch_landings",
  {
    copyId: text("copy_id").notNull(),
    line: text("line").notNull(),
    taskId: text("task_id").notNull(),
    folderId: text("folder_id").notNull(),
    versionId: text("version_id").notNull(),
    revision: text("revision"),
    whereStarted: integer("where_started", { mode: "boolean" }).notNull(),
    landedAt: text("landed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.copyId, table.line] }),
    index("outer_task_branch_landings_task_idx").on(table.taskId),
  ],
)

export const taskBranchCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "folders.task-branch",
    owner: "@outer/distro/execution",
    tables: [taskBranchArrivals, taskBranchLandings],
  })
