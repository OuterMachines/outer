import { taskRetentionErasureAuthorized } from "#outer/database/retention-schema"
import { journalReadableRecordSchemaVersions } from "#outer/journal/entry"
import {
  TASK_GRAPH_REVISED,
  TASK_GRAPH_REVISED_VERSION,
} from "#outer/roots/task-graph-revised"
import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import {
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

const validJson = (column: AnySQLiteColumn) => sql`json_valid(${column})`
const validContentAddress = (column: AnySQLiteColumn) =>
  sql`length(${column}) = 71 AND substr(${column}, 1, 7) = 'sha256:' AND substr(${column}, 8) NOT GLOB '*[^0-9a-f]*'`

export const outerRootResponsibilityGraphRevisions = sqliteTable(
  "outer_root_responsibility_graph_revisions",
  {
    rootId: text("root_id").notNull(),
    revisionId: text("revision_id").notNull(),
    revision: integer("revision").notNull(),
    expectedPriorHeadRevisionId: text("expected_prior_head_revision_id"),
    rootGoalRevisionId: text("root_goal_revision_id").notNull(),
    proposingTaskId: text("proposing_task_id").notNull(),
    proposalId: text("proposal_id").notNull(),
    receiptId: text("receipt_id").notNull(),
    commandId: text("command_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    contentAddress: text("content_address").notNull(),
    committedAt: text("committed_at").notNull(),
    revisionJson: text("revision_json").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.rootId, table.revisionId] }),
    uniqueIndex("outer_root_graph_revisions_sequence_uidx").on(
      table.rootId,
      table.revision,
    ),
    uniqueIndex("outer_root_graph_revisions_parent_uidx").on(
      table.rootId,
      table.expectedPriorHeadRevisionId,
    ),
    uniqueIndex("outer_root_graph_revisions_command_uidx").on(
      table.rootId,
      table.commandId,
    ),
    uniqueIndex("outer_root_graph_revisions_idempotency_uidx").on(
      table.rootId,
      table.idempotencyKey,
    ),
    uniqueIndex("outer_root_graph_revisions_proposal_uidx").on(
      table.rootId,
      table.proposalId,
    ),
    uniqueIndex("outer_root_graph_revisions_receipt_uidx").on(table.receiptId),
    foreignKey({
      columns: [table.rootId, table.expectedPriorHeadRevisionId],
      foreignColumns: [table.rootId, table.revisionId],
    }).onDelete("restrict"),
    check(
      "outer_root_graph_revisions_parent_check",
      sql`(${table.revision} = 1 AND ${table.expectedPriorHeadRevisionId} IS NULL) OR (${table.revision} > 1 AND ${table.expectedPriorHeadRevisionId} IS NOT NULL AND ${table.expectedPriorHeadRevisionId} <> ${table.revisionId})`,
    ),
    check(
      "outer_root_graph_revisions_address_check",
      validContentAddress(table.contentAddress),
    ),
    check(
      "outer_root_graph_revisions_json_check",
      validJson(table.revisionJson),
    ),
  ],
)

export const outerRootViewerStates = sqliteTable(
  "outer_root_viewer_states",
  {
    rootId: text("root_id").notNull(),
    viewerPrincipalId: text("viewer_principal_id").notNull(),
    revision: integer("revision").notNull(),
    unread: integer("unread", { mode: "boolean" }).notNull(),
    viewedThroughEvidenceRefJson: text("viewed_through_evidence_ref_json"),
    selectedTaskGoalRefJson: text("selected_task_goal_ref_json"),
    inboxSettled: integer("inbox_settled", { mode: "boolean" }).notNull(),
    pinned: integer("pinned", { mode: "boolean" }).notNull(),
    snoozedUntil: text("snoozed_until"),
    archived: integer("archived", { mode: "boolean" }).notNull(),
    hidden: integer("hidden", { mode: "boolean" }).notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.rootId, table.viewerPrincipalId] }),
    check(
      "outer_root_viewer_states_selection_check",
      sql`${table.selectedTaskGoalRefJson} IS NULL OR json_valid(${table.selectedTaskGoalRefJson})`,
    ),
    index("outer_root_viewer_states_viewer_idx").on(
      table.viewerPrincipalId,
      table.updatedAt,
      table.rootId,
    ),
    check(
      "outer_root_viewer_states_revision_check",
      sql`${table.revision} >= 1`,
    ),
    check(
      "outer_root_viewer_states_flags_check",
      sql`${table.unread} IN (0, 1) AND ${table.inboxSettled} IN (0, 1) AND ${table.pinned} IN (0, 1) AND ${table.archived} IN (0, 1) AND ${table.hidden} IN (0, 1)`,
    ),
    check(
      "outer_root_viewer_states_evidence_check",
      sql`${table.viewedThroughEvidenceRefJson} IS NULL OR json_valid(${table.viewedThroughEvidenceRefJson})`,
    ),
  ],
)

const taskAuthorityTables = {
  outerRootResponsibilityGraphRevisions,
  outerRootViewerStates,
}

const taskAuthorityDrizzleModule = currentSchemaModuleFromDrizzleTables({
  id: "task.task-authority",
  owner: "@outer/distro/task",
  tables: Object.values(taskAuthorityTables),
})

function trigger(
  name: string,
  tableName: string,
  body: string,
): CurrentSchemaModule["statements"][number] {
  return {
    id: `task.task-authority.trigger.${name}`,
    object: { type: "trigger", name, tableName },
    statement: sql.raw(`CREATE TRIGGER ${name} ${body}`),
    sqliteExtension: { id: `task-authority.${name}` },
  }
}

const immutableTables = ["outer_root_responsibility_graph_revisions"] as const

const graphRevisedRecordSchemaVersions = journalReadableRecordSchemaVersions(
  TASK_GRAPH_REVISED,
  TASK_GRAPH_REVISED_VERSION,
)
  .map((version) => `'${version}'`)
  .join(", ")

const graphRevisionRecords = (alias: string, state: string) =>
  `SELECT 1 FROM outer_records ${alias} WHERE ${alias}.record_ref = OLD.root_id AND ${alias}.scope_kind = 'space' AND ${alias}.record_family = 'conversation' AND ${alias}.record_schema_version IN (${graphRevisedRecordSchemaVersions}) AND ${alias}.state ${state} AND json_extract(${alias}.record_json, '$.body.value.value.revision.revisionId') = OLD.revision_id AND json_extract(${alias}.record_json, '$.body.value.value.revision.contentAddress') = OLD.content_address`

const graphRevisionSetAside = `(EXISTS (${graphRevisionRecords("aside", "= 'set_aside'")}) AND NOT EXISTS (${graphRevisionRecords("kept", "<> 'set_aside'")}))`

const revisionChains = [
  {
    tableName: "outer_root_responsibility_graph_revisions",
    ownerColumns: ["root_id"],
    parentColumn: "expected_prior_head_revision_id",
  },
] as const

export const taskAuthorityCurrentSchemaModule: CurrentSchemaModule = {
  ...taskAuthorityDrizzleModule,
  statements: [
    ...taskAuthorityDrizzleModule.statements,
    ...immutableTables.flatMap((tableName) =>
      ["UPDATE", "DELETE"].map((operation) =>
        trigger(
          `${tableName}_immutable_${operation.toLowerCase()}`,
          tableName,
          `BEFORE ${operation} ON ${tableName} ${operation === "DELETE" ? `WHEN NOT (${taskRetentionErasureAuthorized("OLD.root_id")} OR ${graphRevisionSetAside})` : ""} BEGIN SELECT RAISE(ABORT, 'root Task authority history is immutable'); END`,
        ),
      ),
    ),
    ...revisionChains.map(({ tableName, ownerColumns, parentColumn }) =>
      trigger(
        `${tableName}_sequence_guard`,
        tableName,
        `BEFORE INSERT ON ${tableName} WHEN NEW.revision > 1 AND NOT EXISTS (SELECT 1 FROM ${tableName} prior WHERE ${ownerColumns.map((column) => `prior.${column} = NEW.${column}`).join(" AND ")} AND prior.revision_id = NEW.${parentColumn} AND prior.revision = NEW.revision - 1) BEGIN SELECT RAISE(ABORT, 'root Task authority revisions must be consecutive'); END`,
      ),
    ),
    trigger(
      "outer_root_viewer_states_revision_guard",
      "outer_root_viewer_states",
      `BEFORE UPDATE ON outer_root_viewer_states WHEN NEW.root_id IS NOT OLD.root_id OR NEW.viewer_principal_id IS NOT OLD.viewer_principal_id OR NEW.revision <> OLD.revision + 1 BEGIN SELECT RAISE(ABORT, 'root Task viewer state requires its exact next revision'); END`,
    ),
  ],
}
