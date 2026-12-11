import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { SPACE_REFS_SCHEMA_VERSION } from "@outer/gate/contracts/space-refs"
import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const PERSONAL_ROOT_SCHEMA_VERSION = "personal-root.v1" as const

export const outerSpaceMounts = sqliteTable(
  "outer_space_mounts",
  {
    mountId: text("mount_id").primaryKey(),
    schemaVersion: text("schema_version").notNull(),
    viewerPrincipalKind: text("viewer_principal_kind").notNull(),
    viewerPrincipalId: text("viewer_principal_id").notNull(),
    spaceId: text("space_id").notNull(),
    parentMountId: text("parent_mount_id"),
    position: integer("position").notNull(),
    presentationJson: text("presentation_json").notNull(),
    revision: integer("revision").notNull(),
    entryId: text("entry_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_space_mounts_viewer_space_uidx").on(
      table.viewerPrincipalKind,
      table.viewerPrincipalId,
      table.spaceId,
    ),
    uniqueIndex("outer_space_mounts_identity_scope_uidx").on(
      table.mountId,
      table.viewerPrincipalKind,
      table.viewerPrincipalId,
      table.spaceId,
    ),
    uniqueIndex("outer_space_mounts_personal_top_level_uidx")
      .on(table.viewerPrincipalKind, table.viewerPrincipalId)
      .where(
        sql`${table.viewerPrincipalKind} = 'context_identity' AND ${table.parentMountId} IS NULL`,
      ),
    index("outer_space_mounts_viewer_parent_order_idx").on(
      table.viewerPrincipalKind,
      table.viewerPrincipalId,
      table.parentMountId,
      table.position,
      table.mountId,
    ),
    index("outer_space_mounts_space_idx").on(table.spaceId),
    check(
      "outer_space_mounts_schema_version_check",
      sql`${table.schemaVersion} = ${sql.raw(`'${SPACE_REFS_SCHEMA_VERSION}'`)}`,
    ),
    check(
      "outer_space_mounts_mount_id_check",
      sql`length(trim(${table.mountId})) > 0`,
    ),
    check(
      "outer_space_mounts_viewer_kind_check",
      sql`${table.viewerPrincipalKind} IN ('context_identity', 'collective')`,
    ),
    check(
      "outer_space_mounts_viewer_id_check",
      sql`length(trim(${table.viewerPrincipalId})) > 0 AND ${table.viewerPrincipalId} <> '__global__'`,
    ),
    check("outer_space_mounts_position_check", sql`${table.position} >= 0`),
    check("outer_space_mounts_revision_check", sql`${table.revision} >= 1`),
    check(
      "outer_space_mounts_not_self_parent_check",
      sql`${table.parentMountId} IS NULL OR ${table.parentMountId} <> ${table.mountId}`,
    ),
  ],
)

export const outerSpaceMountRemovals = sqliteTable(
  "outer_space_mount_removals",
  {
    viewerPrincipalId: text("viewer_principal_id").notNull(),
    mountId: text("mount_id").notNull(),
    spaceId: text("space_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.viewerPrincipalId, table.mountId] }),
    index("outer_space_mount_removals_viewer_space_idx").on(
      table.viewerPrincipalId,
      table.spaceId,
    ),
  ],
)

const drizzleModule = currentSchemaModuleFromDrizzleTables({
  id: "space.personal-root-mounts",
  owner: "@outer/distro/spaces",
  tables: [outerSpaceMounts, outerSpaceMountRemovals],
})

export const spaceMountCurrentSchemaModule: CurrentSchemaModule = drizzleModule
