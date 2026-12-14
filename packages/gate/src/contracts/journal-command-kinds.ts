import { Schema } from "effect"
import { AdmitSubmissionTaskPlanSchema } from "@outer/gate/contracts/admit-submission"
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import {
  ConversationReactionInputSchema,
  TaskDeliverySchema,
} from "@outer/gate/contracts/message-send"
import {
  PlaceFeatureSchema,
  PlaceInstanceScopeSchema,
  RecordedTaskPlaceRequestSchema,
  TaskPlaceChoiceSchema,
  TaskPlacePreferenceSchema,
} from "@outer/gate/contracts/place"
import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import { FolderCommitsMadeSchema } from "@outer/gate/contracts/folder-commits"
import {
  FleetFactEnvelopeSchema,
  FleetHeldStreamsSchema,
  FleetOwnerRefSchema,
} from "@outer/gate/contracts/fleet-fact"
import { FleetFactSyncRangesResponseSchema } from "@outer/gate/contracts/fleet-fact-sync"
import { AttemptStartInputSchema } from "@outer/gate/contracts/invocation"
import { JournalContentObjectSchema } from "@outer/gate/contracts/journal"
import {
  PLACE_PROVISION_COMMAND,
  SPACE_WARM_COMMAND,
  TASK_SOURCE_EVENT_COMMAND,
} from "@outer/gate/contracts/journal-command"
import { SpaceMountRefSchema } from "@outer/gate/contracts/space-refs"
import {
  FolderCommitOperationItemSchema,
  FolderChangePathSchema,
  FolderMergePreviewHistorySchema,
  SpaceFolderVersionSchema,
  FolderCommitOperationSchema,
} from "@outer/gate/contracts/space-folders"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { ContextIdentityOwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  SpaceSubtreeDelegatedConsequenceSchema,
  SpaceSubtreePlacesSchema,
} from "@outer/gate/contracts/space-subtree-command"
import {
  AuthoredSubmissionSchema,
  TaskOriginKindSchema,
  TaskResultValueSchema,
  TaskReturnToSchema,
  TaskSettlementSchema,
  TaskSpaceReadersSchema,
} from "@outer/gate/contracts/task"
import {
  type TaskCommand,
  TaskCommandRefusal,
  TaskCommandSchema,
  TaskSnapshotSchema,
  type TaskVerbCommand,
  TaskVerbCommandSchema,
} from "@outer/gate/contracts/task-commands"
import { RelayedTaskTriggerEventSchema } from "@outer/gate/contracts/task-trigger"
import {
  TaskForkedTurnSchema,
  TaskToolsSchema,
} from "@outer/gate/contracts/task-execution"
import {
  ForwardedTurnSchema,
  TaskFileHandoffSchema,
} from "@outer/gate/contracts/task-files"
import { TaskCreateTreesSchema } from "@outer/gate/contracts/task-graph"
import {
  TaskBusyRefusalCode,
  TaskWhenBusySchema,
} from "@outer/gate/contracts/task-intake"
import {
  TaskEvidenceRefSchema,
  TaskRefSchema,
} from "@outer/gate/contracts/task-refs"

export const DELEGATED_TASK_COMMAND_SCHEMA_VERSION =
  "delegated-task-command.v1" as const
export const PLACE_PROVISION_COMMAND_SCHEMA_VERSION =
  "place-provision-command.v1" as const
export const SPACE_WARM_COMMAND_SCHEMA_VERSION =
  "space-warm-command.v1" as const
export const TASK_SOURCE_EVENT_COMMAND_SCHEMA_VERSION =
  "task-source-event-command.v1" as const
export const FOLDER_MERGE_COMMAND_SCHEMA_VERSION =
  "folder-merge-command.v1" as const
export const COPY_MERGE_COMMAND_SCHEMA_VERSION =
  "copy-merge-command.v1" as const
export const CONVERSATION_REACT_COMMAND_SCHEMA_VERSION =
  "conversation-react-command.v1" as const
export const MEMBER_DELIVERED_SCHEMA_VERSION = "member-delivered.v1" as const
export const MEMBER_TURN_SCHEMA_VERSION = "member-turn.v1" as const
export const REQUEST_ANSWER_COMMAND_SCHEMA_VERSION =
  "request-answer-command.v1" as const
export const REQUEST_TASK_ANSWER_COMMAND_SCHEMA_VERSION =
  "request-task-answer-command.v1" as const
export const SEAT_HANDOFF_COMMAND_SCHEMA_VERSION =
  "seat-handoff-command.v1" as const
export const SPACE_RULES_CHANGE_COMMAND_SCHEMA_VERSION =
  "space-rules-change-command.v1" as const
export const TASK_ASK_SCHEMA_VERSION = "task-ask.v1" as const
export const TASK_COMMAND_RELAY_SCHEMA_VERSION =
  "task-command-relay.v1" as const
export const TASK_RUN_COMMAND_SCHEMA_VERSION = "task-run-command.v1" as const
export const TASK_RAISE_COMMAND_SCHEMA_VERSION =
  "task-raise-command.v1" as const
export const TASK_RAISE_DECIDE_COMMAND_SCHEMA_VERSION =
  "task-raise-decide-command.v1" as const

const NonEmpty = Schema.Trim.check(Schema.isMinLength(1))

export const DELEGATED_TASK_COMMAND = "task.delegate"

export const DelegatedTaskCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(DELEGATED_TASK_COMMAND_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  author: ContextIdentityOwnerPrincipalRefSchema,
  source: Schema.Struct({
    taskId: Schema.NonEmptyString,
    rootRef: TaskRefSchema,
    spaceId: Schema.NonEmptyString,
  }),
  targetSpaceId: Schema.NonEmptyString,
  mountRef: SpaceMountRefSchema,
  taskId: Schema.NonEmptyString,
  intoRoot: Schema.optional(
    Schema.Struct({
      rootId: Schema.NonEmptyString,
      parentTaskId: Schema.optional(Schema.NonEmptyString),
    }),
  ),
  title: Schema.optional(Schema.NonEmptyString),
  request: Schema.NonEmptyString,
  consequence: Schema.NullOr(SpaceSubtreeDelegatedConsequenceSchema),
  places: Schema.NullOr(SpaceSubtreePlacesSchema),
  instance: Schema.optional(
    Schema.NullOr(PlaceInstanceScopeSchema).annotate({
      description:
        "The instance a delegating Task chose before each place declared whether its Tasks share one. Nothing reads it; it is accepted so those commands still decode.",
    }),
  ),
  authorityExpiresAt: Schema.NullOr(Schema.NonEmptyString),
  requestedAt: Schema.NonEmptyString,
  readRestriction: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  tools: Schema.optional(TaskToolsSchema),
  replyOnly: Schema.optional(Schema.Boolean),
  trees: Schema.optional(TaskCreateTreesSchema),
  forkedConversation: Schema.optional(Schema.Array(TaskForkedTurnSchema)),
  fileHandoff: Schema.optional(TaskFileHandoffSchema),
  forwarded: Schema.optional(Schema.Array(ForwardedTurnSchema)),
  audience: Schema.Array(TaskSpaceReadersSchema).check(Schema.isMinLength(1)),
})
export type DelegatedTaskCommand = Schema.Schema.Type<
  typeof DelegatedTaskCommandSchema
>

export const DelegatedTaskResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("admitted"),
    taskId: Schema.NonEmptyString,
    rootId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.NonEmptyString,
    message: Schema.String,
  }),
])
export type DelegatedTaskResult = Schema.Schema.Type<
  typeof DelegatedTaskResultSchema
>

export const TaskReturnMetadataSchema = Schema.Struct({
  sourceTaskId: Schema.NonEmptyString,
  sourceRootRef: TaskRefSchema,
  sourceEntryId: Schema.NonEmptyString,
  sourceResultRef: Schema.NonEmptyString,
  returnTo: TaskReturnToSchema,
  settlement: TaskSettlementSchema,
  contentKey: Schema.NonEmptyString,
  readRestriction: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  readers: Schema.optional(Schema.Array(TaskSpaceReadersSchema)),
  refusal: Schema.optional(
    Schema.Struct({ code: Schema.NonEmptyString, message: Schema.String }),
  ),
  values: Schema.optional(Schema.Array(TaskResultValueSchema)),
})
export const TaskReturnSchema = Schema.Struct({
  ...TaskReturnMetadataSchema.fields,
  body: Schema.String,
})
export const TaskReturnDeliverySchema = Schema.Struct({
  ...TaskReturnSchema.fields,
  valueContent: Schema.optional(Schema.Array(JournalContentObjectSchema)),
})
export type TaskReturn = Schema.Schema.Type<typeof TaskReturnSchema>

export const REQUEST_ANSWER_COMMAND = "request.answer"

export const RequestAnswerCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(REQUEST_ANSWER_COMMAND_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  requestId: Schema.NonEmptyString,
  requestTaskId: Schema.NonEmptyString,
  askingTaskId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  answerer: ContextIdentityOwnerPrincipalRefSchema,
  response: Schema.JsonObject,
})
export type RequestAnswerCommand = Schema.Schema.Type<
  typeof RequestAnswerCommandSchema
>

export const RequestAnswerRefusalCodeSchema = Schema.Literals([
  "not_answerer",
  "not_found",
  "not_addressed",
  "answer_refused",
])

export const RequestAnswerResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("answered"),
    requestId: Schema.NonEmptyString,
    requestTaskId: Schema.NonEmptyString,
    taskId: Schema.NonEmptyString,
    rootId: Schema.NonEmptyString,
    spaceId: Schema.NonEmptyString,
    answeredAt: Schema.NonEmptyString,
    replayed: Schema.Boolean,
    answerRef: TaskEvidenceRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: RequestAnswerRefusalCodeSchema,
    message: Schema.NonEmptyString,
  }),
])
export type RequestAnswerResult = Schema.Schema.Type<
  typeof RequestAnswerResultSchema
>

export const REQUEST_TASK_ANSWER_COMMAND = "request.answer.task"

export const RequestTaskAnswerCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(REQUEST_TASK_ANSWER_COMMAND_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  requestId: Schema.NonEmptyString,
  requestTaskId: Schema.NonEmptyString,
  askingTaskId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  person: ContextIdentityOwnerPrincipalRefSchema,
  answeringTaskId: Schema.NonEmptyString,
  answeringAttemptId: Schema.NonEmptyString,
  response: Schema.JsonObject,
})
export type RequestTaskAnswerCommand = Schema.Schema.Type<
  typeof RequestTaskAnswerCommandSchema
>

export const RequestTaskAnswerResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("answered"),
    requestTaskId: Schema.NonEmptyString,
    askingTaskId: Schema.NonEmptyString,
    answeredAt: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals(["not_answerer", "not_found", "answer_refused"]),
    message: Schema.NonEmptyString,
  }),
])
export type RequestTaskAnswerResult = Schema.Schema.Type<
  typeof RequestTaskAnswerResultSchema
>

export const TASK_COMMAND_RELAY = "task.command.relay"

export const TaskCommandSenderSchema = Schema.Literals(["person", "runtime"])
export type TaskCommandSender = Schema.Schema.Type<
  typeof TaskCommandSenderSchema
>

export const RelayedCommandSchema = Schema.Union([
  TaskCommandSchema,
  TaskVerbCommandSchema,
])
export type RelayedCommand = TaskCommand | TaskVerbCommand

export const TaskCommandRelayPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_COMMAND_RELAY_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  rootId: Schema.NonEmptyString,
  taskId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  person: ContextIdentityOwnerPrincipalRefSchema,
  sentBy: TaskCommandSenderSchema,
  command: RelayedCommandSchema,
})

export const TaskCommandRelayResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("decided"),
    taskTree: TaskSnapshotSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Union([
      TaskCommandRefusal.fields.code,
      Schema.Literal(TaskBusyRefusalCode),
    ]),
    message: Schema.NonEmptyString,
  }),
])
export type TaskCommandRelayResult = Schema.Schema.Type<
  typeof TaskCommandRelayResultSchema
>

export const CONVERSATION_REACT_COMMAND = "conversation.react"

export const ConversationReactCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(CONVERSATION_REACT_COMMAND_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  rootId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  person: ContextIdentityOwnerPrincipalRefSchema,
  reaction: ConversationReactionInputSchema,
})
export type ConversationReactCommand = Schema.Schema.Type<
  typeof ConversationReactCommandSchema
>

export const ConversationReactResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("reacted") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals(["not_reactor", "message_not_found"]),
    message: Schema.NonEmptyString,
  }),
])
export type ConversationReactResult = Schema.Schema.Type<
  typeof ConversationReactResultSchema
>

export const TASK_RAISE_COMMAND = "task.raise"

export const TaskRaiseCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_RAISE_COMMAND_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  taskId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  person: ContextIdentityOwnerPrincipalRefSchema,
  summary: Schema.NonEmptyString,
  key: Schema.NonEmptyString,
}).annotate({
  description:
    "A problem a computer found for a Task another computer holds, such as a Folder change it kept outside the Folder: the holder raises it from that Task to the person once, as if it had found it itself.",
})
export type TaskRaiseCommand = Schema.Schema.Type<typeof TaskRaiseCommandSchema>

export const TaskRaiseResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("raised") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
])
export type TaskRaiseResult = Schema.Schema.Type<typeof TaskRaiseResultSchema>

export const TASK_RAISE_DECIDE_COMMAND = "task.raise.decide"

export const TaskRaiseDecideCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_RAISE_DECIDE_COMMAND_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  raiseId: Schema.NonEmptyString,
  raiserTaskId: Schema.NonEmptyString,
  catcherTaskId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  person: ContextIdentityOwnerPrincipalRefSchema,
  outcome: Schema.Literals(["handled", "passed_on"]),
  reason: Schema.optional(Schema.String),
  to: Schema.optional(Schema.NonEmptyString),
  at: Schema.NonEmptyString,
}).annotate({
  description:
    "A catcher's decision on a raise whose raising Task is held by another computer: the holder records the decision on the raising Task's stream and routes it on if passed on.",
})
export type TaskRaiseDecideCommand = Schema.Schema.Type<
  typeof TaskRaiseDecideCommandSchema
>

export const TaskRaiseDecideResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("decided") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.NonEmptyString,
    message: Schema.NonEmptyString,
  }),
])
export type TaskRaiseDecideResult = Schema.Schema.Type<
  typeof TaskRaiseDecideResultSchema
>

export const MEMBER_TURN_COMMAND = "member.turn"

export const MemberTurnAddressSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("space"), spaceId: NonEmpty }),
  Schema.Struct({
    kind: Schema.Literal("new_root"),
    spaceId: NonEmpty,
    rootMetadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: NonEmpty,
    lineage: Schema.optional(
      Schema.Struct({
        taskId: NonEmpty,
        relation: Schema.Literals(["branch", "continuation"]),
      }),
    ),
  }),
])

export const MemberTurnSchema = Schema.Struct({
  key: NonEmpty,
  to: MemberTurnAddressSchema,
  origin: Schema.Struct({
    kind: TaskOriginKindSchema,
    source: NonEmpty,
    metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  sentBy: Schema.Literals(["person", "runtime"]),
  submission: AuthoredSubmissionSchema,
  requestedAt: NonEmpty,
  start: Schema.Struct({ kind: Schema.Literals(["agent", "none"]) }),
  title: Schema.optional(NonEmpty),
  call: Schema.optional(Schema.Literal(true)),
  executionSelection: Schema.optional(ExecutionSelectionTupleSchema),
  place: Schema.optional(RecordedTaskPlaceRequestSchema),
  whenBusy: Schema.optional(TaskWhenBusySchema),
  evidenceRefs: Schema.optional(Schema.Array(TaskEvidenceRefSchema)),
  taskMetadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
export type MemberTurn = Schema.Codec.Encoded<typeof MemberTurnSchema>

export const MemberTurnPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(MEMBER_TURN_SCHEMA_VERSION),
  commandId: NonEmpty,
  spaceId: NonEmpty,
  addressedTaskId: Schema.optional(NonEmpty),
  person: ContextIdentityOwnerPrincipalRefSchema,
  turn: MemberTurnSchema,
})

export const MemberTurnRefusalCodeSchema = Schema.Literals([
  "refused",
  "conflict",
  "setup_not_finished",
  TaskBusyRefusalCode,
])

export const MemberTurnResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("decided"),
    outcome: Schema.Struct({
      kind: Schema.Literals(["task_created", "task_steered"]),
      spaceId: NonEmpty,
      spaceSlug: NonEmpty,
      rootId: NonEmpty,
      taskId: NonEmpty,
      admittedAt: NonEmpty,
      replayed: Schema.Boolean,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: MemberTurnRefusalCodeSchema,
    message: Schema.NonEmptyString,
  }),
])
export type MemberTurnResult = Schema.Schema.Type<typeof MemberTurnResultSchema>

export const MEMBER_DELIVERED_COMMAND = "member.delivered"

export const MemberDeliveredPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(MEMBER_DELIVERED_SCHEMA_VERSION),
  commandId: NonEmpty,
  spaceId: NonEmpty,
  person: ContextIdentityOwnerPrincipalRefSchema,
  taskId: NonEmpty,
  toolCallId: NonEmpty,
  channel: NonEmpty,
  thread: NonEmpty,
  platformMessageId: NonEmpty,
})
export type MemberDelivered = Omit<
  Schema.Schema.Type<typeof MemberDeliveredPayloadSchema>,
  "schemaVersion" | "commandId" | "person"
>

export const MemberDeliveredResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("recorded"), entryId: NonEmpty }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
])
export type MemberDeliveredResult = Schema.Schema.Type<
  typeof MemberDeliveredResultSchema
>

export const SEAT_HANDOFF_COMMAND = "fleet.seat.handoff"
export const SPACE_RULES_CHANGE_COMMAND = "space.rules.change"
export const TASK_RUN_COMMAND = "fleet.task.run"

export const TaskRunCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_RUN_COMMAND_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  owner: FleetOwnerRefSchema,
  spaceId: Schema.NonEmptyString,
  taskId: Schema.NonEmptyString,
  attemptId: Schema.NonEmptyString,
  requester: ComputerIdentityRefSchema,
  target: ComputerIdentityRefSchema,
  seatTransitionId: Schema.NonEmptyString,
  place: TaskPlaceChoiceSchema,
  needs: Schema.Array(PlaceFeatureSchema),
  start: AttemptStartInputSchema,
})
export type TaskRunCommand = Schema.Schema.Type<typeof TaskRunCommandSchema>

export const TaskRunAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("can_take"),
    held: Schema.optionalKey(FleetHeldStreamsSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("not_ready"),
    message: Schema.NonEmptyString,
  }).annotate({
    description:
      "The place is on this computer but not ready to take a Task yet, with what it waits for; the asking computer keeps the request and asks again.",
  }),
])
export type TaskRunAnswer = Schema.Schema.Type<typeof TaskRunAnswerSchema>

export const TaskRunCarriedRecordsSchema = Schema.Struct({
  ranges: Schema.Array(FleetFactSyncRangesResponseSchema),
}).annotate({
  description:
    "The Task's records the receiving computer said it lacks, as signed ranges the sending computer made for it, so it admits them as a pull would without asking for them.",
})
export type TaskRunCarriedRecords = Schema.Schema.Type<
  typeof TaskRunCarriedRecordsSchema
>

export const TaskRunResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("running"),
    attemptId: Schema.NullOr(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("not_delivered"),
    message: Schema.NonEmptyString,
  }),
])
export type TaskRunResult = Schema.Schema.Type<typeof TaskRunResultSchema>

export const SeatHandoffCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SEAT_HANDOFF_COMMAND_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  family: Schema.Literals(["folder", "task"]),
  objectId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  owner: FleetOwnerRefSchema,
  requester: ComputerIdentityRefSchema,
  holder: ComputerIdentityRefSchema,
  holderEpoch: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  seatTransitionId: Schema.NonEmptyString,
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type SeatHandoffCommand = Schema.Schema.Type<
  typeof SeatHandoffCommandSchema
>

export const SeatHandoffResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("handed_off"),
    parkFactId: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("seat_changed"),
    message: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
])
export type SeatHandoffResult = Schema.Schema.Type<
  typeof SeatHandoffResultSchema
>

export const SpaceRulesChangeAuthorSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("person"),
    contextIdentityId: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("system") }),
])
export type SpaceRulesChangeAuthor = Schema.Schema.Type<
  typeof SpaceRulesChangeAuthorSchema
>

export const SpaceRulesChangeCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_RULES_CHANGE_COMMAND_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  owner: FleetOwnerRefSchema,
  requester: ComputerIdentityRefSchema,
  holder: ComputerIdentityRefSchema,
  author: SpaceRulesChangeAuthorSchema,
  text: Schema.String,
  instructions: Schema.NullOr(
    Schema.Struct({ content: Schema.NullOr(Schema.String) }),
  ),
  files: Schema.Array(
    Schema.Struct({
      path: Schema.NonEmptyString,
      content: Schema.NullOr(Schema.String),
    }),
  ),
  base: Schema.NullOr(Schema.Struct({ digest: Schema.NullOr(Schema.String) })),
  baseVersionId: Schema.NonEmptyString,
  replayOf: Schema.NullOr(Schema.NonEmptyString),
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type SpaceRulesChangeCommand = Schema.Schema.Type<
  typeof SpaceRulesChangeCommandSchema
>

export const SpaceRulesChangeResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("committed"),
    versionId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.NonEmptyString,
    message: Schema.NonEmptyString,
  }),
])
export type SpaceRulesChangeResult = Schema.Schema.Type<
  typeof SpaceRulesChangeResultSchema
>

export const FOLDER_MERGE_COMMAND = "folder.folder.merge-recorded"

const recordedMerge = {
  schemaVersion: Schema.Literal(FOLDER_MERGE_COMMAND_SCHEMA_VERSION),
  commandId: NonEmpty,
  owner: FleetOwnerRefSchema,
  spaceId: NonEmpty,
  taskId: NonEmpty,
  requester: ComputerIdentityRefSchema,
  holder: ComputerIdentityRefSchema,
  preview: Schema.Boolean,
  options: Schema.NullOr(Schema.JsonObject),
  resolutions: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        path: NonEmpty,
        take: Schema.Literals(["task", "folder"]),
      }),
    ),
  ),
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}
const recordedChange = {
  copyId: NonEmpty,
  folderId: NonEmpty,
  versionId: NonEmpty,
  commits: Schema.optional(FolderCommitsMadeSchema),
}
export const FolderMergeCommandSchema = Schema.Struct({
  ...recordedMerge,
  changes: Schema.Array(Schema.Struct(recordedChange)).check(
    Schema.isMinLength(1),
  ),
})
const carriedFolderMergeCommandSchema = Schema.Struct({
  ...recordedMerge,
  changes: Schema.Array(
    Schema.Struct({
      ...recordedChange,
      version: SpaceFolderVersionSchema,
      parent: SpaceFolderVersionSchema,
      entry: FleetFactEnvelopeSchema,
    }),
  ).check(Schema.isMinLength(1)),
})
export type FolderMergeCommand = Schema.Schema.Type<
  typeof FolderMergeCommandSchema
>

const FolderMergeVersionSchema = Schema.Struct({
  versionId: NonEmpty,
  ordinal: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})

export const FolderMergeResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("merged"),
    versions: Schema.Array(
      Schema.Struct({
        folderId: NonEmpty,
        ...FolderMergeVersionSchema.fields,
      }),
    ),
    onto: Schema.Array(
      Schema.Struct({
        folderId: NonEmpty,
        folder: NonEmpty,
        onto: NonEmpty,
        revision: NonEmpty,
        paths: Schema.Array(NonEmpty),
      }),
    ),
    folderWait: Schema.NullOr(NonEmpty),
    settlement: Schema.NullOr(
      Schema.Struct({
        operation: FolderCommitOperationSchema,
        items: Schema.Array(FolderCommitOperationItemSchema),
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("conflict"),
    conflicts: Schema.Array(
      Schema.Struct({
        folderId: NonEmpty,
        folderVersion: FolderMergeVersionSchema,
        paths: Schema.Array(NonEmpty),
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("clean"),
    changes: Schema.Array(
      Schema.Struct({
        folderId: NonEmpty,
        paths: Schema.Array(FolderChangePathSchema),
        history: Schema.optional(FolderMergePreviewHistorySchema),
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals([
      "not_waiting",
      "not_authorized",
      "unsupported",
      "busy",
      "unpinned",
      "uncommitted_edit",
      "failed",
    ]),
    message: Schema.NonEmptyString,
  }),
])
export type FolderMergeResult = Schema.Schema.Type<
  typeof FolderMergeResultSchema
>

export const COPY_MERGE_COMMAND = "folder.copy.merge"

export const CopyMergeCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COPY_MERGE_COMMAND_SCHEMA_VERSION),
  commandId: NonEmpty,
  owner: FleetOwnerRefSchema,
  spaceId: NonEmpty,
  taskId: NonEmpty,
  requester: ComputerIdentityRefSchema,
  holder: ComputerIdentityRefSchema,
  requestedBy: Schema.Struct({ taskId: NonEmpty, attemptId: NonEmpty }),
  action: Schema.Literals(["merge", "drop"]),
  paths: Schema.NullOr(Schema.Array(NonEmpty)),
  preview: Schema.Boolean,
  options: Schema.NullOr(Schema.JsonObject),
  resolutions: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        path: NonEmpty,
        take: Schema.Literals(["task", "folder"]),
      }),
    ),
  ),
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type CopyMergeCommand = Schema.Schema.Type<typeof CopyMergeCommandSchema>

export const CopyMergeResultSchema = Schema.Union([
  FolderMergeResultSchema,
  Schema.Struct({
    kind: Schema.Literal("dropped"),
    changes: Schema.Array(
      Schema.Struct({ folderId: NonEmpty, paths: Schema.Array(NonEmpty) }),
    ),
  }),
])
export type CopyMergeResult = Schema.Schema.Type<typeof CopyMergeResultSchema>

export const PlaceProvisionCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PLACE_PROVISION_COMMAND_SCHEMA_VERSION),
  commandId: NonEmpty,
  person: ContextIdentityOwnerPrincipalRefSchema,
  holder: ComputerIdentityRefSchema,
  placeId: NonEmpty,
  action: Schema.Literals(["ensure", "restart"]),
})
export type PlaceProvisionCommand = Schema.Schema.Type<
  typeof PlaceProvisionCommandSchema
>

export const PlaceProvisionResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
])
export type PlaceProvisionResult = Schema.Schema.Type<
  typeof PlaceProvisionResultSchema
>

export const SpaceWarmCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_WARM_COMMAND_SCHEMA_VERSION),
  commandId: NonEmpty,
  person: ContextIdentityOwnerPrincipalRefSchema,
  holder: ComputerIdentityRefSchema,
  spaceId: NonEmpty,
  visitedAt: NonEmpty,
}).annotate({
  description:
    "The person opened a Space on another of their computers, so this computer warms what it hosts for that Space: the Space's conversation when it runs here, and a spare VM for each of the Space's places here that has run a Task before.",
})
export type SpaceWarmCommand = Schema.Schema.Type<typeof SpaceWarmCommandSchema>

export const SpaceWarmResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
])
export type SpaceWarmResult = Schema.Schema.Type<typeof SpaceWarmResultSchema>

export const TaskSourceEventCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_SOURCE_EVENT_COMMAND_SCHEMA_VERSION),
  commandId: NonEmpty,
  person: ContextIdentityOwnerPrincipalRefSchema,
  spaceId: NonEmpty,
  taskId: NonEmpty,
  trigger: NonEmpty,
  event: RelayedTaskTriggerEventSchema,
}).annotate({
  description:
    "A channel message this computer received for a Task another computer holds: the holder hands it to that Task's trigger as if it had received it itself, once.",
})
export type TaskSourceEventCommand = Schema.Schema.Type<
  typeof TaskSourceEventCommandSchema
>

export const TaskSourceEventResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
])
export type TaskSourceEventResult = Schema.Schema.Type<
  typeof TaskSourceEventResultSchema
>

export const TASK_ASK_COMMAND = "task.ask"
export const TASK_ASK_AGENT_COMMAND = "task.ask-agent"
export const TASK_ASK_AGENT_GATEWAY_COMMAND = "task.ask-agent.gateway"

export function isTaskAskCommand(kind: string) {
  return (
    kind === TASK_ASK_COMMAND ||
    kind === TASK_ASK_AGENT_COMMAND ||
    kind === TASK_ASK_AGENT_GATEWAY_COMMAND
  )
}

const TaskAskRelatedSchema = Schema.Struct({
  kind: Schema.Literal("related"),
  key: NonEmpty,
  label: NonEmpty,
  plan: AdmitSubmissionTaskPlanSchema.mapFields(
    (fields) => ({
      ...fields,
      place: Schema.optional(TaskPlacePreferenceSchema),
    }),
    { unsafePreserveChecks: true },
  ),
  opening: Schema.optional(Schema.String),
  selection: Schema.optional(ExecutionSelectionTupleSchema),
  title: Schema.optional(Schema.String),
  wait: Schema.Boolean,
  returnResult: Schema.Boolean,
})

const TaskAskRequestSchema = Schema.Struct({
  kind: Schema.Literal("request"),
  key: NonEmpty,
  interaction: Schema.JsonObject,
  review: Schema.optional(Schema.Boolean),
  appliedByDomain: Schema.Boolean,
  wait: Schema.Boolean,
})

const TaskAskGraphSchema = Schema.Struct({
  kind: Schema.Literal("graph"),
  key: NonEmpty,
  parentTaskId: NonEmpty,
  originEvidenceRef: TaskEvidenceRefSchema,
  trees: TaskCreateTreesSchema,
  fileHandoff: Schema.optional(TaskFileHandoffSchema),
  authorityRefs: Schema.Array(NonEmpty),
  proposedAt: NonEmpty,
  forkedConversation: Schema.Array(TaskForkedTurnSchema),
  creatorPlacement: Schema.optional(TaskPlacePreferenceSchema),
  placements: Schema.Record(NonEmpty, TaskPlacePreferenceSchema),
  delivery: Schema.optional(TaskDeliverySchema),
  senderPersonId: Schema.optional(NonEmpty),
  forwarded: Schema.optional(
    Schema.Array(
      Schema.Struct({
        key: NonEmpty,
        turns: Schema.Array(ForwardedTurnSchema),
      }),
    ),
  ),
})

const AutomaticChildrenSchema = Schema.Array(NonEmpty).check(
  Schema.isMinLength(1),
  Schema.isUnique(),
)

const AutomaticGatewayHandles = Schema.Array(
  Schema.Struct({
    key: NonEmpty,
    digest: Schema.NullOr(GatewayContentAddressSchema),
  }),
).check(Schema.isMinLength(1))

export const TaskAskSchema = Schema.Union([
  TaskAskRelatedSchema,
  TaskAskRequestSchema,
  Schema.Struct({
    ...TaskAskGraphSchema.fields,
    automatic: Schema.optionalKey(AutomaticChildrenSchema),
    gatewayHandles: Schema.optionalKey(AutomaticGatewayHandles),
  }),
])
export type TaskAsk = Schema.Schema.Type<typeof TaskAskSchema>

export function taskAskCommandKind(ask: TaskAsk) {
  if (ask.kind !== "graph" || ask.automatic === undefined)
    return TASK_ASK_COMMAND
  return ask.gatewayHandles === undefined
    ? TASK_ASK_AGENT_COMMAND
    : TASK_ASK_AGENT_GATEWAY_COMMAND
}

export const TaskAskCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_ASK_SCHEMA_VERSION),
  commandId: NonEmpty,
  rootId: NonEmpty,
  spaceId: NonEmpty,
  person: ContextIdentityOwnerPrincipalRefSchema,
  askingTaskId: NonEmpty,
  attemptId: Schema.NullOr(NonEmpty),
  anchorTurnId: Schema.optional(NonEmpty),
  ask: TaskAskSchema,
})
export type TaskAskCommand = Schema.Schema.Type<typeof TaskAskCommandSchema>

export const TaskAskResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("admitted"),
    created: Schema.Array(Schema.Struct({ label: NonEmpty, taskId: NonEmpty })),
    waits: Schema.Array(NonEmpty),
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
])
export type TaskAskResult = Schema.Schema.Type<typeof TaskAskResultSchema>

export const TaskReturnAcceptedSchema = Schema.Struct({
  kind: Schema.Literal("accepted"),
  entryId: Schema.NonEmptyString,
})

export const JOURNAL_COMMAND_KIND_SCHEMAS = {
  [MEMBER_TURN_COMMAND]: {
    payload: MemberTurnPayloadSchema,
    result: MemberTurnResultSchema,
  },
  [MEMBER_DELIVERED_COMMAND]: {
    payload: MemberDeliveredPayloadSchema,
    result: MemberDeliveredResultSchema,
  },
  [SEAT_HANDOFF_COMMAND]: {
    payload: SeatHandoffCommandSchema,
    result: SeatHandoffResultSchema,
  },
  [SPACE_RULES_CHANGE_COMMAND]: {
    payload: SpaceRulesChangeCommandSchema,
    result: SpaceRulesChangeResultSchema,
  },
  "folder.folder.merge": {
    payload: carriedFolderMergeCommandSchema,
    result: FolderMergeResultSchema,
  },
  [FOLDER_MERGE_COMMAND]: {
    payload: FolderMergeCommandSchema,
    result: FolderMergeResultSchema,
  },
  [COPY_MERGE_COMMAND]: {
    payload: CopyMergeCommandSchema,
    result: CopyMergeResultSchema,
  },
  [TASK_RUN_COMMAND]: {
    payload: TaskRunCommandSchema,
    answer: TaskRunAnswerSchema,
    authority: TaskRunCarriedRecordsSchema,
    result: TaskRunResultSchema,
  },
  [PLACE_PROVISION_COMMAND]: {
    payload: PlaceProvisionCommandSchema,
    result: PlaceProvisionResultSchema,
  },
  [SPACE_WARM_COMMAND]: {
    payload: SpaceWarmCommandSchema,
    result: SpaceWarmResultSchema,
  },
} satisfies Readonly<
  Record<
    string,
    {
      readonly payload: Schema.Top
      readonly result: Schema.Top
      readonly answer?: Schema.Top
      readonly authority?: Schema.Top
    }
  >
>

const TaskReturnRefusedSchema = Schema.Struct({
  kind: Schema.Literal("refused"),
  message: Schema.NonEmptyString,
})

export const ADDRESSED_COMMAND_KIND_SCHEMAS = {
  [TASK_COMMAND_RELAY]: {
    payload: TaskCommandRelayPayloadSchema,
    result: TaskCommandRelayResultSchema,
  },
  [CONVERSATION_REACT_COMMAND]: {
    payload: ConversationReactCommandSchema,
    result: ConversationReactResultSchema,
  },
  [REQUEST_ANSWER_COMMAND]: {
    payload: RequestAnswerCommandSchema,
    result: RequestAnswerResultSchema,
  },
  [REQUEST_TASK_ANSWER_COMMAND]: {
    payload: RequestTaskAnswerCommandSchema,
    result: RequestTaskAnswerResultSchema,
  },
  [TASK_ASK_COMMAND]: {
    payload: Schema.Struct({
      ...TaskAskCommandSchema.fields,
      ask: Schema.Union([
        TaskAskRelatedSchema,
        TaskAskRequestSchema,
        TaskAskGraphSchema,
      ]),
    }),
    result: TaskAskResultSchema,
  },
  [TASK_ASK_AGENT_COMMAND]: {
    payload: Schema.Struct({
      ...TaskAskCommandSchema.fields,
      ask: Schema.Struct({
        ...TaskAskGraphSchema.fields,
        automatic: AutomaticChildrenSchema,
      }),
    }),
    result: TaskAskResultSchema,
  },
  [TASK_ASK_AGENT_GATEWAY_COMMAND]: {
    payload: Schema.Struct({
      ...TaskAskCommandSchema.fields,
      ask: Schema.Struct({
        ...TaskAskGraphSchema.fields,
        automatic: AutomaticChildrenSchema,
        gatewayHandles: AutomaticGatewayHandles,
      }),
    }),
    result: TaskAskResultSchema,
  },
  [TASK_SOURCE_EVENT_COMMAND]: {
    payload: TaskSourceEventCommandSchema,
    result: TaskSourceEventResultSchema,
  },
  [TASK_RAISE_COMMAND]: {
    payload: TaskRaiseCommandSchema,
    result: TaskRaiseResultSchema,
  },
  [TASK_RAISE_DECIDE_COMMAND]: {
    payload: TaskRaiseDecideCommandSchema,
    result: TaskRaiseDecideResultSchema,
  },
  "task.return": {
    payload: TaskReturnDeliverySchema,
    result: Schema.Union([TaskReturnAcceptedSchema, TaskReturnRefusedSchema]),
  },
} satisfies Readonly<
  Record<string, { readonly payload: Schema.Top; readonly result: Schema.Top }>
>

export function isJournalCommandKind(kind: string): boolean {
  return Object.hasOwn(JOURNAL_COMMAND_KIND_SCHEMAS, kind)
}
