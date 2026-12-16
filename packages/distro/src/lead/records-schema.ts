import {
  taskCheckpointChecks,
  taskCheckpointStates,
} from "#outer/lead/task-checkpoint-schema"
import { and, eq, ne, or, sql, type SQLWrapper } from "drizzle-orm"
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const SET_ASIDE_HELD_NO_REVISION = 0
export const RECORD_PENDING_POSITION = 4_503_599_627_370_496

export const recordEntryValuePath = (path: `$.${string}`) =>
  `$.body.value.value${path.slice(1)}`

export const recordJsonValue = (record: SQLWrapper, path: string) =>
  sql`json_extract(${record}, ${sql.raw(`'${path}'`)})`

export const CONVERSATION_PROJECTED_VALUES = [
  "$.attemptId",
  "$.toolCallId",
  "$.toolName",
  "$.phase",
  "$.taskId",
] as const

export const RECORD_RECEIPT_INDEX = "outer_records_receipt_idx"
export const RECORD_FAMILY_SUBJECT_POSITION_INDEX =
  "outer_records_family_subject_position_idx"

export const CONVERSATION_PROJECTION_INDEX =
  "outer_records_conversation_projection_idx"

export const outerRecords = sqliteTable(
  "outer_records",
  {
    recordId: text("record_id").primaryKey(),
    owner: text("owner").notNull(),
    scopeKind: text("scope_kind", {
      enum: ["context", "space", "collective"],
    }).notNull(),
    scopeIdentityId: text("scope_identity_id").notNull(),
    recordFamily: text("record_family").notNull(),
    recordSchemaVersion: text("record_schema_version").notNull(),
    recordRef: text("record_ref").notNull(),
    authorComputerId: text("author_computer_id").notNull(),
    logSequence: integer("log_sequence").notNull(),
    revision: integer("revision"),
    position: integer("position").notNull(),
    state: text("state", {
      enum: ["pending", "confirmed", "set_aside"],
    }).notNull(),
    setAsideReason: text("set_aside_reason"),
    stream: text("stream", { enum: ["task", "folder"] }),
    streamPosition: integer("stream_position"),
    claim: text("claim"),
    commandId: text("command_id"),
    rootId: text("root_id"),
    valueRef: text("value_ref"),
    writtenAt: text("written_at").notNull(),
    recordJson: text("record_json").notNull(),
  },
  (table) => [
    uniqueIndex("outer_records_log_uidx").on(
      table.owner,
      table.authorComputerId,
      table.logSequence,
    ),
    index("outer_records_owner_position_idx").on(table.owner, table.position),
    index("outer_records_record_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordFamily,
      table.recordSchemaVersion,
      table.recordRef,
    ),
    index("outer_records_record_position_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordFamily,
      table.recordSchemaVersion,
      table.recordRef,
      table.position,
    ),
    index("outer_records_scope_family_version_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordFamily,
      table.recordSchemaVersion,
    ),
    index("outer_records_command_idx").on(
      table.commandId,
      table.scopeKind,
      table.scopeIdentityId,
      table.recordRef,
    ),
    index("outer_records_subject_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordRef,
      table.position,
    ),
    index("outer_records_value_ref_idx")
      .on(
        table.scopeKind,
        table.scopeIdentityId,
        table.recordRef,
        table.valueRef,
      )
      .where(sql`${table.valueRef} IS NOT NULL`),
    index("outer_records_family_subject_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordFamily,
      table.recordRef,
    ),
    index(RECORD_FAMILY_SUBJECT_POSITION_INDEX).on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordFamily,
      table.recordRef,
      table.position,
    ),
    index("outer_records_destination_task_idx")
      .on(
        table.scopeKind,
        table.scopeIdentityId,
        table.recordFamily,
        recordJsonValue(
          sql.identifier(table.recordJson.name),
          recordEntryValuePath("$.destination.taskId"),
        ),
        table.position,
      )
      .where(
        sql`${recordJsonValue(
          sql.identifier(table.recordJson.name),
          recordEntryValuePath("$.destination.taskId"),
        )} IS NOT NULL`,
      ),
    index("outer_records_claim_idx")
      .on(
        table.scopeKind,
        table.scopeIdentityId,
        table.recordFamily,
        table.recordRef,
        table.claim,
      )
      .where(sql`${table.claim} IS NOT NULL`),
    index("outer_records_set_aside_idx")
      .on(table.scopeKind, table.scopeIdentityId, table.recordRef)
      .where(sql`${table.state} = 'set_aside'`),
    index("outer_records_pending_owner_ref_idx")
      .on(table.owner, table.recordRef, table.stream, table.recordId)
      .where(sql`${table.state} = 'pending'`),
    index("outer_records_task_idx").on(
      table.rootId,
      table.recordSchemaVersion,
      table.recordRef,
    ),
    index(RECORD_RECEIPT_INDEX).on(table.recordId, table.revision, table.state),
    index(CONVERSATION_PROJECTION_INDEX)
      .on(
        table.scopeKind,
        table.scopeIdentityId,
        table.recordRef,
        table.recordSchemaVersion,
        ...CONVERSATION_PROJECTED_VALUES.map((path) =>
          recordJsonValue(
            sql.identifier(table.recordJson.name),
            recordEntryValuePath(path),
          ),
        ),
      )
      .where(
        sql`${table.recordFamily} = 'conversation' AND ${table.valueRef} IS NULL`,
      ),
    check(
      "outer_records_position_check",
      sql`${table.logSequence} >= 1 AND ((${table.state} = 'pending' AND ${table.revision} IS NULL) OR (${table.state} <> 'pending' AND ${table.revision} IS NOT NULL))`,
    ),
  ],
)

export const outerJournalHolds = sqliteTable(
  "outer_journal_holds",
  {
    sequence: integer("sequence").notNull(),
    heldRecordId: text("held_record_id")
      .primaryKey()
      .references(() => outerRecords.recordId, { onDelete: "restrict" }),
    recordFamily: text("record_family").notNull(),
    recordSchemaVersion: text("record_schema_version").notNull(),
    heldAt: text("held_at").notNull(),
  },
  (table) => [
    check("outer_journal_holds_sequence_check", sql`${table.sequence} >= 1`),
  ],
)

const digestCheck = (column: SQLWrapper) =>
  sql`length(${column}) = 71 AND substr(${column}, 1, 7) = 'sha256:' AND substr(${column}, 8) NOT GLOB '*[^0-9a-f]*'`

export const outerJournalContent = sqliteTable(
  "outer_journal_content",
  {
    digest: text("digest").primaryKey(),
    scopeKind: text("scope_kind", {
      enum: ["context", "space", "collective"],
    }).notNull(),
    scopeIdentityId: text("scope_identity_id").notNull(),
    subject: text("subject").notNull(),
    nonce: text("nonce").notNull(),
    valueJson: text("value_json").notNull(),
    textsJson: text("texts_json"),
  },
  (table) => [
    index("outer_journal_content_subject_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.subject,
    ),
    check(
      "outer_journal_content_digest_check",
      sql`${digestCheck(table.digest)} AND json_valid(${table.valueJson})`,
    ),
  ],
)

export const outerLeadWriteOutbox = sqliteTable(
  "outer_lead_write_outbox",
  {
    writeId: text("write_id").primaryKey(),
    sequence: integer("sequence").notNull(),
    owner: text("owner").notNull(),
    objectKey: text("object_key").notNull(),
    writeJson: text("write_json").notNull(),
    queuedAt: text("queued_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_lead_write_outbox_sequence_idx").on(
      table.owner,
      table.sequence,
    ),
    index("outer_lead_write_outbox_key_idx").on(
      table.owner,
      table.objectKey,
      table.sequence,
    ),
  ],
)

export const recordsTables = {
  taskCheckpointChecks,
  taskCheckpointStates,
  outerRecords,
  outerJournalHolds,
  outerJournalContent,
  outerLeadWriteOutbox,
} as const

export const recordTakesEffect = ne(outerRecords.state, "set_aside")

export const recordIsPending = sql`${outerRecords.state} = 'pending'`

export const recordReceiptAbsent = (itemId: SQLWrapper, revision: SQLWrapper) =>
  sql`not exists (select 1 from ${outerRecords} indexed by ${sql.identifier(RECORD_RECEIPT_INDEX)} where ${outerRecords.recordId} = ${itemId} and ${outerRecords.revision} = ${revision})`

export const TAKEN_AFTER_SET_ASIDE = "taken after it was set aside"
export const REFUSED_BY_ITS_KIND = "refused_by_its_kind"
export const REFUSED_BY_ITS_STREAM = "refused_by_its_stream"

export const recordAwaitsItsLead = or(
  eq(outerRecords.state, "pending"),
  and(
    eq(outerRecords.state, "set_aside"),
    eq(outerRecords.setAsideReason, REFUSED_BY_ITS_STREAM),
  ),
)
