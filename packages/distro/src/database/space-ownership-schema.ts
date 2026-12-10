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

export const outerUserSpaces = sqliteTable(
  "outer_user_spaces",
  {
    id: text("id").primaryKey(),
    ownerPrincipalKind: text("owner_principal_kind").notNull(),
    ownerPrincipalId: text("owner_principal_id").notNull(),
    slug: text("slug").notNull(),
    displayName: text("display_name").notNull(),
    description: text("description"),
    workspaceMode: text("workspace_mode").notNull(),
    workingDirectory: text("working_directory"),
    provenanceJson: text("provenance_json"),
    ownerAppConnectionId: text("owner_app_connection_id"),
    ownerAppId: text("owner_app_id"),
    derivedRulesVersionId: text("derived_rules_version_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_user_spaces_owner_slug_uidx").on(
      table.ownerPrincipalKind,
      table.ownerPrincipalId,
      table.slug,
    ),
    index("outer_user_spaces_owner_updated_idx").on(
      table.ownerPrincipalKind,
      table.ownerPrincipalId,
      table.updatedAt,
    ),
    check(
      "outer_user_spaces_owner_kind_check",
      sql`${table.ownerPrincipalKind} IN ('context_identity', 'collective')`,
    ),
    check(
      "outer_user_spaces_owner_id_check",
      sql`length(trim(${table.ownerPrincipalId})) > 0 AND ${table.ownerPrincipalId} <> '__global__'`,
    ),
    check("outer_user_spaces_slug_check", sql`length(trim(${table.slug})) > 0`),
  ],
)

function spaceIdentityForeignKeys(table: {
  readonly spaceId: AnySQLiteColumn
}) {
  return foreignKey({
    columns: [table.spaceId],
    foreignColumns: [outerUserSpaces.id],
  }).onDelete("cascade")
}

export const outerSpaceBindings = sqliteTable(
  "outer_space_bindings",
  {
    key: text("key").primaryKey(),
    spaceId: text("space_id").notNull(),
    kind: text("kind").notNull(),
    role: text("role"),
    itemId: text("item_id").notNull(),
    enabled: text("enabled").notNull(),
    settingsJson: text("settings_json"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [spaceIdentityForeignKeys(table)],
)

export const outerRuntimeProviderAvailability = sqliteTable(
  "outer_runtime_provider_availability",
  {
    cacheKey: text("cache_key").primaryKey(),
    spaceId: text("space_id").notNull(),
    personId: text("person_id").notNull(),
    kind: text("kind").notNull(),
    providerId: text("provider_id").notNull(),
    available: integer("available").notNull(),
    reason: text("reason"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    spaceIdentityForeignKeys(table),
    index("outer_runtime_provider_availability_space_idx").on(table.spaceId),
    check(
      "outer_runtime_provider_availability_user_check",
      sql`${table.personId} <> '__global__'`,
    ),
  ],
)

export const outerDeletedSpaceReaders = sqliteTable(
  "outer_deleted_space_readers",
  {
    spaceId: text("space_id").notNull(),
    contextIdentityId: text("context_identity_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.spaceId, table.contextIdentityId] }),
  ],
)

const spaceOwnershipTables = [
  outerUserSpaces,
  outerSpaceBindings,
  outerRuntimeProviderAvailability,
  outerDeletedSpaceReaders,
] as const

const spaceOwnershipDrizzleModule = currentSchemaModuleFromDrizzleTables({
  id: "space.ownership",
  owner: "@outer/distro/space",
  tables: [...spaceOwnershipTables],
})

const SPACE_IDENTITY_IMMUTABLE_TRIGGER =
  "outer_user_spaces_identity_immutable_update"

export const spaceOwnershipCurrentSchemaModule: CurrentSchemaModule = {
  ...spaceOwnershipDrizzleModule,
  statements: [
    ...spaceOwnershipDrizzleModule.statements,
    {
      id: `space.ownership.trigger.${SPACE_IDENTITY_IMMUTABLE_TRIGGER}`,
      object: {
        type: "trigger",
        name: SPACE_IDENTITY_IMMUTABLE_TRIGGER,
        tableName: "outer_user_spaces",
      },
      statement: sql.raw(`CREATE TRIGGER ${SPACE_IDENTITY_IMMUTABLE_TRIGGER}
BEFORE UPDATE OF id, owner_principal_kind, owner_principal_id ON outer_user_spaces
BEGIN
  SELECT RAISE(ABORT, 'space_identity_immutable');
END`),
      sqliteExtension: {
        id: `space.ownership.${SPACE_IDENTITY_IMMUTABLE_TRIGGER}`,
      },
    },
  ],
}
