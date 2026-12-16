import {
  TaskFileHandoffSchema,
  ForwardedFromSchema,
  ForwardedMessageSchema,
  ForwardedTurnSchema,
  StoredMessageFileSchema,
} from "@outer/gate/contracts/task-files"
import {
  PlaceInstanceScopeSchema,
  TaskPlaceRequestEntrySchema,
} from "@outer/gate/contracts/place"
import {
  GatewayContentAddressSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { SpaceRefSchema } from "@outer/gate/contracts/space-refs"
import { AuthoringAddressRefSchema } from "@outer/gate/contracts/space-thread"
import {
  ContextIdentityOwnerPrincipalRefSchema,
  OwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import { SpaceDelegatedConsequenceSchema } from "@outer/gate/contracts/spaces"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import {
  TaskEvidenceRefSchema,
  TaskShortIdSchema,
  TaskStatusSchema,
  TaskTurnIdSchema,
} from "@outer/gate/contracts/task"
import { TaskCreateTreesSchema } from "@outer/gate/contracts/task-graph"
import { TaskForkedTurnSchema } from "@outer/gate/contracts/task-execution"
import { TaskWhenBusySchema } from "@outer/gate/contracts/task-intake"
import { Schema } from "effect"

export const SPACE_SUBTREE_COMMAND_SCHEMA_VERSION =
  "space-subtree-command.v2" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const TimestampSchema = NonEmptyStringSchema
const SearchLimitSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(50),
)
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const SpaceSubtreeDelegatedConsequenceSchema =
  SpaceDelegatedConsequenceSchema
export type SpaceSubtreeDelegatedConsequence = Schema.Schema.Type<
  typeof SpaceSubtreeDelegatedConsequenceSchema
>

export const SPACE_SUBTREE_SEARCH_PAGE = 50

export const SpaceSubtreeSearchInputSchema = Schema.Struct({
  query: Schema.optional(Schema.String).annotate({
    description:
      "Words that a task's title or short id must contain; with no query every task is listed, most recently changed first.",
  }),
  parent: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "Only the tasks created directly under this task, by id or short id.",
  }),
  limit: Schema.optional(SearchLimitSchema).annotate({
    description: `How many tasks one page holds, at most ${SPACE_SUBTREE_SEARCH_PAGE}; ${SPACE_SUBTREE_SEARCH_PAGE} when omitted.`,
  }),
  cursor: Schema.optional(Schema.NullOr(NonEmptyStringSchema)).annotate({
    description: "The nextCursor of the previous page.",
  }),
}).annotate({ identifier: "SearchTasksInput" })
export type SpaceSubtreeSearchInput = Schema.Schema.Type<
  typeof SpaceSubtreeSearchInputSchema
>

export const SpaceSubtreePlacesSchema = Schema.Array(
  TaskPlaceRequestEntrySchema,
).check(Schema.isMinLength(1))
export type SpaceSubtreePlaces = Schema.Schema.Type<
  typeof SpaceSubtreePlacesSchema
>

const RecordedSubtreeInstanceSchema = Schema.optional(
  PlaceInstanceScopeSchema.annotate({
    description:
      "The instance a delegating Task chose before each place declared whether its Tasks share one. Nothing reads it; it is accepted so those requests still decode.",
  }),
)

export const SpaceSubtreeCreateRootInputSchema = Schema.Struct({
  spaceId: NonEmptyStringSchema,
  title: Schema.optional(NonEmptyStringSchema),
  request: NonEmptyStringSchema,
  waitForResult: Schema.optional(Schema.Boolean),
  deadline: Schema.optional(TimestampSchema),
  authorityExpiresAt: Schema.optional(TimestampSchema),
  consequence: Schema.optional(SpaceSubtreeDelegatedConsequenceSchema),
  places: Schema.optional(SpaceSubtreePlacesSchema),
  instance: RecordedSubtreeInstanceSchema,
  trees: Schema.optional(TaskCreateTreesSchema),
  forkedConversation: Schema.optional(Schema.Array(TaskForkedTurnSchema)),
  fileHandoff: Schema.optional(TaskFileHandoffSchema),
  forwarded: Schema.optional(Schema.Array(ForwardedTurnSchema)),
})
export type SpaceSubtreeCreateRootInput = Schema.Schema.Type<
  typeof SpaceSubtreeCreateRootInputSchema
>

export const SpaceSubtreeAddTaskInputSchema = Schema.Struct({
  rootId: NonEmptyStringSchema,
  parentTaskId: Schema.optional(NonEmptyStringSchema),
  request: NonEmptyStringSchema,
  waitForResult: Schema.optional(Schema.Boolean),
  deadline: Schema.optional(TimestampSchema),
  authorityExpiresAt: Schema.optional(TimestampSchema),
  consequence: Schema.optional(SpaceSubtreeDelegatedConsequenceSchema),
  places: Schema.optional(SpaceSubtreePlacesSchema),
  instance: RecordedSubtreeInstanceSchema,
  trees: Schema.optional(TaskCreateTreesSchema),
  forkedConversation: Schema.optional(Schema.Array(TaskForkedTurnSchema)),
  fileHandoff: Schema.optional(TaskFileHandoffSchema),
  forwarded: Schema.optional(Schema.Array(ForwardedTurnSchema)),
})
export type SpaceSubtreeAddTaskInput = Schema.Schema.Type<
  typeof SpaceSubtreeAddTaskInputSchema
>

export const SpaceSubtreeSteerTaskInputSchema = Schema.Struct({
  taskId: NonEmptyStringSchema,
  guidance: NonEmptyStringSchema,
  files: Schema.optional(Schema.Array(StoredMessageFileSchema)),
  whenBusy: Schema.optional(TaskWhenBusySchema),
  passesOnFiles: Schema.optional(Schema.Literal(false)),
  forwardedFrom: Schema.optional(ForwardedFromSchema),
  forwarded: Schema.optional(Schema.Array(ForwardedMessageSchema)),
  forwardedNote: Schema.optional(NonEmptyStringSchema),
})
export type SpaceSubtreeSteerTaskInput = Schema.Schema.Type<
  typeof SpaceSubtreeSteerTaskInputSchema
>

export const SpaceSubtreeAnswerAskInputSchema = Schema.Struct({
  interactionRequestId: NonEmptyStringSchema,
  answer: GatewayRecordSchema,
})
export type SpaceSubtreeAnswerAskInput = Schema.Schema.Type<
  typeof SpaceSubtreeAnswerAskInputSchema
>

export const SpaceSubtreeControlTaskInputSchema = Schema.Struct({
  taskId: NonEmptyStringSchema,
  reason: NonEmptyStringSchema,
})
export type SpaceSubtreeControlTaskInput = Schema.Schema.Type<
  typeof SpaceSubtreeControlTaskInputSchema
>

export const SpaceSubtreeCommandKindSchema = Schema.Literals([
  "create_task",
  "add_task",
  "steer_task",
  "answer_ask",
  "cancel_task",
  "interrupt_task",
])
export type SpaceSubtreeCommandKind = Schema.Schema.Type<
  typeof SpaceSubtreeCommandKindSchema
>

export const SpaceSubtreeSearchItemSchema = Schema.Struct({
  taskRef: TaskRefSchema,
  rootRef: TaskRefSchema,
  spaceRef: SpaceRefSchema,
  spaceSlug: NonEmptyStringSchema,
  depth: NonNegativeIntegerSchema,
  conversation: Schema.Boolean,
  shortId: TaskShortIdSchema,
  title: Schema.optional(NonEmptyStringSchema),
  status: TaskStatusSchema,
  settled: Schema.Boolean,
  pendingAskRequestIds: Schema.Array(NonEmptyStringSchema),
  updatedAt: TimestampSchema,
})
export type SpaceSubtreeSearchItem = Schema.Schema.Type<
  typeof SpaceSubtreeSearchItemSchema
>

export const SpaceSubtreeSearchResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_SUBTREE_COMMAND_SCHEMA_VERSION),
  items: Schema.Array(SpaceSubtreeSearchItemSchema),
  page: Schema.Struct({
    nextCursor: Schema.NullOr(NonEmptyStringSchema),
    snapshotRevision: GatewayContentAddressSchema,
  }),
})
export type SpaceSubtreeSearchResult = Schema.Schema.Type<
  typeof SpaceSubtreeSearchResultSchema
>

function admittedCommand(command: SpaceSubtreeCommandKind) {
  return command === "create_task" || command === "add_task"
}

export const SpaceSubtreeCommandSourceRelationSchema = Schema.Literals([
  "authoring_turn",
  "returned_results",
  "commissioned_turn",
])
export type SpaceSubtreeCommandSourceRelation = Schema.Schema.Type<
  typeof SpaceSubtreeCommandSourceRelationSchema
>

const SpaceSubtreeCommandReceiptFields = {
  commandId: NonEmptyStringSchema,
  command: SpaceSubtreeCommandKindSchema,
  author: OwnerPrincipalRefSchema,
  sourceTaskRef: TaskRefSchema,
  authoringTurn: Schema.Struct({
    taskRef: TaskRefSchema,
    turnId: TaskTurnIdSchema,
  }),
  turnEvidenceRef: TaskEvidenceRefSchema,
  returnAddressRef: AuthoringAddressRefSchema,
  targetSpaceRef: SpaceRefSchema,
  targetRootRef: TaskRefSchema,
  targetTaskRef: TaskRefSchema,
  consequenceClass: Schema.NullOr(SpaceSubtreeDelegatedConsequenceSchema),
  targetEvidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  created: Schema.Array(
    Schema.Struct({
      key: Schema.NullOr(NonEmptyStringSchema),
      taskId: NonEmptyStringSchema,
      rootId: NonEmptyStringSchema,
    }),
  ),
  decidedAt: TimestampSchema,
}

export const SpaceSubtreeCommandReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_SUBTREE_COMMAND_SCHEMA_VERSION),
  ...SpaceSubtreeCommandReceiptFields,
  sourceRelation: SpaceSubtreeCommandSourceRelationSchema,
}).check(
  Schema.makeFilter((receipt) =>
    receipt.sourceRelation !== "authoring_turn" ||
    (receipt.authoringTurn.taskRef.taskId === receipt.sourceTaskRef.taskId &&
      receipt.turnEvidenceRef.taskId === receipt.sourceTaskRef.taskId)
      ? undefined
      : "A subtree command receipt must cite the exact authoring turn of its source Task.",
  ),
  Schema.makeFilter((receipt) =>
    receipt.sourceRelation !== "returned_results" ||
    (receipt.authoringTurn.taskRef.taskId !== receipt.sourceTaskRef.taskId &&
      receipt.turnEvidenceRef.taskId === receipt.authoringTurn.taskRef.taskId &&
      (receipt.command === "add_task" || receipt.command === "steer_task"))
      ? undefined
      : "A command a returned Task issues cites the author's original request turn, never its own, and only adds or steers Tasks within that request.",
  ),
  Schema.makeFilter((receipt) =>
    receipt.sourceRelation !== "commissioned_turn" ||
    (receipt.authoringTurn.taskRef.taskId !== receipt.sourceTaskRef.taskId &&
      receipt.turnEvidenceRef.taskId === receipt.authoringTurn.taskRef.taskId)
      ? undefined
      : "A command from a Task created for an authoring turn cites that turn, in the Task above it.",
  ),
  Schema.makeFilter((receipt) =>
    admittedCommand(receipt.command) === (receipt.consequenceClass !== null)
      ? undefined
      : "Only an admitted root Task or Task command carries its target-decided consequence.",
  ),
)
export type SpaceSubtreeCommandReceipt = Schema.Schema.Type<
  typeof SpaceSubtreeCommandReceiptSchema
>

export const SpaceSubtreeCommandRecordedReceiptSchema =
  SpaceSubtreeCommandReceiptSchema

export const SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION =
  "space-subtree-delegation-approval.v1" as const

export const SpaceSubtreeDelegationApprovalAnswerSchema = Schema.Literals([
  "approve",
  "deny",
])
export type SpaceSubtreeDelegationApprovalAnswer = Schema.Schema.Type<
  typeof SpaceSubtreeDelegationApprovalAnswerSchema
>

const SpaceSubtreeDelegationProposalFields = {
  schemaVersion: Schema.Literal(
    SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
  ),
  kind: Schema.Literal("space_subtree_delegation_approval"),
  commandId: NonEmptyStringSchema,
  sourceTaskRef: TaskRefSchema,
  attemptId: NonEmptyStringSchema,
  toolCallId: Schema.NullOr(NonEmptyStringSchema),
  requestedAt: TimestampSchema,
  author: ContextIdentityOwnerPrincipalRefSchema,
  targetSpaceRef: SpaceRefSchema,
  expiresAt: TimestampSchema,
}

export const SpaceSubtreeDelegationProposalSchema = Schema.Union([
  Schema.Struct({
    ...SpaceSubtreeDelegationProposalFields,
    command: Schema.Literal("create_task"),
    request: SpaceSubtreeCreateRootInputSchema,
  }),
  Schema.Struct({
    ...SpaceSubtreeDelegationProposalFields,
    command: Schema.Literal("add_task"),
    request: SpaceSubtreeAddTaskInputSchema,
  }),
])
export type SpaceSubtreeDelegationProposal = Schema.Schema.Type<
  typeof SpaceSubtreeDelegationProposalSchema
>

export const SpaceSubtreeDelegationPendingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_SUBTREE_COMMAND_SCHEMA_VERSION),
  kind: Schema.Literal("delegation_approval_pending"),
  commandId: NonEmptyStringSchema,
  command: Schema.Literals(["create_task", "add_task"]),
  targetSpaceRef: SpaceRefSchema,
  interactionId: NonEmptyStringSchema,
  expiresAt: TimestampSchema,
  settlement: Schema.Struct({
    lifecycle: Schema.Literal("waiting"),
    terminalOutcome: Schema.Null,
    continuation: Schema.Null,
  }),
})
export type SpaceSubtreeDelegationPending = Schema.Schema.Type<
  typeof SpaceSubtreeDelegationPendingSchema
>

export const SpaceSubtreeDelegationDecisionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
  ),
  interactionId: NonEmptyStringSchema,
  commandId: NonEmptyStringSchema,
  answer: SpaceSubtreeDelegationApprovalAnswerSchema,
  approver: ContextIdentityOwnerPrincipalRefSchema,
  reviewedBy: Schema.optional(
    Schema.Struct({
      taskId: NonEmptyStringSchema,
      attemptId: NonEmptyStringSchema,
    }),
  ),
  answerRef: TaskEvidenceRefSchema,
  decidedAt: TimestampSchema,
})
export type SpaceSubtreeDelegationDecision = Schema.Schema.Type<
  typeof SpaceSubtreeDelegationDecisionSchema
>

export const SpaceSubtreeDelegationRefusalReasonSchema = Schema.Literals([
  "approval_denied",
  "approval_expired",
  "approver_not_member",
  "target_refused",
])
export type SpaceSubtreeDelegationRefusalReason = Schema.Schema.Type<
  typeof SpaceSubtreeDelegationRefusalReasonSchema
>

export const SpaceSubtreeDelegationOutcomeSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(
      SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("delegation_admitted"),
    interactionId: NonEmptyStringSchema,
    commandId: NonEmptyStringSchema,
    approver: ContextIdentityOwnerPrincipalRefSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(
      SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("delegation_refused"),
    interactionId: NonEmptyStringSchema,
    commandId: NonEmptyStringSchema,
    reason: SpaceSubtreeDelegationRefusalReasonSchema,
    code: Schema.NullOr(NonEmptyStringSchema),
    message: NonEmptyStringSchema,
  }),
])
export type SpaceSubtreeDelegationOutcome = Schema.Schema.Type<
  typeof SpaceSubtreeDelegationOutcomeSchema
>
