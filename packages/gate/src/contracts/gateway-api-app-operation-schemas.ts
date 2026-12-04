import {
  CollectivePolicyInputSchema,
  ManagedPolicyStateSchema,
} from "@outer/gate/contracts/managed-policy"
import { gatewayApiComponentBindings } from "@outer/gate/contracts/gateway-api-schema-bindings"
import {
  PasswordAnswerCommandSchema,
  PasswordAnswerResultSchema,
  PasswordEntrySchema,
  PasswordRemoveCommandSchema,
  PasswordRemoveResultSchema,
  PasswordSaveCommandSchema,
  PasswordTokenSaveCommandSchema,
  VaultViewSchema,
} from "@outer/gate/contracts/passwords"
import {
  ProcessorSetupImportCommandSchema,
  ProcessorSetupImportResultSchema,
  ProcessorSetupStatusSchema,
  SetupPermissionsGrantCommandSchema,
  SetupPermissionsListSchema,
} from "@outer/gate/contracts/processor-setup"
import {
  AccountSettingsChangeInputSchema,
  AccountSettingsChangeResultSchema,
  AccountSettingsViewSchema,
} from "@outer/gate/contracts/account-settings"
import {
  SpaceDesignateInputSchema,
  SpaceDesignationsSchema,
  SpaceMountUnderInputSchema,
} from "@outer/gate/contracts/space-refs"
import {
  UserSetupStateSchema,
  UserSetupStateUpdateCommandSchema,
} from "@outer/gate/contracts/user-setup"
import { Schema } from "effect"
import { AdmitSubmissionResultSchema } from "@outer/gate/contracts/admit-submission"
import { CollectiveActivityManagementSnapshotSchema } from "@outer/gate/contracts/collective-activity"
import {
  CollectiveAdminInputSchema,
  CollectiveGatewayInputSchema,
  CollectiveCommandResultSchema,
  CollectiveCreateInputSchema,
  CollectiveInviteAnswerInputSchema,
  CollectiveInviteInputSchema,
  CollectiveManagementSnapshotSchema,
  CollectiveMemberCommandInputSchema,
} from "@outer/gate/contracts/collective-context"
import {
  CollectiveSpaceInputSchema,
  CollectiveSpaceInstantiationResultSchema,
  CollectiveSpaceScopeInputSchema,
} from "@outer/gate/contracts/collective-space-commands"
import {
  FleetAddComputerInputSchema,
  FleetDestroyComputerBodySchema,
  FleetHostedNetworkSchema,
  FleetComputerNetworkSchema,
  FleetComputerViewSchema,
  FleetProvisioningOperationSchema,
  FleetProvisioningProviderSchema,
  FleetNetworkCredentialInputSchema,
  FleetNetworkCredentialStatusSchema,
} from "@outer/gate/contracts/fleet-provisioning"
import {
  McpCapabilitiesInputSchema,
  McpCapabilitiesResultSchema,
} from "@outer/gate/contracts/mcp"
import { RuntimeStatusResultSchema } from "@outer/gate/contracts/runtime"
import {
  RuntimePackActionInputSchema,
  RuntimePackProductStatusListSchema,
  RuntimePackProductStatusSchema,
} from "@outer/gate/contracts/runtime-packs"
import { SpaceActivityReadSchema } from "@outer/gate/contracts/space-activity"
import { SpacePromptContextProjectionResultSchema } from "@outer/gate/contracts/spaces"

import { UserBudgetSettingsSnapshotSchema } from "@outer/gate/contracts/user-budget"

const FleetProvidersResultSchema = Schema.Struct({
  providers: Schema.Array(FleetProvisioningProviderSchema),
  networks: Schema.Array(FleetHostedNetworkSchema),
})
const FleetComputersResultSchema = Schema.Struct({
  computers: Schema.Array(FleetComputerViewSchema),
})
const FleetProvisioningOperationsResultSchema = Schema.Struct({
  operations: Schema.Array(FleetProvisioningOperationSchema),
})
const FleetDestroyComputerResultSchema = Schema.Struct({
  destroyed: Schema.Literal(true),
})
const SpacePromptContextResultSchema = Schema.Struct({
  ...SpacePromptContextProjectionResultSchema.fields,
  spaceSlug: Schema.String,
  commands: Schema.Array(Schema.Never),
  runtimeReady: RuntimeStatusResultSchema,
  refreshedAt: Schema.String,
  errors: Schema.Struct({}),
})

export const GATEWAY_API_APP_INPUT_SCHEMAS = gatewayApiComponentBindings({
  ProcessorSetupImportCommand: ProcessorSetupImportCommandSchema,
  SetupPermissionsGrantCommand: SetupPermissionsGrantCommandSchema,
  PasswordAnswerCommand: PasswordAnswerCommandSchema,
  PasswordSaveCommand: PasswordSaveCommandSchema,
  PasswordTokenSaveCommand: PasswordTokenSaveCommandSchema,
  PasswordRemoveCommand: PasswordRemoveCommandSchema,
  CollectiveAdminInput: CollectiveAdminInputSchema,
  CollectiveGatewayInput: CollectiveGatewayInputSchema,
  CollectivePolicyInput: CollectivePolicyInputSchema,
  ManagedPolicyState: ManagedPolicyStateSchema,
  CollectiveCreateInput: CollectiveCreateInputSchema,
  CollectiveInviteAnswerInput: CollectiveInviteAnswerInputSchema,
  CollectiveInviteInput: CollectiveInviteInputSchema,
  CollectiveMemberCommandInput: CollectiveMemberCommandInputSchema,
  CollectiveSpaceInput: CollectiveSpaceInputSchema,
  CollectiveSpaceScopeInput: CollectiveSpaceScopeInputSchema,
  FleetAddComputerInput: FleetAddComputerInputSchema,
  FleetDestroyComputerBody: FleetDestroyComputerBodySchema,
  FleetNetworkCredentialInput: FleetNetworkCredentialInputSchema,
  McpCapabilitiesInput: McpCapabilitiesInputSchema,
  RuntimePackActionInput: RuntimePackActionInputSchema,
  UserSetupStateUpdateCommand: UserSetupStateUpdateCommandSchema,
  SpaceDesignateInput: SpaceDesignateInputSchema,
  SpaceMountUnderInput: SpaceMountUnderInputSchema,
  AccountSettingsChangeInput: AccountSettingsChangeInputSchema,
})

export const GATEWAY_API_APP_DATA_RESPONSE_SCHEMAS =
  gatewayApiComponentBindings({
    AdmitSubmissionResult: AdmitSubmissionResultSchema,
    ProcessorSetupImportResult: ProcessorSetupImportResultSchema,
    PasswordAnswerResult: PasswordAnswerResultSchema,
    PasswordEntry: PasswordEntrySchema,
    PasswordRemoveResult: PasswordRemoveResultSchema,
    VaultView: VaultViewSchema,
    ProcessorSetupStatus: ProcessorSetupStatusSchema,
    SetupPermissionsList: SetupPermissionsListSchema,
    CollectiveActivityManagementSnapshot:
      CollectiveActivityManagementSnapshotSchema,
    CollectiveCommandResult: CollectiveCommandResultSchema,
    CollectiveManagementSnapshot: CollectiveManagementSnapshotSchema,
    CollectiveSpaceInstantiationResult:
      CollectiveSpaceInstantiationResultSchema,
    FleetDestroyComputerResult: FleetDestroyComputerResultSchema,
    FleetComputerNetwork: FleetComputerNetworkSchema,
    FleetComputersResult: FleetComputersResultSchema,
    FleetProvidersResult: FleetProvidersResultSchema,
    FleetProvisioningOperation: FleetProvisioningOperationSchema,
    FleetProvisioningOperationsResult: FleetProvisioningOperationsResultSchema,
    FleetNetworkCredentialStatus: FleetNetworkCredentialStatusSchema,
    McpCapabilitiesResult: McpCapabilitiesResultSchema,
    RuntimePackProductStatus: RuntimePackProductStatusSchema,
    RuntimePackProductStatusList: RuntimePackProductStatusListSchema,
    SpaceActivityRead: SpaceActivityReadSchema,
    SpacePromptContextResult: SpacePromptContextResultSchema,
    UserBudgetSettingsSnapshot: UserBudgetSettingsSnapshotSchema,
    UserSetupState: UserSetupStateSchema,
    SpaceDesignations: SpaceDesignationsSchema,
    AccountSettingsView: AccountSettingsViewSchema,
    AccountSettingsChangeResult: AccountSettingsChangeResultSchema,
  })
