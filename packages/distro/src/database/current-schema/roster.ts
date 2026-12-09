import { taskReturnCurrentSchemaModule } from "#outer/database/task-return-schema"
import { taskErasureCurrentSchemaModule } from "#outer/database/task-erasure-schema"
import { commandOutboxCurrentSchemaModule } from "#outer/database/command-outbox-schema"
import { gatewayStateCurrentSchemaModule } from "@outer/gate-adapters/sqlite"
import {
  compileCurrentSchema,
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaGeneration,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import generatedRoster from "#outer-json/database/current-schema/generated-roster" with { type: "json" }
import { ambientExecutionTables } from "#outer/database/ambient-execution-schema"
import { executionCurrentSchemaModules } from "#outer/database/execution-current-schema"
import { executionHostTables } from "#outer/database/execution-host-schema"
import { computerAvailabilityTables } from "#outer/database/computer-availability-schema"
import { computerPluginSetupTables } from "#outer/database/computer-plugin-setup-schema"
import { gatewayStartTables } from "#outer/database/gateway-start-schema"
import { leadTables } from "#outer/lead/lead-schema"
import { recordsTables } from "#outer/lead/records-schema"
import { placeHandleTables } from "#outer/database/place-handle-schema"
import { placeVmTables } from "#outer/database/place-vm-schema"
import { joinedPlaceTables } from "#outer/database/joined-place-schema"
import { processorModelDiscoveryTables } from "#outer/database/processor-model-discovery-schema"
import { networkOptionSettingsTables } from "#outer/database/network-option-settings-schema"
import { fleetDevicePairingTables } from "#outer/database/fleet-device-pairing-schema"
import { fleetLocalSessionTables } from "#outer/database/fleet-local-session-schema"
import { fleetRosterCacheTables } from "#outer/database/fleet-roster-schema"
import { identityAuthCurrentSchemaModules } from "#outer/database/identity-auth-schema"
import { identityGatewayCurrentSchemaModules } from "#outer/database/identity-gateway-schema"
import { ingressCurrentSchemaModules } from "#outer/database/ingress-current-schema"
import {
  productSupportCurrentSchemaModules,
  rootRetentionStaleCurrentSchemaModule,
} from "#outer/database/product-support-current-schema"
import { serviceLocalCurrentSchemaModules } from "#outer/database/service-local-current-schema"
import { spaceMountCurrentSchemaModule } from "#outer/database/space-mount-schema"
import { spaceOwnershipCurrentSchemaModule } from "#outer/database/space-ownership-schema"
import { spaceCurrentSchemaModule } from "#outer/database/space-schema"
import { sharedSpaceTables } from "#outer/database/shared-space-schema"
import { spaceFolderCurrentSchemaModule } from "#outer/database/space-folder-schema"
import { taskCurrentSchemaModules } from "#outer/database/task-current-schema"
import { taskAuthorityCurrentSchemaModule } from "#outer/database/task-authority-schema"
import { executionCoreCurrentSchemaModule } from "#outer/execution-core/schema"
import { taskRowCurrentSchemaModule } from "#outer/execution-core/task-row-schema"
import { taskBranchCurrentSchemaModule } from "#outer/folders/branches/schema"
import { folderUseCurrentSchemaModule } from "#outer/folders/copy-on-edit/schema"
import { taskMergeCurrentSchemaModule } from "#outer/folders/task-merge-schema"
import { taskBranchVersionCurrentSchemaModule } from "#outer/folders/task-version-schema"
import { accountDataRevisionCurrentSchemaModule } from "#outer/database/account-data-revision-schema"
import { contentMentionCurrentSchemaModule } from "#outer/database/content-mention-schema"

const DistroCurrentSchemaRosterObjectSchema = Schema.Struct({
  type: Schema.Literals(["table", "index", "trigger", "view"]),
  name: Schema.String,
  tableName: Schema.String,
  sql: Schema.String,
})
export type DistroCurrentSchemaRosterObject = Schema.Schema.Type<
  typeof DistroCurrentSchemaRosterObjectSchema
>

const DistroCurrentSchemaRosterModuleSchema = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  source: Schema.String,
  objects: Schema.Array(DistroCurrentSchemaRosterObjectSchema),
})
export type DistroCurrentSchemaRosterModule = Schema.Schema.Type<
  typeof DistroCurrentSchemaRosterModuleSchema
>

const GenerationNumberSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)

const DistroCurrentSchemaGenerationSchema = Schema.Struct({
  generation: GenerationNumberSchema,
  name: Schema.String,
  catalogFingerprint: Schema.String,
  statements: Schema.Array(Schema.String),
})

const DistroCurrentSchemaInventorySchema = Schema.Struct({
  schemaId: Schema.String,
  generation: GenerationNumberSchema,
  objectCount: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  generations: Schema.Array(DistroCurrentSchemaGenerationSchema),
  modules: Schema.Array(DistroCurrentSchemaRosterModuleSchema),
})
export type DistroCurrentSchemaInventory = Schema.Schema.Type<
  typeof DistroCurrentSchemaInventorySchema
>

export const distroCurrentSchemaInventory = Schema.decodeUnknownSync(
  DistroCurrentSchemaInventorySchema,
  { onExcessProperty: "error" },
)(generatedRoster)

export const distroDeclarativeCurrentSchemaModules: ReadonlyArray<CurrentSchemaModule> =
  [
    commandOutboxCurrentSchemaModule,
    taskReturnCurrentSchemaModule,
    taskErasureCurrentSchemaModule,
    ...identityAuthCurrentSchemaModules,
    ...identityGatewayCurrentSchemaModules,
    currentSchemaModuleFromDrizzleTables({
      id: "execution.ambient",
      owner: "@outer/distro/execution",
      tables: Object.values(ambientExecutionTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "fleet.device-pairing",
      owner: "@outer/distro/fleet",
      tables: Object.values(fleetDevicePairingTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "fleet.computer-availability",
      owner: "@outer/distro/fleet",
      tables: Object.values(computerAvailabilityTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "fleet.computer-plugin-setups",
      owner: "@outer/distro/fleet",
      tables: Object.values(computerPluginSetupTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "runtime.gateway-starts",
      owner: "@outer/distro/runtime",
      tables: Object.values(gatewayStartTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "lead.feed",
      owner: "@outer/distro/lead",
      tables: Object.values(leadTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "execution.place-vms",
      owner: "@outer/distro/execution",
      tables: Object.values(placeVmTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "execution.place-handles",
      owner: "@outer/distro/execution",
      tables: Object.values(placeHandleTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "execution.joined-places",
      owner: "@outer/distro/execution",
      tables: Object.values(joinedPlaceTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "space.processor-model-discoveries",
      owner: "@outer/distro/space",
      tables: Object.values(processorModelDiscoveryTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "fleet.network-option-settings",
      owner: "@outer/distro/fleet",
      tables: Object.values(networkOptionSettingsTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "lead.records",
      owner: "@outer/distro/lead",
      tables: Object.values(recordsTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "fleet.local-session",
      owner: "@outer/distro/fleet",
      tables: Object.values(fleetLocalSessionTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "fleet.roster-cache",
      owner: "@outer/distro/fleet",
      tables: Object.values(fleetRosterCacheTables),
    }),
    currentSchemaModuleFromDrizzleTables({
      id: "execution.host",
      owner: "@outer/distro/execution",
      tables: Object.values(executionHostTables),
    }),
    ...executionCurrentSchemaModules,
    spaceOwnershipCurrentSchemaModule,
    spaceMountCurrentSchemaModule,
    spaceCurrentSchemaModule,
    currentSchemaModuleFromDrizzleTables({
      id: "space.shared-rooms",
      owner: "@outer/distro/space",
      tables: Object.values(sharedSpaceTables),
    }),
    spaceFolderCurrentSchemaModule,
    ...ingressCurrentSchemaModules,
    ...taskCurrentSchemaModules,
    taskAuthorityCurrentSchemaModule,
    ...productSupportCurrentSchemaModules,
    ...serviceLocalCurrentSchemaModules,
    executionCoreCurrentSchemaModule,
    taskRowCurrentSchemaModule,
    folderUseCurrentSchemaModule,
    taskMergeCurrentSchemaModule,
    taskBranchVersionCurrentSchemaModule,
    taskBranchCurrentSchemaModule,
    accountDataRevisionCurrentSchemaModule,
    contentMentionCurrentSchemaModule,
    rootRetentionStaleCurrentSchemaModule,
  ]

export const DISTRO_BOOTSTRAP_SCHEMA_MODULE_ID = "gateway-adapter.state-store"
export const DISTRO_BOOTSTRAP_OBJECTS = ["gateway_state_snapshots"]

export function compileDistroDeclaredSchema() {
  return compileCurrentSchema({
    schemaId: distroCurrentSchemaInventory.schemaId,
    generation: distroCurrentSchemaInventory.generation,
    bootstrapObjects: DISTRO_BOOTSTRAP_OBJECTS,
    modules: [
      gatewayStateCurrentSchemaModule,
      ...distroDeclarativeCurrentSchemaModules,
    ],
  })
}

export function compileDistroRosterSchema(input: {
  readonly schemaId: string
  readonly generation: number
  readonly modules: ReadonlyArray<DistroCurrentSchemaRosterModule>
}) {
  return compileCurrentSchema({
    schemaId: input.schemaId,
    generation: input.generation,
    bootstrapObjects: DISTRO_BOOTSTRAP_OBJECTS,
    modules: input.modules.map((module) => ({
      id: module.id,
      owner: module.owner,
      statements: module.objects.map((object) => ({
        id: `${module.id}.${object.type}.${object.name}`,
        object: {
          type: object.type,
          name: object.name,
          tableName: object.tableName,
        },
        statement: sql.raw(object.sql),
      })),
    })),
  })
}

const compiledDistroCurrentSchema = Effect.runSync(
  Effect.cached(compileDistroRosterSchema(distroCurrentSchemaInventory)),
)

export function compileDistroCurrentSchema() {
  return compiledDistroCurrentSchema
}

export const distroCurrentSchemaGenerations: ReadonlyArray<CurrentSchemaGeneration> =
  distroCurrentSchemaInventory.generations
