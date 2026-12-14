import {
  taskJobStarted,
  taskJobStopRequested,
  taskJobReceipt,
} from "#outer/execution-host/declared-job-kinds"
import { computerJobGpusKind } from "#outer/execution-host/computer-job-gpus"
import {
  journalCommandMutationStartedKind,
  journalCommandOutcomeKind,
  collectiveJournalCommandOutcomeKind,
} from "#outer/fleet/journal-command-kind"
import {
  commandRequestedKind,
  commandDeliveredKind,
  personCommandRequestedKind,
  personCommandDeliveredKind,
  computerCommandRequestedKind,
  computerCommandDeliveredKind,
  collectiveComputerCommandRequestedKind,
  collectiveComputerCommandDeliveredKind,
} from "#outer/journal/command-kinds"
import {
  taskReturnedKind,
  taskReturnAcknowledgedKind,
} from "#outer/task/core/return-kinds"
import { personAnswerRefusedKind } from "#outer/journal/person-answer-refused-kind"
import { personAnswerSentKind } from "#outer/journal/person-answer-sent-kind"
import { personTurnRefusedKind } from "#outer/journal/person-turn-refused-kind"
import { Layer } from "effect"
import {
  taskCommandAddressedKind,
  taskCommandAppliedKind,
} from "#outer/task/core/addressed-command-kinds"
import { spaceOwnPlaceSetKind } from "#outer/execution-host/space-own-places"
import { computerPlacesOfferedKind } from "#outer/execution-host/computer-places"
import { computerPlacesProvisioningKind } from "#outer/execution-host/computer-place-provisioning"
import { computerVmPlacesKind } from "#outer/execution-host/computer-vm-places"
import { computerKinds } from "#outer/computers/computer-journal"
import { computerLeadKinds } from "#outer/fleet/computer-lead-journal"
import { fleetRosterIssuedKind } from "#outer/fleet/roster-journal"
import { collectiveKinds } from "#outer/collectives/collective-stream"
import { conversationKinds } from "#outer/conversation/conversation-kinds"
import { contextIdentityPersistenceRepositoryLayer } from "#outer/database/context-identity-repository"
import { journalReaderLayer } from "#outer/journal/read"
import {
  JournalKinds,
  makeJournalRegistry,
  type JournalKind,
} from "#outer/journal/registry"
import { taskPurgedKind } from "#outer/roots/task-purge"
import { taskSubtreePurgedKind } from "#outer/roots/task-subtree-purge"
import { taskRewindSetKind } from "#outer/roots/task-rewind-set"
import { taskTitleSetKind } from "#outer/roots/task-title"
import { folderKinds } from "#outer/folders/folder-stream"
import { spaceMountKinds } from "#outer/spaces/space-mount-stream"
import {
  spaceDeletedKind,
  spaceGoneKind,
} from "#outer/spaces/space-deleted-stream"
import { spaceMembershipRecordedKind } from "#outer/spaces/space-membership-stream"
import { spaceMemberAccessSetKind } from "#outer/spaces/space-member-access"
import { spaceRoomMemberSetKind } from "#outer/spaces/shared-rooms/room-stream"
import {
  taskAskDecidedKind,
  taskAskRecordedKind,
} from "#outer/task/core/task-ask-stream"
import {
  taskLateDecisionKind,
  taskStreamKinds,
} from "#outer/task/persistence/task-stream"
import { raiseStreamKinds } from "#outer/task/persistence/raise-stream"
import { taskReadKind } from "#outer/task/core/read-restriction"
import {
  taskCommandKind,
  taskRestedRetentionKind,
} from "#outer/task/commands/task-command-kind"
import { passwordPolicyKind } from "#outer/passwords/password-policy"
import { passwordUsedKind } from "#outer/passwords/password-used"
import { credentialCustodyKinds } from "#outer/fleet/space-credential-fact-admission"
import { lendKinds } from "#outer/plugins/account-lend-kinds"
import { privateNetworkConnectionKind } from "#outer/private-network/audit"
import { accountEndedKind } from "#outer/users/account-ended"
import { userSetupRecordedKind } from "#outer/users/user-setup-journal"
import { pluginBuildsMovedKind } from "#outer/plugins/plugin-build-history"
import {
  pluginDataDeletedKind,
  pluginInstallChangedKind,
} from "#outer/plugins/plugin-install-list"
import { usageDebitRecordedKind } from "#outer/task/resources/usage-debit"
import { spacePlacedKind } from "#outer/spaces/space-arrival"
import { usageBudgetSpentKind } from "#outer/task/resources/usage-budget-spent"
import { authoringAddressRecordedKind } from "#outer/task/ingress/authoring-address-kind"

const journalKindRoster: ReadonlyArray<JournalKind> = [
  spaceOwnPlaceSetKind,
  computerPlacesOfferedKind,
  computerPlacesProvisioningKind,
  computerVmPlacesKind,
  computerJobGpusKind,
  ...computerKinds,
  ...computerLeadKinds,
  fleetRosterIssuedKind,
  taskTitleSetKind,
  taskRewindSetKind,
  taskPurgedKind,
  taskSubtreePurgedKind,
  ...conversationKinds,
  ...folderKinds,
  ...taskStreamKinds,
  taskJobStarted,
  taskJobStopRequested,
  taskJobReceipt,
  ...raiseStreamKinds,
  taskLateDecisionKind,
  taskReadKind,
  taskCommandKind,
  taskRestedRetentionKind,
  passwordPolicyKind,
  passwordUsedKind,
  ...credentialCustodyKinds,
  ...lendKinds,
  privateNetworkConnectionKind,
  journalCommandMutationStartedKind,
  journalCommandOutcomeKind,
  collectiveJournalCommandOutcomeKind,
  commandRequestedKind,
  commandDeliveredKind,
  personCommandRequestedKind,
  personCommandDeliveredKind,
  taskCommandAddressedKind,
  taskCommandAppliedKind,
  personTurnRefusedKind,
  personAnswerRefusedKind,
  personAnswerSentKind,
  computerCommandRequestedKind,
  computerCommandDeliveredKind,
  collectiveComputerCommandRequestedKind,
  collectiveComputerCommandDeliveredKind,
  taskReturnedKind,
  taskReturnAcknowledgedKind,
  ...collectiveKinds,
  ...spaceMountKinds,
  spaceDeletedKind,
  spaceGoneKind,
  spaceMembershipRecordedKind,
  spaceMemberAccessSetKind,
  spaceRoomMemberSetKind,
  taskAskRecordedKind,
  taskAskDecidedKind,
  accountEndedKind,
  userSetupRecordedKind,
  pluginInstallChangedKind,
  pluginDataDeletedKind,
  pluginBuildsMovedKind,
  usageDebitRecordedKind,
  spacePlacedKind,
  usageBudgetSpentKind,
  authoringAddressRecordedKind,
]

export const journalRegistry = makeJournalRegistry(journalKindRoster)

export const journalKindsLayer = Layer.succeed(JournalKinds, journalRegistry)

export const journalReaderRuntimeLayer = journalReaderLayer.pipe(
  Layer.provide(journalKindsLayer),
  Layer.provide(contextIdentityPersistenceRepositoryLayer),
)
