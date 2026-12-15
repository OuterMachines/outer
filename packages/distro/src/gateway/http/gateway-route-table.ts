import { Effect, Record } from "effect"
import {
  PAIRED_DEVICE_OPERATIONS,
  isPersonalDevice,
} from "#outer/gateway/http/paired-device-operations"
import { forbidden } from "#outer/gateway/http/responses"
import type { GatewayRouteHandler } from "#outer/gateway/http/routes/context"
import type { GatewayApiOperationId } from "@outer/gate/contracts/gateway-api-operations"
import type { GatewayNonApiRouteId } from "@outer/gate/contracts/gateway-non-api-routes"
import { makeGatewayRouter } from "#outer/gateway/http/gateway-router"
import { authOperations } from "#outer/gateway/http/routes/auth"
import { collectiveActivityOperations } from "#outer/gateway/http/routes/collective-activity"
import { collectiveSpacesOperations } from "#outer/gateway/http/routes/collective-spaces"
import { collectivesOperations } from "#outer/gateway/http/routes/collectives"
import { composerOperations } from "#outer/gateway/http/routes/composer"
import { computerServiceStreamNonApiRoutes } from "#outer/gateway/http/routes/computer-service-stream"
import { pluginCommandStreamNonApiRoutes } from "#outer/gateway/http/routes/plugin-command-stream"
import { computerSetupOperations } from "#outer/gateway/http/routes/computer-setup"
import { connectivityHandshakeNonApiRoutes } from "#outer/gateway/http/routes/connectivity-handshake"
import {
  coreNonApiRoutes,
  coreOperations,
} from "#outer/gateway/http/routes/core"
import { desktopGatewayIdentitySelectionNonApiRoutes } from "#outer/gateway/http/routes/desktop-gateway-identity-selection"
import { evidenceOperations } from "#outer/gateway/http/routes/evidence"
import { fleetFactSyncNonApiRoutes } from "#outer/gateway/http/routes/fleet-fact-sync"
import { leadChannelNonApiRoutes } from "#outer/gateway/http/routes/lead-channel"
import { leadConnectionNonApiRoutes } from "#outer/gateway/http/routes/lead-connection"
import { fleetJournalCommandNonApiRoutes } from "#outer/gateway/http/routes/fleet-journal-command"
import { fleetProvisioningOperations } from "#outer/gateway/http/routes/fleet-provisioning"
import { folderCaptureNonApiRoutes } from "#outer/gateway/http/routes/folder-capture"
import { taskBranchNonApiRoutes } from "#outer/gateway/http/routes/task-branch"
import { spaceThreadOperations } from "#outer/gateway/http/routes/space-thread"
import { managedPolicyOperations } from "#outer/gateway/http/routes/managed-policy"
import {
  computerPairingNonApiRoutes,
  computerPairingOperations,
} from "#outer/gateway/http/routes/computer-pairing"
import { networkOptionProxiesNonApiRoutes } from "#outer/gateway/http/routes/network-option-proxies"
import { computerPointerNonApiRoutes } from "#outer/gateway/http/routes/computer-pointers"
import { networkOptionsOperations } from "#outer/gateway/http/routes/network-options"
import { outerNamesOperations } from "#outer/gateway/http/routes/outer-names"
import {
  servedPortOperations,
  servedPortPeerNonApiRoutes,
} from "#outer/gateway/http/routes/served-ports"
import { ownerUploadsOperations } from "#outer/gateway/http/routes/owner-uploads"
import {
  folderUploadsNonApiRoutes,
  folderUploadsOperations,
} from "#outer/gateway/http/routes/folder-uploads"
import { passwordOperations } from "#outer/gateway/http/routes/passwords"
import { pluginImagesNonApiRoutes } from "#outer/gateway/http/routes/plugin-images"
import { taskCreatePeerNonApiRoutes } from "#outer/gateway/http/routes/task-create-peer"
import { declaredRootPeerNonApiRoutes } from "#outer/gateway/http/routes/declared-root-peer"
import { processorSetupOperations } from "#outer/gateway/http/routes/processor-setup"
import { productPluginLifecycleOperations } from "#outer/gateway/http/routes/product-plugin-lifecycle"
import { providerAuthOperations } from "#outer/gateway/http/routes/provider-auth"
import { publicAppComposerOperations } from "#outer/gateway/http/routes/public-apps/composer"
import { publicAppComputerOperations } from "#outer/gateway/http/routes/public-apps/computers"
import { publicAppConfigDraftOperations } from "#outer/gateway/http/routes/public-apps/config-drafts"
import { publicAppConnectionOperations } from "#outer/gateway/http/routes/public-apps/connection"
import { pairedDeviceOperations } from "#outer/gateway/http/routes/public-apps/devices"
import { publicAppEventOperations } from "#outer/gateway/http/routes/public-apps/events"
import { publicAppFleetSessionOperations } from "#outer/gateway/http/routes/public-apps/fleet-session"
import { publicAppPairingOperations } from "#outer/gateway/http/routes/public-apps/pairing"
import { publicAppAgentOperations } from "#outer/gateway/http/routes/public-apps/agents"
import { publicAppFolderOperations } from "#outer/gateway/http/routes/public-apps/folders"
import {
  publicAppRuntimeNonApiRoutes,
  publicAppRuntimeOperations,
} from "#outer/gateway/http/routes/public-apps/runtime"
import { publicAppSpaceOperations } from "#outer/gateway/http/routes/public-apps/spaces"
import { publicAppTaskEvidenceOperations } from "#outer/gateway/http/routes/public-apps/task-evidence"
import { publicAppUploadOperations } from "#outer/gateway/http/routes/public-apps/uploads"
import { rootOperations } from "#outer/gateway/http/routes/roots"
import { runtimeMcpOperations } from "#outer/gateway/http/routes/runtime-mcp"
import { runtimePacksOperations } from "#outer/gateway/http/routes/runtime-packs"
import { servedWebAppNonApiRoutes } from "#outer/gateway/http/routes/served-web-app"
import { claimsAwayNonApiRoutes } from "#outer/gateway/http/routes/claims-away"
import { spaceActivityOperations } from "#outer/gateway/http/routes/space-activity"
import { spaceDesignationsOperations } from "#outer/gateway/http/routes/space-designations"
import { spacePermissionsOperations } from "#outer/gateway/http/routes/space-permissions"
import {
  sharedSpaceNonApiRoutes,
  sharedSpaceOperations,
} from "#outer/gateway/http/routes/shared-spaces"
import { spaceProjectionsOperations } from "#outer/gateway/http/routes/space-projections"
import { appPlacesOperations } from "#outer/gateway/http/routes/app-places"
import { spaceFoldersOperations } from "#outer/gateway/http/routes/space-folders"
import { taskOperations } from "#outer/gateway/http/routes/task"
import {
  messageFilePlaybackNonApiRoutes,
  messageFilePlaybackOperations,
} from "#outer/gateway/http/routes/message-file-playback"
import { taskAuthorizationOperations } from "#outer/gateway/http/routes/task-authorizations"
import { taskInspectionOperations } from "#outer/gateway/http/routes/task-inspection"
import { taskInterruptionOperations } from "#outer/gateway/http/routes/task-interruptions"
import { taskWebhookOperations } from "#outer/gateway/http/routes/task-webhooks"
import { turnsOperations } from "#outer/gateway/http/routes/turns"
import { signInPageNonApiRoutes } from "#outer/gateway/http/routes/sign-in-pages"
import {
  userPluginNonApiRoutes,
  userPluginOperations,
} from "#outer/gateway/http/routes/user-plugins"
import { userSetupOperations } from "#outer/gateway/http/routes/user-setup"
import { accountSettingsOperations } from "#outer/gateway/http/routes/users/account-settings"
import { userBudgetPolicyOperations } from "#outer/gateway/http/routes/users/budget-policy"
import { userCredentialOperations } from "#outer/gateway/http/routes/users/credentials"
import { userIdentityOperations } from "#outer/gateway/http/routes/users/identity"
import { userKeybindingOperations } from "#outer/gateway/http/routes/users/keybindings"
import { userRuntimeOperations } from "#outer/gateway/http/routes/users/runtime"
import { userLatencyOperations } from "#outer/gateway/http/routes/users/latency"
import { userUsageOperations } from "#outer/gateway/http/routes/users/usage"
import { webGatewayPhysicalSessionNonApiRoutes } from "#outer/gateway/http/routes/web-gateway-physical-session"
import {
  webhooksNonApiRoutes,
  webhooksOperations,
} from "#outer/gateway/http/routes/webhooks"
import { internalAppOperations } from "#outer/gateway/http/routes/workspace/apps"
import { devicePairingOperations } from "#outer/gateway/http/routes/workspace/device-pairings"
import { joinedPlaceOperations } from "#outer/gateway/http/routes/workspace/joined-places"
import { dictationOperations } from "#outer/gateway/http/routes/workspace/dictation"
import { imageOperations } from "#outer/gateway/http/routes/workspace/images"
import { mcpNonApiRoutes } from "#outer/gateway/http/routes/workspace/mcp"
import { personNameOperations } from "#outer/gateway/http/routes/workspace/person-name"
import { serviceOperations } from "#outer/gateway/http/routes/workspace/services"
import { spaceCapabilityOperations } from "#outer/gateway/http/routes/workspace/spaces/capabilities"
import { spaceCompositionOperations } from "#outer/gateway/http/routes/workspace/spaces/composition"
import { spaceDocumentsOperations } from "#outer/gateway/http/routes/workspace/spaces/documents"
import { spacePluginViewsOperations } from "#outer/gateway/http/routes/workspace/spaces/plugin-views"
import { spaceEnvironmentOperations } from "#outer/gateway/http/routes/workspace/spaces/environment"
import { spaceEvidenceSearchOperations } from "#outer/gateway/http/routes/workspace/spaces/evidence-search"
import { spaceInstructionsOperations } from "#outer/gateway/http/routes/workspace/spaces/instructions"
import { spaceLifecycleOperations } from "#outer/gateway/http/routes/workspace/spaces/lifecycle"
import { spaceMcpOperations } from "#outer/gateway/http/routes/workspace/spaces/mcp"
import { spaceMessageOperations } from "#outer/gateway/http/routes/workspace/spaces/messages"
import { spacePromptContextOperations } from "#outer/gateway/http/routes/workspace/spaces/prompt-context"
import { spaceRetentionOperations } from "#outer/gateway/http/routes/workspace/spaces/retention"
import { spaceRulesAuthoringOperations } from "#outer/gateway/http/routes/workspace/spaces/rules-authoring"

const deviceHandlers = {
  ...computerPairingOperations,
  ...dictationOperations,
  ...imageOperations,
  ...sharedSpaceOperations,
  ...spaceFoldersOperations,
  ...folderUploadsOperations,
  ...computerSetupOperations,
  ...networkOptionsOperations,
  ...productPluginLifecycleOperations,
}

const personalDeviceOperations = Record.map(
  PAIRED_DEVICE_OPERATIONS,
  (operation): GatewayRouteHandler =>
    (input) => {
      if (!isPersonalDevice(input.auth))
        return Effect.succeed(
          forbidden(
            input.request,
            input.options,
            "This action requires a paired personal device approved for every Space.",
          ),
        )
      return deviceHandlers[operation](input)
    },
)

const GATEWAY_OPERATION_HANDLER_MODULES = [
  personalDeviceOperations,
  computerPairingOperations,
  authOperations,
  collectiveActivityOperations,
  collectiveSpacesOperations,
  collectivesOperations,
  composerOperations,
  computerSetupOperations,
  networkOptionsOperations,
  coreOperations,
  evidenceOperations,
  fleetProvisioningOperations,
  spaceThreadOperations,
  managedPolicyOperations,
  outerNamesOperations,
  servedPortOperations,
  ownerUploadsOperations,
  folderUploadsOperations,
  passwordOperations,
  processorSetupOperations,
  productPluginLifecycleOperations,
  providerAuthOperations,
  publicAppComposerOperations,
  publicAppComputerOperations,
  publicAppConfigDraftOperations,
  publicAppConnectionOperations,
  pairedDeviceOperations,
  publicAppEventOperations,
  publicAppFleetSessionOperations,
  publicAppPairingOperations,
  publicAppAgentOperations,
  publicAppFolderOperations,
  publicAppRuntimeOperations,
  publicAppSpaceOperations,
  publicAppTaskEvidenceOperations,
  publicAppUploadOperations,
  rootOperations,
  runtimeMcpOperations,
  runtimePacksOperations,
  spaceActivityOperations,
  spaceDesignationsOperations,
  spacePermissionsOperations,
  sharedSpaceOperations,
  spaceProjectionsOperations,
  appPlacesOperations,
  spaceFoldersOperations,
  taskAuthorizationOperations,
  taskInspectionOperations,
  taskInterruptionOperations,
  taskWebhookOperations,
  taskOperations,
  messageFilePlaybackOperations,
  turnsOperations,
  userPluginOperations,
  userSetupOperations,
  accountSettingsOperations,
  userBudgetPolicyOperations,
  userCredentialOperations,
  userIdentityOperations,
  userKeybindingOperations,
  userRuntimeOperations,
  userUsageOperations,
  userLatencyOperations,
  webhooksOperations,
  internalAppOperations,
  devicePairingOperations,
  joinedPlaceOperations,
  dictationOperations,
  imageOperations,
  personNameOperations,
  serviceOperations,
  spaceCapabilityOperations,
  spaceCompositionOperations,
  spaceDocumentsOperations,
  spacePluginViewsOperations,
  spaceEnvironmentOperations,
  spaceEvidenceSearchOperations,
  spaceInstructionsOperations,
  spaceLifecycleOperations,
  spaceMcpOperations,
  spaceMessageOperations,
  spacePromptContextOperations,
  spaceRetentionOperations,
  spaceRulesAuthoringOperations,
] as const

const GATEWAY_NON_API_HANDLER_MODULES = [
  folderUploadsNonApiRoutes,
  computerServiceStreamNonApiRoutes,
  pluginCommandStreamNonApiRoutes,
  connectivityHandshakeNonApiRoutes,
  coreNonApiRoutes,
  desktopGatewayIdentitySelectionNonApiRoutes,
  fleetFactSyncNonApiRoutes,
  leadConnectionNonApiRoutes,
  leadChannelNonApiRoutes,
  fleetJournalCommandNonApiRoutes,
  folderCaptureNonApiRoutes,
  taskBranchNonApiRoutes,
  networkOptionProxiesNonApiRoutes,
  computerPairingNonApiRoutes,
  computerPointerNonApiRoutes,
  pluginImagesNonApiRoutes,
  messageFilePlaybackNonApiRoutes,
  servedPortPeerNonApiRoutes,
  taskCreatePeerNonApiRoutes,
  declaredRootPeerNonApiRoutes,
  publicAppRuntimeNonApiRoutes,
  servedWebAppNonApiRoutes,
  claimsAwayNonApiRoutes,
  userPluginNonApiRoutes,
  signInPageNonApiRoutes,
  webGatewayPhysicalSessionNonApiRoutes,
  webhooksNonApiRoutes,
  mcpNonApiRoutes,
  sharedSpaceNonApiRoutes,
] as const

type HandledIds<Module> = Module extends Module ? keyof Module : never

type UnhandledOperationId = Exclude<
  GatewayApiOperationId,
  HandledIds<(typeof GATEWAY_OPERATION_HANDLER_MODULES)[number]>
>

type UnhandledNonApiRouteId = Exclude<
  GatewayNonApiRouteId,
  HandledIds<(typeof GATEWAY_NON_API_HANDLER_MODULES)[number]>
>

export const EVERY_GATEWAY_OPERATION_HAS_A_HANDLER: [
  UnhandledOperationId,
] extends [never]
  ? true
  : UnhandledOperationId = true

export const EVERY_GATEWAY_NON_API_ROUTE_HAS_A_HANDLER: [
  UnhandledNonApiRouteId,
] extends [never]
  ? true
  : UnhandledNonApiRouteId = true

export const GATEWAY_ROUTER = makeGatewayRouter({
  operationHandlers: GATEWAY_OPERATION_HANDLER_MODULES,
  nonApiHandlers: GATEWAY_NON_API_HANDLER_MODULES,
})
