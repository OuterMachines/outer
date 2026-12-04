import { RetentionContractError, type GatewayUnknownValue } from "@outer/gate"
import { Predicate } from "effect"
import { SpaceSecretRefused } from "#outer/credentials/space-secrets"
import { DISK_FULL_REFUSAL, diskIsFull } from "#outer/database/disk-full"
import { TaskRowUndecodable } from "#outer/execution-core/task-rows"
import { JournalEntryUnreadable } from "#outer/journal/read"
import { JournalCommitError } from "#outer/journal/journal-service"
import {
  type JournalCommitRefusal,
  journalCommitRefusalIn,
  journalCommitRefusalOf,
} from "#outer/journal/commit-refusal"
import type { Refusal, RefusalStatus } from "#outer/gateway/http/responses"
import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import { PluginInstallRefused } from "#outer/plugins/plugin-folders"
import { PluginFolderError } from "#outer/plugins/local-plugin-folders"
import { PersonalMarketplaceError } from "#outer/plugins/personal-marketplaces"
import { ProductPluginLifecycleServiceError } from "#outer/plugins/product-plugins"
import { RuntimePackOperationAuthorityError } from "#outer/runtime-packs/operation-authority"
import { SpaceOwnerOperationError } from "#outer/spaces/repository"
import { SpaceRulesError } from "#outer/spaces/space-rules-read"
import { SpaceRulesCommitError } from "#outer/spaces/services/space-rules-service"
import {
  SpaceMcpServerRefused,
  SpaceModuleMutationRefused,
} from "#outer/spaces/services/space-command-service"
import { RootSpaceAccessError } from "#outer/spaces/task-space-access"
import { AuthRefused } from "#outer/users/services/users-auth-service"
import { AccountInviteRefused } from "#outer/users/account-invites"
import { PasswordRefused } from "#outer/users/services/user-password"
import { LocalContextProvisioningError } from "#outer/users/services/local-context-provisioning"
import { TranscriptionRefused } from "#outer/apps/services/transcription-service"
import { SpaceDesignationRefused } from "#outer/spaces/designations"
import { PeerProtocolRefused } from "#outer/fleet/peer-protocol"
import { AppConnectionRefused } from "#outer/apps/services/app-connection-service"
import { InteractionReplyRefused } from "#outer/task/ingress/interaction-reply"
import { RequestAnswerRefused } from "#outer/task/core/request-answer"
import { McpRequestRefused } from "#outer/apps/services/mcp-service"
import { McpServerUnavailable } from "#outer/apps/mcp-runtime"
import { McpCallerRefused } from "#outer/apps/mcp-caller"
import { DevicePairingRefused } from "#outer/fleet/device-pairing-service"
import { PairingCodeRefused } from "#outer/pairing/device-pairings"
import { AppToolProviderRefused } from "#outer/apps/tool-provider-registry"
import { SpaceSkillsRefused } from "#outer/spaces/services/space-folder-skills"
import { GatewayContextRefused } from "#outer/database/gateway-connectivity-http"
import { SecretStoreOperationError } from "#outer/runtime/services/secret-store-service"
import {
  HarnessInstallFailed,
  ModelDiscoveryUnavailable,
  ModelRouteNotConnected,
} from "#outer/task/invocation/start-refusal"

type Answer = Omit<Refusal, "code">

const spaceOwner = new Map<SpaceOwnerOperationError["code"], Answer>([
  [
    "space_owner_required",
    { status: 401, message: "This Space operation needs a signed-in person." },
  ],
  [
    "space_owner_kind_invalid",
    { status: 403, message: "This principal cannot own a Space." },
  ],
  [
    "space_owner_mismatch",
    { status: 404, message: "You have no Space by that name." },
  ],
  [
    "space_owner_slug_conflict",
    { status: 409, message: "You already have a Space by that name." },
  ],
  [
    "space_slug_looks_like_secret",
    {
      status: 400,
      message:
        "A Space's slug cannot look like a secret, such as an API key, because the Space's own rules carry it, so no Space was made. Choose another slug or name.",
    },
  ],
  [
    "space_access_visibility_managed",
    {
      status: 409,
      message:
        "This Space's visibility is managed for it and cannot be set here.",
    },
  ],
  [
    "own_place_attached_by_another",
    {
      status: 409,
      message: "Another person's own computer is attached to this Space.",
    },
  ],
])

const spaceRules = new Map<
  SpaceRulesCommitError["code"],
  Answer | "internal_error"
>([
  ["space_missing", { status: 404, message: "The Space does not exist." }],
  [
    "rules_invalid",
    {
      status: 409,
      message: "The Space's rules are not valid, so nothing changed.",
    },
  ],
  [
    "base_changed",
    {
      status: 409,
      message:
        "The Space's rules changed after this change was read; read them again.",
    },
  ],
  [
    "not_authorized",
    { status: 403, message: "You may not change this Space's rules." },
  ],
  [
    "seat_unavailable",
    {
      status: 503,
      message: "The computer that holds this Space's rules cannot be reached.",
    },
  ],
  [
    "recovery_not_safe",
    {
      status: 409,
      message: "The Space's rules cannot be recovered safely right now.",
    },
  ],
  [
    "handoff_pending",
    {
      status: 409,
      message:
        "The Space's rules are moving to another computer; try again after.",
    },
  ],
  [
    "place_owner_required",
    {
      status: 403,
      message: "Only the owner of that computer may change this.",
    },
  ],
  ["storage_failed", "internal_error"],
  [
    "secret_in_rules",
    {
      status: 400,
      message:
        "The change would put a value that looks like a secret, such as an API key, in the Space's rules, which never hold secrets, so nothing changed. Keep secrets in the Space's secrets instead.",
    },
  ],
])

const retention = new Map<string, Answer>([
  ["space_missing", { status: 404, message: "The Space does not exist." }],
  ["root_space_missing", { status: 404, message: "The Space does not exist." }],
  ["root_not_found", { status: 404, message: "The root Task does not exist." }],
  ["task_missing", { status: 404, message: "The Task does not exist." }],
  [
    "job_missing",
    { status: 404, message: "The retention job does not exist." },
  ],
  [
    "preview_missing",
    { status: 404, message: "The retention preview does not exist." },
  ],
  [
    "space_declaration_missing",
    { status: 404, message: "The Space has no retention declaration." },
  ],
  [
    "root_space_binding_missing",
    { status: 404, message: "The Space is not bound to a root Space." },
  ],
  [
    "preview_already_consumed",
    { status: 409, message: "The retention preview was already used." },
  ],
  [
    "preview_stale",
    {
      status: 409,
      message: "The retention preview is out of date; preview again.",
    },
  ],
  [
    "preview_policy_mismatch",
    {
      status: 409,
      message: "The retention policy changed after the preview; preview again.",
    },
  ],
  [
    "run_now_policy_mismatch",
    {
      status: 409,
      message: "The retention policy changed after it was read; read it again.",
    },
  ],
  [
    "declaration_hash_mismatch",
    {
      status: 409,
      message:
        "The Space's declaration changed after it was read; read it again.",
    },
  ],
  [
    "inventory_watermark_mismatch",
    {
      status: 409,
      message:
        "The Space's retained items changed after they were read; read them again.",
    },
  ],
  [
    "space_delete_confirmation_mismatch",
    {
      status: 400,
      message: "The confirmation does not name the Space being deleted.",
    },
  ],
  [
    "main_space_delete_refused",
    { status: 409, message: "Main can't be deleted." },
  ],
  [
    "task_delete_blocked",
    { status: 409, message: "A Task blocks this deletion." },
  ],
  [
    "user_delete_incomplete",
    { status: 409, message: "The account's deletion is not finished." },
  ],
  [
    "root_space_authority_mismatch",
    { status: 403, message: "You may not change retention for this Space." },
  ],
  [
    "retention_authority_invalid",
    { status: 403, message: "You may not change retention for this Space." },
  ],
])

const productPluginStatus = {
  not_found: 404,
  not_installed: 409,
  invalid_command: 400,
  download_failed: 503,
  runtime_busy: 409,
  persistence_failed: 503,
  admin_required: 403,
  managed_policy: 403,
} as const satisfies Record<
  Exclude<ProductPluginLifecycleServiceError["code"], "seat_busy">,
  RefusalStatus
>

const pluginFolderStatus = {
  folder_invalid: 400,
  folder_unreadable: 400,
  folder_not_added: 404,
  plugin_not_in_folder: 409,
  plugin_invalid: 400,
  space_unavailable: 404,
  dependency_missing: 409,
  managed_policy: 403,
} as const satisfies Record<PluginFolderError["code"], RefusalStatus>

const personalMarketplaceStatus = {
  unavailable: 409,
  invalid: 400,
  unreachable: 400,
  not_found: 404,
} as const satisfies Record<PersonalMarketplaceError["code"], RefusalStatus>

const pluginInstall = new Map<PluginInstallRefused["code"], Answer>([
  [
    "not_found",
    { status: 404, message: "The plugin or its Space was not found." },
  ],
  [
    "checksum_mismatch",
    {
      status: 409,
      message:
        "The plugin's package does not match the digest it was listed with.",
    },
  ],
  ["invalid", { status: 400, message: "The plugin change is not valid here." }],
  [
    "not_authorized",
    { status: 403, message: "You may not change this Space's plugins." },
  ],
  [
    "unavailable",
    { status: 503, message: "The plugin cannot be changed right now." },
  ],
  [
    "in_use",
    {
      status: 409,
      message:
        "The plugin is in use, so it was not changed; let that finish first.",
    },
  ],
])

const spaceSecret = new Map<SpaceSecretRefused["code"], Answer>([
  ["not_found", { status: 404, message: "The Space secret does not exist." }],
  [
    "custody_unavailable",
    {
      status: 503,
      message: "The Space's secrets cannot be reached right now.",
    },
  ],
])

const runtimePack = new Map<RuntimePackOperationAuthorityError["code"], Answer>(
  [
    [
      "invalid_composition",
      { status: 400, message: "The Runtime Pack request is not valid." },
    ],
    [
      "wrong_computer",
      { status: 409, message: "The Runtime Pack belongs to another computer." },
    ],
    [
      "policy_refused",
      {
        status: 403,
        message: "The Space's rules do not allow this Runtime Pack.",
      },
    ],
    [
      "grant_refused",
      { status: 403, message: "You may not change this Runtime Pack." },
    ],
  ],
)

const authRefusals = new Map<AuthRefused["code"], Answer>([
  [
    "invalid_credentials",
    { status: 401, message: "The user or the password is wrong." },
  ],
  ["password_required", { status: 400, message: "A password is required." }],
  [
    "password_not_configured",
    { status: 409, message: "This user has no password set." },
  ],
  [
    "setup_complete",
    { status: 409, message: "This Gateway is already set up." },
  ],
  [
    "setup_incomplete",
    { status: 409, message: "This Gateway is not set up yet." },
  ],
  [
    "admin_not_removable",
    { status: 409, message: "The admin cannot be removed." },
  ],
  [
    "admin_not_pausable",
    { status: 409, message: "An admin's access cannot be revoked." },
  ],
  [
    "token_inactive",
    { status: 401, message: "The access token is not active." },
  ],
  [
    "account_missing",
    { status: 404, message: "Your account is not on this computer." },
  ],
  [
    "account_paused",
    { status: 403, message: "Your account is paused on this computer." },
  ],
  [
    "signup_closed",
    {
      status: 403,
      message:
        "This Outer isn't taking new accounts. Ask its admin to let invited people create accounts.",
    },
  ],
])

const mcpServerUnavailable = new Map<McpServerUnavailable["code"], Answer>([
  [
    "server_not_enabled",
    { status: 404, message: "That MCP server is not enabled in this Space." },
  ],
  [
    "server_not_running",
    { status: 404, message: "That MCP server is not running for you." },
  ],
])

const mcpCaller = new Map<McpCallerRefused["code"], Answer>([
  [
    "attempt_ended",
    { status: 409, message: "The Attempt making this call has ended." },
  ],
  [
    "task_not_here",
    {
      status: 404,
      message: "The Task making this call is not on this computer.",
    },
  ],
])

const localContextProvisioning = new Map<
  LocalContextProvisioningError["code"],
  Answer
>([
  [
    "local_context_user_exists",
    { status: 409, message: "An account by that name already exists." },
  ],
  [
    "local_context_deprovisioning_has_remote_history",
    {
      status: 409,
      message:
        "This account has been on another computer, so it cannot be removed here.",
    },
  ],
])

const rootSpaceAccess = new Map<RootSpaceAccessError["code"], Answer>([
  ["forbidden", { status: 403, message: "You may not read this root Task." }],
  ["not_found", { status: 404, message: "The root Task does not exist." }],
  [
    "unavailable",
    { status: 503, message: "The root Task cannot be read right now." },
  ],
])

export const NOT_ON_THIS_COMPUTER_YET = "not_on_this_computer_yet"

const notOnThisComputerYet: Refusal = {
  status: 503,
  code: NOT_ON_THIS_COMPUTER_YET,
  message: "This is not on this computer yet. Try again shortly.",
}

const secretStoreKeyMissing: Refusal = {
  status: 503,
  code: "secret_store_key_missing",
  message:
    "This computer's secret key file is missing, so it cannot read or keep its secrets.",
}

const transcription = new Map<TranscriptionRefused["code"], Answer>([
  [
    "person_mismatch",
    { status: 403, message: "You may transcribe only for yourself." },
  ],
  [
    "person_required",
    { status: 401, message: "Transcription needs a signed-in person." },
  ],
  [
    "service_not_selected",
    {
      status: 409,
      message: "No transcription service is selected for this Space.",
    },
  ],
  ["audio_required", { status: 400, message: "Transcription needs audio." }],
  [
    "service_unavailable",
    {
      status: 409,
      message: "The selected transcription service is not available here.",
    },
  ],
])

const spaceDesignation = new Map<SpaceDesignationRefused["code"], Answer>([
  [
    "setup_not_finished",
    { status: 409, message: "Setup is not finished yet." },
  ],
  [
    "main_does_not_move",
    { status: 409, message: "Main is already chosen, and Main does not move." },
  ],
  ["not_found", { status: 404, message: "You have no Space by that name." }],
  ["not_owned", { status: 409, message: "Main must be a Space you own." }],
  [
    "account_space",
    { status: 409, message: "Your account's own Space is never mounted." },
  ],
  [
    "parent_not_a_bot",
    {
      status: 409,
      message: "A Space mounts only under Main or another of your bots.",
    },
  ],
  [
    "cycle",
    { status: 409, message: "That would mount a Space inside itself." },
  ],
])

const spaceMcpServer = new Map<
  Exclude<SpaceMcpServerRefused["code"], "mcp_server_owner_only">,
  Answer
>([
  [
    "mcp_server_not_found",
    { status: 404, message: "This Space has no MCP server by that name." },
  ],
  [
    "mcp_server_plugin_managed",
    {
      status: 409,
      message: "That MCP server is managed by its plugin, not here.",
    },
  ],
])

const appConnection = new Map<AppConnectionRefused["code"], Answer>([
  [
    "space_not_approved",
    { status: 403, message: "This app is not approved for that Space." },
  ],
  [
    "event_type_invalid",
    {
      status: 400,
      message:
        "An event type is a stable namespaced identifier, like messages.received.",
    },
  ],
  [
    "space_required",
    { status: 400, message: "Remote transport credentials name a Space." },
  ],
  [
    "admin_required",
    {
      status: 403,
      message: "Only an admin makes an app connection for another person.",
    },
  ],
  [
    "person_inactive",
    { status: 409, message: "That person's account is not active." },
  ],
  [
    "tenant_required",
    { status: 400, message: "Approving a pairing names its tenant." },
  ],
  [
    "connection_required",
    { status: 403, message: "This needs an active app connection." },
  ],
  [
    "scope_not_approved",
    { status: 403, message: "This app is not approved for that operation." },
  ],
  [
    "not_a_tool_provider",
    {
      status: 404,
      message: "This Space has no app tool provider by that name.",
    },
  ],
])

const interactionReply = new Map<InteractionReplyRefused["code"], Answer>([
  [
    "request_not_found",
    { status: 404, message: "You have no open request by that id." },
  ],
  [
    "answer_not_taken",
    { status: 409, message: "The request did not take this answer." },
  ],
])

const mcpRequest = new Map<McpRequestRefused["code"], Answer>([
  [
    "task_required",
    { status: 400, message: "This MCP read names the Task that makes it." },
  ],
  [
    "call_not_approved",
    { status: 403, message: "The place did not approve this MCP call." },
  ],
  [
    "read_not_offered",
    {
      status: 403,
      message: "MCP folders and prompts are not offered to Tasks.",
    },
  ],
])

const devicePairing = new Map<DevicePairingRefused["code"], Answer>([
  [
    "request_unavailable",
    { status: 404, message: "That pairing request is not open." },
  ],
  [
    "device_key_revoked",
    {
      status: 409,
      message:
        "This device's key belongs to a revoked connection. Pair again with a new key.",
    },
  ],
])

const appToolProvider = new Map<AppToolProviderRefused["code"], Answer>([
  [
    "provider_not_connected",
    { status: 404, message: "That app tool provider is not connected." },
  ],
  [
    "provider_not_approved",
    {
      status: 403,
      message: "That app tool provider is not approved for this Space.",
    },
  ],
  [
    "tool_not_found",
    { status: 404, message: "That app tool provider has no such tool." },
  ],
])

const spaceSkills = new Map<SpaceSkillsRefused["code"], Answer>([
  [
    "managed_folder_required",
    {
      status: 409,
      message: "This Space's skills need a managed Space folder.",
    },
  ],
  [
    "too_many_skills",
    {
      status: 409,
      message: "This Space holds more skill packages than a Space may.",
    },
  ],
])

const gatewayContext = new Map<GatewayContextRefused["code"], Answer>([
  [
    "context_not_here",
    {
      status: 404,
      message:
        "This computer does not hold that Gateway context at that location.",
    },
  ],
  [
    "challenge_expired",
    { status: 400, message: "The handshake challenge has expired." },
  ],
])

const folderStatus = new Map<SpaceFolderError["code"], RefusalStatus>([
  ["folder_missing", 404],
  ["binding_missing", 404],
  ["managed_path_missing", 404],
  ["folder_revoked", 409],
  ["binding_revoked", 409],
  ["folder_generation_stale", 409],
  ["root_scope_revision_stale", 409],
  ["binding_generation_stale", 409],
  ["workspace_generation_stale", 409],
  ["root_scope_expansion_required", 409],
  ["kind_identifier_collision", 409],
  ["confinement_conflict", 409],
  ["requires_new_task", 409],
  ["ambiguous_primary_folder", 409],
  ["primary_folder_fixed", 409],
  ["folder_head_conflict", 409],
  ["provider_settlement_conflict", 409],
  ["folder_settlement_finalizing", 409],
  ["provider_finalization_required", 409],
  ["folder_action_consent_required", 409],
  ["folder_action_stale_subject", 409],
  ["verification_required", 409],
  ["publication_blocked", 409],
  ["local_clone_consent_required", 409],
  ["local_clone_identity_mismatch", 409],
  ["remote_name_collision", 409],
  ["recovery_required", 409],
  ["space_folder_fixed", 409],
  ["provider_protocol_incompatible", 409],
  ["provider_version_incompatible", 409],
  ["cross_space_folder", 403],
  ["folder_restricted", 403],
  ["root_scope_refused", 403],
  ["workspace_continue_refused", 403],
  ["unregistered_workspace_refused", 403],
  ["folder_authorization_denied", 403],
  ["custody_fetch_unauthorized", 403],
  ["custody_push_refused", 403],
  ["descriptor_invalid", 400],
  ["manifest_invalid", 400],
  ["readonly_not_proved", 400],
  ["folder_writer_unavailable", 503],
  ["provider_unavailable", 503],
  ["kind_unavailable", 503],
  ["storage_insufficient", 503],
  ["credential_binding_unavailable", 503],
  ["folder_action_unavailable", 503],
  ["retryable_outward_failure", 503],
  ["live_diff_unavailable", 503],
])

const journalCommitStatus = {
  secret_detected: 400,
} as const satisfies Record<JournalCommitRefusal["code"], RefusalStatus>

function journalCommitAnswer(
  refusal: JournalCommitRefusal | undefined,
): Refusal | undefined {
  return refusal === undefined
    ? undefined
    : { ...refusal, status: journalCommitStatus[refusal.code] }
}

function refused(
  code: string,
  answer: Answer | undefined,
): Refusal | undefined {
  return answer === undefined ? undefined : { ...answer, code }
}

function executionSelectionRefusalOf(
  failure: GatewayUnknownValue,
): Refusal | undefined {
  if (
    failure instanceof ModelDiscoveryUnavailable ||
    failure instanceof HarnessInstallFailed
  )
    return { status: 503, code: failure.code, message: failure.message }
  if (failure instanceof ModelRouteNotConnected)
    return { status: 409, code: failure.code, message: failure.message }
  return undefined
}

function refusalOf(failure: GatewayUnknownValue): Refusal | undefined {
  if (diskIsFull(failure))
    return {
      status: 503,
      code: "disk_full",
      message: DISK_FULL_REFUSAL,
    }
  if (
    (failure instanceof SpaceFolderError &&
      failure.code === "provider_unavailable") ||
    ((failure instanceof SpaceRulesError ||
      failure instanceof SpaceRulesCommitError) &&
      failure.code === "rules_missing")
  )
    return notOnThisComputerYet
  if (
    failure instanceof SecretStoreOperationError &&
    failure.code === secretStoreKeyMissing.code
  )
    return secretStoreKeyMissing
  if (failure instanceof SpaceModuleMutationRefused)
    return {
      status: 409,
      code: "module_mutation_refused",
      message: "The Space's rules refused this change.",
    }
  if (failure instanceof TaskRowUndecodable)
    return {
      status: 409,
      code: "task_data_undecodable",
      message: "This Task's stored data does not decode, so it cannot be read.",
    }
  if (failure instanceof JournalCommitError)
    return journalCommitAnswer(journalCommitRefusalOf(failure))
  if (failure instanceof JournalEntryUnreadable)
    return {
      status: 409,
      code: "journal_entry_unreadable",
      message:
        "This Journal entry's stored data does not decode, so it cannot be read.",
    }
  if (failure instanceof SpaceOwnerOperationError)
    return refused(failure.code, spaceOwner.get(failure.code))
  if (
    failure instanceof SpaceRulesCommitError ||
    failure instanceof SpaceRulesError
  ) {
    if (failure.code === "managed_policy")
      return { status: 403, code: failure.code, message: failure.message }
    const answer = spaceRules.get(failure.code)
    return answer === "internal_error"
      ? undefined
      : refused(failure.code, answer)
  }
  if (failure instanceof RetentionContractError)
    return refused(failure.code, retention.get(failure.code))
  if (failure instanceof PluginInstallRefused)
    return refused(failure.code, pluginInstall.get(failure.code))
  if (failure instanceof PersonalMarketplaceError)
    return {
      status: personalMarketplaceStatus[failure.code],
      code: failure.code,
      message: failure.message,
    }
  if (failure instanceof PluginFolderError)
    return {
      status: pluginFolderStatus[failure.code],
      code: failure.code,
      message: failure.message,
    }
  if (failure instanceof ProductPluginLifecycleServiceError)
    return failure.code === "seat_busy"
      ? {
          status: 409,
          code: "seat_busy",
          message:
            "Another computer holds what this plugin change needs and has not handed it over; ask again once it answers.",
        }
      : {
          status: productPluginStatus[failure.code],
          code: failure.code,
          message: failure.message,
        }
  if (failure instanceof SpaceSecretRefused)
    return refused(failure.code, spaceSecret.get(failure.code))
  if (failure instanceof RuntimePackOperationAuthorityError)
    return refused(failure.code, runtimePack.get(failure.code))
  if (failure instanceof AuthRefused)
    return failure.code === "password_unchecked"
      ? { status: 503, code: failure.code, message: failure.message }
      : refused(failure.code, authRefusals.get(failure.code))
  if (failure instanceof LocalContextProvisioningError)
    return refused(failure.code, localContextProvisioning.get(failure.code))
  if (failure instanceof PasswordRefused)
    return {
      status: 400,
      code: failure.code,
      message: "The password must be 1 to 1,024 characters.",
    }
  if (failure instanceof RootSpaceAccessError)
    return refused(failure.code, rootSpaceAccess.get(failure.code))
  if (
    failure instanceof TranscriptionRefused &&
    failure.code === "audio_unconvertible"
  )
    return { status: 409, code: failure.code, message: failure.message }
  if (failure instanceof TranscriptionRefused)
    return refused(failure.code, transcription.get(failure.code))
  if (failure instanceof SpaceDesignationRefused)
    return refused(failure.code, spaceDesignation.get(failure.code))
  if (failure instanceof PeerProtocolRefused)
    return {
      status: 409,
      code: failure.refusal.code,
      message: failure.message,
    }
  if (failure instanceof SpaceMcpServerRefused)
    return failure.code === "mcp_server_owner_only"
      ? { status: 403, code: failure.code, message: failure.message }
      : refused(failure.code, spaceMcpServer.get(failure.code))
  if (failure instanceof AppConnectionRefused)
    return refused(failure.code, appConnection.get(failure.code))
  if (failure instanceof InteractionReplyRefused)
    return refused(failure.code, interactionReply.get(failure.code))
  if (failure instanceof McpRequestRefused)
    return refused(failure.code, mcpRequest.get(failure.code))
  if (failure instanceof McpServerUnavailable)
    return refused(failure.code, mcpServerUnavailable.get(failure.code))
  if (failure instanceof McpCallerRefused)
    return refused(failure.code, mcpCaller.get(failure.code))
  if (failure instanceof DevicePairingRefused)
    return failure.code === "roster_unavailable"
      ? { status: 503, code: failure.code, message: failure.message }
      : refused(failure.code, devicePairing.get(failure.code))
  if (failure instanceof AccountInviteRefused)
    return {
      status:
        failure.code === "invite_code_required" ||
        failure.code === "invite_code_invalid"
          ? 403
          : 409,
      code: failure.code,
      message: failure.message,
    }
  if (failure instanceof PairingCodeRefused)
    return {
      status:
        failure.code === "pairing_code_required"
          ? 400
          : failure.code === "pairing_code_invalid"
            ? 403
            : 409,
      code: failure.code,
      message: failure.message,
    }
  if (failure instanceof AppToolProviderRefused)
    return refused(failure.code, appToolProvider.get(failure.code))
  if (failure instanceof SpaceSkillsRefused)
    return refused(failure.code, spaceSkills.get(failure.code))
  if (failure instanceof GatewayContextRefused)
    return refused(failure.code, gatewayContext.get(failure.code))
  if (failure instanceof SpaceFolderError) {
    const status = folderStatus.get(failure.code)
    return status === undefined
      ? undefined
      : {
          status,
          code: failure.code,
          message:
            status === 503
              ? "The Folder is unavailable right now."
              : failure.message,
        }
  }
  if (
    failure instanceof ModelDiscoveryUnavailable ||
    failure instanceof HarnessInstallFailed ||
    failure instanceof ModelRouteNotConnected
  )
    return executionSelectionRefusalOf(failure)
  if (failure instanceof RequestAnswerRefused)
    return {
      status: 400,
      code: "answer_refused",
      message: "The request does not take this answer.",
    }
  return undefined
}

function refusalInCauses(
  failure: GatewayUnknownValue,
  refusalAt: (failure: GatewayUnknownValue) => Refusal | undefined,
): Refusal | undefined {
  let current = failure
  let outermost: Refusal | undefined
  for (let depth = 0; depth < 8; depth++) {
    const found = refusalAt(current)
    if (found === notOnThisComputerYet || found === secretStoreKeyMissing)
      return found
    outermost ??= found
    if (!Predicate.hasProperty(current, "cause")) break
    current = current.cause
  }
  return outermost
}

export function domainRefusal(
  failure: GatewayUnknownValue,
): Refusal | undefined {
  return refusalInCauses(failure, refusalOf)
}

export function journalCommitRefusal(
  failure: GatewayUnknownValue,
): Refusal | undefined {
  return journalCommitAnswer(journalCommitRefusalIn(failure))
}

export function executionSelectionRefusal(
  failure: GatewayUnknownValue,
): Refusal | undefined {
  return refusalInCauses(failure, executionSelectionRefusalOf)
}
