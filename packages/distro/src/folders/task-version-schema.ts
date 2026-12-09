import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

const BRANCH_VERSION_KINDS = [
  "saved",
  "turn_end",
  "merge",
  "hand_over",
  "before_restore",
] as const

export type BranchVersionKind = (typeof BRANCH_VERSION_KINDS)[number]

export const taskBranchVersions = sqliteTable(
  "outer_task_branch_versions",
  {
    taskId: text("task_id").notNull(),
    number: integer("number").notNull(),
    folderId: text("folder_id").notNull(),
    versionId: text("version_id").notNull(),
    baseVersionId: text("base_version_id").notNull(),
    kind: text("kind", { enum: BRANCH_VERSION_KINDS }).notNull(),
    note: text("note"),
    turn: integer("turn"),
    madeAt: text("made_at").notNull(),
    releasedAt: text("released_at"),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.number, table.folderId] }),
    index("outer_task_branch_versions_version_idx").on(table.versionId),
    check(
      "outer_task_branch_versions_kind_check",
      sql`${table.kind} IN ('saved', 'turn_end', 'merge', 'hand_over', 'before_restore')`,
    ),
  ],
)

export const taskBranchVersionCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "execution.task-branch-version",
    owner: "@outer/distro/execution",
    tables: [taskBranchVersions],
  })
