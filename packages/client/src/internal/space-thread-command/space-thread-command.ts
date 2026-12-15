import {
  ServedPortRefSchema,
  ServedPortViewSchema,
} from "@outer/gate/contracts/served-port"
import { SpacePlaceRunningSchema } from "@outer/gate/contracts/computer-setup"
import {
  JoinTokenCreatedSchema,
  JoinTokenCreateInputSchema,
} from "@outer/gate/contracts/joined-place"
import {
  JoinedSharedSpaceJoinInputSchema,
  JoinedSharedSpaceSchema,
  SharedSpaceAccountsResponseSchema,
  SharedSpaceInviteCreatedSchema,
  SharedSpaceInviteCreateInputSchema,
  SharedSpaceMemberSchema,
  SharedSpaceMemberUpdateInputSchema,
  SharedSpaceSharingOverviewSchema,
} from "@outer/gate/contracts/shared-spaces"
import {
  SpaceThreadAskAnswerFields,
  SpaceThreadConfigDraftSubmitFields,
  spaceThreadAskAnswerIssue,
} from "#internal/space-thread-contract"
import { ConfigDraftSubmittedSchema } from "@outer/gate/contracts/config-draft"
import { CurrentLocationSchema } from "@outer/gate/contracts/current-location"
import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import {
  SpaceExecutionSetupSchema,
  SpaceMessageActionOperationSchema,
} from "@outer/gate/contracts/space-messages"
import { VmSetupStatusSchema } from "@outer/gate/contracts/vm-setup"
import { PlaceIdSchema } from "@outer/gate/contracts/place"
import { SpaceIdentityPatchSchema } from "@outer/gate/contracts/spaces"
import { Schema } from "effect"
import { MessageDiffFileSchema } from "@outer/gate/contracts/task-files"
import {
  RuntimeRpcSpaceFollowParamsSchema,
  SpaceViewChangeSchema,
  TaskReplyTypingSchema,
  SpaceStartupChangedSchema,
} from "@outer/gate/contracts/runtime-rpc"
import {
  SpaceThreadAppSchema,
  SpaceThreadDocumentsSchema,
  SpaceThreadPluginViewPageSchema,
  SpaceThreadPluginViewsSchema,
  SpaceThreadHistoryPageSchema,
  SpaceThreadMessageTargetSchema,
  SpaceThreadParticipantSchema,
  SpaceThreadReactionSchema,
  SpaceThreadReplySchema,
  SpaceThreadFolderSchema,
  SpaceThreadRootSchema,
  SpaceThreadRoutineSchema,
  SpaceThreadTranscriptSchema,
} from "#internal/space-thread-contract"
import {
  OuterClientSpaceThreadUnavailable,
  SpaceActivitySchema,
  SpaceJoinedPlacesSchema,
  SpaceThreadMessageFileSchema,
} from "#internal/space-thread"

const SpaceThreadSentFileSchema = Schema.Struct({
  fileName: Schema.NonEmptyString,
  mediaType: Schema.NonEmptyString,
  blob: Schema.instanceOf(Blob),
})
export type SpaceThreadSentFile = typeof SpaceThreadSentFileSchema.Type

export const SpaceThreadCommandSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("react"),
    space: OuterNameSchema,
    messageId: Schema.NonEmptyString,
    target: Schema.optional(SpaceThreadMessageTargetSchema),
    emoji: Schema.NonEmptyString.check(Schema.isMaxLength(32)),
    task: Schema.optional(Schema.NonEmptyString),
    requestId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("identity_settings"),
    space: OuterNameSchema,
    patch: SpaceIdentityPatchSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("read_execution_settings"),
    space: OuterNameSchema,
    after: Schema.optional(Schema.Number),
    models: Schema.optional(Schema.Literal("all")),
    connections: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("execution_settings"),
    space: OuterNameSchema,
    operation: SpaceMessageActionOperationSchema,
    models: Schema.optional(Schema.Literal("all")),
  }),
  Schema.Struct({
    kind: Schema.Literal("read"),
    space: OuterNameSchema,
    composing: Schema.optional(Schema.Array(TaskReplyTypingSchema)),
    startups: Schema.optional(Schema.Array(SpaceStartupChangedSchema)),
    changes: Schema.optional(Schema.Array(SpaceViewChangeSchema)),
    live: Schema.optional(Schema.Boolean),
    follows: Schema.optional(Schema.Boolean),
    children: Schema.optional(Schema.Literal("later")),
    open: Schema.optional(Schema.Array(Schema.NonEmptyString)),
    mention: Schema.optional(Schema.String),
    tasks: Schema.optional(
      Schema.Struct({
        "waiting-on-you": Schema.optional(Schema.Int),
        working: Schema.optional(Schema.Int),
        scheduled: Schema.optional(Schema.Int),
        idle: Schema.optional(Schema.Int),
        completed: Schema.optional(Schema.Int),
        deferred: Schema.optional(Schema.Int),
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("subtree"), space: OuterNameSchema }),
  Schema.Struct({
    kind: Schema.Literal("space_activity"),
    since: Schema.optional(
      Schema.Struct({
        activity: SpaceActivitySchema,
        running: Schema.Array(Schema.NonEmptyString),
        messages: Schema.Array(Schema.NonEmptyString),
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("folders"), space: OuterNameSchema }),
  Schema.Struct({ kind: Schema.Literal("routines"), space: OuterNameSchema }),
  Schema.Struct({
    kind: Schema.Literal("routine_thread"),
    space: OuterNameSchema,
    taskId: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("documents"), space: OuterNameSchema }),
  Schema.Struct({
    kind: Schema.Literal("plugin_views"),
    space: OuterNameSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin_view_page"),
    space: OuterNameSchema,
    pluginId: Schema.NonEmptyString,
    pageId: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("apps"), space: OuterNameSchema }),
  Schema.Struct({
    kind: Schema.Literal("set_app_enabled"),
    space: OuterNameSchema,
    pluginId: Schema.NonEmptyString,
    enabled: Schema.Boolean,
    accounts: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  }),
  Schema.Struct({
    kind: Schema.Literal("detach_folder"),
    space: OuterNameSchema,
    folderId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("vm_setup_status"),
    space: OuterNameSchema,
    placeId: PlaceIdSchema,
    computer: Schema.optional(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("served_port"),
    port: ServedPortRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("place_running"),
    space: OuterNameSchema,
    placeId: PlaceIdSchema,
    computer: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("joined_places"),
    space: OuterNameSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("make_place_token"),
    space: OuterNameSchema,
    token: JoinTokenCreateInputSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("revoke_place_token"),
    space: OuterNameSchema,
    tokenId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("release_joined_place"),
    space: OuterNameSchema,
    placeId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("place_administrator_password"),
    space: OuterNameSchema,
    placeId: PlaceIdSchema,
    computer: Schema.optional(Schema.NonEmptyString),
    password: Schema.Redacted(Schema.String),
    models: Schema.optional(Schema.Literal("all")),
  }),
  Schema.Struct({
    kind: Schema.Literal("history"),
    space: OuterNameSchema,
    before: Schema.NonEmptyString,
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("send"),
    space: OuterNameSchema,
    body: Schema.String,
    location: Schema.optional(CurrentLocationSchema),
    files: Schema.optional(Schema.Array(SpaceThreadSentFileSchema)),
    reply: Schema.optional(SpaceThreadReplySchema),
    requestId: Schema.NonEmptyString,
    task: Schema.optional(Schema.NonEmptyString),
    reopen: Schema.optional(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("answer_ask"),
    ...SpaceThreadAskAnswerFields,
  }).check(Schema.makeFilter(spaceThreadAskAnswerIssue)),
  Schema.Struct({
    kind: Schema.Literal("submit_config_draft"),
    ...SpaceThreadConfigDraftSubmitFields,
  }),
  Schema.Struct({
    kind: Schema.Literal("call_start"),
    space: OuterNameSchema,
    requestId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("call_secure_address"),
    space: OuterNameSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("call_attempt"),
    space: OuterNameSchema,
    taskId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("call_media"),
    space: OuterNameSchema,
    taskId: Schema.NonEmptyString,
    attemptId: Schema.NonEmptyString,
    sdp: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("call_stop"),
    space: OuterNameSchema,
    taskId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("settle_task"),
    space: OuterNameSchema,
    taskId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("cancel_task"),
    space: OuterNameSchema,
    taskId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("end_wait"),
    space: OuterNameSchema,
    taskId: Schema.NonEmptyString,
    triggerKey: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("message_file"),
    taskId: Schema.NonEmptyString,
    sha256: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("message_diff"),
    taskId: Schema.NonEmptyString,
    sha256: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("message_diff_part"),
    taskId: Schema.NonEmptyString,
    sha256: Schema.NonEmptyString,
    index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    kind: Schema.Literal("sharing_overview"),
    space: OuterNameSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("create_space_invite"),
    space: OuterNameSchema,
    invite: SharedSpaceInviteCreateInputSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("revoke_space_invite"),
    space: OuterNameSchema,
    inviteId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("update_space_member"),
    space: OuterNameSchema,
    memberId: Schema.NonEmptyString,
    patch: SharedSpaceMemberUpdateInputSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("join_shared_space"),
    join: JoinedSharedSpaceJoinInputSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("leave_shared_space"),
    spaceId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("shared_space_accounts"),
    spaceId: Schema.NonEmptyString,
  }),
])
export type SpaceThreadCommand = typeof SpaceThreadCommandSchema.Type

const SpaceThreadTypingScopeSchema = Schema.Struct({
  runningRoots: Schema.Array(Schema.String),
  committed: Schema.Array(Schema.String),
  participant: SpaceThreadParticipantSchema,
})
export type SpaceThreadTypingScope = typeof SpaceThreadTypingScopeSchema.Type

export const SpaceThreadResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("reacted"),
    reactions: Schema.Array(SpaceThreadReactionSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("settings_updated") }),
  Schema.Struct({
    kind: Schema.Literal("setup"),
    setup: SpaceExecutionSetupSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("transcript"),
    transcript: SpaceThreadTranscriptSchema,
    spaces: Schema.Array(Schema.NonEmptyString),
    spaceIds: Schema.Array(Schema.NonEmptyString),
    typingScope: SpaceThreadTypingScopeSchema,
    entryTaskIds: Schema.Array(Schema.NonEmptyString),
    followReset: Schema.Boolean,
    childrenLater: Schema.optional(Schema.Boolean),
    follow: Schema.Struct({
      spaces: RuntimeRpcSpaceFollowParamsSchema.fields.spaces,
      scope: RuntimeRpcSpaceFollowParamsSchema.fields.scope,
      window: RuntimeRpcSpaceFollowParamsSchema.fields.window,
      threads: RuntimeRpcSpaceFollowParamsSchema.fields.threads,
      tasks: RuntimeRpcSpaceFollowParamsSchema.fields.tasks,
      contents: RuntimeRpcSpaceFollowParamsSchema.fields.contents,
      held: RuntimeRpcSpaceFollowParamsSchema.fields.held,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("subtree"),
    spaces: Schema.Array(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("space_activity"),
    activity: SpaceActivitySchema,
    watched: Schema.Array(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("history"),
    page: SpaceThreadHistoryPageSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("sent") }),
  Schema.Struct({ kind: Schema.Literal("answered") }),
  Schema.Struct({ kind: Schema.Literal("awaiting") }),
  Schema.Struct({
    kind: Schema.Literal("config_draft_submitted"),
    submitted: ConfigDraftSubmittedSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("vm_setup_status"),
    status: VmSetupStatusSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("place_running"),
    running: SpacePlaceRunningSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("joined_places"),
    joined: SpaceJoinedPlacesSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("place_token_made"),
    made: JoinTokenCreatedSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("served_port"),
    view: ServedPortViewSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folders"),
    folders: Schema.Array(SpaceThreadFolderSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("routines"),
    routines: Schema.Array(SpaceThreadRoutineSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("routine_thread"),
    root: SpaceThreadRootSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("documents"),
    documents: SpaceThreadDocumentsSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin_views"),
    views: SpaceThreadPluginViewsSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin_view_page"),
    page: SpaceThreadPluginViewPageSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("apps"),
    apps: Schema.Array(SpaceThreadAppSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("call_started"),
    taskId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("call_secure_address"),
    origin: Schema.optional(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("call_attempt"),
    attemptId: Schema.optional(Schema.NonEmptyString),
    ended: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("call_answer"),
    sdp: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("call_stopped") }),
  Schema.Struct({ kind: Schema.Literal("task_settled") }),
  Schema.Struct({ kind: Schema.Literal("task_canceled") }),
  Schema.Struct({ kind: Schema.Literal("wait_ended") }),
  Schema.Struct({
    kind: Schema.Literal("message_file"),
    file: SpaceThreadMessageFileSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("message_diff"),
    files: Schema.Array(MessageDiffFileSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("message_diff_part"),
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("sharing_overview"),
    overview: SharedSpaceSharingOverviewSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space_invite_created"),
    created: SharedSpaceInviteCreatedSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space_member_updated"),
    member: SharedSpaceMemberSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("shared_space_joined"),
    space: JoinedSharedSpaceSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("shared_space_left"),
    spaceId: Schema.NonEmptyString,
    left: Schema.Literal(true),
  }),
  Schema.Struct({
    kind: Schema.Literal("shared_space_accounts"),
    accounts: SharedSpaceAccountsResponseSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientSpaceThreadUnavailable,
  }),
])
export type SpaceThreadResult = typeof SpaceThreadResultSchema.Type
