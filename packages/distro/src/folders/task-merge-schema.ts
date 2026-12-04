import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import type { SealedEditCopy } from "@outer/gate/contracts/task"
import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const taskWaitingMerges = sqliteTable(
  "outer_task_waiting_merges",
  {
    mergeId: text("merge_id").primaryKey(),
    taskId: text("task_id").notNull(),
    folderId: text("folder_id").notNull(),
    attemptId: text("attempt_id"),
    copy: text("copy_json", { mode: "json" }).$type<SealedEditCopy>().notNull(),
    options: text("options_json", { mode: "json" }).$type<GatewayJsonObject>(),
    approval: integer("approval", { mode: "boolean" }).notNull(),
    reason: text("reason").notNull(),
    requestedAt: text("requested_at").notNull(),
    toldAt: text("told_at"),
  },
  (table) => [
    uniqueIndex("outer_task_waiting_merges_folder_uidx").on(
      table.taskId,
      table.folderId,
    ),
  ],
)

export const taskLineMerges = sqliteTable(
  "outer_task_line_merges",
  {
    taskId: text("task_id").notNull(),
    folderId: text("folder_id").notNull(),
    versionId: text("version_id").notNull(),
    copyId: text("copy_id").notNull(),
    mergedAt: text("merged_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.copyId, table.versionId] }),
    index("outer_task_line_merges_task_idx").on(table.taskId),
  ],
)

export const taskMergeCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "execution.task-merge",
    owner: "@outer/distro/execution",
    tables: [taskWaitingMerges, taskLineMerges],
  })
