import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { journalReadableRecordSchemaVersions } from "#outer/journal/entry"
import type { FleetFactRecordFamily } from "@outer/gate/contracts/fleet-fact"
import { FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-computer-author-law-binding"
import { getTableName, sql } from "drizzle-orm"
import {
  check,
  integer,
  sqliteTable,
  type SQLiteTable,
} from "drizzle-orm/sqlite-core"
import {
  outerCollectiveContexts,
  outerCollectiveGateways,
  outerCollectiveInvites,
  outerCollectiveMemberships,
  outerCollectivePolicies,
} from "#outer/database/collective-context-schema"
import {
  outerContextIdentities,
  outerLocalAuthContextBindings,
} from "#outer/database/context-identity-schema"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import {
  outerSpaceMountRemovals,
  outerSpaceMounts,
} from "#outer/database/space-mount-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  outerAccountFolderPreparations,
  outerSpaceFolderCredentialBindings,
  outerSpaceFolderRestrictions,
  outerSpaceFolders,
} from "#outer/database/space-folder-schema"
import { fleetRosterIssuedKind } from "#outer/fleet/roster-journal"
import {
  FOLDER_SYNCED,
  FOLDER_SYNCED_VERSION,
  FOLDER_HEAD_ADVANCED,
  FOLDER_KIND_VERSION,
  FOLDER_VERSION_RECORDED,
  FOLDER_VERSION_RECORDED_VERSION,
} from "#outer/folders/folder-entry"

export const outerAccountDataRevisions = sqliteTable(
  "outer_account_data_revisions",
  {
    id: integer("id").primaryKey(),
    revision: integer("revision").notNull(),
  },
  (table) => [
    check("outer_account_data_revisions_one_row_check", sql`${table.id} = 1`),
  ],
)

const ACCOUNT_DATA_TABLES: ReadonlyArray<SQLiteTable> = [
  outerSpaceMounts,
  outerSpaceMountRemovals,
  outerSpaceFolders,
  outerSpaceFolderRestrictions,
  outerSpaceFolderCredentialBindings,
  outerAccountFolderPreparations,
  outerContextIdentities,
  outerLocalAuthContextBindings,
  outerCollectiveContexts,
  outerCollectiveMemberships,
  outerCollectivePolicies,
  outerCollectiveGateways,
  outerCollectiveInvites,
]

const ACCOUNT_RECORD_FAMILIES: ReadonlyArray<FleetFactRecordFamily> = [
  "configuration",
  "fleet_trust",
  "folder",
  "seat",
  "space_law",
]

const JOURNAL_RECORDS_OUTSIDE_ACCOUNT_FILES = [
  FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
  ...fleetRosterIssuedKind.recordSchemaVersions,
  ...journalReadableRecordSchemaVersions(
    FOLDER_HEAD_ADVANCED,
    FOLDER_KIND_VERSION,
  ),
  ...journalReadableRecordSchemaVersions(
    FOLDER_VERSION_RECORDED,
    FOLDER_VERSION_RECORDED_VERSION,
  ),
  ...journalReadableRecordSchemaVersions(FOLDER_SYNCED, FOLDER_SYNCED_VERSION),
]

const quoted = (values: ReadonlyArray<string>) =>
  values.map((value) => `'${value}'`).join(", ")

const USER_SPACE_COLUMNS_IN_ACCOUNT_FILES = [
  outerUserSpaces.id,
  outerUserSpaces.slug,
  outerUserSpaces.displayName,
  outerUserSpaces.ownerPrincipalKind,
  outerUserSpaces.ownerPrincipalId,
]

const EVENTS = [
  { event: "INSERT", row: "NEW" },
  { event: "UPDATE", row: "NEW" },
  { event: "DELETE", row: "OLD" },
] as const

type TriggerEvent = (typeof EVENTS)[number]

const accountJournalRecord = ({ row }: TriggerEvent) =>
  `${row}.record_family IN (${quoted(ACCOUNT_RECORD_FAMILIES)}) AND ${row}.record_ref NOT LIKE 'task:%' AND ${row}.record_schema_version NOT IN (${quoted(JOURNAL_RECORDS_OUTSIDE_ACCOUNT_FILES)})`

const accountUserSpaceChange = ({ event }: TriggerEvent) =>
  event === "UPDATE"
    ? USER_SPACE_COLUMNS_IN_ACCOUNT_FILES.map(
        (column) => `OLD.${column.name} IS NOT NEW.${column.name}`,
      ).join(" OR ")
    : null

const revisionTriggers = [
  { tableName: getTableName(outerUserSpaces), when: accountUserSpaceChange },
  ...ACCOUNT_DATA_TABLES.map((table) => ({
    tableName: getTableName(table),
    when: () => null,
  })),
  { tableName: getTableName(outerFleetFacts), when: accountJournalRecord },
].flatMap(({ tableName, when }) =>
  EVENTS.map((trigger) => {
    const name = `${tableName}_${trigger.event.toLowerCase()}_account_data_revision`
    const condition = when(trigger)
    return {
      id: `identity.account-data-revision.trigger.${name}`,
      object: { type: "trigger" as const, name, tableName },
      statement: sql.raw(`CREATE TRIGGER ${name}
AFTER ${trigger.event} ON ${tableName}${condition === null ? "" : `\nWHEN ${condition}`}
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END`),
      sqliteExtension: { id: `identity.account-data-revision.${name}` },
    }
  }),
)

const accountDataRevisionDrizzleModule = currentSchemaModuleFromDrizzleTables({
  id: "identity.account-data-revision",
  owner: "@outer/distro/users",
  tables: [outerAccountDataRevisions],
})

export const accountDataRevisionCurrentSchemaModule: CurrentSchemaModule = {
  ...accountDataRevisionDrizzleModule,
  statements: [
    ...accountDataRevisionDrizzleModule.statements,
    ...revisionTriggers,
  ],
}
