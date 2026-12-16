import { sql } from "drizzle-orm"
import {
  index,
  type SQLiteColumn,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

type LeadFeedColumns = {
  readonly kind: SQLiteColumn
  readonly entryJson: SQLiteColumn
}

export const leadAdmissionRow = (columns: LeadFeedColumns) =>
  sql`${sql.identifier(columns.kind.name)} = 'record' AND json_extract(${sql.identifier(columns.entryJson.name)}, '$.item.record.body.kind') = 'conversation/task.admitted.v1'`

export const leadSettledRow = (columns: LeadFeedColumns) =>
  sql`${sql.identifier(columns.kind.name)} = 'record' AND json_extract(${sql.identifier(columns.entryJson.name)}, '$.item.record.body.kind') = 'conversation/task.settled.v1'`

export const leadRecordTask = (columns: LeadFeedColumns) =>
  sql`json_extract(${sql.identifier(columns.entryJson.name)}, '$.item.record.body.task')`

export const LEAD_FEED_SETTLED_ITEM_INDEX = "outer_lead_feed_settled_item_idx"

export const outerLeadFeed = sqliteTable(
  "outer_lead_feed",
  {
    owner: text("owner").notNull(),
    revision: integer("revision").notNull(),
    term: integer("term").notNull(),
    termLead: text("term_lead").notNull(),
    chain: text("chain").notNull(),
    kind: text("kind", {
      enum: ["record", "set_aside", "write", "term"],
    }).notNull(),
    itemId: text("item_id"),
    author: text("author"),
    sequence: integer("sequence"),
    previousTaskRevision: integer("previous_task_revision"),
    objectKey: text("object_key"),
    space: text("space"),
    task: text("task"),
    at: text("at").notNull(),
    bytes: integer("bytes").notNull(),
    entryJson: text("entry_json").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.revision] }),
    uniqueIndex("outer_lead_feed_item_idx").on(table.owner, table.itemId),
    index("outer_lead_feed_object_idx").on(
      table.owner,
      table.objectKey,
      table.revision,
    ),
    index("outer_lead_feed_log_idx").on(
      table.owner,
      table.author,
      table.sequence,
    ),
    index("outer_lead_feed_task_idx").on(
      table.owner,
      table.task,
      table.revision,
    ),
    index("outer_lead_feed_task_progress_idx").on(
      table.owner,
      table.task,
      table.revision,
      table.itemId,
      table.chain,
      table.previousTaskRevision,
    ),
    index("outer_lead_feed_space_task_idx").on(
      table.owner,
      table.space,
      table.task,
      table.revision,
    ),
    index("outer_lead_feed_birth_idx")
      .on(table.owner, leadRecordTask(table), table.revision)
      .where(leadAdmissionRow(table)),
    index("outer_lead_feed_settled_idx")
      .on(table.owner, table.task, table.revision)
      .where(leadSettledRow(table)),
    index("outer_lead_feed_rev_kind_idx").on(
      table.owner,
      table.revision,
      table.kind,
      table.itemId,
    ),
    index(LEAD_FEED_SETTLED_ITEM_INDEX)
      .on(table.owner, table.task, table.revision, table.itemId)
      .where(leadSettledRow(table)),
  ],
)

export const outerLeadBackfill = sqliteTable("outer_lead_backfill", {
  owner: text("owner").primaryKey(),
  cutRevision: integer("cut_revision").notNull(),
  hasTaskHeads: integer("has_task_heads", { mode: "boolean" })
    .notNull()
    .default(sql`0`),
  beforeRevision: integer("before_revision").notNull(),
  state: text("state", { enum: ["running", "complete"] }).notNull(),
  updatedAt: text("updated_at").notNull(),
})

export const outerLeadTaskLag = sqliteTable(
  "outer_lead_task_lag",
  {
    owner: text("owner").notNull(),
    task: text("task").notNull(),
    takenThrough: integer("taken_through").notNull(),
    processed: integer("processed").notNull(),
    since: integer("since").notNull(),
  },
  (table) => [primaryKey({ columns: [table.owner, table.task] })],
)

export const outerLeadTaskHeads = sqliteTable(
  "outer_lead_task_heads",
  {
    owner: text("owner").notNull(),
    task: text("task").notNull(),
    cutRevision: integer("cut_revision").notNull(),
    head: integer("head").notNull(),
    chain: text("chain").notNull(),
    records: integer("records").notNull(),
    space: text("space"),
    rootId: text("root_id"),
    stateKnown: integer("state_known", { mode: "boolean" }).notNull(),
    settled: integer("settled", { mode: "boolean" }).notNull(),
    outcome: text("outcome", { enum: ["succeeded", "failed", "canceled"] }),
    holder: text("holder"),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.task] }),
    index("outer_lead_task_heads_space_idx").on(table.owner, table.space),
    index("outer_lead_task_heads_settled_idx").on(
      table.owner,
      table.settled,
      table.task,
    ),
  ],
)

export const outerLeadObjects = sqliteTable(
  "outer_lead_objects",
  {
    owner: text("owner").notNull(),
    key: text("key").notNull(),
    valueJson: text("value_json").notNull(),
    version: text("version").notNull(),
    revision: integer("revision").notNull(),
  },
  (table) => [primaryKey({ columns: [table.owner, table.key] })],
)

export const outerOfflineWithdrawals = sqliteTable(
  "outer_offline_withdrawals",
  {
    owner: text("owner").notNull(),
    host: text("host").notNull(),
    peer: text("peer").notNull(),
    spaceId: text("space_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.owner, table.host, table.peer, table.spaceId],
    }),
  ],
)

export const outerOfflineClocks = sqliteTable("outer_offline_clocks", {
  owner: text("owner").primaryKey(),
  observedAt: integer("observed_at").notNull(),
  invalidBefore: integer("invalid_before"),
})

export const outerLeadTerms = sqliteTable(
  "outer_lead_terms",
  {
    owner: text("owner").notNull(),
    term: integer("term").notNull(),
    lead: text("lead").notNull(),
    fromRevision: integer("from_revision").notNull(),
    fromChain: text("from_chain"),
  },
  (table) => [primaryKey({ columns: [table.owner, table.term] })],
)

export const outerLeadContent = sqliteTable("outer_lead_content", {
  address: text("address").primaryKey(),
  size: integer("size").notNull(),
  complete: integer("complete", { mode: "boolean" }).notNull(),
})

export const outerLeadContentUploads = sqliteTable(
  "outer_lead_content_uploads",
  {
    owner: text("owner").notNull(),
    address: text("address").notNull(),
    size: integer("size").notNull(),
  },
  (table) => [primaryKey({ columns: [table.owner, table.address] })],
)

export const outerLeadContentHolders = sqliteTable(
  "outer_lead_content_holders",
  {
    owner: text("owner").notNull(),
    address: text("address").notNull(),
  },
  (table) => [primaryKey({ columns: [table.owner, table.address] })],
)

export const outerLeadCarryContent = sqliteTable(
  "outer_lead_carry_content",
  {
    owner: text("owner").notNull(),
    address: text("address").notNull(),
    task: text("task").notNull(),
    putAt: text("put_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.owner, table.address] }),
    index("outer_lead_carry_content_task_idx").on(table.owner, table.task),
  ],
)

export const leadTables = {
  outerLeadFeed,
  outerLeadBackfill,
  outerLeadTaskHeads,
  outerLeadTaskLag,
  outerLeadObjects,
  outerOfflineClocks,
  outerOfflineWithdrawals,
  outerLeadTerms,
  outerLeadContent,
  outerLeadContentUploads,
  outerLeadContentHolders,
  outerLeadCarryContent,
} as const
