import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const EDIT_COPY_SCOPES = ["task", "attempt", "held"] as const
export const HELD_PATH_KINDS = ["file", "removed"] as const
export type EditCopyScope = (typeof EDIT_COPY_SCOPES)[number]

export const folderUses = sqliteTable(
  "outer_execution_folder_uses",
  {
    copyId: text("copy_id").primaryKey(),
    taskId: text("task_id").notNull(),
    folderId: text("folder_id").notNull(),
    scope: text("scope", { enum: EDIT_COPY_SCOPES }).notNull(),
    attemptId: text("attempt_id"),
    computerId: text("computer_id").notNull(),
    path: text("path").notNull(),
    baseJson: text("base_json").notNull(),
    sealedVersionId: text("sealed_version_id"),
    sealedAt: text("sealed_at"),
    createdAt: text("created_at").notNull(),
    retiredAt: text("retired_at"),
    startedFrom: text("started_from"),
  },
  (table) => [
    uniqueIndex("outer_execution_folder_uses_live_task_uidx")
      .on(table.taskId, table.folderId)
      .where(sql`${table.retiredAt} IS NULL AND ${table.scope} = 'task'`),
    uniqueIndex("outer_execution_folder_uses_live_held_uidx")
      .on(table.taskId, table.folderId)
      .where(sql`${table.retiredAt} IS NULL AND ${table.scope} = 'held'`),
    uniqueIndex("outer_execution_folder_uses_live_attempt_uidx")
      .on(table.taskId, table.folderId, table.attemptId)
      .where(
        sql`${table.retiredAt} IS NULL AND ${table.attemptId} IS NOT NULL`,
      ),
    index("outer_execution_folder_uses_retired_idx")
      .on(table.computerId)
      .where(sql`${table.retiredAt} IS NOT NULL`),
    check(
      "outer_execution_folder_uses_scope_check",
      sql`(${table.scope} = 'task' AND ${table.attemptId} IS NULL) OR (${table.scope} = 'attempt' AND ${table.attemptId} IS NOT NULL) OR (${table.scope} = 'held' AND ${table.attemptId} IS NULL)`,
    ),
    check(
      "outer_execution_folder_uses_sealed_check",
      sql`${table.sealedVersionId} IS NULL OR ${table.sealedAt} IS NOT NULL`,
    ),
  ],
)

export const taskFolderAdoptions = sqliteTable(
  "outer_task_folder_adoptions",
  {
    taskId: text("task_id").primaryKey(),
    folder: text("folder").notNull(),
  },
  (table) => [
    uniqueIndex("outer_task_folder_adoptions_folder_uidx").on(table.folder),
  ],
)

export const taskHeldPaths = sqliteTable(
  "outer_task_held_paths",
  {
    taskId: text("task_id").notNull(),
    folderId: text("folder_id").notNull(),
    path: text("path").notNull(),
    kind: text("kind", { enum: HELD_PATH_KINDS }).notNull(),
    mode: integer("mode").notNull(),
    baseVersionId: text("base_version_id").notNull(),
    updatedAt: text("updated_at").notNull(),
    combined: integer("combined", { mode: "boolean" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.folderId, table.path] }),
    check(
      "outer_task_held_paths_kind_check",
      sql`${table.kind} IN ('file', 'removed')`,
    ),
  ],
)

export const taskPathReads = sqliteTable(
  "outer_task_path_reads",
  {
    taskId: text("task_id").notNull(),
    folderId: text("folder_id").notNull(),
    path: text("path").notNull(),
    versionId: text("version_id").notNull(),
    contentDigest: text("content_digest"),
    readAt: text("read_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.folderId, table.path] }),
  ],
)

export const outerTaskJobFolderCommits = sqliteTable(
  "outer_task_job_folder_commits",
  {
    commitId: text("commit_id").notNull(),
    side: text("side", { enum: ["worker", "custodian"] }).notNull(),
    taskId: text("task_id").notNull(),
    folderId: text("folder_id").notNull(),
    path: text("path").notNull(),
    alias: text("alias").notNull(),
    key: text("output_key").notNull(),
    requestDigest: text("request_digest").notNull(),
    sourceJson: text("source_json").notNull(),
    acceptedJson: text("accepted_json").notNull(),
    state: text("state", {
      enum: [
        "staged",
        "accepted",
        "task_change",
        "published",
        "conflict",
        "abandoned",
        "released",
      ],
    }).notNull(),
    changeId: text("change_id"),
    baseVersionId: text("base_version_id"),
    mergedVersionId: text("merged_version_id"),
    updatedAt: integer("updated_at").notNull(),
  },
  (row) => [
    primaryKey({ columns: [row.side, row.commitId] }),
    index("outer_task_job_folder_commits_target_idx").on(
      row.taskId,
      row.folderId,
      row.path,
    ),
    check(
      "outer_task_job_folder_commits_state_check",
      sql`(${row.side} = 'worker' AND ${row.state} IN ('staged','released','abandoned')) OR (${row.side} = 'custodian' AND ${row.state} IN ('accepted','task_change','published','conflict','abandoned'))`,
    ),
    check(
      "outer_task_job_folder_commits_change_check",
      sql`(${row.state} = 'task_change' AND ${row.changeId} IS NOT NULL AND ${row.baseVersionId} IS NOT NULL) OR (${row.state} <> 'task_change' AND ${row.changeId} IS NULL AND ${row.baseVersionId} IS NULL AND ${row.mergedVersionId} IS NULL)`,
    ),
  ],
)

export const folderUseCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "execution.folder-use",
    owner: "@outer/distro/execution",
    tables: [
      folderUses,
      taskFolderAdoptions,
      taskHeldPaths,
      taskPathReads,
      outerTaskJobFolderCommits,
    ],
  })
