import { resolveJournalEntry } from "#outer/journal/content"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import {
  completeDatabaseTool,
  withDatabaseToolDecision,
} from "#outer/execution-core/tool-result"
import type { SpaceThreadAskAnswer } from "@outer/gate/contracts/space-thread"
import { subtreeCommandOutput } from "#outer/task/composition/subtree-tool-result"
import type { TaskFileHandoff } from "@outer/gate/contracts/task-files"
import {
  questionOfPayload,
  type QuestionConfigField,
} from "@outer/gate/contracts/question"
import { questionTaskMayAnswer } from "#outer/task/core/asked-questions"
import { personRef } from "@outer/gate/contracts/context-identity"
import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import { TaskSteeringRefusedError } from "#outer/task/errors"
import { goalContentText } from "@outer/gate/contracts/root-goal"
import {
  agentWithoutPlace,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import {
  gatherOfferedPlaces,
  withOfferedPlaces,
} from "#outer/execution-host/space-place-attachments"
import {
  ADMIT_SUBMISSION_SCHEMA_VERSION,
  type AdmitSubmissionCommand,
} from "@outer/gate/contracts/admit-submission"
import {
  requireTaskControlAuthorPrincipal,
  requireTaskTreeControlAuthorPrincipal,
  type TaskControlOperation,
} from "#outer/task/authority/task-control-author"
import {
  decodeSpaceRef,
  type PersonalRootRef,
  type SpaceMountProjectionNode,
} from "@outer/gate/contracts/space-refs"
import {
  AdmissionReceiptSchema,
  SPACE_THREAD_SCHEMA_VERSION,
  type AdmissionSourceScope,
  type AuthoringAddress,
} from "@outer/gate/contracts/space-thread"
import {
  ownerPrincipalRefsEqual,
  type ContextIdentityOwnerPrincipalRef,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  SPACE_SUBTREE_COMMAND_SCHEMA_VERSION,
  SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
  SpaceSubtreeCommandReceiptSchema,
  SpaceSubtreeDelegationPendingSchema,
  SpaceSubtreeDelegationProposalSchema,
  SpaceSubtreeSearchResultSchema,
  type SpaceSubtreeDelegationDecision,
  type SpaceSubtreeDelegationOutcome,
  type SpaceSubtreeDelegationRefusalReason,
  type SpaceSubtreeAddTaskInput,
  type SpaceSubtreeAnswerAskInput,
  type SpaceSubtreeCommandKind,
  type SpaceSubtreeCommandReceipt,
  type SpaceSubtreeControlTaskInput,
  type SpaceSubtreeCreateRootInput,
  type SpaceSubtreeDelegatedConsequence,
  type SpaceSubtreePlaces,
  type SpaceSubtreeSearchResult,
  type SpaceSubtreeSteerTaskInput,
} from "@outer/gate/contracts/space-subtree-command"
import type { TaskRef } from "@outer/gate/contracts/task-refs"
import type {
  GatewayJsonObject,
  GatewayRecord,
} from "@outer/gate/contracts/common"
import {
  ConfigDraftValuesSchema,
  type ConfigDraftValues,
} from "@outer/gate/contracts/config-draft"
import type { ConfigDraftSubmitApi } from "#outer/task/composition/config-draft-submit"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type {
  TaskEvidenceRef,
  TaskLineageRef,
  TaskReturnTo,
  TaskView,
} from "@outer/gate/contracts/task"
import { taskStatusLineOf } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { taskBudgetCannotCrossSpaces } from "#outer/task/resources/task-budgets"
import { isGroupConversation } from "#outer/spaces/declared-root"
import { spacesStoodIn } from "#outer/spaces/space-standing"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { and, eq, inArray, sql } from "drizzle-orm"
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  type Types,
} from "effect"
import { CollectiveMembershipAuthority } from "#outer/collectives/collective-membership-authority"
import { durableIdentityDigest } from "#outer/crypto/hash"
import {
  type ForwardedTurn,
  forwardedTurnMessage,
} from "#outer/conversation/forwarded-turns"
import { queueOpeningTurn } from "#outer/task/ingress/opening-turn"
import type { DelegatedAuthority } from "#outer/spaces/subtree/delegated-authority"
import {
  DELEGATED_TASK_COMMAND,
  DelegatedTaskCommandSchema,
  type DelegatedTaskCommand,
  type DelegatedTaskResult,
  DELEGATED_TASK_COMMAND_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  delegatedForestIssue,
  delegatedJoinsAfterAdmission,
  delegatedRootIds,
  delegatedTreeKeys,
  resolveDelegationRoute,
  type DelegationRoute,
} from "#outer/spaces/subtree/delegated-task-command"
import { Journal } from "#outer/journal/journal"
import { isActiveAttemptStatus } from "#outer/task/invocation/scheduler-internal/attempt-input"
import { taskTriggerLabel } from "@outer/gate/contracts/task-trigger"
import {
  decodeTaskGraphProposal,
  existingTaskDependencies,
  flattenTaskCreateTrees,
  TASK_RESULTS_TO_CONVERSATION,
  type TaskCreateNode,
  taskCreateNodeDetached,
  taskCreateNodeWaitedOn,
  taskCreateTreeWithin,
} from "@outer/gate/contracts/task-graph"
import { TaskGraphAdmissionService } from "#outer/task/composition/task-graph-admission"
import { taskTitleOf } from "#outer/task/composition/task-node-plan"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
import { toolsOutside } from "#outer/spaces/callable-admission"
import { forkedTurns } from "#outer/task/composition/forked-turns"
import type { TaskForkedTurn } from "@outer/gate/contracts/task-execution"
import {
  readHeldSpaceReaders,
  readJournalSubjectRecords,
} from "#outer/journal/read"
import {
  CommandRequestedSchema,
  commandRequestedKind,
} from "#outer/journal/command-kinds"
import { journalSpaceScope } from "#outer/journal/entry"
import { requestRecordOf } from "#outer/task/persistence/request-task-projection"
import {
  approvedDisclosure,
  SUBTREE_DISCLOSURE_APPROVAL_REQUESTER,
  SubtreeDisclosureApprovalSchema,
  subtreeDisclosureApprovalFromInteraction,
  subtreeDisclosureApprovalRequestId,
  wouldWidenAudience,
  SPACE_SUBTREE_DISCLOSURE_APPROVAL_SCHEMA_VERSION,
} from "#outer/spaces/subtree/delegation-disclosure"
import {
  audienceOf,
  recordTaskRead,
  requireTaskDisclosure,
  taskAudienceReaders,
  TaskDisclosureRefused,
  taskReadRestriction,
} from "#outer/task/core/read-restriction"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { enqueueTaskCommand } from "#outer/journal/task-command-delivery"
import { taskPlacePin } from "@outer/gate/contracts/space-places"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { outerSpaceCurrentMemberships } from "#outer/database/space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { projectPersonalRootTree } from "#outer/spaces/space-mount-projection"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import {
  SpaceSubtreeTaskSearch,
  type SpaceSubtreeFound,
  type SpaceSubtreeSearchPlace,
  type SpaceSubtreeTexts,
  type SpaceSubtreeSearchSpace,
  type SpaceSubtreeTaskSearchApi,
} from "#outer/spaces/subtree/search"
import { answerSpaceThreadAsk } from "#outer/spaces/thread/ask-answer"
import { viewerStandingRevision } from "#outer/spaces/thread/space-thread-projector"

import {
  AdmitSubmissionCommandService,
  type TaskAdmissionAuthority,
} from "#outer/roots/admit-submission-command"
import {
  isCurrentTargetApprover,
  listCurrentTargetApprovers,
  SpaceSubtreeDelegationApprovalSettlement,
  SUBTREE_DELEGATION_APPROVAL_REQUESTER,
  SUBTREE_DELEGATION_APPROVAL_WINDOW_MS,
  SubtreeDelegationApprovalError,
  subtreeDelegationApprovalRequestId,
  subtreeDelegationDecisionOf,
  subtreeDelegationProposalFromInteraction,
  subtreeDelegationRefusalApplied,
} from "#outer/spaces/subtree/delegation-approval"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"
import { requirePersonSpaceStanding } from "#outer/runtime/person-addressed-interaction-authority"
import {
  appliedByDomain,
  type TaskInteractionRequestRecord,
  TaskInteractionService,
} from "#outer/task/ingress/interaction-delivery"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  authoredTurnWaiting,
  commissioningTurnRootFor,
  type CommissioningTurnRoot,
  standingAuthoredTurnRootFor,
} from "#outer/task/ingress/authored-turn-root"
import {
  AdmissionReceiptRepository,
  planAdmissionReceipt,
} from "#outer/task/ingress/admission-receipts"
import { conversationRootOf, defaultRootFor } from "#outer/spaces/default-root"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  savedWorkflowNames,
  withPreparedWorkflowOperations,
} from "#outer/spaces/workflow-requirements"
import {
  admitTaskEffectOperation,
  delegatedTaskConsequence,
  taskEffectAdmissionCommandFingerprint,
} from "#outer/task/ingress/task-effect-admission"
import {
  AttemptSchedulerService,
  canceledTaskCommandKey,
  type AttemptSchedulerServiceApi,
} from "#outer/task/invocation/scheduler"
import { taskSteeringTurnId } from "#outer/task/core/task-steering-turn"
import {
  ConversationReader,
  journalEntryEvidenceRef,
} from "#outer/conversation/conversation-reader"
import { NO_TASK_CONTENT } from "#outer/task/projections/content"
import { TaskQueryService } from "#outer/task/queries/service"
import { makeTaskShortIds } from "#outer/task/short-id"
import * as Crypto from "@outer/utils/crypto"

type DelegatedTaskPlan = {
  -readonly [Key in keyof AdmitSubmissionCommand["task"]]: AdmitSubmissionCommand["task"][Key]
}

export class SpaceSubtreeCommandRefused extends Schema.TaggedError<SpaceSubtreeCommandRefused>()(
  "SpaceSubtreeCommandRefused",
  {
    code: Schema.Literals([
      TaskBusyRefusalCode,
      "not_space_conversation",
      "author_unavailable",
      "outside_subtree",
      "outside_root",
      "target_unavailable",
      "not_author_owned",
      "not_target_member",
      "conversation_target",
      "self_target",
      "task_settled",
      "task_not_running",
      "newer_message_waiting",
      "outside_request",
      "target_refused",
      "place_refused",
      "inbound_delegation_refused",
      "member_approval_required",
      "delegation_not_approved",
      "authority_expired",
      "ask_refused",
      "person_answer_required",
      "cursor_invalid",
      "disclosure_widening",
      "invalid_arguments",
      "ambiguous_short_id",
      "not_root",
      "setup_not_finished",
      "dependency_failed",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

function recurringLines(trees: ReadonlyArray<TaskCreateNode> | undefined) {
  return flattenTaskCreateTrees(trees ?? []).flatMap(({ node }) =>
    node.standing === true && node.triggers !== undefined
      ? [
          `${node.goal.statement}: ${node.triggers
            .map((trigger) => taskTriggerLabel(trigger.source))
            .join("; ")}`,
        ]
      : [],
  )
}

function approvalRecordsWith(
  recordsWith: Effect.Effect<void, Error> | undefined,
) {
  return recordsWith === undefined
    ? {}
    : { commitWithRequest: () => recordsWith }
}

function forwardedLines(turns: ReadonlyArray<ForwardedTurn> | undefined) {
  return (turns ?? []).map((turn) =>
    turn.files.length === 0
      ? `Passed on with it: ${turn.text}`
      : `Passed on with it: ${turn.text} (files: ${turn.files.map((file) => file.name).join(", ")})`,
  )
}

export class SpaceSubtreeDelegationAwaitingApproval extends Schema.TaggedError<SpaceSubtreeDelegationAwaitingApproval>()(
  "SpaceSubtreeDelegationAwaitingApproval",
  {
    code: Schema.Literals([
      "awaiting_member_approval",
      "awaiting_disclosure_approval",
    ]),
    message: Schema.String,
    pending: SpaceSubtreeDelegationPendingSchema,
  },
) {}

export type SpaceSubtreeInvocation = {
  readonly sourceTaskId: string
  readonly attemptId: string
  readonly processorId?: string
  readonly toolCallId?: string
  readonly requestedAt: string
}

export type SpaceSubtreeCommandOutcome = {
  readonly receipt: SpaceSubtreeCommandReceipt
}

type CommandEffect = Effect.Effect<
  SpaceSubtreeCommandOutcome,
  SpaceSubtreeCommandRefused | SpaceSubtreeDelegationAwaitingApproval
>

export type SpaceSubtreeCommandServiceApi = {
  readonly matchText: (
    input: SpaceSubtreeInvocation & {
      readonly request: SpaceSubtreeSearchRequest
    },
  ) => Effect.Effect<SpaceSubtreeTexts, SpaceSubtreeCommandRefused>
  readonly search: (
    input: SpaceSubtreeInvocation & {
      readonly request: SpaceSubtreeSearchRequest
      readonly texts: SpaceSubtreeTexts
    },
  ) => Effect.Effect<
    {
      readonly result: SpaceSubtreeSearchResult
      readonly text?: SpaceSubtreeFound["text"]
    },
    SpaceSubtreeCommandRefused
  >
  readonly spaces: (
    input: SpaceSubtreeInvocation,
  ) => Effect.Effect<
    ReadonlyArray<SpaceSubtreeListedSpace>,
    SpaceSubtreeCommandRefused
  >
  readonly readSpace: (
    input: SpaceSubtreeInvocation & { readonly space: string },
  ) => Effect.Effect<SpaceSubtreeListedSpace, SpaceSubtreeCommandRefused>
  readonly createRoot: (
    input: SpaceSubtreeInvocation & {
      readonly request: SpaceSubtreeCreateRootInput
      readonly recordsWith?: Effect.Effect<void, Error>
    },
  ) => CommandEffect
  readonly addTask: (
    input: SpaceSubtreeInvocation & {
      readonly request: SpaceSubtreeAddTaskInput
      readonly recordsWith?: Effect.Effect<void, Error>
    },
  ) => CommandEffect
  readonly steerTask: (
    input: SpaceSubtreeInvocation & {
      readonly request: SpaceSubtreeSteerTaskInput
      readonly keepsFiles?: Effect.Effect<void, Error>
    },
  ) => CommandEffect
  readonly answerAsk: (
    input: SpaceSubtreeInvocation & {
      readonly request: SpaceSubtreeAnswerAskInput
      readonly word?: PersonWord
      readonly submitDraft?: ConfigDraftSubmitApi["submit"]
    },
  ) => CommandEffect
  readonly cancelTask: (
    input: SpaceSubtreeInvocation & {
      readonly request: SpaceSubtreeControlTaskInput
    },
  ) => CommandEffect
  readonly interruptTask: (
    input: SpaceSubtreeInvocation & {
      readonly request: SpaceSubtreeControlTaskInput
    },
  ) => CommandEffect
  readonly controlTarget: (
    input: SpaceSubtreeInvocation & {
      readonly operation: "steer" | "cancel"
      readonly request: Pick<SpaceSubtreeControlTaskInput, "taskId">
    },
  ) => Effect.Effect<TaskView, SpaceSubtreeCommandRefused>
  readonly settleDelegationApproval: (input: {
    readonly interaction: RuntimeInteractionRecord
    readonly requestTaskId?: string
  }) => Effect.Effect<
    SpaceSubtreeDelegationOutcome,
    SubtreeDelegationApprovalError
  >
  readonly settleDisclosureApproval: (input: {
    readonly interaction: RuntimeInteractionRecord
  }) => Effect.Effect<void, SubtreeDelegationApprovalError>
  readonly admitDelegatedCommand: (input: {
    readonly payload: DelegatedTaskCommand
    readonly sourceOwner: OwnerPrincipalRef
    readonly sourceComputer: ComputerIdentityRef
  }) => Effect.Effect<DelegatedTaskResult, SpaceSubtreeCommandRefused>
}

export type SpaceSubtreeListedSpace = {
  readonly spaceId: string
  readonly spaceSlug: string
  readonly name: string
  readonly description: string | null
  readonly depth: number
  readonly personId: string
}

export class SpaceSubtreeCommandService extends Context.Service<
  SpaceSubtreeCommandService,
  SpaceSubtreeCommandServiceApi
>()("@outer/distro/SpaceSubtreeCommandService") {}

export type SpaceSubtreeSearchRequest = {
  readonly query: string
  readonly limit: number
  readonly cursor: string | null
  readonly parent?: string
}

type AuthorContext = {
  readonly sourceTask: TaskView
  readonly address: AuthoringAddress
  readonly author: Extract<OwnerPrincipalRef, { kind: "context_identity" }>
  readonly personId: string
  readonly conversation: boolean
  readonly rootScope: TaskRef | null
  readonly rootRef: PersonalRootRef
  readonly sourceComputer: SpaceMountProjectionNode
  readonly visible: ReadonlyMap<string, SpaceSubtreeSearchSpace>
  readonly turnEvidenceRef: TaskEvidenceRef
  readonly commandInputEvidenceRefs: ReadonlyArray<TaskEvidenceRef>
}

type DelegationActor = {
  readonly author: Extract<OwnerPrincipalRef, { kind: "context_identity" }>
  readonly personId: string
  readonly sourceSpaceId: string
}

type ProposedDelegation =
  | {
      readonly command: "create_task"
      readonly request: SpaceSubtreeCreateRootInput
    }
  | {
      readonly command: "add_task"
      readonly request: SpaceSubtreeAddTaskInput
    }

type AdmittedUnderCommand = {
  readonly decidedAt: string
  readonly targetSpaceId: string
  readonly targetRootRef: TaskRef
  readonly targetTaskId: string
  readonly created: SpaceSubtreeCommandReceipt["created"]
}

function createdIn(
  trees: ReadonlyArray<TaskCreateNode> | undefined,
  roots: ReadonlyArray<{ readonly taskId: string; readonly rootId: string }>,
): SpaceSubtreeCommandReceipt["created"] {
  return roots.map((root, index) => ({
    key: trees?.[index]?.key ?? null,
    ...root,
  }))
}

type TargetTask = {
  readonly task: TaskView
  readonly space: SpaceSubtreeSearchSpace
}

type SchedulerControlRequirements = Effect.Services<
  ReturnType<
    AttemptSchedulerServiceApi["cancelTask" | "interruptTask" | "accept"]
  >
>

type AnswerRequirements = Effect.Services<
  ReturnType<typeof answerSpaceThreadAsk>
>

function spaceSubtreeCommandId(input: {
  readonly sourceTaskId: string
  readonly attemptId: string
  readonly toolCallId?: string
  readonly command: SpaceSubtreeCommandKind
  readonly request: unknown
}) {
  return durableIdentityDigest("outer.space-subtree-command.v1", [
    canonicalJson({
      sourceTaskId: input.sourceTaskId,
      attemptId: input.attemptId,
      toolCallId: input.toolCallId ?? null,
      command: input.command,
      request: input.request,
    }),
  ]).pipe(Effect.map((digest) => `space-subtree-command:sha256:${digest}`))
}

type ControlMode = "steer_task" | "cancel_task" | "interrupt_task"

function subtreeAdmissionReceiptId(commandId: string) {
  return `space-subtree-admission:${commandId}`
}

function proposesDelegation(command: SpaceSubtreeCommandKind) {
  return command === "create_task" || command === "add_task"
}

const RefusalOrSkipSchema = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("skipped") }),
  Schema.Struct({ optionId: Schema.Literal("deny") }),
  Schema.Struct({ action: Schema.Literals(["decline", "cancel"]) }),
])

function refusesOrSkips(answer: unknown) {
  return Option.isSome(
    Schema.decodeUnknownOption(RefusalOrSkipSchema)(answer, {
      onExcessProperty: "error",
    }),
  )
}

const QUESTION_KINDS: ReadonlySet<string> = new Set([
  "request_input",
  "question",
])

function askedQuestionOf(ask: {
  readonly kind: string
  readonly payloadJson: string
}) {
  if (!QUESTION_KINDS.has(ask.kind)) return undefined
  const payload = Option.getOrUndefined(
    Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
    )(ask.payloadJson),
  )
  if (payload === undefined || appliedByDomain({ payload })) return undefined
  return questionOfPayload(payload)
}

export type PersonWord = {
  readonly turnId: string
  readonly personId: string
  readonly sentAt: string
}

type AskToAnswer = {
  readonly kind: string
  readonly payloadJson: string
  readonly personId: string
  readonly createdAt: string
}

type AskAnswerRuling =
  | { readonly ruling: "answer"; readonly response: GatewayRecord }
  | {
      readonly ruling: "submit"
      readonly field: QuestionConfigField
      readonly changes: ConfigDraftValues
    }
  | { readonly ruling: "refused"; readonly message: string }

const decodeDraftChanges = Schema.decodeUnknownOption(
  Schema.Struct({ values: Schema.optional(ConfigDraftValuesSchema) }),
  { onExcessProperty: "error" },
)

const NEVER_ON_WORD_FIELDS: ReadonlySet<string> = new Set([
  "secret",
  "file",
  "location",
])

const askPayloadOf = (ask: AskToAnswer) =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
    )(ask.payloadJson),
  )

function isApproval(ask: AskToAnswer) {
  if (ask.kind === "permission") return true
  const payload = askPayloadOf(ask)
  return (
    QUESTION_KINDS.has(ask.kind) &&
    payload !== undefined &&
    appliedByDomain({ payload })
  )
}

const notOnWord = (word: PersonWord) =>
  `person_message_not_after: ${word.turnId} is not a message this request's person sent after it was asked, so it does not answer it and nothing was answered. Name their message that tells you to, sent after the card.`

function askAnswerRuling(input: {
  readonly ask: AskToAnswer
  readonly answer: GatewayRecord
  readonly word: PersonWord | undefined
}): AskAnswerRuling {
  const { ask, answer, word } = input
  if (refusesOrSkips(answer)) return { ruling: "answer", response: answer }
  const onWord =
    word !== undefined &&
    word.personId === ask.personId &&
    word.sentAt > ask.createdAt
  const question = askedQuestionOf(ask)
  if (question === undefined) {
    if (!isApproval(ask))
      return {
        ruling: "refused",
        message:
          "Only the person answers this request, on the request itself. Main may refuse or skip it.",
      }
    if (word === undefined)
      return {
        ruling: "refused",
        message:
          "An approval is answered by the person: on the request itself, or by telling you to in their own message, which you name with personMessage, its Message id. Main may refuse or skip it.",
      }
    return onWord
      ? { ruling: "answer", response: answer }
      : { ruling: "refused", message: notOnWord(word) }
  }
  if (questionTaskMayAnswer(question))
    return { ruling: "answer", response: answer }
  if (question.fields.some((field) => NEVER_ON_WORD_FIELDS.has(field.kind)))
    return {
      ruling: "refused",
      message:
        "A question with a secret, file or location field is answered only by the person, on the request itself; Main may refuse or skip it.",
    }
  if (word === undefined)
    return {
      ruling: "refused",
      message:
        "A drafted change is submitted by the person: on its form, or by telling you to in their own message, which you name with personMessage, its Message id. Main may refuse or skip it.",
    }
  if (!onWord) return { ruling: "refused", message: notOnWord(word) }
  const config = question.fields.find(
    (field): field is QuestionConfigField => field.kind === "config",
  )
  const changes = decodeDraftChanges(answer)
  if (config === undefined || Option.isNone(changes))
    return {
      ruling: "refused",
      message:
        'A drafted change is answered with {"values": {<form field id>: <value>}}, only the fields the person asked to change, or {} to submit it as drafted; nothing was answered.',
    }
  return {
    ruling: "submit",
    field: config,
    changes: changes.value.values ?? {},
  }
}

function submittedDraft(input: {
  readonly submit: ConfigDraftSubmitApi["submit"] | undefined
  readonly status: string
  readonly personId: string
  readonly spaceId: string
  readonly field: QuestionConfigField
  readonly changes: ConfigDraftValues
}) {
  return Effect.gen(function* () {
    if (input.submit === undefined)
      return yield* refused(
        "person_answer_required",
        "This computer cannot submit a drafted change for the person, so it waits for them on its form; nothing was changed.",
      )
    if (input.status !== "pending")
      return yield* refused(
        "ask_refused",
        "That drafted change was already answered or closed, so nothing was changed.",
      )
    const { outcome } = yield* input
      .submit({
        personId: input.personId,
        spaceId: input.spaceId,
        field: input.field,
        changes: input.changes,
      })
      .pipe(
        Effect.mapError((cause) =>
          refused(
            cause.code === "config_for_the_person"
              ? "person_answer_required"
              : "ask_refused",
            `${cause.code}: ${cause.message}`,
          ),
        ),
      )
    return { values: { [input.field.id]: outcome } } satisfies GatewayRecord
  })
}

const terminalStatuses = new Set(["settled", "failed", "canceled"])
const interruptibleStatuses = new Set(["running"])

function refused(
  code: SpaceSubtreeCommandRefused["code"],
  message: string,
  cause?: unknown,
) {
  return new SpaceSubtreeCommandRefused({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function messageOf(cause: unknown) {
  return Predicate.isError(cause) ? cause.message : String(cause)
}

function innermostMessage(cause: unknown) {
  let message = messageOf(cause)
  let current: unknown = cause
  for (let depth = 0; depth < 16; depth += 1) {
    if (!Predicate.hasProperty(current, "cause")) break
    current = current.cause
    if (
      Predicate.hasProperty(current, "message") &&
      Predicate.isString(current.message)
    )
      message = current.message
  }
  return message
}

function dependencyFailed(message: string) {
  return (cause: unknown) =>
    cause instanceof SpaceSubtreeCommandRefused
      ? cause
      : refused("dependency_failed", message, cause)
}

function collectSubtree(
  node: SpaceMountProjectionNode,
  depth: number,
  into: Array<{
    readonly node: SpaceMountProjectionNode
    readonly depth: number
  }>,
) {
  into.push({ node, depth })
  for (const child of node.children) collectSubtree(child, depth + 1, into)
}

function findSpaceNode(
  node: SpaceMountProjectionNode,
  spaceId: string,
): SpaceMountProjectionNode | null {
  if (node.spaceRef.spaceId === spaceId) return node
  for (const child of node.children) {
    const found = findSpaceNode(child, spaceId)
    if (found) return found
  }
  return null
}

function authoringSourceScope(address: AuthoringAddress): AdmissionSourceScope {
  return { kind: "root", rootRef: address.sourceScope.rootRef }
}

function isSettled(task: TaskView) {
  return (
    task.settlement?.lifecycle === "terminal" ||
    terminalStatuses.has(task.status)
  )
}

function cursorOffset(input: {
  readonly cursor: string | null
  readonly snapshotRevision: string
}) {
  if (input.cursor === null) return Effect.succeed(0)
  const match = /^space-subtree-cursor\.v1:(sha256:[0-9a-f]{64}):(\d+)$/.exec(
    input.cursor,
  )
  const offset = match ? Number(match[2]) : Number.NaN
  if (
    !match ||
    match[1] !== input.snapshotRevision ||
    !Number.isSafeInteger(offset)
  ) {
    return Effect.fail(
      refused(
        "cursor_invalid",
        "The search cursor is malformed or belongs to a different snapshot.",
      ),
    )
  }
  return Effect.succeed(offset)
}

export const spaceSubtreeCommandServiceLayer = Layer.effect(
  SpaceSubtreeCommandService,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const tasks = yield* TaskQueryService
    const shortIds = yield* makeTaskShortIds.pipe(
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.provideService(SqliteGatewayDatabase, sqlite),
    )
    const addresses = yield* AdmissionReceiptRepository
    const spaceRepository = yield* SpaceRepository
    const mounts = yield* SpaceMountRepository
    const identities = yield* ContextIdentityPersistenceRepository
    const accepts = yield* AdmitSubmissionCommandService
    const conversations = yield* ConversationReader
    const search = yield* SpaceSubtreeTaskSearch
    const collectives = yield* CollectiveMembershipAuthority
    const scheduler = yield* AttemptSchedulerService
    const taskCommands = yield* TaskCommandService
    const interactions = yield* TaskInteractionService
    const taskPlaces = yield* TaskPlaceAuthority
    const journal = yield* Journal
    const localComputer = yield* LocalComputerIdentity
    const rulesStore = yield* Effect.serviceOption(SpaceRulesStore)
    const graphAdmission = yield* Effect.serviceOption(
      TaskGraphAdmissionService,
    )
    const rootAuthority = yield* Effect.serviceOption(TaskAuthorityRepository)
    const schedulerContext =
      yield* Effect.context<SchedulerControlRequirements>()
    const disclosureContext = yield* Effect.context<
      | Journal
      | ConversationReader
      | TaskQueryService
      | OuterSpacesRepository
      | SqliteGatewayDatabase
      | Crypto.Crypto
    >()
    const disclosureRefused = (cause: unknown) =>
      cause instanceof TaskDisclosureRefused
        ? refused("disclosure_widening", cause.message, cause)
        : dependencyFailed("The Task's read restriction is unavailable.")(cause)
    const requesterAudience = (taskId: string) =>
      taskAudienceReaders(taskId).pipe(
        Effect.provide(disclosureContext),
        Effect.mapError(disclosureRefused),
        Effect.flatMap((audience) =>
          audience === null
            ? Effect.fail(
                refused(
                  "disclosure_widening",
                  "The readers of the delegating Task's Space, or of a Space it read, are unknown on this computer, so it cannot say who reads its result.",
                ),
              )
            : Effect.succeed(audience),
        ),
      )
    const answerContext = yield* Effect.context<AnswerRequirements>()

    const searchedFor = (
      input: SpaceSubtreeInvocation & {
        readonly request: SpaceSubtreeSearchRequest
      },
    ) =>
      Effect.gen(function* () {
        const context = yield* resolveReader(input.sourceTaskId)
        const searched: Types.Mutable<
          Parameters<SpaceSubtreeTaskSearchApi["matchTexts"]>[0]
        > = {
          personId: context.personId,
          viewer: context.viewer,
          visibility: "space_standing",
          spaces: [...context.visible.values()],
          query: input.request.query,
        }
        if (context.rootScope) searched.rootId = context.rootScope.taskId
        if (context.ownTaskOnly) searched.authorPersonId = context.personId
        if (input.request.parent !== undefined)
          searched.parentTaskId = input.request.parent
        return searched
      })

    const withStorage = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.provideService(AdmissionReceiptRepository, addresses),
        Effect.provideService(SpaceRepository, spaceRepository),
        Effect.provideService(Crypto.Crypto, crypto),
      )

    const authorTree = (input: {
      readonly sourceTask: TaskView
      readonly author: Extract<OwnerPrincipalRef, { kind: "context_identity" }>
      readonly conversation: boolean
    }) =>
      Effect.gen(function* () {
        const author = input.author
        const conversation = input.conversation
        const sourceSpaceId = input.sourceTask.spaceRef.spaceId
        const root = yield* mounts
          .loadPersonalRoot(author.contextIdentityId)
          .pipe(
            Effect.catchIf(
              (error) => error.code === "not_found",
              (error) =>
                refused(
                  "setup_not_finished",
                  "Setup is not finished: this turn's author has no Main yet, and a turn's commands reach only the Spaces beneath its author's Main. Onboarding designates Main when setup finishes.",
                  error,
                ),
            ),
          )
        const tree = yield* projectPersonalRootTree(
          root.rootRef,
          yield* mounts.listViewerMountStructure(author),
        )
        const sourceComputer = findSpaceNode(tree.root, sourceSpaceId)
        if (!sourceComputer)
          return yield* refused(
            "author_unavailable",
            "The conversation's Space is not mounted in the author's tree.",
          )
        const candidates: Array<{
          readonly node: SpaceMountProjectionNode
          readonly depth: number
        }> = []
        if (conversation) collectSubtree(sourceComputer, 0, candidates)
        else candidates.push({ node: sourceComputer, depth: 0 })
        const standing = new Map<
          string,
          { readonly node: SpaceMountProjectionNode; readonly depth: number }
        >()
        for (const candidate of candidates) {
          const spaceId = candidate.node.spaceRef.spaceId
          if (standing.has(spaceId)) continue
          const revision = yield* viewerStandingRevision({
            spaceId,
            principal: author,
          })
          if (revision === null) continue
          const mountAuthorized = yield* mounts
            .loadMount(candidate.node.mountRef)
            .pipe(
              Effect.as(true),
              Effect.catchIf(
                (error) =>
                  error.code === "unauthorized" || error.code === "not_found",
                () => Effect.succeed(false),
              ),
            )
          if (mountAuthorized) standing.set(spaceId, candidate)
        }
        if (!standing.has(sourceSpaceId))
          return yield* refused(
            "author_unavailable",
            "The author has no standing in the conversation's Space.",
          )
        const slugRows = yield* sqlite.db
          .select({
            id: outerUserSpaces.id,
            slug: outerUserSpaces.slug,
            ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
            ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
          })
          .from(outerUserSpaces)
          .where(inArray(outerUserSpaces.id, [...standing.keys()]))
          .all()
        const visible = new Map<string, SpaceSubtreeSearchSpace>()
        for (const row of slugRows) {
          const entry = standing.get(row.id)
          if (!entry) continue
          visible.set(row.id, {
            spaceId: row.id,
            spaceSlug: row.slug,
            depth: entry.depth,
            mountRef: entry.node.mountRef,
          })
        }
        return { rootRef: root.rootRef, sourceComputer, visible }
      })

    const ownSpaceReach = (input: {
      readonly sourceTask: TaskView
      readonly reader: Extract<OwnerPrincipalRef, { kind: "context_identity" }>
    }) =>
      Effect.gen(function* () {
        const spaceId = input.sourceTask.spaceRef.spaceId
        const revision = yield* viewerStandingRevision({
          spaceId,
          principal: input.reader,
        })
        if (revision === null)
          return yield* refused(
            "author_unavailable",
            "The Task's person has no standing in the Task's Space.",
          )
        const row = yield* sqlite.db
          .select({
            slug: outerUserSpaces.slug,
            ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
            ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
          })
          .from(outerUserSpaces)
          .where(eq(outerUserSpaces.id, spaceId))
          .get()
        if (!row)
          return yield* refused(
            "target_unavailable",
            `Space ${spaceId} does not exist.`,
          )
        return new Map<string, SpaceSubtreeSearchPlace>([
          [
            spaceId,
            {
              spaceId,
              spaceSlug: row.slug,
              depth: 0,
            },
          ],
        ])
      })

    const authoringTurnOf = (sourceTask: TaskView) =>
      Effect.gen(function* () {
        const own = yield* standingAuthoredTurnRootFor({ task: sourceTask })
        if (Option.isSome(own))
          return Option.some({
            authoringTask: sourceTask,
            authored: own.value,
          })
        return yield* commissioningTurnRootFor({
          task: sourceTask,
          loadTask: tasks.getTask,
        })
      })

    const authorContextFor = (
      sourceTask: TaskView,
      commissioning: CommissioningTurnRoot<TaskView>,
    ) =>
      Effect.gen(function* () {
        const authored = commissioning.authored
        const conversation = authored.kind === "conversation"
        const address = authored.address
        if (
          address.taskRef.taskId !== commissioning.authoringTask.taskId ||
          address.viewer.kind !== "context_identity"
        )
          return yield* refused(
            "author_unavailable",
            "The conversation turn has no personal authoring address.",
          )
        const author = address.viewer
        const localAuthor = personRef(sourceTask.identity.personId)
        const groupSpeaker =
          !ownerPrincipalRefsEqual(localAuthor, author) &&
          isGroupConversation(sourceTask) &&
          (yield* spacesStoodIn(sqlite, author.contextIdentityId)).has(
            sourceTask.spaceRef.spaceId,
          )
        if (!ownerPrincipalRefsEqual(localAuthor, author) && !groupSpeaker)
          return yield* refused(
            "author_unavailable",
            "The conversation turn's author and space do not match its admitted address.",
          )
        const { rootRef, sourceComputer, visible } = yield* authorTree({
          sourceTask,
          author,
          conversation,
        })
        const [turnEvidenceRef] = address.commissionEvidenceRefs
        const commandInputEvidenceRefs = [turnEvidenceRef]
        return {
          sourceTask,
          address,
          author,
          personId: groupSpeaker
            ? author.contextIdentityId
            : sourceTask.identity.personId,
          conversation,
          rootScope: conversation ? null : sourceTask.rootRef,
          rootRef,
          sourceComputer,
          visible,
          turnEvidenceRef,
          commandInputEvidenceRefs,
        } satisfies AuthorContext
      })

    const resolveAuthor = (sourceTaskId: string) =>
      withStorage(
        Effect.gen(function* () {
          const maybeTask = yield* tasks.getTask(sourceTaskId)
          if (Option.isNone(maybeTask))
            return yield* refused(
              "not_space_conversation",
              `Task ${sourceTaskId} does not exist.`,
            )
          const sourceTask = maybeTask.value
          const commissioning = yield* authoringTurnOf(sourceTask)
          if (Option.isNone(commissioning))
            return yield* refused(
              "not_space_conversation",
              "Subtree commands are offered only to a Space conversation turn or to a turn typed inside a root Task.",
            )
          return yield* authorContextFor(sourceTask, commissioning.value)
        }),
      ).pipe(
        Effect.mapError(
          dependencyFailed(
            "The conversation turn's author and subtree could not be resolved.",
          ),
        ),
      )

    const resolveReader = (sourceTaskId: string) =>
      withStorage(
        Effect.gen(function* () {
          const maybeTask = yield* tasks.getTask(sourceTaskId)
          if (Option.isNone(maybeTask))
            return yield* refused(
              "target_unavailable",
              `Task ${sourceTaskId} does not exist.`,
            )
          const sourceTask = maybeTask.value
          const commissioning = yield* authoringTurnOf(sourceTask)
          if (Option.isSome(commissioning)) {
            const context = yield* authorContextFor(
              sourceTask,
              commissioning.value,
            )
            return {
              personId: context.personId,
              author: context.author,
              viewer: context.author,
              visible: context.visible,
              rootScope: context.rootScope,
              ownTaskOnly: false,
            }
          }
          const owner = personRef(sourceTask.identity.personId)
          const visible = yield* ownSpaceReach({ sourceTask, reader: owner })
          const root =
            sourceTask.rootRef.taskId === sourceTask.taskId
              ? Option.some(sourceTask)
              : yield* tasks.getTaskWindowed(
                  sourceTask.rootRef.taskId,
                  NO_TASK_CONTENT,
                )
          const declaredForWholeSpace = Option.exists(
            root,
            (task) =>
              task.declaration !== undefined &&
              task.declaration.member === undefined,
          )
          return {
            personId: sourceTask.identity.personId,
            author: owner,
            viewer: owner,
            visible,
            rootScope: null,
            ownTaskOnly: !declaredForWholeSpace,
          }
        }),
      ).pipe(
        Effect.mapError(
          dependencyFailed(
            "The searching Task's reader could not be resolved.",
          ),
        ),
      )

    const targetScope = (
      space: SpaceSubtreeSearchSpace,
    ): AdmissionSourceScope => ({
      kind: "space",
      space: decodeSpaceRef({ spaceId: space.spaceId }),
      sourceMountRef: space.mountRef,
    })

    const resolveTargetAuthority = (
      context: Pick<AuthorContext, "author" | "personId">,
      spaceId: string,
    ) =>
      Effect.gen(function* () {
        const row = yield* sqlite.db
          .select({
            ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
            ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
          })
          .from(outerUserSpaces)
          .where(eq(outerUserSpaces.id, spaceId))
          .get()
        if (!row)
          return yield* refused(
            "target_unavailable",
            `Space ${spaceId} does not exist.`,
          )
        const ownerPrincipal: OwnerPrincipalRef =
          row.ownerPrincipalKind === "collective"
            ? { kind: "collective", collectiveContextId: row.ownerPrincipalId }
            : {
                kind: "context_identity",
                contextIdentityId: row.ownerPrincipalId,
              }
        if (ownerPrincipalRefsEqual(ownerPrincipal, context.author))
          return {
            ownerPrincipal: context.author,
            actingPrincipal: context.author,
            source: "local_auth_context",
            authorityRef: `person:${context.personId}`,
          } satisfies TaskAdmissionAuthority
        if (ownerPrincipal.kind === "collective") {
          const collective = yield* collectives
            .current({ owner: ownerPrincipal, actor: context.author })
            .pipe(
              Effect.mapError((cause) =>
                refused(
                  "not_target_member",
                  `The author is not a current member of the collective owning Space ${spaceId}.`,
                  cause,
                ),
              ),
            )
          return {
            ownerPrincipal,
            actingPrincipal: context.author,
            source: "collective_authority",
            authorityRef: collective.member.membershipId,
          } satisfies TaskAdmissionAuthority
        }
        const membershipRow = yield* sqlite.db
          .select({
            membershipId: outerSpaceCurrentMemberships.membershipId,
          })
          .from(outerSpaceCurrentMemberships)
          .where(
            and(
              eq(outerSpaceCurrentMemberships.spaceId, spaceId),
              eq(
                outerSpaceCurrentMemberships.principalKind,
                "context_identity",
              ),
              eq(
                outerSpaceCurrentMemberships.principalId,
                context.author.contextIdentityId,
              ),
            ),
          )
          .get()
        const membership = membershipRow
          ? yield* spaceRepository.loadCurrentMembership(
              membershipRow.membershipId,
            )
          : undefined
        if (
          !membership ||
          membership.status !== "active" ||
          membership.space.spaceId !== spaceId ||
          !ownerPrincipalRefsEqual(membership.principal, context.author)
        )
          return yield* refused(
            "not_target_member",
            `The author holds no active membership in Space ${spaceId}.`,
          )
        const memberMetadata = {
          membershipId: membership.membershipId,
          membershipRevision: membership.revision,
        }
        return {
          ownerPrincipal,
          actingPrincipal: context.author,
          source: "space_subtree_delegation",
          authorityRef: `space-membership:${membership.membershipId}:${membership.revision}`,
          metadata: memberMetadata,
        } satisfies TaskAdmissionAuthority
      }).pipe(
        Effect.mapError(
          dependencyFailed(
            "The target Space's authority could not be resolved.",
          ),
        ),
      )

    const isDefaultRootOf = (
      from: {
        readonly sourceSpaceId: string
        readonly author: AuthorContext["author"]
      },
      spaceId: string,
      rootId: string,
    ) =>
      Option.isNone(rulesStore) || spaceId === from.sourceSpaceId
        ? Effect.succeed(false)
        : defaultRootFor({
            spaceId,
            viewer: from.author.contextIdentityId,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.provideService(SpaceRulesStore, rulesStore.value),
            Effect.map(
              (root) => Option.isSome(root) && root.value.taskId === rootId,
            ),
            Effect.mapError(
              dependencyFailed("The Space's default root is unreadable."),
            ),
          )

    const answeredByItsOwnSpace = (
      from: Parameters<typeof isDefaultRootOf>[0],
      spaceId: string,
      rootId: string,
    ) =>
      Effect.gen(function* () {
        return (
          Option.isSome(
            yield* conversationRootOf(rootId).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
              Effect.mapError(
                dependencyFailed("The root Task's root is unreadable."),
              ),
            ),
          ) && !(yield* isDefaultRootOf(from, spaceId, rootId))
        )
      })

    const currentSpaceOfRoot = (
      context: AuthorContext,
      rootId: string,
      access: "write" | "control",
      recordedSpaceId?: string,
    ) =>
      Effect.gen(function* () {
        if (context.rootScope && context.rootScope.taskId !== rootId)
          return yield* refused(
            "outside_root",
            `A turn typed inside root Task ${context.rootScope.taskId} acts only within that root Task.`,
          )
        const rootSpaceId =
          recordedSpaceId ??
          (yield* spaceRepository
            .loadRootSpace(rootId)
            .pipe(
              Effect.mapError((cause) =>
                refused(
                  "target_unavailable",
                  `root Task ${rootId} has no Space.`,
                  cause,
                ),
              ),
            )).spaceId
        const space = context.visible.get(rootSpaceId)
        if (!space)
          return yield* refused(
            "outside_subtree",
            `root Task ${rootId} is not in this Space's subtree within the author's visibility.`,
          )
        const conversationRoot = yield* answeredByItsOwnSpace(
          {
            sourceSpaceId: context.sourceTask.spaceRef.spaceId,
            author: context.author,
          },
          rootSpaceId,
          rootId,
        )
        if (access === "write" && conversationRoot)
          return yield* refused(
            "conversation_target",
            "A Space conversation is answered by its own Space; subtree commands never write into it.",
          )
        if (conversationRoot && rootId !== context.sourceTask.rootRef.taskId)
          return yield* refused(
            "conversation_target",
            "Another Space's conversation is steered, canceled and interrupted only by its own Space's turns.",
          )
        return space
      })

    const namedTaskId = (
      context: AuthorContext,
      named: string,
      kind: "task" | "root",
    ) =>
      Effect.gen(function* () {
        const exact = yield* tasks
          .hasTask(named)
          .pipe(Effect.mapError(dependencyFailed("Task lookup failed.")))
        if (exact) return named
        const resolved = yield* shortIds
          .resolve({ spaceIds: [...context.visible.keys()], text: named })
          .pipe(
            Effect.mapError((cause) =>
              cause._tag === "TaskShortIdAmbiguous"
                ? refused("ambiguous_short_id", cause.message, cause)
                : dependencyFailed("Short id lookup failed.")(cause),
            ),
          )
        if (Option.isNone(resolved)) return named
        if (kind === "root" && resolved.value.rootId !== resolved.value.taskId)
          return yield* refused(
            "not_root",
            `Short id ${named} names Task ${resolved.value.taskId}, which is not a root Task.`,
          )
        return resolved.value.taskId
      })

    const requireTargetTask = (
      context: AuthorContext,
      taskId: string,
      operation: TaskControlOperation,
    ) =>
      Effect.gen(function* () {
        if (taskId === context.sourceTask.taskId)
          return yield* refused(
            "self_target",
            "A conversation Task never steers, cancels or interrupts itself.",
          )
        const maybeTask = yield* tasks
          .getTask(taskId)
          .pipe(Effect.mapError(dependencyFailed("Task lookup failed.")))
        if (Option.isNone(maybeTask))
          return yield* refused(
            "target_unavailable",
            `Task ${taskId} does not exist.`,
          )
        const task = maybeTask.value
        const space = yield* currentSpaceOfRoot(
          context,
          task.rootRef.taskId,
          "control",
        )
        const target = yield* resolveTargetAuthority(context, space.spaceId)
        const owner = yield* tasks
          .getTaskOwnerBinding(taskId)
          .pipe(Effect.mapError(dependencyFailed("Task owner lookup failed.")))
        if (
          !owner ||
          !ownerPrincipalRefsEqual(owner.ownerPrincipal, target.ownerPrincipal)
        )
          return yield* refused(
            "target_refused",
            `Task ${taskId} does not belong to its Space's owner tenancy.`,
          )
        yield* requireTaskControlAuthorPrincipal({
          task,
          caller: context.author,
          operation,
          tenancyOwner: owner.ownerPrincipal,
        }).pipe(
          Effect.andThen(
            operation === "steer"
              ? Effect.void
              : requireTaskTreeControlAuthorPrincipal({
                  taskId,
                  caller: context.author,
                  operation,
                  tenancyOwner: owner.ownerPrincipal,
                }),
          ),
          Effect.provideService(SqliteGatewayDatabase, sqlite),
          Effect.provideService(
            ContextIdentityPersistenceRepository,
            identities,
          ),
          Effect.mapError((refusal) =>
            refused("not_author_owned", refusal.message),
          ),
        )
        return { task, space } satisfies TargetTask
      })

    const commandIdentity = (input: {
      readonly invocation: SpaceSubtreeInvocation
      readonly command: SpaceSubtreeCommandKind
      readonly request: unknown
    }) =>
      spaceSubtreeCommandId({
        sourceTaskId: input.invocation.sourceTaskId,
        attemptId: input.invocation.attemptId,
        ...(input.invocation.toolCallId && !proposesDelegation(input.command)
          ? { toolCallId: input.invocation.toolCallId }
          : {}),
        command: input.command,
        request: input.request,
      }).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(dependencyFailed("Command identity hashing failed.")),
      )

    const commandOutcome = (input: {
      readonly context: AuthorContext
      readonly invocation: SpaceSubtreeInvocation
      readonly commandId: string
      readonly command: SpaceSubtreeCommandKind
      readonly targetSpaceId: string
      readonly targetRootRef: TaskRef
      readonly targetTaskId: string
      readonly consequenceClass: SpaceSubtreeDelegatedConsequence | null
      readonly targetEvidenceRefs: ReadonlyArray<TaskEvidenceRef>
      readonly created?: SpaceSubtreeCommandReceipt["created"]
      readonly decidedAt?: string
    }) =>
      Effect.gen(function* () {
        const receipt = yield* Schema.decodeUnknownEffect(
          SpaceSubtreeCommandReceiptSchema,
        )(
          {
            schemaVersion: SPACE_SUBTREE_COMMAND_SCHEMA_VERSION,
            commandId: input.commandId,
            command: input.command,
            author: input.context.author,
            sourceTaskRef: {
              kind: "task",
              taskId: input.context.sourceTask.taskId,
            },
            sourceRelation:
              input.context.address.taskRef.taskId ===
              input.context.sourceTask.taskId
                ? "authoring_turn"
                : "commissioned_turn",
            authoringTurn: {
              taskRef: input.context.address.taskRef,
              turnId: input.context.address.turnId,
            },
            turnEvidenceRef: input.context.turnEvidenceRef,
            returnAddressRef: input.context.address.addressRef,
            targetSpaceRef: { spaceId: input.targetSpaceId },
            targetRootRef: input.targetRootRef,
            targetTaskRef: { kind: "task", taskId: input.targetTaskId },
            consequenceClass: input.consequenceClass,
            targetEvidenceRefs: input.targetEvidenceRefs,
            created: input.created ?? [],
            decidedAt: input.decidedAt ?? input.invocation.requestedAt,
          },
          { onExcessProperty: "error" },
        )
        return { receipt } satisfies SpaceSubtreeCommandOutcome
      }).pipe(
        Effect.mapError(dependencyFailed("The command outcome is invalid.")),
      )

    const withCommandId = (input: {
      readonly invocation: SpaceSubtreeInvocation
      readonly command: SpaceSubtreeCommandKind
      readonly request: unknown
      readonly run: (commandId: string) => CommandEffect
    }) => commandIdentity(input).pipe(Effect.flatMap(input.run))

    const remotelyRequestedUnder = (input: {
      readonly sourceTaskId: string
      readonly commandId: string
    }) =>
      Effect.gen(function* () {
        const place = yield* conversations.placeOfTask(input.sourceTaskId)
        const rows = yield* readJournalSubjectRecords({
          database: sqlite,
          scope: journalSpaceScope(place.spaceId),
          groups: [commandRequestedKind.group],
          subject: input.sourceTaskId,
        })
        for (const row of rows) {
          const entry = yield* decodeStoredRecord(row.recordJson).pipe(
            Effect.flatMap((record) =>
              resolveJournalEntry({ record, revision: row.revision }, sqlite),
            ),
          )
          if (entry.kind !== commandRequestedKind.kind) continue
          const requested = yield* Schema.decodeUnknownEffect(
            CommandRequestedSchema,
          )(entry.value)
          if (
            requested.commandId === input.commandId &&
            requested.kind === DELEGATED_TASK_COMMAND
          )
            return Option.some({
              spaceId: requested.target,
              requestedAt: entry.authoredAt,
            })
        }
        return Option.none()
      })

    const admittedRootsUnder = (input: {
      readonly sourceTaskId: string
      readonly commandId: string
      readonly trees: ReadonlyArray<TaskCreateNode> | undefined
      readonly intoRootId?: string | undefined
    }): Effect.Effect<
      Option.Option<AdmittedUnderCommand>,
      SpaceSubtreeCommandRefused
    > =>
      Effect.gen(function* () {
        const rows = yield* sqlite.db
          .select({ taskId: taskRows.taskId })
          .from(taskRows)
          .where(
            sql`json_extract(${taskRows.definitionJson}, '$.metadata.authoredFrom.commandId') = ${input.commandId} AND json_extract(${taskRows.definitionJson}, '$.returnTo.taskId') = ${input.sourceTaskId}`,
          )
          .all()
        const admitted = (yield* Effect.forEach(rows, (row) =>
          tasks.getTask(row.taskId),
        )).flatMap((task) => (Option.isSome(task) ? [task.value] : []))
        if (admitted.length > 0) {
          const treeKeys = delegatedTreeKeys(input.trees)
          const position = (task: TaskView) =>
            treeKeys.indexOf(
              Option.getOrUndefined(
                Schema.decodeUnknownOption(
                  Schema.Struct({ treeKey: Schema.String }),
                )(task.metadata?.["authoredFrom"]),
              )?.treeKey,
            )
          const roots = admitted.toSorted(
            (left, right) =>
              position(left) - position(right) ||
              compareCanonicalText(left.taskId, right.taskId),
          )
          const first = roots[0]!
          return Option.some({
            decidedAt:
              first.lineage?.find(
                (edge) =>
                  edge.relation === "started_from" &&
                  edge.taskRef.taskId === input.sourceTaskId,
              )?.createdAt ?? first.createdAt,
            targetSpaceId: first.spaceRef.spaceId,
            targetRootRef: first.rootRef,
            targetTaskId: first.taskId,
            created: roots.map((root) => ({
              key: input.trees?.[position(root)]?.key ?? null,
              taskId: root.taskId,
              rootId: root.rootRef.taskId,
            })),
          })
        }
        const remote = yield* remotelyRequestedUnder(input)
        if (Option.isNone(remote)) return Option.none()
        const taskIds = yield* delegatedRootIds(input).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
        )
        const taskId = taskIds[0]
        if (taskId === undefined) return Option.none()
        return Option.some({
          decidedAt: remote.value.requestedAt,
          targetSpaceId: remote.value.spaceId,
          targetRootRef: {
            kind: "task" as const,
            taskId: input.intoRootId ?? taskId,
          },
          targetTaskId: taskId,
          created: createdIn(
            input.trees,
            taskIds.map((id) => ({
              taskId: id,
              rootId: input.intoRootId ?? id,
            })),
          ),
        })
      }).pipe(Effect.mapError(dependencyFailed("Replay lookup failed.")))

    const admittedOutcome = (input: {
      readonly context: AuthorContext
      readonly invocation: SpaceSubtreeInvocation
      readonly commandId: string
      readonly proposed: ProposedDelegation
      readonly admitted: AdmittedUnderCommand
    }) =>
      commandOutcome({
        context: input.context,
        invocation: input.invocation,
        commandId: input.commandId,
        command: input.proposed.command,
        targetSpaceId: input.admitted.targetSpaceId,
        targetRootRef: input.admitted.targetRootRef,
        targetTaskId: input.admitted.targetTaskId,
        consequenceClass: delegatedTaskConsequence({
          delegatingHint: input.proposed.request.consequence ?? null,
        }),
        targetEvidenceRefs: [],
        created: input.admitted.created,
        decidedAt: input.admitted.decidedAt,
      })

    const inboundDelegationKind = (input: {
      readonly sourceSpaceId: string
      readonly space: SpaceSubtreeSearchSpace
    }) =>
      input.space.spaceId === input.sourceSpaceId
        ? Effect.succeed("same_space" as const)
        : spaceRepository.loadCurrentLaw(input.space.spaceId).pipe(
            Effect.map((law) => law.inboundDelegation),
            Effect.catchTag("SpaceRepositoryError", (error) =>
              error.code === "not_found"
                ? Effect.succeed("auto_accept" as const)
                : Effect.fail(error),
            ),
            Effect.mapError(
              dependencyFailed(
                "The target Space's inbound delegation policy could not be read.",
              ),
            ),
          )

    const requireInboundDelegationAdmits = (input: {
      readonly sourceSpaceId: string
      readonly space: SpaceSubtreeSearchSpace
      readonly approval: SpaceSubtreeDelegationDecision | null
      readonly fromAnotherComputer: boolean
    }) =>
      Effect.gen(function* () {
        const inbound = yield* inboundDelegationKind(input)
        if (inbound === "refuse")
          return yield* refused(
            "inbound_delegation_refused",
            `Space ${input.space.spaceSlug} refuses delegated Tasks, so nothing was created there.`,
          )
        if (inbound !== "member_approval_required" || input.approval !== null)
          return false
        if (input.fromAnotherComputer) return true
        return yield* refused(
          "member_approval_required",
          `Space ${input.space.spaceSlug} began admitting delegated Tasks only after one of its members approves it, so nothing was created there.`,
        )
      })

    const delegationRoute = (spaceId: string) =>
      resolveDelegationRoute(spaceId).pipe(
        Effect.provideService(SpaceRepository, spaceRepository),
        Effect.provideService(LocalComputerIdentity, localComputer),
        Effect.mapError(
          dependencyFailed("The target Space's holder could not be resolved."),
        ),
      )

    const delegationApprovers = (context: AuthorContext, spaceId: string) =>
      Effect.gen(function* () {
        const current = yield* listCurrentTargetApprovers(spaceId)
        const ordered = [
          ...current.filter(
            (principal) =>
              principal.contextIdentityId === context.author.contextIdentityId,
          ),
          ...current.filter(
            (principal) =>
              principal.contextIdentityId !== context.author.contextIdentityId,
          ),
        ]
        const addressable = yield* Effect.forEach(ordered, (principal) =>
          requirePersonSpaceStanding({
            space: context.sourceTask.spaceRef,
            principal,
          }).pipe(
            Effect.as(Option.some(principal)),
            Effect.catchTag("InteractionAddressingRefusal", () =>
              Effect.succeed(Option.none()),
            ),
          ),
        )
        return addressable
          .flatMap((principal) =>
            Option.isSome(principal) ? [principal.value] : [],
          )
          .slice(0, 1)
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.mapError(
          dependencyFailed("The target Space's approvers could not be read."),
        ),
      )

    const delegationApprovalRequestId = (input: {
      readonly commandId: string
    }) =>
      subtreeDelegationApprovalRequestId(input.commandId).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(dependencyFailed("Approval identity failed.")),
      )

    const delegationApprovalTask = (input: {
      readonly rootId: string
      readonly interactionId: string
    }) =>
      Effect.gen(function* () {
        const [taskId] = yield* tasks.listRequestTaskIds({
          rootId: input.rootId,
          requestId: input.interactionId,
        })
        return taskId === undefined
          ? Option.none<TaskView>()
          : yield* tasks.getTask(taskId)
      })

    const delegationApprovalRecord = (input: {
      readonly rootId: string
      readonly interactionId: string
    }) =>
      Effect.gen(function* () {
        const task = yield* delegationApprovalTask(input)
        if (Option.isNone(task)) return null
        const interaction = yield* requestRecordOf({
          database: sqlite,
          task: task.value,
        })
        return interaction === null ? null : { task: task.value, interaction }
      })

    const awaitDelegationApproval = (input: {
      readonly context: AuthorContext
      readonly invocation: SpaceSubtreeInvocation
      readonly commandId: string
      readonly interactionId: string
      readonly memberApproval: boolean
      readonly recordsWith?: Effect.Effect<void, Error>
      readonly space: SpaceSubtreeSearchSpace
      readonly proposed:
        | {
            readonly command: "create_task"
            readonly request: SpaceSubtreeCreateRootInput
          }
        | {
            readonly command: "add_task"
            readonly request: SpaceSubtreeAddTaskInput
          }
    }) =>
      Effect.gen(function* () {
        const { context } = input
        const sourceTaskId = context.sourceTask.taskId
        const raising =
          context.sourceTask.attempts.find(
            (attempt) =>
              attempt.execution.attemptRef.attemptId ===
              input.invocation.attemptId,
          ) ??
          context.sourceTask.attempts.findLast((attempt) =>
            isActiveAttemptStatus(attempt.status),
          )
        if (!raising)
          return yield* refused(
            "dependency_failed",
            `Attempt ${input.invocation.attemptId} is not part of conversation Task ${sourceTaskId}, so no approval can wait on it.`,
          )
        const { interactionId } = input
        const existing =
          (yield* delegationApprovalRecord({
            rootId: context.sourceTask.rootRef.taskId,
            interactionId,
          }).pipe(
            Effect.mapError(
              dependencyFailed("The delegation approval could not be read."),
            ),
          ))?.interaction ?? null
        const existingProposal =
          existing === null
            ? Option.none()
            : subtreeDelegationProposalFromInteraction(existing)
        const expiresAt = Option.isSome(existingProposal)
          ? existingProposal.value.expiresAt
          : new Date(
              Date.parse(input.invocation.requestedAt) +
                SUBTREE_DELEGATION_APPROVAL_WINDOW_MS,
            ).toISOString()
        const proposal = Option.isSome(existingProposal)
          ? existingProposal.value
          : yield* Schema.decodeUnknownEffect(
              SpaceSubtreeDelegationProposalSchema,
            )(
              {
                schemaVersion: SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
                kind: "space_subtree_delegation_approval",
                commandId: input.commandId,
                sourceTaskRef: { kind: "task", taskId: sourceTaskId },
                attemptId: input.invocation.attemptId,
                toolCallId: input.invocation.toolCallId ?? null,
                requestedAt: input.invocation.requestedAt,
                author: context.author,
                targetSpaceRef: { spaceId: input.space.spaceId },
                expiresAt,
                ...input.proposed,
              },
              { onExcessProperty: "error" },
            ).pipe(
              Effect.mapError(dependencyFailed("The proposal is invalid.")),
            )
        const what =
          input.proposed.command === "create_task"
            ? input.proposed.request.title === undefined
              ? `start a root Task for "${input.proposed.request.request}"`
              : `start "${input.proposed.request.title}"`
            : `add Tasks to root Task ${input.proposed.request.rootId}`
        const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        const interaction: TaskInteractionRequestRecord = existing
          ? {
              personId: existing.personId,
              id: existing.id,
              kind: existing.kind,
              status: "pending",
              response: null,
              createdAt: existing.createdAt,
              updatedAt: existing.updatedAt,
              payload: existing.payload,
            }
          : {
              personId: context.personId,
              id: interactionId,
              kind: "choice",
              status: "pending",
              response: null,
              createdAt,
              updatedAt: createdAt,
              payload: {
                addressee: {
                  kind: "person",
                  principals: input.memberApproval
                    ? yield* delegationApprovers(context, input.space.spaceId)
                    : [context.author],
                },
                scope: {
                  taskId: sourceTaskId,
                  attemptId: raising.execution.attemptRef.attemptId,
                },
                subtreeDelegationApproval: yield* Schema.encodeEffect(
                  SpaceSubtreeDelegationProposalSchema,
                )(proposal).pipe(
                  Effect.mapError(dependencyFailed("The proposal is invalid.")),
                ),
                presentation: input.memberApproval
                  ? {
                      title: "Approve delegated Tasks?",
                      message: [
                        `A conversation asks to ${what} in Space ${input.space.spaceSlug}, which admits delegated Tasks only after one of its members approves it: ${input.proposed.request.request}`,
                        ...forwardedLines(input.proposed.request.forwarded),
                        ...recurringLines(input.proposed.request.trees),
                      ].join("\n"),
                      options: [
                        { id: "approve", label: "Approve" },
                        { id: "deny", label: "Don't approve" },
                      ],
                    }
                  : {
                      title: "Allow these standing Tasks?",
                      message: [
                        `Allow these standing Tasks in Space ${input.space.spaceSlug} to run each time their triggers fire?`,
                        ...recurringLines(input.proposed.request.trees),
                      ].join("\n"),
                      options: [
                        { id: "approve", label: "Allow" },
                        { id: "deny", label: "Deny" },
                      ],
                    },
                optionResolution: {
                  approve: { outcome: "grant" },
                  deny: { outcome: "reject" },
                },
              },
            }
        yield* interactions
          .request({
            ...approvalRecordsWith(input.recordsWith),
            requester: SUBTREE_DELEGATION_APPROVAL_REQUESTER,
            interaction,
          })
          .pipe(
            Effect.mapError(
              dependencyFailed("The delegation approval could not be asked."),
            ),
          )
        const pending = yield* Schema.decodeUnknownEffect(
          SpaceSubtreeDelegationPendingSchema,
        )({
          schemaVersion: SPACE_SUBTREE_COMMAND_SCHEMA_VERSION,
          kind: "delegation_approval_pending",
          commandId: proposal.commandId,
          command: input.proposed.command,
          targetSpaceRef: { spaceId: input.space.spaceId },
          interactionId,
          expiresAt,
          settlement: {
            lifecycle: "waiting",
            terminalOutcome: null,
            continuation: null,
          },
        }).pipe(
          Effect.mapError(dependencyFailed("The pending result is invalid.")),
        )
        return yield* new SpaceSubtreeDelegationAwaitingApproval({
          code: "awaiting_member_approval",
          message: input.memberApproval
            ? `Space ${input.space.spaceSlug} admits delegated Tasks only after one of its members approves it; the proposal waits for that approval until ${expiresAt}.`
            : `Standing Tasks with triggers run only once the person allows them: a card asks them, and the proposal waits for that answer until ${expiresAt}.`,
          pending,
        })
      })

    const requireAudienceApproval = (input: {
      readonly context: AuthorContext
      readonly invocation: SpaceSubtreeInvocation
      readonly commandId: string
      readonly space: SpaceSubtreeSearchSpace
      readonly disclosureApproved: boolean
      readonly recordsWith?: Effect.Effect<void, Error>
      readonly proposed:
        | {
            readonly command: "create_task"
            readonly request: SpaceSubtreeCreateRootInput
          }
        | {
            readonly command: "add_task"
            readonly request: SpaceSubtreeAddTaskInput
          }
    }) =>
      Effect.gen(function* () {
        const { context } = input
        const sourceTaskId = context.sourceTask.taskId
        const audience = audienceOf(yield* requesterAudience(sourceTaskId))
        const targetReaders = yield* readHeldSpaceReaders(
          sqlite,
          input.space.spaceId,
        ).pipe(
          Effect.mapError(
            dependencyFailed("The target Space's readers could not be read."),
          ),
        )
        if (
          input.disclosureApproved ||
          !wouldWidenAudience({ audience, targetReaders })
        )
          return yield* Effect.void
        const interactionId = yield* subtreeDisclosureApprovalRequestId(
          input.commandId,
        ).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError(dependencyFailed("Approval identity failed.")),
        )
        const [asked] = yield* tasks
          .listRequestTaskIds({
            rootId: context.sourceTask.rootRef.taskId,
            requestId: interactionId,
          })
          .pipe(
            Effect.mapError(
              dependencyFailed("The disclosure approval could not be read."),
            ),
          )
        const askedTask =
          asked === undefined
            ? undefined
            : Option.getOrUndefined(
                yield* tasks
                  .getTask(asked)
                  .pipe(
                    Effect.mapError(
                      dependencyFailed(
                        "The disclosure approval could not be read.",
                      ),
                    ),
                  ),
              )
        if (askedTask !== undefined) {
          const answer = yield* requestRecordOf({
            database: sqlite,
            task: askedTask,
          }).pipe(
            Effect.mapError(
              dependencyFailed("The disclosure approval could not be read."),
            ),
          )
          if (answer !== null && approvedDisclosure(answer))
            return yield* Effect.void
          if (askedTask.settlement?.lifecycle === "terminal")
            return yield* refused(
              "delegation_not_approved",
              `Delegating into Space ${input.space.spaceSlug} would show this conversation's request to people who cannot read it, and that was not approved, so nothing was created there.`,
            )
        }
        const raising =
          context.sourceTask.attempts.find(
            (attempt) =>
              attempt.execution.attemptRef.attemptId ===
              input.invocation.attemptId,
          ) ??
          context.sourceTask.attempts.findLast((attempt) =>
            isActiveAttemptStatus(attempt.status),
          )
        if (!raising)
          return yield* refused(
            "dependency_failed",
            `Attempt ${input.invocation.attemptId} is not part of conversation Task ${sourceTaskId}, so no approval can wait on it.`,
          )
        const expiresAt = new Date(
          Date.parse(input.invocation.requestedAt) +
            SUBTREE_DELEGATION_APPROVAL_WINDOW_MS,
        ).toISOString()
        const wider =
          targetReaders === null
            ? "whose readers this computer does not know"
            : `whose readers include ${[...targetReaders].filter((person) => audience === null || !audience.has(person)).length} people who cannot read this conversation`
        if (asked === undefined) {
          const proposal = yield* Schema.encodeEffect(
            SubtreeDisclosureApprovalSchema,
          )({
            schemaVersion: SPACE_SUBTREE_DISCLOSURE_APPROVAL_SCHEMA_VERSION,
            kind: "space_subtree_disclosure_approval",
            commandId: input.commandId,
            sourceTaskRef: { kind: "task", taskId: sourceTaskId },
            attemptId: input.invocation.attemptId,
            toolCallId: input.invocation.toolCallId ?? null,
            requestedAt: input.invocation.requestedAt,
            author: context.author,
            targetSpaceRef: { spaceId: input.space.spaceId },
            audience: [...(audience ?? [])].toSorted(compareCanonicalText),
            targetReaders:
              targetReaders === null
                ? null
                : [...targetReaders].toSorted(compareCanonicalText),
            ...input.proposed,
          }).pipe(Effect.mapError(dependencyFailed("The proposal is invalid.")))
          const createdAt = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          yield* interactions
            .request({
              ...approvalRecordsWith(input.recordsWith),
              requester: SUBTREE_DISCLOSURE_APPROVAL_REQUESTER,
              interaction: {
                personId: context.personId,
                id: interactionId,
                kind: "choice",
                status: "pending",
                response: null,
                createdAt,
                updatedAt: createdAt,
                payload: {
                  addressee: {
                    kind: "person",
                    principals: [context.author],
                  },
                  scope: {
                    taskId: sourceTaskId,
                    attemptId: raising.execution.attemptRef.attemptId,
                  },
                  subtreeDisclosureApproval: proposal,
                  presentation: {
                    title: "Share this request with a wider Space?",
                    message: [
                      `This conversation asks to delegate to Space ${input.space.spaceSlug}, ${wider}. They will see the request: ${input.proposed.request.request}`,
                      ...forwardedLines(input.proposed.request.forwarded),
                    ].join("\n"),
                    options: [
                      { id: "approve", label: "Share it" },
                      { id: "deny", label: "Don't share" },
                    ],
                  },
                  optionResolution: {
                    approve: { outcome: "grant" },
                    deny: { outcome: "reject" },
                  },
                },
              },
            })
            .pipe(
              Effect.mapError(
                dependencyFailed("The disclosure approval could not be asked."),
              ),
            )
        }
        const pending = yield* Schema.decodeUnknownEffect(
          SpaceSubtreeDelegationPendingSchema,
        )({
          schemaVersion: SPACE_SUBTREE_COMMAND_SCHEMA_VERSION,
          kind: "delegation_approval_pending",
          commandId: input.commandId,
          command: input.proposed.command,
          targetSpaceRef: { spaceId: input.space.spaceId },
          interactionId,
          expiresAt,
          settlement: {
            lifecycle: "waiting",
            terminalOutcome: null,
            continuation: null,
          },
        }).pipe(
          Effect.mapError(dependencyFailed("The pending result is invalid.")),
        )
        return yield* new SpaceSubtreeDelegationAwaitingApproval({
          code: "awaiting_disclosure_approval",
          message: `Space ${input.space.spaceSlug} is ${wider}, so this delegation waits for approval to share the request there.`,
          pending,
        })
      })

    const decidedDelegationApproval = (input: {
      readonly context: AuthorContext
      readonly interactionId: string
    }): Effect.Effect<
      Option.Option<SpaceSubtreeCommandOutcome>,
      SpaceSubtreeCommandRefused
    > =>
      Effect.gen(function* () {
        const { interactionId } = input
        const found = yield* delegationApprovalRecord({
          rootId: input.context.sourceTask.rootRef.taskId,
          interactionId,
        }).pipe(
          Effect.mapError(
            dependencyFailed("The delegation approval could not be read."),
          ),
        )
        if (found === null || found.interaction.status === "pending")
          return Option.none<SpaceSubtreeCommandOutcome>()
        if (found.interaction.status !== "resolved")
          return yield* refused(
            "delegation_not_approved",
            `The approval this delegation waited for ended ${found.interaction.status} without being approved, so nothing was created there.`,
          )
        const settled = yield* settleDelegation({
          interaction: found.interaction,
          requestTaskId: found.task.taskId,
          context: input.context,
        }).pipe(
          Effect.mapError((cause: SubtreeDelegationApprovalError) =>
            refused("dependency_failed", cause.message, cause),
          ),
        )
        if (settled.outcome.kind === "delegation_refused")
          return yield* refused(
            "delegation_not_approved",
            `${settled.outcome.message} (${settled.outcome.reason}${settled.outcome.code === null ? "" : `: ${settled.outcome.code}`})`,
          )
        if (settled.admitted === null)
          return yield* refused(
            "dependency_failed",
            `Delegation approval ${interactionId} admitted its proposal without its command outcome.`,
          )
        return Option.some(settled.admitted)
      })

    const delegatedPlace = (input: {
      readonly actor: DelegationActor
      readonly spaceId: string
      readonly places: SpaceSubtreePlaces | undefined
    }) =>
      Effect.gen(function* () {
        const [head, ...fallbacks] = input.places ?? []
        const place = yield* taskPlaces
          .pin({
            spaceId: input.spaceId,
            author: input.actor.author,
            ...(head === undefined
              ? {}
              : {
                  requested: {
                    ...head,
                    ...(fallbacks.length === 0 ? {} : { fallbacks }),
                  },
                }),
          })
          .pipe(
            agentWithoutPlace("agent"),
            Effect.mapError((cause) =>
              cause._tag === "TaskPlaceRefusedError"
                ? refused(
                    "place_refused",
                    `${cause.refusal.reason}: ${cause.message}`,
                    cause.refusal,
                  )
                : refused("dependency_failed", cause.message, cause),
            ),
          )
        return taskPlacePin({ choice: place })
      })

    const targetMemberApprover = (input: {
      readonly actor: DelegationActor
      readonly space: SpaceSubtreeSearchSpace
    }) =>
      Effect.gen(function* () {
        const members = yield* listCurrentTargetApprovers(
          input.space.spaceId,
        ).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
          Effect.mapError(
            dependencyFailed("The target Space's members could not be read."),
          ),
        )
        const approver =
          members.find(
            (member) =>
              member.contextIdentityId === input.actor.author.contextIdentityId,
          ) ?? members[0]
        if (approver === undefined)
          return yield* refused(
            "member_approval_required",
            `Space ${input.space.spaceSlug} has no member to approve delegated Tasks, so nothing was created there.`,
          )
        return approver
      })

    const askTargetMember = (input: {
      readonly actor: DelegationActor
      readonly approver: ContextIdentityOwnerPrincipalRef
      readonly space: SpaceSubtreeSearchSpace
      readonly commandId: string
      readonly taskId: string
      readonly request: string
      readonly forwarded: ReadonlyArray<ForwardedTurn> | undefined
      readonly requestedAt: string
    }) =>
      Effect.gen(function* () {
        const approver = input.approver
        const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        return yield* interactions
          .request({
            requester: SUBTREE_DELEGATION_APPROVAL_REQUESTER,
            forTask: input.taskId,
            review: false,
            interaction: {
              personId: input.actor.personId,
              id: `delegation-approval:${input.taskId}`,
              kind: "choice",
              status: "pending",
              response: null,
              createdAt,
              updatedAt: createdAt,
              payload: {
                addressee: { kind: "person", principals: [approver] },
                delegationApproval: { commandId: input.commandId },
                presentation: {
                  title: "Approve delegated Tasks?",
                  message: [
                    `Tasks were delegated into Space ${input.space.spaceSlug} from another computer, and this Space runs delegated Tasks only after one of its members approves it: ${input.request}`,
                    ...forwardedLines(input.forwarded),
                  ].join("\n"),
                  options: [
                    { id: "approve", label: "Approve" },
                    { id: "deny", label: "Don't approve" },
                  ],
                },
                optionResolution: {
                  approve: { outcome: "grant" },
                  deny: { outcome: "reject" },
                },
              },
            },
          })
          .pipe(
            Effect.mapError(
              dependencyFailed("The member approval could not be asked."),
            ),
          )
      })

    const admitChildren = (input: {
      readonly commandId: string
      readonly createdTaskId: string
      readonly rootId: string
      readonly originEvidenceRef: TaskEvidenceRef
      readonly children: ReadonlyArray<TaskCreateNode>
      readonly requestedAt: string
      readonly forkedConversation: ReadonlyArray<TaskForkedTurn>
      readonly fileHandoff: TaskFileHandoff
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(graphAdmission) || Option.isNone(rootAuthority))
          return yield* refused(
            "target_unavailable",
            "This computer cannot admit the created Task's children.",
          )
        const root = yield* rootAuthority.value
          .getRoot(input.rootId)
          .pipe(Effect.mapError(dependencyFailed("root Task lookup failed.")))
        const ordinary = Option.getOrUndefined(root)
        if (ordinary === undefined || ordinary.kind !== "ordinary")
          return yield* refused(
            "target_refused",
            `root Task ${input.rootId} cannot take children created with its Task.`,
          )
        const proposal = yield* Effect.try({
          try: () =>
            decodeTaskGraphProposal({
              proposalId: `delegated:${input.commandId}`,
              rootId: ordinary.rootId,
              expectedPriorHeadRevisionId: ordinary.graphHeadRevisionId,
              rootGoalRef: ordinary.goalHead,
              parentTaskId: input.createdTaskId,
              originEvidenceRef: input.originEvidenceRef,
              trees: input.children,
              fileHandoff: input.fileHandoff,
            }),
          catch: (cause) =>
            refused(
              "target_refused",
              "The created Task's children are invalid.",
              cause,
            ),
        })
        const receipt = yield* graphAdmission.value
          .admit({
            proposal,
            actorAttemptId: null,
            proposedAt: input.requestedAt,
            forkedConversation: input.forkedConversation,
          })
          .pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError((cause) =>
              cause._tag === "TaskGraphAdmissionRefused"
                ? refused(
                    "target_refused",
                    `${cause.refusal.kind}: ${cause.message}`,
                    cause,
                  )
                : dependencyFailed(
                    "The created Task's children could not be admitted.",
                  )(cause),
            ),
          )
        return receipt.labelMap.map(
          (entry) => [entry.label, entry.taskRef.taskId] as const,
        )
      })

    const queueForwarded = (input: {
      readonly turns: ReadonlyArray<ForwardedTurn>
      readonly sourceTaskId: string
      readonly personId: string
      readonly taskId: string
      readonly requestedAt: string
    }) =>
      Effect.gen(function* () {
        if (input.turns.length === 0) return
        const source = yield* tasks.getTask(input.sourceTaskId)
        const actorTaskId = Option.exists(
          source,
          (task) => task.identity.personId === input.personId,
        )
          ? input.sourceTaskId
          : input.taskId
        yield* Effect.forEach(
          input.turns,
          (turn) =>
            scheduler.queueBeforeStart(
              forwardedTurnMessage({
                actorTaskId,
                personId: input.personId,
                authorityRefs: [],
                taskId: input.taskId,
                turn,
                requestedAt: input.requestedAt,
              }),
            ),
          { discard: true },
        )
      })

    const namedResultsTarget = (input: {
      readonly taskId: string
      readonly fromAnotherComputer: boolean
    }) =>
      Effect.gen(function* () {
        if (input.fromAnotherComputer)
          return yield* refused(
            "target_refused",
            `results_to_refused: Task ${input.taskId} is on the computer that asked, so a Task made here cannot have it woken by its results. Nothing was created.`,
          )
        const target = yield* tasks
          .getTask(input.taskId)
          .pipe(Effect.mapError(dependencyFailed("Task lookup failed.")))
        if (Option.isNone(target))
          return yield* refused(
            "target_refused",
            `results_to_refused: Task ${input.taskId} was not found, so it cannot be woken by this Task's results. Nothing was created.`,
          )
        return {
          taskId: target.value.taskId,
          rootRef: {
            kind: "task" as const,
            taskId: target.value.rootRef.taskId,
          },
        } satisfies TaskReturnTo
      })

    const admitInTarget = (input: {
      readonly actor: DelegationActor
      readonly commandId: string
      readonly space: SpaceSubtreeSearchSpace
      readonly target: AdmitSubmissionCommand["target"]
      readonly title: string | undefined
      readonly request: string
      readonly consequenceHint: SpaceSubtreeDelegatedConsequence | null
      readonly places: SpaceSubtreePlaces | undefined
      readonly approval: SpaceSubtreeDelegationDecision | null
      readonly authorityExpiresAt: string | null
      readonly requestedAt: string
      readonly returnTo: TaskReturnTo
      readonly authoredFrom: GatewayJsonObject
      readonly lineage: ReadonlyArray<TaskLineageRef>
      readonly sourceScope: AdmissionSourceScope
      readonly taskIds?: ReadonlyArray<string>
      readonly readRestriction: ReadonlyArray<string>
      readonly tools: ReadonlyArray<string> | undefined
      readonly replyOnly?: boolean | undefined
      readonly fromAnotherComputer?: boolean
      readonly trees?: ReadonlyArray<TaskCreateNode> | undefined
      readonly parentTaskId?: string | undefined
      readonly forkedConversation?: ReadonlyArray<TaskForkedTurn> | undefined
      readonly fileHandoff?: TaskFileHandoff | undefined
      readonly forwarded?: ReadonlyArray<ForwardedTurn> | undefined
    }) =>
      Effect.gen(function* () {
        const admit = accepts.acceptDelegated
        if (!admit)
          return yield* refused(
            "dependency_failed",
            "Delegated admission is unavailable in this runtime.",
          )
        const target = yield* resolveTargetAuthority(
          input.actor,
          input.space.spaceId,
        )
        const askMember = yield* requireInboundDelegationAdmits({
          sourceSpaceId: input.actor.sourceSpaceId,
          space: input.space,
          approval: input.approval,
          fromAnotherComputer: input.fromAnotherComputer === true,
        })
        const memberApprover = askMember
          ? yield* targetMemberApprover(input)
          : null
        if (
          input.authorityExpiresAt !== null &&
          input.authorityExpiresAt <=
            new Date(yield* Clock.currentTimeMillis).toISOString()
        )
          return yield* refused(
            "authority_expired",
            `The delegation's authority expired at ${input.authorityExpiresAt}, so nothing was created in Space ${input.space.spaceSlug}.`,
          )
        if (input.target.kind === "root") {
          const taskTree = yield* tasks
            .getTask(input.target.rootRef.taskId)
            .pipe(Effect.mapError(dependencyFailed("root Task lookup failed.")))
          if (Option.isNone(taskTree))
            return yield* refused(
              "target_unavailable",
              "The root Task is unavailable.",
            )
          yield* requireTaskControlAuthorPrincipal({
            task: taskTree.value,
            caller: input.actor.author,
            operation: "steer",
            tenancyOwner: target.ownerPrincipal,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.mapError((cause) =>
              refused("not_author_owned", cause.message),
            ),
          )
        }
        const issue =
          input.trees === undefined
            ? undefined
            : delegatedForestIssue(input.trees)
        if (issue !== undefined)
          return yield* refused(
            "target_refused",
            `${issue.code}: ${issue.message}`,
          )
        const consequence = delegatedTaskConsequence({
          delegatingHint: input.consequenceHint,
        })
        const delegatedAuthority: DelegatedAuthority = {
          author: input.actor.author,
          approver: input.approval?.approver ?? null,
          expiresAt: input.authorityExpiresAt,
        }
        const treeKeys = delegatedTreeKeys(input.trees)
        const taskIdByKey = new Map<string, string>()
        const roots = yield* Effect.forEach(
          input.trees ?? [undefined],
          (tree, index) =>
            Effect.gen(function* () {
              const treeKey = treeKeys[index]
              const commandId =
                treeKey === undefined
                  ? input.commandId
                  : `${input.commandId}:${treeKey}`
              const authoredFrom: GatewayJsonObject =
                treeKey === undefined
                  ? input.authoredFrom
                  : { ...input.authoredFrom, treeKey }
              const request =
                tree === undefined ? input.request : goalContentText(tree.goal)
              const title = tree === undefined ? input.title : taskTitleOf(tree)
              const listed =
                tree?.places !== undefined && "list" in tree.places
                  ? tree.places
                  : undefined
              const node =
                tree === undefined
                  ? undefined
                  : taskCreateTreeWithin(
                      tree,
                      new Set(
                        flattenTaskCreateTrees(tree.children ?? []).map(
                          (entry) => entry.node.key,
                        ),
                      ),
                    )
              const submission: AdmitSubmissionCommand["submission"] = {
                kind: "prompt",
                ...(title === undefined ? {} : { summary: title }),
                parts: [{ kind: "text", text: request }],
                metadata: { authoredFrom },
              }
              const place = yield* delegatedPlace({
                actor: input.actor,
                spaceId: input.space.spaceId,
                places: listed?.list ?? input.places,
              })
              const namedTarget = resultsTargetOf(tree)
              const returnTo =
                namedTarget === undefined ||
                namedTarget === input.returnTo.taskId
                  ? input.returnTo
                  : yield* namedResultsTarget({
                      taskId: namedTarget,
                      fromAnotherComputer: input.fromAnotherComputer === true,
                    })
              const plan: DelegatedTaskPlan = {
                ...(place === undefined ? {} : { place }),
                returnTo,
                goal: node?.goal ?? {
                  statement: title ?? request,
                  details: request,
                },
                consequenceClass: consequence,
                metadata: {
                  authoredFrom,
                  delegatedAuthority,
                },
              }
              if (title !== undefined) plan.title = title
              const statusLine = taskStatusLineOf(node?.statusLine)
              if (statusLine !== undefined) plan.statusLine = statusLine
              const lineage = [
                ...input.lineage,
                ...(input.parentTaskId === undefined ||
                input.target.kind !== "root"
                  ? []
                  : [
                      {
                        relation: "parent" as const,
                        rootRef: input.target.rootRef,
                        taskRef: {
                          kind: "task" as const,
                          taskId: input.parentTaskId,
                        },
                        evidenceRefs: [],
                        createdAt: input.requestedAt,
                      },
                    ]),
              ]
              if (lineage.length > 0) plan.lineage = lineage
              if (node?.tools !== undefined && input.tools !== undefined) {
                const widened = toolsOutside(node.tools, input.tools)
                if (widened.length > 0)
                  return yield* refused(
                    "target_refused",
                    `tools_widened: the created Task's tools stay within its creator's, which do not include ${widened.join(", ")}.`,
                  )
              }
              const tools = node?.tools ?? input.tools
              if (tools !== undefined) plan.tools = tools
              const replyOnly =
                node?.replyOnly === true || input.replyOnly === true
                  ? true
                  : undefined
              if (replyOnly !== undefined) plan.replyOnly = replyOnly
              if (node !== undefined) {
                if (node.executor !== undefined) plan.executor = node.executor
                if (node.executionSelection !== undefined)
                  plan.executionSelection = {
                    selection: node.executionSelection,
                    source: "task_graph",
                  }
                if (node.standing !== undefined) plan.standing = node.standing
                if (node.triggers !== undefined) plan.triggers = node.triggers
                if (node.cwd !== undefined) plan.cwd = node.cwd
                if (node.instructions !== undefined)
                  plan.instructions = node.instructions
                if (node.budgets !== undefined) plan.budgets = node.budgets
                const detached =
                  input.parentTaskId !== undefined &&
                  input.target.kind === "root"
                    ? taskCreateNodeDetached(node)
                    : (node.detached ?? false)
                if (node.detached !== undefined || detached)
                  plan.detached = detached
                if (node.wake !== undefined) plan.wake = node.wake
                if (node.forkTurns !== undefined)
                  plan.forkTurns = forkedTurns({
                    fromTaskId: input.returnTo.taskId,
                    turns: node.forkTurns,
                    conversation: input.forkedConversation ?? [],
                  })
                const existing = existingTaskDependencies(node.dependsOn)
                if (existing.length > 0) plan.dependsOn = existing
              }
              const command: AdmitSubmissionCommand = {
                schemaVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
                idempotencyKey: commandId,
                identity: {
                  personId: input.actor.personId,
                  spaceId: input.space.spaceId,
                },
                sender: {
                  kind: "task",
                  taskId: input.returnTo.taskId,
                  ...(input.returnTo.route === undefined
                    ? {}
                    : { spaceId: input.returnTo.route.spaceId }),
                },
                target:
                  input.target.kind === "create_task"
                    ? title === undefined
                      ? { kind: "create_task" }
                      : { kind: "create_task", title }
                    : input.target,
                origin: {
                  kind: "user",
                  personId: input.actor.personId,
                  spaceId: input.space.spaceId,
                  occurredAt: input.requestedAt,
                  metadata: {
                    files:
                      input.fileHandoff
                        ?.find((handoff) => handoff.taskKey === node?.key)
                        ?.files.map((file) => ({ ...file })) ?? [],
                  },
                },
                submission,
                resourceScope: { kind: "space_wide" },
                task: plan,
                originEvidence: {
                  kind: "fact",
                  source: { kind: "user", label: "Space conversation command" },
                  summary: "Accepted the Space conversation command.",
                  visibility: "task",
                  metadata: { authoredFrom },
                },
                requestedAt: input.requestedAt,
              }
              const operation = {
                operation: "subtree_delegation" as const,
                ingressId: commandId,
                viewer: input.actor.author,
                sourceScope: input.sourceScope,
                commandFingerprint:
                  yield* taskEffectAdmissionCommandFingerprint(command).pipe(
                    Effect.provideService(Crypto.Crypto, crypto),
                    Effect.mapError((cause) =>
                      refused("target_refused", cause.message, cause),
                    ),
                  ),
                delegatingHint: input.consequenceHint,
              }
              const disposition = yield* admitTaskEffectOperation(
                operation,
              ).pipe(
                Effect.provideService(Crypto.Crypto, crypto),
                Effect.mapError((cause) =>
                  refused("target_refused", cause.message, cause),
                ),
              )
              const taskId = input.taskIds?.[index]
              const accepted = yield* admit({
                command,
                authority: target,
                request: operation,
                disposition,
                ...(taskId === undefined ? {} : { taskId }),
                readRestriction: input.readRestriction,
              }).pipe(
                Effect.provideService(Crypto.Crypto, crypto),
                Effect.mapError((cause) =>
                  refused(
                    "target_refused",
                    `The target Space refused the command: ${innermostMessage(cause)}`,
                    cause,
                  ),
                ),
              )
              const admittedSpace = yield* spaceRepository
                .loadTaskSpace(accepted.taskRef.taskId)
                .pipe(
                  Effect.mapError(
                    dependencyFailed("The admitted Task has no Space."),
                  ),
                )
              if (admittedSpace.spaceId !== input.space.spaceId)
                return yield* refused(
                  "dependency_failed",
                  "The admitted Task is not in its target Space.",
                )
              if (
                input.parentTaskId !== undefined &&
                (node === undefined || taskCreateNodeWaitedOn(node))
              )
                yield* taskCommands
                  .addDependencies({
                    taskId: input.parentTaskId,
                    dependsOn: [{ taskId: accepted.taskRef.taskId }],
                    reason: `Task ${input.parentTaskId} waits on the Task created under it.`,
                  })
                  .pipe(
                    Effect.mapError(
                      dependencyFailed(
                        "The parent's wait could not be recorded.",
                      ),
                    ),
                  )
              if (node !== undefined)
                taskIdByKey.set(node.key, accepted.taskRef.taskId)
              if (node?.children !== undefined && node.children.length > 0)
                for (const [label, childTaskId] of yield* admitChildren({
                  commandId,
                  createdTaskId: accepted.taskRef.taskId,
                  rootId: accepted.rootRef.taskId,
                  originEvidenceRef: accepted.originEvidenceRef,
                  children: node.children,
                  requestedAt: input.requestedAt,
                  forkedConversation: input.forkedConversation ?? [],
                  fileHandoff: input.fileHandoff ?? [],
                }))
                  taskIdByKey.set(label, childTaskId)
              return { accepted, request }
            }),
        )
        yield* Effect.forEach(
          delegatedJoinsAfterAdmission(input.trees ?? []),
          (joined) =>
            taskCommands
              .addDependencies({
                taskId: taskIdByKey.get(joined.key)!,
                dependsOn: joined.dependsOn.map((dependency) => ({
                  taskId: taskIdByKey.get(dependency.key)!,
                })),
                reason: `Command ${input.commandId} ordered ${joined.key} after a Task in another of its trees.`,
              })
              .pipe(
                Effect.mapError((cause) =>
                  Predicate.isTagged(cause, "TaskCommandPolicyError")
                    ? refused("target_refused", messageOf(cause), cause)
                    : dependencyFailed(
                        "The dependencies between the created trees could not be recorded.",
                      )(cause),
                ),
              ),
          { discard: true },
        )
        if (memberApprover !== null) {
          const approval = yield* askTargetMember({
            actor: input.actor,
            approver: memberApprover,
            space: input.space,
            commandId: input.commandId,
            taskId: roots[0]!.accepted.taskRef.taskId,
            request: roots.map((root) => root.request).join("\n"),
            forwarded: input.forwarded,
            requestedAt: input.requestedAt,
          })
          for (const root of roots.slice(1))
            yield* taskCommands
              .addDependencies({
                taskId: root.accepted.taskRef.taskId,
                dependsOn: [{ taskId: approval.requestTaskId }],
                reason: `Command ${input.commandId} requires one member approval for all its trees.`,
              })
              .pipe(
                Effect.mapError(
                  dependencyFailed(
                    "The forest's member approval wait could not be recorded.",
                  ),
                ),
              )
        }
        yield* Effect.forEach(
          roots,
          (root) => queueOpeningTurn(root.accepted.taskRef.taskId),
          { discard: true },
        ).pipe(
          Effect.andThen(
            queueForwarded({
              turns: input.forwarded ?? [],
              sourceTaskId: input.returnTo.taskId,
              personId: input.actor.personId,
              taskId: roots[0]!.accepted.taskRef.taskId,
              requestedAt: input.requestedAt,
            }),
          ),
          Effect.andThen(
            taskCommands.releaseWithin(
              roots.map((root) => root.accepted.taskRef.taskId),
            ),
          ),
          Effect.provideService(SqliteGatewayDatabase, sqlite),
          Effect.mapError(
            dependencyFailed("The delegated Tasks could not be started."),
          ),
        )
        return {
          accepted: roots[0]!.accepted,
          roots: roots.map((root) => root.accepted),
          consequence,
        }
      })

    const resultsTargetOf = (tree: TaskCreateNode | undefined) =>
      tree?.resultsTo === undefined ||
      tree.resultsTo === TASK_RESULTS_TO_CONVERSATION
        ? undefined
        : tree.resultsTo
    const resultsTargets = (trees: ReadonlyArray<TaskCreateNode> | undefined) =>
      (trees ?? []).flatMap((tree) => {
        const target = resultsTargetOf(tree)
        return target === undefined ? [] : [target]
      })
    const wakeResultsTargets = (input: {
      readonly trees: ReadonlyArray<TaskCreateNode> | undefined
      readonly rootIds: ReadonlyArray<string>
    }) =>
      Effect.forEach(
        (input.trees ?? []).flatMap((tree, index) => {
          const target = resultsTargetOf(tree)
          const rootId = input.rootIds[index]
          return target === undefined || rootId === undefined
            ? []
            : [{ target, rootId, key: tree.key }]
        }),
        ({ target, rootId, key }) =>
          taskCommands.addDependencies({
            taskId: target,
            dependsOn: [{ taskId: rootId }],
            reason: `Task ${target} is woken by the results of the new Task ${key}.`,
          }),
        { discard: true },
      )

    const waitFor = (input: {
      readonly sourceTaskId: string
      readonly taskIds: ReadonlyArray<string>
      readonly request: SpaceSubtreeCreateRootInput | SpaceSubtreeAddTaskInput
    }) =>
      input.request.waitForResult === true
        ? taskCommands
            .addDependencies({
              taskId: input.sourceTaskId,
              dependsOn: input.taskIds.map((taskId) => ({
                taskId,
                ...(input.request.deadline === undefined
                  ? {}
                  : { deadline: input.request.deadline }),
              })),
              reason: "The requester needs the delegated Task's result.",
            })
            .pipe(Effect.asVoid)
        : Effect.void

    const stageAdmission = (input: {
      readonly context: AuthorContext
      readonly commandId: string
      readonly spaceId: string
      readonly boundaryRefs: {
        readonly attemptRefs: ReadonlyArray<string>
        readonly disclosureRefs: ReadonlyArray<string>
      }
      readonly rootRef: TaskRef
      readonly taskRef: { readonly kind: "task"; readonly taskId: string }
      readonly decidedAt: string
    }) =>
      Effect.gen(function* () {
        const { context } = input
        if (!context.conversation) return
        const admissionReceiptId = subtreeAdmissionReceiptId(input.commandId)
        const receiptBase = {
          schemaVersion: SPACE_THREAD_SCHEMA_VERSION,
          receiptRef: {
            kind: "admission_receipt",
            receiptId: admissionReceiptId,
          },
          ingressId: input.commandId,
          idempotencyKey: admissionReceiptId,
          sourceScope: authoringSourceScope(context.address),
          lineage: { kind: "original" },
          outcome: {
            kind: "dedicated_root",
            placementBasis: {
              kind: "addressed",
              space: { spaceId: input.spaceId },
            },
            boundaryRefs: input.boundaryRefs,
            deliveryPolicy: { kind: "immediate" },
            sourceAddress: context.address,
            sourceTaskRef: context.address.taskRef,
            dedicatedRootRef: input.rootRef,
            dedicatedInitialTaskRef: input.taskRef,
            sourceEvidenceRef: context.turnEvidenceRef,
          },
          decidedAt: input.decidedAt,
        }
        const fingerprint = yield* durableIdentityDigest(
          "outer.space-subtree-admission-receipt.v1",
          [canonicalJson(receiptBase)],
        ).pipe(Effect.provideService(Crypto.Crypto, crypto))
        const admissionReceipt = yield* Schema.decodeUnknownEffect(
          AdmissionReceiptSchema,
        )({
          ...receiptBase,
          semanticFingerprint: `sha256:${fingerprint}`,
        })
        yield* addresses.stage(yield* planAdmissionReceipt(admissionReceipt))
      })

    const requestRemoteDelegation = (input: {
      readonly context: AuthorContext
      readonly invocation: SpaceSubtreeInvocation
      readonly commandId: string
      readonly space: SpaceSubtreeSearchSpace
      readonly route: Extract<DelegationRoute, { readonly kind: "remote" }>
      readonly title: string | undefined
      readonly request: string
      readonly consequenceHint: SpaceSubtreeDelegatedConsequence | null
      readonly proposed:
        | {
            readonly command: "create_task"
            readonly request: SpaceSubtreeCreateRootInput
          }
        | {
            readonly command: "add_task"
            readonly request: SpaceSubtreeAddTaskInput
          }
    }) =>
      Effect.gen(function* () {
        const { context } = input
        const created = input.proposed.request
        const named = resultsTargets(created.trees)[0]
        if (named !== undefined)
          return yield* refused(
            "target_refused",
            `results_to_refused: this Space's Tasks are made on another computer, which cannot wake Task ${named} with their results; leave resultsTo off, or set it to "creator". Nothing was created.`,
          )
        const taskIds = yield* delegatedRootIds({
          commandId: input.commandId,
          trees: created.trees,
        }).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError(dependencyFailed("Delegated identity failed.")),
        )
        const taskId = taskIds[0]!
        const place = yield* conversations
          .placeOfTask(context.sourceTask.taskId)
          .pipe(Effect.mapError(dependencyFailed("The source is unplaced.")))
        const readRestriction = yield* taskReadRestriction(
          context.sourceTask.taskId,
        ).pipe(
          Effect.provide(disclosureContext),
          Effect.mapError(disclosureRefused),
        )
        const audience = yield* requesterAudience(context.sourceTask.taskId)
        const commandFields = {
          schemaVersion: DELEGATED_TASK_COMMAND_SCHEMA_VERSION,
          commandId: input.commandId,
          author: context.author,
          source: {
            taskId: context.sourceTask.taskId,
            rootRef: context.sourceTask.rootRef,
            spaceId: place.spaceId,
          },
          targetSpaceId: input.space.spaceId,
          mountRef: input.space.mountRef,
          taskId,
          request: input.request,
          consequence: input.consequenceHint,
          places: created.places ?? null,
          authorityExpiresAt: created.authorityExpiresAt ?? null,
          requestedAt: input.invocation.requestedAt,
          readRestriction,
          audience,
        }
        const withFiles =
          created.fileHandoff === undefined
            ? commandFields
            : { ...commandFields, fileHandoff: created.fileHandoff }
        const withComputer =
          created.trees === undefined
            ? withFiles
            : { ...withFiles, trees: created.trees }
        const withConversation =
          created.forkedConversation === undefined
            ? withComputer
            : {
                ...withComputer,
                forkedConversation: created.forkedConversation,
              }
        const withForwarded =
          created.forwarded === undefined
            ? withConversation
            : { ...withConversation, forwarded: created.forwarded }
        const intoRoot =
          input.proposed.command === "add_task"
            ? {
                rootId: input.proposed.request.rootId,
                ...(input.proposed.request.parentTaskId === undefined
                  ? {}
                  : { parentTaskId: input.proposed.request.parentTaskId }),
              }
            : undefined
        const addressed =
          intoRoot === undefined
            ? withForwarded
            : { ...withForwarded, intoRoot }
        const titledFields =
          input.title === undefined
            ? addressed
            : { ...addressed, title: input.title }
        const withTools =
          context.sourceTask.tools === undefined
            ? titledFields
            : { ...titledFields, tools: context.sourceTask.tools }
        const payload = yield* Schema.decodeUnknownEffect(
          DelegatedTaskCommandSchema,
        )(
          context.sourceTask.replyOnly === true
            ? { ...withTools, replyOnly: true }
            : withTools,
        ).pipe(Effect.mapError(dependencyFailed("The command is invalid.")))
        return yield* taskCommands
          .withTaskTransaction(
            context.sourceTask.taskId,
            Effect.gen(function* () {
              yield* enqueueTaskCommand({
                journal,
                database: sqlite,
                place,
                taskId: context.sourceTask.taskId,
                personId: context.personId,
                commandId: input.commandId,
                kind: DELEGATED_TASK_COMMAND,
                target: input.space.spaceId,
                payload,
              }).pipe(Effect.provideService(Crypto.Crypto, crypto))
              yield* waitFor({
                sourceTaskId: context.sourceTask.taskId,
                taskIds,
                request: created,
              })
              return yield* commandOutcome({
                context,
                invocation: input.invocation,
                commandId: input.commandId,
                command: input.proposed.command,
                targetSpaceId: input.space.spaceId,
                targetRootRef: {
                  kind: "task",
                  taskId: intoRoot?.rootId ?? taskId,
                },
                targetTaskId: taskId,
                consequenceClass: delegatedTaskConsequence({
                  delegatingHint: input.consequenceHint,
                }),
                targetEvidenceRefs: [],
                created: createdIn(
                  created.trees,
                  taskIds.map((id) => ({
                    taskId: id,
                    rootId: intoRoot?.rootId ?? id,
                  })),
                ),
              })
            }),
          )
          .pipe(
            Effect.mapError(
              dependencyFailed("The delegation request did not commit."),
            ),
          )
      })

    const admitDelegated = (input: {
      readonly context: AuthorContext
      readonly invocation: SpaceSubtreeInvocation
      readonly commandId: string
      readonly command: "create_task" | "add_task"
      readonly space: SpaceSubtreeSearchSpace
      readonly target: AdmitSubmissionCommand["target"]
      readonly title: string | undefined
      readonly request: string
      readonly consequenceHint: SpaceSubtreeDelegatedConsequence | null
      readonly proposed:
        | {
            readonly command: "create_task"
            readonly request: SpaceSubtreeCreateRootInput
          }
        | {
            readonly command: "add_task"
            readonly request: SpaceSubtreeAddTaskInput
          }
      readonly approval: SpaceSubtreeDelegationDecision | null
      readonly disclosureApproved: boolean
      readonly recordsWith?: Effect.Effect<void, Error>
    }) =>
      Effect.gen(function* () {
        const { context } = input
        const actor: DelegationActor = {
          author: context.author,
          personId: context.personId,
          sourceSpaceId: context.sourceTask.spaceRef.spaceId,
        }
        if (input.space.spaceId !== actor.sourceSpaceId) {
          const uncountable = yield* taskBudgetCannotCrossSpaces({
            creatorTaskId: context.sourceTask.taskId,
            spaceName: `Space ${input.space.spaceSlug}`,
          }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
          if (uncountable !== undefined)
            return yield* refused("target_refused", uncountable)
        }
        yield* requireTaskDisclosure({
          taskId: context.sourceTask.taskId,
          targetSpaceId: input.space.spaceId,
          port: "delegation",
        }).pipe(
          Effect.provide(disclosureContext),
          Effect.mapError(disclosureRefused),
        )
        yield* requireAudienceApproval(input)
        const route = yield* delegationRoute(input.space.spaceId)
        if (input.approval === null) {
          yield* resolveTargetAuthority(context, input.space.spaceId)
          const memberApproval =
            route.kind === "local" &&
            (yield* inboundDelegationKind({
              sourceSpaceId: actor.sourceSpaceId,
              space: input.space,
            })) === "member_approval_required"
          if (
            memberApproval ||
            (route.kind === "local" &&
              recurringLines(input.proposed.request.trees).length > 0)
          ) {
            const interactionId = yield* delegationApprovalRequestId(input)
            const decided = yield* decidedDelegationApproval({
              context,
              interactionId,
            })
            if (Option.isSome(decided)) return decided.value
            return yield* awaitDelegationApproval({
              ...input,
              interactionId,
              memberApproval,
            })
          }
        }
        if (route.kind === "remote") {
          if (input.recordsWith !== undefined)
            yield* input.recordsWith.pipe(
              Effect.mapError(
                dependencyFailed(
                  "The files this delegation names were not kept.",
                ),
              ),
            )
          return yield* requestRemoteDelegation({ ...input, route })
        }
        const commissionEvidenceRefs = context.address.commissionEvidenceRefs
        const authoredFrom = {
          commandId: input.commandId,
          authoringAddressRef: context.address.addressRef,
          taskRef: context.address.taskRef,
          turnId: context.address.turnId,
          evidenceRefs: commissionEvidenceRefs,
        }
        const gathered = yield* gatherOfferedPlaces(taskPlaces.declarations)
        const outcome = yield* taskCommands
          .withTaskTransactions(
            [
              context.sourceTask.taskId,
              ...resultsTargets(input.proposed.request.trees),
            ],
            Effect.gen(function* () {
              const readRestriction = yield* taskReadRestriction(
                context.sourceTask.taskId,
              ).pipe(
                Effect.provide(disclosureContext),
                Effect.mapError(disclosureRefused),
              )
              const { accepted, roots, consequence } = yield* admitInTarget({
                actor,
                commandId: input.commandId,
                space: input.space,
                target: input.target,
                title: input.title,
                request: input.request,
                consequenceHint: input.consequenceHint,
                places: input.proposed.request.places,
                approval: input.approval,
                authorityExpiresAt:
                  input.proposed.request.authorityExpiresAt ?? null,
                requestedAt: input.invocation.requestedAt,
                returnTo: {
                  taskId: context.sourceTask.taskId,
                  rootRef: context.sourceTask.rootRef,
                },
                authoredFrom: yield* Schema.decodeUnknownEffect(
                  Schema.fromJsonString(Schema.JsonObject),
                )(JSON.stringify(authoredFrom)).pipe(
                  Effect.mapError(
                    dependencyFailed("The command origin is invalid."),
                  ),
                ),
                lineage: [
                  {
                    relation: "started_from",
                    rootRef: context.sourceTask.rootRef,
                    taskRef: context.address.taskRef,
                    evidenceRefs: commissionEvidenceRefs,
                    createdAt: input.invocation.requestedAt,
                  },
                ],
                sourceScope: targetScope(input.space),
                readRestriction,
                tools: context.sourceTask.tools,
                trees: input.proposed.request.trees,
                forkedConversation: input.proposed.request.forkedConversation,
                fileHandoff: input.proposed.request.fileHandoff,
                forwarded: input.proposed.request.forwarded,
                parentTaskId:
                  input.proposed.command === "add_task"
                    ? input.proposed.request.parentTaskId
                    : undefined,
              })
              const rootIds = roots.map((root) => root.taskRef.taskId)
              yield* waitFor({
                sourceTaskId: context.sourceTask.taskId,
                taskIds: rootIds,
                request: input.proposed.request,
              })
              yield* wakeResultsTargets({
                trees: input.proposed.request.trees,
                rootIds,
              })
              yield* stageAdmission({
                context,
                commandId: input.commandId,
                spaceId: input.space.spaceId,
                boundaryRefs: {
                  attemptRefs: [],
                  disclosureRefs: [],
                },
                rootRef: accepted.rootRef,
                taskRef: accepted.taskRef,
                decidedAt: accepted.acceptedAt,
              })
              const recorded = yield* commandOutcome({
                context,
                invocation: input.invocation,
                commandId: input.commandId,
                command: input.command,
                targetSpaceId: input.space.spaceId,
                targetRootRef: accepted.rootRef,
                targetTaskId: accepted.taskRef.taskId,
                consequenceClass: consequence,
                targetEvidenceRefs: [],
                created: createdIn(
                  input.proposed.request.trees,
                  roots.map((root) => ({
                    taskId: root.taskRef.taskId,
                    rootId: root.rootRef.taskId,
                  })),
                ),
              })
              if (input.recordsWith !== undefined) yield* input.recordsWith
              return recorded
            }).pipe(withOfferedPlaces(gathered)),
          )
          .pipe(
            withPreparedWorkflowOperations(
              actor.personId,
              input.space.spaceId,
              savedWorkflowNames(input.proposed.request.trees),
            ),
            Effect.mapError(
              dependencyFailed("The delegated admission did not commit."),
            ),
          )
        return outcome
      })

    const localAuthorOf = (
      owner: OwnerPrincipalRef,
      author: DelegationActor["author"],
    ) =>
      Effect.succeed(
        owner.kind === "context_identity"
          ? owner.contextIdentityId
          : author.contextIdentityId,
      )

    const admitDelegatedCommand: SpaceSubtreeCommandServiceApi["admitDelegatedCommand"] =
      (input) =>
        Effect.gen(function* () {
          const payload = input.payload
          const taskIds = yield* delegatedRootIds({
            commandId: payload.commandId,
            trees: payload.trees,
          }).pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError(dependencyFailed("Delegated identity failed.")),
          )
          const taskId = taskIds[0]!
          if (
            taskId !== payload.taskId ||
            !ownerPrincipalRefsEqual(input.sourceOwner, payload.author)
          )
            return yield* refused(
              "author_unavailable",
              "The delegated command does not carry its certified author's own identities.",
            )
          const commandDigest = yield* durableIdentityDigest(
            "outer.delegated-task-command.v1",
            [canonicalJson(payload)],
          ).pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError(dependencyFailed("Command digest failed.")),
          )
          const admittedEarlier = yield* tasks
            .getTask(taskId)
            .pipe(Effect.mapError(dependencyFailed("Task lookup failed.")))
          if (Option.isSome(admittedEarlier)) {
            const authored = Schema.decodeUnknownOption(
              Schema.Struct({
                commandId: Schema.String,
                commandDigest: Schema.String,
              }),
            )(admittedEarlier.value.metadata?.["authoredFrom"])
            if (
              Option.isNone(authored) ||
              authored.value.commandId !== payload.commandId ||
              authored.value.commandDigest !== commandDigest
            )
              return yield* refused(
                "dependency_failed",
                `Command ${payload.commandId} already admitted different delegated Tasks here, so this rival command records no outcome.`,
              )
            return {
              kind: "admitted" as const,
              taskId: admittedEarlier.value.taskId,
              rootId: admittedEarlier.value.rootRef.taskId,
            }
          }
          const sourceTask = yield* tasks
            .getTask(payload.source.taskId)
            .pipe(Effect.mapError(dependencyFailed("Task lookup failed.")))
          if (
            Option.isSome(sourceTask) &&
            sourceTask.value.spaceRef.spaceId !== payload.source.spaceId
          )
            return yield* refused(
              "author_unavailable",
              `The delegated command names Space ${payload.source.spaceId} as its source, but its source Task is in another Space.`,
            )
          const row = yield* sqlite.db
            .select({
              slug: outerUserSpaces.slug,
              ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
              ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
            })
            .from(outerUserSpaces)
            .where(eq(outerUserSpaces.id, payload.targetSpaceId))
            .get()
            .pipe(Effect.mapError(dependencyFailed("Space lookup failed.")))
          if (!row)
            return yield* refused(
              "target_unavailable",
              `Space ${payload.targetSpaceId} is not held on this computer.`,
            )
          const owner: OwnerPrincipalRef =
            row.ownerPrincipalKind === "collective"
              ? {
                  kind: "collective",
                  collectiveContextId: row.ownerPrincipalId,
                }
              : {
                  kind: "context_identity",
                  contextIdentityId: row.ownerPrincipalId,
                }
          const actor: DelegationActor = {
            author: payload.author,
            personId: yield* localAuthorOf(owner, payload.author).pipe(
              Effect.mapError(dependencyFailed("Local author lookup failed.")),
            ),
            sourceSpaceId: payload.source.spaceId,
          }
          const space: SpaceSubtreeSearchSpace = {
            spaceId: payload.targetSpaceId,
            spaceSlug: row.slug,
            depth: 1,
            mountRef: payload.mountRef,
          }
          const intoRoot = payload.intoRoot
          if (intoRoot !== undefined) {
            const rootSpace = yield* spaceRepository
              .loadRootSpace(intoRoot.rootId)
              .pipe(
                Effect.map(Option.some),
                Effect.catch(() => Effect.succeed(Option.none())),
              )
            if (
              Option.isNone(rootSpace) ||
              rootSpace.value.spaceId !== payload.targetSpaceId
            )
              return yield* refused(
                "target_unavailable",
                `root Task ${intoRoot.rootId} is not in Space ${row.slug} on this computer, so nothing was added to it.`,
              )
            if (
              yield* answeredByItsOwnSpace(
                {
                  sourceSpaceId: payload.source.spaceId,
                  author: payload.author,
                },
                payload.targetSpaceId,
                intoRoot.rootId,
              )
            )
              return yield* refused(
                "conversation_target",
                "A Space conversation is answered by its own Space; subtree commands never write into it.",
              )
            const parent =
              intoRoot.parentTaskId === undefined
                ? Option.none()
                : yield* tasks
                    .getTask(intoRoot.parentTaskId)
                    .pipe(
                      Effect.mapError(dependencyFailed("Task lookup failed.")),
                    )
            if (
              intoRoot.parentTaskId !== undefined &&
              (Option.isNone(parent) ||
                parent.value.rootRef.taskId !== intoRoot.rootId)
            )
              return yield* refused(
                "target_unavailable",
                `Task ${intoRoot.parentTaskId} is not in root Task ${intoRoot.rootId}, so nothing was added under it.`,
              )
          }
          const gathered = yield* gatherOfferedPlaces(taskPlaces.declarations)
          const commit = taskCommands.withTaskTransactions(
            taskIds,
            admitInTarget({
              actor,
              commandId: payload.commandId,
              space,
              target:
                intoRoot !== undefined
                  ? {
                      kind: "root",
                      rootRef: {
                        kind: "task",
                        taskId: intoRoot.rootId,
                      },
                    }
                  : payload.title === undefined
                    ? { kind: "create_task" }
                    : { kind: "create_task", title: payload.title },
              parentTaskId: intoRoot?.parentTaskId,
              title: payload.title,
              request: payload.request,
              consequenceHint: payload.consequence,
              places: payload.places ?? undefined,
              approval: null,
              fromAnotherComputer: true,
              authorityExpiresAt: payload.authorityExpiresAt,
              requestedAt: payload.requestedAt,
              returnTo: {
                taskId: payload.source.taskId,
                rootRef: payload.source.rootRef,
                route: {
                  owner: input.sourceOwner,
                  computer: input.sourceComputer,
                  spaceId: payload.source.spaceId,
                  audience: payload.audience,
                },
              },
              authoredFrom: {
                commandId: payload.commandId,
                commandDigest,
                sourceTaskRef: {
                  kind: "task",
                  taskId: payload.source.taskId,
                },
              },
              lineage: [
                {
                  relation: "started_from",
                  rootRef: payload.source.rootRef,
                  taskRef: { kind: "task", taskId: payload.source.taskId },
                  evidenceRefs: [],
                  createdAt: payload.requestedAt,
                },
              ],
              sourceScope: {
                kind: "space",
                space: decodeSpaceRef({
                  spaceId: payload.targetSpaceId,
                }),
                sourceMountRef: payload.mountRef,
              },
              taskIds,
              readRestriction: payload.readRestriction ?? [],
              tools: payload.tools,
              replyOnly: payload.replyOnly,
              trees: payload.trees,
              forkedConversation: payload.forkedConversation,
              fileHandoff: payload.fileHandoff,
              forwarded: payload.forwarded,
            }).pipe(withOfferedPlaces(gathered)),
          )
          const admitted = yield* commit.pipe(
            withPreparedWorkflowOperations(
              actor.personId,
              space.spaceId,
              savedWorkflowNames(payload.trees),
            ),
          )
          return {
            kind: "admitted" as const,
            taskId: admitted.accepted.taskRef.taskId,
            rootId: admitted.accepted.rootRef.taskId,
          }
        }).pipe(
          Effect.catchTag("SpaceSubtreeCommandRefused", (refusal) =>
            refusal.code === "dependency_failed"
              ? Effect.fail(refusal)
              : Effect.succeed({
                  kind: "refused" as const,
                  code: refusal.code,
                  message: refusal.message,
                }),
          ),
        )
    const requireNoWaitingTurn = (context: AuthorContext) =>
      withStorage(authoredTurnWaiting(context.sourceTask)).pipe(
        Effect.mapError(
          dependencyFailed("The person's waiting messages could not be read."),
        ),
        Effect.flatMap((waiting) =>
          waiting
            ? Effect.fail(
                refused(
                  "newer_message_waiting",
                  "A newer message from the person is waiting unread. Read it before acting on their behalf.",
                ),
              )
            : Effect.void,
        ),
      )

    const committedControlEffect = (input: {
      readonly mode: ControlMode
      readonly taskId: string
      readonly commandId: string
    }) =>
      Effect.gen(function* () {
        const { taskId } = input
        const found = yield* tasks.getTaskWindowed(taskId, NO_TASK_CONTENT)
        if (Option.isNone(found)) return Option.none()
        const task = found.value
        const committed = (
          decidedAt: string,
          evidenceRefs: ReadonlyArray<TaskEvidenceRef>,
        ) =>
          spaceRepository.loadTaskSpace(taskId).pipe(
            Effect.map((space) =>
              Option.some({
                task,
                spaceId: space.spaceId,
                decidedAt,
                evidenceRefs,
              }),
            ),
          )
        if (input.mode === "steer_task") {
          const turnId = yield* taskSteeringTurnId({
            taskId,
            commandKey: input.commandId,
          }).pipe(Effect.provideService(Crypto.Crypto, crypto))
          const turn = yield* conversations.turn({ taskId, turnId })
          return turn === undefined
            ? Option.none()
            : yield* committed(turn.entry.authoredAt, [
                journalEntryEvidenceRef({
                  taskId,
                  entryId: turn.entry.entryId,
                }),
              ])
        }
        if (input.mode === "cancel_task") {
          const settlement = task.settlement
          return settlement?.canceledBy?.commandKey ===
            canceledTaskCommandKey({ taskId, commandKey: input.commandId })
            ? yield* committed(
                settlement.recordedAt,
                settlement.entryRef === undefined
                  ? []
                  : [
                      journalEntryEvidenceRef({
                        taskId,
                        entryId: settlement.entryRef,
                      }),
                    ],
              )
            : Option.none()
        }
        const stopped = task.attempts.find(
          (attempt) =>
            attempt.settlement?.pausedBy?.taskId === taskId &&
            attempt.settlement.pausedBy.commandKey === input.commandId,
        )?.settlement
        return stopped === undefined || stopped === null
          ? Option.none()
          : yield* committed(stopped.recordedAt, [])
      }).pipe(
        Effect.mapError(
          dependencyFailed("The command's prior target effect lookup failed."),
        ),
      )

    const control = (
      input: SpaceSubtreeInvocation &
        (
          | {
              readonly mode: "cancel_task" | "interrupt_task"
              readonly request: SpaceSubtreeControlTaskInput
            }
          | {
              readonly mode: "steer_task"
              readonly request: SpaceSubtreeSteerTaskInput
              readonly keepsFiles?: Effect.Effect<void, Error>
            }
        ),
    ) =>
      Effect.gen(function* () {
        const context = yield* resolveAuthor(input.sourceTaskId)
        if (input.mode !== "steer_task") yield* requireNoWaitingTurn(context)
        const invocation: SpaceSubtreeInvocation = {
          sourceTaskId: input.sourceTaskId,
          attemptId: input.attemptId,
          ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
          requestedAt: input.requestedAt,
        }
        const reason =
          input.mode === "steer_task"
            ? input.request.guidance
            : input.request.reason
        const request = {
          ...input.request,
          taskId: yield* namedTaskId(context, input.request.taskId, "task"),
        }
        return yield* withCommandId({
          invocation,
          command: input.mode,
          request,
          run: (commandId) =>
            Effect.gen(function* () {
              const outcomeFor = (recorded: {
                readonly task: TaskView
                readonly spaceId: string
                readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
                readonly decidedAt?: string
              }) =>
                commandOutcome({
                  context,
                  invocation,
                  commandId,
                  command: input.mode,
                  targetSpaceId: recorded.spaceId,
                  targetRootRef: recorded.task.rootRef,
                  targetTaskId: recorded.task.taskId,
                  consequenceClass: null,
                  targetEvidenceRefs: recorded.evidenceRefs,
                  ...(recorded.decidedAt === undefined
                    ? {}
                    : { decidedAt: recorded.decidedAt }),
                })
              const committed = yield* committedControlEffect({
                mode: input.mode,
                taskId: request.taskId,
                commandId,
              })
              if (Option.isSome(committed))
                return yield* outcomeFor(committed.value)
              const target = yield* requireTargetTask(
                context,
                request.taskId,
                input.mode === "steer_task" ? "steer" : "cancel",
              )
              const record = (
                targetEvidenceRefs: ReadonlyArray<TaskEvidenceRef>,
              ) =>
                outcomeFor({
                  task: target.task,
                  spaceId: target.space.spaceId,
                  evidenceRefs: targetEvidenceRefs,
                })
              if (isSettled(target.task))
                return yield* refused(
                  "task_settled",
                  input.mode === "steer_task"
                    ? `Task ${target.task.taskId} has settled and takes no message. To carry on from it, use tools.tasks.create with a node's continues.`
                    : `Task ${target.task.taskId} has already settled.`,
                )
              if (
                input.mode === "interrupt_task" &&
                !interruptibleStatuses.has(target.task.status)
              )
                return yield* refused(
                  "task_not_running",
                  `Task ${target.task.taskId} is ${target.task.status}; only a running Task can be interrupted.`,
                )
              const evidenceRefs = [context.turnEvidenceRef].filter(
                (ref) => ref.taskId === target.task.taskId,
              )
              const steering: Types.Mutable<
                Parameters<typeof scheduler.accept>[0]
              > = {
                actorTaskId: context.sourceTask.taskId,
                steeredBy: {
                  kind: "runtime",
                  personId: context.sourceTask.identity.personId,
                },
                evidenceRefs,
                guidance: reason,
                taskId: target.task.taskId,
                commandKey: commandId,
                requestedAt: input.requestedAt,
              }
              if (input.mode === "steer_task") {
                if (input.request.files !== undefined)
                  steering.files = input.request.files
                if (input.request.whenBusy !== undefined)
                  steering.whenBusy = input.request.whenBusy
                if (input.request.passesOnFiles === false)
                  steering.passesOnFiles = false
                if (input.keepsFiles !== undefined)
                  steering.keepsFiles = input.keepsFiles
                if (input.request.forwardedFrom !== undefined) {
                  steering.steeredBy = {
                    kind: "person",
                    personId: context.sourceTask.identity.personId,
                  }
                  steering.forwardedFrom = input.request.forwardedFrom
                }
                if (input.request.forwarded !== undefined)
                  steering.forwarded = input.request.forwarded
                if (input.request.forwardedNote !== undefined)
                  steering.forwardedNote = input.request.forwardedNote
              }
              const updated = yield* withDatabaseToolDecision({
                taskId: target.task.taskId,
                output: Effect.gen(function* () {
                  const recorded = yield* committedControlEffect({
                    mode: input.mode,
                    taskId: request.taskId,
                    commandId,
                  })
                  if (Option.isNone(recorded))
                    return yield* Effect.fail(
                      new Error(
                        "The subtree control decision has no committed receipt.",
                      ),
                    )
                  return yield* outcomeFor(recorded.value).pipe(
                    Effect.flatMap(subtreeCommandOutput),
                    Effect.mapError((cause) => new Error(String(cause))),
                  )
                }),
                operation: (input.mode === "cancel_task"
                  ? scheduler.cancelTask({
                      taskId: target.task.taskId,
                      reason,
                      evidenceRefs,
                      commandKey: commandId,
                    })
                  : input.mode === "interrupt_task"
                    ? scheduler.interruptTask({
                        taskId: target.task.taskId,
                        reason,
                        evidenceRefs,
                        commandKey: commandId,
                        requestedAt: input.requestedAt,
                      })
                    : scheduler
                        .accept(steering)
                        .pipe(
                          Effect.andThen(tasks.getTask(target.task.taskId)),
                          Effect.map(Option.getOrElse(() => target.task)),
                        )
                ).pipe(
                  Effect.provide(schedulerContext),
                  Effect.mapError((cause) =>
                    cause instanceof TaskSteeringRefusedError &&
                    cause.reason === TaskBusyRefusalCode
                      ? refused(TaskBusyRefusalCode, cause.message, cause)
                      : refused("target_refused", messageOf(cause), cause),
                  ),
                ),
              }).pipe(
                Effect.mapError((cause) =>
                  cause instanceof SpaceSubtreeCommandRefused
                    ? cause
                    : refused("target_refused", messageOf(cause), cause),
                ),
              )
              const recorded = yield* committedControlEffect({
                mode: input.mode,
                taskId: request.taskId,
                commandId,
              })
              if (Option.isSome(recorded))
                return yield* outcomeFor(recorded.value)
              const prior = new Set(
                target.task.evidenceRefs.map((ref) => ref.evidenceId),
              )
              return yield* record(
                updated.evidenceRefs.filter(
                  (ref) => !prior.has(ref.evidenceId),
                ),
              )
            }),
        })
      })

    const controlTarget = (
      input: SpaceSubtreeInvocation & {
        readonly operation: "steer" | "cancel"
        readonly request: Pick<SpaceSubtreeControlTaskInput, "taskId">
      },
    ) =>
      Effect.gen(function* () {
        const context = yield* resolveAuthor(input.sourceTaskId)
        if (input.operation !== "steer") yield* requireNoWaitingTurn(context)
        const target = yield* requireTargetTask(
          context,
          yield* namedTaskId(context, input.request.taskId, "task"),
          input.operation,
        )
        return target.task
      })

    const runCreateRoot = (input: {
      readonly context: AuthorContext
      readonly invocation: SpaceSubtreeInvocation
      readonly commandId: string
      readonly request: SpaceSubtreeCreateRootInput
      readonly approval: SpaceSubtreeDelegationDecision | null
      readonly disclosureApproved?: boolean
      readonly recordsWith?: Effect.Effect<void, Error>
    }) =>
      Effect.gen(function* () {
        const { context } = input
        if (context.rootScope)
          return yield* refused(
            "outside_root",
            `A turn typed inside root Task ${context.rootScope.taskId} acts only within that root Task; it cannot create another root Task.`,
          )
        const space = context.visible.get(input.request.spaceId)
        if (!space)
          return yield* refused(
            "outside_subtree",
            `Space ${input.request.spaceId} is not this Space or a descendant within the author's visibility.`,
          )
        return yield* admitDelegated({
          context,
          invocation: input.invocation,
          commandId: input.commandId,
          command: "create_task",
          space,
          target:
            input.request.title === undefined
              ? { kind: "create_task" }
              : { kind: "create_task", title: input.request.title },
          title: input.request.title,
          request: input.request.request,
          consequenceHint: input.request.consequence ?? null,
          proposed: { command: "create_task", request: input.request },
          approval: input.approval,
          disclosureApproved: input.disclosureApproved === true,
          recordsWith: input.recordsWith,
        })
      })

    const runAddTask = (input: {
      readonly context: AuthorContext
      readonly invocation: SpaceSubtreeInvocation
      readonly commandId: string
      readonly request: SpaceSubtreeAddTaskInput
      readonly approval: SpaceSubtreeDelegationDecision | null
      readonly disclosureApproved?: boolean
      readonly recordsWith?: Effect.Effect<void, Error>
    }) =>
      Effect.gen(function* () {
        const { context } = input
        const space = yield* currentSpaceOfRoot(
          context,
          input.request.rootId,
          "write",
        )
        return yield* admitDelegated({
          context,
          invocation: input.invocation,
          commandId: input.commandId,
          command: "add_task",
          space,
          target: {
            kind: "root",
            rootRef: {
              kind: "task",
              taskId: input.request.rootId,
            },
          },
          title: undefined,
          request: input.request.request,
          consequenceHint: input.request.consequence ?? null,
          proposed: { command: "add_task", request: input.request },
          approval: input.approval,
          disclosureApproved: input.disclosureApproved === true,
          recordsWith: input.recordsWith,
        })
      })

    const runProposed = (input: {
      readonly context: AuthorContext
      readonly invocation: SpaceSubtreeInvocation
      readonly commandId: string
      readonly proposed: ProposedDelegation
      readonly approval: SpaceSubtreeDelegationDecision | null
      readonly disclosureApproved?: boolean
      readonly recordsWith?: Effect.Effect<void, Error>
    }): CommandEffect =>
      Effect.gen(function* () {
        const earlier = yield* admittedRootsUnder({
          sourceTaskId: input.context.sourceTask.taskId,
          commandId: input.commandId,
          trees: input.proposed.request.trees,
          intoRootId:
            input.proposed.command === "add_task"
              ? input.proposed.request.rootId
              : undefined,
        })
        if (Option.isSome(earlier))
          return yield* admittedOutcome({ ...input, admitted: earlier.value })
        const shared = {
          context: input.context,
          invocation: input.invocation,
          commandId: input.commandId,
          approval: input.approval,
          disclosureApproved: input.disclosureApproved,
          recordsWith: input.recordsWith,
        }
        return yield* input.proposed.command === "create_task"
          ? runCreateRoot({ ...shared, request: input.proposed.request })
          : runAddTask({ ...shared, request: input.proposed.request })
      })

    const settleDisclosureApproval = (input: {
      readonly interaction: RuntimeInteractionRecord
    }) =>
      Effect.gen(function* () {
        const interaction = input.interaction
        const proposal = subtreeDisclosureApprovalFromInteraction(interaction)
        if (
          Option.isNone(proposal) ||
          interaction.taskId !== proposal.value.sourceTaskRef.taskId
        )
          return yield* new SubtreeDelegationApprovalError({
            code: "refused",
            message: `Interaction ${interaction.id} is not a disclosure approval of its own conversation Task.`,
          })
        if (!approvedDisclosure(interaction)) return yield* Effect.void
        const proposed = proposal.value
        const sourceTaskId = proposed.sourceTaskRef.taskId
        const invocation: SpaceSubtreeInvocation = {
          sourceTaskId,
          attemptId: proposed.attemptId,
          ...(proposed.toolCallId ? { toolCallId: proposed.toolCallId } : {}),
          requestedAt: proposed.requestedAt,
        }
        const commandId = yield* commandIdentity({
          invocation,
          command: proposed.command,
          request: proposed.request,
        })
        if (commandId !== proposed.commandId)
          return yield* refused(
            "dependency_failed",
            `Disclosure approval ${interaction.id} does not match the command it was asked for.`,
          )
        const context = yield* resolveAuthor(sourceTaskId)
        yield* runProposed({
          context,
          invocation,
          commandId,
          proposed,
          approval: null,
          disclosureApproved: true,
        }).pipe(
          Effect.asVoid,
          Effect.catchTag(
            "SpaceSubtreeDelegationAwaitingApproval",
            (awaiting) =>
              awaiting.code === "awaiting_member_approval"
                ? Effect.void
                : refused(
                    "dependency_failed",
                    `Disclosure approval ${interaction.id} was answered but the delegation still waits for it.`,
                  ),
          ),
        )
        return yield* Effect.void
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SubtreeDelegationApprovalError
            ? cause
            : new SubtreeDelegationApprovalError({
                code:
                  cause instanceof SpaceSubtreeCommandRefused &&
                  cause.code !== "dependency_failed"
                    ? "refused"
                    : "unavailable",
                message: cause.message,
                cause,
              }),
        ),
      )

    const settleDelegation = (input: {
      readonly interaction: RuntimeInteractionRecord
      readonly requestTaskId?: string
      readonly context?: AuthorContext
    }) =>
      Effect.gen(function* () {
        const interaction = input.interaction
        const proposal = subtreeDelegationProposalFromInteraction(interaction)
        if (
          Option.isNone(proposal) ||
          interaction.status !== "resolved" ||
          interaction.taskId !== proposal.value.sourceTaskRef.taskId
        )
          return yield* new SubtreeDelegationApprovalError({
            code: "refused",
            message: `Interaction ${interaction.id} is not an answered delegation approval of its own conversation Task.`,
          })
        const proposed = proposal.value
        const sourceTaskId = proposed.sourceTaskRef.taskId
        const request =
          input.requestTaskId !== undefined
            ? yield* tasks.getTask(input.requestTaskId)
            : yield* delegationApprovalTask({
                rootId: interaction.rootId,
                interactionId: interaction.id,
              })
        if (Option.isNone(request))
          return yield* new SubtreeDelegationApprovalError({
            code: "unavailable",
            message: `Delegation approval ${interaction.id} has no request Task on this computer.`,
          })
        const decision = yield* subtreeDelegationDecisionOf({
          interaction,
          request: request.value,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
        if (decision.commandId !== proposed.commandId)
          return yield* new SubtreeDelegationApprovalError({
            code: "refused",
            message: `Delegation approval ${interaction.id} does not decide the command it was asked for.`,
          })
        const settled = (
          outcome: SpaceSubtreeDelegationOutcome,
          admitted: SpaceSubtreeCommandOutcome | null,
        ) => Effect.succeed({ outcome, admitted })
        const refuse = (input: {
          readonly reason: SpaceSubtreeDelegationRefusalReason
          readonly code: string | null
          readonly message: string
        }) =>
          settled(
            {
              schemaVersion: SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
              kind: "delegation_refused",
              interactionId: interaction.id,
              commandId: proposed.commandId,
              ...input,
            },
            null,
          )
        const invocation: SpaceSubtreeInvocation = {
          sourceTaskId,
          attemptId: proposed.attemptId,
          ...(proposed.toolCallId ? { toolCallId: proposed.toolCallId } : {}),
          requestedAt: proposed.requestedAt,
        }
        const earlier = yield* admittedRootsUnder({
          sourceTaskId,
          commandId: proposed.commandId,
          trees: proposed.request.trees,
          intoRootId:
            proposed.command === "add_task"
              ? proposed.request.rootId
              : undefined,
        })
        if (Option.isSome(earlier))
          return yield* settled(
            {
              schemaVersion: SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
              kind: "delegation_admitted",
              interactionId: interaction.id,
              commandId: proposed.commandId,
              approver: decision.approver,
            },
            input.context === undefined
              ? null
              : yield* admittedOutcome({
                  context: input.context,
                  invocation,
                  commandId: proposed.commandId,
                  proposed,
                  admitted: earlier.value,
                }),
          )
        if (decision.answer === "deny")
          return yield* refuse({
            reason: "approval_denied",
            code: null,
            message:
              "A member of the target Space did not approve the delegated Task, so nothing was created there.",
          })
        if (Date.parse(decision.decidedAt) > Date.parse(proposed.expiresAt))
          return yield* refuse({
            reason: "approval_expired",
            code: null,
            message: `The delegation approval expired at ${proposed.expiresAt} before it was approved, so nothing was created there.`,
          })
        const applied =
          request.value.settlement?.externalResult?.kind === "request"
            ? request.value.settlement.externalResult.applied
            : undefined
        if (applied !== undefined && applied.refusal !== null)
          return yield* refuse(subtreeDelegationRefusalApplied(applied.refusal))
        if (
          (yield* delegationRoute(proposed.targetSpaceRef.spaceId)).kind ===
            "local" &&
          !(yield* isCurrentTargetApprover({
            spaceId: proposed.targetSpaceRef.spaceId,
            principal: decision.approver,
          }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite)))
        )
          return yield* refuse({
            reason: "approver_not_member",
            code: null,
            message:
              "The person who approved the delegated Task is no longer an active member of the target Space, so nothing was created there.",
          })
        const admitted = yield* Effect.gen(function* () {
          const commandId = yield* commandIdentity({
            invocation,
            command: proposed.command,
            request: proposed.request,
          })
          if (commandId !== proposed.commandId)
            return yield* refused(
              "dependency_failed",
              `Delegation approval ${interaction.id} does not match the command it was asked for.`,
            )
          return yield* runProposed({
            context: input.context ?? (yield* resolveAuthor(sourceTaskId)),
            invocation,
            commandId,
            proposed,
            approval: decision,
          })
        }).pipe(
          Effect.map((outcome) => ({ kind: "admitted" as const, outcome })),
          Effect.catchTag("SpaceSubtreeCommandRefused", (refusal) =>
            refusal.code === "dependency_failed"
              ? Effect.fail(refusal)
              : Effect.succeed({ kind: "refused" as const, refusal }),
          ),
        )
        if (admitted.kind === "refused")
          return yield* refuse({
            reason: "target_refused",
            code: admitted.refusal.code,
            message: admitted.refusal.message,
          })
        return yield* settled(
          {
            schemaVersion: SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
            kind: "delegation_admitted",
            interactionId: interaction.id,
            commandId: proposed.commandId,
            approver: decision.approver,
          },
          admitted.outcome,
        )
      }).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError((cause) =>
          cause instanceof SubtreeDelegationApprovalError
            ? cause
            : new SubtreeDelegationApprovalError({
                code: "unavailable",
                message: `Delegation approval ${input.interaction.id} could not be settled.`,
                cause,
              }),
        ),
      )

    const settleDelegationApproval = (input: {
      readonly interaction: RuntimeInteractionRecord
      readonly requestTaskId?: string
    }) => settleDelegation(input).pipe(Effect.map((settled) => settled.outcome))

    const listedSpaces = (sourceTaskId: string) =>
      Effect.gen(function* () {
        const context = yield* resolveReader(sourceTaskId)
        const visible = [...context.visible.values()]
        const rows =
          visible.length === 0
            ? []
            : yield* sqlite.db
                .select({
                  id: outerUserSpaces.id,
                  displayName: outerUserSpaces.displayName,
                  description: outerUserSpaces.description,
                })
                .from(outerUserSpaces)
                .where(
                  inArray(
                    outerUserSpaces.id,
                    visible.map((space) => space.spaceId),
                  ),
                )
                .all()
                .pipe(
                  Effect.mapError(
                    dependencyFailed("The Spaces could not be listed."),
                  ),
                )
        const listed = visible
          .toSorted(
            (left, right) =>
              left.depth - right.depth ||
              compareCanonicalText(left.spaceSlug, right.spaceSlug),
          )
          .map((space): SpaceSubtreeListedSpace => {
            const row = rows.find((candidate) => candidate.id === space.spaceId)
            return {
              spaceId: space.spaceId,
              spaceSlug: space.spaceSlug,
              name: row?.displayName ?? space.spaceSlug,
              description: row?.description ?? null,
              depth: space.depth,
              personId: context.personId,
            }
          })
        return { listed }
      })

    return SpaceSubtreeCommandService.of({
      settleDelegationApproval,
      settleDisclosureApproval,
      admitDelegatedCommand,
      spaces: (input) =>
        listedSpaces(input.sourceTaskId).pipe(
          Effect.map(({ listed }) => listed),
        ),
      readSpace: (input) =>
        Effect.gen(function* () {
          const { listed } = yield* listedSpaces(input.sourceTaskId)
          const named = listed.find(
            (space) =>
              space.spaceId === input.space || space.spaceSlug === input.space,
          )
          if (named === undefined)
            return yield* refused(
              "target_unavailable",
              `No Space ${input.space} is this Space or one mounted beneath it that you can see: ${listed.map((space) => space.spaceSlug).join(", ")}.`,
            )
          yield* recordTaskRead({
            taskId: input.sourceTaskId,
            spaceIds: [named.spaceId],
            ...(input.processorId === undefined
              ? {}
              : { processorId: input.processorId }),
          }).pipe(
            Effect.provide(disclosureContext),
            Effect.mapError(disclosureRefused),
          )
          return named
        }),
      matchText: (input) =>
        searchedFor(input).pipe(
          Effect.flatMap((searched) =>
            search
              .matchTexts(searched)
              .pipe(
                Effect.mapError(dependencyFailed("Subtree search failed.")),
              ),
          ),
        ),
      search: (input) =>
        Effect.gen(function* () {
          const found = yield* search
            .search({ ...(yield* searchedFor(input)), texts: input.texts })
            .pipe(Effect.mapError(dependencyFailed("Subtree search failed.")))
          const items = found.items
          const digest = yield* durableIdentityDigest(
            "outer.space-subtree-search-snapshot.v1",
            [
              canonicalJson({
                sourceTaskId: input.sourceTaskId,
                query: input.request.query,
                parent: input.request.parent ?? null,
                items,
              }),
            ],
          ).pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError(
              dependencyFailed("Search snapshot hashing failed."),
            ),
          )
          const snapshotRevision = `sha256:${digest}`
          const offset = yield* cursorOffset({
            cursor: input.request.cursor,
            snapshotRevision,
          })
          const end = Math.min(items.length, offset + input.request.limit)
          yield* recordTaskRead({
            taskId: input.sourceTaskId,
            spaceIds: items
              .slice(offset, end)
              .map((item) => item.spaceRef.spaceId),
            ...(input.processorId === undefined
              ? {}
              : { processorId: input.processorId }),
          }).pipe(
            Effect.provide(disclosureContext),
            Effect.mapError(disclosureRefused),
          )
          const result = yield* Schema.decodeUnknownEffect(
            SpaceSubtreeSearchResultSchema,
          )({
            schemaVersion: SPACE_SUBTREE_COMMAND_SCHEMA_VERSION,
            items: items.slice(offset, end),
            page: {
              nextCursor:
                end < items.length
                  ? `space-subtree-cursor.v1:${snapshotRevision}:${end}`
                  : null,
              snapshotRevision,
            },
          }).pipe(Effect.mapError(dependencyFailed("Search result invalid.")))
          return found.text === undefined
            ? { result }
            : { result, text: found.text }
        }),
      createRoot: (input) =>
        Effect.gen(function* () {
          const context = yield* resolveAuthor(input.sourceTaskId)
          return yield* withCommandId({
            invocation: input,
            command: "create_task",
            request: input.request,
            run: (commandId) =>
              runProposed({
                context,
                invocation: input,
                commandId,
                proposed: { command: "create_task", request: input.request },
                approval: null,
                recordsWith: input.recordsWith,
              }),
          })
        }),
      addTask: (input) =>
        Effect.gen(function* () {
          const context = yield* resolveAuthor(input.sourceTaskId)
          const request = {
            ...input.request,
            rootId: yield* namedTaskId(context, input.request.rootId, "root"),
          }
          return yield* withCommandId({
            invocation: input,
            command: "add_task",
            request,
            run: (commandId) =>
              runProposed({
                context,
                invocation: input,
                commandId,
                proposed: { command: "add_task", request },
                approval: null,
                recordsWith: input.recordsWith,
              }),
          })
        }),
      steerTask: (input) => control({ ...input, mode: "steer_task" }),
      answerAsk: (input) =>
        Effect.gen(function* () {
          const context = yield* resolveAuthor(input.sourceTaskId)
          yield* requireNoWaitingTurn(context)
          return yield* withCommandId({
            invocation: input,
            command: "answer_ask",
            request: input.request,
            run: (commandId) =>
              Effect.gen(function* () {
                const ask = yield* sqlite.db
                  .select({
                    rootId: outerRequestTaskProjection.rootId,
                    spaceId: outerRequestTaskProjection.spaceId,
                    kind: outerRequestTaskProjection.kind,
                    payloadJson: outerRequestTaskProjection.payloadJson,
                    personId: outerRequestTaskProjection.personId,
                    createdAt: outerRequestTaskProjection.createdAt,
                    status: outerRequestTaskProjection.status,
                  })
                  .from(outerRequestTaskProjection)
                  .where(
                    eq(
                      outerRequestTaskProjection.interactionId,
                      input.request.interactionRequestId,
                    ),
                  )
                  .get()
                  .pipe(Effect.mapError(dependencyFailed("Ask lookup failed.")))
                if (!ask || !context.visible.has(ask.spaceId))
                  return yield* refused(
                    "target_unavailable",
                    "No question this conversation can answer has that id.",
                  )
                const space = yield* currentSpaceOfRoot(
                  context,
                  ask.rootId,
                  "control",
                  ask.spaceId,
                )
                const ruling = askAnswerRuling({
                  ask,
                  answer: input.request.answer,
                  word: input.word,
                })
                if (ruling.ruling === "refused")
                  return yield* refused(
                    "person_answer_required",
                    ruling.message,
                  )
                const response =
                  ruling.ruling === "answer"
                    ? ruling.response
                    : yield* submittedDraft({
                        submit: input.submitDraft,
                        status: ask.status,
                        personId: ask.personId,
                        spaceId: ask.spaceId,
                        field: ruling.field,
                        changes: ruling.changes,
                      })
                const outcomeFor = (answer: SpaceThreadAskAnswer) =>
                  commandOutcome({
                    context,
                    invocation: input,
                    commandId,
                    command: "answer_ask",
                    targetSpaceId: space.spaceId,
                    targetRootRef: answer.rootRef,
                    targetTaskId: answer.taskRef.taskId,
                    consequenceClass: null,
                    targetEvidenceRefs:
                      answer.status === "answered"
                        ? [
                            answer.responseEvidenceRef,
                            answer.decisionEvidenceRef,
                            answer.wakeEvidenceRef,
                          ]
                        : [],
                  })
                const answer = yield* answerSpaceThreadAsk(
                  {
                    viewer: context.author,
                    personId: context.personId,
                    scope: {
                      kind: "space",
                      treeOwner: context.author,
                      mountRef: context.sourceComputer.mountRef,
                      includeDescendants: true,
                    },
                    interactionRequestId: input.request.interactionRequestId,
                    response,
                  },
                  (answer) =>
                    outcomeFor(answer).pipe(
                      Effect.flatMap(subtreeCommandOutput),
                      Effect.flatMap(completeDatabaseTool),
                      Effect.asVoid,
                      Effect.mapError((cause) => new Error(String(cause))),
                    ),
                ).pipe(
                  Effect.provide(answerContext),
                  Effect.mapError((cause) =>
                    refused(
                      "ask_refused",
                      ruling.ruling === "submit"
                        ? `The drafted change was applied, but its card could not be marked answered: ${cause.message}`
                        : cause.message,
                      cause,
                    ),
                  ),
                )
                return yield* outcomeFor(answer)
              }),
          })
        }),
      cancelTask: (input) => control({ ...input, mode: "cancel_task" }),
      interruptTask: (input) => control({ ...input, mode: "interrupt_task" }),
      controlTarget,
    })
  }),
)

export const spaceSubtreeDelegationApprovalSettlementLayer = Layer.effect(
  SpaceSubtreeDelegationApprovalSettlement,
  Effect.map(SpaceSubtreeCommandService, (service) =>
    SpaceSubtreeDelegationApprovalSettlement.of({
      settle: service.settleDelegationApproval,
      settleDisclosure: service.settleDisclosureApproval,
    }),
  ),
)
