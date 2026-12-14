import { VolumeInputSchema } from "@outer/gate/contracts/volume"
import { CommittedFolderFilesInputSchema } from "@outer/gate/contracts/committed-folder-files"
import {
  BoundFolderReadSchema,
  SpaceResourcePlanSchema,
  SpaceResourceProposalSchema,
  SpaceTemplateExportSchema,
} from "@outer/gate/contracts/space-resources"
import { GATEWAY_API_APPS_COMPONENT_SCHEMAS } from "@outer/gate/contracts/gateway-api-apps-schemas"
import { GATEWAY_API_PEER_COMPONENT_SCHEMAS } from "@outer/gate/contracts/gateway-api-peer-schemas"
import { GATEWAY_API_SHELL_COMPONENT_SCHEMAS } from "@outer/gate/contracts/gateway-api-shell-schemas"
import { GATEWAY_API_TASKS_COMPONENT_SCHEMAS } from "@outer/gate/contracts/gateway-api-tasks-schemas"
import { GATEWAY_API_WORKSPACE_COMPONENT_SCHEMAS } from "@outer/gate/contracts/gateway-api-workspace-schemas"
import { ConversationReactionInputSchema } from "@outer/gate/contracts/message-send"
import {
  AppAgentCommandSchema,
  AppFolderCommandSchema,
  AppSpaceProfilePatchSchema,
  AppSpaceExecutionSettingsInputSchema,
  AppComputerCommandSchema,
  AppFolderCreateInputSchema,
  AppConfigDraftSubmitInputSchema,
} from "@outer/gate/contracts/app-management"
import { GATEWAY_API_BODY_RESPONSE_COMPONENT_SCHEMAS } from "@outer/gate/contracts/gateway-api-operation-schemas"
import {
  TaskWebhookConfigureInputSchema,
  TaskWebhookRotateInputSchema,
  TaskWebhookTestInputSchema,
  TaskWebhookConnectionInputSchema,
} from "@outer/gate/contracts/task-trigger"
import { TaskCreateSchema } from "@outer/gate/contracts/task-graph"
import {
  TaskAttemptsPageSchema,
  TaskOutputsPageSchema,
} from "@outer/gate/contracts/task"
import {
  AppComposerQueryInputSchema,
  AppIntakeInputSchema,
  AppTaskCommandInputSchema,
  AppTaskCommandResultSchema,
  AppUploadCancelInputSchema,
  AppUploadChunkInputSchema,
  AppUploadCompleteInputSchema,
  AppUploadStartInputSchema,
  OwnerUploadInputSchema,
  OwnerUploadStartInputSchema,
} from "@outer/gate/contracts/apps"
import { ComposerQueryInputSchema } from "@outer/gate/contracts/composer"
import {
  SpaceConversationSchema,
  TaskTranscriptSchema,
} from "@outer/gate/contracts/task-transcript"
import { PluginFolderCommandSchema } from "@outer/gate/contracts/plugin-folders"
import { FleetSessionExchangeRequestSchema } from "@outer/gate/contracts/fleet-session-exchange"
import {
  gatewayApiComponentBindings,
  GATEWAY_API_NAMED_INLINE_COMPONENT_SCHEMAS,
  TaskControlRequestSchema,
  TaskEndWaitRequestSchema,
  TaskTurnRequestSchema,
} from "@outer/gate/contracts/gateway-api-operation-schemas"
import { TurnSchema } from "@outer/gate/contracts/turn-intake"
import { TaskIdleCompactionRequestSchema } from "@outer/gate/contracts/task-idle-compaction"
import {
  ProductPluginDownloadsInputSchema,
  ProductPluginLifecycleCommandInputSchema,
  ProductPluginMarketplaceCommandSchema,
  ProductPluginEditCopyInputSchema,
  ProductPluginEditCopyResultSchema,
  ProductPluginRollbackInputSchema,
  ProductPluginNamesSchema,
  ProductPluginUpdateHistorySchema,
  ProductPluginUpdatesInputSchema,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import { ConfigureFolderCredentialBindingInputSchema } from "@outer/gate/contracts/folder-credential-binding"
import {
  RetentionDeleteSpaceInputSchema,
  RetentionDeletionPreviewInputSchema,
  RetentionJobSchema,
  SpaceRetentionPreviewSchema,
  SpaceRetentionStatusSchema,
  SpaceRetentionUpdateInputSchema,
} from "@outer/gate/contracts/retention"
import { SpaceEnvironmentInspectionResultSchema } from "@outer/gate/contracts/space-environment"
import {
  PersonNameSchema,
  PersonNameUpdateInputSchema,
  SpaceInstructionsUpdateInputSchema,
} from "@outer/gate/contracts/space-rules"
import {
  FolderAuthoritySetInputSchema,
  FolderFilesMutateInputSchema,
  FolderMirrorBindInputSchema,
  FolderMirrorInspectInputSchema,
  FolderMirrorSyncInputSchema,
  FolderMirrorUnbindInputSchema,
  FolderMirrorUpdateInputSchema,
  IssueFolderFetchGrantInputSchema,
  SpaceFolderAttachmentInputSchema,
  SpaceFolderMentionRenameInputSchema,
  SpaceFolderRegistrationInputSchema,
  SpaceFolderRestrictionInputSchema,
  SpaceFolderRevocationInputSchema,
  TaskFolderBindingProposalSchema,
  TaskFolderBindingRequestSchema,
} from "@outer/gate/contracts/space-folders"
import { SpaceEvidenceSearchStatusSchema } from "@outer/gate/contracts/spaces"
import {
  TaskCommandSchema,
  TaskCommandSnapshotSchema,
} from "@outer/gate/contracts/task-commands"

import { FolderUploadInputSchema } from "@outer/gate/contracts/folder-upload"

export const GATEWAY_API_COMPONENT_SCHEMAS = gatewayApiComponentBindings({
  ...GATEWAY_API_BODY_RESPONSE_COMPONENT_SCHEMAS,
  ...GATEWAY_API_NAMED_INLINE_COMPONENT_SCHEMAS,
  ...GATEWAY_API_APPS_COMPONENT_SCHEMAS,
  ...GATEWAY_API_PEER_COMPONENT_SCHEMAS,
  ...GATEWAY_API_SHELL_COMPONENT_SCHEMAS,
  ...GATEWAY_API_TASKS_COMPONENT_SCHEMAS,
  ...GATEWAY_API_WORKSPACE_COMPONENT_SCHEMAS,
  AppComposerQueryInput: AppComposerQueryInputSchema,
  AppIntakeInput: AppIntakeInputSchema,
  AppTaskCommandInput: AppTaskCommandInputSchema,
  AppTaskCommandResult: AppTaskCommandResultSchema,
  AppUploadCancelInput: AppUploadCancelInputSchema,
  AppUploadChunkInput: AppUploadChunkInputSchema,
  AppUploadCompleteInput: AppUploadCompleteInputSchema,
  AppUploadStartInput: AppUploadStartInputSchema,
  OwnerUploadInput: OwnerUploadInputSchema,
  OwnerUploadStartInput: OwnerUploadStartInputSchema,
  FolderUploadInput: FolderUploadInputSchema,
  ComposerQueryInput: ComposerQueryInputSchema,
  FleetSessionExchangeRequest: FleetSessionExchangeRequestSchema,
  Turn: TurnSchema,
  TaskWebhookConnectionInput: TaskWebhookConnectionInputSchema,
  TaskWebhookConfigureInput: TaskWebhookConfigureInputSchema,
  TaskWebhookRotateInput: TaskWebhookRotateInputSchema,
  TaskWebhookTestInput: TaskWebhookTestInputSchema,
  TaskCreate: TaskCreateSchema,
  TaskTurnRequest: TaskTurnRequestSchema,
  TaskControlRequest: TaskControlRequestSchema,
  TaskEndWaitRequest: TaskEndWaitRequestSchema,
  TaskIdleCompactionRequest: TaskIdleCompactionRequestSchema,
  ProductPluginLifecycleCommandInput: ProductPluginLifecycleCommandInputSchema,
  AppAgentCommand: AppAgentCommandSchema,
  AppFolderCommand: AppFolderCommandSchema,
  AppSpaceProfilePatch: AppSpaceProfilePatchSchema,
  AppSpaceExecutionSettingsInput: AppSpaceExecutionSettingsInputSchema,
  AppComputerCommand: AppComputerCommandSchema,
  AppFolderCreateInput: AppFolderCreateInputSchema,
  AppConfigDraftSubmitInput: AppConfigDraftSubmitInputSchema,
  ProductPluginDownloadsInput: ProductPluginDownloadsInputSchema,
  ProductPluginEditCopyInput: ProductPluginEditCopyInputSchema,
  ProductPluginEditCopyResult: ProductPluginEditCopyResultSchema,
  ProductPluginRollbackInput: ProductPluginRollbackInputSchema,
  ProductPluginNames: ProductPluginNamesSchema,
  ProductPluginUpdateHistory: ProductPluginUpdateHistorySchema,
  ProductPluginUpdatesInput: ProductPluginUpdatesInputSchema,
  ProductPluginMarketplaceCommand: ProductPluginMarketplaceCommandSchema,
  PluginFolderCommand: PluginFolderCommandSchema,
  ConfigureFolderCredentialBindingInput:
    ConfigureFolderCredentialBindingInputSchema,
  RetentionDeleteSpaceInput: RetentionDeleteSpaceInputSchema,
  RetentionDeletionPreviewInput: RetentionDeletionPreviewInputSchema,
  RetentionJob: RetentionJobSchema,
  SpaceRetentionPreview: SpaceRetentionPreviewSchema,
  SpaceRetentionStatus: SpaceRetentionStatusSchema,
  SpaceRetentionUpdateInput: SpaceRetentionUpdateInputSchema,
  SpaceEnvironmentInspectionResult: SpaceEnvironmentInspectionResultSchema,
  SpaceInstructionsUpdateInput: SpaceInstructionsUpdateInputSchema,
  PersonName: PersonNameSchema,
  PersonNameUpdateInput: PersonNameUpdateInputSchema,
  IssueFolderFetchGrantInput: IssueFolderFetchGrantInputSchema,
  FolderAuthoritySetInput: FolderAuthoritySetInputSchema,
  VolumeInput: VolumeInputSchema,
  CommittedFolderFilesInput: CommittedFolderFilesInputSchema,
  FolderFilesMutateInput: FolderFilesMutateInputSchema,
  FolderMirrorInspectInput: FolderMirrorInspectInputSchema,
  FolderMirrorBindInput: FolderMirrorBindInputSchema,
  FolderMirrorUnbindInput: FolderMirrorUnbindInputSchema,
  FolderMirrorUpdateInput: FolderMirrorUpdateInputSchema,
  FolderMirrorSyncInput: FolderMirrorSyncInputSchema,
  BoundFolderRead: BoundFolderReadSchema,
  SpaceResourcePlan: SpaceResourcePlanSchema,
  SpaceResourceProposal: SpaceResourceProposalSchema,
  SpaceTemplateExport: SpaceTemplateExportSchema,
  SpaceFolderAttachmentInput: SpaceFolderAttachmentInputSchema,
  SpaceFolderMentionRenameInput: SpaceFolderMentionRenameInputSchema,
  SpaceFolderRegistrationInput: SpaceFolderRegistrationInputSchema,
  SpaceFolderRestrictionInput: SpaceFolderRestrictionInputSchema,
  SpaceFolderRevocationInput: SpaceFolderRevocationInputSchema,
  TaskFolderBindingProposal: TaskFolderBindingProposalSchema,
  TaskFolderBindingRequest: TaskFolderBindingRequestSchema,
  SpaceEvidenceSearchStatus: SpaceEvidenceSearchStatusSchema,
  TaskCommand: TaskCommandSchema,
  TaskCommandSnapshot: TaskCommandSnapshotSchema,
  TaskTranscript: TaskTranscriptSchema,
  TaskOutputsPage: TaskOutputsPageSchema,
  TaskAttemptsPage: TaskAttemptsPageSchema,
  SpaceConversation: SpaceConversationSchema,
  ConversationReactionInput: ConversationReactionInputSchema,
})
