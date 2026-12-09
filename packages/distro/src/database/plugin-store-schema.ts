import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerPluginInstalls = sqliteTable(
  "outer_plugin_installs",
  {
    pluginId: text("plugin_id").notNull(),
    installed: integer("installed", { mode: "boolean" }).notNull(),
    wantedChecksum: text("wanted_checksum"),
    decidedBy: text("decided_by").notNull(),
    decidedOn: text("decided_on").notNull(),
    decidedAt: text("decided_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outer_plugin_installs_pk",
      columns: [table.pluginId],
    }),
  ],
)

export const outerPluginLineIntents = sqliteTable(
  "outer_plugin_line_intents",
  {
    spaceId: text("space_id").notNull(),
    spaceSlug: text("space_slug").notNull(),
    pluginId: text("plugin_id").notNull(),
    wanted: integer("wanted", { mode: "boolean" }).notNull(),
    waitsForHolder: integer("waits_for_holder", { mode: "boolean" }).notNull(),
    personId: text("person_id").notNull(),
    role: text("role").notNull(),
    computersJson: text("computers_json"),
    grantsJson: text("grants_json"),
    decidedAt: text("decided_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outer_plugin_line_intents_pk",
      columns: [table.spaceId, table.pluginId],
    }),
  ],
)

export const outerPluginDataDeletions = sqliteTable(
  "outer_plugin_data_deletions",
  {
    pluginId: text("plugin_id").notNull(),
    decidedAt: text("decided_at").notNull(),
    decidedBy: text("decided_by").notNull(),
    doneAt: text("done_at"),
  },
  (table) => [
    primaryKey({
      name: "outer_plugin_data_deletions_pk",
      columns: [table.pluginId, table.decidedAt],
    }),
  ],
)

export const outerPluginBuilds = sqliteTable(
  "outer_plugin_builds",
  {
    pluginId: text("plugin_id").notNull(),
    checksum: text("checksum").notNull(),
    trusted: integer("trusted", { mode: "boolean" }).notNull(),
    previousChecksum: text("previous_checksum"),
    previousTrusted: integer("previous_trusted", { mode: "boolean" }).notNull(),
    movedAt: text("moved_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outer_plugin_builds_pk",
      columns: [table.pluginId],
    }),
  ],
)
