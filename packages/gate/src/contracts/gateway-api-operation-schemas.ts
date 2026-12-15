import {
  VolumeResultSchema,
  VolumeListSchema,
} from "@outer/gate/contracts/volume"
import { CommittedFolderFilesResultSchema } from "@outer/gate/contracts/committed-folder-files"
import {
  BoundFolderContentSchema,
  SpaceResourceViewSchema,
  SpaceTemplateSchema,
  SpaceResourcePlanSchema,
} from "@outer/gate/contracts/space-resources"
import { GATEWAY_API_WORKSPACE_BODY_RESPONSE_COMPONENTS } from "@outer/gate/contracts/gateway-api-workspace-schemas"
import {
  ComputerSetupChangeInputSchema,
  ComputerSetupOverviewSchema,
  ComputerSetupPasswordInputSchema,
  ComputerStorageReportSchema,
} from "@outer/gate/contracts/computer-setup"
import {
  AccountInviteCreateInputSchema,
  AccountInviteCreatedSchema,
} from "@outer/gate/contracts/account-invite"
import {
  AppAgentsSnapshotSchema,
  AppFoldersSnapshotSchema,
  AppSpaceFoldersSnapshotSchema,
  AppFolderCommandResultSchema,
  AppComputerCommandResultSchema,
} from "@outer/gate/contracts/app-management"
import { ComputerPairingOverviewSchema } from "@outer/gate/contracts/computer-pairing"
import { ConfigDraftSubmittedSchema } from "@outer/gate/contracts/config-draft"
import {
  NetworkOptionChangeSchema,
  NetworkOptionsViewSchema,
} from "@outer/gate/contracts/network-option"
import {
  TaskInspectionSchema,
  TaskInspectionHistorySchema,
  TaskInspectionEntrySchema,
  TaskInspectionArtifactSchema,
  TaskInspectionFrameSchema,
} from "@outer/gate/contracts/task-inspection"
import {
  TaskWebhookDetailsSchema,
  TaskWebhookConnectionSchema,
  TaskWebhookTestResultSchema,
} from "@outer/gate/contracts/task-trigger"
import { TaskWhenBusySchema } from "@outer/gate/contracts/task-intake"
import {
  CallMediaAnswerSchema,
  CallMediaOfferSchema,
} from "@outer/gate/contracts/call-media"
import {
  SpaceMemberAddInputSchema,
  SpaceMemberSchema,
  SpacePermissionsSchema,
} from "@outer/gate/contracts/space-permissions"
import {
  JoinedSharedSpaceJoinInputSchema,
  JoinedSharedSpaceSchema,
  SharedSpaceAccountsResponseSchema,
  SharedSpaceInviteCreateInputSchema,
  SharedSpaceInviteCreatedSchema,
  SharedSpaceMemberSchema,
  SharedSpaceMemberUpdateInputSchema,
  SharedSpaceSharingOverviewSchema,
} from "@outer/gate/contracts/shared-spaces"
import { VmSetupStatusSchema } from "@outer/gate/contracts/vm-setup"
import { SpacePlaceRunningSchema } from "@outer/gate/contracts/computer-setup"
import {
  JoinedPlaceListSchema,
  JoinedPlaceReleaseInputSchema,
  JoinedPlaceViewSchema,
  JoinTokenCreatedSchema,
  JoinTokenCreateInputSchema,
  JoinTokenListSchema,
  JoinTokenViewSchema,
} from "@outer/gate/contracts/joined-place"
import { FolderUploadAnswerSchema } from "@outer/gate/contracts/folder-upload"
import { ContractRevisionSchema } from "@outer/gate/contracts/contract-rule"
import {
  SpaceExecutionSetupResponseSchema,
  PlaceAdministratorPasswordSchema,
  SpaceMessageActionOperationSchema,
} from "@outer/gate/contracts/space-messages"
import { gatewayApiComponentBindings } from "@outer/gate/contracts/gateway-api-schema-bindings"
import {
  DevicePairingCreatedSchema,
  DevicePairingCreateInputSchema,
  DevicePairingStateSchema,
} from "@outer/gate/contracts/device-pairing"
export { gatewayApiComponentBindings } from "@outer/gate/contracts/gateway-api-schema-bindings"
import {
  GATEWAY_API_APP_INPUT_SCHEMAS,
  GATEWAY_API_APP_DATA_RESPONSE_SCHEMAS,
} from "@outer/gate/contracts/gateway-api-app-operation-schemas"
import {
  SpaceModuleMutationsInputSchema,
  SpaceModuleMutationResultSchema,
  SpaceMcpTaskServerInputSchema,
  SpaceMcpTaskServerResultSchema,
  SpaceMcpTaskServersResultSchema,
  SpaceMcpTaskCapabilitiesResultSchema,
  SpaceCompositionResultSchema,
} from "@outer/gate/contracts/spaces"
import {
  UserPluginAccountsChangeInputSchema,
  UserPluginAccountsChangeResultSchema,
  SpacePluginsSchema,
  UserPluginPairInputSchema,
  UserPluginPairResultSchema,
  UserPluginSettingsInputSchema,
  UserPluginSettingsResultSchema,
  UserPluginSetupStartInputSchema,
  UserPluginSetupStartResultSchema,
  UserPluginsResultSchema,
} from "@outer/gate/contracts/user-plugins"
import { Schema } from "effect"
import { PluginFoldersSnapshotSchema } from "@outer/gate/contracts/plugin-folders"
import {
  AppComposerQueryResultSchema,
  AppConnectionResultSchema,
  AppCurrentUserResultSchema,
  AppIngestEventInputSchema,
  AppIngestEventResultSchema,
  AppRevokeCurrentConnectionResultSchema,
  AppSpaceMakeBodySchema,
  AppSpaceMakeResultSchema,
  AppSpaceRulesUpdateBodySchema,
  AppSpaceRulesUpdateResultSchema,
  AppUserConnectionRevokedResultSchema,
  AppUserConnectionsListResultSchema,
  AppEvidenceInspectionResultSchema,
  AppEvidencePageResultSchema,
  AppIntakeResultSchema,
  AppPublicPairingCreateInputSchema,
  AppPublicPairingCreateResultSchema,
  AppUploadCancelResultSchema,
  AppUploadReferenceSchema,
  AppUploadStatusSchema,
  AppTaskResultSchema,
} from "@outer/gate/contracts/apps"
import {
  GatewayJsonObjectSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import { ComposerQueryResultSchema } from "@outer/gate/contracts/composer"
import {
  DictationSelectionSchema,
  DictationServiceSelectionInputSchema,
} from "@outer/gate/contracts/dictation-transcription"
import { ImageSelectionSchema } from "@outer/gate/contracts/images"
import { EvidenceRecordSchema } from "@outer/gate/contracts/evidence"
import { FleetSessionExchangeResponseSchema } from "@outer/gate/contracts/fleet-session-exchange"
import { TurnOutcomeSchema } from "@outer/gate/contracts/turn-intake"
import { PersonalRootTreeProjectionSchema } from "@outer/gate/contracts/space-refs"
import {
  SpaceThreadAskAnswerRequestSchema,
  SpaceThreadAskAnswerSchema,
  SpaceThreadConfigDraftSubmitRequestSchema,
  SpaceThreadSnapshotRequestSchema,
  SpaceThreadSnapshotSchema,
  SpaceThreadStartedRunsRequestSchema,
  SpaceThreadStartedRunsSchema,
} from "@outer/gate/contracts/space-thread"
import {
  GatewayRuntimeStatusResultSchema,
  RuntimeLeaseRequestSchema,
  RuntimeLeaseResponseSchema,
} from "@outer/gate/contracts/runtime"
import {
  ProductPluginLifecycleMutationResultSchema,
  ProductPluginLifecycleSnapshotSchema,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import {
  FolderAuthoritySetResultSchema,
  FolderFilesListResultSchema,
  FolderFilesMutateResultSchema,
  FolderMirrorBindResultSchema,
  FolderMirrorInspectResultSchema,
  FolderMirrorsListResultSchema,
  FolderMirrorSyncResultSchema,
  FolderMirrorUnbindResultSchema,
  FolderMirrorUpdateResultSchema,
  IssueFolderFetchGrantResultSchema,
  SpaceFolderKindListResultSchema,
  SpaceFolderListResultSchema,
  SpaceFolderMentionLookupResultSchema,
  SpaceFolderReceiptListResultSchema,
  SpaceFolderRestrictionSchema,
  SpaceFolderSchema,
  SpaceFolderSharingSchema,
  SpaceFolderVersionSchema,
  TaskFolderBindingSetSchema,
} from "@outer/gate/contracts/space-folders"
import {
  SpaceCapabilitiesResultSchema,
  SpaceContributionBindingInputSchema,
  SpaceCreateInputSchema,
  SpaceListResultSchema,
  SpaceModelCatalogResultSchema,
  SpaceSummarySchema,
  SpaceUpdateInputSchema,
} from "@outer/gate/contracts/spaces"
import { TaskAuthorizationPageSchema } from "@outer/gate/contracts/task-authorizations"
import {
  TaskCommandSnapshotSchema,
  TaskSnapshotSchema,
} from "@outer/gate/contracts/task-commands"
import { TaskGoalRevisionSchema } from "@outer/gate/contracts/root-goal"
import { TaskInterruptionPageSchema } from "@outer/gate/contracts/task-interruptions"
import {
  AuthBootstrapAdminInputSchema,
  AuthLoginInputSchema,
  AuthSignupInputSchema,
  GatewayAccessTokenCreateResultSchema,
  GatewayAccessTokenRevokeResultSchema,
  GatewayAccessTokensResultSchema,
  GatewayLoginResultSchema,
  GatewayProviderAuthApiKeyInputSchema,
  GatewayProviderAuthTokenInputSchema,
  GatewayProviderAuthListResultSchema,
  GatewayProviderAuthOAuthCallbackInputSchema,
  GatewayProviderAuthOAuthCancelInputSchema,
  GatewayProviderAuthStepResultSchema,
  GatewayProviderAuthUpdateResultSchema,
  GatewayRevokeTokenResultSchema,
  GatewaySelfSignupResultSchema,
  GatewaySetupStatusSchema,
  GatewayUserDeleteResultSchema,
  GatewayUserPasswordResultSchema,
  GatewayUserResponseDataSchema,
  GatewayUsersResultSchema,
  PasswordSetInputSchema,
  SelfSignupUpdateInputSchema,
  TokenRefreshOutputSchema,
  UserAccessTokenCreateInputSchema,
  UserCreateInputSchema,
} from "@outer/gate/contracts/users-auth"
import {
  AttemptTaskSchema,
  TaskAddressRefSchema,
} from "@outer/gate/contracts/task-refs"
import { TaskIdleCompactionSchema } from "@outer/gate/contracts/task-idle-compaction"
import {
  TaskMessageFileContentSchema,
  TaskMessageFileDiffPartSchema,
  TaskMessageFileDiffSchema,
  TaskMessageFilePlaybackSchema,
} from "@outer/gate/contracts/task-files"
import {
  SpaceDocumentAssetContentSchema,
  SpaceDocumentsSchema,
  SpacePluginViewPageSchema,
  SpacePluginViewSchema,
  SpacePluginViewsSchema,
  SpaceInstructionsSchema,
} from "@outer/gate/contracts/space-rules"
import {
  DeferredTaskSummarySchema,
  TaskArtifactListingSchema,
  TaskExportBundleSchema,
  PersonTaskListItemSchema,
  PersonTaskViewSchema,
  TaskSummarySchema,
} from "@outer/gate/contracts/task"

export const GatewayEnabledMutationInputSchema = Schema.Struct({
  enabled: Schema.Boolean,
})

export function gatewayApiDataEnvelope<Data extends Schema.Top>(data: Data) {
  return Schema.Struct({ ok: Schema.Literal(true), data })
}

const LooseDataEnvelopeSchema = gatewayApiDataEnvelope(GatewayJsonObjectSchema)

export const GatewayUserSpaceContributionUpdateInputSchema = Schema.Struct({
  enabled: SpaceContributionBindingInputSchema.fields.enabled,
  refreshRuntime: SpaceContributionBindingInputSchema.fields.refreshRuntime,
  settings: SpaceContributionBindingInputSchema.fields.settings,
})
export type GatewayUserSpaceContributionUpdateInput = Schema.Schema.Type<
  typeof GatewayUserSpaceContributionUpdateInputSchema
>

export const GatewayTaskCommandResponseSchema = Schema.Struct({
  rootId: Schema.String,
  rootRef: Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: Schema.String,
  }),
  taskTree: TaskSnapshotSchema,
  taskId: Schema.optional(Schema.String),
  task: Schema.optional(PersonTaskViewSchema),
})
export type GatewayTaskCommandResponse = Schema.Schema.Type<
  typeof GatewayTaskCommandResponseSchema
>

export const GatewayTaskGoalHistoryResponseSchema = Schema.Struct({
  rootId: Schema.String,
  taskId: Schema.String,
  goal: Schema.NullOr(TaskGoalRevisionSchema),
  revisions: Schema.Array(TaskGoalRevisionSchema),
})

export const GatewayTaskResponseSchema = Schema.Struct({
  taskId: Schema.String,
  taskRef: TaskAddressRefSchema,
  address: Schema.optional(Schema.String),
  task: PersonTaskViewSchema,
})
export type GatewayTaskResponse = Schema.Schema.Type<
  typeof GatewayTaskResponseSchema
>

export const GatewayTaskListResponseSchema = Schema.Struct({
  task: Schema.Array(PersonTaskListItemSchema),
  deferred: Schema.optional(Schema.Array(DeferredTaskSummarySchema)),
})

export const GatewayTaskSummaryListResponseSchema = Schema.Struct({
  task: Schema.Array(TaskSummarySchema),
  deferred: Schema.optional(Schema.Array(DeferredTaskSummarySchema)),
})

export const GatewayTaskExportResponseSchema = Schema.Struct({
  bundle: TaskExportBundleSchema,
})

export const GatewayEvidenceBundleResponseSchema = Schema.Struct({
  evidence: Schema.Array(EvidenceRecordSchema),
  artifacts: Schema.Array(TaskArtifactListingSchema),
})

export const GatewayTurnResponseSchema = Schema.Struct({
  outcome: TurnOutcomeSchema,
})

export const TaskTurnRequestSchema = Schema.Struct({
  text: GatewayNonEmptyStringSchema,
  key: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "Optional name for this turn: sending the same key again returns the turn already recorded.",
  }),
  clientMessageId: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "Optional client-assigned message identifier stored on the submitted turn so clients can reconcile optimistic sends.",
  }),
  whenBusy: Schema.optional(TaskWhenBusySchema),
  reopen: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "Reopen the Task's resolved thread with this turn: a new Task continues it in the same thread, carrying its conversation, harness, model, computer and targeted Folders, and takes the person's later turns. The finished Task stays settled. One continuation is open at a time; a repeated key returns the continuation it started.",
  }),
}).annotate({
  identifier: "TaskTurnRequest",
  description:
    "A person's turn in a Task's thread: it steers the thread's open Task while it runs and resumes it when it is stopped or waiting. A turn in a resolved thread is refused as thread_resolved unless it reopens the thread.",
})

export const TaskControlRequestSchema = Schema.Struct({
  reason: Schema.optional(GatewayNonEmptyStringSchema),
  key: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "Optional name for this command: sending the same key again returns the command already recorded.",
  }),
}).annotate({
  identifier: "TaskControlRequest",
  description: "A person's stop or cancel of a Task, with its reason.",
})

export const TaskEndWaitRequestSchema = Schema.Struct({
  triggerKey: GatewayNonEmptyStringSchema.annotate({
    description: "The key of the trigger the Task stops waiting on.",
  }),
}).annotate({
  identifier: "TaskEndWaitRequest",
  description:
    "A person's removal of one trigger a Task waits on, named by its key.",
})

export const GatewayTaskCreateResponseSchema = Schema.Struct({
  created: Schema.Array(
    Schema.Struct({
      key: GatewayNonEmptyStringSchema,
      taskId: GatewayNonEmptyStringSchema,
      rootId: GatewayNonEmptyStringSchema,
    }),
  ),
})

export const GatewayUserSpaceResponseDataSchema = Schema.Struct({
  space: Schema.NullOr(SpaceSummarySchema),
})

export const GatewayVersionResponseSchema = Schema.Struct({
  version: GatewayNonEmptyStringSchema,
  contractRevision: ContractRevisionSchema,
  substrateEpoch: Schema.NullOr(
    Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  ),
})
export type GatewayVersionResponse = Schema.Schema.Type<
  typeof GatewayVersionResponseSchema
>

const GatewayOffsiteBackupHealthSchema = Schema.Union([
  Schema.Struct({
    configured: Schema.Literal(false),
    status: Schema.Literal("disabled"),
    lastSuccessfulAt: Schema.Null,
  }),
  Schema.Struct({
    configured: Schema.Literal(true),
    status: Schema.Literals(["current", "needs_attention"]),
    reason: Schema.optional(Schema.String),
    endpoint: Schema.optional(Schema.String),
    bucket: Schema.optional(Schema.String),
    prefix: Schema.optional(Schema.String),
    lastSuccessfulAt: Schema.NullOr(Schema.String),
    lastSuccessfulSnapshotId: Schema.optional(Schema.String),
    lastFailureAt: Schema.optional(Schema.String),
    lastFailureMessage: Schema.optional(Schema.String),
  }),
])

export const GatewayHealthResponseSchema = Schema.Struct({
  ...GatewayVersionResponseSchema.fields,
  uptimeSeconds: Schema.Number,
  ready: Schema.Boolean,
  backup: Schema.Struct({ offsite: GatewayOffsiteBackupHealthSchema }),
  readyReason: Schema.optional(Schema.String),
})

export const GatewayReadyResultSchema = Schema.Struct({
  status: Schema.Literal("ready"),
  substrateEpoch: Schema.Number,
})

export const GATEWAY_API_NAMED_INPUT_COMPONENT_SCHEMAS =
  gatewayApiComponentBindings({
    ...GATEWAY_API_APP_INPUT_SCHEMAS,
    GatewayUserSpaceMcpServerUpdateInput: SpaceMcpTaskServerInputSchema,
    GatewayUserSpaceModuleMutationsInput: SpaceModuleMutationsInputSchema,
    GatewaySpaceExecutionSettingsInput: SpaceMessageActionOperationSchema,
    GatewaySpacePlaceAdministratorInput: PlaceAdministratorPasswordSchema,
    GatewayUserSpaceSkillUpdateInput: GatewayEnabledMutationInputSchema,

    AppEventBody: AppIngestEventInputSchema,
    RuntimeLeaseRequest: RuntimeLeaseRequestSchema,
    AppSpaceMakeBody: AppSpaceMakeBodySchema,
    AppSpaceRulesUpdateBody: AppSpaceRulesUpdateBodySchema,
    GatewayAuthLoginInput: AuthLoginInputSchema,
    GatewaySelfSignupSetInput: SelfSignupUpdateInputSchema,
    GatewayAccountInviteCreateInput: AccountInviteCreateInputSchema,
    GatewayAuthBootstrapAdminInput: AuthBootstrapAdminInputSchema,
    GatewayAuthSignupInput: AuthSignupInputSchema,
    GatewayUserPasswordSetInput: PasswordSetInputSchema,
    GatewayUserAccessTokenCreateInput: UserAccessTokenCreateInputSchema,
    GatewayUserCreateInput: UserCreateInputSchema,
    DevicePairingCreateBody: DevicePairingCreateInputSchema,
    GatewayJoinTokenCreateInput: JoinTokenCreateInputSchema,
    GatewayJoinedPlaceReleaseInput: JoinedPlaceReleaseInputSchema,
    GatewayUserSelfPasswordSetInput: PasswordSetInputSchema,
    GatewayProviderAuthApiKeyInput: GatewayProviderAuthApiKeyInputSchema,
    GatewayProviderAuthTokenInput: GatewayProviderAuthTokenInputSchema,
    GatewayProviderAuthOAuthCallbackInput:
      GatewayProviderAuthOAuthCallbackInputSchema,
    GatewayProviderAuthOAuthCancelInput:
      GatewayProviderAuthOAuthCancelInputSchema,
    GatewayDictationServiceSelectionInput: DictationServiceSelectionInputSchema,
    GatewayUserPluginPairInput: UserPluginPairInputSchema,
    GatewayUserPluginSettingsInput: UserPluginSettingsInputSchema,
    GatewayUserPluginSetupStartInput: UserPluginSetupStartInputSchema,
    GatewayComputerSetupChangeInput: ComputerSetupChangeInputSchema,
    GatewayComputerSetupPasswordInput: ComputerSetupPasswordInputSchema,
    GatewayNetworkOptionChangeInput: NetworkOptionChangeSchema,
    GatewayUserPluginAccountsChangeInput: UserPluginAccountsChangeInputSchema,
    CallMediaOffer: CallMediaOfferSchema,
    GatewayRuntimeLeaseRequest: RuntimeLeaseRequestSchema,

    GatewayUserSpaceContributionUpdateInput:
      GatewayUserSpaceContributionUpdateInputSchema,
    GatewayUserSpaceCreateInput: SpaceCreateInputSchema,
    GatewayUserSpaceUpdateInput: SpaceUpdateInputSchema,
    GatewaySpaceMemberAddInput: SpaceMemberAddInputSchema,
    GatewaySharedSpaceInviteCreateInput: SharedSpaceInviteCreateInputSchema,
    GatewaySharedSpaceMemberUpdateInput: SharedSpaceMemberUpdateInputSchema,
    GatewayJoinedSharedSpaceJoinInput: JoinedSharedSpaceJoinInputSchema,
    SpaceThreadSnapshotInput: SpaceThreadSnapshotRequestSchema,
    SpaceThreadStartedRunsInput: SpaceThreadStartedRunsRequestSchema,
    SpaceThreadAskAnswerInput: SpaceThreadAskAnswerRequestSchema,
    SpaceThreadConfigDraftSubmitInput:
      SpaceThreadConfigDraftSubmitRequestSchema,
    AppPairCreateBody: AppPublicPairingCreateInputSchema,
  })

export const GATEWAY_API_BODY_RESPONSE_COMPONENT_SCHEMAS =
  gatewayApiComponentBindings({
    GatewayHealthResponse: GatewayHealthResponseSchema,
    TaskInspection: TaskInspectionSchema,
    TaskInspectionHistory: TaskInspectionHistorySchema,
    TaskInspectionEntry: TaskInspectionEntrySchema,
    TaskInspectionArtifact: TaskInspectionArtifactSchema,
  })

export const GATEWAY_API_BODY_RESPONSE_COMPONENTS: ReadonlySet<string> =
  new Set([
    ...Object.keys(GATEWAY_API_BODY_RESPONSE_COMPONENT_SCHEMAS),
    ...GATEWAY_API_WORKSPACE_BODY_RESPONSE_COMPONENTS,
  ])

export const GATEWAY_API_STREAMED_EVENT_SCHEMAS = {
  "task.inspection.watch": TaskInspectionFrameSchema,
} satisfies Readonly<Record<string, Schema.Top>>

export const GATEWAY_API_DATA_RESPONSE_COMPONENT_SCHEMAS =
  gatewayApiComponentBindings({
    ...GATEWAY_API_APP_DATA_RESPONSE_SCHEMAS,
    GatewayTaskCommandResponse: GatewayTaskCommandResponseSchema,
    GatewayTaskGoalHistoryResponse: GatewayTaskGoalHistoryResponseSchema,
    TaskWebhookDetails: TaskWebhookDetailsSchema,
    TaskWebhookConnection: TaskWebhookConnectionSchema,
    TaskWebhookTestResult: TaskWebhookTestResultSchema,
    TaskIdleCompaction: TaskIdleCompactionSchema,
    GatewayTaskResponse: GatewayTaskResponseSchema,
    GatewayTaskListResponse: GatewayTaskListResponseSchema,
    GatewayTaskSummaryListResponse: GatewayTaskSummaryListResponseSchema,
    GatewayTaskExportResponse: GatewayTaskExportResponseSchema,
    GatewayEvidenceBundleResponse: GatewayEvidenceBundleResponseSchema,
    GatewayTurnResponse: GatewayTurnResponseSchema,
    GatewayTaskCreateResponse: GatewayTaskCreateResponseSchema,
  })

export const GatewayServiceSearchResponseSchema = LooseDataEnvelopeSchema
export const GatewayServiceInspectResponseSchema = LooseDataEnvelopeSchema
export const GatewayKeybindingsResponseSchema = LooseDataEnvelopeSchema
export const GatewayTranscriptionResponseSchema = LooseDataEnvelopeSchema
export const GatewayUserSpaceProviderRuntimeStatusResponseSchema =
  LooseDataEnvelopeSchema
export const GatewayUserSpaceContributionsResponseSchema =
  LooseDataEnvelopeSchema
export const GatewayUserSpaceContributionResponseSchema =
  LooseDataEnvelopeSchema
export const GatewayFleetSessionExchangeResponseSchema = gatewayApiDataEnvelope(
  FleetSessionExchangeResponseSchema,
)

export const GATEWAY_API_ENVELOPE_RESPONSE_COMPONENT_SCHEMAS =
  gatewayApiComponentBindings({
    GatewayUserPluginsListResponse: gatewayApiDataEnvelope(
      UserPluginsResultSchema,
    ),
    GatewayUserPluginPairResponse: gatewayApiDataEnvelope(
      UserPluginPairResultSchema,
    ),
    GatewayUserPluginSetupStartResponse: gatewayApiDataEnvelope(
      UserPluginSetupStartResultSchema,
    ),
    GatewayComputerSetupOverviewResponse: gatewayApiDataEnvelope(
      ComputerSetupOverviewSchema,
    ),
    GatewayComputerStorageReportResponse: gatewayApiDataEnvelope(
      ComputerStorageReportSchema,
    ),
    GatewayNetworkOptionsViewResponse: gatewayApiDataEnvelope(
      NetworkOptionsViewSchema,
    ),
    GatewayUserPluginSettingsResponse: gatewayApiDataEnvelope(
      UserPluginSettingsResultSchema,
    ),
    GatewayUserPluginAccountsChangeResponse: gatewayApiDataEnvelope(
      UserPluginAccountsChangeResultSchema,
    ),
    GatewaySpacePluginsResponse: gatewayApiDataEnvelope(SpacePluginsSchema),
    GatewayUserSpaceMcpServerCapabilitiesResponse: gatewayApiDataEnvelope(
      SpaceMcpTaskCapabilitiesResultSchema,
    ),
    GatewayUserSpaceMcpServersResponse: gatewayApiDataEnvelope(
      SpaceMcpTaskServersResultSchema,
    ),
    GatewayUserSpaceMcpServerResponse: gatewayApiDataEnvelope(
      SpaceMcpTaskServerResultSchema,
    ),
    GatewayUserSpaceModuleMutationsResponse: gatewayApiDataEnvelope(
      SpaceModuleMutationResultSchema,
    ),
    GatewaySpaceMessageActionResponse: gatewayApiDataEnvelope(
      SpaceExecutionSetupResponseSchema,
    ),
    GatewaySpaceVmSetupStatusResponse:
      gatewayApiDataEnvelope(VmSetupStatusSchema),
    GatewaySpacePlaceRunningResponse: gatewayApiDataEnvelope(
      SpacePlaceRunningSchema,
    ),
    GatewayJoinTokenCreatedResponse: gatewayApiDataEnvelope(
      JoinTokenCreatedSchema,
    ),
    GatewayJoinTokenListResponse: gatewayApiDataEnvelope(JoinTokenListSchema),
    GatewayJoinTokenResponse: gatewayApiDataEnvelope(JoinTokenViewSchema),
    GatewayJoinedPlaceListResponse: gatewayApiDataEnvelope(
      JoinedPlaceListSchema,
    ),
    GatewayJoinedPlaceResponse: gatewayApiDataEnvelope(JoinedPlaceViewSchema),
    GatewaySpacePermissionsResponse: gatewayApiDataEnvelope(
      SpacePermissionsSchema,
    ),
    GatewaySpaceMemberResponse: gatewayApiDataEnvelope(SpaceMemberSchema),
    GatewaySharedSpaceSharingResponse: gatewayApiDataEnvelope(
      SharedSpaceSharingOverviewSchema,
    ),
    GatewaySharedSpaceInviteCreatedResponse: gatewayApiDataEnvelope(
      SharedSpaceInviteCreatedSchema,
    ),
    GatewaySharedSpaceInviteRevokedResponse: gatewayApiDataEnvelope(
      Schema.Struct({
        inviteId: Schema.String,
        revoked: Schema.Literal(true),
      }),
    ),
    GatewaySharedSpaceMemberResponse: gatewayApiDataEnvelope(
      SharedSpaceMemberSchema,
    ),
    GatewayJoinedSharedSpacesResponse: gatewayApiDataEnvelope(
      Schema.Struct({
        spaces: Schema.Array(JoinedSharedSpaceSchema),
      }),
    ),
    GatewayJoinedSharedSpaceResponse: gatewayApiDataEnvelope(
      Schema.Struct({
        space: JoinedSharedSpaceSchema,
      }),
    ),
    GatewayJoinedSharedSpaceLeftResponse: gatewayApiDataEnvelope(
      Schema.Struct({
        spaceId: Schema.String,
        left: Schema.Literal(true),
      }),
    ),
    GatewaySharedSpaceAccountsResponse: gatewayApiDataEnvelope(
      SharedSpaceAccountsResponseSchema,
    ),
    GatewayUserSpaceSkillsResponse: gatewayApiDataEnvelope(
      Schema.Struct({
        personId: Schema.String,
        spaceSlug: Schema.String,
        skills: SpaceCompositionResultSchema.fields.skills,
      }),
    ),
    GatewayUserSpaceSkillResponse: gatewayApiDataEnvelope(
      Schema.Struct({
        personId: Schema.String,
        spaceSlug: Schema.String,
        skill: Schema.optional(
          SpaceCompositionResultSchema.fields.skills.value,
        ),
      }),
    ),

    GatewayServiceSearchResponse: GatewayServiceSearchResponseSchema,
    GatewayServiceInspectResponse: GatewayServiceInspectResponseSchema,
    GatewayKeybindingsResponse: GatewayKeybindingsResponseSchema,
    GatewayTranscriptionResponse: GatewayTranscriptionResponseSchema,
    GatewayUserSpaceProviderRuntimeStatusResponse:
      GatewayUserSpaceProviderRuntimeStatusResponseSchema,
    GatewayUserSpaceContributionsResponse:
      GatewayUserSpaceContributionsResponseSchema,
    GatewayUserSpaceContributionResponse:
      GatewayUserSpaceContributionResponseSchema,
    FleetSessionExchangeResponse: GatewayFleetSessionExchangeResponseSchema,

    SpaceThreadSnapshotResponse: gatewayApiDataEnvelope(
      SpaceThreadSnapshotSchema,
    ),
    SpaceThreadStartedRunsResponse: gatewayApiDataEnvelope(
      SpaceThreadStartedRunsSchema,
    ),
    SpaceThreadAskAnswerResponse: gatewayApiDataEnvelope(
      Schema.Struct({ answer: SpaceThreadAskAnswerSchema }),
    ),
    ConfigDraftSubmittedResponse: gatewayApiDataEnvelope(
      ConfigDraftSubmittedSchema,
    ),

    TaskInterruptionPageResponse: gatewayApiDataEnvelope(
      TaskInterruptionPageSchema,
    ),
    TaskAuthorizationPageResponse: gatewayApiDataEnvelope(
      TaskAuthorizationPageSchema,
    ),
    AppTaskSnapshotResponse: gatewayApiDataEnvelope(TaskCommandSnapshotSchema),
    AppTaskResponse: gatewayApiDataEnvelope(AppTaskResultSchema),
    AppEvidencePageResponse: gatewayApiDataEnvelope(
      AppEvidencePageResultSchema,
    ),
    AppEvidenceInspectionResponse: gatewayApiDataEnvelope(
      AppEvidenceInspectionResultSchema,
    ),
    AppIntakeResponse: gatewayApiDataEnvelope(AppIntakeResultSchema),
    AppComposerQueryResponse: gatewayApiDataEnvelope(
      AppComposerQueryResultSchema,
    ),
    AppUploadCancelResponse: gatewayApiDataEnvelope(
      AppUploadCancelResultSchema,
    ),
    AppUploadStatusResponse: gatewayApiDataEnvelope(AppUploadStatusSchema),
    OwnerUploadResponse: gatewayApiDataEnvelope(AppUploadReferenceSchema),
    FolderUploadResponse: gatewayApiDataEnvelope(FolderUploadAnswerSchema),
    AttemptTaskResponse: gatewayApiDataEnvelope(AttemptTaskSchema),
    TaskMessageFileContentResponse: gatewayApiDataEnvelope(
      TaskMessageFileContentSchema,
    ),
    TaskMessageFilePlaybackResponse: gatewayApiDataEnvelope(
      TaskMessageFilePlaybackSchema,
    ),
    TaskMessageFileDiffResponse: gatewayApiDataEnvelope(
      TaskMessageFileDiffSchema,
    ),
    TaskMessageFileDiffPartResponse: gatewayApiDataEnvelope(
      TaskMessageFileDiffPartSchema,
    ),

    GatewayAppCurrentConnection: gatewayApiDataEnvelope(
      AppConnectionResultSchema,
    ),
    GatewayAppPairCreate: gatewayApiDataEnvelope(
      AppPublicPairingCreateResultSchema,
    ),

    GatewayAuthLoginResponse: gatewayApiDataEnvelope(GatewayLoginResultSchema),
    GatewayAuthLogoutResponse: gatewayApiDataEnvelope(
      GatewayRevokeTokenResultSchema,
    ),
    GatewaySetupStatusResponse: gatewayApiDataEnvelope(
      GatewaySetupStatusSchema,
    ),
    GatewaySelfSignupStatusResponse: gatewayApiDataEnvelope(
      GatewaySelfSignupResultSchema,
    ),
    GatewayAccountInviteCreated: gatewayApiDataEnvelope(
      AccountInviteCreatedSchema,
    ),
    GatewayUserPasswordStatusResponse: gatewayApiDataEnvelope(
      GatewayUserPasswordResultSchema,
    ),
    GatewayUsersList: gatewayApiDataEnvelope(GatewayUsersResultSchema),
    GatewayUserResponse: gatewayApiDataEnvelope(GatewayUserResponseDataSchema),
    GatewayUserDelete: gatewayApiDataEnvelope(GatewayUserDeleteResultSchema),
    GatewayUserAccessTokensList: gatewayApiDataEnvelope(
      GatewayAccessTokensResultSchema,
    ),
    GatewayUserAccessTokenCreate: gatewayApiDataEnvelope(
      GatewayAccessTokenCreateResultSchema,
    ),
    GatewayUserAccessTokenRefresh: gatewayApiDataEnvelope(
      TokenRefreshOutputSchema,
    ),
    GatewayUserAccessTokenRevoke: gatewayApiDataEnvelope(
      GatewayAccessTokenRevokeResultSchema,
    ),
    GatewayProviderAuthProvidersList: gatewayApiDataEnvelope(
      GatewayProviderAuthListResultSchema,
    ),
    GatewayProviderAuthMutationResponse: gatewayApiDataEnvelope(
      GatewayProviderAuthUpdateResultSchema,
    ),
    GatewayProviderAuthStepResponse: gatewayApiDataEnvelope(
      GatewayProviderAuthStepResultSchema,
    ),

    GatewayReadyResponse: gatewayApiDataEnvelope(GatewayReadyResultSchema),
    GatewayCurrentUserRuntimeStateResponse: gatewayApiDataEnvelope(
      GatewayRuntimeStatusResultSchema,
    ),
    GatewayAppRuntimeReady: gatewayApiDataEnvelope(
      GatewayRuntimeStatusResultSchema,
    ),
    GatewayRuntimeLeaseResponse: gatewayApiDataEnvelope(
      RuntimeLeaseResponseSchema,
    ),
    GatewayAppRuntimeLease: gatewayApiDataEnvelope(RuntimeLeaseResponseSchema),

    AppEventAccepted: gatewayApiDataEnvelope(AppIngestEventResultSchema),
    GatewayAppConnectionRevoke: gatewayApiDataEnvelope(
      AppRevokeCurrentConnectionResultSchema,
    ),
    GatewayAppCurrentUser: gatewayApiDataEnvelope(AppCurrentUserResultSchema),
    GatewayAppSpaceMake: gatewayApiDataEnvelope(AppSpaceMakeResultSchema),
    GatewayAppSpaceRulesUpdate: gatewayApiDataEnvelope(
      AppSpaceRulesUpdateResultSchema,
    ),
    GatewayDevicePairingCreated: gatewayApiDataEnvelope(
      DevicePairingCreatedSchema,
    ),
    GatewayDevicePairingState: gatewayApiDataEnvelope(DevicePairingStateSchema),
    GatewayUserAppConnectionsList: gatewayApiDataEnvelope(
      AppUserConnectionsListResultSchema,
    ),
    GatewayUserAppConnectionRevoke: gatewayApiDataEnvelope(
      AppUserConnectionRevokedResultSchema,
    ),
    ComposerQueryResponse: gatewayApiDataEnvelope(ComposerQueryResultSchema),

    GatewayDictationSelectionResponse: gatewayApiDataEnvelope(
      DictationSelectionSchema,
    ),
    GatewayImageSelectionResponse: gatewayApiDataEnvelope(ImageSelectionSchema),

    ProductPluginLifecycleMutationResponse: gatewayApiDataEnvelope(
      ProductPluginLifecycleMutationResultSchema,
    ),
    AppSpaceFoldersResponse: gatewayApiDataEnvelope(
      AppSpaceFoldersSnapshotSchema,
    ),
    AppAgentsSnapshotResponse: gatewayApiDataEnvelope(AppAgentsSnapshotSchema),
    AppFoldersSnapshotResponse: gatewayApiDataEnvelope(
      AppFoldersSnapshotSchema,
    ),
    AppFolderCommandResponse: gatewayApiDataEnvelope(
      AppFolderCommandResultSchema,
    ),
    AppComputersSnapshotResponse: gatewayApiDataEnvelope(
      ComputerPairingOverviewSchema,
    ),
    AppComputerCommandResponse: gatewayApiDataEnvelope(
      AppComputerCommandResultSchema,
    ),
    ProductPluginLifecycleSnapshotResponse: gatewayApiDataEnvelope(
      ProductPluginLifecycleSnapshotSchema,
    ),
    PluginFoldersResponse: gatewayApiDataEnvelope(PluginFoldersSnapshotSchema),
    GatewayCallMediaAnswerResponse: gatewayApiDataEnvelope(
      CallMediaAnswerSchema,
    ),

    SpacesList: gatewayApiDataEnvelope(SpaceListResultSchema),
    SpaceModelCatalog: gatewayApiDataEnvelope(SpaceModelCatalogResultSchema),
    GatewayUserSpaceResponse: gatewayApiDataEnvelope(
      GatewayUserSpaceResponseDataSchema,
    ),
    GatewayUserSpaceCapabilitiesResponse: gatewayApiDataEnvelope(
      SpaceCapabilitiesResultSchema,
    ),
    InternalSpaceInstructionsResponse: gatewayApiDataEnvelope(
      SpaceInstructionsSchema,
    ),
    InternalSpaceDocumentsResponse:
      gatewayApiDataEnvelope(SpaceDocumentsSchema),
    InternalSpaceDocumentAssetResponse: gatewayApiDataEnvelope(
      SpaceDocumentAssetContentSchema,
    ),
    InternalSpacePluginViewsResponse: gatewayApiDataEnvelope(
      SpacePluginViewsSchema,
    ),
    InternalSpacePluginViewResponse: gatewayApiDataEnvelope(
      SpacePluginViewSchema,
    ),
    InternalSpacePluginViewPageResponse: gatewayApiDataEnvelope(
      SpacePluginViewPageSchema,
    ),
    InternalPersonalRootTreeProjectionResponse: gatewayApiDataEnvelope(
      PersonalRootTreeProjectionSchema,
    ),

    InternalIssueFolderFetchGrantResponse: gatewayApiDataEnvelope(
      IssueFolderFetchGrantResultSchema,
    ),
    InternalFolderCredentialBindingResponse: gatewayApiDataEnvelope(
      Schema.Struct({ configured: Schema.Boolean }),
    ),
    InternalSpaceFolderKindListResponse: gatewayApiDataEnvelope(
      SpaceFolderKindListResultSchema,
    ),
    InternalBoundFolderContentResponse: gatewayApiDataEnvelope(
      BoundFolderContentSchema,
    ),
    InternalSpaceTemplateResponse: gatewayApiDataEnvelope(SpaceTemplateSchema),
    InternalSpaceResourceViewResponse: gatewayApiDataEnvelope(
      SpaceResourceViewSchema,
    ),
    InternalSpaceResourcePlanResponse: gatewayApiDataEnvelope(
      SpaceResourcePlanSchema,
    ),
    InternalSpaceFolderListResponse: gatewayApiDataEnvelope(
      SpaceFolderListResultSchema,
    ),
    InternalSpaceFolderMentionLookupResponse: gatewayApiDataEnvelope(
      SpaceFolderMentionLookupResultSchema,
    ),
    InternalSpaceFolderReceiptListResponse: gatewayApiDataEnvelope(
      SpaceFolderReceiptListResultSchema,
    ),
    InternalSpaceFolderResponse: gatewayApiDataEnvelope(SpaceFolderSchema),
    InternalSpaceFolderSharingResponse: gatewayApiDataEnvelope(
      SpaceFolderSharingSchema,
    ),
    InternalFolderMirrorsListResponse: gatewayApiDataEnvelope(
      FolderMirrorsListResultSchema,
    ),
    InternalVolumeListResponse: gatewayApiDataEnvelope(VolumeListSchema),
    InternalVolumeResponse: gatewayApiDataEnvelope(VolumeResultSchema),
    InternalCommittedFolderFilesResponse: gatewayApiDataEnvelope(
      CommittedFolderFilesResultSchema,
    ),
    InternalFolderFilesListResponse: gatewayApiDataEnvelope(
      FolderFilesListResultSchema,
    ),
    InternalFolderFilesMutateResponse: gatewayApiDataEnvelope(
      FolderFilesMutateResultSchema,
    ),
    InternalFolderMirrorInspectResponse: gatewayApiDataEnvelope(
      FolderMirrorInspectResultSchema,
    ),
    InternalFolderMirrorBindResponse: gatewayApiDataEnvelope(
      FolderMirrorBindResultSchema,
    ),
    InternalFolderMirrorUnbindResponse: gatewayApiDataEnvelope(
      FolderMirrorUnbindResultSchema,
    ),
    InternalFolderMirrorUpdateResponse: gatewayApiDataEnvelope(
      FolderMirrorUpdateResultSchema,
    ),
    InternalFolderMirrorSyncResponse: gatewayApiDataEnvelope(
      FolderMirrorSyncResultSchema,
    ),
    InternalFolderAuthoritySetResponse: gatewayApiDataEnvelope(
      FolderAuthoritySetResultSchema,
    ),
    InternalSpaceFolderRestrictionResponse: gatewayApiDataEnvelope(
      SpaceFolderRestrictionSchema,
    ),
    InternalSpaceFolderVersionResponse: gatewayApiDataEnvelope(
      SpaceFolderVersionSchema,
    ),
    InternalTaskFolderBindingSetResponse: gatewayApiDataEnvelope(
      TaskFolderBindingSetSchema,
    ),
  })

export const GATEWAY_API_ENVELOPE_RESPONSE_COMPONENTS: ReadonlySet<string> =
  new Set(Object.keys(GATEWAY_API_ENVELOPE_RESPONSE_COMPONENT_SCHEMAS))

export const GATEWAY_API_NAMED_INLINE_COMPONENT_SCHEMAS =
  gatewayApiComponentBindings({
    ...GATEWAY_API_NAMED_INPUT_COMPONENT_SCHEMAS,
    ...GATEWAY_API_BODY_RESPONSE_COMPONENT_SCHEMAS,
    ...GATEWAY_API_DATA_RESPONSE_COMPONENT_SCHEMAS,
    ...GATEWAY_API_ENVELOPE_RESPONSE_COMPONENT_SCHEMAS,
  })
