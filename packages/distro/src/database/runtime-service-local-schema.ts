import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export const outerServiceRuntimeStatuses = sqliteTable(
  "outer_service_runtime_statuses",
  {
    personId: text("person_id").notNull(),
    spaceId: text("space_id").notNull(),
    serviceId: text("service_id").notNull(),
    statusKey: text("status_key").notNull(),
    label: text("label").notNull(),
    state: text("state").notNull(),
    error: text("error"),
    lastTriggeredAt: text("last_triggered_at"),
    noticeJson: text("notice_json"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.personId,
        table.spaceId,
        table.serviceId,
        table.statusKey,
      ],
    }),
  ],
)

export const outerRuntimeProviderStorageKv = sqliteTable(
  "outer_provider_storage_kv",
  {
    personId: text("person_id").notNull(),
    pluginId: text("plugin_id").notNull(),
    serviceId: text("service_id").notNull(),
    scope: text("scope").notNull(),
    spaceId: text("space_id").notNull().default(""),
    namespace: text("namespace").notNull().default("default"),
    key: text("key").notNull(),
    valueJson: text("value_json").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.personId,
        table.pluginId,
        table.serviceId,
        table.scope,
        table.spaceId,
        table.namespace,
        table.key,
      ],
    }),
    index("outer_provider_storage_kv_list_idx").on(
      table.personId,
      table.pluginId,
      table.serviceId,
      table.scope,
      table.spaceId,
      table.namespace,
      table.key,
    ),
  ],
)

export const outerSecretStoreRefs = sqliteTable(
  "outer_secret_store_refs",
  {
    ref: text("ref").primaryKey(),
    scope: text("scope").notNull(),
    backend: text("backend").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("outer_secret_store_refs_scope_idx").on(table.scope, table.ref),
  ],
)

export const outerRuntimeChannels = sqliteTable(
  "outer_user_runtime_channels_v2",
  {
    key: text("key").primaryKey(),
    personId: text("person_id").notNull(),
    id: text("id").notNull(),
    connectionId: text("connection_id").notNull(),
    appId: text("app_id"),
    displayName: text("display_name"),
    jidPrefixesJson: text("jid_prefixes_json").notNull(),
    capabilitiesJson: text("capabilities_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("outer_user_runtime_channels_user_id_idx").on(
      table.personId,
      table.id,
    ),
  ],
)

export const outerRuntimeChannelOutboundAcks = sqliteTable(
  "outer_user_runtime_channel_outbound_acks",
  {
    key: text("key").primaryKey(),
    personId: text("person_id").notNull(),
    connectionId: text("connection_id").notNull(),
    outboundId: text("outbound_id").notNull(),
    ackedAt: text("acked_at").notNull(),
  },
  (table) => [
    index("outer_user_runtime_channel_outbound_acks_connection_idx").on(
      table.personId,
      table.connectionId,
    ),
  ],
)

export const outerUserRuntimes = sqliteTable("outer_user_runtime_lifecycle", {
  personId: text("person_id").primaryKey(),
  runtimeInstanceId: text("runtime_instance_id"),
  ready: integer("ready").notNull(),
  lifecycleState: text("lifecycle_state").notNull(),
  startedAt: text("started_at"),
  stoppedAt: text("stopped_at"),
  heartbeatAt: text("heartbeat_at"),
  updatedAt: text("updated_at").notNull(),
  refreshReason: text("refresh_reason"),
  stopReason: text("stop_reason"),
  socketConnectionId: text("socket_connection_id"),
  socketClientKind: text("socket_client_kind"),
  socketConnectedAt: text("socket_connected_at"),
  socketDisconnectedAt: text("socket_disconnected_at"),
  restartCount: integer("restart_count").notNull(),
  restartAfterAt: text("restart_after_at"),
  crashTimestampsJson: text("crash_timestamps_json").notNull(),
  lastError: text("last_error"),
})
