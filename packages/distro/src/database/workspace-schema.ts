import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerWorkspaceAccessGrants = sqliteTable(
  "outer_workspace_access_grants",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull(),
    spaceId: text("space_id").notNull(),
    siteRefJson: text("site_ref_json"),
    threadId: text("thread_id"),
    runId: text("run_id"),
    scope: text("scope").notNull(),
    rootRole: text("root_role").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceId: text("source_id"),
    producerKind: text("producer_kind"),
    producerId: text("producer_id"),
    hostPath: text("host_path").notNull(),
    canonicalHostPath: text("canonical_host_path").notNull(),
    targetPath: text("target_path"),
    accessMode: text("access_mode").notNull(),
    permissionPattern: text("permission_pattern"),
    restartRequired: integer("restart_required").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    expiresAt: text("expires_at"),
    revokedAt: text("revoked_at"),
    metadataJson: text("metadata_json"),
  },
  (table) => [
    index("outer_workspace_access_grants_person_status_space_idx").on(
      table.personId,
      table.status,
      table.spaceId,
    ),
    index("outer_workspace_access_grants_status_space_idx").on(
      table.status,
      table.spaceId,
    ),
  ],
)
