import type { CurrentSchemaModule } from "@outer/effect-drizzle-sqlite/current-schema"
import { Schema } from "effect"
import { distroDeclarativeCurrentSchemaModules } from "#outer/database/current-schema/roster"

const DistroCurrentSchemaOwnerSchema = Schema.Literals([
  "identity",
  "task",
  "ingress",
  "execution",
  "fleet",
  "space",
  "product",
  "service-local",
])
export type DistroCurrentSchemaOwner = Schema.Schema.Type<
  typeof DistroCurrentSchemaOwnerSchema
>

type DistroSchemaDiscoveryMaterializer = {
  readonly id: string
  readonly owner: DistroCurrentSchemaOwner
  readonly source: string
  readonly module: CurrentSchemaModule
}

type DistroSchemaDiscoverySource = {
  readonly id: string
  readonly owner: DistroCurrentSchemaOwner
  readonly source: string
}

const distroSchemaDiscoverySources: ReadonlyArray<DistroSchemaDiscoverySource> =
  [
    {
      id: "task.return-projection",
      owner: "task",
      source: "database/task-return-schema",
    },
    {
      id: "task.erasure",
      owner: "task",
      source: "database/task-erasure-schema",
    },
    {
      id: "task.command-outbox",
      owner: "task",
      source: "database/command-outbox-schema",
    },
    {
      id: "task.task-authority",
      owner: "task",
      source: "database/task-authority-schema",
    },
    {
      id: "identity.user-auth",
      owner: "identity",
      source: "database/identity-auth-schema",
    },
    {
      id: "identity.app-auth",
      owner: "identity",
      source: "database/identity-auth-schema",
    },
    {
      id: "execution.ambient",
      owner: "execution",
      source: "database/ambient-execution-schema",
    },
    {
      id: "execution.host",
      owner: "execution",
      source: "database/execution-host-schema",
    },
    {
      id: "fleet.fact-frontier",
      owner: "fleet",
      source: "database/fleet-fact-schema",
    },
    {
      id: "product.fleet-credential-custody",
      owner: "fleet",
      source: "database/fleet-credential-custody-schema",
    },
    {
      id: "identity.computer-pairing",
      owner: "identity",
      source: "database/identity-auth-schema",
    },
    {
      id: "identity.context",
      owner: "identity",
      source: "database/identity-gateway-schema",
    },
    {
      id: "identity.collective",
      owner: "identity",
      source: "database/identity-gateway-schema",
    },
    {
      id: "task.resource-pricing",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "execution.task-row",
      owner: "execution",
      source: "execution-core/task-row-schema",
    },
    {
      id: "task.task-product",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "task.authoring-admission",
      owner: "task",
      source: "database/authoring-admission-schema",
    },
    {
      id: "task.request-projection",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "space.ownership",
      owner: "space",
      source: "database/space-ownership-schema",
    },
    {
      id: "product.retention",
      owner: "product",
      source: "database/retention-schema",
    },
    {
      id: "execution.tool-program-lifecycle",
      owner: "execution",
      source: "database/tool-program-lifecycle-schema",
    },
    {
      id: "space.space",
      owner: "space",
      source: "database/space-schema",
    },
    {
      id: "space.personal-root-mounts",
      owner: "space",
      source: "database/space-mount-schema",
    },
    {
      id: "space.folders",
      owner: "space",
      source: "database/space-folder-schema",
    },
    {
      id: "space.processor-model-discoveries",
      owner: "space",
      source: "database/processor-model-discovery-schema",
    },

    {
      id: "task.runtime-events",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "task.resource-meter",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "task.user-budget-ledger",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "task.resource-debit",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "service.provider-storage",
      owner: "service-local",
      source: "database/service-local-current-schema",
    },
    {
      id: "product.webhook",
      owner: "product",
      source: "database/webhook-schema",
    },
    {
      id: "ingress.arrival",
      owner: "ingress",
      source: "database/ingress-current-schema",
    },
    {
      id: "ingress.refusal",
      owner: "ingress",
      source: "database/ingress-current-schema",
    },
    {
      id: "execution.runtime-pack-supply",
      owner: "execution",
      source: "database/runtime-pack-supply-tables",
    },
    {
      id: "task.cancellation",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "task.schedule-root-lift",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "product.paired-upload",
      owner: "product",
      source: "database/paired-upload-schema",
    },
    {
      id: "product.model-graph",
      owner: "product",
      source: "database/model-graph-schema",
    },
    {
      id: "service.provider-storage-runtime",
      owner: "service-local",
      source: "database/service-local-current-schema",
    },
    {
      id: "service.runtime-refresh-queue",
      owner: "service-local",
      source: "database/runtime-refresh-queue-schema",
    },
    {
      id: "service.learned-mcp-tools",
      owner: "service-local",
      source: "database/learned-mcp-tools-schema",
    },
    {
      id: "service.runtime-status",
      owner: "service-local",
      source: "database/service-local-current-schema",
    },
    {
      id: "service.secret-store",
      owner: "service-local",
      source: "database/service-local-current-schema",
    },
    {
      id: "service.runtime-channel",
      owner: "service-local",
      source: "database/service-local-current-schema",
    },
    {
      id: "service.user-runtime-lifecycle",
      owner: "service-local",
      source: "database/service-local-current-schema",
    },
    {
      id: "product.user-setup",
      owner: "product",
      source: "database/user-setup-schema",
    },
    {
      id: "product.plugin-store",
      owner: "product",
      source: "database/plugin-store-schema",
    },
    {
      id: "task.search-index",
      owner: "task",
      source: "database/task-current-schema",
    },
    {
      id: "product.workspace",
      owner: "product",
      source: "database/workspace-schema",
    },
    {
      id: "fleet.computer-availability",
      owner: "fleet",
      source: "database/computer-availability-schema",
    },
    {
      id: "fleet.computer-plugin-setups",
      owner: "fleet",
      source: "database/computer-plugin-setup-schema",
    },
    {
      id: "fleet.computer-update-asks",
      owner: "fleet",
      source: "database/computer-update-ask-schema",
    },
    {
      id: "runtime.gateway-starts",
      owner: "service-local",
      source: "database/gateway-start-schema",
    },
    {
      id: "execution.place-vms",
      owner: "execution",
      source: "database/place-vm-schema",
    },
    {
      id: "execution.place-handles",
      owner: "execution",
      source: "database/place-handle-schema",
    },
    {
      id: "execution.joined-places",
      owner: "execution",
      source: "database/joined-place-schema",
    },
    {
      id: "fleet.feed-cursors",
      owner: "fleet",
      source: "database/fleet-feed-cursor-schema",
    },
    {
      id: "fleet.network-option-settings",
      owner: "fleet",
      source: "database/network-option-settings-schema",
    },
    {
      id: "fleet.device-pairing",
      owner: "fleet",
      source: "database/fleet-device-pairing-schema",
    },
    {
      id: "fleet.local-session",
      owner: "fleet",
      source: "database/fleet-local-session-schema",
    },
    {
      id: "fleet.roster-cache",
      owner: "fleet",
      source: "database/fleet-roster-schema",
    },
    {
      id: "execution.core",
      owner: "execution",
      source: "execution-core/schema",
    },
    {
      id: "execution.folder-use",
      owner: "execution",
      source: "folders/copy-on-edit/schema",
    },
    {
      id: "execution.task-merge",
      owner: "execution",
      source: "folders/task-merge-schema",
    },
    {
      id: "execution.task-branch-version",
      owner: "execution",
      source: "folders/task-version-schema",
    },
    {
      id: "folders.task-branch",
      owner: "execution",
      source: "folders/branches/schema",
    },
    {
      id: "identity.account-data-revision",
      owner: "identity",
      source: "database/account-data-revision-schema",
    },
    {
      id: "product.content-mentions",
      owner: "product",
      source: "database/content-mention-schema",
    },
    {
      id: "product.root-retention-stale",
      owner: "product",
      source: "database/product-support-current-schema",
    },
  ]

const declarativeModulesById = new Map(
  distroDeclarativeCurrentSchemaModules.map((module) => [module.id, module]),
)

function discoveryMaterializer(
  entry: DistroSchemaDiscoverySource,
): DistroSchemaDiscoveryMaterializer {
  const module = declarativeModulesById.get(entry.id)
  if (!module) {
    throw new Error(
      `Current-schema discovery source ${entry.id} has no declarative module.`,
    )
  }
  return { ...entry, module }
}

export const distroSchemaDiscoveryMaterializers: ReadonlyArray<DistroSchemaDiscoveryMaterializer> =
  distroSchemaDiscoverySources.map(discoveryMaterializer)

export function undiscoveredDeclarativeModuleIds(): ReadonlyArray<string> {
  const discovered = new Set(distroSchemaDiscoverySources.map(({ id }) => id))
  return distroDeclarativeCurrentSchemaModules
    .map(({ id }) => id)
    .filter((id) => !discovered.has(id))
}
