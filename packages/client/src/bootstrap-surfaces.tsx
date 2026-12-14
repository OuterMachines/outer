import { VolumeMoveAction } from "#internal/volume-move"
import {
  ComputerSetupChangeAction,
  ComputerSetupPasswordAction,
} from "#computer-setup-data"
import { ComputerStorageRefreshAction } from "#computer-storage-data"
import { NetworkOptionChangeAction } from "#network-options-data"
import {
  HostedComputerDestroyAction,
  HostedSetupStartAction,
} from "#hosted-setup-data"
import type { OnboardingContinuation } from "#onboarding-continuation"
import type { OnboardingAccountHistory } from "#onboarding-host"
import { OuterBotIdentityContext } from "#internal/bot-identity"
import { PluginImageOriginProvider } from "@outer/ui-react"
import {
  DictationSelectAction,
  DictationTranscribeAction,
} from "#dictation-data"
import {
  CreateAction,
  ChooseCreationFolderAction,
  UploadFolderAction,
  FolderAccessAction,
  FolderAttachAction,
  FolderAuthoritySetAction,
  FolderFileReadAction,
  FolderFilesMutateAction,
  FolderMirrorBindAction,
  FolderMirrorInspectAction,
  FolderMirrorSyncAction,
  FolderMirrorUnbindAction,
  FolderMirrorUpdateAction,
  FolderRemoveAction,
  FolderRenameAction,
  RevealPathAction,
} from "#creation-data"
import {
  ProviderConnectionAction,
  ProviderSignInAction,
} from "#provider-connections-data"
import {
  KeyboardShortcutsResetAction,
  KeyboardShortcutsSetAction,
} from "#keyboard-shortcuts-data"
import { VaultAction } from "#vault-data"
import {
  type Projection,
  SemanticObservationSchema,
  Surface,
  SurfaceCatalog,
  type SurfaceCatalog as SurfaceCatalogContract,
  type SurfaceDefinition,
  type SurfaceSemanticDescriptor,
  type SurfaceSyntheticFixtureDescriptor,
} from "@outer/constellation"
import {
  AppSidebarHideToggleAction,
  AppSidebarToggleAction,
} from "#internal/app-sidebar-command"
import { SettingsOpenAction } from "#internal/settings-command"
import { FindOpenAction } from "#internal/find-command"
import {
  OuterClientCommandShortcutsProvider,
  useOuterClientSessionSpaceCatalog,
} from "#internal/command-shortcut-presentation"
import {
  makeOuterClientSessionCatalogStore,
  type OuterClientSessionCatalogStore,
} from "#internal/session-catalog"
import { SurfaceRenderer } from "@outer/constellation/react-dom"
import { Schema } from "effect"
import type { ReactNode } from "react"

import { OuterCommandPaletteSurface } from "#command-palette-surface"
import { OuterAppearanceSettings } from "#appearance-settings"
import { ClientRouteCatalogShell } from "#route-catalog-shell"
import {
  type OuterRootViewNavigationCatalog,
  OuterRootViewNavigationProvider,
} from "#internal/root-view-navigation"
import {
  type OuterClientApplicationAppearanceBinding,
  OuterClientApplicationAppearanceView,
} from "#internal/application-appearance"
import {
  OuterAppearanceSettingsActions,
  OuterAppearanceSettingsDraftViewState,
  OuterAppearanceSettingsPreviewViewState,
} from "#internal/appearance-settings-actions"
import {
  OuterAppearanceSettingsFixtureDataSchema,
  OuterAppearanceSettingsSemanticObservationSchema,
  OuterAppearanceSettingsSurfaceId,
  OuterAppearanceSettingsSurfaceInputSchema,
} from "#internal/appearance-settings-contract"
import type { OuterClientPresentationCellHost } from "#internal/presentation-cell-host"
import { OuterClientPresentationCellHostProvider } from "#presentation-cell-host"
import type { OuterClientUiDocumentHost } from "#internal/ui-document-host"
import { OuterClientUiDocumentHostProvider } from "#ui-document-host"
import {
  type OuterClientRoutePresentation,
  OuterClientRoutePresentationProvider,
} from "#internal/route-presentation"
import {
  OuterCommandPaletteViewState,
  PaletteOpenAction,
  SpaceSelectAction,
  SpaceSwitcherCycleAction,
} from "#internal/command-palette"
import {
  OuterClientRootSurfaceId,
  OuterClientRootSurfaceInputSchema,
} from "#internal/client-root-contract"
import {
  OuterSpaceThreadSurfaceId,
  OuterSpaceThreadSurfaceInputSchema,
  SpaceThreadTranscriptSchema,
} from "#internal/space-thread-contract"
import {
  OuterSpaceThreadViewState,
  SpaceDocumentToggleAction,
  SpaceThreadHistoryLoadAction,
  SpaceThreadLoadAction,
  SpaceThreadReactionAction,
  SpaceThreadCallAction,
  SpaceThreadSendAction,
  SpaceThreadTaskSettleAction,
  SpaceThreadTaskCancelAction,
  SpaceThreadTaskEndWaitAction,
  SpaceThreadMoreTasksAction,
  SpaceServedPortOpenAction,
  SpaceServedPortResolveAction,
  SpaceThreadOpenTasksAction,
  SpaceThreadMentionTasksAction,
  SpaceThreadThreadOpenedAction,
  SpaceThreadAskAnswerAction,
  SpaceExecutionSettingsAction,
  SpaceExecutionSettingsRefreshAction,
  SpacePlaceAdministratorPasswordAction,
  SpaceFolderDetachAction,
  SpaceJoinedPlaceReleaseAction,
  SpacePlaceTokenMakeAction,
  SpacePlaceTokenRevokeAction,
  SpaceInviteCreateAction,
  SpaceInviteRevokeAction,
  SpaceMemberUpdateAction,
  SharedSpaceJoinAction,
  SharedSpaceLeaveAction,
  SpaceAppEnabledAction,
  SpaceThreadSettingsUpdateAction,
} from "#internal/space-thread"
import { SpaceThreadFixtureId } from "#internal/space-thread-fixture"
import {
  AccountDraftAction,
  ConfigDraftApplyAction,
  DeviceDraftCodeAction,
  NetworkDraftAction,
} from "#internal/config-draft"
import { OuterSpaceSettings, OuterSpaceThread } from "#space-thread"
import {
  OuterSpaceSettingsSurfaceId,
  OuterSpaceSettingsSurfaceInputSchema,
} from "#internal/space-settings-navigation"
import { OuterAppSettings } from "#app-settings"
import {
  AppSettingsRecordSchema,
  OuterAppSettingsSurfaceId,
  OuterAppSettingsSurfaceInputSchema,
} from "#internal/app-settings-contract"
import {
  AppSettingsCommandLineAction,
  AppSettingsResetDataAction,
  AppSettingsSignOutAction,
  AppSettingsGeneralUpdateAction,
  AppSettingsUpdatesRunAction,
} from "#internal/app-settings"
import { AppSettingsFixtureId } from "#internal/app-settings-fixture"
import {
  MemberAccountChangeAction,
  MemberAccountsRefreshAction,
} from "#member-accounts-data"
import {
  ManagedOrganizationGatewayAction,
  ManagedOrganizationPolicyAction,
} from "#managed-policy-data"
import {
  AccountInviteCreateAction,
  SignupPolicySetAction,
} from "#signup-policy-data"
import { SpacePluginChangeAction } from "#space-plugins-data"
import { AppPlaceAttachAction, AppPlacePairAction } from "#app-places-data"
import { OuterPlugins } from "#plugins"
import {
  OuterPluginsSurfaceId,
  OuterPluginsSurfaceInputSchema,
  PluginsCatalogSchema,
} from "#internal/plugins-contract"
import {
  PluginInstallAction,
  PluginSettingsAction,
  PluginRollbackAction,
  PluginSetupAction,
  PluginUninstallAction,
  PluginFolderAction,
  PluginGrantPermissionsAction,
  PluginSpaceEnabledAction,
  PluginUpdateAction,
  PluginMarketplacesRefreshAction,
  PluginMarketplaceAction,
  PluginAccountsAction,
} from "#internal/plugins"
import {
  SetupConversationCompleteAction,
  SetupMainAction,
  SetupProcessorsAction,
  SetupSignInAction,
  SetupStateAction,
} from "#internal/setup"
import { OuterSetupGate } from "#setup"
import { PluginsFixtureId } from "#internal/plugins-fixture"
import { OuterComputers } from "#computers"
import {
  ComputersRecordSchema,
  OuterComputersSurfaceId,
  OuterComputersSurfaceInputSchema,
} from "#internal/computers-contract"
import {
  DevicePairingMakeAction,
  ComputerUpdateAction,
  ComputersPairingAction,
  ComputersSchedulingUpdateAction,
} from "#internal/computers"
import { ComputersFixtureId } from "#internal/computers-fixture"
import {
  OuterClientRouteProjectionProvider,
  type OuterClientRouteStateSchema,
} from "#internal/route-projection"

const OuterClientRootEmptyFixtureDataSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const OuterClientShellSurfaceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const OuterClientShellEmptyFixtureDataSchema = Schema.Struct({
  version: Schema.Literal(1),
})

export const OuterClientRootSurface: SurfaceDefinition<
  typeof OuterClientRootSurfaceInputSchema,
  readonly [],
  readonly [
    { readonly id: typeof PaletteOpenAction.id },
    { readonly id: typeof CreateAction.id },
    { readonly id: typeof ChooseCreationFolderAction.id },
    { readonly id: typeof UploadFolderAction.id },
    { readonly id: typeof FolderAttachAction.id },
    { readonly id: typeof FolderRemoveAction.id },
    { readonly id: typeof FolderRenameAction.id },
    { readonly id: typeof VolumeMoveAction.id },
    { readonly id: typeof FolderMirrorInspectAction.id },
    { readonly id: typeof FolderMirrorBindAction.id },
    { readonly id: typeof FolderFileReadAction.id },
    { readonly id: typeof FolderFilesMutateAction.id },
    { readonly id: typeof FolderMirrorUnbindAction.id },
    { readonly id: typeof FolderMirrorUpdateAction.id },
    { readonly id: typeof FolderMirrorSyncAction.id },
    { readonly id: typeof FolderAuthoritySetAction.id },
    { readonly id: typeof RevealPathAction.id },
    { readonly id: typeof SpaceSelectAction.id },
    { readonly id: typeof SpaceSwitcherCycleAction.id },
    { readonly id: typeof AppSidebarToggleAction.id },
    { readonly id: typeof AppSidebarHideToggleAction.id },
    { readonly id: typeof SettingsOpenAction.id },
    { readonly id: typeof FindOpenAction.id },
    { readonly id: typeof SetupStateAction.id },
    { readonly id: typeof ProviderConnectionAction.id },
    { readonly id: typeof ProviderSignInAction.id },
    { readonly id: typeof SetupConversationCompleteAction.id },
    { readonly id: typeof SetupProcessorsAction.id },
    { readonly id: typeof SetupSignInAction.id },
    { readonly id: typeof SetupMainAction.id },
    { readonly id: typeof ComputersPairingAction.id },
    { readonly id: typeof AppSettingsUpdatesRunAction.id },
    { readonly id: typeof AppSettingsGeneralUpdateAction.id },
    { readonly id: typeof SharedSpaceJoinAction.id },
  ],
  SurfaceSemanticDescriptor<typeof SemanticObservationSchema>,
  readonly [
    SurfaceSyntheticFixtureDescriptor<
      typeof OuterClientRootEmptyFixtureDataSchema
    >,
  ],
  readonly [typeof OuterCommandPaletteViewState]
> = Surface.define({
  id: OuterClientRootSurfaceId,
  version: 1,
  input: OuterClientRootSurfaceInputSchema,
  requiredCapabilities: [],
  actions: [
    { id: PaletteOpenAction.id },
    { id: CreateAction.id },
    { id: ChooseCreationFolderAction.id },
    { id: UploadFolderAction.id },
    { id: FolderAttachAction.id },
    { id: FolderRemoveAction.id },
    { id: FolderRenameAction.id },
    { id: VolumeMoveAction.id },
    { id: FolderMirrorInspectAction.id },
    { id: FolderMirrorBindAction.id },
    { id: FolderFileReadAction.id },
    { id: FolderFilesMutateAction.id },
    { id: FolderMirrorUnbindAction.id },
    { id: FolderMirrorUpdateAction.id },
    { id: FolderMirrorSyncAction.id },
    { id: FolderAuthoritySetAction.id },
    { id: RevealPathAction.id },
    { id: SpaceSelectAction.id },
    { id: SpaceSwitcherCycleAction.id },
    { id: AppSidebarToggleAction.id },
    { id: AppSidebarHideToggleAction.id },
    { id: SettingsOpenAction.id },
    { id: FindOpenAction.id },
    { id: SetupStateAction.id },
    { id: ProviderConnectionAction.id },
    { id: ProviderSignInAction.id },
    { id: SetupConversationCompleteAction.id },
    { id: SetupProcessorsAction.id },
    { id: SetupSignInAction.id },
    { id: SetupMainAction.id },
    { id: ComputersPairingAction.id },
    { id: AppSettingsUpdatesRunAction.id },
    { id: AppSettingsGeneralUpdateAction.id },
    { id: SharedSpaceJoinAction.id },
  ],
  semantics: { codec: SemanticObservationSchema },
  fixtures: [
    {
      id: "empty",
      data: OuterClientRootEmptyFixtureDataSchema,
    },
  ],
  viewStates: [OuterCommandPaletteViewState],
})

export const OuterClientShellSurface: SurfaceDefinition<
  typeof OuterClientShellSurfaceInputSchema,
  readonly [],
  readonly [],
  SurfaceSemanticDescriptor<typeof SemanticObservationSchema>,
  readonly [
    SurfaceSyntheticFixtureDescriptor<
      typeof OuterClientShellEmptyFixtureDataSchema
    >,
  ]
> = Surface.define({
  id: "outer.client-shell",
  version: 1,
  input: OuterClientShellSurfaceInputSchema,
  requiredCapabilities: [],
  actions: [],
  semantics: { codec: SemanticObservationSchema },
  fixtures: [
    {
      id: "empty",
      data: OuterClientShellEmptyFixtureDataSchema,
    },
  ],
})

export const OuterSpaceThreadSurface: SurfaceDefinition<
  typeof OuterSpaceThreadSurfaceInputSchema,
  readonly [],
  readonly [
    { readonly id: typeof SpaceThreadSendAction.id },
    { readonly id: typeof SpaceThreadAskAnswerAction.id },
    { readonly id: typeof SpaceExecutionSettingsAction.id },
    { readonly id: typeof SpaceExecutionSettingsRefreshAction.id },
    { readonly id: typeof SpacePlaceAdministratorPasswordAction.id },
    { readonly id: typeof SpaceFolderDetachAction.id },
    { readonly id: typeof SpacePlaceTokenMakeAction.id },
    { readonly id: typeof SpacePlaceTokenRevokeAction.id },
    { readonly id: typeof SpaceJoinedPlaceReleaseAction.id },
    { readonly id: typeof SpaceInviteCreateAction.id },
    { readonly id: typeof SpaceInviteRevokeAction.id },
    { readonly id: typeof SpaceMemberUpdateAction.id },
    { readonly id: typeof SharedSpaceLeaveAction.id },
    { readonly id: typeof FolderAttachAction.id },
    { readonly id: typeof FolderMirrorInspectAction.id },
    { readonly id: typeof FolderMirrorBindAction.id },
    { readonly id: typeof FolderFileReadAction.id },
    { readonly id: typeof FolderFilesMutateAction.id },
    { readonly id: typeof FolderMirrorUnbindAction.id },
    { readonly id: typeof FolderMirrorUpdateAction.id },
    { readonly id: typeof FolderMirrorSyncAction.id },
    { readonly id: typeof FolderAuthoritySetAction.id },
    { readonly id: typeof RevealPathAction.id },
    { readonly id: typeof SpaceAppEnabledAction.id },
    { readonly id: typeof SpaceThreadSettingsUpdateAction.id },
    { readonly id: typeof SpaceThreadHistoryLoadAction.id },
    { readonly id: typeof SpaceThreadLoadAction.id },
    { readonly id: typeof SpaceThreadReactionAction.id },
    { readonly id: typeof SpaceThreadCallAction.id },
    { readonly id: typeof SpaceThreadTaskSettleAction.id },
    { readonly id: typeof SpaceThreadTaskCancelAction.id },
    { readonly id: typeof SpaceThreadTaskEndWaitAction.id },
    { readonly id: typeof SpaceThreadMoreTasksAction.id },
    { readonly id: typeof SpaceThreadOpenTasksAction.id },
    { readonly id: typeof SpaceThreadMentionTasksAction.id },
    { readonly id: typeof SpaceThreadThreadOpenedAction.id },
    { readonly id: typeof SpaceDocumentToggleAction.id },
    { readonly id: typeof ProviderConnectionAction.id },
    { readonly id: typeof ProviderSignInAction.id },
    { readonly id: typeof ConfigDraftApplyAction.id },
    { readonly id: typeof PluginSetupAction.id },
    { readonly id: typeof ComputerSetupChangeAction.id },
    { readonly id: typeof ComputerSetupPasswordAction.id },
    { readonly id: typeof DeviceDraftCodeAction.id },
    { readonly id: typeof AccountDraftAction.id },
    { readonly id: typeof NetworkDraftAction.id },
    { readonly id: typeof ChooseCreationFolderAction.id },
    { readonly id: typeof DictationTranscribeAction.id },
    { readonly id: typeof SpaceServedPortOpenAction.id },
    { readonly id: typeof SpaceServedPortResolveAction.id },
  ],
  SurfaceSemanticDescriptor<typeof SemanticObservationSchema>,
  readonly [
    SurfaceSyntheticFixtureDescriptor<typeof SpaceThreadTranscriptSchema>,
  ],
  readonly [typeof OuterSpaceThreadViewState]
> = Surface.define({
  id: OuterSpaceThreadSurfaceId,
  version: 1,
  input: OuterSpaceThreadSurfaceInputSchema,
  requiredCapabilities: [],
  actions: [
    { id: SpaceThreadSendAction.id },
    { id: SpaceThreadAskAnswerAction.id },
    { id: SpaceExecutionSettingsAction.id },
    { id: SpaceExecutionSettingsRefreshAction.id },
    { id: SpacePlaceAdministratorPasswordAction.id },
    { id: SpaceFolderDetachAction.id },
    { id: SpacePlaceTokenMakeAction.id },
    { id: SpacePlaceTokenRevokeAction.id },
    { id: SpaceJoinedPlaceReleaseAction.id },
    { id: SpaceInviteCreateAction.id },
    { id: SpaceInviteRevokeAction.id },
    { id: SpaceMemberUpdateAction.id },
    { id: SharedSpaceLeaveAction.id },
    { id: FolderAttachAction.id },
    { id: FolderMirrorInspectAction.id },
    { id: FolderMirrorBindAction.id },
    { id: FolderFileReadAction.id },
    { id: FolderFilesMutateAction.id },
    { id: FolderMirrorUnbindAction.id },
    { id: FolderMirrorUpdateAction.id },
    { id: FolderMirrorSyncAction.id },
    { id: FolderAuthoritySetAction.id },
    { id: RevealPathAction.id },
    { id: SpaceAppEnabledAction.id },
    { id: SpaceThreadSettingsUpdateAction.id },
    { id: SpaceThreadHistoryLoadAction.id },
    { id: SpaceThreadLoadAction.id },
    { id: SpaceThreadReactionAction.id },
    { id: SpaceThreadCallAction.id },
    { id: SpaceThreadTaskSettleAction.id },
    { id: SpaceThreadTaskCancelAction.id },
    { id: SpaceThreadTaskEndWaitAction.id },
    { id: SpaceThreadMoreTasksAction.id },
    { id: SpaceThreadOpenTasksAction.id },
    { id: SpaceThreadMentionTasksAction.id },
    { id: SpaceThreadThreadOpenedAction.id },
    { id: SpaceDocumentToggleAction.id },
    { id: ProviderConnectionAction.id },
    { id: ProviderSignInAction.id },
    { id: ConfigDraftApplyAction.id },
    { id: PluginSetupAction.id },
    { id: ComputerSetupChangeAction.id },
    { id: ComputerSetupPasswordAction.id },
    { id: DeviceDraftCodeAction.id },
    { id: AccountDraftAction.id },
    { id: NetworkDraftAction.id },
    { id: ChooseCreationFolderAction.id },
    { id: DictationTranscribeAction.id },
    { id: SpaceServedPortOpenAction.id },
    { id: SpaceServedPortResolveAction.id },
  ],
  semantics: { codec: SemanticObservationSchema },
  fixtures: [{ id: SpaceThreadFixtureId, data: SpaceThreadTranscriptSchema }],
  viewStates: [OuterSpaceThreadViewState],
})

export const OuterSpaceSettingsSurface: SurfaceDefinition<
  typeof OuterSpaceSettingsSurfaceInputSchema,
  readonly [],
  readonly [
    { readonly id: typeof FolderAccessAction.id },
    { readonly id: typeof SpaceExecutionSettingsAction.id },
    { readonly id: typeof SpaceExecutionSettingsRefreshAction.id },
    { readonly id: typeof SpacePlaceAdministratorPasswordAction.id },
    { readonly id: typeof SpaceThreadSettingsUpdateAction.id },
    { readonly id: typeof SpacePlaceTokenMakeAction.id },
    { readonly id: typeof SpacePlaceTokenRevokeAction.id },
    { readonly id: typeof SpaceJoinedPlaceReleaseAction.id },
    { readonly id: typeof SpaceInviteCreateAction.id },
    { readonly id: typeof SpaceInviteRevokeAction.id },
    { readonly id: typeof SpaceMemberUpdateAction.id },
    { readonly id: typeof SharedSpaceLeaveAction.id },
    { readonly id: typeof ProviderConnectionAction.id },
    { readonly id: typeof ProviderSignInAction.id },
    { readonly id: typeof SpacePluginChangeAction.id },
    { readonly id: typeof PluginAccountsAction.id },
  ],
  SurfaceSemanticDescriptor<typeof SemanticObservationSchema>,
  readonly [],
  readonly []
> = Surface.define({
  id: OuterSpaceSettingsSurfaceId,
  version: 1,
  input: OuterSpaceSettingsSurfaceInputSchema,
  requiredCapabilities: [],
  actions: [
    { id: FolderAccessAction.id },
    { id: SpaceExecutionSettingsAction.id },
    { id: SpaceExecutionSettingsRefreshAction.id },
    { id: SpacePlaceAdministratorPasswordAction.id },
    { id: SpaceThreadSettingsUpdateAction.id },
    { id: SpacePlaceTokenMakeAction.id },
    { id: SpacePlaceTokenRevokeAction.id },
    { id: SpaceJoinedPlaceReleaseAction.id },
    { id: SpaceInviteCreateAction.id },
    { id: SpaceInviteRevokeAction.id },
    { id: SpaceMemberUpdateAction.id },
    { id: SharedSpaceLeaveAction.id },
    { id: ProviderConnectionAction.id },
    { id: ProviderSignInAction.id },
    { id: SpacePluginChangeAction.id },
    { id: PluginAccountsAction.id },
  ],
  semantics: { codec: SemanticObservationSchema },
  fixtures: [],
  viewStates: [],
})

export const OuterAppearanceSettingsSurface = Surface.define({
  id: OuterAppearanceSettingsSurfaceId,
  version: 1,
  input: OuterAppearanceSettingsSurfaceInputSchema,
  requiredCapabilities: [],
  actions: [
    ...OuterAppearanceSettingsActions.map((action) => ({ id: action.id })),
    { id: SetupMainAction.id },
  ],
  semantics: { codec: OuterAppearanceSettingsSemanticObservationSchema },
  fixtures: [
    {
      id: "appearance-settings",
      data: OuterAppearanceSettingsFixtureDataSchema,
    },
  ],
  viewStates: [
    OuterAppearanceSettingsDraftViewState,
    OuterAppearanceSettingsPreviewViewState,
  ],
})

export const OuterAppSettingsSurface: SurfaceDefinition<
  typeof OuterAppSettingsSurfaceInputSchema,
  readonly [],
  readonly [
    { readonly id: typeof DictationSelectAction.id },
    { readonly id: typeof AppSettingsGeneralUpdateAction.id },
    { readonly id: typeof AppSettingsUpdatesRunAction.id },
    { readonly id: typeof AppSettingsResetDataAction.id },
    { readonly id: typeof AppSettingsSignOutAction.id },
    { readonly id: typeof ComputersPairingAction.id },
    { readonly id: typeof ComputerSetupChangeAction.id },
    { readonly id: typeof ComputerSetupPasswordAction.id },
    { readonly id: typeof ProviderConnectionAction.id },
    { readonly id: typeof ProviderSignInAction.id },
    { readonly id: typeof SetupProcessorsAction.id },
    { readonly id: typeof SetupSignInAction.id },
    { readonly id: typeof KeyboardShortcutsSetAction.id },
    { readonly id: typeof KeyboardShortcutsResetAction.id },
    { readonly id: typeof SignupPolicySetAction.id },
    { readonly id: typeof AccountInviteCreateAction.id },
    { readonly id: typeof MemberAccountChangeAction.id },
    { readonly id: typeof MemberAccountsRefreshAction.id },
    { readonly id: typeof ManagedOrganizationPolicyAction.id },
    { readonly id: typeof ManagedOrganizationGatewayAction.id },
    { readonly id: typeof VaultAction.id },
  ],
  SurfaceSemanticDescriptor<typeof SemanticObservationSchema>,
  readonly [SurfaceSyntheticFixtureDescriptor<typeof AppSettingsRecordSchema>],
  readonly []
> = Surface.define({
  id: OuterAppSettingsSurfaceId,
  version: 1,
  input: OuterAppSettingsSurfaceInputSchema,
  requiredCapabilities: [],
  actions: [
    { id: DictationSelectAction.id },
    { id: AppSettingsGeneralUpdateAction.id },
    { id: AppSettingsUpdatesRunAction.id },
    { id: AppSettingsResetDataAction.id },
    { id: AppSettingsSignOutAction.id },
    { id: ComputersPairingAction.id },
    { id: ComputerSetupChangeAction.id },
    { id: ComputerSetupPasswordAction.id },
    { id: ProviderConnectionAction.id },
    { id: ProviderSignInAction.id },
    { id: SetupProcessorsAction.id },
    { id: SetupSignInAction.id },
    { id: KeyboardShortcutsSetAction.id },
    { id: KeyboardShortcutsResetAction.id },
    { id: SignupPolicySetAction.id },
    { id: AccountInviteCreateAction.id },
    { id: MemberAccountChangeAction.id },
    { id: MemberAccountsRefreshAction.id },
    { id: ManagedOrganizationPolicyAction.id },
    { id: ManagedOrganizationGatewayAction.id },
    { id: VaultAction.id },
  ],
  semantics: { codec: SemanticObservationSchema },
  fixtures: [{ id: AppSettingsFixtureId, data: AppSettingsRecordSchema }],
  viewStates: [],
})

export const OuterPluginsSurface: SurfaceDefinition<
  typeof OuterPluginsSurfaceInputSchema,
  readonly [],
  readonly [
    { readonly id: typeof PluginInstallAction.id },
    { readonly id: typeof PluginUninstallAction.id },
    { readonly id: typeof PluginRollbackAction.id },
    { readonly id: typeof PluginSetupAction.id },
    { readonly id: typeof ComputerSetupChangeAction.id },
    { readonly id: typeof ComputerSetupPasswordAction.id },
    { readonly id: typeof PluginSettingsAction.id },
    { readonly id: typeof PluginFolderAction.id },
    { readonly id: typeof PluginSpaceEnabledAction.id },
    { readonly id: typeof PluginGrantPermissionsAction.id },
    { readonly id: typeof PluginUpdateAction.id },
    { readonly id: typeof PluginMarketplacesRefreshAction.id },
    { readonly id: typeof PluginMarketplaceAction.id },
    { readonly id: typeof PluginAccountsAction.id },
    { readonly id: typeof HostedSetupStartAction.id },
    { readonly id: typeof HostedComputerDestroyAction.id },
    { readonly id: typeof AppPlacePairAction.id },
    { readonly id: typeof AppPlaceAttachAction.id },
  ],
  SurfaceSemanticDescriptor<typeof SemanticObservationSchema>,
  readonly [SurfaceSyntheticFixtureDescriptor<typeof PluginsCatalogSchema>],
  readonly []
> = Surface.define({
  id: OuterPluginsSurfaceId,
  version: 1,
  input: OuterPluginsSurfaceInputSchema,
  requiredCapabilities: [],
  actions: [
    { id: PluginInstallAction.id },
    { id: PluginUninstallAction.id },
    { id: PluginRollbackAction.id },
    { id: PluginSetupAction.id },
    { id: ComputerSetupChangeAction.id },
    { id: ComputerSetupPasswordAction.id },
    { id: PluginSettingsAction.id },
    { id: PluginFolderAction.id },
    { id: PluginSpaceEnabledAction.id },
    { id: PluginGrantPermissionsAction.id },
    { id: PluginUpdateAction.id },
    { id: PluginMarketplacesRefreshAction.id },
    { id: PluginMarketplaceAction.id },
    { id: PluginAccountsAction.id },
    { id: HostedSetupStartAction.id },
    { id: HostedComputerDestroyAction.id },
    { id: AppPlacePairAction.id },
    { id: AppPlaceAttachAction.id },
  ],
  semantics: { codec: SemanticObservationSchema },
  fixtures: [{ id: PluginsFixtureId, data: PluginsCatalogSchema }],
  viewStates: [],
})

export const OuterComputersSurface: SurfaceDefinition<
  typeof OuterComputersSurfaceInputSchema,
  readonly [],
  readonly [
    { readonly id: typeof ComputerUpdateAction.id },
    { readonly id: typeof ComputersSchedulingUpdateAction.id },
    { readonly id: typeof ComputersPairingAction.id },
    { readonly id: typeof ComputerSetupChangeAction.id },
    { readonly id: typeof ComputerSetupPasswordAction.id },
    { readonly id: typeof DevicePairingMakeAction.id },
    { readonly id: typeof ComputerStorageRefreshAction.id },
    { readonly id: typeof NetworkOptionChangeAction.id },
    { readonly id: typeof AppSettingsCommandLineAction.id },
    { readonly id: typeof AppSettingsUpdatesRunAction.id },
  ],
  SurfaceSemanticDescriptor<typeof SemanticObservationSchema>,
  readonly [SurfaceSyntheticFixtureDescriptor<typeof ComputersRecordSchema>],
  readonly []
> = Surface.define({
  id: OuterComputersSurfaceId,
  version: 1,
  input: OuterComputersSurfaceInputSchema,
  requiredCapabilities: [],
  actions: [
    { id: ComputerUpdateAction.id },
    { id: ComputersSchedulingUpdateAction.id },
    { id: ComputersPairingAction.id },
    { id: ComputerSetupChangeAction.id },
    { id: ComputerSetupPasswordAction.id },
    { id: DevicePairingMakeAction.id },
    { id: ComputerStorageRefreshAction.id },
    { id: NetworkOptionChangeAction.id },
    { id: AppSettingsCommandLineAction.id },
    { id: AppSettingsUpdatesRunAction.id },
  ],
  semantics: { codec: SemanticObservationSchema },
  fixtures: [{ id: ComputersFixtureId, data: ComputersRecordSchema }],
  viewStates: [],
})

function SessionBotIdentity(props: { readonly children: ReactNode }) {
  const spaceCatalog = useOuterClientSessionSpaceCatalog()
  return (
    <OuterBotIdentityContext
      value={spaceCatalog.find((item) => item.id === "outer")}
    >
      {props.children}
    </OuterBotIdentityContext>
  )
}

const makeOuterClientSurfaceCatalogWithWrapper = (
  rootViewNavigation: OuterRootViewNavigationCatalog,
  appearance: OuterClientApplicationAppearanceBinding,
  wrap: (children: ReactNode) => ReactNode,
  onReady?: () => void,
  conversationPreview = false,
  onboardingAccountHistory?: OnboardingAccountHistory,
  onboardingContinuation?: OnboardingContinuation,
): SurfaceCatalogContract => {
  const appearanceView = (children: ReactNode) => (
    <>
      {wrap(
        <OuterClientApplicationAppearanceView appearance={appearance}>
          {children}
        </OuterClientApplicationAppearanceView>,
      )}
    </>
  )
  const rootRegistration = SurfaceRenderer.register({
    definition: OuterClientRootSurface,
    key: { renderer: "react-dom", id: OuterClientRootSurfaceId },
    // The root Surface is admitted before its residence enters the document
    // and stays admitted while the bootstrap tree re-hosts it, so detached
    // residence is a real state for it rather than a leak.
    detachedResidence: "retention-allowed",
    executable: (binding) =>
      appearanceView(
        <OuterRootViewNavigationProvider catalog={rootViewNavigation}>
          <OuterSetupGate
            onSettled={onReady}
            conversationPreview={conversationPreview}
            onboardingAccountHistory={onboardingAccountHistory}
            onboardingContinuation={onboardingContinuation}
          >
            <OuterCommandPaletteSurface input={binding.input} />
          </OuterSetupGate>
        </OuterRootViewNavigationProvider>,
      ),
  })
  const shellRegistration = SurfaceRenderer.register({
    definition: OuterClientShellSurface,
    key: { renderer: "react-dom", id: "outer.client-shell" },
    detachedResidence: "release-required",
    executable: () => appearanceView(<ClientRouteCatalogShell />),
  })
  const spaceThreadRegistration = SurfaceRenderer.register({
    definition: OuterSpaceThreadSurface,
    key: { renderer: "react-dom", id: OuterSpaceThreadSurfaceId },
    detachedResidence: "release-required",
    executable: (binding) =>
      appearanceView(
        <OuterRootViewNavigationProvider catalog={rootViewNavigation}>
          <OuterSpaceThread input={binding.input} />
        </OuterRootViewNavigationProvider>,
      ),
  })
  const spaceSettingsRegistration = SurfaceRenderer.register({
    definition: OuterSpaceSettingsSurface,
    key: { renderer: "react-dom", id: OuterSpaceSettingsSurfaceId },
    detachedResidence: "release-required",
    executable: (binding) =>
      appearanceView(
        <OuterRootViewNavigationProvider catalog={rootViewNavigation}>
          <OuterSpaceSettings input={binding.input} />
        </OuterRootViewNavigationProvider>,
      ),
  })
  const appSettingsRegistration = SurfaceRenderer.register({
    definition: OuterAppSettingsSurface,
    key: { renderer: "react-dom", id: OuterAppSettingsSurfaceId },
    detachedResidence: "release-required",
    executable: (binding) =>
      appearanceView(
        <OuterRootViewNavigationProvider catalog={rootViewNavigation}>
          <OuterAppSettings input={binding.input} />
        </OuterRootViewNavigationProvider>,
      ),
  })
  const pluginsRegistration = SurfaceRenderer.register({
    definition: OuterPluginsSurface,
    key: { renderer: "react-dom", id: OuterPluginsSurfaceId },
    detachedResidence: "release-required",
    executable: (binding) =>
      appearanceView(
        <OuterRootViewNavigationProvider catalog={rootViewNavigation}>
          <OuterPlugins input={binding.input} />
        </OuterRootViewNavigationProvider>,
      ),
  })
  const computersRegistration = SurfaceRenderer.register({
    definition: OuterComputersSurface,
    key: { renderer: "react-dom", id: OuterComputersSurfaceId },
    detachedResidence: "release-required",
    executable: (binding) =>
      appearanceView(
        <OuterRootViewNavigationProvider catalog={rootViewNavigation}>
          <OuterComputers input={binding.input} />
        </OuterRootViewNavigationProvider>,
      ),
  })
  const appearanceSettingsRegistration = SurfaceRenderer.register({
    definition: OuterAppearanceSettingsSurface,
    key: { renderer: "react-dom", id: OuterAppearanceSettingsSurfaceId },
    detachedResidence: "release-required",
    executable: (binding) =>
      appearanceView(<OuterAppearanceSettings input={binding.input} />),
  })

  return SurfaceCatalog.make({
    definitions: [
      OuterClientRootSurface,
      OuterClientShellSurface,
      OuterSpaceThreadSurface,
      OuterSpaceSettingsSurface,
      OuterAppSettingsSurface,
      OuterPluginsSurface,
      OuterComputersSurface,
      OuterAppearanceSettingsSurface,
    ],
    registrations: [
      rootRegistration,
      shellRegistration,
      spaceThreadRegistration,
      spaceSettingsRegistration,
      appSettingsRegistration,
      pluginsRegistration,
      computersRegistration,
      appearanceSettingsRegistration,
    ],
  })
}

export const makeOuterClientSurfaceCatalog: (
  rootViewNavigation: OuterRootViewNavigationCatalog,
  appearance: OuterClientApplicationAppearanceBinding,
) => SurfaceCatalogContract = (rootViewNavigation, appearance) =>
  makeOuterClientSurfaceCatalogWithWrapper(
    rootViewNavigation,
    appearance,
    (children) => children,
  )

export const makeOuterClientApplicationSurfaceCatalog: (
  rootViewNavigation: OuterRootViewNavigationCatalog,
  appearance: OuterClientApplicationAppearanceBinding,
  presentationCellHost: OuterClientPresentationCellHost,
  uiDocumentHost: OuterClientUiDocumentHost,
  routePresentation?: OuterClientRoutePresentation,
  routeProjection?: Projection<typeof OuterClientRouteStateSchema>,
  sessionCatalog?: OuterClientSessionCatalogStore,
  onReady?: () => void,
  conversationPreview?: boolean,
  onboardingAccountHistory?: OnboardingAccountHistory,
  onboardingContinuation?: OnboardingContinuation,
  gatewayOrigin?: string,
) => SurfaceCatalogContract = (
  rootViewNavigation,
  appearance,
  presentationCellHost,
  uiDocumentHost,
  routePresentation,
  routeProjection,
  sessionCatalog = makeOuterClientSessionCatalogStore(),
  onReady,
  conversationPreview = false,
  onboardingAccountHistory,
  onboardingContinuation,
  gatewayOrigin,
) => {
  const withRoute = (children: ReactNode) =>
    routeProjection === undefined ? (
      children
    ) : (
      <OuterClientRouteProjectionProvider projection={routeProjection}>
        {children}
      </OuterClientRouteProjectionProvider>
    )
  return makeOuterClientSurfaceCatalogWithWrapper(
    rootViewNavigation,
    appearance,
    (children) => (
      <PluginImageOriginProvider origin={gatewayOrigin}>
        <OuterClientCommandShortcutsProvider catalog={sessionCatalog}>
          <SessionBotIdentity>
            <OuterClientPresentationCellHostProvider
              host={presentationCellHost}
            >
              <OuterClientUiDocumentHostProvider host={uiDocumentHost}>
                {routePresentation === undefined ? (
                  withRoute(children)
                ) : (
                  <OuterClientRoutePresentationProvider
                    presentation={routePresentation}
                  >
                    {withRoute(children)}
                  </OuterClientRoutePresentationProvider>
                )}
              </OuterClientUiDocumentHostProvider>
            </OuterClientPresentationCellHostProvider>
          </SessionBotIdentity>
        </OuterClientCommandShortcutsProvider>
      </PluginImageOriginProvider>
    ),
    onReady,
    conversationPreview,
    onboardingAccountHistory,
    onboardingContinuation,
  )
}
