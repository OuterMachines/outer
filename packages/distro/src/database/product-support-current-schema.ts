import { fleetCredentialCustodyCurrentSchemaModule } from "#outer/database/fleet-credential-custody-schema"
import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { getTableName, sql } from "drizzle-orm"
import type { SQLiteTable } from "drizzle-orm/sqlite-core"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  outerFleetFacts,
  outerJournalContent,
} from "#outer/database/fleet-fact-schema"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { outerUserSetupState } from "#outer/database/user-setup-schema"
import {
  outerPluginBuilds,
  outerPluginDataDeletions,
  outerPluginInstalls,
  outerPluginLineIntents,
} from "#outer/database/plugin-store-schema"
import {
  outerModelGraphAccessProviders,
  outerModelGraphModels,
  outerModelGraphRevisions,
  outerModelGraphRoutes,
} from "#outer/database/model-graph-schema"
import {
  pairedUploadChunks,
  pairedUploads,
} from "#outer/database/paired-upload-schema"
import { outerWorkspaceAccessGrants } from "#outer/database/workspace-schema"
import {
  outerRetentionDeletionReceipts,
  outerRetentionJobs,
  outerRootRetentionErasureAdmissions,
  taskRetentionErasureAdmissionAuthority,
  outerRetentionManagedObjectDeletions,
  outerRetentionParticipantOperations,
  outerRetentionParticipantReceipts,
  outerRetentionPreviews,
  outerRetentionStreamOwners,
  outerRootRetentionStates,
} from "#outer/database/retention-schema"
import {
  outerWebhookDeliveryFailures,
  outerWebhookEndpoints,
  outerTaskWebhookSubscriptions,
  outerWebhookProbeAlerts,
} from "#outer/database/webhook-schema"

function trigger(input: {
  readonly moduleId: string
  readonly name: string
  readonly tableName: string
  readonly statement: string
}): CurrentSchemaModule["statements"][number] {
  return {
    id: `${input.moduleId}.trigger.${input.name}`,
    object: {
      type: "trigger",
      name: input.name,
      tableName: input.tableName,
    },
    statement: sql.raw(input.statement),
    sqliteExtension: { id: `${input.moduleId}.${input.name}` },
  }
}

const retentionDrizzleModule = currentSchemaModuleFromDrizzleTables({
  id: "product.retention",
  owner: "@outer/distro/product",
  tables: [
    outerRootRetentionStates,
    outerRetentionStreamOwners,
    outerRetentionPreviews,
    outerRetentionJobs,
    outerRootRetentionErasureAdmissions,
    outerRetentionParticipantReceipts,
    outerRetentionParticipantOperations,
    outerRetentionManagedObjectDeletions,
    outerRetentionDeletionReceipts,
  ],
})

const ROOT_RETENTION_EVENTS = [
  { event: "INSERT", row: "NEW" },
  { event: "UPDATE", row: "NEW" },
  { event: "DELETE", row: "OLD" },
] as const

type RootRetentionEvent = (typeof ROOT_RETENTION_EVENTS)[number]

const rootOfTask = (taskId: string) =>
  `coalesce((SELECT ${taskRows.rootId.name} FROM ${getTableName(taskRows)} WHERE ${taskRows.taskId.name} = ${taskId}), ${taskId})`

const rootRetentionInputs: ReadonlyArray<{
  readonly table: SQLiteTable
  readonly events: ReadonlyArray<RootRetentionEvent["event"]>
  readonly root: (row: RootRetentionEvent["row"]) => string
  readonly when?: (row: RootRetentionEvent["row"]) => string
}> = [
  {
    table: taskRows,
    events: ["INSERT", "UPDATE", "DELETE"],
    root: (row) => `${row}.${taskRows.rootId.name}`,
  },
  {
    table: executionAttempts,
    events: ["INSERT", "UPDATE", "DELETE"],
    root: (row) => rootOfTask(`${row}.${executionAttempts.taskId.name}`),
  },
  {
    table: outerRequestTaskProjection,
    events: ["INSERT", "UPDATE", "DELETE"],
    root: (row) => `${row}.${outerRequestTaskProjection.rootId.name}`,
  },
  {
    table: outerFleetFacts,
    events: ["INSERT", "DELETE"],
    when: (row) => `${row}.${outerFleetFacts.recordRef.name} LIKE 'task:%'`,
    root: (row) => rootOfTask(`${row}.${outerFleetFacts.recordRef.name}`),
  },
  {
    table: outerJournalContent,
    events: ["INSERT", "DELETE"],
    when: (row) => `${row}.${outerJournalContent.subject.name} LIKE 'task:%'`,
    root: (row) => rootOfTask(`${row}.${outerJournalContent.subject.name}`),
  },
]

const rootRetentionStaleTriggers = rootRetentionInputs.flatMap((input) =>
  ROOT_RETENTION_EVENTS.filter(({ event }) => input.events.includes(event)).map(
    ({ event, row }) => {
      const tableName = getTableName(input.table)
      const name = `${tableName}_${event.toLowerCase()}_root_retention_stale`
      return trigger({
        moduleId: "product.root-retention-stale",
        name,
        tableName,
        statement: `CREATE TRIGGER ${name}
AFTER ${event} ON ${tableName}${input.when === undefined ? "" : `\nWHEN ${input.when(row)}`}
BEGIN
  UPDATE ${getTableName(outerRootRetentionStates)} SET ${outerRootRetentionStates.stale.name} = 1 WHERE ${outerRootRetentionStates.rootId.name} = ${input.root(row)} AND ${outerRootRetentionStates.stale.name} = 0;
END`,
      })
    },
  ),
)

const rootRetentionStaleDrizzleModule = currentSchemaModuleFromDrizzleTables({
  id: "product.root-retention-stale",
  owner: "@outer/distro/product",
  tables: [],
})

export const rootRetentionStaleCurrentSchemaModule: CurrentSchemaModule = {
  ...rootRetentionStaleDrizzleModule,
  statements: [
    ...rootRetentionStaleDrizzleModule.statements,
    ...rootRetentionStaleTriggers,
  ],
}

const retentionCurrentSchemaModule: CurrentSchemaModule = {
  ...retentionDrizzleModule,
  statements: [
    ...retentionDrizzleModule.statements,
    trigger({
      moduleId: "product.retention",
      name: "outer_root_retention_erasure_admission_guard",
      tableName: "outer_root_retention_erasure_admissions",
      statement: `CREATE TRIGGER outer_root_retention_erasure_admission_guard BEFORE INSERT ON outer_root_retention_erasure_admissions WHEN NOT ${taskRetentionErasureAdmissionAuthority("NEW")} BEGIN SELECT RAISE(ABORT, 'root Task erasure requires its deleting retention job and prepared authority operation'); END`,
    }),
    trigger({
      moduleId: "product.retention",
      name: "outer_root_retention_erasure_admission_immutable_update",
      tableName: "outer_root_retention_erasure_admissions",
      statement: `CREATE TRIGGER outer_root_retention_erasure_admission_immutable_update BEFORE UPDATE ON outer_root_retention_erasure_admissions BEGIN SELECT RAISE(ABORT, 'root Task erasure admission is immutable'); END`,
    }),
    trigger({
      moduleId: "product.retention",
      name: "outer_root_retention_terminal_immutable",
      tableName: "outer_root_retention_states",
      statement: `CREATE TRIGGER outer_root_retention_terminal_immutable
BEFORE UPDATE OF terminal_at ON outer_root_retention_states
WHEN OLD.terminal_at IS NOT NULL AND NEW.terminal_at IS NOT OLD.terminal_at
BEGIN
  SELECT RAISE(ABORT, 'task retention terminal_at is immutable');
END`,
    }),
    trigger({
      moduleId: "product.retention",
      name: "outer_retention_stream_owners_immutable_update",
      tableName: "outer_retention_stream_owners",
      statement: `CREATE TRIGGER outer_retention_stream_owners_immutable_update
BEFORE UPDATE ON outer_retention_stream_owners
BEGIN
  SELECT RAISE(ABORT, 'retention stream owners are immutable');
END`,
    }),
  ],
}

const webhookCurrentSchemaModule = currentSchemaModuleFromDrizzleTables({
  id: "product.webhook",
  owner: "@outer/distro/product",
  tables: [
    outerWebhookEndpoints,
    outerTaskWebhookSubscriptions,
    outerWebhookDeliveryFailures,
    outerWebhookProbeAlerts,
  ],
})

function productModule(
  id: string,
  tables: Parameters<typeof currentSchemaModuleFromDrizzleTables>[0]["tables"],
) {
  return currentSchemaModuleFromDrizzleTables({
    id,
    owner: "@outer/distro/product",
    tables,
  })
}

const pairedUploadCurrentSchemaModule = productModule("product.paired-upload", [
  pairedUploads,
  pairedUploadChunks,
])

const modelGraphCurrentSchemaModule = productModule("product.model-graph", [
  outerModelGraphRevisions,
  outerModelGraphModels,
  outerModelGraphAccessProviders,
  outerModelGraphRoutes,
])

const userSetupCurrentSchemaModule = productModule("product.user-setup", [
  outerUserSetupState,
])

const pluginStoreCurrentSchemaModule = productModule("product.plugin-store", [
  outerPluginInstalls,
  outerPluginBuilds,
  outerPluginLineIntents,
  outerPluginDataDeletions,
])

const workspaceCurrentSchemaModule = productModule("product.workspace", [
  outerWorkspaceAccessGrants,
])

export const productSupportCurrentSchemaModules = [
  fleetCredentialCustodyCurrentSchemaModule,
  retentionCurrentSchemaModule,
  webhookCurrentSchemaModule,
  pairedUploadCurrentSchemaModule,
  modelGraphCurrentSchemaModule,
  userSetupCurrentSchemaModule,
  pluginStoreCurrentSchemaModule,
  workspaceCurrentSchemaModule,
] as const
