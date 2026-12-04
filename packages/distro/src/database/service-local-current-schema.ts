import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { outerRuntimeRefreshQueue } from "#outer/database/runtime-refresh-queue-schema"
import {
  outerRuntimeChannelOutboundAcks,
  outerRuntimeChannels,
  outerRuntimeProviderStorageKv,
  outerSecretStoreRefs,
  outerServiceRuntimeStatuses,
  outerUserRuntimes,
} from "#outer/database/runtime-service-local-schema"
import { outerTaskProviderStorageKv } from "#outer/database/task-service-local-schema"
import {
  outerLearnedMcpEvents,
  outerLearnedMcpTools,
} from "#outer/database/learned-mcp-tools-schema"

function module(
  id: string,
  tables: Parameters<typeof currentSchemaModuleFromDrizzleTables>[0]["tables"],
) {
  return currentSchemaModuleFromDrizzleTables({
    id,
    owner: "@outer/distro/service-local",
    tables,
  })
}

const taskProviderStorageCurrentSchemaModule = module(
  "service.provider-storage",
  [outerTaskProviderStorageKv],
)

const runtimeProviderStorageCurrentSchemaModule = module(
  "service.provider-storage-runtime",
  [outerRuntimeProviderStorageKv],
)

const runtimeStatusCurrentSchemaModule = module("service.runtime-status", [
  outerServiceRuntimeStatuses,
])

const secretStoreCurrentSchemaModule = module("service.secret-store", [
  outerSecretStoreRefs,
])

const runtimeChannelCurrentSchemaModule = module("service.runtime-channel", [
  outerRuntimeChannels,
  outerRuntimeChannelOutboundAcks,
])

const userRuntimeLifecycleCurrentSchemaModule = module(
  "service.user-runtime-lifecycle",
  [outerUserRuntimes],
)

const runtimeRefreshQueueCurrentSchemaModule = module(
  "service.runtime-refresh-queue",
  [outerRuntimeRefreshQueue],
)

const learnedMcpToolsCurrentSchemaModule = module("service.learned-mcp-tools", [
  outerLearnedMcpTools,
  outerLearnedMcpEvents,
])

export const serviceLocalCurrentSchemaModules = [
  taskProviderStorageCurrentSchemaModule,
  runtimeProviderStorageCurrentSchemaModule,
  runtimeStatusCurrentSchemaModule,
  secretStoreCurrentSchemaModule,
  runtimeChannelCurrentSchemaModule,
  userRuntimeLifecycleCurrentSchemaModule,
  runtimeRefreshQueueCurrentSchemaModule,
  learnedMcpToolsCurrentSchemaModule,
] as const
