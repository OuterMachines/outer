import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"
import { sql } from "drizzle-orm"
import { Schema, Struct } from "effect"
import { TaskPlacePreferenceSchema } from "@outer/gate/contracts/place"
import { TaskRecordSchema } from "@outer/gate/contracts/task"

const TASK_ROW_STATUSES = [
  "running",
  "waiting",
  "finishing",
  "done",
  "watching",
  "stopped",
  "crashed",
  "succeeded",
  "failed",
  "canceled",
] as const

export const TaskRowStatusSchema = Schema.Literals(TASK_ROW_STATUSES)
export type TaskRowStatus = typeof TaskRowStatusSchema.Type

export const TASK_DEFINITION_FIELDS = [
  "statusLine",
  "origin",
  "executor",
  "executionSelection",
  "tools",
  "declaration",
  "startFolderId",
  "cwd",
  "replyOnly",
  "instructions",
  "budgets",
  "wake",
  "rules",
  "returnTo",
  "external",
  "triggers",
  "consequenceClass",
  "admissionDisposition",
  "lineage",
  "landing",
  "authority",
  "place",
  "metadata",
] as const

export const TASK_REMOVABLE_FIELDS = [
  "title" as const,
  ...TASK_DEFINITION_FIELDS.filter(
    (
      field,
    ): field is Exclude<
      typeof field,
      "origin" | "executionSelection" | "startFolderId" | "authority"
    > =>
      field !== "origin" &&
      field !== "executionSelection" &&
      field !== "startFolderId" &&
      field !== "authority",
  ),
]

export const TaskDefinitionSchema = TaskRecordSchema.mapFields(
  Struct.pick(TASK_DEFINITION_FIELDS),
)

export const TaskUpdatedSchema = Schema.Struct({
  changed: Schema.fromJsonString(
    TaskRecordSchema.mapFields((fields) => ({
      ...Struct.pick(fields, ["title", ...TASK_DEFINITION_FIELDS]),
      place: Schema.optional(TaskPlacePreferenceSchema),
    })).mapFields(Struct.map(Schema.optionalKey)),
  ),
  removed: Schema.Array(Schema.Literals(TASK_REMOVABLE_FIELDS)),
  reason: Schema.optional(Schema.NonEmptyString),
})
export type TaskUpdated = typeof TaskUpdatedSchema.Type

export const TaskReleaseSchema = Schema.Struct({
  resultRef: Schema.NonEmptyString,
  resultRecordedAt: Schema.NonEmptyString,
  resultOutcome: Schema.Literals(["succeeded", "failed", "canceled"]),
  awaitingApplication: Schema.Boolean,
})

export const taskRows = sqliteTable(
  "outer_tasks",
  {
    taskId: text("task_id").primaryKey(),
    spaceId: text("space_id").notNull(),
    rootId: text("root_id").notNull(),
    parentId: text("parent_id"),
    personId: text("person_id").notNull(),
    author: text("author"),
    title: text("title"),
    status: text("status", { enum: TASK_ROW_STATUSES }).notNull(),
    resultRef: text("result_ref"),
    resultRecordedAt: text("result_recorded_at"),
    resultOutcome: text("result_outcome", {
      enum: ["succeeded", "failed", "canceled"],
    }),
    awaitingApplication: integer("awaiting_application", {
      mode: "boolean",
    }).notNull(),
    goalRevisionId: text("goal_revision_id").notNull(),
    goalRevision: integer("goal_revision").notNull(),
    standing: integer("standing", { mode: "boolean" }).notNull(),
    detached: integer("detached", { mode: "boolean" }).notNull(),
    declaredKey: text("declared_key"),
    declaredMember: text("declared_member"),
    definitionJson: text("definition_json").notNull(),
    settlementJson: text("settlement_json"),
    revisionJson: text("revision_json"),
    currentOutputId: text("current_output_id"),
    withheldRevisionSequence: integer("withheld_revision_sequence"),
    dependsOnJson: text("depends_on_json").notNull(),
    initiatingRefsJson: text("initiating_refs_json").notNull(),
    forkTurnsJson: text("fork_turns_json"),
    resourcesJson: text("resources_json").notNull(),
    folderBindingsJson: text("folder_bindings_json").notNull(),
    readRestrictionJson: text("read_restriction_json").notNull().default("[]"),
    dueAt: text("due_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_tasks_id_root_uidx").on(table.taskId, table.rootId),
    uniqueIndex("outer_tasks_id_tenant_uidx").on(
      table.taskId,
      table.personId,
      table.spaceId,
    ),
    index("outer_tasks_root_updated_idx").on(table.rootId, table.updatedAt),
    index("outer_tasks_parent_idx").on(table.parentId, table.taskId),
    index("outer_tasks_space_idx").on(table.spaceId, table.taskId),
    index("outer_tasks_space_updated_idx").on(
      table.spaceId,
      table.updatedAt,
      table.rootId,
    ),
    index("outer_tasks_person_space_updated_idx").on(
      table.personId,
      table.spaceId,
      table.updatedAt,
    ),
    index("outer_tasks_space_declared_key_idx").on(
      table.spaceId,
      table.declaredKey,
    ),
    index("outer_tasks_due_idx").on(table.dueAt),
    index("outer_tasks_open_idx")
      .on(table.settlementJson)
      .where(sql`${table.settlementJson} IS NULL`),
    index("outer_tasks_fork_from_idx")
      .on(
        sql`json_extract(${sql.identifier(table.forkTurnsJson.name)}, '$.fromTaskId')`,
        table.createdAt,
        table.taskId,
      )
      .where(
        sql`${table.taskId} = ${table.rootId} AND json_extract(${sql.identifier(table.forkTurnsJson.name)}, '$.fromTaskId') IS NOT NULL`,
      ),
  ],
)

export const taskRowCurrentSchemaModule = currentSchemaModuleFromDrizzleTables({
  id: "execution.task-row",
  owner: "@outer/distro/execution",
  tables: [taskRows],
})
