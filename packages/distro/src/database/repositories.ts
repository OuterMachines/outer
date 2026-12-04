import type { RuntimeSecretStoreService } from "@outer/services/secret-store"
import { Layer } from "effect"
import { fleetRosterRepositoryLayer } from "#outer/fleet/roster-repository"
import { fleetLocalSessionRepositoryLayer } from "#outer/fleet/local-session-repository"
import { localComputerIdentityLayer } from "#outer/computers/local-computer-identity"
import { computerKeyLayer } from "#outer/computers/computer-key"
import { personMembersLayer } from "#outer/fleet/person-members"
import * as BunCrypto from "#outer/crypto/platform/bun-crypto"
import { retentionRepositoryLayer } from "#outer/retention/repository"
import { outerAppsRepositoryLayer } from "../apps/repository.js"
import { activeGatewayPluginRuntimeSourcesRevisionServiceLayer } from "#outer/plugins/source-revision"
import { loadedPluginsHandleLayer } from "#outer/plugins/loaded-plugins-service"
import { outerModelGraphRepositoryLayer } from "../model-graph/repository.js"
import { outerComputerPairingRepositoryLayer } from "../computers/pairing-repository.js"
import { outerChannelRepositoryLayer } from "../runtime/channel-repository.js"
import { outerRuntimeEventRepositoryLayer } from "../runtime/event-repository.js"
import { outerInteractionRepositoryLayer } from "../runtime/interaction-repository.js"
import { outerRuntimeRefreshQueueRepositoryLayer } from "../runtime/refresh-queue-repository.js"
import { outerServiceStatusRepositoryLayer } from "../runtime/service-status-repository.js"
import { outerSecretStoreServiceLayer } from "../runtime/services/secret-store-service.js"
import { outerUserRuntimeRepositoryLayer } from "../runtime/user-runtime-repository.js"
import { outerRuntimeProviderAvailabilityRepositoryLayer } from "../spaces/provider-state-repository.js"
import { outerSpacesRepositoryLayer } from "../spaces/repository.js"
import { spaceMountRepositoryLayer } from "../spaces/space-mount-repository.js"
import { outerRootRepositoryLayer } from "../roots/repository.js"
import { taskTenancyOwnerRepositoryLayer } from "../roots/tenancy-owner-repository.js"
import { userSetupRepositoryLayer } from "#outer/users/user-setup-repository"
import { outerProviderAuthRepositoryLayer } from "../users/provider-auth-repository.js"
import { outerUsersRepositoryLayer } from "../users/repository.js"
import { outerUserDataCleanupRepositoryLayer } from "../users/user-data-cleanup-repository.js"
import { outerWebhookRepositoryLayer } from "../webhooks/repository.js"
import { taskPersistenceRuntimeBridgeLayer } from "../task/runtime-aggregate.js"
import { outerWorkspaceRepositoryLayer } from "../workspace/repository.js"
import { collectiveContextPersistenceRepositoryLayer } from "./collective-context-repository.js"
import { contextIdentityPersistenceRepositoryLayer } from "./context-identity-repository.js"

const outerRuntimeStorageRepositoryLayer = Layer.mergeAll(
  outerUserRuntimeRepositoryLayer,
  outerRuntimeRefreshQueueRepositoryLayer,
  outerRuntimeEventRepositoryLayer,
  outerChannelRepositoryLayer,
)

export function outerRepositoryLayerWithSecretStore<E, R>(
  secretStoreLayer: Layer.Layer<RuntimeSecretStoreService, E, R>,
) {
  const outerUserRepositoryLayer = outerUsersRepositoryLayer.pipe(
    Layer.provideMerge(
      outerProviderAuthRepositoryLayer.pipe(
        Layer.provideMerge(secretStoreLayer),
      ),
    ),
  )
  const computerKey = computerKeyLayer.pipe(
    Layer.provide(localComputerIdentityLayer),
  )
  return Layer.mergeAll(
    contextIdentityPersistenceRepositoryLayer,
    collectiveContextPersistenceRepositoryLayer,
    computerKey,
    personMembersLayer.pipe(
      Layer.provide(computerKey),
      Layer.provide(contextIdentityPersistenceRepositoryLayer),
      Layer.provide(BunCrypto.layer),
    ),
    fleetRosterRepositoryLayer,
    fleetLocalSessionRepositoryLayer,
    outerUserRepositoryLayer,
    userSetupRepositoryLayer,
    outerRootRepositoryLayer,
    taskTenancyOwnerRepositoryLayer,
    retentionRepositoryLayer,
    outerRuntimeStorageRepositoryLayer,
    outerServiceStatusRepositoryLayer,
    outerInteractionRepositoryLayer,
    outerModelGraphRepositoryLayer,
    outerComputerPairingRepositoryLayer,
    outerAppsRepositoryLayer,
    activeGatewayPluginRuntimeSourcesRevisionServiceLayer,
    loadedPluginsHandleLayer,
    outerRuntimeProviderAvailabilityRepositoryLayer,
    outerSpacesRepositoryLayer,
    spaceMountRepositoryLayer,
    outerWebhookRepositoryLayer,
    outerWorkspaceRepositoryLayer,
    outerUserDataCleanupRepositoryLayer,
  ).pipe(Layer.provideMerge(taskPersistenceRuntimeBridgeLayer))
}

export const outerRepositoryLayer = outerRepositoryLayerWithSecretStore(
  outerSecretStoreServiceLayer,
)
