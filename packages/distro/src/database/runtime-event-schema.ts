import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

/** Bounded runtime-event replay projection. */
export const outerRuntimeEvents = sqliteTable(
  "outer_runtime_events",
  {
    eventId: text("event_id").primaryKey(),
    occurredAt: text("occurred_at").notNull(),
    sequence: integer("sequence").notNull(),
    type: text("type").notNull(),
    personId: text("person_id").notNull(),
    tenantId: text("tenant_id"),
    source: text("source").notNull(),
    requestId: text("request_id").notNull(),
    runId: text("run_id"),
    spaceId: text("space_id"),
    threadId: text("thread_id"),
    chatJid: text("chat_jid"),
    connectionId: text("connection_id"),
    propertiesJson: text("properties_json").notNull(),
  },
  (table) => [
    index("outer_runtime_events_user_topic_idx").on(
      table.personId,
      table.type,
      table.occurredAt,
    ),
    index("outer_runtime_events_user_order_idx").on(
      table.personId,
      table.occurredAt,
      table.sequence,
    ),
    index("outer_runtime_events_person_sequence_idx").on(
      table.personId,
      table.sequence,
    ),
  ],
)

/** Exact event-ID authority, intentionally separate from bounded replay. */
export const outerRuntimeEventReceipts = sqliteTable(
  "outer_runtime_event_receipts",
  {
    eventId: text("event_id").primaryKey(),
    personId: text("person_id").notNull(),
    eventJson: text("event_json").notNull(),
    recordedAt: text("recorded_at").notNull(),
  },
  (table) => [
    index("outer_runtime_event_receipts_user_idx").on(
      table.personId,
      table.recordedAt,
    ),
  ],
)
