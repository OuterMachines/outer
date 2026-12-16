import { offersHandles } from "#outer/handles/peer"
import { withWorkflowOperationChecks } from "#outer/spaces/workflow-requirements"
import { automaticChild } from "#outer/task/core/agent-child"
import { checkAgentChildReaders } from "#outer/task/core/agent-child-readers"
import { resourceRevision } from "#outer/spaces/resource-seat"
import { verifyAgentChildResourceAuthority } from "#outer/spaces/resource-authority"
import { channelSender } from "#outer/task/composition/task-delivery"
import { UNPLACED_PLACE } from "#outer/execution-core/plan"
import { readAttempt } from "#outer/execution-core/rows"
import { personRef } from "@outer/gate/contracts/context-identity"
import { programLanguageOf } from "@outer/gate/contracts/task-execution"
import type { GoalContent } from "@outer/gate/contracts/root-goal"
import { TaskGraphMaterialization } from "#outer/roots/authority-admission"
import {
  TASK_GOAL_SCHEMA_VERSION,
  TaskGoalRevisionSchema,
} from "@outer/gate/contracts/root-goal"
import {
  TASK_RESPONSIBILITY_GRAPH_SCHEMA_VERSION,
  TaskResponsibilityGraphRevisionSchema,
  type TaskResponsibilityMutation,
} from "@outer/gate/contracts/task-responsibility-graph"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
import {
  ADMIT_SUBMISSION_SCHEMA_VERSION,
  type AdmitSubmissionCommand,
} from "@outer/gate/contracts/admit-submission"
import { parsePlaceName, type TaskPlacePin } from "@outer/gate/contracts/place"
import {
  placeNameOf,
  resolvePlaceName,
  sharedPlaceRefusal,
  taskPlacePin,
} from "@outer/gate/contracts/space-places"
import type { ExecutionConfinementRequirement } from "@outer/gate/contracts/execution-host"
import type {
  TaskAttemptRef,
  TaskDependency,
  TaskEvidenceRef,
  TaskReturnTo,
  TaskView,
} from "@outer/gate/contracts/task"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import {
  restoredConversationOf,
  taskTurnIds,
} from "#outer/conversation/conversation-reader"
import {
  TASK_GRAPH_ADMISSION_RECEIPT_SCHEMA_VERSION,
  type TaskCreateNode,
  type TaskGraphAdmissionReceipt,
  TaskGraphAdmissionReceiptSchema,
  type TaskGraphAdmissionRefusal,
  TaskGraphAdmissionRefusalSchema,
  TaskGraphLabelSchema,
  type TaskGraphProposal,
  TaskGraphProposalSchema,
  flattenTaskCreateTrees,
  type ParentWorkspaceRefusalReason,
  parentCopyPlaceName,
  parentWorkspaceComputerRefusal,
  taskCreateHasCycle,
  taskCreatePlacesOfPlace,
  taskCreateVmNames,
  taskCreateWithRefusal,
  taskPlaceRequestOf,
  taskCreateNodeWaitedOn,
  worksInParentCopy,
} from "@outer/gate/contracts/task-graph"
import { joinExecutionConfinementRequirements } from "@outer/services/execution-host"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, desc, eq } from "drizzle-orm"
import { executionInputs } from "#outer/execution-core/schema"
import { TASK_THREAD_ANCHOR_KEY } from "@outer/gate/contracts/task-transcript"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import {
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Schema,
  type Types,
} from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { Journal } from "#outer/journal/journal"
import { commitTaskGraphRevised } from "#outer/task/persistence/task-stream"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { outerTaskPlaces } from "#outer/database/execution-host-schema"
import { TaskPlaceRecordSchema } from "#outer/place/repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  AdmitSubmissionCommandService,
  type AdmitSubmissionPreparedAdmission,
  type TaskAdmissionAuthority,
} from "#outer/roots/admit-submission-command"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { resolveSpaceAdmissionOwner } from "#outer/spaces/task-space-access"
import type { DeliverySenderAccount } from "#outer/task/triggers/delivery-sender"
import { TASK_HANDED_FILES_KEY } from "#outer/conversation/task-message-files"
import {
  type MessageFile,
  messageFilesNamedApart,
} from "#outer/conversation/turn-attachments"
import { TaskCommandService } from "#outer/task/commands/service"
import { TASK_GRAPH_CHILD_CREATOR } from "#outer/task/persistence/repository"
import { TaskQueryService } from "#outer/task/queries/service"
import { resolveTaskResultsTo } from "#outer/task/composition/task-results-to"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { taskIsAbove } from "#outer/task/core/question-rise"
import { AskedFromElsewhere } from "#outer/task/core/task-ask-error"
import type { TaskPlacesApi } from "#outer/execution-host/task-places"
import {
  workingCopyPlace,
  commandAdoptionKey,
} from "#outer/task/core/command-child"
import { CollectiveMembershipAuthority } from "#outer/collectives/collective-membership-authority"
import {
  agentWithoutPlace,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import { taskAuthorPerson } from "#outer/task/authority/task-control-author"
import { TYPED_BY_PERSON_KEY } from "#outer/conversation/typed-by-person"
import { forkedTurns } from "#outer/task/composition/forked-turns"
import {
  nodeTaskPlan,
  startFolderElsewhereText,
  startFolderRefusalText,
} from "#outer/task/composition/task-node-plan"
import {
  TASK_DELIVERY_KEY,
  type TaskDelivery,
} from "@outer/gate/contracts/message-send"
import { readableDependency } from "#outer/task/composition/readable-dependency"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { liveCallHarnessTrust } from "#outer/task/ingress/live-call-harness"
import type { TaskForkedTurn } from "@outer/gate/contracts/task-execution"
import * as Crypto from "@outer/utils/crypto"

const TASK_GRAPH_PREPARED_ADMISSION_SCHEMA_VERSION =
  "task-graph-prepared-admission.v1" as const

const decodePlaceRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskPlaceRecordSchema),
)

export class TaskGraphAdmissionRefused extends Data.TaggedError(
  "TaskGraphAdmissionRefused",
)<{
  readonly refusal: TaskGraphAdmissionRefusal
  readonly message: string
}> {}

export class TaskGraphAdmissionError extends Data.TaggedError(
  "TaskGraphAdmissionError",
)<{
  readonly message: string
  readonly cause: unknown
}> {}

const TaskGraphAdmissionTransactionStageSchema = Schema.Literals([
  "plan_validated",
  "task_materialized",
  "receipt_recorded",
])
type TaskGraphAdmissionTransactionStage = Schema.Schema.Type<
  typeof TaskGraphAdmissionTransactionStageSchema
>

type TaskGraphAdmissionTransactionObserver = {
  readonly onStage: (input: {
    readonly stage: TaskGraphAdmissionTransactionStage
    readonly taskLabel?: string
  }) => Effect.Effect<void, TaskGraphAdmissionError>
}

const TaskGraphAdmissionTransactionObserverContext = Context.Reference<
  Option.Option<TaskGraphAdmissionTransactionObserver>
>("@outer/distro/TaskGraphAdmissionTransactionObserver", {
  defaultValue: () => Option.none(),
})

export type TaskGraphMaterializationOverride = {
  readonly returnResult?: boolean
  readonly origin?: AdmitSubmissionCommand["origin"]
  readonly submission?: AdmitSubmissionCommand["submission"]
  readonly task?: AdmitSubmissionCommand["task"]
  readonly originEvidence?: AdmitSubmissionCommand["originEvidence"]
}

type ChildGatewayHandles = {
  readonly computerId: string
  readonly digest: string | null
}

export type TaskGraphAdmissionInput = {
  readonly adoptionPlace?: TaskPlacesApi["adoptionPlace"] | undefined
  readonly gatewayHandles?: ReadonlyMap<string, ChildGatewayHandles>
  readonly automatic?: ReadonlySet<string>
  readonly proposal: TaskGraphProposal
  readonly actorAttemptId: string | null
  readonly authorityRefs?: ReadonlyArray<string>
  readonly proposedAt?: string
  readonly materializationOverrides?: Readonly<
    Record<string, TaskGraphMaterializationOverride>
  >
  readonly confinement?: {
    readonly parent: ExecutionConfinementRequirement
    readonly taskRequirements: Readonly<
      Record<string, ExecutionConfinementRequirement>
    >
  }
  readonly forkedConversation?: ReadonlyArray<TaskForkedTurn>
  readonly delivery?: TaskDelivery
  readonly sender?: DeliverySenderAccount
  readonly actsFor?: ReadonlyMap<string, string>
  readonly anchors?: ReadonlyMap<string, string>
  readonly handedFiles?: ReadonlyArray<MessageFile>
  readonly namedFiles?: ReadonlyMap<string, ReadonlyArray<MessageFile>>
  readonly onCommitted?: (
    receipt: TaskGraphAdmissionReceipt,
  ) => Effect.Effect<void, Error, Crypto.Crypto>
  readonly recordsWith?: Effect.Effect<void, Error>
}

export type TaskGraphAdmissionServiceApi = {
  readonly admit: (
    input: TaskGraphAdmissionInput,
  ) => Effect.Effect<
    TaskGraphAdmissionReceipt,
    TaskGraphAdmissionRefused | TaskGraphAdmissionError,
    Crypto.Crypto
  >
  readonly admittedReceipt: (input: {
    readonly parent: Pick<TaskView, "taskId" | "rootRef">
    readonly proposalId: string
  }) => Effect.Effect<
    Option.Option<TaskGraphAdmissionReceipt>,
    TaskGraphAdmissionError
  >
  readonly askedOnItsBehalf: (input: {
    readonly automatic?: ReadonlySet<string>
    readonly rootComputerId?: string
    readonly parent: TaskView
    readonly trees: ReadonlyArray<TaskCreateNode>
    readonly actorAttemptId: string | null
  }) => Effect.Effect<
    {
      readonly placements: Readonly<Record<string, TaskPlacePin>>
      readonly anchorTurnId: string | undefined
    },
    TaskGraphAdmissionRefused | TaskGraphAdmissionError
  >
  readonly prepareReentrantAdmission?: (
    input: TaskGraphAdmissionInput,
  ) => Effect.Effect<
    TaskGraphPreparedAdmission,
    TaskGraphAdmissionRefused | TaskGraphAdmissionError,
    Crypto.Crypto
  >
  readonly admitPrepared?: (input: {
    readonly admission: TaskGraphAdmissionInput
    readonly prepared: TaskGraphPreparedAdmission
  }) => Effect.Effect<
    TaskGraphAdmissionReceipt,
    TaskGraphAdmissionRefused | TaskGraphAdmissionError,
    Crypto.Crypto
  >
}

export type TaskGraphPreparedAdmission = {
  readonly schemaVersion: typeof TASK_GRAPH_PREPARED_ADMISSION_SCHEMA_VERSION
  readonly proposalHash: string
  readonly parentTaskId: string
  readonly taskIds: ReadonlyArray<string>
  readonly preparedChildren: ReadonlyArray<{
    readonly label: string
    readonly prepared: AdmitSubmissionPreparedAdmission
  }>
}

function preparedTaskGraphAdmissionsEqual(
  left: TaskGraphPreparedAdmission,
  right: TaskGraphPreparedAdmission,
) {
  return canonicalJson(left) === canonicalJson(right)
}

export class TaskGraphAdmissionService extends Context.Service<
  TaskGraphAdmissionService,
  TaskGraphAdmissionServiceApi
>()("@outer/distro/TaskGraphAdmissionService") {}

const strictOptions = { onExcessProperty: "error" } as const

const TASK_GRAPH_ADMISSION_ID_PREFIX = "task-graph-admission:"

function taskGraphAdmissionId(proposalHash: string) {
  return `${TASK_GRAPH_ADMISSION_ID_PREFIX}${proposalHash}`
}

function typedRefusal(
  refusal: TaskGraphAdmissionRefusal,
  message: string,
): Effect.Effect<never, TaskGraphAdmissionRefused> {
  return Effect.fail(
    new TaskGraphAdmissionRefused({
      refusal: Schema.decodeUnknownSync(
        TaskGraphAdmissionRefusalSchema,
        strictOptions,
      )(refusal),
      message,
    }),
  )
}

function innermostMessage(cause: unknown): string {
  const seen = new Set<unknown>()
  let current: unknown = cause
  let message = "the admission did not commit."
  while (Predicate.isObject(current) && !seen.has(current)) {
    seen.add(current)
    if (
      Predicate.hasProperty(current, "message") &&
      Predicate.isString(current.message) &&
      current.message.length > 0
    )
      message = current.message
    if (
      Predicate.hasProperty(current, "reason") &&
      Predicate.isString(current.reason) &&
      current.reason.length > 0
    )
      message = current.reason
    current = Predicate.hasProperty(current, "cause")
      ? current.cause
      : undefined
  }
  return message
}

function evidenceRefsEqual(left: TaskEvidenceRef, right: TaskEvidenceRef) {
  return (
    left.kind === right.kind &&
    left.taskId === right.taskId &&
    left.evidenceId === right.evidenceId
  )
}

function label(value: string) {
  return Schema.decodeUnknownSync(TaskGraphLabelSchema)(value)
}

function taskGraphAdmissionTaskIds(input: {
  readonly parentTaskId: string
  readonly childTaskIds: ReadonlyArray<string>
}) {
  return [...new Set([input.parentTaskId, ...input.childTaskIds])].sort(
    (left, right) => left.localeCompare(right),
  )
}

type PlannedNode = {
  readonly node: TaskCreateNode
  readonly parentKey: string | null
}

function nodeSubmission(
  goal: GoalContent,
): AdmitSubmissionCommand["submission"] {
  return {
    kind: "prompt",
    summary: goal.statement,
    parts: [{ kind: "text", text: goal.details ?? goal.statement }],
  }
}

type AdmissionParent = StoredTask & {
  readonly actorAttempt: TaskAttemptRef | undefined
}

function admissionParentOf(
  view: TaskView,
  actorAttemptId: string | null,
): AdmissionParent {
  return {
    ...view,
    actorAttempt: view.attempts.find(
      (attempt) => attempt.attemptId === actorAttemptId,
    ),
  }
}

function latestConsumedTurn(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ turnId: executionInputs.ref })
    .from(executionInputs)
    .where(
      and(
        eq(executionInputs.taskId, taskId),
        eq(executionInputs.kind, "turn"),
        eq(executionInputs.state, "consumed"),
      ),
    )
    .orderBy(desc(executionInputs.acceptOrder))
    .limit(1)
    .get()
    .pipe(
      Effect.map((row) => row?.turnId),
      Effect.mapError(
        (cause) =>
          new TaskGraphAdmissionError({
            message: `The turn Task ${taskId} is handling could not be read.`,
            cause,
          }),
      ),
    )
}

function childCommandBody(input: {
  readonly automatic:
    | { readonly digest: string; readonly accessDigest: string }
    | undefined
  readonly gatewayHandles: ChildGatewayHandles | undefined
  readonly proposal: TaskGraphProposal
  readonly parent: AdmissionParent
  readonly planned: PlannedNode
  readonly nodeParentTaskId: string
  readonly actorAttemptId: string | null
  readonly admittedAt: string
  readonly override?: TaskGraphMaterializationOverride
  readonly forkedConversation: ReadonlyArray<TaskForkedTurn>
  readonly delivery: TaskDelivery | undefined
  readonly sender: DeliverySenderAccount | undefined
  readonly actsFor: string | undefined
  readonly handedFiles: ReadonlyArray<MessageFile>
  readonly anchorTurnId: string | undefined
  readonly returnTo: TaskReturnTo | undefined
}): AdmitSubmissionCommand {
  const actor =
    input.actorAttemptId === null
      ? {}
      : { actorAttemptId: input.actorAttemptId }
  const task = input.planned.node
  const sendersOwnTurn =
    task.runsAs === "sender" &&
    input.sender !== undefined &&
    input.delivery !== undefined
  const identity =
    sendersOwnTurn && input.sender !== undefined
      ? { ...input.parent.identity, personId: input.sender.personId }
      : input.actsFor === undefined
        ? input.parent.identity
        : { ...input.parent.identity, personId: input.actsFor }
  const taskMetadata: Types.Mutable<
    NonNullable<AdmitSubmissionCommand["task"]["metadata"]>
  > = {
    createdBy: TASK_GRAPH_CHILD_CREATOR,
    proposalId: input.proposal.proposalId,
    taskLabel: task.key,
    parentTaskId: input.nodeParentTaskId,
    ...actor,
  }
  if (
    input.anchorTurnId !== undefined &&
    input.nodeParentTaskId === input.parent.taskId
  )
    taskMetadata[TASK_THREAD_ANCHOR_KEY] = {
      taskId: input.parent.taskId,
      turnId: input.anchorTurnId,
    }
  const originEvidenceMetadata: NonNullable<
    AdmitSubmissionCommand["originEvidence"]["metadata"]
  > = {
    kind: "task.graph.computer_admitted",
    proposalId: input.proposal.proposalId,
    taskLabel: task.key,
    originEvidenceRef: input.proposal.originEvidenceRef,
  }
  const commandMetadata: NonNullable<AdmitSubmissionCommand["metadata"]> = {
    callableName: TASK_GRAPH_CHILD_CREATOR,
    proposalId: input.proposal.proposalId,
    taskLabel: task.key,
    parentTaskId: input.nodeParentTaskId,
    ...actor,
  }
  const rootRef = input.parent.rootRef
  const plannedTask = nodeTaskPlan({
    node: task,
    child: true,
    forkTurns:
      task.forkTurns === undefined
        ? undefined
        : forkedTurns({
            fromTaskId: input.parent.taskId,
            turns: task.forkTurns,
            conversation: input.forkedConversation,
          }),
  })
  plannedTask.executionSelection =
    task.executionSelection === undefined
      ? { source: "task_graph" }
      : { selection: task.executionSelection, source: "task_graph" }
  plannedTask.returnTo = input.returnTo ?? {
    taskId: input.nodeParentTaskId,
    rootRef,
  }
  plannedTask.consequenceClass = input.parent.consequenceClass
  plannedTask.lineage = [
    {
      relation: "parent",
      rootRef,
      taskRef: { kind: "task", taskId: input.nodeParentTaskId },
      evidenceRefs: [input.proposal.originEvidenceRef],
      createdAt: input.admittedAt,
    },
  ]
  plannedTask.metadata = taskMetadata
  const originMetadata: Types.Mutable<
    NonNullable<AdmitSubmissionCommand["origin"]["metadata"]>
  > = {
    proposalId: input.proposal.proposalId,
    taskLabel: task.key,
    parentTaskId: input.nodeParentTaskId,
    ...actor,
  }
  if (input.automatic !== undefined) {
    originMetadata.agentPlacement = "auto"
    originMetadata.childResourceDigest = input.automatic.digest
    originMetadata.childResourceAccessDigest = input.automatic.accessDigest
    if (input.gatewayHandles?.digest) {
      originMetadata.childGatewayComputerId = input.gatewayHandles.computerId
      originMetadata.childGatewayHandleDigest = input.gatewayHandles.digest
    }
    originMetadata.childIntentDigest = resourceRevision({
      goal: task.goal,
      key: task.key,
      parent: input.nodeParentTaskId,
    })
  }
  if (input.delivery !== undefined)
    originMetadata[TASK_DELIVERY_KEY] = input.delivery
  if (input.handedFiles.length > 0)
    originMetadata[TASK_HANDED_FILES_KEY] = input.handedFiles.map((file) => ({
      ...file,
    }))
  if (sendersOwnTurn) originMetadata[TYPED_BY_PERSON_KEY] = true
  const base: AdmitSubmissionCommand = {
    schemaVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
    idempotencyKey: `task-graph:${input.proposal.proposalId}:${task.key}`,
    identity,
    target: { kind: "root", rootRef },
    sender:
      sendersOwnTurn && input.delivery !== undefined
        ? channelSender({
            delivery: input.delivery,
            personId: identity.personId,
          })
        : { kind: "task", taskId: input.parent.taskId },
    origin: {
      kind: sendersOwnTurn ? "external" : "system",
      personId: identity.personId,
      spaceId: identity.spaceId,
      source: TASK_GRAPH_CHILD_CREATOR,
      occurredAt: input.admittedAt,
      metadata: originMetadata,
    },
    submission: nodeSubmission(task.goal),
    task: plannedTask,
    originEvidence: {
      kind: "fact",
      source:
        input.actorAttemptId === null
          ? { kind: "system", label: "Task-graph transaction admission" }
          : {
              kind: "attempt",
              label: "Task-graph transaction admission",
              ref: {
                kind: "attempt",
                taskId: input.parent.taskId,
                attemptId: input.actorAttemptId,
              },
            },
      summary: `Admitted ${task.key} from Task-graph proposal ${input.proposal.proposalId}.`,
      visibility: "task",
      metadata: originEvidenceMetadata,
    },
    requestedAt: input.admittedAt,
    metadata: commandMetadata,
  }
  const override = input.override
  if (!override) return base
  return {
    ...base,
    origin: override.origin ?? base.origin,
    submission: override.submission ?? base.submission,
    task: override.task
      ? {
          ...override.task,
          returnTo:
            override.returnResult === false ? undefined : base.task.returnTo,
          executionSelection: base.task.executionSelection,
          metadata: {
            ...base.task.metadata,
            ...override.task.metadata,
          },
        }
      : base.task,
    originEvidence: override.originEvidence ?? base.originEvidence,
  }
}

const PARENT_WORKSPACE_REFUSALS = {
  new_root:
    "a new root has no creator whose copy it could work in; give it a place of its own",
  not_own_child:
    "only the creating Task's own direct child works in its working copy",
  standing: "a standing Task outlives the working copy it would work in",
  detached: "a detached child outlives the creator whose copy it would work in",
  cwd_outside: "its cwd is not a directory inside its creator's copy",
  parent_has_no_workspace:
    "neither its creator nor any Task above it whose copy the creator works in holds a folder copy on this computer, so there is no copy for it to share; give it a place of its own",
  parent_place_holds_files:
    "its creator's place keeps its own copy of the files, as a place whose Folders are copied in does, where an agent cannot share the working copy. Give the agent a Place of its own",
} satisfies Record<ParentWorkspaceRefusalReason, string>

export function refusedParentWorkspace(
  key: string,
  reason: ParentWorkspaceRefusalReason,
) {
  return typedRefusal(
    {
      kind: "parent_workspace_refused",
      taskLabel: label(key),
      reason,
    },
    `parent_workspace_refused (${reason}): Task ${key} cannot work in its creator's copy with place "<place>:parent": ${PARENT_WORKSPACE_REFUSALS[reason]}.`,
  )
}

function validatePlan(input: {
  readonly proposal: TaskGraphProposal
  readonly actorAttemptId: string | null
  readonly parent: AdmissionParent
  readonly confinement?: TaskGraphAdmissionInput["confinement"]
}): Effect.Effect<void, TaskGraphAdmissionRefused> {
  return Effect.gen(function* () {
    if (taskCreateHasCycle(input.proposal.trees)) {
      return yield* typedRefusal(
        { kind: "cycle" },
        "Task-graph admission refused a dependency cycle.",
      )
    }
    if (
      input.proposal.rootId !== input.parent.rootRef.taskId ||
      input.parent.settlement?.lifecycle === "terminal"
    ) {
      return yield* typedRefusal(
        { kind: "stale_task_head" },
        "A graph proposal must belong to the invoking open Task's root Task.",
      )
    }
    for (const { node, parentKey } of flattenTaskCreateTrees(
      input.proposal.trees,
    )) {
      const withRefusal = taskCreateWithRefusal(node)
      if (withRefusal !== undefined)
        return yield* typedRefusal(
          { kind: "execution_selection_refused", taskLabel: label(node.key) },
          `with_removed: ${withRefusal}`,
        )
      if (worksInParentCopy(node)) {
        const reason =
          parentWorkspaceComputerRefusal(node) ??
          (parentKey !== null ||
          input.parent.actorAttempt?.attemptId !== input.actorAttemptId
            ? "not_own_child"
            : undefined)
        if (reason !== undefined)
          return yield* refusedParentWorkspace(node.key, reason)
      }
      const requirement = input.confinement?.taskRequirements[node.key]
      if (input.confinement && requirement) {
        const conflict = yield* joinExecutionConfinementRequirements(
          input.confinement.parent,
          requirement,
        ).pipe(
          Effect.match({
            onFailure: () => true,
            onSuccess: () => false,
          }),
        )
        if (conflict) {
          return yield* typedRefusal(
            { kind: "confinement_conflict", taskLabel: label(node.key) },
            `Task ${node.key} has incompatible confinement custody requirements.`,
          )
        }
      }
    }
    return undefined
  })
}

export const taskGraphAdmissionServiceLayer = Layer.effect(
  TaskGraphAdmissionService,
  Effect.gen(function* () {
    const childResources =
      yield* Effect.context<
        Effect.Services<
          | ReturnType<typeof verifyAgentChildResourceAuthority>
          | ReturnType<typeof checkAgentChildReaders>
        >
      >()
    const acceptIntent = yield* AdmitSubmissionCommandService
    const journal = yield* Journal
    const rootAuthority = yield* TaskAuthorityRepository
    const kernel = yield* TaskCommandService
    const queries = yield* TaskQueryService
    const places = yield* Effect.serviceOption(TaskPlaceAuthority)
    const sqlite = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const platform = Option.all({
      fileSystem: yield* Effect.serviceOption(FileSystem.FileSystem),
      path: yield* Effect.serviceOption(Path.Path),
    })
    const spaceRepository = yield* Effect.serviceOption(SpaceRepository)
    const collectiveMembers = yield* Effect.serviceOption(
      CollectiveMembershipAuthority,
    )

    const memberAuthority = (input: {
      readonly spaceId: string
      readonly sender: DeliverySenderAccount
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(sqlite) || Option.isNone(spaceRepository))
          return yield* Effect.fail(
            new TaskGraphAdmissionError({
              message:
                "A Space member's own turn needs this computer's Space memberships.",
              cause: input.spaceId,
            }),
          )
        const actingPrincipal = {
          kind: "context_identity" as const,
          contextIdentityId: input.sender.personId,
        }
        const admitted = yield* resolveSpaceAdmissionOwner({
          spaceId: input.spaceId,
          principal: actingPrincipal,
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite.value),
          Effect.provideService(SpaceRepository, spaceRepository.value),
          Effect.mapError(
            (cause) =>
              new TaskGraphAdmissionError({
                message: `The member this Task acts for no longer stands in Space ${input.spaceId}.`,
                cause,
              }),
          ),
        )
        return admitted.membership === null
          ? ({
              ownerPrincipal: actingPrincipal,
              actingPrincipal,
              source: "local_auth_context",
              authorityRef: `person:${input.sender.personId}`,
            } satisfies TaskAdmissionAuthority)
          : ({
              ownerPrincipal: admitted.spaceOwner,
              actingPrincipal,
              source: "space_membership",
              authorityRef: `space-membership:${admitted.membership.membershipId}:${admitted.membership.revision}`,
              metadata: {
                membershipId: admitted.membership.membershipId,
                membershipRevision: admitted.membership.revision,
              },
            } satisfies TaskAdmissionAuthority)
      })

    const loadedPlugins = yield* Effect.serviceOption(LoadedPlugins)
    const spaceRules = yield* Effect.serviceOption(SpaceRulesStore)

    const readAdmissionParent = (
      taskId: string,
      actorAttemptId: string | null,
    ) =>
      actorAttemptId === null
        ? queries.getStoredTask(taskId).pipe(
            Effect.map(
              Option.map(
                (task): AdmissionParent => ({
                  ...task,
                  actorAttempt: undefined,
                }),
              ),
            ),
          )
        : queries
            .getTaskWithAttempt({ taskId, attemptId: actorAttemptId })
            .pipe(
              Effect.map(
                Option.map(
                  ({ task, attempt }): AdmissionParent => ({
                    ...task,
                    actorAttempt: attempt,
                  }),
                ),
              ),
            )

    const parentHoldsEvidence = (
      parent: AdmissionParent,
      evidenceRef: TaskEvidenceRef,
    ) =>
      evidenceRef.taskId !== parent.taskId
        ? Effect.succeed(false)
        : parent.initiatingEvidenceRefs.some((held) =>
              evidenceRefsEqual(held, evidenceRef),
            )
          ? Effect.succeed(true)
          : queries
              .getTask(parent.taskId)
              .pipe(
                Effect.map(
                  (view) =>
                    Option.isSome(view) &&
                    view.value.evidenceRefs.some((held) =>
                      evidenceRefsEqual(held, evidenceRef),
                    ),
                ),
              )

    const firstTurnOf = (parent: AdmissionParent) =>
      Effect.gen(function* () {
        if (Option.isNone(sqlite))
          return Option.getOrUndefined(yield* queries.getTask(parent.taskId))
            ?.content.turns[0]?.turnId
        const listed = yield* taskTurnIds({
          database: sqlite.value,
          spaceId: parent.identity.spaceId,
          taskId: parent.taskId,
          restored: restoredConversationOf(parent.metadata),
        })
        return listed[0]?.turnId
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TaskGraphAdmissionError({
              message: `The turns of Task ${parent.taskId} could not be listed.`,
              cause,
            }),
        ),
      )

    const voiceAllowed = (
      proposal: TaskGraphProposal,
      parent: AdmissionParent,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(loadedPlugins) || Option.isNone(spaceRules))
          return yield* Effect.void
        for (const { node } of flattenTaskCreateTrees(proposal.trees)) {
          const processorId = node.executionSelection?.processorId
          if (processorId === undefined) continue
          const trust = yield* liveCallHarnessTrust({
            personId: parent.identity.personId,
            spaceId: parent.identity.spaceId,
            processorId,
          }).pipe(Effect.provideService(LoadedPlugins, loadedPlugins.value))
          if (trust === "untrusted")
            return yield* typedRefusal(
              { kind: "voice_off", taskLabel: label(node.key) },
              "voice_off: Only a product voice harness can place calls.",
            )
          if (trust === undefined) continue
          const view = yield* spaceRules.value
            .current(parent.identity.spaceId)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new TaskGraphAdmissionError({
                    message: "The Space's thread model is unreadable.",
                    cause,
                  }),
              ),
            )
          if (view.rules.policies.executionDefaults?.voice === undefined)
            return yield* typedRefusal(
              { kind: "voice_off", taskLabel: label(node.key) },
              "voice_off: Voice calls are off in this Space: it has not chosen a voice model.",
            )
        }
        return yield* Effect.void
      })

    const admittedMetadata = (input: {
      readonly parent: Pick<TaskView, "taskId" | "rootRef">
      readonly proposalId: string
    }) =>
      Effect.gen(function* () {
        const proposed = yield* rootAuthority.getGraphProposal({
          rootId: input.parent.rootRef.taskId,
          proposalId: input.proposalId,
        })
        const revision = Option.getOrUndefined(
          Option.filter(
            proposed,
            (candidate) => candidate.proposingTaskId === input.parent.taskId,
          ),
        )
        if (revision === undefined) return Option.none()
        const receipt = Schema.decodeUnknownSync(
          TaskGraphAdmissionReceiptSchema,
          strictOptions,
        )({
          schemaVersion: TASK_GRAPH_ADMISSION_RECEIPT_SCHEMA_VERSION,
          receiptId: revision.receiptId,
          proposalId: input.proposalId,
          rootId: revision.rootId,
          rootGoalRef: revision.rootGoalRef,
          expectedPriorHeadRevisionId: revision.expectedPriorHeadRevisionId,
          graphRevisionId: revision.revisionId,
          graphContentAddress: revision.contentAddress,
          originEvidenceRef: revision.originEvidenceRef,
          labelMap: revision.mutations.flatMap((mutation) =>
            mutation.kind === "admit_task"
              ? [
                  {
                    label: mutation.label,
                    taskRef: { kind: "task", taskId: mutation.goalRef.taskId },
                  },
                ]
              : [],
          ),
          admittedAt: revision.committedAt,
        })
        return Option.some({ receipt })
      })

    const admittedReceipt: TaskGraphAdmissionServiceApi["admittedReceipt"] = (
      input,
    ) =>
      admittedMetadata(input).pipe(
        Effect.map(Option.map(({ receipt }) => receipt)),
        Effect.mapError(
          (cause) =>
            new TaskGraphAdmissionError({
              message: `Task-graph proposal ${input.proposalId}'s admission receipt is unreadable.`,
              cause,
            }),
        ),
      )

    const submittedProposal = (proposal: unknown) =>
      Effect.gen(function* () {
        const submitted = Schema.decodeUnknownSync(
          TaskGraphProposalSchema,
          strictOptions,
        )(proposal)
        const { expectedPriorHeadRevisionId: _head, ...content } = submitted
        const proposalHash = `sha256:${yield* sha256Hex([
          "task-graph-admission-proposal.v1\0",
          canonicalJson(content),
        ])}`
        return { proposal: submitted, proposalHash }
      })

    const refusedPlacement = (key: string, message: string) =>
      typedRefusal(
        { kind: "execution_selection_refused", taskLabel: label(key) },
        message,
      )

    const freshPlacement = (input: {
      readonly parent: AdmissionParent
      readonly node: TaskCreateNode
      readonly command: AdmitSubmissionCommand
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(places) || Option.isNone(sqlite))
          return yield* refusedPlacement(
            input.node.key,
            "Place choices cannot be checked on this computer.",
          )
        const author = Option.getOrUndefined(
          yield* taskAuthorPerson(input.parent).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite.value),
            Effect.mapError(
              (cause) =>
                new TaskGraphAdmissionError({
                  message: "The creating Task's author could not be read.",
                  cause,
                }),
            ),
          ),
        )
        if (author === undefined)
          return yield* refusedPlacement(
            input.node.key,
            `Task ${input.node.key} names a place, and its creator has no author to run it for.`,
          )
        const executor = input.node.executor
        const codeMode = programLanguageOf(executor) === "code_mode"
        const pin: Types.Mutable<Parameters<(typeof places.value)["pin"]>[0]> =
          {
            spaceId: input.parent.identity.spaceId,
            author,
            executor: executor?.kind === "program" ? "program" : "agent",
            isolatedOnly: codeMode,
          }
        const named = taskCreateVmNames(input.node.place)[0]
        const placed =
          named === undefined ? undefined : taskCreatePlacesOfPlace(named)
        const requested = taskPlaceRequestOf(
          placed?.kind === "places" ? placed.places : input.node.places,
        )
        if (requested !== undefined) pin.requested = requested
        const choice = yield* places.value.pin(pin).pipe(
          agentWithoutPlace(pin.executor),
          Effect.catchTag("TaskPlaceRefusedError", (cause) =>
            refusedPlacement(input.node.key, cause.message),
          ),
          Effect.mapError((cause) =>
            cause instanceof TaskGraphAdmissionRefused
              ? cause
              : new TaskGraphAdmissionError({
                  message: `Task ${input.node.key}'s places could not be checked.`,
                  cause,
                }),
          ),
        )
        const selected = taskPlacePin({
          choice:
            choice && automaticChild(input.command.origin)
              ? { ...choice, source: "chosen" }
              : choice,
          withoutWorkspace: codeMode && input.node.checkout === undefined,
        })
        if (named === undefined) return selected
        const vm = parsePlaceName(named).vm
        if (!vm || selected?.list?.length !== 1)
          return yield* refusedPlacement(
            input.node.key,
            "The named VM needs a single authorized Place.",
          )
        return { ...selected, vm }
      })

    const openAncestor = (input: {
      readonly task: StoredTask
      readonly ancestorId: string
    }) =>
      Effect.gen(function* () {
        const ancestor = Option.getOrUndefined(
          yield* queries.getStoredTask(input.ancestorId),
        )
        if (
          ancestor === undefined ||
          ancestor.settlement?.lifecycle === "terminal"
        )
          return undefined
        const above = yield* taskIsAbove({
          above: ancestor.taskId,
          task: input.task,
          parentOf: (taskId) =>
            queries
              .getStoredTask(taskId)
              .pipe(Effect.map(Option.getOrUndefined)),
        })
        return above ? ancestor : undefined
      })

    const parentWorkspacePlacement = (input: {
      readonly adoptionPlace?: TaskGraphAdmissionInput["adoptionPlace"]
      readonly parent: AdmissionParent
      readonly node: TaskCreateNode
      readonly actorAttemptId: string | null
    }) =>
      Effect.gen(function* () {
        const actor =
          input.parent.actorAttempt?.attemptId === input.actorAttemptId
            ? input.parent.actorAttempt
            : undefined
        const hostingAttemptId =
          actor?.execution.parentAttemptRef?.attemptRef.attemptId ??
          actor?.attemptId
        const resourceRuntime = yield* Effect.serviceOption(
          SpaceFolderRuntimeService,
        )
        const hostedBy = input.parent.place?.parentWorkspace
        const holder =
          hostedBy === undefined
            ? input.parent
            : yield* openAncestor({ task: input.parent, ancestorId: hostedBy })
        if (holder === undefined)
          return yield* refusedParentWorkspace(
            input.node.key,
            "parent_has_no_workspace",
          )
        const primaryFolderId = holder.folderBindings.primaryFolderId
        const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
        const localIdentity = yield* Effect.serviceOption(LocalComputerIdentity)
        const here = Option.isNone(localIdentity)
          ? null
          : (yield* localIdentity.value.current()).computerId
        const row =
          hostingAttemptId === undefined || Option.isNone(database)
            ? null
            : Option.getOrNull(
                yield* readAttempt(hostingAttemptId).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database.value),
                ),
              )
        const placed =
          row !== null &&
          row.taskId === input.parent.taskId &&
          row.computerId === here &&
          row.placeId !== UNPLACED_PLACE
            ? row
            : null
        const heldPlace =
          primaryFolderId === null || Option.isNone(database)
            ? undefined
            : yield* database.value.db
                .select({
                  recordJson: outerTaskPlaces.recordJson,
                })
                .from(outerTaskPlaces)
                .where(eq(outerTaskPlaces.taskId, holder.taskId))
                .orderBy(desc(outerTaskPlaces.generation))
                .limit(1)
                .get()
                .pipe(Effect.orElseSucceed(() => undefined))
        const copiedIn =
          heldPlace === undefined
            ? false
            : Option.match(decodePlaceRecord(heldPlace.recordJson), {
                onNone: () => false,
                onSome: (record) =>
                  record.binding.workspaceIsolationOwner === "place_owned",
              })
        const placeId = placed?.placeId ?? null
        if (placeId === null || here === null || Option.isNone(platform))
          return yield* refusedParentWorkspace(
            input.node.key,
            "parent_has_no_workspace",
          )
        const key = input.node.key
        const named = parentCopyPlaceName(input.node)
        const executor = input.node.executor
        const adopting = commandAdoptionKey(key)
        const transfer =
          adopting &&
          named &&
          actor &&
          input.adoptionPlace &&
          holder.taskId === input.parent.taskId &&
          executor?.kind === "program" &&
          "source" in executor &&
          executor.language === "shell" &&
          !input.node.children?.length &&
          input.node.cwd === undefined &&
          !input.node.runsAs
            ? yield* input.adoptionPlace({
                holderTaskId: holder.taskId,
                attemptId: actor.attemptId,
                key,
                command: executor.source,
              })
            : undefined
        if (adopting && !transfer)
          return yield* refusedPlacement(
            key,
            "Only this Task's already running command can be handed over on its original Place.",
          )
        const inUse =
          transfer ??
          workingCopyPlace({
            placeId,
            attempt: hostingAttemptId === actor?.attemptId ? actor : undefined,
            pin: holder.place,
            here,
          })
        if (named !== undefined) {
          const computers = Option.isNone(places)
            ? []
            : yield* places.value.computers
          const attached = Option.isNone(places)
            ? []
            : (
                (yield* places.value.space(input.parent.identity.spaceId))
                  .places?.attached ?? []
              ).map((entry) => ({
                placeId: entry.placeId,
                computerId: entry.computer.computerId,
              }))
          const resolved = resolvePlaceName({
            named,
            places: attached,
            computers,
          })
          if (
            resolved.kind === "computer_ambiguous" ||
            resolved.kind === "computer_unknown"
          )
            return yield* refusedPlacement(
              input.node.key,
              resolved.kind === "computer_ambiguous"
                ? `${resolved.asked} names more than one of your computers (${resolved.candidates.map((computer) => computer.computerId).join(", ")}), so nothing was created: name ${resolved.placeId} with the computer's id after @.`
                : `${resolved.asked} is not one of your computers, so nothing was created.`,
            )
          const sharedInUse =
            resolved.kind === "shared" &&
            resolved.places.some(
              (place) =>
                place.placeId === inUse.placeId &&
                place.computerId === inUse.computerId,
            )
          if (resolved.kind === "shared" && !sharedInUse)
            return yield* refusedPlacement(
              input.node.key,
              `${sharedPlaceRefusal(named, resolved.names)} Nothing was created.`,
            )
          const namedAt =
            resolved.kind === "found"
              ? resolved.place
              : sharedInUse
                ? inUse
                : { placeId: named, computerId: here }
          if (
            namedAt.placeId !== inUse.placeId ||
            namedAt.computerId !== inUse.computerId
          ) {
            const nameOf = (place: typeof inUse) =>
              placeNameOf({ place, places: attached, computers })
            return yield* refusedPlacement(
              input.node.key,
              `Task ${input.node.key} names ${resolved.kind === "unknown" ? named : nameOf(namedAt)}:parent, but your working copy is in ${nameOf(inUse)}${inUse.computerId === here ? " on this computer" : ""}, so nothing was created: give it place "${nameOf(inUse)}:parent" to work in your working copy.`,
            )
          }
        }
        if (copiedIn && programLanguageOf(input.node.executor) !== "shell")
          return yield* refusedParentWorkspace(
            input.node.key,
            "parent_place_holds_files",
          )
        const { fileSystem, path } = platform.value
        const primaryBinding = holder.folderBindings.bindings.find(
          (binding) =>
            binding.kind === "workspace" &&
            binding.folderId === primaryFolderId,
        )
        const link =
          Option.isNone(resourceRuntime) || primaryBinding?.kind !== "workspace"
            ? undefined
            : {
                path: (yield* resourceRuntime.value.taskFolder(
                  holder.taskId,
                )).link(primaryBinding.folderName),
                origin: Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
                  primaryBinding.folderId,
                ).pipe(Effect.flatMap(resourceRuntime.value.originFolder)),
              }
        if (link === undefined)
          return yield* refusedParentWorkspace(
            input.node.key,
            "parent_has_no_workspace",
          )
        const atRoot =
          path.normalize(input.node.cwd ?? ".").replace(/\/+$/u, "") === "."
        const folderRoot = atRoot
          ? null
          : (yield* fileSystem.exists(link.path))
            ? link.path
            : yield* link.origin.pipe(Effect.orElseSucceed(() => null))
        const inside =
          atRoot ||
          (folderRoot !== null &&
            (yield* Effect.gen(function* () {
              const root = yield* fileSystem.realPath(folderRoot)
              const cwd = yield* fileSystem
                .realPath(path.join(folderRoot, input.node.cwd ?? "."))
                .pipe(Effect.option)
              return (
                Option.isSome(cwd) &&
                (cwd.value === root ||
                  cwd.value.startsWith(`${root}${path.sep}`)) &&
                (yield* fileSystem.stat(cwd.value)).type === "Directory"
              )
            })))
        if (!inside)
          return yield* refusedParentWorkspace(input.node.key, "cwd_outside")
        return taskPlacePin({
          choice: {
            placeId: inUse.placeId,
            host: { computerId: inUse.computerId },
            source: "chosen",
          },
          parentWorkspace: holder.taskId,
        })
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TaskGraphAdmissionRefused
            ? cause
            : new TaskGraphAdmissionError({
                message: `Task ${input.node.key}'s parent workspace could not be read.`,
                cause,
              }),
        ),
      )

    const withStartFolder = (input: {
      readonly parent: AdmissionParent
      readonly node: TaskCreateNode
      readonly command: AdmitSubmissionCommand
    }) => {
      const name = input.node.folder
      if (name === undefined) return Effect.succeed(input.command)
      const refusal = {
        kind: "start_folder_refused" as const,
        taskLabel: label(input.node.key),
        folder: name,
      }
      if (worksInParentCopy(input.node))
        return typedRefusal(refusal, startFolderElsewhereText(input.node.key))
      const binding = input.parent.folderBindings.bindings.find(
        (candidate) =>
          candidate.kind === "workspace" &&
          candidate.status === "active" &&
          candidate.folderName === name,
      )
      return binding === undefined
        ? typedRefusal(refusal, startFolderRefusalText(input.node.key, name))
        : Effect.succeed({
            ...input.command,
            task: {
              ...input.command.task,
              startFolderId: binding.folderId,
            },
          })
    }

    const placedCommand = (input: {
      readonly adoptionPlace: TaskGraphAdmissionInput["adoptionPlace"]
      readonly parent: AdmissionParent
      readonly node: TaskCreateNode
      readonly command: AdmitSubmissionCommand
      readonly actorAttemptId: string | null
    }) =>
      Effect.gen(function* () {
        if (automaticChild(input.command.origin)) {
          if (
            input.command.task.place !== undefined ||
            input.node.place !== undefined ||
            input.node.places !== undefined
          )
            return yield* refusedPlacement(
              input.node.key,
              "Automatic placement cannot be combined with an explicit Place.",
            )
          const permitted = yield* freshPlacement(input)
          const gateway = input.command.origin.metadata?.childGatewayComputerId
          const candidates = permitted?.list ?? []
          const who = input.parent.identity.personId
          const supported = new Set<string>()
          if (
            typeof gateway === "string" &&
            (yield* offersHandles(who, gateway).pipe(
              Effect.provide(childResources),
            ))
          ) {
            const computers = new Set(
              candidates.flatMap((entry) =>
                entry.host ? [entry.host.computerId] : [],
              ),
            )
            const allowed = yield* Effect.forEach(
              computers,
              (computerId) =>
                offersHandles(who, computerId).pipe(
                  Effect.map((ok) => (ok ? computerId : null)),
                  Effect.provide(childResources),
                ),
              { concurrency: 4 },
            )
            for (const computer of allowed)
              if (computer) supported.add(computer)
          }
          const list = candidates.filter(
            (entry) =>
              entry.host !== undefined &&
              (gateway === undefined ||
                entry.host.computerId === gateway ||
                supported.has(entry.host.computerId)),
          )
          if (!list?.length)
            return yield* refusedPlacement(
              input.node.key,
              gateway === undefined
                ? "Automatic placement needs an eligible Place. Attach one to this Space and try again."
                : "This child needs a handle on a Gateway with no eligible Place in this Space. Attach a Place on that computer, or exclude the handle or turn off inheritance for this child.",
            )
          return {
            ...input.command,
            task: { ...input.command.task, place: { ...permitted, list } },
          }
        }
        if (input.command.task.place !== undefined) return input.command
        const placedByAsker = (yield* AskedFromElsewhere)?.placements[
          input.node.key
        ]
        if (placedByAsker !== undefined)
          return {
            ...input.command,
            task: { ...input.command.task, place: placedByAsker },
          }
        const places = input.node.places
        const placement = worksInParentCopy(input.node)
          ? yield* parentWorkspacePlacement(input)
          : (places !== undefined && "list" in places) ||
              taskCreateVmNames(input.node.place).length > 0
            ? yield* freshPlacement(input)
            : undefined
        return placement === undefined
          ? input.command
          : {
              ...input.command,
              task: { ...input.command.task, place: placement },
            }
      })

    const planCommands = <Prepared extends { readonly taskId: string }, E, R>(
      input: {
        readonly proposal: TaskGraphProposal
        readonly parent: AdmissionParent
        readonly actorAttemptId: string | null
        readonly admittedAt: string
        readonly adoptionPlace: TaskGraphAdmissionInput["adoptionPlace"]
        readonly automatic: TaskGraphAdmissionInput["automatic"]
        readonly gatewayHandles: TaskGraphAdmissionInput["gatewayHandles"]
        readonly overrides: TaskGraphAdmissionInput["materializationOverrides"]
        readonly forkedConversation: ReadonlyArray<TaskForkedTurn>
        readonly delivery: TaskDelivery | undefined
        readonly sender: DeliverySenderAccount | undefined
        readonly actsFor: ReadonlyMap<string, string> | undefined
        readonly anchors: ReadonlyMap<string, string> | undefined
        readonly handedFiles: ReadonlyArray<MessageFile>
        readonly namedFiles?:
          | ReadonlyMap<string, ReadonlyArray<MessageFile>>
          | undefined
        readonly resultsTo: ReadonlyMap<string, TaskReturnTo>
      },
      prepare: (
        command: AdmitSubmissionCommand,
      ) => Effect.Effect<Prepared, E, R>,
    ) =>
      Effect.gen(function* () {
        const nodes = flattenTaskCreateTrees(input.proposal.trees)
        const askedFrom = yield* AskedFromElsewhere
        for (const key of input.automatic ?? []) {
          if (!input.gatewayHandles?.has(key))
            return yield* refusedPlacement(
              key,
              "The parent Gateway must confirm child handle access before automatic placement.",
            )
          const node = input.proposal.trees.find((tree) => tree.key === key)
          if (
            !node ||
            node.place !== undefined ||
            node.places !== undefined ||
            worksInParentCopy(node) ||
            (node.executor?.kind ?? "agent") !== "agent" ||
            node.standing ||
            node.triggers !== undefined ||
            node.forkTurns !== undefined ||
            node.checkout !== undefined ||
            node.files !== undefined ||
            node.runsAs !== undefined ||
            input.handedFiles.length > 0 ||
            (input.namedFiles?.get(key)?.length ?? 0) > 0 ||
            input.overrides?.[key] !== undefined ||
            input.actsFor?.has(key)
          )
            return yield* refusedPlacement(
              key,
              "Automatic placement requires a new independent Agent child without a Place pin or shared state.",
            )
        }
        const automated = nodes.find(({ node }) =>
          input.automatic?.has(node.key),
        )
        if (automated !== undefined)
          yield* checkAgentChildReaders(
            personRef(input.parent.identity.personId),
          ).pipe(
            Effect.provide(childResources),
            Effect.catch((failure) =>
              refusedPlacement(automated.node.key, failure.message),
            ),
          )
        const authority =
          automated === undefined
            ? undefined
            : yield* verifyAgentChildResourceAuthority({
                actor: personRef(input.parent.identity.personId),
                spaceId: input.parent.identity.spaceId,
              }).pipe(
                Effect.provide(childResources),
                Effect.catch((failure) =>
                  refusedPlacement(automated.node.key, failure.message),
                ),
              )
        const anchorTurnId =
          input.actorAttemptId === null
            ? undefined
            : (askedFrom?.anchorTurnId ??
              (Option.isSome(sqlite)
                ? yield* latestConsumedTurn(sqlite.value, input.parent.taskId)
                : undefined) ??
              (yield* firstTurnOf(input.parent)))
        const taskIdByKey = new Map<string, string>()
        const unpinned = new Map<string, AdmitSubmissionCommand>()
        for (const planned of nodes) {
          const nodeParentTaskId =
            planned.parentKey === null
              ? input.parent.taskId
              : taskIdByKey.get(planned.parentKey)!
          const command = childCommandBody({
            gatewayHandles: input.gatewayHandles?.get(planned.node.key),
            automatic: input.automatic?.has(planned.node.key)
              ? authority
              : undefined,
            proposal: input.proposal,
            parent: input.parent,
            planned,
            nodeParentTaskId,
            actorAttemptId: input.actorAttemptId,
            admittedAt: input.admittedAt,
            override: input.overrides?.[planned.node.key],
            forkedConversation: input.forkedConversation,
            delivery: input.delivery,
            sender: input.sender,
            actsFor: input.actsFor?.get(planned.node.key),
            handedFiles: messageFilesNamedApart([
              ...input.handedFiles,
              ...(input.namedFiles?.get(planned.node.key) ?? []),
            ]),
            anchorTurnId: input.anchors?.get(planned.node.key) ?? anchorTurnId,
            returnTo: input.resultsTo.get(planned.node.key),
          })
          const started = yield* withStartFolder({
            parent: input.parent,
            node: planned.node,
            command,
          })
          unpinned.set(planned.node.key, started)
          const prepared = yield* prepare(started)
          taskIdByKey.set(planned.node.key, prepared.taskId)
        }
        const planned: Array<{
          readonly planned: PlannedNode
          readonly command: AdmitSubmissionCommand
          readonly prepared: Prepared
        }> = []
        for (const node of nodes) {
          const command = yield* placedCommand({
            adoptionPlace: input.adoptionPlace,
            parent: input.parent,
            node: node.node,
            command: unpinned.get(node.node.key)!,
            actorAttemptId: input.actorAttemptId,
          })
          const prepared = yield* prepare(command)
          if (prepared.taskId !== taskIdByKey.get(node.node.key))
            return yield* Effect.fail(
              new TaskGraphAdmissionError({
                message: `Task ${node.node.key}'s admitted identity changed while its placement was pinned.`,
                cause: prepared.taskId,
              }),
            )
          planned.push({ planned: node, command, prepared })
        }
        return { planned, taskIdByKey }
      })

    const prepareAdmissionFor = (input: TaskGraphAdmissionInput) =>
      Effect.gen(function* () {
        const { proposal: submitted, proposalHash } = yield* submittedProposal(
          input.proposal,
        )
        const prepareNormal = acceptIntent.prepareReentrantAdmission
        const acceptNormal = acceptIntent.acceptPrepared
        const prepareWithAuthority =
          acceptIntent.prepareReentrantAdmissionWithAuthority
        const acceptWithAuthority = acceptIntent.acceptPreparedWithAuthority
        if (
          !prepareNormal ||
          !acceptNormal ||
          !prepareWithAuthority ||
          !acceptWithAuthority
        ) {
          return yield* Effect.fail(
            new TaskGraphAdmissionError({
              message:
                "Task-graph admission requires prepared Accept root Task Intent authority.",
              cause: "admit_submission_prepared_admission_unavailable",
            }),
          )
        }
        const initialParent = yield* readAdmissionParent(
          submitted.parentTaskId,
          input.actorAttemptId,
        )
        if (Option.isNone(initialParent)) {
          return yield* typedRefusal(
            { kind: "stale_task_head" },
            `Parent Task ${submitted.parentTaskId} does not exist.`,
          )
        }
        if (taskCreateHasCycle(submitted.trees))
          return yield* typedRefusal(
            { kind: "cycle" },
            "Task-graph admission refused a dependency cycle.",
          )
        yield* voiceAllowed(submitted, initialParent.value)
        const verified = submitted
        const proposal = verified
        const binding = Option.isNone(sqlite)
          ? null
          : yield* queries.getTaskOwnerBinding(initialParent.value.taskId)
        const collectiveOwner =
          binding?.ownerPrincipal.kind === "collective"
            ? binding.ownerPrincipal
            : undefined
        const actingPeople = new Set(
          collectiveOwner !== undefined
            ? []
            : [
                ...(input.sender === undefined ? [] : [input.sender.personId]),
                ...(input.actsFor?.values() ?? []),
              ].filter(
                (personId) =>
                  personId !== initialParent.value.identity.personId,
              ),
        )
        const memberAuthorities = new Map<string, TaskAdmissionAuthority>()
        for (const personId of actingPeople)
          memberAuthorities.set(
            personId,
            yield* memberAuthority({
              spaceId: initialParent.value.identity.spaceId,
              sender: { personId },
            }),
          )
        const memberCommand = (command: AdmitSubmissionCommand) =>
          Option.fromUndefinedOr(
            memberAuthorities.get(command.identity.personId),
          )
        const commandAuthority = (command: AdmitSubmissionCommand) =>
          Effect.gen(function* () {
            if (collectiveOwner === undefined) return memberCommand(command)
            if (Option.isNone(sqlite) || Option.isNone(collectiveMembers))
              return yield* Effect.fail(
                new TaskGraphAdmissionError({
                  message:
                    "Collective child Task requires current collective authority.",
                  cause: collectiveOwner,
                }),
              )
            const actor = personRef(command.identity.personId)
            const membership = yield* collectiveMembers.value.current({
              owner: collectiveOwner,
              actor,
            })
            return Option.some<TaskAdmissionAuthority>({
              ownerPrincipal: collectiveOwner,
              actingPrincipal: actor,
              source: "collective_authority",
              authorityRef: membership.member.membershipId,
            })
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof TaskGraphAdmissionError
                ? cause
                : new TaskGraphAdmissionError({
                    message:
                      "The collective Task's current admission authority is unavailable.",
                    cause,
                  }),
            ),
          )
        const prepareAdmission = (command: AdmitSubmissionCommand) =>
          commandAuthority(command).pipe(
            Effect.flatMap((authority) =>
              Option.match(authority, {
                onNone: () => prepareNormal(command),
                onSome: (authority) =>
                  prepareWithAuthority({ command, authority }),
              }),
            ),
          )
        const acceptPrepared = (prepared: {
          readonly command: AdmitSubmissionCommand
          readonly prepared: AdmitSubmissionPreparedAdmission
        }) =>
          commandAuthority(prepared.command).pipe(
            Effect.flatMap((authority) =>
              Option.match(authority, {
                onNone: () => acceptNormal(prepared),
                onSome: (authority) =>
                  acceptWithAuthority({ ...prepared, authority }),
              }),
            ),
          )
        const preparedAt = input.proposedAt ?? initialParent.value.createdAt
        const resultsTo = new Map<string, TaskReturnTo>()
        for (const { node } of flattenTaskCreateTrees(proposal.trees)) {
          if (node.resultsTo === undefined) continue
          const target = yield* resolveTaskResultsTo({
            resultsTo: node.resultsTo,
            creator: initialParent.value,
            taskOf: queries.getTask,
          }).pipe(
            Effect.catchTag("TaskResultsToRefused", (refused) =>
              typedRefusal(
                { kind: "results_to_refused", taskLabel: label(node.key) },
                refused.message,
              ),
            ),
          )
          resultsTo.set(node.key, {
            taskId: target.taskId,
            rootRef: { kind: "task", taskId: target.rootRef.taskId },
          })
        }
        const plan = yield* planCommands(
          {
            proposal,
            parent: initialParent.value,
            actorAttemptId: input.actorAttemptId,
            admittedAt: preparedAt,
            adoptionPlace: input.adoptionPlace,
            automatic: input.automatic,
            gatewayHandles: input.gatewayHandles,
            overrides: input.materializationOverrides,
            forkedConversation: input.forkedConversation ?? [],
            delivery: input.delivery,
            sender: input.sender,
            actsFor: input.actsFor,
            anchors: input.anchors,
            handedFiles: input.handedFiles ?? [],
            namedFiles:
              proposal.fileHandoff === undefined
                ? input.namedFiles
                : new Map(
                    proposal.fileHandoff.map((handoff) => [
                      handoff.taskKey,
                      handoff.files,
                    ]),
                  ),
            resultsTo,
          },
          prepareAdmission,
        )
        return {
          proposal,
          proposalHash,
          preparedAt,
          plan,
          resultsTo,
          acceptPrepared,
        }
      })

    const prepareReentrantAdmission: NonNullable<
      TaskGraphAdmissionServiceApi["prepareReentrantAdmission"]
    > = (input) =>
      prepareAdmissionFor(input).pipe(
        Effect.map(({ proposal, proposalHash, plan, resultsTo }) => ({
          schemaVersion: TASK_GRAPH_PREPARED_ADMISSION_SCHEMA_VERSION,
          proposalHash,
          parentTaskId: proposal.parentTaskId,
          taskIds: taskGraphAdmissionTaskIds({
            parentTaskId: proposal.parentTaskId,
            childTaskIds: [
              ...plan.planned.map(({ prepared }) => prepared.taskId),
              ...[...resultsTo.values()].map((returnTo) => returnTo.taskId),
            ],
          }),
          preparedChildren: plan.planned.map(({ planned, prepared }) => ({
            label: planned.node.key,
            prepared,
          })),
        })),
        Effect.mapError((cause) =>
          cause instanceof TaskGraphAdmissionRefused ||
          cause instanceof TaskGraphAdmissionError
            ? cause
            : new TaskGraphAdmissionError({
                message: "Task-graph admission preparation failed.",
                cause,
              }),
        ),
      )

    const existingDependencies = (input: {
      readonly parent: AdmissionParent
      readonly node: TaskCreateNode
    }) =>
      Effect.gen(function* () {
        const dependencies: Array<TaskDependency> = []
        const existing = (input.node.dependsOn ?? []).flatMap((dependency) =>
          "taskId" in dependency ? [dependency] : [],
        )
        if (existing.length === 0) return dependencies
        const ancestors = new Set<string>([input.parent.taskId])
        let ancestorTaskId = parentTaskIdOf(input.parent)
        while (ancestorTaskId !== undefined && !ancestors.has(ancestorTaskId)) {
          ancestors.add(ancestorTaskId)
          const ancestor = yield* queries.getStoredTask(ancestorTaskId)
          ancestorTaskId = Option.isNone(ancestor)
            ? undefined
            : parentTaskIdOf(ancestor.value)
        }
        if (Option.isNone(sqlite))
          return yield* typedRefusal(
            {
              kind: "dependency_unreadable",
              taskLabel: label(input.node.key),
            },
            `Task ${input.node.key}'s dependencies cannot be checked on this computer.`,
          )
        const reader = Option.getOrUndefined(
          yield* taskAuthorPerson(input.parent).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite.value),
            Effect.mapError(
              (cause) =>
                new TaskGraphAdmissionError({
                  message: "The creating Task's author could not be read.",
                  cause,
                }),
            ),
          ),
        )
        for (const dependency of existing) {
          const upstream = yield* readableDependency({
            taskId: dependency.taskId,
            spaceId: input.parent.identity.spaceId,
            reader,
          }).pipe(
            Effect.provideService(TaskQueryService, queries),
            Effect.provideService(SqliteGatewayDatabase, sqlite.value),
            Effect.catchTag("DependencyUnreadable", (cause) =>
              typedRefusal(
                {
                  kind: "dependency_unreadable",
                  taskLabel: label(input.node.key),
                },
                `Task ${input.node.key} depends on Task ${cause.taskId}, which its creator cannot read.`,
              ),
            ),
          )
          if (ancestors.has(upstream.taskId))
            return yield* typedRefusal(
              { kind: "cycle" },
              `Task ${input.node.key} cannot wait to start on Task ${upstream.taskId}, which it is created under: that is a cycle.`,
            )
          dependencies.push({
            taskId: upstream.taskId,
            ...(dependency.deadline === undefined
              ? {}
              : { deadline: dependency.deadline }),
          })
        }
        return dependencies
      })

    const admittedEarlier = (input: TaskGraphAdmissionInput) =>
      Effect.gen(function* () {
        const { proposal, proposalHash } = yield* submittedProposal(
          input.proposal,
        )
        const parent = yield* queries.getStoredTask(proposal.parentTaskId)
        if (Option.isNone(parent)) return Option.none()
        const admitted = yield* admittedMetadata({
          parent: parent.value,
          proposalId: proposal.proposalId,
        })
        return Option.isSome(admitted) &&
          admitted.value.receipt.receiptId ===
            taskGraphAdmissionId(proposalHash)
          ? Option.some(admitted.value.receipt)
          : Option.none()
      })

    const admit: TaskGraphAdmissionServiceApi["admit"] = (input) =>
      Effect.gen(function* () {
        const earlier = yield* admittedEarlier(input)
        if (Option.isSome(earlier)) return earlier.value
        const { proposal, proposalHash, plan, resultsTo, acceptPrepared } =
          yield* prepareAdmissionFor(input)
        const taskIds = taskGraphAdmissionTaskIds({
          parentTaskId: proposal.parentTaskId,
          childTaskIds: [
            ...plan.planned.map(({ prepared }) => prepared.taskId),
            ...[...resultsTo.values()].map((returnTo) => returnTo.taskId),
          ],
        })
        return yield* kernel.withTaskTransactions(
          taskIds,
          Effect.gen(function* () {
            const parentOption = yield* readAdmissionParent(
              proposal.parentTaskId,
              input.actorAttemptId,
            )
            if (Option.isNone(parentOption)) {
              return yield* typedRefusal(
                { kind: "stale_task_head" },
                `Parent Task ${proposal.parentTaskId} does not exist.`,
              )
            }
            const parent = parentOption.value
            if (
              !(yield* parentHoldsEvidence(parent, proposal.originEvidenceRef))
            ) {
              return yield* typedRefusal(
                { kind: "stale_task_head" },
                "Task-graph origin Evidence must already be admitted to the parent Task.",
              )
            }
            const admitted = yield* admittedMetadata({
              parent,
              proposalId: proposal.proposalId,
            })
            if (Option.isSome(admitted)) {
              if (
                admitted.value.receipt.receiptId !==
                taskGraphAdmissionId(proposalHash)
              ) {
                return yield* typedRefusal(
                  { kind: "stale_task_head" },
                  `Task-graph proposal ${proposal.proposalId} was already admitted with different bytes.`,
                )
              }
              return admitted.value.receipt
            }
            yield* validatePlan({
              proposal,
              actorAttemptId: input.actorAttemptId,
              parent,
              ...(input.confinement ? { confinement: input.confinement } : {}),
            })
            const treeRoot = yield* rootAuthority.getRoot(proposal.rootId)
            if (
              Option.isNone(treeRoot) ||
              treeRoot.value.kind !== "ordinary" ||
              treeRoot.value.goalHead.revisionId !==
                proposal.rootGoalRef.revisionId ||
              treeRoot.value.graphHeadRevisionId !==
                proposal.expectedPriorHeadRevisionId
            ) {
              return yield* typedRefusal(
                { kind: "stale_task_head" },
                "Task-graph admission requires the exact ordinary root Task Goal and graph heads.",
              )
            }
            const rootGoal = yield* rootAuthority.getGoal(
              proposal.rootId,
              proposal.rootGoalRef.revisionId,
            )
            if (Option.isNone(rootGoal)) {
              return yield* typedRefusal(
                { kind: "stale_task_head" },
                "The root Task Goal head is unavailable.",
              )
            }
            const nodes = flattenTaskCreateTrees(proposal.trees)
            const external = new Map<string, ReadonlyArray<TaskDependency>>()
            for (const { node } of nodes)
              external.set(
                node.key,
                yield* existingDependencies({ parent, node }),
              )
            const graphRevisions = yield* rootAuthority.getGraphRevisionCount(
              proposal.rootId,
            )
            const binding = yield* queries.getTaskOwnerBinding(parent.taskId)
            const observer = yield* TaskGraphAdmissionTransactionObserverContext
            if (Option.isSome(observer)) {
              yield* observer.value.onStage({ stage: "plan_validated" })
            }

            const admittedAt = input.proposedAt ?? parent.createdAt
            const taskIdByLabel = new Map<string, string>()

            const graphRevisionId = `task-graph:${proposal.proposalId}`
            const provenance = {
              ...rootGoal.value.provenance,
              commandId: `task-graph:${proposal.proposalId}`,
              idempotencyKey: `task-graph:${proposal.proposalId}`,
              sourceEvidenceRefs: [proposal.originEvidenceRef],
              reason: "Admit responsibility graph",
              recordedAt: admittedAt,
            }
            const preparedGoals = yield* Effect.forEach(
              plan.planned,
              ({ planned, prepared }) =>
                Effect.gen(function* () {
                  const goalBody = {
                    schemaVersion: TASK_GOAL_SCHEMA_VERSION,
                    ref: {
                      rootId: proposal.rootId,
                      taskId: prepared.taskId,
                      revisionId: `task-goal:${proposal.proposalId}:${planned.node.key}`,
                    },
                    revision: 1,
                    parentRevisionId: null,
                    rootGoalRef: proposal.rootGoalRef,
                    goal: planned.node.goal,
                    provenance,
                  }
                  return Schema.decodeUnknownSync(TaskGoalRevisionSchema)({
                    ...goalBody,
                    contentAddress: `sha256:${yield* sha256Hex([`${TASK_GOAL_SCHEMA_VERSION}\0`, canonicalJson(goalBody)])}`,
                  })
                }),
            )
            return yield* Effect.gen(function* () {
              for (const { planned, command, prepared } of plan.planned) {
                const accepted = yield* acceptPrepared({ command, prepared })
                taskIdByLabel.set(planned.node.key, accepted.taskRef.taskId)
                if (Option.isSome(observer)) {
                  yield* observer.value.onStage({
                    stage: "task_materialized",
                    taskLabel: planned.node.key,
                  })
                }
              }

              for (const { node } of nodes) {
                const dependsOn: Array<TaskDependency> = [
                  ...(node.dependsOn ?? []).flatMap((dependency) =>
                    "key" in dependency
                      ? [{ taskId: taskIdByLabel.get(dependency.key)! }]
                      : [],
                  ),
                  ...(external.get(node.key) ?? []),
                ]
                if (dependsOn.length === 0) continue
                yield* kernel.addDependencies({
                  taskId: taskIdByLabel.get(node.key)!,
                  dependsOn,
                  reason: `Task-graph proposal ${proposal.proposalId} ordered ${node.key}.`,
                })
              }
              const waits = new Map<string, Array<TaskDependency>>()
              for (const { node } of nodes) {
                const target = resultsTo.get(node.key)
                if (target === undefined) continue
                waits.set(target.taskId, [
                  ...(waits.get(target.taskId) ?? []),
                  { taskId: taskIdByLabel.get(node.key)! },
                ])
              }
              for (const { node, parentKey } of nodes) {
                if (!taskCreateNodeWaitedOn(node)) continue
                const waitingTaskId =
                  parentKey === null
                    ? parent.taskId
                    : taskIdByLabel.get(parentKey)!
                if (resultsTo.get(node.key)?.taskId === waitingTaskId) continue
                waits.set(waitingTaskId, [
                  ...(waits.get(waitingTaskId) ?? []),
                  { taskId: taskIdByLabel.get(node.key)! },
                ])
              }
              const askedFrom = yield* AskedFromElsewhere
              for (const [waitingTaskId, dependsOn] of waits) {
                if (waitingTaskId === askedFrom?.askingTaskId) {
                  for (const dependency of dependsOn)
                    askedFrom.waits.add(dependency.taskId)
                  continue
                }
                yield* kernel.addDependencies({
                  taskId: waitingTaskId,
                  dependsOn,
                  reason: `Task-graph proposal ${proposal.proposalId} waits on its Tasks.`,
                })
              }

              const receiptId = taskGraphAdmissionId(proposalHash)
              const mutations: TaskResponsibilityMutation[] = []
              for (const { node, parentKey } of nodes) {
                const taskId = taskIdByLabel.get(node.key)!
                const goalRevision = preparedGoals.find(
                  (goal) => goal.ref.taskId === taskId,
                )!
                mutations.push({
                  kind: "admit_task",
                  label: node.key,
                  goalRef: goalRevision.ref,
                })
                mutations.push({
                  kind: "add_edge",
                  edge: {
                    kind: "lineage",
                    edgeId: `${graphRevisionId}:lineage:${node.key}`,
                    fromTaskId:
                      parentKey === null
                        ? parent.taskId
                        : taskIdByLabel.get(parentKey)!,
                    toTaskId: taskId,
                    evidenceRef: proposal.originEvidenceRef,
                  },
                })
              }
              const graphBody = {
                schemaVersion: TASK_RESPONSIBILITY_GRAPH_SCHEMA_VERSION,
                rootId: proposal.rootId,
                revisionId: graphRevisionId,
                revision: graphRevisions + 1,
                expectedPriorHeadRevisionId:
                  proposal.expectedPriorHeadRevisionId,
                rootGoalRef: proposal.rootGoalRef,
                proposingTaskId: parent.taskId,
                proposalId: proposal.proposalId,
                receiptId,
                originEvidenceRef: proposal.originEvidenceRef,
                provenance,
                mutations,
                committedAt: admittedAt,
              }
              const graphRevision = Schema.decodeUnknownSync(
                TaskResponsibilityGraphRevisionSchema,
              )({
                ...graphBody,
                contentAddress: `sha256:${yield* sha256Hex(["task-responsibility-graph.v1\0", canonicalJson(graphBody)])}`,
              })
              yield* rootAuthority.appendGraph(graphRevision)
              yield* commitTaskGraphRevised({
                journal,
                place: {
                  spaceId: parent.identity.spaceId,
                  owner:
                    binding?.ownerPrincipal ??
                    personRef(parent.identity.personId),
                },
                revision: graphRevision,
                author: {
                  kind: "runtime",
                  personId: parent.identity.personId,
                },
              })
              const receiptInput: Schema.Codec.Encoded<
                typeof TaskGraphAdmissionReceiptSchema
              > = {
                schemaVersion: TASK_GRAPH_ADMISSION_RECEIPT_SCHEMA_VERSION,
                receiptId,
                proposalId: proposal.proposalId,
                rootId: proposal.rootId,
                rootGoalRef: proposal.rootGoalRef,
                expectedPriorHeadRevisionId:
                  proposal.expectedPriorHeadRevisionId,
                graphRevisionId,
                graphContentAddress: graphRevision.contentAddress,
                originEvidenceRef: proposal.originEvidenceRef,
                labelMap: nodes.map(({ node }) => ({
                  label: node.key,
                  taskRef: {
                    kind: "task",
                    taskId: taskIdByLabel.get(node.key)!,
                  },
                })),
                admittedAt,
              }
              const receipt = Schema.decodeUnknownSync(
                TaskGraphAdmissionReceiptSchema,
                strictOptions,
              )(receiptInput)
              if (Option.isSome(observer)) {
                yield* observer.value.onStage({ stage: "receipt_recorded" })
              }
              if (input.onCommitted !== undefined)
                yield* input.onCommitted(receipt)
              if (input.recordsWith !== undefined) yield* input.recordsWith
              return receipt
            }).pipe(
              Effect.provideService(TaskGraphMaterialization, {
                rootId: proposal.rootId,
                rootGoalRevisionId: proposal.rootGoalRef.revisionId,
                taskIds: plan.planned.map(({ prepared }) => prepared.taskId),
                taskGoals: preparedGoals,
              }),
            )
          }),
        )
      }).pipe(
        withWorkflowOperationChecks,
        Effect.mapError((cause) =>
          cause instanceof TaskGraphAdmissionRefused
            ? cause
            : new TaskGraphAdmissionError({
                message: `Atomic Task-graph admission failed: ${innermostMessage(cause)}`,
                cause,
              }),
        ),
      )

    const admitPrepared: NonNullable<
      TaskGraphAdmissionServiceApi["admitPrepared"]
    > = ({ admission, prepared }) =>
      Effect.gen(function* () {
        const current = yield* prepareReentrantAdmission(admission)
        if (!preparedTaskGraphAdmissionsEqual(prepared, current)) {
          return yield* Effect.fail(
            new TaskGraphAdmissionError({
              message:
                "Prepared Task-graph admission identity is not current for the exact proposal and parent Task.",
              cause: { supplied: prepared, expected: current },
            }),
          )
        }
        return yield* admit(admission)
      })

    const askedOnItsBehalf: TaskGraphAdmissionServiceApi["askedOnItsBehalf"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const automatic = input.automatic?.values().next().value
        if (automatic !== undefined && input.rootComputerId === undefined)
          return yield* refusedPlacement(
            automatic,
            "Automatic placement requires a confirmed root Gateway.",
          )
        if (automatic !== undefined)
          yield* checkAgentChildReaders(
            personRef(input.parent.identity.personId),
            input.rootComputerId,
          ).pipe(
            Effect.provide(childResources),
            Effect.catch((failure) =>
              refusedPlacement(automatic, failure.message),
            ),
          )
        const placements: Record<string, TaskPlacePin> = {}
        for (const { node } of flattenTaskCreateTrees(input.trees)) {
          if (!worksInParentCopy(node)) continue
          const placed = yield* parentWorkspacePlacement({
            parent: admissionParentOf(input.parent, input.actorAttemptId),
            node,
            actorAttemptId: input.actorAttemptId,
          })
          if (placed !== undefined) placements[node.key] = placed
        }
        const anchorTurnId =
          input.actorAttemptId === null
            ? undefined
            : ((Option.isSome(sqlite)
                ? yield* latestConsumedTurn(sqlite.value, input.parent.taskId)
                : undefined) ?? input.parent.content.turns[0]?.turnId)
        return { placements, anchorTurnId }
      })

    return TaskGraphAdmissionService.of({
      admit,
      admittedReceipt,
      askedOnItsBehalf,
      prepareReentrantAdmission,
      admitPrepared,
    })
  }),
)
