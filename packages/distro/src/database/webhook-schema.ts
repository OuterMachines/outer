import {
  type SqliteGatewayDatabaseService,
  sqliteTableColumnNames,
} from "@outer/gate-adapters/sqlite"
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

const OUTER_WEBHOOK_TABLES = [
  "outer_webhook_endpoints",
  "outer_webhook_delivery_failures",
  "outer_webhook_probe_alerts",
] as const
type WebhookTableName = (typeof OUTER_WEBHOOK_TABLES)[number]

export const outerWebhookEndpoints = sqliteTable(
  "outer_webhook_endpoints",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull(),
    tenantId: text("tenant_id"),
    displayName: text("display_name").notNull(),
    spaceId: text("space_id"),
    eventType: text("event_type").notNull(),
    providerKind: text("provider_kind").notNull(),
    secretHash: text("secret_hash").notNull(),
    signingSecret: text("signing_secret"),
    enabled: text("enabled").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    rotatedAt: text("rotated_at"),
    lastTriggeredAt: text("last_triggered_at"),
  },
  (table) => [
    index("outer_webhook_endpoints_user_idx").on(table.personId, table.id),
  ],
)

export const outerTaskWebhookSubscriptions = sqliteTable(
  "outer_task_webhook_subscriptions",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull(),
    triggerKey: text("trigger_key").notNull(),
    spaceId: text("space_id").notNull(),
    personId: text("person_id").notNull(),
    sourceJson: text("source_json").notNull(),
    endpointId: text("endpoint_id").notNull(),
    publicUrl: text("public_url"),
    status: text("status", {
      enum: ["pending", "available", "ready", "failed", "disabled"],
    }).notNull(),
    message: text("message"),
    lastReceivedAt: text("last_received_at"),
  },
  (table) => [
    uniqueIndex("outer_task_webhook_endpoint_idx").on(table.endpointId),
    index("outer_task_webhook_task_idx").on(table.taskId, table.triggerKey),
  ],
)

export const outerWebhookDeliveryFailures = sqliteTable(
  "outer_webhook_delivery_failures",
  {
    id: text("id").primaryKey(),
    endpointId: text("endpoint_id").notNull(),
    personId: text("person_id").notNull(),
    reason: text("reason").notNull(),
    occurredAt: text("occurred_at").notNull(),
    sourceAddress: text("source_address"),
    sourceHeadersJson: text("source_headers_json").notNull(),
  },
  (table) => [
    index("outer_webhook_delivery_failures_endpoint_idx").on(
      table.endpointId,
      table.reason,
      table.occurredAt,
    ),
  ],
)

export const outerWebhookProbeAlerts = sqliteTable(
  "outer_webhook_probe_alerts",
  {
    id: text("id").primaryKey(),
    endpointId: text("endpoint_id").notNull(),
    personId: text("person_id").notNull(),
    reason: text("reason").notNull(),
    triggeredAt: text("triggered_at").notNull(),
    countAtTrigger: integer("count_at_trigger").notNull(),
    sourceAddressesJson: text("source_addresses_json").notNull(),
  },
  (table) => [
    uniqueIndex("outer_webhook_probe_alerts_endpoint_reason_idx").on(
      table.endpointId,
      table.reason,
    ),
  ],
)

const webhookTableColumns = {
  outer_webhook_endpoints: [
    "id",
    "person_id",
    "tenant_id",
    "display_name",
    "space_id",
    "event_type",
    "provider_kind",
    "secret_hash",
    "signing_secret",
    "enabled",
    "created_at",
    "updated_at",
    "rotated_at",
    "last_triggered_at",
  ],
  outer_webhook_delivery_failures: [
    "id",
    "endpoint_id",
    "person_id",
    "reason",
    "occurred_at",
    "source_address",
    "source_headers_json",
  ],
  outer_webhook_probe_alerts: [
    "id",
    "endpoint_id",
    "person_id",
    "reason",
    "triggered_at",
    "count_at_trigger",
    "source_addresses_json",
  ],
} satisfies Record<WebhookTableName, ReadonlyArray<string>>

export function assertWebhookTables(input: {
  readonly database: SqliteGatewayDatabaseService
}) {
  return Effect.forEach(
    OUTER_WEBHOOK_TABLES,
    (tableName) =>
      sqliteTableColumnNames(input.database.db, tableName).pipe(
        Effect.flatMap((columns) => {
          const missing = webhookTableColumns[tableName].filter(
            (column) => !columns.has(column),
          )
          if (columns.size === 0 || missing.length > 0) {
            return Effect.fail(
              new Error(
                `Webhook substrate table "${tableName}" is missing required columns (${missing.join(", ") || "table missing"}); declare the current product schema before constructing webhook repositories.`,
              ),
            )
          }
          return Effect.void
        }),
      ),
    { discard: true },
  )
}
