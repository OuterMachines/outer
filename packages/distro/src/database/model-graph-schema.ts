import {
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const outerModelGraphRevisions = sqliteTable(
  "outer_model_graph_revisions",
  {
    revisionId: text("revision_id").primaryKey(),
    providerId: text("provider_id").notNull(),
    graphId: text("graph_id").notNull(),
    sourcePluginId: text("source_plugin_id"),
    sourceArtifactFingerprint: text("source_artifact_fingerprint"),
    modelCount: integer("model_count").notNull(),
    accessProviderCount: integer("access_provider_count").notNull(),
    routeCount: integer("route_count").notNull(),
    metadataJson: text("metadata_json"),
    refreshedAt: text("refreshed_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_model_graph_revisions_provider_uidx").on(
      table.providerId,
    ),
  ],
)

export const outerModelGraphModels = sqliteTable(
  "outer_model_graph_models",
  {
    revisionId: text("revision_id").notNull(),
    modelId: text("model_id").notNull(),
    modelJson: text("model_json").notNull(),
  },
  (table) => [primaryKey({ columns: [table.revisionId, table.modelId] })],
)

export const outerModelGraphAccessProviders = sqliteTable(
  "outer_model_graph_access_providers",
  {
    revisionId: text("revision_id").notNull(),
    accessProviderId: text("access_provider_id").notNull(),
    accessProviderJson: text("access_provider_json").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.revisionId, table.accessProviderId] }),
  ],
)

export const outerModelGraphRoutes = sqliteTable(
  "outer_model_graph_routes",
  {
    revisionId: text("revision_id").notNull(),
    accessProviderId: text("access_provider_id").notNull(),
    routeId: text("route_id").notNull(),
    routeJson: text("route_json").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.revisionId, table.accessProviderId, table.routeId],
    }),
  ],
)
