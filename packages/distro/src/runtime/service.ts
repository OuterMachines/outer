import type { GatewayMachineProbe } from "#outer/vm-place/machine-facts"
import type { JournalCommandReceiver } from "#outer/fleet/journal-command-relay"
import type { JournalCommandRelay } from "#outer/fleet/journal-command-relay"
import type { ManagedAppCredentialAuthority } from "#outer/fleet/managed-workload-credential"
import type { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import type { OuterMcpRepository } from "#outer/mcp/repository"
import type { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import type { OuterServiceRegistry } from "#outer/spaces/services/service-registry"
import type { PlaceRegistry } from "#outer/execution-host/registry"
import type { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import type { ProviderCredentialFreshness } from "#outer/credentials/provider-credential-freshness"
import type { SpaceFolderRepository } from "#outer/folders/repository"
import type { SpaceRepository } from "#outer/spaces/space-repository"
import type { SpaceRulesService } from "#outer/spaces/services/space-rules-service"
import type { SpaceRulesStore } from "#outer/spaces/space-rules"
import type { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import type { TaskQueryService } from "#outer/task/queries/service"
import type { TurnIntake } from "#outer/task/ingress/turn-intake"
import type { UserRuntimeRefreshRequestService } from "#outer/runtime/user-runtime-refresh-request-service"
import { startStoreIntegrityCheck } from "#outer/database/store-integrity-watch"
import { startGatewayStartRecord } from "#outer/runtime/gateway-start-record"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { startWaitingFolderRegistration } from "#outer/folders/space-folder"
import type { PolicyHttpClient } from "#outer/egress/policy-http-client"
import type { AuthorizedModelEgressConnectionPool } from "#outer/model-egress/connection-pool"
import { journalCommandRelayLayer } from "#outer/fleet/journal-command-relay"
import { commandDeliveryDriverLayer } from "#outer/journal/command-delivery-runtime"
import { journalCommandReceiverLayer } from "#outer/fleet/journal-command-receiver"
import { startRequestTaskLifecycle } from "#outer/task/core/request-task-lifecycle"
import { startEventSubscriptions } from "#outer/task/triggers/event-subscriptions"
import { mcpEventSources } from "#outer/task/triggers/mcp-event-source"
import { EventSources } from "#outer/task/triggers/event-source"
import { startAlwaysOnRunning } from "#outer/task/core/always-on-running"
import { startConversationCompaction } from "#outer/task/core/conversation-compaction"
import { FolderContentService } from "@outer/services/folder-content"
import { isolatedRuntimeLayer } from "#outer/runtime/isolated-layer"
import { ownStreamCatchUpLayer } from "#outer/fleet/own-stream-catch-up"
import { readsLater } from "#outer/gateway/reads-later"
import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { sharedRuntimeLayer } from "#outer/runtime/shared-layer"
import { taskSelectionLayer } from "#outer/task/core/task-selection"
import { attemptApiApproverLayer } from "#outer/egress/attempt-api-approval"
import { attemptApiEgressAuthorityLayer } from "#outer/egress/attempt-api-egress"
import { gatewayOwnApiRouteLayer } from "#outer/egress/gateway-own-api-route"
import { gatewayConnectivityProductionLayer } from "#outer/database/gateway-connectivity-production"
import { fleetSpaceCredentialAuthorityLayer } from "#outer/fleet/space-credential-authority"
import { personAccountCustodyLayer } from "#outer/plugins/person-account-custody"
import { spaceCredentialAttemptAuthorityLayer } from "#outer/credentials/space-credential-attempt-authority"
import { spaceCallableActivationServiceLayer } from "#outer/spaces/callable-activation-service-layer"
import { SpaceCallableActivationService } from "#outer/spaces/callable-activation-service"
import { runtimePackCredentialCustodyLayer } from "#outer/runtime-packs/credential-custody"
import type { AuthorizedModelEgressService } from "#outer/model-egress/service"
import type { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map"
import { delegatedTaskAuthorityLayer } from "#outer/spaces/subtree/delegated-authority"
import { placeHostBrokerLayer } from "#outer/execution-host/host-broker-service"
import { placeDriverRegistryLayer } from "#outer/execution-host/place-driver-registry"
import { dynamicCallableAdmissionCoordinatorLayer } from "#outer/spaces/dynamic-callable-admission"
import { taskAuthorityRepositoryLayer } from "#outer/roots/authority-repository"
import { taskVerbRegistrationLayer } from "#outer/task/composition/task-verbs"
import { configDraftSubmitLayer } from "#outer/task/composition/config-draft-submit-layer"
import { passwordVaultLayer } from "#outer/passwords/vault"
import { spaceSecretsLayer } from "#outer/credentials/space-secrets-layer"
import { outerMcpRepositoryLayer } from "#outer/mcp/repository"
import { accountSettingsReaderLayer } from "#outer/users/account-settings"
import { accountAuthorityLayer } from "#outer/users/account-authority"
import { passwordMcpHostRequestsLayer } from "#outer/passwords/mcp-host"
import {
  spaceSubtreeCommandServiceLayer,
  spaceSubtreeDelegationApprovalSettlementLayer,
} from "#outer/spaces/subtree/commands"
import { spaceSubtreeTaskSearchLayer } from "#outer/spaces/subtree/search"
import { toolProgramLifecycleRepositoryLayer } from "#outer/task/invocation/tool-program-lifecycle-repository"
import { toolProgramRunnerLifecycleServiceLayer } from "#outer/task/invocation/tool-program-runner-lifecycle"
import { toolProgramLifecycleStartupMaintenanceServiceLayer } from "#outer/task/invocation/tool-program-lifecycle-maintenance"
import {
  attemptSchedulingLayerWithHarnessSessions,
  executionCoreCommitLayer,
} from "#outer/task/invocation/scheduler-layers"
import { runtimePackAttemptPlaceAuthorityLayer } from "#outer/runtime-packs/invocation-place-authority"
import { runtimePackPreparationAuthorityLayer } from "#outer/runtime-packs/preparation-authority"
import { fleetOwnerPublicAuthorityLayer } from "#outer/fleet/owner-public-authority"
import {
  runtimePackConsumerLifecycleLayer,
  runtimePackLifecycleGrantBrokerLayer,
} from "#outer/runtime-packs/consumer-lifecycle"
import { taskTenancyOwnerRepositoryLayer } from "#outer/roots/tenancy-owner-repository"
import { collectiveAuthoredSubmissionAdmissionLayer } from "#outer/collectives/collective-task-intent-admission"
import { collectiveSpaceServiceLayer } from "#outer/collectives/collective-space-service"
import { machineManagedPolicyLayer } from "#outer/managed-policy/machine-policy-module"
import { managedPolicyLayer } from "#outer/managed-policy/managed-policy"
import { collectiveCommandsLayer } from "#outer/collectives/collective-commands"
import { collectiveSpaceCompositionLayer } from "#outer/collectives/collective-space-composition"
import { FetchHttpClient } from "effect/http"
import { fleetSpaceCredentialContributions } from "#outer/fleet/space-credential-fact-admission"
import { fleetSpaceCredentialRecipientKeyLayer } from "#outer/fleet/space-credential-recipient-key"
import { fleetFrontierContentLayer } from "#outer/fleet/frontier-content"
import {
  fleetFrontierContentObservationContribution,
  fleetFrontierContentRecordLayer,
} from "#outer/fleet/frontier-content-record"
import { fleetPeerSyncClientLayer } from "#outer/fleet/peer-sync-client"
import { fleetPeerContentProgressLayer } from "#outer/fleet/peer-content-progress"
import {
  fleetPeerSyncLifecycleLayer,
  fleetPeerSyncLifecycleDriverLayer,
} from "#outer/fleet/peer-sync-lifecycle"
import { fleetReplicaBootstrapLayer } from "#outer/fleet/replica-bootstrap"
import { fleetReplicaBootstrapClientLayer } from "#outer/fleet/replica-bootstrap-client"
import { fleetReplicaPolicyRefreshLayer } from "#outer/fleet/replica-policy-refresh"
import { computerCertificationLayer } from "#outer/fleet/computer-certification"
import { fleetMembershipLayer } from "#outer/computers/fleet-membership"
import { fleetPeerAuthorityLayer } from "#outer/fleet/peer-authority"
import { fleetPeerExchangeLayer } from "#outer/fleet/peer-exchange"
import { fleetBlobPeerExchangeLayer } from "#outer/fleet/blob-peer-exchange"
import { fleetBlobPeerClientLayer } from "#outer/fleet/blob-peer-client"
import { seatHandoffLayer } from "#outer/fleet/seat-handoff"
import { seatPlacementLayer } from "#outer/fleet/seat-placement"
import { seatHandOverLayer } from "#outer/fleet/seat-hand-over"
import { computerAvailabilityLayer } from "#outer/fleet/computer-availability"
import { seatLivenessLayer } from "#outer/fleet/seat-liveness"
import { spaceRulesForwardLayer } from "#outer/spaces/space-rules-forward"
import { folderMergeForwardLayer } from "#outer/folders/folder-merge-forward"
import { copyMergeAskLayer } from "#outer/folders/copy-merge-relay"
import { spaceFolderSetAsideLayer } from "#outer/spaces/space-folder-set-aside"
import { folderContentSourcesLayer } from "#outer/fleet/folder-content-replication"
import { fleetSeatMutationServiceLayer } from "#outer/fleet/seat-mutation-service"
import { fleetProjectionFrontierStampLayer } from "#outer/fleet/projection-frontier-stamp"
import { outerComputerPairingRepositoryLayer } from "#outer/computers/pairing-repository"
import { collectiveMembershipAuthorityLayer } from "#outer/collectives/collective-membership-authority"
import { collectiveIdentityLifecycleLayer } from "#outer/collectives/collective-identity-lifecycle"
import { collectiveSeatAuthorityLayer } from "#outer/collectives/collective-seat-authority"
import { collectiveTaskProvisionLayer } from "#outer/collectives/collective-task-provision"
import { contextTaskProvisionLayer } from "#outer/roots/context-task-provision"
import { collectiveContextPersistenceRepositoryLayer } from "#outer/database/collective-context-repository"
import { GatewayEventBus } from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { objectStoreFileLayer } from "@outer/services/object-store"
import { BunFileSystem, BunHttpClient, BunPath } from "@effect/platform-bun"
import * as BunServices from "#outer/crypto/platform/bun-services"
import * as BunCrypto from "#outer/crypto/platform/bun-crypto"
import { Cause, Effect, Layer, Option, PubSub } from "effect"
import { Path } from "effect/Path"
import { contextIdentityPersistenceRepositoryLayer } from "#outer/database/context-identity-repository"
import { hostCredentialAuthorityLayer } from "#outer/credentials/host-credential-authority"
import {
  LegacyAuthRemediationService,
  legacyAuthRemediationServiceLayer,
} from "#outer/credentials/legacy-auth-remediation"
import { providerCredentialCatalogLayer } from "#outer/credentials/provider-credential-catalog"
import { providerCredentialFreshnessLayer } from "#outer/credentials/provider-credential-freshness"
import {
  emptyProductDistribution,
  type ProductDistribution,
  type ProductDistributionService,
  productDistributionLayer,
} from "#outer/distribution/product-distribution"
import { executionDestinationPolicyServiceLayer } from "#outer/egress/destination-policy"
import { remoteMcpFetchLayer } from "#outer/mcp/remote-mcp-fetch"
import { cellEgressBrokerLayer } from "#outer/egress/cell-egress-broker"
import { cellEgressRemoteMcpLayer } from "#outer/egress/cell-egress-remote-mcp"
import {
  repositoryAccountsLayer,
  spaceRepositoryAccountsLayer,
} from "#outer/plugins/repository-accounts"
import { repositoryRemoteRelaysLayer } from "#outer/plugins/repository-relay"
import { vmPackageCacheLayer } from "#outer/egress/vm-package-cache"
import { privateNetworksLayer } from "#outer/private-network/service"
import { privateNetworkSourcesLayer } from "#outer/private-network/sources"
import { privateNetworkAuditLayer } from "#outer/private-network/audit"
import { cellEgressSecretSwapsLayer } from "#outer/egress/cell-egress-secret-swaps"
import { mcpServerSecretsLayer } from "#outer/egress/mcp-server-secrets"
import { computerServicesLayer } from "#outer/private-network/computer-services"
import { macOuterNamesLayer } from "#outer/private-network/mac-outer-names"
import { hostHttpFetchLayer } from "#outer/egress/host-http-fetch"
import { pluginHostHttpLayer } from "#outer/egress/plugin-host-http"
import { policyHttpClientLayer } from "#outer/egress/policy-http-client"
import { repositoryRouteGrantRepositoryLayer } from "#outer/egress/repository-route-grant"
import { semanticEgressRepositoryLayer } from "#outer/egress/semantic-egress-repository"
import {
  evidenceSearchProductInventoryLayer,
  evidenceSearchProductProviderHostLayer,
} from "#outer/evidence-search/product-runtime"
import { evidenceSearchProviderResolverLayer } from "#outer/evidence-search/provider-resolver"
import { taskSearchServiceLayer } from "#outer/search/task-search"
import {
  PlaceRecoveryService,
  placeRecoveryServiceLayer,
} from "#outer/place/recovery-service"
import { taskPlaceRepositoryLayer } from "#outer/place/repository"
import { ownerOsAccountResolverLayer } from "#outer/execution-host/owner-os-account"
import { personShellPathLayer } from "#outer/execution-host/person-shell-path"
import { importedLoginSourcesLayer } from "#outer/processor-setup/imported-login-source"
import { processorSetupProbesLayer } from "#outer/processor-setup/processor-setup-probes"
import { gatewayMachineProbeLayer } from "#outer/vm-place/machine-facts"
import { taskPlaceAuthorityLayer } from "#outer/execution-host/task-place"
import { taskPlaceHandOffLayer } from "#outer/execution-host/place-hand-off"
import { spacePlaceAttachmentsLayer } from "#outer/execution-host/space-place-attachments"
import { vmSetupPrebuilderLayer } from "#outer/execution-host/vm-setup-prebuilder"
import { vmSetupRepositoryLayer } from "#outer/vm-setup/repository"
import {
  productVmSetupGuestInstallSourcesLayer,
  productVmSetupPluginSourcesLayer,
} from "#outer/vm-setup/plugin-sources"
import { vmSetupLayer } from "#outer/vm-setup/service"
import { startAccountChangeAnnouncements } from "#outer/execution-host/account-change-announcements"
import { startOfferedPlacesAnnouncements } from "#outer/execution-host/offered-places-publication"
import { startArrivedSpaceIdentityAnnouncements } from "#outer/spaces/space-identity-arrivals"
import { startArrivedSpaceTreeAnnouncements } from "#outer/spaces/space-tree-arrivals"
import { startMovedSpaceSlugFollowers } from "#outer/spaces/space-slug-moves"
import { startFoldedComputerAnnouncements } from "#outer/computers/computer-arrivals"
import { startRecordsChangedAnnouncements } from "#outer/journal/records-changed"
import { startManagedAppAccountWakes } from "#outer/runtime/services/plugin-runtime/managed-app-account-wakes"
import { startPlaceProvisioning } from "#outer/execution-host/place-provisioning-startup"
import { placeRegistryLayer } from "#outer/execution-host/registry"
import { executionSurfaceOfferProducerLayer } from "#outer/execution-host/execution-surface-offer-producer"
import { executionSurfaceOfferLifecycleLayer } from "#outer/execution-host/execution-surface-offer-lifecycle"
import { executionSurfaceSelectionServiceLayer } from "#outer/execution-host/execution-surface-selection"
import {
  startTaskPlacePrewarming,
  taskPlacePrewarmingLayer,
} from "#outer/execution-host/task-prewarming"
import { startSpaceWarmAhead } from "#outer/execution-host/space-warm-ahead"
import { taskPlaceRuntimeLayer } from "#outer/place/runtime"
import { reviewerSessionsLayer } from "#outer/task/core/reviewer-tools"
import { taskPlacePreparationLayer } from "#outer/place/preparation"
import { taskPlacesLayer } from "#outer/execution-host/task-places"
import { appPlacesLayer } from "#outer/app-places/app-places"
import { placesPeerLinkLayer } from "#outer/execution-host/places-peer-link"
import { attemptWakesLayer } from "#outer/execution-host/attempt-wakes"
import { spaceOwnPlaceRevisionsLayer } from "#outer/execution-host/space-own-places"
import { peerSyncRoundsLayer } from "#outer/fleet/peer-sync-rounds"
import { localExecutionSurfaceObservationLayer } from "#outer/execution-host/local-execution-surface-observation"
import { runtimePackSurfaceAvailabilityLayer } from "#outer/runtime-packs/surface-availability"
import { surfacePlacementAuthorityLayer } from "#outer/execution-host/surface-placement-authority"
import { surfacePlacementRepositoryLayer } from "#outer/execution-host/surface-placement-repository"
import { userBudgetLedgerServiceLayer } from "#outer/task/resources/user-budget-ledger"
import {
  taskSeatBirthAuthorityLayer,
  taskSeatDecisionAuthorityLayer,
  taskSeatLifecycleLayer,
  taskSeatLifecycleDriverLayer,
  taskSeatBirthFactFamilyContributions,
} from "#outer/fleet/task-seat-birth-authority"
import { fleetCryptoLayers } from "#outer/fleet/roster-crypto"
import { folderCommitsLayer } from "#outer/commits/folder-commits"
import { folderKindRegistryLayer } from "#outer/folders/kind-registry"

import { spaceFolderRepositoryLayer } from "#outer/folders/repository"
import { folderHeadSeatLayer } from "#outer/folders/folder-head-seat"
import { taskSeatHandoffLayer } from "#outer/fleet/task-seat-handoff"
import {
  heldTaskSeatsLayer,
  taskSeatsOnDemandLayer,
  turnsWaitingForSeatLayer,
} from "#outer/fleet/held-task-seats"
import { computerAskLayer } from "#outer/execution-host/computer-ask"
import { taskMoveLayer } from "#outer/execution-host/task-move"
import { repositoryRouteGrantLaunchMinterLayer } from "#outer/folders/repository-route-grant-launch"
import {
  repositoryRouteCredentialAuthorityLayer,
  folderCredentialRefResolverLayer,
} from "#outer/folders/repository-route-grant-credentials"

import {
  SpaceFolderRuntimeService,
  spaceFolderRuntimeServiceLayer,
} from "#outer/folders/service"
import { outerSpacesRepositoryLayer } from "#outer/spaces/repository"
import { coreRetentionParticipantRegistryLayer } from "#outer/retention/core-participants"
import { spaceRetentionServiceLayer } from "#outer/retention/service"
import { runtimeExecutablePlatformLayer } from "#outer/runtime-executable/platform"
import {
  type RuntimePackRequirementBindings,
  runtimePackRequirementRegistryLayer,
} from "#outer/runtime-packs/requirements"
import { startLocalPlaces } from "#outer/local-places/service"
import { runtimePackAmbientWitnessServiceLayer } from "#outer/runtime-packs/ambient-witness"
import { runtimePackAcquisitionServiceLayer } from "#outer/runtime-packs/acquisition"
import { runtimePackConvergenceServiceLayer } from "#outer/runtime-packs/convergence"
import { runtimePackLifecycleServiceLayer } from "#outer/runtime-packs/lifecycle"
import { runtimePackPrivateRealizationResolverLayer } from "#outer/runtime-packs/grant-broker"
import { runtimePackLocalAmbientProbeLayer } from "#outer/runtime-packs/local-ambient-probe"
import { runtimePackServiceLayer } from "#outer/runtime-packs/service"
import { bundledRuntimeTargetArtifactsLayer } from "#outer/runtime-executable/runtime-target-resources"
import { runtimePackOperationAuthorityLayer } from "#outer/runtime-packs/operation-authority"
import { runtimePackEagerAcquisitionLayer } from "#outer/runtime-packs/eager-acquisition"
import { runtimePackGuestHostProbeLayer } from "#outer/runtime-packs/guest-host"
import { runtimePackRepositoryLayer } from "#outer/runtime-packs/repository"
import { runtimePackOperationBrokerLayer } from "#outer/runtime-packs/operation-broker"
import { runtimePackLocalOperationsLayer } from "#outer/runtime-packs/local-operations"
import { pairedUploadServiceLayer } from "#outer/apps/paired-upload-service"
import { messageFileStoreLayer } from "#outer/conversation/message-file-store"
import { messageFileTicketsLayer } from "#outer/conversation/message-file-tickets"
import { outerMcpRuntimeLayer } from "#outer/apps/mcp-runtime"
import { outerMcpServiceLayer } from "#outer/apps/services/mcp-service"
import { appManagedConnectionServiceLayer } from "#outer/apps/services/app-connection-service"
import { outerAppToolProviderRegistryLayer } from "#outer/apps/tool-provider-registry"
import { channelReceiveSocketsLayer } from "#outer/apps/channel-receive-sockets"
import { collectiveActivityServiceLayer } from "#outer/collectives/collective-activity-service"
import { executionCellResourceGovernanceLayer } from "#outer/execution-cells/resource-policy"
import { installedInfrastructureHostProviderLayer } from "#outer/fleet/installed-infrastructure-host-provider"
import {
  FleetProvisioningService,
  fleetProvisioningProviderRegistryFromPluginContributionsLayer,
  fleetProvisioningServiceLayer,
} from "#outer/fleet/provisioning-service"
import { ingressArrivalRepositoryLayer } from "#outer/ingress/arrival-repository"
import { ingressRefusalRepositoryLayer } from "#outer/ingress/refusal-repository"
import { startTaskTriggerDelivery } from "#outer/task/triggers/trigger-delivery"
import { startWaitingMerges } from "#outer/task/core/waiting-merges-run"
import { startBranchArrivalWakes } from "#outer/task/core/branch-arrival-wakes"
import {
  requiredSchedulerProviderLayer,
  type RuntimeSchedulerProviderBoundaryLayer,
} from "#outer/task/triggers/schedule-provider"
import { pluginContributionIndexLayer } from "#outer/plugins/contribution-index"
import { spaceServiceCatalogLayer } from "#outer/plugins/space-service-catalog"
import { effectiveSkillManifestAdmissionServiceLayer } from "#outer/task/invocation/effective-skill-manifest"
import { attemptProvisionAuthorityLayer } from "#outer/task/invocation/attempt-provision-authority"
import {
  authorizedModelEgressConnectionPoolLayer,
  authorizedModelEgressServiceLayer,
} from "#outer/model-egress/index"
import { outerModelGraphRefreshServiceLayer } from "#outer/model-graph/refresh-service"
import { outerModelRegistryLayer } from "#outer/model-graph/repository"
import { certifiedComputerAuthorLifecycleLayer } from "#outer/fleet/certified-computer-author-lifecycle"
import { fleetFactAdmissionRegistryLayer } from "#outer/fleet/fact-admission-registry"
import { fleetFactRepositoryLayer } from "#outer/fleet/fact-repository"
import { fleetRosterServiceLayer } from "#outer/fleet/roster-service"
import { fleetLocalSessionRepositoryLayer } from "#outer/fleet/local-session-repository"
import { managedAppCredentialAuthorityLayer } from "#outer/fleet/managed-workload-credential"
import {
  fleetSessionRuntimeStateLayer,
  fleetSessionVerificationServiceLayer,
} from "#outer/fleet/session-verification-service"
import { currentTaskFleetSeatResolverLayer } from "#outer/fleet/task-seat-authority"
import { spaceRulesSeatResolverLayer } from "#outer/spaces/space-law"
import { localComputerIdentityLayer } from "#outer/computers/local-computer-identity"
import {
  ComputerRemovals,
  outerComputerPairingServiceLayer,
} from "#outer/computers/computer-pairing-service"
import { hostedSelfUpdateLayer } from "#outer/fleet/hosted-self-update"
import { outerGatewayPointerExchangeServiceLayer } from "#outer/computers/pointer-exchange"
import { loadedPluginsLayer } from "#outer/plugins/loaded-plugins"
import { startPluginVersionPins } from "#outer/plugins/plugin-version-pins"
import {
  pluginRuntimePackActivityLayer,
  PluginsStartRestoredFromBackup,
  startPluginActivation,
} from "#outer/plugins/plugin-activation"
import {
  computerSetupLayer,
  startComputerSetup,
} from "#outer/fleet/computer-setup"
import {
  networkOptionsLayer,
  startNetworkOptions,
} from "#outer/network-options/service"
import {
  joinedPlacesLayer,
  startJoinedPlaces,
} from "#outer/joined-places/service"
import { startJoinedPlaceOffers } from "#outer/joined-places/place"
import { startJoinedPlaceReturns } from "#outer/joined-places/returns"
import { taskCopyPlacesLayer } from "#outer/folders/copy-on-edit/task-copy-places"
import { startComputerAddressExchange } from "#outer/computers/computer-address-exchange"
import { startRestoredComputerRejoin } from "#outer/computers/restored-computer-rejoin"
import { productPluginLifecycleServiceLayer } from "#outer/plugins/product-plugins"
import { pluginStoreLayer } from "#outer/plugins/plugin-store"
import { productPluginImagesLayer } from "#outer/plugins/plugin-image"
import { handOverRestoredComputer } from "#outer/fleet/restored-computer-handover"
import {
  dropRemovedComputerFromSpaces,
  moveSpacesOffReplacedComputer,
} from "#outer/fleet/restored-computer-spaces"
import { contextManagementTaskServiceLayer } from "#outer/task/management/context-management-task"
import { executionHostedRunnerServiceLayer } from "#outer/execution-host/runner-host"
import { outerMcpRunPreflightLayer } from "#outer/runtime/services/mcp-run-preflight"
import { attemptRuntimePackBindingServiceLayer } from "#outer/task/invocation/runtime/runtime-pack-binding"
import { spaceRuntimeContextMapLayer } from "#outer/task/invocation/runtime/space-runtime-context-map"
import { spaceRepositoryLayer } from "#outer/spaces/space-repository"
import { personalRootServiceLayer } from "#outer/spaces/personal-root-service"
import { spaceMountRepositoryLayer } from "#outer/spaces/space-mount-repository"
import { taskSpaceAccessLayer } from "#outer/spaces/task-space-access"
import { admissionSourceAuthorityLayer } from "#outer/task/ingress/admission-source-authority"
import { spaceThreadProjectionLayer } from "#outer/spaces/thread/space-thread-projector"
import { outerServiceRegistryLayer } from "#outer/spaces/services/service-registry"
import { spaceRulesServiceLayer } from "#outer/spaces/services/space-rules-service"
import { spaceRulesStoreLayer } from "#outer/spaces/space-rules"
import { spaceActivityServiceLayer } from "#outer/spaces/services/space-activity-service"
import {
  lazyOuterComposerServicesLayer,
  lazyOuterSpaceProjectionServiceLayer,
} from "#outer/spaces/services/space-projection-lazy-service"
import {
  outerWorkspaceAuthorityServiceLayer,
  outerWorkspaceRepositoryLayer,
} from "#outer/workspace/index"
import { admitSubmissionCommandServiceLayer } from "#outer/roots/admit-submission-command"
import { taskTimelineServiceLayer } from "#outer/roots/timeline-service"
import { outerTelemetryRuntimeLayer } from "#outer/telemetry/service"
import { taskReferenceResolverServiceLayer } from "#outer/task/composition/reference-resolution"
import { taskGraphAdmissionServiceLayer } from "#outer/task/composition/task-graph-admission"
import { relatedTaskAdmissionLayer } from "#outer/task/core/related-task-admission"
import { requestTaskServiceLayer } from "#outer/task/core/request-task"
import { taskWorkspaceBoundaryServiceLayer } from "#outer/task/composition/workspace-boundary"
import {
  emissionDisclosureGateLayer,
  emissionOutboundContentGateLayer,
  taskEmissionKernelAdmissionLayer,
} from "#outer/task/emission/ports"
import { contentObjectsLayer } from "#outer/content-objects/content-objects"
import { turnIntakeLayer } from "#outer/task/ingress/turn-intake"
import { pluginDeclareHostLayer } from "#outer/spaces/space-declarations"
import { spaceRulesDerivationLayer } from "#outer/spaces/services/space-rules-service"
import { spaceConvergeLayer } from "#outer/spaces/space-converge"
import {
  spaceStartupLayer,
  startSpaceStartup,
} from "#outer/spaces/space-startup"
import { publishHeldSpaceMemberships } from "#outer/spaces/space-membership-stream"
import { startMemberAccessStops } from "#outer/task/commands/stop-person-work"
import { startRecordedAskDecisions } from "#outer/task/core/task-ask-stream"
import { taskInteractionServiceLayer } from "#outer/task/ingress/interaction-delivery"
import { taskCommandContribution } from "#outer/task/ingress/task-command-contributions"
import { harnessSessionsLayer } from "#outer/task/invocation/harness-sessions"
import { AttemptExecutionPorts } from "#outer/runtime/invocation-execution-ports"
import { drizzleAdmissionReceiptRepositoryLayer } from "#outer/task/ingress/admission-receipts"
import { secretMaterializationServiceLayer } from "#outer/task/providers/secret-materialization"
import { secretWireServiceLayer } from "#outer/task/providers/secret-wire"
import { taskProviderStorageServiceLayer } from "#outer/task/providers/storage"
import { taskReplayServiceLayerBase } from "#outer/task/replay/service"
import { taskRewindServiceLayer } from "#outer/task/replay/task-rewind-service"
import { budgetNotificationServiceLayer } from "#outer/task/resources/budget-notification"
import { resourceMeterServiceLayerBase as taskResourceMeterServiceLayerBase } from "#outer/task/resources/meter"
import { userBudgetPolicyServiceLayer } from "#outer/task/resources/user-budget-policy-service"
import { journalAuthorLayer } from "#outer/journal/author"
import { Journal, journalLayer } from "#outer/journal/journal"
import { conversationReaderLayer } from "#outer/conversation/conversation-reader"
import { runningToolCallsLayer } from "#outer/conversation/running-tool-calls"
import { conversationJournalLayer } from "#outer/conversation/conversation-journal"
import { taskChangeAnnouncementsLayer } from "#outer/task/task-change-announcements"
import {
  journalKindsLayer,
  journalReaderRuntimeLayer,
  journalRegistry,
} from "#outer/journal/roster"
import { taskAggregateRuntimeLayer } from "#outer/task/runtime-aggregate"
import {
  appIngressLiveAdmissionServiceLayer,
  requestAppIngressUpstreamAcknowledgerLayer,
} from "#outer/runtime/services/app-ingress-live-admission"
import { appSourceBindingResolverLayer } from "#outer/ingress/app-sources"
import { outerChannelDispatchStateLayer } from "#outer/runtime/services/channel-dispatch-state"
import {
  commandContributionRegistryLayer,
  commandExecutionRegistryLayer,
  commandProviderRegistryLayer,
  commandSurfaceProjectionServiceLayer,
} from "#outer/runtime/services/command-contribution-service"
import {
  outerCommandExecutionServiceLayer,
  outerCommandRegistryServiceLayer,
  outerRuntimeCommandServiceLayer,
} from "#outer/runtime/services/command-service"
import { outerGatewayEventBusLayer } from "#outer/runtime/services/event-bus-service"
import { runtimeModelProviderFromPluginsLayer } from "#outer/runtime/services/model-provider-runtime"
import { outerPermissionPluginCellHostCallServiceLayer } from "#outer/runtime/services/permission-authorization"
import {
  pluginArtifactHostCallServiceFailClosedLayer,
  pluginArtifactHostLayerBase,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { PluginRuntimeLoggerLive } from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import { outerPluginUserRuntimeRegistryLayer } from "#outer/runtime/services/plugin-runtime/user-service-runtime"
import {
  outerPluginRuntimeManagerLayer,
  PluginRuntimeRecoveryService,
} from "#outer/runtime/services/plugin-runtime-service"
import { startSpacePlaceRecordLoop } from "#outer/execution-host/space-place-records"
import { outerProviderStorageServiceLayer } from "#outer/runtime/services/provider-storage-service"
import { outerResourceMeterLayer } from "#outer/runtime/services/resource-meter"
import {
  reconcileToolProgramsAtProductBoot,
  startOuterRuntimeLifecycle,
  stopOuterRuntimeLifecycle,
  startMarketplaceRefresh,
  updateBuiltInPluginsAtBoot,
  startPluginStoreFollow,
} from "#outer/runtime/services/runtime-lifecycle"
import { outerRuntimeLifecycleReadinessLayer } from "#outer/runtime/services/runtime-lifecycle-readiness"
import { skillCommandContribution } from "#outer/runtime/services/skill-command-contributions"
import {
  outerUserRuntimeServiceLayer,
  userRuntimeRefreshRequestServiceLayer,
} from "#outer/runtime/services/user-runtime-service"
import { outerUserRuntimeSupervisorLayer } from "#outer/runtime/services/user-runtime-supervisor"
import {
  taskCallableInvocationAppToolLayer,
  taskPublishedToolRegistryLayer,
} from "#outer/runtime/services/task-callable-invocation"
import { taskPromptToolCatalogRuntimeLayer } from "#outer/runtime/services/task-prompt-tool-catalog"
import {
  outerRuntimeRoots,
  runtimePackStoreRoot,
} from "#outer/runtime/storage-roots"
import { queueOrReloadSpacePlugins } from "#outer/runtime/refresh-queue"

const contentObjectsRuntimeLayer = contentObjectsLayer.pipe(
  Layer.provideMerge(BunFileSystem.layer),
  Layer.provideMerge(BunPath.layer),
)

const folderHeadSeatRuntimeLayer = Layer.suspend(() =>
  folderHeadSeatLayer.pipe(
    Layer.provide(computerAvailabilityRuntimeLayer),
    Layer.provide(seatLivenessRuntimeLayer),
    Layer.provideMerge(journalKindsLayer),
    Layer.provideMerge(collectiveSeatAuthorityRuntimeLayer),
    Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
    Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
    Layer.provideMerge(localComputerIdentityLayer),
    Layer.provideMerge(BunCrypto.layer),
  ),
)

const taskSeatHandoffRuntimeLayer = Layer.suspend(() =>
  taskSeatHandoffLayer.pipe(
    Layer.provide(seatLivenessRuntimeLayer),
    Layer.provideMerge(heldTaskSeatsLayer),
    Layer.provideMerge(journalKindsLayer),
    Layer.provideMerge(collectiveSeatAuthorityRuntimeLayer),
    Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
    Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
    Layer.provideMerge(localComputerIdentityLayer),
    Layer.provideMerge(BunCrypto.layer),
  ),
)

const spaceFolderRepositoryRuntimeLayer = Layer.suspend(() =>
  spaceFolderRepositoryLayer.pipe(
    Layer.provide(journalRuntimeLayer),
    Layer.provide(folderHeadSeatRuntimeLayer),
  ),
)

const repositoryRouteCredentialAuthorityRuntimeLayer = Layer.suspend(() =>
  repositoryRouteCredentialAuthorityLayer.pipe(
    Layer.provide(fleetSpaceCredentialAuthorityRuntimeLayer),
    Layer.provide(spaceFolderRepositoryRuntimeLayer),
    Layer.provide(
      providerCredentialCatalogLayer.pipe(
        Layer.provide(Layer.suspend(() => accountSettingsReaderRuntimeLayer)),
      ),
    ),
  ),
)

const folderCredentialRefResolverRuntimeLayer =
  folderCredentialRefResolverLayer.pipe(
    Layer.provideMerge(repositoryRouteCredentialAuthorityRuntimeLayer),
    sharedRuntimeLayer,
  )

const ingressObjectStoreRuntimeLayer = Layer.unwrap(
  Effect.map(Path, (path) =>
    objectStoreFileLayer({
      root: path.join(outerRuntimeRoots(path).dataRoot, "ingress-objects"),
    }),
  ),
).pipe(
  Layer.provideMerge(BunFileSystem.layer),
  Layer.provideMerge(BunPath.layer),
  Layer.orDie,
  sharedRuntimeLayer,
)

const admissionReceiptRuntimeLayer =
  drizzleAdmissionReceiptRepositoryLayer.pipe(
    Layer.provide(Layer.suspend(() => journalRuntimeLayer)),
    Layer.provide(Layer.suspend(() => spaceRepositoryRuntimeLayer)),
    Layer.provide(outerComputerPairingRepositoryLayer),
    sharedRuntimeLayer,
  )

const runtimePackRuntimeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Path
    return runtimePackServiceLayer({ root: runtimePackStoreRoot(path) })
  }),
).pipe(
  Layer.provideMerge(bundledRuntimeTargetArtifactsLayer),
  Layer.provideMerge(BunFileSystem.layer),
  Layer.provideMerge(BunPath.layer),
  sharedRuntimeLayer,
)

const runtimePackRepositoryRuntimeLayer = runtimePackRepositoryLayer

const runtimePackAmbientProbeRuntimeLayer =
  runtimePackLocalAmbientProbeLayer().pipe(
    Layer.provide(runtimeExecutablePlatformLayer),
    Layer.provideMerge(BunFileSystem.layer),
    Layer.provideMerge(BunPath.layer),
    sharedRuntimeLayer,
  )

const runtimePackAmbientWitnessRuntimeLayer =
  runtimePackAmbientWitnessServiceLayer.pipe(
    Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
    Layer.provideMerge(runtimePackAmbientProbeRuntimeLayer),
    Layer.provideMerge(BunFileSystem.layer),
    Layer.provideMerge(BunPath.layer),
    sharedRuntimeLayer,
  )

const runtimePackPrivateRealizationRuntimeLayer =
  runtimePackPrivateRealizationResolverLayer.pipe(
    Layer.provideMerge(runtimePackRuntimeLayer),
    Layer.provideMerge(runtimePackAmbientWitnessRuntimeLayer),
    sharedRuntimeLayer,
  )

const runtimePackAcquisitionRuntimeLayer =
  runtimePackAcquisitionServiceLayer.pipe(
    Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
    Layer.provideMerge(runtimePackRuntimeLayer),
    sharedRuntimeLayer,
  )

const runtimePackConvergenceRuntimeLayer =
  runtimePackConvergenceServiceLayer().pipe(
    Layer.provideMerge(runtimePackAcquisitionRuntimeLayer),
    Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
    Layer.provideMerge(runtimePackRuntimeLayer),
    Layer.provideMerge(runtimePackAmbientWitnessRuntimeLayer),
    sharedRuntimeLayer,
  )

const executionCellRuntimeLayer = executionCellResourceGovernanceLayer()

const runtimePackConsumerLifecycleRuntimeLayer =
  runtimePackConsumerLifecycleLayer

const runtimePackLifecycleRuntimeLayer =
  runtimePackLifecycleServiceLayer().pipe(
    Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
    Layer.provideMerge(runtimePackPrivateRealizationRuntimeLayer),
    Layer.provideMerge(
      runtimePackConsumerLifecycleRuntimeLayer.pipe(
        Layer.provideMerge(executionCellRuntimeLayer),
      ),
    ),
    Layer.provideMerge(runtimePackRuntimeLayer),
    sharedRuntimeLayer,
  )

const runtimePackAttemptPlaceAuthorityRuntimeLayer =
  runtimePackAttemptPlaceAuthorityLayer.pipe(
    Layer.provideMerge(runtimePackPreparationAuthorityLayer),
    Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
    Layer.provideMerge(taskPlaceRepositoryLayer),
    sharedRuntimeLayer,
  )

const runtimePackGrantBrokerRuntimeLayer =
  runtimePackLifecycleGrantBrokerLayer.pipe(
    Layer.provideMerge(runtimePackAttemptPlaceAuthorityRuntimeLayer),
    Layer.provideMerge(runtimePackLifecycleRuntimeLayer),
    Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
    Layer.provideMerge(runtimePackPrivateRealizationRuntimeLayer),
    Layer.provideMerge(BunPath.layer),
    sharedRuntimeLayer,
  )

const pluginStoreRuntimeLayer = pluginStoreLayer.pipe(
  Layer.provide(BunCrypto.layer),
  Layer.provide(BunFileSystem.layer),
  Layer.provide(BunPath.layer),
)

const loadedPluginsRuntimeLayer = Layer.suspend(() =>
  loadedPluginsLayer.pipe(
    Layer.provide(pluginStoreRuntimeLayer),
    Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
    Layer.provide(spaceRulesStoreRuntimeLayer),
    Layer.provide(spaceFolderRepositoryRuntimeLayer),
    Layer.provide(taskAttemptSpaceFolderRuntimeLayerBase),
    Layer.provide(localComputerIdentityLayer),
    Layer.provide(BunCrypto.layer),
    Layer.provide(BunFileSystem.layer),
    Layer.provide(BunPath.layer),
  ),
)

const runtimePackOperationAuthorityRuntimeLayer =
  runtimePackOperationAuthorityLayer().pipe(
    Layer.provideMerge(pluginRuntimePackActivityLayer),
    Layer.provideMerge(bundledRuntimeTargetArtifactsLayer),
    Layer.provideMerge(BunFileSystem.layer),
    Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
    Layer.provideMerge(runtimePackConvergenceRuntimeLayer),
    Layer.provideMerge(runtimePackGrantBrokerRuntimeLayer),
    Layer.provideMerge(localComputerIdentityLayer),
    Layer.provideMerge(BunPath.layer),
    sharedRuntimeLayer,
  )

const runtimePackCredentialCustodyRuntimeLayer =
  runtimePackCredentialCustodyLayer
    .pipe(Layer.provideMerge(BunCrypto.layer))
    .pipe(sharedRuntimeLayer)

const runtimePackLocalOperationsRuntimeLayer =
  runtimePackLocalOperationsLayer.pipe(
    Layer.provideMerge(runtimePackCredentialCustodyRuntimeLayer),
    Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
    Layer.provideMerge(runtimePackOperationAuthorityRuntimeLayer),
    Layer.provideMerge(localComputerIdentityLayer),
    sharedRuntimeLayer,
  )

const taskRuntimeAggregateBaseLayer = contentObjectsLayer.pipe(
  Layer.provideMerge(taskAggregateRuntimeLayer),
  Layer.provideMerge(admissionReceiptRuntimeLayer),
  Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
  Layer.provideMerge(Layer.suspend(() => conversationRuntimeLayer)),
  sharedRuntimeLayer,
)

const taskEmissionKernelAdmissionRuntimeLayer =
  taskEmissionKernelAdmissionLayer.pipe(
    Layer.provideMerge(Layer.suspend(() => admissionReceiptRuntimeLayer)),
    Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
    Layer.provideMerge(emissionDisclosureGateLayer),
    Layer.provideMerge(emissionOutboundContentGateLayer),
    sharedRuntimeLayer,
  )

const taskEmissionRuntimeLayer = taskEmissionKernelAdmissionRuntimeLayer

export const outerGatewayFleetCryptoLayer = fleetCryptoLayers(
  globalThis.crypto.subtle,
)

export const fleetFactFamilyContributions = [
  fleetFrontierContentObservationContribution,
  ...taskSeatBirthFactFamilyContributions,
  ...fleetSpaceCredentialContributions,
  ...journalRegistry.factContributions,
]

const fleetFactAdmissionRuntimeLayer = fleetFactAdmissionRegistryLayer(
  fleetFactFamilyContributions,
  journalRegistry.heldFamilies,
).pipe(sharedRuntimeLayer)
const fleetFactRepositoryRuntimeLayer = fleetFactRepositoryLayer.pipe(
  Layer.provideMerge(fleetFactAdmissionRuntimeLayer),
  Layer.provideMerge(outerGatewayFleetCryptoLayer),
  Layer.provide(localComputerIdentityLayer),
  sharedRuntimeLayer,
)

const currentTaskFleetSeatRuntimeLayer = currentTaskFleetSeatResolverLayer.pipe(
  Layer.provide(fleetFactRepositoryRuntimeLayer),
  sharedRuntimeLayer,
)

const spaceRulesSeatRuntimeLayer = spaceRulesSeatResolverLayer.pipe(
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  sharedRuntimeLayer,
)

const spaceRepositoryRuntimeLayer = Layer.fresh(spaceRepositoryLayer).pipe(
  Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
  Layer.provideMerge(Layer.suspend(() => collectiveSeatAuthorityRuntimeLayer)),
  Layer.provideMerge(spaceRulesSeatRuntimeLayer),
  Layer.provideMerge(journalKindsLayer),
  sharedRuntimeLayer,
)

const rootSpaceAccessRuntimeLayer = taskSpaceAccessLayer.pipe(
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  sharedRuntimeLayer,
)

const spaceMountRepositoryRuntimeLayer = spaceMountRepositoryLayer.pipe(
  Layer.provide(Layer.suspend(() => journalRuntimeLayer)),
  sharedRuntimeLayer,
)

const spaceRulesStoreRuntimeLayer = Layer.suspend(() =>
  spaceRulesStoreLayer.pipe(
    Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
    Layer.provide(taskAttemptSpaceFolderRuntimeLayerBase),
    Layer.provide(spaceFolderRepositoryRuntimeLayer),
    Layer.provide(folderHeadSeatRuntimeLayer),
    Layer.provide(seatHandoffRuntimeLayer),
    Layer.provide(Layer.suspend(() => spaceRulesForwardRuntimeLayer)),
    Layer.provide(spaceMountRepositoryRuntimeLayer),
    Layer.provide(placeRegistryRuntimeLayer),
    Layer.provide(fleetFactAdmissionRuntimeLayer),
    Layer.provide(contextIdentityPersistenceRepositoryLayer),
    Layer.provide(localComputerIdentityLayer),
    Layer.provide(BunCrypto.layer),
  ),
)

const spaceThreadRuntimeLayer = spaceThreadProjectionLayer.pipe(
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provideMerge(admissionReceiptRuntimeLayer),
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  Layer.provideMerge(spaceMountRepositoryRuntimeLayer),
  Layer.provideMerge(currentTaskFleetSeatRuntimeLayer),
  sharedRuntimeLayer,
)

const admissionSourceAuthorityRuntimeLayer = admissionSourceAuthorityLayer.pipe(
  Layer.provideMerge(taskSpaceAccessLayer),
  Layer.provideMerge(spaceMountRepositoryRuntimeLayer),
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  sharedRuntimeLayer,
)

const ingressArrivalRuntimeLayer = ingressArrivalRepositoryLayer.pipe(
  Layer.provideMerge(ingressRefusalRepositoryLayer),
  sharedRuntimeLayer,
)

const taskResourceMeterRuntimeLayer = taskResourceMeterServiceLayerBase.pipe(
  Layer.provideMerge(contentObjectsLayer),
  sharedRuntimeLayer,
)

const budgetNotificationRuntimeLayer = budgetNotificationServiceLayer

const userBudgetPolicyRuntimeLayer = userBudgetPolicyServiceLayer.pipe(
  Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
  Layer.provide(Layer.suspend(() => accountSettingsReaderRuntimeLayer)),
)

const journalAuthorRuntimeLayer = journalAuthorLayer.pipe(
  Layer.provide(Layer.suspend(() => collectiveSeatAuthorityRuntimeLayer)),
  Layer.provide(
    Layer.suspend(() => certifiedComputerAuthorLifecycleRuntimeLayer),
  ),
  Layer.provide(fleetFactRepositoryRuntimeLayer),
  Layer.provide(contextIdentityPersistenceRepositoryLayer),
  Layer.provide(localComputerIdentityLayer),
  Layer.provide(outerGatewayFleetCryptoLayer),
  Layer.provide(BunCrypto.layer),
  sharedRuntimeLayer,
)

const journalRuntimeLayer = journalLayer.pipe(
  Layer.provide(taskSeatsOnDemandLayer),
  Layer.provide(Layer.suspend(() => seatLivenessRuntimeLayer)),
  Layer.provide(
    journalAuthorLayer.pipe(
      Layer.provide(Layer.suspend(() => collectiveSeatAuthorityRuntimeLayer)),
    ),
  ),
  Layer.provide(journalKindsLayer),
  Layer.provide(
    Layer.suspend(() => certifiedComputerAuthorLifecycleRuntimeLayer),
  ),
  Layer.provide(fleetFactRepositoryRuntimeLayer),
  Layer.provide(contextIdentityPersistenceRepositoryLayer),
  Layer.provide(localComputerIdentityLayer),
  Layer.provide(outerGatewayFleetCryptoLayer),
  Layer.provide(BunCrypto.layer),
  sharedRuntimeLayer,
)

const computerPairingRuntimeLayer = outerComputerPairingServiceLayer.pipe(
  Layer.provide(hostedSelfUpdateLayer),
  Layer.provide(Layer.suspend(() => seatPlacementRuntimeLayer)),
  Layer.provide(journalRuntimeLayer),
  Layer.provide(contextIdentityPersistenceRepositoryLayer),
  Layer.provide(outerGatewayFleetCryptoLayer),
  Layer.provide(BunCrypto.layer),
  sharedRuntimeLayer,
)

const taskReferenceResolverRuntimeLayer =
  taskReferenceResolverServiceLayer.pipe(
    Layer.provideMerge(contentObjectsLayer),
    sharedRuntimeLayer,
  )

const infrastructureHostRuntimeLayer =
  installedInfrastructureHostProviderLayer.pipe(
    Layer.provide(pluginContributionIndexLayer),
    sharedRuntimeLayer,
  )

const providerCredentialCatalogRuntimeLayer = Layer.suspend(() =>
  providerCredentialCatalogLayer.pipe(
    Layer.provide(accountSettingsReaderRuntimeLayer),
  ),
)

const gatewayMachineProbeRuntimeLayer = gatewayMachineProbeLayer.pipe(
  Layer.provide(
    runtimePackGuestHostProbeLayer.pipe(Layer.provide(BunFileSystem.layer)),
  ),
)

const accountAuthorityRuntimeLayer = accountAuthorityLayer.pipe(
  Layer.provide(spaceFolderRepositoryRuntimeLayer),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayerBase)),
  Layer.provide(gatewayMachineProbeRuntimeLayer),
  Layer.provide(journalRuntimeLayer),
  Layer.provide(infrastructureHostRuntimeLayer),
  Layer.provide(lazyOuterSpaceProjectionServiceLayer),
  Layer.provide(spaceMountRepositoryRuntimeLayer),
  Layer.provide(Layer.suspend(() => computerPairingRuntimeLayer)),
  Layer.provide(Layer.suspend(() => collectiveCommandsRuntimeLayer)),
  Layer.provide(contentObjectsLayer),
  Layer.provide(Layer.suspend(() => fleetMembershipRuntimeLayer)),
  Layer.provide(Layer.suspend(() => computerAvailabilityRuntimeLayer)),
  Layer.provide(fleetFactRepositoryRuntimeLayer),
  Layer.provide(localComputerIdentityLayer),
  Layer.provide(BunCrypto.layer),
  sharedRuntimeLayer,
)

const taskInteractionRuntimeLayer = readsLater<
  SpaceRulesService | TaskInteractionService | UserRuntimeRefreshRequestService
>()(taskInteractionServiceLayer).pipe(
  Layer.provide(Layer.suspend(() => placeRegistryRuntimeLayer)),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayerBase)),
  Layer.provideMerge(Layer.suspend(() => accountAuthorityRuntimeLayer)),
  Layer.provideMerge(Layer.suspend(() => requestTaskRuntimeLayer)),
  Layer.provideMerge(spaceFolderRepositoryRuntimeLayer),
  Layer.provideMerge(Layer.suspend(() => provisionAuthorityRuntimeLayer)),
  Layer.provideMerge(contentObjectsLayer),
  sharedRuntimeLayer,
)

const placeDriverRegistryRuntimeLayer = placeDriverRegistryLayer
  .pipe(Layer.provide(pluginContributionIndexLayer))
  .pipe(Layer.provide(outerGatewayFleetCryptoLayer))
  .pipe(Layer.provideMerge(BunCrypto.layer))
  .pipe(sharedRuntimeLayer)

const placeHostBrokerRuntimeLayer = placeHostBrokerLayer
  .pipe(Layer.provideMerge(placeDriverRegistryRuntimeLayer))
  .pipe(Layer.provide(outerGatewayFleetCryptoLayer))
  .pipe(Layer.provideMerge(BunCrypto.layer))
  .pipe(sharedRuntimeLayer)

const placeRegistryRuntimeLayer = placeRegistryLayer.pipe(
  Layer.provideMerge(placeHostBrokerRuntimeLayer),
  sharedRuntimeLayer,
)
const placeRecoveryRuntimeLayer = placeRecoveryServiceLayer.pipe(
  Layer.provideMerge(placeRegistryRuntimeLayer),
  Layer.provideMerge(taskPlaceRepositoryLayer),
  sharedRuntimeLayer,
)
const policyHttpClientRuntimeLayer = policyHttpClientLayer.pipe(
  Layer.provideMerge(
    executionDestinationPolicyServiceLayer.pipe(
      Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
    ),
  ),
  sharedRuntimeLayer,
)
const cellEgressRemoteMcpRuntimeLayer = cellEgressRemoteMcpLayer.pipe(
  Layer.provide(BunCrypto.layer),
)
const remoteMcpFetchRuntimeLayer = remoteMcpFetchLayer.pipe(
  Layer.provide(
    executionDestinationPolicyServiceLayer.pipe(
      Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
    ),
  ),
)
const repositoryRemoteRelaysRuntimeLayer = readsLater<SpaceRulesStore>()(
  repositoryRemoteRelaysLayer,
).pipe(Layer.provide(remoteMcpFetchRuntimeLayer))
const hostHttpFetchRuntimeLayer = hostHttpFetchLayer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      policyHttpClientRuntimeLayer,
      semanticEgressRepositoryLayer.pipe(Layer.orDie),
    ),
  ),
  sharedRuntimeLayer,
)
const hostCredentialAuthorityRuntimeLayer =
  hostCredentialAuthorityLayer().pipe(sharedRuntimeLayer)
const providerCredentialFreshnessRuntimeLayer = readsLater<
  JournalCommandReceiver | JournalCommandRelay | SpaceRepository
>()(providerCredentialFreshnessLayer).pipe(
  Layer.provideMerge(
    importedLoginSourcesLayer.pipe(
      Layer.provide(
        processorSetupProbesLayer.pipe(
          Layer.provide(ownerOsAccountResolverLayer),
        ),
      ),
    ),
  ),
)
const pluginHostHttpRuntimeLayer = pluginHostHttpLayer.pipe(
  Layer.provideMerge(providerCredentialFreshnessRuntimeLayer),
  Layer.provideMerge(hostCredentialAuthorityRuntimeLayer),
  Layer.provideMerge(hostHttpFetchRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const cellEgressSecretSwapsRuntimeLayer = cellEgressSecretSwapsLayer.pipe(
  Layer.provide(BunCrypto.layer),
)
const mcpServerSecretsRuntimeLayer = mcpServerSecretsLayer.pipe(
  Layer.provide(BunCrypto.layer),
)
const cellEgressBrokerRuntimeLayer = cellEgressBrokerLayer.pipe(
  Layer.provideMerge(
    Layer.unwrap(
      Effect.map(Path, (path) =>
        vmPackageCacheLayer({
          root: path.join(
            outerRuntimeRoots(path).dataRoot,
            "runtime-packs",
            "downloads",
          ),
        }),
      ),
    ).pipe(
      Layer.provideMerge(BunFileSystem.layer),
      Layer.provideMerge(BunPath.layer),
      Layer.provideMerge(BunCrypto.layer),
    ),
  ),
  Layer.provideMerge(
    Layer.suspend(() => macOuterNamesLayer.pipe(sharedRuntimeLayer)),
  ),
  Layer.provideMerge(
    Layer.suspend(() =>
      computerServicesLayer.pipe(
        Layer.provide(spaceRulesStoreRuntimeLayer),
        sharedRuntimeLayer,
      ),
    ),
  ),
  Layer.provideMerge(
    Layer.suspend(() =>
      privateNetworksLayer.pipe(
        Layer.provide(
          privateNetworkSourcesLayer.pipe(
            Layer.provide(spaceRulesStoreRuntimeLayer),
            Layer.provide(BunPath.layer),
            sharedRuntimeLayer,
          ),
        ),
        Layer.provide(passwordVaultRuntimeLayer),
        Layer.provide(
          privateNetworkAuditLayer.pipe(
            Layer.provide(taskRuntimeAggregateBaseLayer),
            Layer.provide(conversationRuntimeLayer),
            Layer.provide(BunCrypto.layer),
            sharedRuntimeLayer,
          ),
        ),
      ),
    ),
  ),
  Layer.provideMerge(cellEgressSecretSwapsRuntimeLayer),
  Layer.provideMerge(mcpServerSecretsRuntimeLayer),
  Layer.provideMerge(cellEgressRemoteMcpRuntimeLayer),
  Layer.provideMerge(repositoryAccountsLayer),
  Layer.provideMerge(
    Layer.suspend(() => spaceCredentialAttemptAuthorityRuntimeLayer),
  ),
  Layer.provideMerge(repositoryRouteCredentialAuthorityRuntimeLayer),
  Layer.provideMerge(repositoryRouteGrantRepositoryLayer),
  Layer.provideMerge(hostCredentialAuthorityRuntimeLayer),
  Layer.provideMerge(hostHttpFetchRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)

const runtimePackOperationBrokerRuntimeLayer =
  runtimePackOperationBrokerLayer.pipe(
    Layer.provideMerge(localComputerIdentityLayer),
    Layer.provideMerge(runtimePackLocalOperationsRuntimeLayer),
    sharedRuntimeLayer,
  )

const runtimeModelProviderPluginCellLayer = isolatedRuntimeLayer(
  pluginArtifactHostLayerBase,
).pipe(
  Layer.provideMerge(placeRegistryRuntimeLayer),
  Layer.provideMerge(runtimePackRuntimeLayer),
  Layer.provideMerge(runtimePackOperationAuthorityRuntimeLayer),
  Layer.provideMerge(runtimePackOperationBrokerRuntimeLayer),
  Layer.provideMerge(executionCellRuntimeLayer),
  Layer.provideMerge(PluginRuntimeLoggerLive),
  Layer.provide(pluginArtifactHostCallServiceFailClosedLayer),
)

const userBudgetLedgerRuntimeLayer = userBudgetLedgerServiceLayer.pipe(
  Layer.provide(Layer.suspend(() => journalRuntimeLayer)),
  Layer.provide(outerComputerPairingRepositoryLayer),
)

const authorizedModelEgressRuntimeLayer =
  authorizedModelEgressServiceLayer.pipe(
    Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
    Layer.provideMerge(authorizedModelEgressConnectionPoolLayer),
    Layer.provideMerge(contentObjectsLayer),
    Layer.provideMerge(
      providerCredentialCatalogLayer.pipe(
        Layer.provide(Layer.suspend(() => accountSettingsReaderRuntimeLayer)),
      ),
    ),
    Layer.provideMerge(providerCredentialFreshnessRuntimeLayer),
    Layer.provideMerge(hostCredentialAuthorityLayer()),
    Layer.provideMerge(userBudgetLedgerRuntimeLayer),
    Layer.provideMerge(userBudgetPolicyRuntimeLayer),
    sharedRuntimeLayer,
  )

const resourceMeterRuntimeLayer = outerResourceMeterLayer.pipe(
  Layer.provide(Layer.suspend(() => journalRuntimeLayer)),
  Layer.provide(Layer.suspend(() => spaceRepositoryRuntimeLayer)),
  Layer.provide(outerComputerPairingRepositoryLayer),
)

const runtimeModelProviderRuntimeLayer =
  runtimeModelProviderFromPluginsLayer.pipe(
    Layer.provide(runtimeModelProviderPluginCellLayer),
    Layer.provide(outerModelRegistryLayer),
    Layer.provide(resourceMeterRuntimeLayer),
    Layer.provide(contentObjectsLayer),
    Layer.provideMerge(authorizedModelEgressRuntimeLayer),
    sharedRuntimeLayer,
  )

const gatewayPointerExchangeRuntimeLayer = Layer.suspend(() =>
  outerGatewayPointerExchangeServiceLayer.pipe(
    Layer.provide(BunHttpClient.layer),
  ),
)

const collectiveIdentityLifecycleRuntimeLayer =
  collectiveIdentityLifecycleLayer.pipe(
    Layer.provideMerge(localComputerIdentityLayer),
    Layer.provideMerge(collectiveContextPersistenceRepositoryLayer),
    Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
    Layer.provideMerge(outerGatewayFleetCryptoLayer),
    sharedRuntimeLayer,
  )
const managedPolicyRuntimeLayer = managedPolicyLayer.pipe(
  Layer.provide(machineManagedPolicyLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  sharedRuntimeLayer,
)

const collectiveSeatAuthorityRuntimeLayer = collectiveSeatAuthorityLayer.pipe(
  Layer.provideMerge(collectiveIdentityLifecycleRuntimeLayer),
  Layer.provideMerge(outerSpacesRepositoryLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  sharedRuntimeLayer,
)
const collectiveMembershipAuthorityRuntimeLayer =
  collectiveMembershipAuthorityLayer.pipe(
    Layer.provideMerge(collectiveIdentityLifecycleRuntimeLayer),
    sharedRuntimeLayer,
  )
const collectiveTaskProvisionRuntimeLayer = collectiveTaskProvisionLayer.pipe(
  Layer.provideMerge(collectiveMembershipAuthorityRuntimeLayer),
  Layer.provideMerge(collectiveSeatAuthorityRuntimeLayer),
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  sharedRuntimeLayer,
)

const certifiedComputerAuthorLifecycleRuntimeLayer =
  certifiedComputerAuthorLifecycleLayer.pipe(
    Layer.provideMerge(outerGatewayFleetCryptoLayer),
    sharedRuntimeLayer,
  )
const contextTaskProvisionRuntimeLayer = contextTaskProvisionLayer.pipe(
  Layer.provideMerge(admissionSourceAuthorityRuntimeLayer),
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  Layer.provideMerge(outerGatewayFleetCryptoLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const taskSeatBirthRuntimeLayer = taskSeatBirthAuthorityLayer.pipe(
  Layer.provideMerge(heldTaskSeatsLayer),
  Layer.provideMerge(contextTaskProvisionRuntimeLayer),
  Layer.provideMerge(collectiveTaskProvisionRuntimeLayer),
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  sharedRuntimeLayer,
)
const taskSeatDecisionRuntimeLayer = taskSeatDecisionAuthorityLayer.pipe(
  Layer.provide(Layer.suspend(() => taskSeatHandoffRuntimeLayer)),
  Layer.provideMerge(
    Layer.suspend(() => fleetOwnerPublicAuthorityRuntimeLayer),
  ),
  Layer.provideMerge(collectiveTaskProvisionRuntimeLayer),
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
  Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  Layer.provideMerge(outerGatewayFleetCryptoLayer),
  sharedRuntimeLayer,
)
const taskSeatLifecycleRuntimeLayer = taskSeatLifecycleLayer.pipe(
  Layer.provide(Layer.suspend(() => computerAvailabilityRuntimeLayer)),
  Layer.provide(Layer.suspend(() => seatLivenessRuntimeLayer)),
  Layer.provideMerge(heldTaskSeatsLayer),
  Layer.provideMerge(taskSeatsOnDemandLayer),
  Layer.provideMerge(turnsWaitingForSeatLayer),
  Layer.provideMerge(taskRuntimeAggregateBaseLayer),
  Layer.provideMerge(taskSeatDecisionRuntimeLayer),
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
  Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  Layer.provideMerge(outerGatewayFleetCryptoLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const taskSeatLifecycleDriverRuntimeLayer = taskSeatLifecycleDriverLayer.pipe(
  Layer.provide(Layer.suspend(() => computerAvailabilityRuntimeLayer)),
  Layer.provideMerge(taskSeatLifecycleRuntimeLayer),
  sharedRuntimeLayer,
)

const conversationRuntimeLayer = conversationJournalLayer.pipe(
  Layer.provide(pairedUploadServiceLayer),
  Layer.provideMerge(messageFileStoreLayer),
  Layer.provideMerge(messageFileTicketsLayer),
  Layer.provideMerge(conversationReaderLayer),
  Layer.provideMerge(runningToolCallsLayer),
  Layer.provideMerge(journalRuntimeLayer),
  Layer.provide(journalReaderRuntimeLayer),
  Layer.provide(collectiveMembershipAuthorityRuntimeLayer),
  Layer.provide(outerGatewayFleetCryptoLayer),
  Layer.provide(BunCrypto.layer),
  sharedRuntimeLayer,
)

const taskChangeAnnouncementsRuntimeLayer = taskChangeAnnouncementsLayer.pipe(
  Layer.provide(turnsWaitingForSeatLayer),
  Layer.provide(journalReaderRuntimeLayer),
  sharedRuntimeLayer,
)

const provisionAuthorityRuntimeLayer = attemptProvisionAuthorityLayer.pipe(
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  sharedRuntimeLayer,
)

const admitSubmissionCommandRuntimeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const exactDatabaseLayer = Layer.succeed(SqliteGatewayDatabase, database)
    const spaceDependencies = provisionAuthorityRuntimeLayer.pipe(
      Layer.provideMerge(spaceRepositoryRuntimeLayer),
    )
    const dependencies = Layer.mergeAll(
      taskAuthorityRepositoryLayer,
      spaceDependencies,
      taskSeatBirthRuntimeLayer,
      collectiveTaskProvisionRuntimeLayer,
      contextTaskProvisionRuntimeLayer,
      journalRuntimeLayer,
      conversationRuntimeLayer,
      spaceRulesStoreRuntimeLayer,
      spaceFolderRepositoryRuntimeLayer,
      taskAttemptSpaceFolderRuntimeLayerBase,
      taskSelectionLayer,
      BunCrypto.layer,
    ).pipe(Layer.provideMerge(exactDatabaseLayer))
    return admitSubmissionCommandServiceLayer.pipe(Layer.provide(dependencies))
  }),
).pipe(sharedRuntimeLayer)

const contextManagementTaskRuntimeLayer =
  contextManagementTaskServiceLayer.pipe(
    Layer.provide(admitSubmissionCommandRuntimeLayer),
    Layer.provide(taskRuntimeAggregateBaseLayer),
    Layer.provide(BunCrypto.layer),
    sharedRuntimeLayer,
  )

const surfacePlacementRepositoryRuntimeLayer = surfacePlacementRepositoryLayer
const attemptWakesRuntimeLayer = attemptWakesLayer.pipe(sharedRuntimeLayer)
const spaceOwnPlaceRevisionsRuntimeLayer =
  spaceOwnPlaceRevisionsLayer.pipe(sharedRuntimeLayer)
const surfacePlacementAuthorityRuntimeLayer =
  surfacePlacementAuthorityLayer.pipe(
    Layer.provideMerge(surfacePlacementRepositoryRuntimeLayer),
    sharedRuntimeLayer,
  )
const executionSurfaceOfferProducerRuntimeLayer =
  executionSurfaceOfferProducerLayer.pipe(
    Layer.provideMerge(surfacePlacementAuthorityRuntimeLayer),
    sharedRuntimeLayer,
  )

const fleetRosterRuntimeLayer = fleetRosterServiceLayer.pipe(
  Layer.provide(journalRuntimeLayer),
  Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
  sharedRuntimeLayer,
)

const fleetSessionVerificationRuntimeLayer =
  fleetSessionVerificationServiceLayer.pipe(
    Layer.provideMerge(contentObjectsRuntimeLayer),
    Layer.provideMerge(provisionAuthorityRuntimeLayer),
    Layer.provideMerge(fleetLocalSessionRepositoryLayer),
    Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
    Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
    Layer.provideMerge(localComputerIdentityLayer),
    Layer.provideMerge(fleetSessionRuntimeStateLayer),
    Layer.provideMerge(outerGatewayFleetCryptoLayer),
    Layer.provideMerge(BunCrypto.layer),
    sharedRuntimeLayer,
  )
const managedAppCredentialAuthorityRuntimeLayer =
  managedAppCredentialAuthorityLayer.pipe(
    Layer.provide(lazyOuterSpaceProjectionServiceLayer),
    Layer.provideMerge(fleetSessionVerificationRuntimeLayer),
    Layer.provideMerge(Layer.suspend(() => journalAuthorRuntimeLayer)),
    Layer.provideMerge(fleetRosterRuntimeLayer),
    Layer.provideMerge(
      personalRootServiceLayer.pipe(
        Layer.provideMerge(spaceMountRepositoryRuntimeLayer),
      ),
    ),
    sharedRuntimeLayer,
  )

const fleetOwnerPublicAuthorityRuntimeLayer =
  fleetOwnerPublicAuthorityLayer.pipe(
    Layer.provideMerge(collectiveIdentityLifecycleRuntimeLayer),
    sharedRuntimeLayer,
  )

const fleetPeerAuthorityRuntimeLayer = fleetPeerAuthorityLayer.pipe(
  Layer.provideMerge(fleetOwnerPublicAuthorityRuntimeLayer),
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
  Layer.provideMerge(outerComputerPairingRepositoryLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  Layer.provideMerge(outerSpacesRepositoryLayer),
  sharedRuntimeLayer,
)
const fleetPeerSyncClientRuntimeLayer = fleetPeerSyncClientLayer.pipe(
  Layer.provide(journalKindsLayer),
  Layer.provideMerge(fleetPeerAuthorityRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const fleetReplicaPolicyRefreshRuntimeLayer =
  fleetReplicaPolicyRefreshLayer.pipe(
    Layer.provideMerge(
      Layer.suspend(() => fleetReplicaBootstrapClientRuntimeLayer),
    ),
  )
const fleetPeerExchangeRuntimeLayer = fleetPeerExchangeLayer.pipe(
  Layer.provide(journalKindsLayer),
  Layer.provide(fleetReplicaPolicyRefreshRuntimeLayer),
  Layer.provideMerge(fleetPeerAuthorityRuntimeLayer),
  Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)

const fleetBlobPeerExchangeRuntimeLayer = fleetBlobPeerExchangeLayer.pipe(
  Layer.provide(Layer.suspend(() => conversationRuntimeLayer)),
  Layer.provideMerge(fleetPeerAuthorityRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  sharedRuntimeLayer,
)
const seatHandoffRuntimeLayer = seatHandoffLayer.pipe(
  Layer.provide(Layer.suspend(() => journalCommandSenderRuntimeLayer)),
  Layer.provide(fleetPeerSyncClientRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const computerAvailabilityRuntimeLayer = computerAvailabilityLayer.pipe(
  Layer.provideMerge(localComputerIdentityLayer),
  sharedRuntimeLayer,
)
const seatLivenessRuntimeLayer = seatLivenessLayer.pipe(
  Layer.provide(computerAvailabilityRuntimeLayer),
  Layer.provide(outerComputerPairingRepositoryLayer),
  Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
  Layer.provide(journalKindsLayer),
  Layer.provide(Layer.suspend(() => fleetFactRepositoryRuntimeLayer)),
  Layer.provide(localComputerIdentityLayer),
  sharedRuntimeLayer,
)
const seatPlacementRuntimeLayer = seatPlacementLayer.pipe(
  Layer.provide(seatHandOverLayer),
  Layer.provide(computerAvailabilityRuntimeLayer),
  Layer.provide(seatLivenessRuntimeLayer),
  Layer.provide(Layer.suspend(() => folderHeadSeatRuntimeLayer)),
  Layer.provide(seatHandoffRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const journalCommandSenderRuntimeLayer = journalCommandRelayLayer.pipe(
  Layer.provide(fleetPeerSyncClientRuntimeLayer),
  Layer.provideMerge(fleetOwnerPublicAuthorityRuntimeLayer),
  Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  Layer.provide(FetchHttpClient.layer),
  sharedRuntimeLayer,
)
const spaceRulesForwardRuntimeLayer = spaceRulesForwardLayer.pipe(
  Layer.provide(journalCommandSenderRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const folderMergeForwardRuntimeLayer = folderMergeForwardLayer.pipe(
  Layer.provide(journalCommandSenderRuntimeLayer),
  Layer.provide(Layer.suspend(() => journalRuntimeLayer)),
  Layer.provide(outerComputerPairingRepositoryLayer),
  Layer.provide(localComputerIdentityLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const copyMergeAskRuntimeLayer = copyMergeAskLayer.pipe(
  Layer.provide(journalCommandSenderRuntimeLayer),
  Layer.provide(Layer.suspend(() => journalRuntimeLayer)),
  Layer.provide(outerComputerPairingRepositoryLayer),
  Layer.provide(localComputerIdentityLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const fleetBlobPeerClientRuntimeLayer = fleetBlobPeerClientLayer.pipe(
  Layer.provideMerge(fleetPeerAuthorityRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  Layer.provideMerge(BunFileSystem.layer),
  Layer.provideMerge(BunPath.layer),
  sharedRuntimeLayer,
)
const spaceFolderSetAsideRuntimeLayer = Layer.suspend(() =>
  spaceFolderSetAsideLayer.pipe(
    Layer.provide(taskAttemptSpaceFolderRuntimeLayerBase),
    Layer.provide(spaceFolderRepositoryRuntimeLayer),
    Layer.provide(spaceRulesForwardRuntimeLayer),
    Layer.provide(journalKindsLayer),
    Layer.provide(fleetFactRepositoryRuntimeLayer),
    Layer.provide(outerComputerPairingRepositoryLayer),
    Layer.provide(localComputerIdentityLayer),
    Layer.provide(BunCrypto.layer),
    sharedRuntimeLayer,
  ),
)
const fleetPeerSyncRuntimeLayer = fleetPeerSyncLifecycleDriverLayer.pipe(
  Layer.provide(computerAvailabilityRuntimeLayer),
  Layer.provide(Layer.suspend(() => fleetPeerExchangeRuntimeLayer)),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provide(spaceFolderSetAsideRuntimeLayer),
  Layer.provide(Layer.suspend(() => seatPlacementRuntimeLayer)),
  Layer.provide(Layer.suspend(() => spaceRulesDerivationRuntimeLayer)),
  Layer.provideMerge(
    fleetPeerSyncLifecycleLayer.pipe(
      Layer.provide(journalReaderRuntimeLayer),
      Layer.provide(computerAvailabilityRuntimeLayer),
      Layer.provideMerge(fleetReplicaPolicyRefreshRuntimeLayer),
      Layer.provideMerge(fleetPeerSyncClientRuntimeLayer),
      Layer.provideMerge(
        Layer.suspend(() => fleetPeerContentProgressRuntimeLayer),
      ),
      Layer.provideMerge(
        Layer.suspend(() => computerCertificationRuntimeLayer),
      ),
      Layer.provideMerge(Layer.suspend(() => fleetRosterRuntimeLayer)),
      Layer.provideMerge(Layer.suspend(() => journalAuthorRuntimeLayer)),
      Layer.provideMerge(Layer.suspend(() => fleetMembershipRuntimeLayer)),
      Layer.provideMerge(
        Layer.suspend(() => fleetSpaceCredentialAuthorityRuntimeLayer),
      ),
    ),
  ),
  sharedRuntimeLayer,
)
const ownStreamCatchUpRuntimeLayer = ownStreamCatchUpLayer.pipe(
  Layer.provide(computerAvailabilityRuntimeLayer),
  Layer.provide(fleetPeerSyncClientRuntimeLayer),
  sharedRuntimeLayer,
)
const fleetFrontierContentRuntimeLayer = fleetFrontierContentLayer.pipe(
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provideMerge(fleetPeerAuthorityRuntimeLayer),
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const fleetFrontierContentRecordRuntimeLayer =
  fleetFrontierContentRecordLayer.pipe(
    Layer.provideMerge(fleetFrontierContentRuntimeLayer),
    Layer.provideMerge(fleetOwnerPublicAuthorityRuntimeLayer),
    Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
    sharedRuntimeLayer,
  )
const fleetPeerContentProgressRuntimeLayer = fleetPeerContentProgressLayer.pipe(
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provideMerge(fleetFrontierContentRecordRuntimeLayer),
  Layer.provideMerge(fleetFrontierContentRuntimeLayer),
  Layer.provideMerge(fleetPeerAuthorityRuntimeLayer),
  Layer.provideMerge(outerGatewayFleetCryptoLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const fleetReplicaBootstrapRuntimeLayer = fleetReplicaBootstrapLayer.pipe(
  Layer.provideMerge(spaceMountRepositoryRuntimeLayer),
  Layer.provideMerge(outerSpacesRepositoryLayer),
  Layer.provideMerge(fleetPeerAuthorityRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const fleetReplicaBootstrapClientRuntimeLayer =
  fleetReplicaBootstrapClientLayer.pipe(
    Layer.provideMerge(fleetReplicaBootstrapRuntimeLayer),
    sharedRuntimeLayer,
  )

const fleetMembershipRuntimeLayer = fleetMembershipLayer.pipe(
  Layer.provide(journalRuntimeLayer),
  Layer.provide(infrastructureHostRuntimeLayer),
  Layer.provide(journalReaderRuntimeLayer),
  Layer.provideMerge(outerComputerPairingRepositoryLayer),
  Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
  Layer.provideMerge(outerGatewayFleetCryptoLayer),
  sharedRuntimeLayer,
)

const computerCertificationRuntimeLayer = computerCertificationLayer.pipe(
  Layer.provide(Layer.suspend(() => journalRuntimeLayer)),
  Layer.provide(journalReaderRuntimeLayer),
  Layer.provide(Layer.suspend(() => collectiveIdentityLifecycleRuntimeLayer)),
  Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  Layer.provideMerge(fleetOwnerPublicAuthorityRuntimeLayer),
  Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
  Layer.provideMerge(outerComputerPairingRepositoryLayer),
  Layer.provideMerge(outerGatewayFleetCryptoLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)

const fleetSpaceCredentialRecipientKeyRuntimeLayer =
  fleetSpaceCredentialRecipientKeyLayer.pipe(
    Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
    Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
    Layer.provideMerge(fleetOwnerPublicAuthorityRuntimeLayer),
    Layer.provideMerge(localComputerIdentityLayer),
    Layer.provideMerge(outerGatewayFleetCryptoLayer),
    Layer.provideMerge(BunCrypto.layer),
    sharedRuntimeLayer,
  )
const fleetSpaceCredentialAuthorityRuntimeLayer =
  fleetSpaceCredentialAuthorityLayer.pipe(
    Layer.provideMerge(fleetMembershipRuntimeLayer),
    Layer.provideMerge(fleetSpaceCredentialRecipientKeyRuntimeLayer),
    Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
    Layer.provideMerge(fleetOwnerPublicAuthorityRuntimeLayer),
    Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
    Layer.provideMerge(spaceRepositoryRuntimeLayer),
    Layer.provideMerge(localComputerIdentityLayer),
    Layer.provideMerge(outerGatewayFleetCryptoLayer),
    Layer.provideMerge(BunCrypto.layer),
    sharedRuntimeLayer,
  )
const personAccountCustodyRuntimeLayer = personAccountCustodyLayer.pipe(
  Layer.provideMerge(fleetSpaceCredentialRecipientKeyRuntimeLayer),
  Layer.provideMerge(fleetMembershipRuntimeLayer),
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  Layer.provideMerge(fleetOwnerPublicAuthorityRuntimeLayer),
  Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  Layer.provideMerge(outerGatewayFleetCryptoLayer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)
const spaceCredentialAttemptAuthorityRuntimeLayer =
  spaceCredentialAttemptAuthorityLayer.pipe(
    Layer.provideMerge(fleetSpaceCredentialAuthorityRuntimeLayer),
    Layer.provideMerge(outerGatewayFleetCryptoLayer),
    Layer.provideMerge(BunCrypto.layer),
    Layer.provide(FetchHttpClient.layer),
    sharedRuntimeLayer,
  )
const collectiveSpaceCompositionRuntimeLayer =
  collectiveSpaceCompositionLayer.pipe(
    Layer.provide(contextIdentityPersistenceRepositoryLayer),
    Layer.provide(contentObjectsRuntimeLayer),
    Layer.provide(BunCrypto.layer),
    Layer.provide(taskRuntimeAggregateBaseLayer),
    Layer.provide(collectiveMembershipAuthorityRuntimeLayer),
    Layer.provide(outerSpacesRepositoryLayer),
    Layer.provide(outerGatewayFleetCryptoLayer),
    sharedRuntimeLayer,
  )

const spaceServiceCatalogRuntimeLayer = spaceServiceCatalogLayer.pipe(
  Layer.provide(pluginContributionIndexLayer),
  sharedRuntimeLayer,
)

const spaceRuntimeContextMapRuntimeLayer = spaceRuntimeContextMapLayer.pipe(
  Layer.provideMerge(legacyAuthRemediationServiceLayer),
  Layer.provide(collectiveSpaceCompositionRuntimeLayer),
  Layer.provide(spaceServiceCatalogRuntimeLayer),
  Layer.provide(outerServiceRegistryLayer),
  Layer.provide(Layer.suspend(() => mcpRepositoryRuntimeLayer)),
  Layer.provide(providerCredentialCatalogRuntimeLayer),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayerBase)),
  sharedRuntimeLayer,
)

const commandServicesRuntimeLayer = outerCommandExecutionServiceLayer.pipe(
  Layer.provideMerge(outerCommandRegistryServiceLayer),
  Layer.provideMerge(commandSurfaceProjectionServiceLayer),
  Layer.provideMerge(commandProviderRegistryLayer),
  Layer.provideMerge(commandExecutionRegistryLayer),
  Layer.provideMerge(
    commandContributionRegistryLayer({
      providers: [taskCommandContribution, skillCommandContribution],
    }),
  ),
  Layer.provide(Layer.suspend(() => turnIntakeRuntimeLayer)),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  sharedRuntimeLayer,
)

const composerServicesRuntimeLayer = lazyOuterComposerServicesLayer.pipe(
  Layer.provide(commandServicesRuntimeLayer),
  Layer.provide(providerCredentialCatalogRuntimeLayer),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  sharedRuntimeLayer,
)

const fleetSeatAuthorityRuntimeLayer = taskSeatDecisionRuntimeLayer.pipe(
  Layer.provideMerge(fleetPeerAuthorityRuntimeLayer),
  Layer.provideMerge(BunCrypto.layer),
  Layer.provideMerge(fleetFrontierContentRuntimeLayer),
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  Layer.provideMerge(folderHeadSeatRuntimeLayer),
  Layer.provideMerge(taskTenancyOwnerRepositoryLayer),
  Layer.provideMerge(outerGatewayFleetCryptoLayer),
  Layer.provide(FetchHttpClient.layer),
  sharedRuntimeLayer,
)

const fleetSeatMutationRuntimeLayer = fleetSeatMutationServiceLayer.pipe(
  Layer.provideMerge(taskRuntimeAggregateBaseLayer),
  Layer.provideMerge(outerComputerPairingRepositoryLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
  Layer.provideMerge(lazyOuterSpaceProjectionServiceLayer),
  Layer.provideMerge(spaceRulesServiceLayer),
  Layer.provideMerge(spaceRulesStoreRuntimeLayer),
  Layer.provideMerge(pairedUploadServiceLayer),
  Layer.provideMerge(composerServicesRuntimeLayer),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)

const fleetProjectionFrontierStampRuntimeLayer =
  fleetProjectionFrontierStampLayer.pipe(
    Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
    Layer.provideMerge(localComputerIdentityLayer),
    sharedRuntimeLayer,
  )

const taskReplayRuntimeLayer = taskReplayServiceLayerBase.pipe(
  Layer.provideMerge(contentObjectsLayer),
  Layer.provideMerge(taskResourceMeterRuntimeLayer),
  sharedRuntimeLayer,
)

const taskRewindRuntimeLayer = taskRewindServiceLayer.pipe(
  Layer.provideMerge(taskAuthorityRepositoryLayer),
  Layer.provide(Layer.suspend(() => taskSeatBirthRuntimeLayer)),
  Layer.provide(journalRuntimeLayer),
  Layer.provide(journalReaderRuntimeLayer),
  sharedRuntimeLayer,
)

const taskCreationPlaceAuthorityLayer = taskPlaceAuthorityLayer.pipe(
  Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
  Layer.provideMerge(
    spacePlaceAttachmentsLayer.pipe(
      Layer.provide(Layer.suspend(() => placeDriverRegistryRuntimeLayer)),
      Layer.provideMerge(spaceRulesStoreRuntimeLayer),
    ),
  ),
  Layer.provide(placeRegistryRuntimeLayer),
  Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
  Layer.provideMerge(taskRuntimeAggregateBaseLayer),
)

const taskGraphAdmissionRuntimeLayer = taskGraphAdmissionServiceLayer.pipe(
  Layer.provideMerge(collectiveMembershipAuthorityRuntimeLayer),
  Layer.provideMerge(taskAuthorityRepositoryLayer),
  Layer.provideMerge(admitSubmissionCommandRuntimeLayer),
  Layer.provideMerge(contentObjectsLayer),
  Layer.provideMerge(taskCreationPlaceAuthorityLayer),
  sharedRuntimeLayer,
)

const relatedTaskAdmissionRuntimeLayer = relatedTaskAdmissionLayer.pipe(
  Layer.provideMerge(collectiveMembershipAuthorityRuntimeLayer),
  Layer.provideMerge(taskCreationPlaceAuthorityLayer),
  Layer.provideMerge(taskGraphAdmissionRuntimeLayer),
  Layer.provideMerge(taskAuthorityRepositoryLayer),
  Layer.provideMerge(outerSpacesRepositoryLayer),
  Layer.provideMerge(admissionSourceAuthorityRuntimeLayer),
  Layer.provideMerge(admissionReceiptRuntimeLayer),
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  Layer.provideMerge(taskRuntimeAggregateBaseLayer),
  sharedRuntimeLayer,
)

const requestTaskRuntimeLayer = requestTaskServiceLayer.pipe(
  Layer.provide(pairedUploadServiceLayer),
  Layer.provide(messageFileStoreLayer),
  Layer.provideMerge(relatedTaskAdmissionRuntimeLayer),
  Layer.provide(journalRuntimeLayer),
  Layer.provide(contextIdentityPersistenceRepositoryLayer),
  sharedRuntimeLayer,
)

const collectiveActivityRuntimeLayer = collectiveActivityServiceLayer.pipe(
  Layer.provide(journalReaderRuntimeLayer),
  Layer.provide(taskRuntimeAggregateBaseLayer),
  Layer.provide(contentObjectsLayer),
  Layer.provide(outerGatewayFleetCryptoLayer),
  sharedRuntimeLayer,
)

const collectiveCommandsRuntimeLayer = collectiveCommandsLayer.pipe(
  Layer.provide(journalRuntimeLayer),
  Layer.provide(collectiveMembershipAuthorityRuntimeLayer),
  Layer.provide(collectiveIdentityLifecycleRuntimeLayer),
  sharedRuntimeLayer,
)

const collectiveSpaceRuntimeLayer = collectiveSpaceServiceLayer.pipe(
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provide(spaceFolderRepositoryRuntimeLayer),
  Layer.provide(journalRuntimeLayer),
  Layer.provide(collectiveMembershipAuthorityRuntimeLayer),
  Layer.provide(collectiveIdentityLifecycleRuntimeLayer),
  Layer.provide(outerGatewayFleetCryptoLayer),
  Layer.provide(outerSpacesRepositoryLayer),
  sharedRuntimeLayer,
)

const collectiveAuthoredSubmissionAdmissionRuntimeLayer =
  collectiveAuthoredSubmissionAdmissionLayer.pipe(
    Layer.provide(collectiveSeatAuthorityRuntimeLayer),
    Layer.provide(localComputerIdentityLayer),
    Layer.provide(managedPolicyRuntimeLayer),
    Layer.provide(collectiveSpaceCompositionRuntimeLayer),
    Layer.provide(collectiveMembershipAuthorityRuntimeLayer),
    Layer.provide(admitSubmissionCommandRuntimeLayer),
    sharedRuntimeLayer,
  )

const fleetProvisioningServiceRuntimeLayer = fleetProvisioningServiceLayer.pipe(
  Layer.provide(fleetProvisioningProviderRegistryFromPluginContributionsLayer),
  Layer.provide(infrastructureHostRuntimeLayer),
  Layer.provide(outerGatewayFleetCryptoLayer),
  Layer.provide(pluginContributionIndexLayer),
  sharedRuntimeLayer,
)

const taskPromptWorkspaceAuthorityLayer =
  outerWorkspaceAuthorityServiceLayer.pipe(
    Layer.provideMerge(outerWorkspaceRepositoryLayer),
    Layer.provideMerge(BunCrypto.layer),
    Layer.provideMerge(BunFileSystem.layer),
    Layer.provideMerge(BunPath.layer),
    sharedRuntimeLayer,
  )

const taskPromptInstallableDiscoveryLayer =
  pluginContributionIndexLayer.pipe(sharedRuntimeLayer)

const taskPromptToolCatalogLayer = readsLater<SpaceRulesService>()(
  taskPromptToolCatalogRuntimeLayer,
).pipe(
  Layer.provide(providerCredentialCatalogRuntimeLayer),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provide(Layer.suspend(() => passwordMcpHostRequestsRuntimeLayer)),
  Layer.provide(BunCrypto.layer),
  Layer.provideMerge(relatedTaskAdmissionRuntimeLayer),
  Layer.provideMerge(taskPromptWorkspaceAuthorityLayer),
  Layer.provideMerge(taskPromptInstallableDiscoveryLayer),
  Layer.provideMerge(outerSpacesRepositoryLayer),
  Layer.provideMerge(taskGraphAdmissionRuntimeLayer),
  Layer.provideMerge(outerAppToolProviderRegistryLayer),
  Layer.provideMerge(channelReceiveSocketsLayer),
  Layer.provide(Layer.suspend(() => seatLivenessRuntimeLayer)),
  Layer.provideMerge(taskPublishedToolRegistryLayer),
  Layer.provideMerge(fleetProvisioningServiceRuntimeLayer),
  Layer.provideMerge(taskEmissionKernelAdmissionRuntimeLayer),
  Layer.provideMerge(ingressArrivalRuntimeLayer),
  Layer.provideMerge(outerGatewayEventBusLayer),
  Layer.provideMerge(taskInteractionRuntimeLayer),
  sharedRuntimeLayer,
)

const delegatedTaskAuthorityRuntimeLayer = delegatedTaskAuthorityLayer.pipe(
  Layer.provideMerge(collectiveMembershipAuthorityRuntimeLayer),
  Layer.provideMerge(taskRuntimeAggregateBaseLayer),
  sharedRuntimeLayer,
)

const secretMaterializationRuntimeLayer =
  secretMaterializationServiceLayer.pipe(
    Layer.provideMerge(contentObjectsLayer),
    sharedRuntimeLayer,
  )
const secretWireRuntimeLayer = secretWireServiceLayer.pipe(
  Layer.provideMerge(secretMaterializationRuntimeLayer),
  Layer.provideMerge(contentObjectsLayer),
  sharedRuntimeLayer,
)

const taskCallableInvocationRuntimeLayer =
  taskCallableInvocationAppToolLayer.pipe(
    Layer.provideMerge(taskInteractionRuntimeLayer),
    Layer.provideMerge(taskRuntimeAggregateBaseLayer),
    Layer.provideMerge(taskPublishedToolRegistryLayer),
    sharedRuntimeLayer,
  )

/**
 * The one workspace boundary used by both prospective ingress
 * evaluation and the final provider-handoff claim write.
 */
const taskWorkspaceBoundaryRuntimeLayer =
  taskWorkspaceBoundaryServiceLayer.pipe(
    Layer.provide(collectiveSpaceCompositionRuntimeLayer),
    Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
    sharedRuntimeLayer,
  )

const taskAttemptPermissionHostCallRuntimeLayer =
  outerPermissionPluginCellHostCallServiceLayer.pipe(
    Layer.provideMerge(placeHostBrokerRuntimeLayer),
    Layer.provideMerge(pluginHostHttpRuntimeLayer),
    Layer.provideMerge(outerProviderStorageServiceLayer),
    Layer.provideMerge(
      taskProviderStorageServiceLayer.pipe(
        Layer.provideMerge(contentObjectsLayer),
      ),
    ),
    Layer.provideMerge(taskInteractionRuntimeLayer),
    Layer.provide(runtimeModelProviderRuntimeLayer),
    Layer.orDie,
    sharedRuntimeLayer,
  )

const taskAttemptSpaceFolderRuntimeLayerBase =
  spaceFolderRuntimeServiceLayer.pipe(
    Layer.provide(
      folderContentSourcesLayer.pipe(
        Layer.provide(fleetBlobPeerClientRuntimeLayer),
        Layer.provide(outerComputerPairingRepositoryLayer),
      ),
    ),
    Layer.provide(localComputerIdentityLayer),
    Layer.provide(computerAvailabilityRuntimeLayer),
    Layer.provide(repositoryRemoteRelaysRuntimeLayer),
    Layer.provide(runtimeModelProviderPluginCellLayer),
    Layer.provideMerge(runtimePackOperationAuthorityRuntimeLayer),
    Layer.provideMerge(runtimeExecutablePlatformLayer),
    Layer.provideMerge(PluginRuntimeLoggerLive),
    Layer.orDie,
  )

const taskAttemptSpaceFolderRuntimeLayer = Layer.effect(
  FolderContentService,
  SpaceFolderRuntimeService.use((runtime) => Effect.succeed(runtime.content)),
)
  .pipe(Layer.provideMerge(taskAttemptSpaceFolderRuntimeLayerBase))
  .pipe(sharedRuntimeLayer)

const folderCommitsRuntimeLayer = folderCommitsLayer.pipe(
  Layer.provide(folderKindRegistryLayer),
  Layer.provide(Layer.suspend(() => folderHeadSeatRuntimeLayer)),
  Layer.provide(outerComputerPairingRepositoryLayer),
  Layer.provide(localComputerIdentityLayer),
  Layer.provide(Layer.suspend(() => spaceRulesStoreRuntimeLayer)),
  Layer.provide(taskAttemptSpaceFolderRuntimeLayer),
  Layer.provide(runtimeModelProviderPluginCellLayer),
  Layer.provide(BunCrypto.layer),
  Layer.provide(BunFileSystem.layer),
  Layer.orDie,
)

const harnessSessionsRuntimeLayer = harnessSessionsLayer.pipe(
  Layer.provide(
    Layer.suspend(() =>
      Layer.merge(folderHeadSeatRuntimeLayer, seatHandoffRuntimeLayer),
    ),
  ),
  Layer.provide(attemptApiApproverLayer),
  Layer.provide(
    Layer.mergeAll(cellEgressRemoteMcpRuntimeLayer, repositoryAccountsLayer),
  ),
  Layer.provide(outerMcpServiceLayer),
  Layer.provide(providerCredentialCatalogRuntimeLayer),
  Layer.provide(Layer.suspend(() => mcpRepositoryRuntimeLayer)),
  Layer.provide(Layer.suspend(() => accountSettingsReaderRuntimeLayer)),
  Layer.provide(spaceRulesServiceLayer),
  Layer.provide(Layer.suspend(() => passwordMcpHostRequestsRuntimeLayer)),
  Layer.provide(Layer.suspend(() => spaceSecretsRuntimeLayer)),
  Layer.provide(localComputerIdentityLayer),
  Layer.provide(hostHttpFetchRuntimeLayer),
  Layer.provide(outerProviderStorageServiceLayer.pipe(Layer.orDie)),
  Layer.provide(placeRegistryRuntimeLayer.pipe(Layer.orDie)),
  Layer.provideMerge(taskPlaceRepositoryLayer.pipe(Layer.orDie)),
  Layer.provideMerge(
    taskPlaceAuthorityLayer.pipe(
      Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
      Layer.provideMerge(
        spacePlaceAttachmentsLayer.pipe(
          Layer.provide(Layer.suspend(() => placeDriverRegistryRuntimeLayer)),
          Layer.provideMerge(spaceRulesStoreRuntimeLayer),
        ),
      ),
      Layer.provide(placeRegistryRuntimeLayer),
    ),
  ),
  Layer.provide(
    Layer.merge(runtimeExecutablePlatformLayer, ownerOsAccountResolverLayer),
  ),
  Layer.provideMerge(folderCommitsRuntimeLayer),
  Layer.provideMerge(taskAttemptSpaceFolderRuntimeLayer),
  Layer.provideMerge(taskAttemptPermissionHostCallRuntimeLayer),
)

function makeTaskAttemptSchedulingCoreRuntimeLayer<
  GatewayEventBusError,
  GatewayEventBusServices,
  RuntimeContextError = never,
  RuntimeContextServices = never,
  ModelEgressError = never,
  ModelEgressServices = never,
>(input: {
  readonly spaceRuntimeContextMapLayer?: Layer.Layer<
    SpaceRuntimeContextMap,
    RuntimeContextError,
    RuntimeContextServices
  >
  readonly authorizedModelEgressLayer?: Layer.Layer<
    AuthorizedModelEgressService,
    ModelEgressError,
    ModelEgressServices
  >
  readonly gatewayEventBusLayer: Layer.Layer<
    GatewayEventBus,
    GatewayEventBusError,
    GatewayEventBusServices
  >
}) {
  return attemptSchedulingLayerWithHarnessSessions(harnessSessionsRuntimeLayer)
    .pipe(
      Layer.provideMerge(placeRecoveryRuntimeLayer),
      Layer.provideMerge(
        Layer.suspend(() => accountSettingsReaderRuntimeLayer),
      ),
      Layer.provideMerge(input.spaceRuntimeContextMapLayer ?? Layer.empty),
      Layer.provideMerge(input.authorizedModelEgressLayer ?? Layer.empty),
      Layer.provideMerge(Layer.suspend(() => requestTaskRuntimeLayer)),
      Layer.provideMerge(delegatedTaskAuthorityRuntimeLayer),
      Layer.provideMerge(admissionReceiptRuntimeLayer),
      Layer.provideMerge(provisionAuthorityRuntimeLayer),
      Layer.provideMerge(contextIdentityPersistenceRepositoryLayer),
      Layer.provideMerge(taskRuntimeAggregateBaseLayer),
      Layer.provideMerge(
        Layer.suspend(() => sessionProgramServicesRuntimeLayer),
      ),
      Layer.provideMerge(attemptWakesRuntimeLayer),
      Layer.provideMerge(spaceOwnPlaceRevisionsRuntimeLayer),
      Layer.provideMerge(peerSyncRoundsLayer),
      Layer.provideMerge(taskSeatDecisionRuntimeLayer),
      Layer.provideMerge(taskSeatLifecycleRuntimeLayer),
      Layer.provideMerge(folderHeadSeatRuntimeLayer),
      Layer.provideMerge(outerComputerPairingRepositoryLayer),
      Layer.provideMerge(localComputerIdentityLayer),
    )
    .pipe(
      Layer.provideMerge(Layer.suspend(() => computerAvailabilityRuntimeLayer)),
      Layer.provideMerge(Layer.suspend(() => seatLivenessRuntimeLayer)),
      Layer.provideMerge(
        effectiveSkillManifestAdmissionServiceLayer.pipe(
          Layer.provide(collectiveSpaceCompositionRuntimeLayer),
          Layer.provide(spaceServiceCatalogRuntimeLayer),
          Layer.provide(taskRuntimeAggregateBaseLayer),
          Layer.provideMerge(BunFileSystem.layer),
          Layer.provideMerge(BunPath.layer),
        ),
      ),
      Layer.provideMerge(provisionAuthorityRuntimeLayer),
      Layer.provideMerge(taskWorkspaceBoundaryRuntimeLayer),
      Layer.provideMerge(taskPromptWorkspaceAuthorityLayer),
      Layer.provideMerge(spaceFolderRepositoryRuntimeLayer),
      Layer.provideMerge(lazyOuterSpaceProjectionServiceLayer),
      // Space projection methods resolve their service catalog while the
      // returned operation Effect is running. Keep that authority in the
      // scheduler place as well as the projection layer's acquisition
      // graph so model-context materialization cannot lose it.
      Layer.provideMerge(outerServiceRegistryLayer),
    )
    .pipe(
      Layer.provideMerge(spaceRuntimeContextMapRuntimeLayer),
      Layer.provideMerge(taskReferenceResolverRuntimeLayer),
      Layer.provideMerge(taskCallableInvocationRuntimeLayer),
      Layer.provideMerge(secretMaterializationRuntimeLayer),
      // Model-turn accounting is a required settlement dependency. Keep it in
      // the scheduler's construction context so a product runtime cannot advance
      // Task and budget ledgers while silently omitting the Usage debit.
      Layer.provide(resourceMeterRuntimeLayer),
      Layer.provide(runtimeModelProviderRuntimeLayer),
      Layer.provideMerge(taskInteractionRuntimeLayer),
      Layer.provideMerge(
        taskInteractionRuntimeLayer.pipe(
          Layer.provideMerge(taskRuntimeAggregateBaseLayer),
        ),
      ),
      Layer.provideMerge(authorizedModelEgressRuntimeLayer),
    )
    .pipe(
      Layer.provideMerge(taskAttemptSpaceFolderRuntimeLayer),
      Layer.provideMerge(input.gatewayEventBusLayer),
      Layer.provideMerge(taskEmissionRuntimeLayer),
      Layer.provideMerge(ingressArrivalRuntimeLayer),
    )
}

const taskAttemptSchedulingCoreRuntimeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const ports = yield* Effect.serviceOption(AttemptExecutionPorts)
    return makeTaskAttemptSchedulingCoreRuntimeLayer({
      authorizedModelEgressLayer: Option.isSome(ports)
        ? ports.value.authorizedModelEgressLayer
        : undefined,
      gatewayEventBusLayer: outerGatewayEventBusLayer,
    })
  }),
)

const vmSetupRuntimeLayer = Layer.suspend(() =>
  vmSetupLayer.pipe(
    Layer.provideMerge(
      vmSetupPrebuilderLayer.pipe(
        Layer.provide(cellEgressBrokerRuntimeLayer),
        Layer.provide(
          spacePlaceAttachmentsLayer.pipe(
            Layer.provide(Layer.suspend(() => placeDriverRegistryRuntimeLayer)),
            Layer.provideMerge(spaceRulesStoreRuntimeLayer),
          ),
        ),
        Layer.provide(placeHostBrokerRuntimeLayer),
        Layer.provide(repositoryRouteGrantRepositoryLayer),
        Layer.provide(BunFileSystem.layer),
        Layer.provide(BunCrypto.layer),
      ),
    ),
    Layer.provideMerge(vmSetupRepositoryLayer),
    Layer.provideMerge(
      spacePlaceAttachmentsLayer.pipe(
        Layer.provide(Layer.suspend(() => placeDriverRegistryRuntimeLayer)),
        Layer.provideMerge(spaceRulesStoreRuntimeLayer),
      ),
    ),
    Layer.provideMerge(productVmSetupPluginSourcesLayer),
    Layer.provideMerge(runtimePackRuntimeLayer),
    Layer.provideMerge(BunCrypto.layer),
  ),
)

const repositoryRouteGrantLaunchMinterRuntimeLayer = Layer.suspend(() =>
  repositoryRouteGrantLaunchMinterLayer.pipe(
    Layer.provide(folderCredentialRefResolverRuntimeLayer),
    Layer.provide(repositoryAccountsLayer),
    Layer.provide(readsLater<SpaceRulesStore>()(spaceRepositoryAccountsLayer)),
    Layer.provide(spaceFolderRepositoryRuntimeLayer),
    Layer.provideMerge(repositoryRouteGrantRepositoryLayer),
  ),
)

const executionHostedRunnerWithEvidenceLayer =
  executionHostedRunnerServiceLayer.pipe(
    Layer.provide(contentObjectsLayer),
    sharedRuntimeLayer,
  )

const attemptApiEgressAuthorityRuntimeLayer = Layer.suspend(() =>
  attemptApiEgressAuthorityLayer.pipe(
    Layer.provide(attemptApiApproverLayer),
    Layer.provide(Layer.suspend(() => journalAuthorRuntimeLayer)),
    Layer.provide(fleetRosterRuntimeLayer),
    Layer.provide(
      personalRootServiceLayer.pipe(
        Layer.provideMerge(spaceMountRepositoryRuntimeLayer),
      ),
    ),
    Layer.provideMerge(provisionAuthorityRuntimeLayer),
    Layer.provideMerge(contentObjectsRuntimeLayer),
    Layer.provideMerge(fleetSessionVerificationRuntimeLayer),
    Layer.provideMerge(gatewayConnectivityProductionLayer),
    Layer.provideMerge(gatewayOwnApiRouteLayer),
    Layer.provideMerge(hostHttpFetchRuntimeLayer),
    Layer.provideMerge(BunCrypto.layer),
  ),
)

const executionHostedRunnerRuntimeLayer =
  executionHostedRunnerWithEvidenceLayer.pipe(
    Layer.provideMerge(attemptApiEgressAuthorityRuntimeLayer),
    Layer.provideMerge(cellEgressBrokerRuntimeLayer),
    Layer.provideMerge(repositoryRouteGrantLaunchMinterRuntimeLayer),
    Layer.provideMerge(placeRegistryRuntimeLayer),
    Layer.provideMerge(runtimeExecutablePlatformLayer),
    Layer.provideMerge(localComputerIdentityLayer),
    Layer.provideMerge(processorSetupProbesLayer),
    Layer.provideMerge(ownerOsAccountResolverLayer),
    Layer.provideMerge(vmSetupRuntimeLayer),
    Layer.provideMerge(taskPlaceHandOffLayer),
    Layer.provideMerge(
      taskPlaceAuthorityLayer.pipe(
        Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
        Layer.provideMerge(
          spacePlaceAttachmentsLayer.pipe(
            Layer.provide(Layer.suspend(() => placeDriverRegistryRuntimeLayer)),
            Layer.provideMerge(spaceRulesStoreRuntimeLayer),
          ),
        ),
        Layer.provide(placeRegistryRuntimeLayer),
      ),
    ),
    Layer.provideMerge(taskPlaceRepositoryLayer),
    Layer.provideMerge(surfacePlacementRepositoryRuntimeLayer),
    Layer.provideMerge(BunFileSystem.layer),
    Layer.provideMerge(BunPath.layer),
    sharedRuntimeLayer,
  )

const taskAttemptSchedulingRuntimeLayer = Layer.suspend(
  () => taskAttemptSchedulingWithMeterRuntimeLayer,
)

const taskAttemptSchedulingCoreWithPluginHostRuntimeLayer = Layer.suspend(() =>
  taskAttemptSchedulingCoreRuntimeLayer.pipe(
    Layer.provideMerge(pluginDeclareHostLayer),
    Layer.provideMerge(pluginArtifactHostLayer),
    Layer.provideMerge(executionHostedRunnerRuntimeLayer),
    Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
    Layer.provideMerge(taskPlaceRepositoryLayer),
  ),
)

const spaceActivityRuntimeLayer = spaceActivityServiceLayer.pipe(
  Layer.provide(journalReaderRuntimeLayer),
  sharedRuntimeLayer,
)

const pluginArtifactHostLayer = pluginArtifactHostLayerBase.pipe(
  Layer.provideMerge(placeRegistryRuntimeLayer),
  Layer.provideMerge(runtimePackRuntimeLayer),
  Layer.provideMerge(runtimePackOperationAuthorityRuntimeLayer),
  Layer.provideMerge(runtimePackOperationBrokerRuntimeLayer),
  Layer.provideMerge(executionCellRuntimeLayer),
  Layer.provideMerge(cellEgressBrokerRuntimeLayer),
  Layer.provideMerge(PluginRuntimeLoggerLive),
  Layer.provideMerge(
    outerPermissionPluginCellHostCallServiceLayer.pipe(
      Layer.provide(lazyOuterSpaceProjectionServiceLayer),
      Layer.provideMerge(placeHostBrokerRuntimeLayer),
      Layer.provideMerge(pluginHostHttpRuntimeLayer),
      Layer.provideMerge(outerProviderStorageServiceLayer),
      Layer.provideMerge(
        taskProviderStorageServiceLayer.pipe(
          Layer.provideMerge(contentObjectsLayer),
        ),
      ),
      Layer.provideMerge(taskInteractionRuntimeLayer),
      Layer.provide(runtimeModelProviderRuntimeLayer),
    ),
  ),
  sharedRuntimeLayer,
)

const toolProgramLifecycleRuntimeLayer =
  toolProgramLifecycleStartupMaintenanceServiceLayer.pipe(
    Layer.provideMerge(toolProgramRunnerLifecycleServiceLayer),
    Layer.provideMerge(toolProgramLifecycleRepositoryLayer),
    Layer.provideMerge(executionCoreCommitLayer),
    Layer.provideMerge(contentObjectsLayer),
    sharedRuntimeLayer,
  )

const sessionProgramServicesRuntimeLayer = taskPromptToolCatalogLayer.pipe(
  Layer.provideMerge(taskCallableInvocationRuntimeLayer),
  Layer.provideMerge(taskAttemptSpaceFolderRuntimeLayer),
  Layer.provideMerge(attemptRuntimePackBindingServiceLayer),
  Layer.provideMerge(executionHostedRunnerRuntimeLayer),
  Layer.provideMerge(spaceFolderRepositoryRuntimeLayer),
  Layer.provideMerge(outerProviderStorageServiceLayer),
  Layer.provideMerge(toolProgramLifecycleRuntimeLayer),
  Layer.provideMerge(spaceRuntimeContextMapRuntimeLayer),
  Layer.provideMerge(contentObjectsLayer),
  sharedRuntimeLayer,
)

const taskAttemptSchedulingWithMeterRuntimeLayer =
  taskAttemptSchedulingCoreWithPluginHostRuntimeLayer.pipe(
    Layer.provideMerge(taskResourceMeterRuntimeLayer),
    sharedRuntimeLayer,
  )

const evidenceSearchProviderHostRuntimeLayer =
  evidenceSearchProductProviderHostLayer.pipe(
    Layer.provideMerge(pluginArtifactHostLayer),
    sharedRuntimeLayer,
  )

const evidenceSearchProviderRuntimeLayer = Layer.merge(
  evidenceSearchProductInventoryLayer.pipe(
    Layer.provide(collectiveSpaceCompositionRuntimeLayer),
  ),
  evidenceSearchProviderResolverLayer.pipe(
    Layer.provideMerge(evidenceSearchProviderHostRuntimeLayer),
  ),
).pipe(sharedRuntimeLayer)

const taskSearchServiceRuntimeLayer = taskSearchServiceLayer.pipe(
  Layer.provideMerge(evidenceSearchProviderRuntimeLayer),
  Layer.provide(journalReaderRuntimeLayer),
  sharedRuntimeLayer,
)

const outerModelGraphRefreshRuntimeLayer =
  outerModelGraphRefreshServiceLayer.pipe(
    Layer.provide(pluginArtifactHostLayer),
    sharedRuntimeLayer,
  )

const passwordVaultRuntimeLayer = passwordVaultLayer.pipe(
  Layer.provideMerge(fleetSpaceCredentialAuthorityRuntimeLayer),
  Layer.provide(taskInteractionRuntimeLayer),
  Layer.provide(taskRuntimeAggregateBaseLayer),
  Layer.provide(conversationRuntimeLayer),
  Layer.provide(BunCrypto.layer),
  sharedRuntimeLayer,
)

const accountSettingsReaderRuntimeLayer = accountSettingsReaderLayer.pipe(
  Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
  Layer.provide(spaceRulesStoreRuntimeLayer),
  Layer.provide(taskAttemptSpaceFolderRuntimeLayerBase),
  Layer.provide(spaceFolderRepositoryRuntimeLayer),
  Layer.provide(spaceRepositoryRuntimeLayer),
  Layer.provide(localComputerIdentityLayer),
)

const mcpRepositoryRuntimeLayer = outerMcpRepositoryLayer.pipe(
  Layer.provide(taskAttemptSpaceFolderRuntimeLayerBase),
  Layer.provide(spaceFolderRepositoryRuntimeLayer),
  Layer.provide(spaceRulesStoreRuntimeLayer),
  sharedRuntimeLayer,
)

const spaceSecretsRuntimeLayer = spaceSecretsLayer.pipe(
  Layer.provideMerge(fleetSpaceCredentialAuthorityRuntimeLayer),
  Layer.provide(BunCrypto.layer),
  sharedRuntimeLayer,
)

const passwordMcpHostRequestsRuntimeLayer = readsLater<SpaceRulesService>()(
  passwordMcpHostRequestsLayer,
).pipe(
  Layer.provideMerge(passwordVaultRuntimeLayer),
  Layer.provideMerge(cellEgressSecretSwapsRuntimeLayer),
  Layer.provide(folderCommitsRuntimeLayer),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  sharedRuntimeLayer,
)

const taskMoveRuntimeLayer = taskMoveLayer.pipe(
  Layer.provide(Layer.suspend(() => computerAvailabilityRuntimeLayer)),
  Layer.provide(taskCreationPlaceAuthorityLayer),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provide(spaceFolderRepositoryRuntimeLayer),
  Layer.provide(Layer.suspend(() => taskSeatHandoffRuntimeLayer)),
  Layer.provide(Layer.suspend(() => seatHandoffRuntimeLayer)),
  Layer.provide(BunCrypto.layer),
  Layer.provide(fleetFactRepositoryRuntimeLayer),
  Layer.provide(localComputerIdentityLayer),
  Layer.provide(taskRuntimeAggregateBaseLayer),
  sharedRuntimeLayer,
)

const spaceSubtreeCommandRuntimeLayer = readsLater<
  JournalCommandReceiver | SpaceRulesService
>()(taskVerbRegistrationLayer.pipe(Layer.provide(configDraftSubmitLayer))).pipe(
  Layer.provide(
    Layer.merge(journalCommandSenderRuntimeLayer, admissionReceiptRuntimeLayer),
  ),
  Layer.provideMerge(spaceSubtreeDelegationApprovalSettlementLayer),
  Layer.provide(taskEmissionKernelAdmissionRuntimeLayer),
  Layer.provideMerge(
    readsLater<JournalCommandReceiver | JournalCommandRelay>()(
      spaceSubtreeCommandServiceLayer,
    ).pipe(Layer.provideMerge(taskMoveRuntimeLayer)),
  ),
  Layer.provideMerge(requestTaskRuntimeLayer),
  Layer.provide(
    spaceSubtreeTaskSearchLayer.pipe(
      Layer.provide(taskSearchServiceRuntimeLayer),
    ),
  ),
  Layer.provide(collectiveMembershipAuthorityRuntimeLayer),
  Layer.provide(spaceThreadRuntimeLayer),
  Layer.provide(contentObjectsLayer),
  Layer.provide(taskInteractionRuntimeLayer),
  Layer.provide(taskPublishedToolRegistryLayer),
  Layer.provide(taskAttemptSchedulingRuntimeLayer),
  Layer.provide(admitSubmissionCommandRuntimeLayer),
  Layer.provide(spaceRepositoryRuntimeLayer),
  Layer.provide(spaceMountRepositoryRuntimeLayer),
  Layer.provide(contextIdentityPersistenceRepositoryLayer),
  Layer.provide(taskRuntimeAggregateBaseLayer),
  Layer.provide(contentObjectsRuntimeLayer),
  Layer.provide(BunCrypto.layer),
  sharedRuntimeLayer,
)

const spaceConvergeRuntimeLayer = readsLater<SpaceRulesService>()(
  spaceConvergeLayer,
).pipe(
  Layer.provideMerge(
    pluginDeclareHostLayer.pipe(Layer.provideMerge(pluginArtifactHostLayer)),
  ),
  Layer.provideMerge(folderHeadSeatRuntimeLayer),
  Layer.provideMerge(localComputerIdentityLayer),
  Layer.provideMerge(taskAttemptSchedulingRuntimeLayer),
  Layer.provideMerge(admitSubmissionCommandRuntimeLayer),
  Layer.provideMerge(spaceRulesStoreRuntimeLayer),
  sharedRuntimeLayer,
)

const turnIntakeRuntimeLayer = readsLater<
  JournalCommandReceiver | JournalCommandRelay
>()(turnIntakeLayer)
  .pipe(
    Layer.provide(taskMoveRuntimeLayer),
    Layer.provide(taskSeatsOnDemandLayer),
    Layer.provide(taskSeatHandoffRuntimeLayer),
    Layer.provide(Layer.suspend(() => seatLivenessRuntimeLayer)),
    Layer.provide(turnsWaitingForSeatLayer),
    Layer.provide(pairedUploadServiceLayer),
    Layer.provide(taskSelectionLayer),
    Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
    Layer.provideMerge(admissionSourceAuthorityRuntimeLayer),
    Layer.provideMerge(admissionReceiptRuntimeLayer),
    Layer.provideMerge(spaceRepositoryRuntimeLayer),
    Layer.provideMerge(spaceMountRepositoryRuntimeLayer),
    Layer.provideMerge(taskWorkspaceBoundaryRuntimeLayer),
    Layer.provideMerge(admitSubmissionCommandRuntimeLayer),
  )
  .pipe(
    Layer.provideMerge(
      personalRootServiceLayer.pipe(
        Layer.provide(spaceMountRepositoryRuntimeLayer),
      ),
    ),
    Layer.provideMerge(taskInteractionRuntimeLayer),
    Layer.provideMerge(taskAttemptSchedulingRuntimeLayer),
    Layer.provideMerge(contentObjectsLayer),
    sharedRuntimeLayer,
  )

const spaceRulesDerivationRuntimeLayer = spaceRulesDerivationLayer.pipe(
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provide(
    Layer.suspend(() =>
      spaceRulesServiceLayer.pipe(
        Layer.provideMerge(spaceRulesStoreRuntimeLayer),
      ),
    ),
  ),
  Layer.provideMerge(spaceRulesStoreRuntimeLayer),
  Layer.provideMerge(spaceFolderRepositoryRuntimeLayer),
  Layer.provide(Layer.suspend(() => taskAttemptSpaceFolderRuntimeLayer)),
  Layer.provide(
    Layer.suspend(() =>
      spaceRulesServiceLayer.pipe(
        Layer.provideMerge(spaceRulesStoreRuntimeLayer),
      ),
    ),
  ),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)

const journalCommandReceiverRuntimeLayer = readsLater<
  JournalCommandReceiver | JournalCommandRelay | TurnIntake
>()(journalCommandReceiverLayer).pipe(
  Layer.provide(pairedUploadServiceLayer),
  Layer.provide(Layer.suspend(() => fleetBlobPeerClientRuntimeLayer)),
  Layer.provideMerge(journalReaderRuntimeLayer),
  Layer.provide(
    Layer.suspend(() =>
      spaceRulesServiceLayer.pipe(
        Layer.provideMerge(spaceRulesStoreRuntimeLayer),
      ),
    ),
  ),
  Layer.provide(Layer.suspend(() => fleetReplicaBootstrapClientRuntimeLayer)),
  Layer.provide(Layer.suspend(() => fleetPeerSyncClientRuntimeLayer)),
  Layer.provide(
    Layer.suspend(() => certifiedComputerAuthorLifecycleRuntimeLayer),
  ),
  Layer.provide(Layer.suspend(() => computerCertificationRuntimeLayer)),
  Layer.provide(Layer.suspend(() => folderHeadSeatRuntimeLayer)),
  Layer.provide(Layer.suspend(() => taskSeatHandoffRuntimeLayer)),
  Layer.provide(
    Layer.suspend(() =>
      spacePlaceAttachmentsLayer.pipe(
        Layer.provide(Layer.suspend(() => placeDriverRegistryRuntimeLayer)),
        Layer.provide(placeRegistryRuntimeLayer),
        Layer.provide(spaceRulesStoreRuntimeLayer),
      ),
    ),
  ),
  Layer.provideMerge(rootSpaceAccessRuntimeLayer),
  Layer.provideMerge(spaceSubtreeCommandRuntimeLayer),
  Layer.provideMerge(taskAttemptSchedulingRuntimeLayer),
  Layer.provideMerge(conversationRuntimeLayer),
  Layer.provideMerge(spaceRepositoryRuntimeLayer),
  Layer.provideMerge(taskRuntimeAggregateBaseLayer),
  Layer.provideMerge(BunCrypto.layer),
  Layer.provide(Layer.suspend(() => journalAuthorRuntimeLayer)),
  sharedRuntimeLayer,
)

const journalCommandRelayRuntimeLayer = journalCommandRelayLayer.pipe(
  Layer.provide(fleetPeerSyncClientRuntimeLayer),
  Layer.provideMerge(journalCommandReceiverRuntimeLayer),
  Layer.provideMerge(fleetOwnerPublicAuthorityRuntimeLayer),
  Layer.provideMerge(certifiedComputerAuthorLifecycleRuntimeLayer),
  Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(Layer.suspend(() => journalAuthorRuntimeLayer)),
  sharedRuntimeLayer,
)

const computerAskRuntimeLayer = computerAskLayer.pipe(
  Layer.provide(Layer.suspend(() => seatLivenessRuntimeLayer)),
  Layer.provide(fleetPeerExchangeRuntimeLayer),
  Layer.provide(journalCommandSenderRuntimeLayer),
  Layer.provide(taskSeatHandoffRuntimeLayer),
  Layer.provide(spaceRepositoryRuntimeLayer),
  Layer.provide(fleetFactRepositoryRuntimeLayer),
  sharedRuntimeLayer,
)

const sourceIntakeRuntimeLayer = ingressArrivalRuntimeLayer.pipe(
  Layer.provideMerge(requestTaskRuntimeLayer),
  Layer.provideMerge(taskAttemptSchedulingRuntimeLayer),
  Layer.provideMerge(conversationRuntimeLayer),
  Layer.provideMerge(journalRuntimeLayer),
  Layer.provideMerge(taskRuntimeAggregateBaseLayer),
  sharedRuntimeLayer,
)

const appIngressLiveAdmissionRuntimeLayer =
  appIngressLiveAdmissionServiceLayer.pipe(
    Layer.provideMerge(appSourceBindingResolverLayer),
    Layer.provideMerge(sourceIntakeRuntimeLayer),
    Layer.provideMerge(requestAppIngressUpstreamAcknowledgerLayer),
    sharedRuntimeLayer,
  )

const outerRuntimeCommandServiceRuntimeLayer =
  outerRuntimeCommandServiceLayer.pipe(
    Layer.provide(commandServicesRuntimeLayer),
    Layer.provide(Layer.suspend(() => journalCommandRelayRuntimeLayer)),
    Layer.provideMerge(turnIntakeRuntimeLayer),
    Layer.provideMerge(appIngressLiveAdmissionRuntimeLayer),
    sharedRuntimeLayer,
  )

const spaceRetentionRuntimeLayer = spaceRetentionServiceLayer.pipe(
  Layer.provideMerge(coreRetentionParticipantRegistryLayer),
  Layer.provideMerge(lazyOuterSpaceProjectionServiceLayer),
  Layer.provideMerge(BunFileSystem.layer),
  Layer.provideMerge(BunPath.layer),
  Layer.provideMerge(BunCrypto.layer),
  sharedRuntimeLayer,
)

const userRuntimeRefreshRequestServiceRuntimeLayer =
  userRuntimeRefreshRequestServiceLayer(queueOrReloadSpacePlugins)

function composeUserRuntimeRefreshRequestRuntimeLayer<ROut, E, RIn>(
  ownerLayer: Layer.Layer<ROut, E, RIn>,
) {
  return userRuntimeRefreshRequestServiceRuntimeLayer.pipe(
    Layer.provide(mcpRepositoryRuntimeLayer),
    Layer.provideMerge(ownerLayer),
  )
}

function makeLocalExecutionSurfaceSelectionRuntimeLayers<
  DistributionError,
  DistributionRequirements,
>(
  productDistributionRuntimeLayer: Layer.Layer<
    ProductDistributionService,
    DistributionError,
    DistributionRequirements
  >,
) {
  const localExecutionSurfaceObservationRuntimeLayer =
    localExecutionSurfaceObservationLayer.pipe(
      Layer.provideMerge(
        runtimePackSurfaceAvailabilityLayer.pipe(
          Layer.provideMerge(runtimePackOperationAuthorityRuntimeLayer),
        ),
      ),
      Layer.provideMerge(productDistributionRuntimeLayer),
      Layer.provideMerge(placeRegistryRuntimeLayer),
      Layer.provideMerge(surfacePlacementRepositoryRuntimeLayer),
      Layer.provideMerge(folderKindRegistryLayer),
      Layer.provideMerge(BunFileSystem.layer),
    )
  const executionSurfaceOfferLifecycleRuntimeLayer =
    executionSurfaceOfferLifecycleLayer.pipe(
      Layer.provideMerge(productDistributionRuntimeLayer),
      Layer.provideMerge(localExecutionSurfaceObservationRuntimeLayer),
      Layer.provideMerge(executionSurfaceOfferProducerRuntimeLayer),
      Layer.provideMerge(surfacePlacementRepositoryRuntimeLayer),
    )
  const executionSurfaceSelectionRuntimeLayer =
    executionSurfaceSelectionServiceLayer.pipe(
      Layer.provideMerge(
        taskPlaceAuthorityLayer.pipe(
          Layer.provide(Layer.suspend(() => managedPolicyRuntimeLayer)),
          Layer.provideMerge(
            spacePlaceAttachmentsLayer.pipe(
              Layer.provide(
                Layer.suspend(() => placeDriverRegistryRuntimeLayer),
              ),
              Layer.provideMerge(spaceRulesStoreRuntimeLayer),
            ),
          ),
          Layer.provide(placeRegistryRuntimeLayer),
        ),
      ),
      Layer.provideMerge(productDistributionRuntimeLayer),
      Layer.provideMerge(currentTaskFleetSeatRuntimeLayer),
      Layer.provideMerge(surfacePlacementRepositoryRuntimeLayer),
      Layer.provideMerge(surfacePlacementAuthorityRuntimeLayer),
      Layer.provideMerge(executionSurfaceOfferLifecycleRuntimeLayer),
      Layer.provideMerge(localComputerIdentityLayer),
      Layer.provideMerge(fleetFactRepositoryRuntimeLayer),
      Layer.provideMerge(productVmSetupGuestInstallSourcesLayer),
      Layer.provide(Layer.suspend(() => computerAvailabilityRuntimeLayer)),
    )
  const fleetAuthorityRuntimeLayer = Layer.mergeAll(
    taskSeatBirthRuntimeLayer,
    taskSeatDecisionRuntimeLayer,
    currentTaskFleetSeatRuntimeLayer,
  ).pipe(Layer.provideMerge(fleetFactRepositoryRuntimeLayer))
  return {
    executionSurfaceOfferLifecycleRuntimeLayer,
    executionSurfaceSelectionRuntimeLayer,
    fleetAuthorityRuntimeLayer,
  }
}

export function outerRuntimeServices(
  input: {
    readonly runtimePackRequirements?: RuntimePackRequirementBindings
    readonly distribution?: ProductDistribution
    readonly attemptExecutionPortsLayer?: Layer.Layer<AttemptExecutionPorts>
    readonly policyHttpClientLayer?: Layer.Layer<PolicyHttpClient>
    readonly modelEgressConnectionPoolLayer?: Layer.Layer<AuthorizedModelEgressConnectionPool>
    readonly runtimeSchedulerProviderLayer?: RuntimeSchedulerProviderBoundaryLayer
  } = {},
) {
  const productDistributionRuntimeLayer = productDistributionLayer(
    input.distribution ?? emptyProductDistribution(),
  )
  const { executionSurfaceSelectionRuntimeLayer } =
    makeLocalExecutionSurfaceSelectionRuntimeLayers(
      productDistributionRuntimeLayer,
    )
  const taskPlacePreparationServiceLayer = taskPlacePreparationLayer.pipe(
    Layer.provide(lazyOuterSpaceProjectionServiceLayer),
    Layer.provide(executionSurfaceSelectionRuntimeLayer),
    Layer.provide(spaceRuntimeContextMapRuntimeLayer),
    Layer.provide(attemptRuntimePackBindingServiceLayer),
    Layer.provide(placeRegistryRuntimeLayer),
    Layer.provide(spaceRulesStoreRuntimeLayer),
    Layer.provide(accountSettingsReaderRuntimeLayer),
    Layer.provide(localComputerIdentityLayer),
    Layer.provide(ownerOsAccountResolverLayer),
    Layer.provide(personShellPathLayer),
    Layer.provide(placeHostBrokerRuntimeLayer),
    Layer.provide(vmSetupRuntimeLayer),
    Layer.provide(taskAttemptSpaceFolderRuntimeLayer),
    Layer.provide(cellEgressBrokerRuntimeLayer),
    Layer.provide(repositoryRouteGrantLaunchMinterRuntimeLayer),
    Layer.provide(attemptApiEgressAuthorityRuntimeLayer),
    Layer.provide(BunCrypto.layer),
    Layer.provide(BunFileSystem.layer),
    Layer.provide(BunPath.layer),
  )
  const runtimePackEagerAcquisitionRuntimeLayer =
    runtimePackEagerAcquisitionLayer.pipe(
      Layer.provideMerge(
        pluginRuntimePackActivityLayer.pipe(
          Layer.provide(productDistributionRuntimeLayer),
        ),
      ),
      Layer.provideMerge(runtimePackOperationAuthorityRuntimeLayer),
      Layer.provideMerge(runtimePackRepositoryRuntimeLayer),
      Layer.provideMerge(localComputerIdentityLayer),
      Layer.provideMerge(productDistributionRuntimeLayer),
    )
  const productPluginImagesRuntimeLayer = productPluginImagesLayer.pipe(
    Layer.provide(productDistributionRuntimeLayer),
    Layer.provide(BunCrypto.layer),
    Layer.provide(BunFileSystem.layer),
    Layer.provide(BunPath.layer),
  )
  const productPluginLifecycleRuntimeLayer =
    productPluginLifecycleServiceLayer.pipe(
      Layer.provide(taskAttemptSpaceFolderRuntimeLayer),
      Layer.provide(pluginStoreRuntimeLayer),
      Layer.provide(managedPolicyRuntimeLayer),
      Layer.provideMerge(productPluginImagesRuntimeLayer),
      Layer.provideMerge(runtimePackEagerAcquisitionRuntimeLayer),
      Layer.provideMerge(vmSetupRuntimeLayer),
      Layer.provideMerge(productDistributionRuntimeLayer),
    )
  const productPluginHostRuntimeLayer = gatewayMachineProbeLayer.pipe(
    Layer.provideMerge(
      runtimePackGuestHostProbeLayer.pipe(Layer.provide(BunFileSystem.layer)),
    ),
    Layer.provideMerge(productPluginLifecycleRuntimeLayer),
  )
  const userRuntimeRefreshRequestOwnerRuntimeLayer = Layer.mergeAll(
    readsLater<
      | GatewayMachineProbe
      | ManagedAppCredentialAuthority
      | SpaceFolderRuntimeService
      | SpaceRulesService
      | SpaceRuntimeContextMap
      | UserRuntimeRefreshRequestService
    >()(outerUserRuntimeServiceLayer).pipe(
      Layer.provide(outerPluginRuntimeManagerLayer),
      Layer.provide(outerPluginUserRuntimeRegistryLayer),
      Layer.provide(appManagedConnectionServiceLayer),
      Layer.provide(outerAppToolProviderRegistryLayer),
    ),
    outerPluginRuntimeManagerLayer,
    outerPluginUserRuntimeRegistryLayer,
    spaceRuntimeContextMapRuntimeLayer,
    outerServiceRegistryLayer,
    taskPromptWorkspaceAuthorityLayer,
    runtimeExecutablePlatformLayer,
    appManagedConnectionServiceLayer,
    localComputerIdentityLayer,
    placeRegistryRuntimeLayer,
    outerSpacesRepositoryLayer,
    outerAppToolProviderRegistryLayer,
    channelReceiveSocketsLayer,
    PluginRuntimeLoggerLive,
    BunServices.layer,
    BunFileSystem.layer,
    BunPath.layer,
  ).pipe(
    Layer.provideMerge(pluginArtifactHostLayer),
    Layer.provideMerge(productDistributionRuntimeLayer),
    Layer.provideMerge(taskRuntimeAggregateBaseLayer),
    Layer.provideMerge(outerGatewayEventBusLayer),
    Layer.provideMerge(outerTelemetryRuntimeLayer),
    Layer.provideMerge(outerRuntimeLifecycleReadinessLayer),
    Layer.provideMerge(commandDeliveryDriverLayer),
    Layer.provideMerge(
      runtimePackRequirementRegistryLayer(input.runtimePackRequirements ?? {}),
    ),
  )
  const userRuntimeRefreshRequestRuntimeLayer =
    composeUserRuntimeRefreshRequestRuntimeLayer(
      userRuntimeRefreshRequestOwnerRuntimeLayer,
    )
  const services = gatewayServiceStack()
    .with({
      id: "service:dynamic-callable-admission",
      displayName: "Dynamic Callable Admission",
      layer: dynamicCallableAdmissionCoordinatorLayer,
    })
    .with({
      id: "service:folder-merge-forward",
      displayName: "Folder Merge Forward",
      layer: folderMergeForwardRuntimeLayer,
    })
    .with({
      id: "service:person-account-custody",
      displayName: "Person Account Custody",
      layer: personAccountCustodyRuntimeLayer.pipe(
        Layer.provide(productDistributionRuntimeLayer),
      ),
    })
    .with({
      id: "service:task-copy-places",
      displayName: "Task Copy Places",
      layer: taskCopyPlacesLayer,
    })
    .with({
      id: "service:copy-merge-ask",
      displayName: "Copy Merge Ask",
      layer: copyMergeAskRuntimeLayer,
    })
    .with({
      id: "service:network-options",
      displayName: "Network Options",
      layer: networkOptionsLayer,
    })
    .with({
      id: "service:joined-places",
      displayName: "Joined Places",
      layer: joinedPlacesLayer,
    })
    .with({
      id: "service:space-callable-activation",
      displayName: "Space Callable Activation",
      layer: readsLater<
        | OuterAppToolProviderRegistry
        | OuterMcpRepository
        | OuterMcpRuntime
        | OuterServiceRegistry
        | PlaceRegistry
        | PluginArtifactHost
        | ProviderCredentialFreshness
        | SpaceFolderRepository
        | SpaceFolderRuntimeService
        | SpaceRulesService
        | SpaceRulesStore
        | SpaceRuntimeContextMap
        | TaskInteractionService
        | TaskQueryService
        | UserRuntimeRefreshRequestService
      >()(spaceCallableActivationServiceLayer).pipe(
        Layer.provide(productDistributionRuntimeLayer),
        Layer.provide(
          providerCredentialCatalogLayer.pipe(
            Layer.provide(
              isolatedRuntimeLayer(
                readsLater<
                  | SpaceFolderRepository
                  | SpaceFolderRuntimeService
                  | SpaceRulesStore
                >()(accountSettingsReaderLayer).pipe(
                  Layer.provide(managedPolicyRuntimeLayer),
                ),
              ),
            ),
          ),
        ),
        Layer.provideMerge(BunCrypto.layer),
        Layer.provideMerge(BunFileSystem.layer),
        Layer.provideMerge(BunPath.layer),
      ),
    })
    .with({
      id: "service:outer-mcp-runtime",
      displayName: "Outer MCP Runtime",
      layer: outerMcpRuntimeLayer.pipe(
        Layer.provide(remoteMcpFetchRuntimeLayer),
        Layer.provide(Layer.suspend(() => spaceSecretsRuntimeLayer)),
        Layer.provide(productDistributionRuntimeLayer),
        Layer.provideMerge(BunCrypto.layer),
        Layer.provideMerge(input.attemptExecutionPortsLayer ?? Layer.empty),
        Layer.provide(input.modelEgressConnectionPoolLayer ?? Layer.empty),
        Layer.provide(input.policyHttpClientLayer ?? Layer.empty),
      ),
    })
    .with({
      id: "service:user-runtime-refresh-request",
      displayName: "User Runtime Refresh Request Service",
      layer: userRuntimeRefreshRequestRuntimeLayer.pipe(
        Layer.provideMerge(input.attemptExecutionPortsLayer ?? Layer.empty),
        Layer.provide(input.modelEgressConnectionPoolLayer ?? Layer.empty),
        Layer.provide(input.policyHttpClientLayer ?? Layer.empty),
      ),
    })
    .with({
      id: "service:outer-runtime",
      layer: Layer.mergeAll(
        computerSetupLayer,
        repositoryRouteCredentialAuthorityRuntimeLayer,
        spaceCredentialAttemptAuthorityRuntimeLayer,
        fleetPeerExchangeRuntimeLayer,
        fleetBlobPeerExchangeRuntimeLayer,
        fleetFrontierContentRecordRuntimeLayer,
        fleetBlobPeerClientRuntimeLayer,
        fleetSeatAuthorityRuntimeLayer,
        fleetSeatMutationRuntimeLayer,
        fleetProjectionFrontierStampRuntimeLayer,
        journalCommandRelayRuntimeLayer,
        fleetPeerSyncRuntimeLayer,
        ownStreamCatchUpRuntimeLayer,
        fleetReplicaBootstrapRuntimeLayer,
        sourceIntakeRuntimeLayer,
        appIngressLiveAdmissionRuntimeLayer,
        outerChannelDispatchStateLayer,
        composerServicesRuntimeLayer,
        commandServicesRuntimeLayer,
        admitSubmissionCommandRuntimeLayer,
        turnIntakeRuntimeLayer,
        spaceConvergeRuntimeLayer,
        spaceRulesDerivationRuntimeLayer,
        taskEmissionRuntimeLayer,
        ingressArrivalRuntimeLayer,
        taskTimelineServiceLayer,
        contentObjectsLayer,
        taskReferenceResolverRuntimeLayer,
        taskRewindRuntimeLayer,
        taskInteractionRuntimeLayer,
        spaceSubtreeCommandRuntimeLayer,
        passwordMcpHostRequestsRuntimeLayer,
        cellEgressRemoteMcpRuntimeLayer,
        repositoryAccountsLayer,
        repositoryRemoteRelaysRuntimeLayer,
        folderCommitsRuntimeLayer,
        mcpServerSecretsRuntimeLayer,
        remoteMcpFetchRuntimeLayer,
        spaceSecretsRuntimeLayer,
        gatewayPointerExchangeRuntimeLayer,
        certifiedComputerAuthorLifecycleRuntimeLayer,
        currentTaskFleetSeatRuntimeLayer,
        folderHeadSeatRuntimeLayer,
        seatHandoffRuntimeLayer,
        taskSeatHandoffRuntimeLayer,
        seatPlacementRuntimeLayer,
        seatHandOverLayer,
        computerAvailabilityRuntimeLayer,
        seatLivenessRuntimeLayer,
        spaceRulesStoreRuntimeLayer,
        journalAuthorRuntimeLayer,
        taskSeatLifecycleDriverRuntimeLayer,
        fleetRosterRuntimeLayer,
        fleetSessionVerificationRuntimeLayer,
        managedAppCredentialAuthorityRuntimeLayer,
        taskReplayRuntimeLayer,
        spaceRetentionRuntimeLayer,
        spaceActivityRuntimeLayer,

        evidenceSearchProviderRuntimeLayer,
        collectiveActivityRuntimeLayer,
        collectiveCommandsRuntimeLayer,
        managedPolicyRuntimeLayer,
        collectiveSpaceRuntimeLayer,
        collectiveSpaceCompositionRuntimeLayer,
        collectiveAuthoredSubmissionAdmissionRuntimeLayer,
        contextManagementTaskRuntimeLayer,
        secretMaterializationRuntimeLayer,
        secretWireRuntimeLayer,
        taskAttemptSchedulingRuntimeLayer,
        outerRuntimeCommandServiceRuntimeLayer,
        outerUserRuntimeSupervisorLayer,
        pairedUploadServiceLayer,
        pluginArtifactHostLayer,
        spaceRuntimeContextMapRuntimeLayer,
        outerMcpRunPreflightLayer,
        pluginContributionIndexLayer,
        placeRegistryRuntimeLayer,
        placeRecoveryRuntimeLayer,
        taskPlaceRepositoryLayer,
        surfacePlacementRepositoryRuntimeLayer,
        surfacePlacementAuthorityRuntimeLayer,
        executionSurfaceOfferProducerRuntimeLayer,
        vmSetupRuntimeLayer,
        ownerOsAccountResolverLayer,
        hostCredentialAuthorityRuntimeLayer,
        legacyAuthRemediationServiceLayer,
        hostHttpFetchRuntimeLayer,
        fleetProvisioningServiceRuntimeLayer,
        localComputerIdentityLayer,
        computerPairingRuntimeLayer,
        taskSearchServiceRuntimeLayer,
        runtimePackLifecycleRuntimeLayer,
        outerModelGraphRefreshRuntimeLayer,
        outerPluginUserRuntimeRegistryLayer,
        outerPluginRuntimeManagerLayer,
        outerProviderStorageServiceLayer,
        resourceMeterRuntimeLayer,
        userBudgetPolicyRuntimeLayer,
        journalRuntimeLayer,
        budgetNotificationRuntimeLayer,
        runtimeModelProviderRuntimeLayer,
        taskChangeAnnouncementsRuntimeLayer,
        taskPlacePrewarmingLayer,
        spaceStartupLayer.pipe(
          Layer.provide(providerCredentialCatalogRuntimeLayer),
        ),
      )
        .pipe(
          Layer.provideMerge(taskAuthorityRepositoryLayer),
          Layer.provideMerge(rootSpaceAccessRuntimeLayer),
          Layer.provideMerge(spaceThreadRuntimeLayer),

          Layer.provideMerge(mcpRepositoryRuntimeLayer),
          Layer.provideMerge(accountSettingsReaderRuntimeLayer),
          Layer.provideMerge(spaceFolderRepositoryRuntimeLayer),
          // The scheduler captures optional selection authority while its Layer
          // is constructed. Provide the internally closed selector across the
          // assembled runtime rather than merging it as a sibling whose output
          // cannot reach that construction boundary.
          Layer.provideMerge(executionSurfaceSelectionRuntimeLayer),
          Layer.provideMerge(taskSelectionLayer),
          Layer.provideMerge(
            taskPlacesLayer.pipe(Layer.provide(vmSetupRuntimeLayer)),
          ),
          Layer.provideMerge(appPlacesLayer),
          Layer.provideMerge(placesPeerLinkLayer),
          Layer.provideMerge(taskPlacePreparationServiceLayer),
          Layer.provideMerge(taskPlaceRuntimeLayer),
          Layer.provideMerge(reviewerSessionsLayer),
          Layer.provideMerge(runtimePackPreparationAuthorityLayer),
          Layer.provideMerge(computerAskRuntimeLayer),
          Layer.provideMerge(attemptWakesRuntimeLayer),
          Layer.provideMerge(spaceOwnPlaceRevisionsRuntimeLayer),
          Layer.provideMerge(peerSyncRoundsLayer),
          Layer.provideMerge(ingressObjectStoreRuntimeLayer),
        )
        .pipe(
          Layer.provideMerge(loadedPluginsRuntimeLayer),
          Layer.provideMerge(productDistributionRuntimeLayer),
          Layer.provideMerge(
            input.runtimeSchedulerProviderLayer ??
              requiredSchedulerProviderLayer,
          ),
          Layer.provideMerge(taskRuntimeAggregateBaseLayer),
          Layer.provideMerge(outerGatewayEventBusLayer),
          Layer.provideMerge(outerTelemetryRuntimeLayer),
          Layer.provideMerge(outerRuntimeLifecycleReadinessLayer),
          Layer.provideMerge(commandDeliveryDriverLayer),
          Layer.provideMerge(
            runtimePackRequirementRegistryLayer(
              input.runtimePackRequirements ?? {},
            ),
          ),
          Layer.provideMerge(input.attemptExecutionPortsLayer ?? Layer.empty),
          Layer.provide(input.modelEgressConnectionPoolLayer ?? Layer.empty),
          Layer.provide(input.policyHttpClientLayer ?? Layer.empty),
          Layer.provideMerge(conversationRuntimeLayer),
          Layer.provideMerge(spaceMountRepositoryRuntimeLayer),
        ),
    })
    .with({
      id: "service:product-plugin-lifecycle",
      displayName: "Product Plugin Lifecycle Service",
      layer: productPluginHostRuntimeLayer.pipe(
        Layer.provideMerge(input.attemptExecutionPortsLayer ?? Layer.empty),
        Layer.provide(input.modelEgressConnectionPoolLayer ?? Layer.empty),
        Layer.provide(input.policyHttpClientLayer ?? Layer.empty),
      ),
    })

  return composedGatewayModule(
    {
      id: "runtime",
      displayName: "Outer Runtime Services",
      repositories: spaceRulesSeatRuntimeLayer,
      lifecycle: {
        start: () =>
          reconcileToolProgramsAtProductBoot(
            Effect.gen(function* () {
              const handedOver = yield* handOverRestoredComputer
              if (Option.isSome(handedOver))
                yield* Effect.logInfo(
                  "This computer took the place of the computer its restored data was backed up from",
                  handedOver.value,
                )
              yield* moveSpacesOffReplacedComputer.pipe(
                Effect.catchCause((cause) =>
                  Effect.logError(
                    "The Spaces' places could not be moved off the computer this one replaced",
                    { cause: Cause.pretty(cause) },
                  ),
                ),
                afterGatewayStarted,
                Effect.forkScoped,
              )
              const removals = yield* Effect.serviceOption(ComputerRemovals)
              const provisioning = yield* Effect.serviceOption(
                FleetProvisioningService,
              )
              if (Option.isSome(removals)) {
                const removed = yield* PubSub.subscribe(removals.value.removed)
                const destroyHostOf = (computer: {
                  readonly personId: string
                  readonly computerId: string
                }) =>
                  Option.isNone(provisioning)
                    ? Effect.void
                    : provisioning.value.destroyRemovedComputer(computer).pipe(
                        Effect.flatMap((destroyed) =>
                          destroyed
                            ? Effect.logInfo(
                                "A removed hosted computer and its sandbox VMs were destroyed.",
                                { computerId: computer.computerId },
                              )
                            : Effect.void,
                        ),
                        Effect.catchCause((cause) =>
                          Effect.logError(
                            "A removed hosted computer could not be destroyed; it keeps running until it is destroyed on its provider.",
                            {
                              computerId: computer.computerId,
                              cause: Cause.pretty(cause),
                            },
                          ),
                        ),
                      )
                yield* Effect.forever(
                  PubSub.take(removed).pipe(
                    Effect.flatMap((computer) =>
                      Effect.all(
                        [
                          dropRemovedComputerFromSpaces(computer).pipe(
                            Effect.catchCause((cause) =>
                              Effect.logError(
                                "A removed computer's places could not be taken out of its person's Spaces",
                                {
                                  computerId: computer.computerId,
                                  cause: Cause.pretty(cause),
                                },
                              ),
                            ),
                          ),
                          destroyHostOf(computer),
                        ],
                        { concurrency: 2, discard: true },
                      ),
                    ),
                  ),
                ).pipe(Effect.forkScoped)
              }
              const remediation = yield* LegacyAuthRemediationService
              const path = yield* Path
              yield* remediation.remediateBeforeTaskAdmission({
                dataRoot: outerRuntimeRoots(path).dataRoot,
              })
              yield* startLocalPlaces
              yield* startPluginStoreFollow()
              yield* updateBuiltInPluginsAtBoot()
              yield* startMarketplaceRefresh()
              yield* startPluginActivation.pipe(
                Effect.provideService(
                  PluginsStartRestoredFromBackup,
                  Option.isSome(handedOver),
                ),
              )
              yield* startPluginVersionPins
              yield* startWaitingFolderRegistration
              yield* (yield* SpaceCallableActivationService)
                .recoverPrepared()
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logError(
                      "The Spaces' callable lists could not be brought up to date at startup; the next plugin change does.",
                      { cause: Cause.pretty(cause) },
                    ),
                  ),
                  afterGatewayStarted,
                  Effect.forkScoped,
                )
              yield* (yield* PluginRuntimeRecoveryService).prepareStartup
              yield* startSpacePlaceRecordLoop
              yield* startOfferedPlacesAnnouncements
              yield* startArrivedSpaceIdentityAnnouncements
              yield* startArrivedSpaceTreeAnnouncements
              yield* startMovedSpaceSlugFollowers
              yield* startFoldedComputerAnnouncements
              yield* startRecordsChangedAnnouncements
              yield* startAccountChangeAnnouncements
              yield* startManagedAppAccountWakes
              yield* Effect.forkScoped(startPlaceProvisioning)
              yield* startComputerSetup
              yield* startNetworkOptions
              yield* startJoinedPlaces
              yield* startJoinedPlaceOffers
              yield* startJoinedPlaceReturns
              yield* startComputerAddressExchange
              yield* startRestoredComputerRejoin
              const placeRecovery = yield* PlaceRecoveryService
              yield* placeRecovery.recoverStartup()
              yield* startTaskPlacePrewarming
              yield* startSpaceStartup
              yield* startSpaceWarmAhead
              yield* startTaskTriggerDelivery
              yield* startWaitingMerges
              yield* startBranchArrivalWakes
              yield* (yield* Journal).resumeHeld()
              yield* Effect.forkScoped(publishHeldSpaceMemberships)
              yield* startMemberAccessStops
              yield* startRecordedAskDecisions
              yield* startOuterRuntimeLifecycle()
              yield* startRequestTaskLifecycle
              yield* startEventSubscriptions.pipe(
                Effect.provideService(EventSources, yield* mcpEventSources),
              )
              yield* startAlwaysOnRunning
              yield* startConversationCompaction
              yield* startStoreIntegrityCheck
              yield* startGatewayStartRecord
            }),
          ),
        stop: () => stopOuterRuntimeLifecycle(),
      },
    },
    services,
  )
}
