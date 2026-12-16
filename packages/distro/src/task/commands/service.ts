import { taskHasJobs } from "#outer/execution-host/declared-job-store"
import { blockingHandlesOfTask } from "#outer/handles/store"
import { OUTER_JOB_HANDLE_SERVER_ID } from "@outer/gate/contracts/handles"
import { PREWARM_PLUGIN_ID } from "@outer/gate/contracts/space-declaration"
import { latestTaskPlaceBinding } from "#outer/place/repository"
import { TaskCopyPlaces } from "#outer/folders/copy-on-edit/task-copy-places"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  taskTriggerLabel,
  type TaskTrigger,
} from "@outer/gate/contracts/task-trigger"
import type { CommittedExecutionSelection } from "@outer/gate/contracts/execution-selection"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import type { FleetFactRef } from "@outer/gate/contracts/fleet-fact"
import type { TaskBudgets } from "@outer/gate/contracts/task-execution"
import { typedByPerson } from "#outer/conversation/typed-by-person"
import type { MessageFile } from "#outer/conversation/turn-attachments"
import { storeJournalContent } from "#outer/journal/content"
import { journalSpaceScope } from "#outer/journal/entry"
import {
  releasedConsumptions,
  releaseRevisionContent,
} from "#outer/task/persistence/revision-content"
import { makeTaskGoalProjection } from "#outer/task/projections/goal"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { readTaskGoal } from "#outer/task/persistence/task-goals"
import { RuntimePackRepository } from "#outer/runtime-packs/repository"

import {
  TaskGoalRevisionSchema,
  type TaskGoalRevision,
} from "@outer/gate/contracts/root-goal"
import { GatewayEventBus } from "@outer/gate"
import {
  FolderSettledDiffFrameSchema,
  FOLDER_SETTLED_DIFF_SCHEMA_VERSION,
} from "@outer/gate/contracts/space-folders"
import {
  DiagnosticIdSchema,
  decodeTaskRecord,
  decodeTaskRecordRevision,
  decodeTaskTurnInput,
  TaskAttemptRefSchema,
  TaskRecordSchema,
  type AttemptSettlement,
  type TaskAuthorityGrant,
  type TaskContentProjection,
  type TaskDependency,
  type TaskEvidenceRef,
  type TaskAttemptMetrics,
  type TaskAttemptRef,
  type TaskArtifact,
  type TaskArtifactListing,
  type TaskLandingNote,
  type TaskAttemptStatus,
  type TaskLineageRef,
  type TaskAttemptOutput,
  type TaskOutput,
  type ResourceUsage,
  type TaskRecord,
  type TaskSettlement,
  type TaskTurnInput,
  type TaskView,
  withoutProgramDiagnostics,
} from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { asc, eq } from "drizzle-orm"
import { executionStoredValues } from "#outer/execution-core/schema"
import { readAttemptView } from "#outer/task/persistence/task-attempts"
import { queuedInputsOf } from "#outer/execution-core/rows"
import { outerTaskCancellationIntents } from "#outer/database/task-cancellation-schema"
import { dependsOnAny } from "#outer/execution-core/dependencies"
import type { DeclaredRootRecord } from "#outer/spaces/declared-root-follow"
import { requireTaskDisclosure } from "#outer/task/core/read-restriction"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import { requireTaskSpace } from "#outer/roots/root-space"
import { decodeSpaceRef } from "@outer/gate/contracts/space-refs"
import { makeTaskShortIds } from "#outer/task/short-id"
import { canonicalTaskLeaseSet } from "@outer/invocation-kernel/lease-transaction/task-lease-set"
import { LeadWaitForbidden } from "#outer/lead/person-waits"
import { TaskHolders } from "#outer/lead/task-holders"
import {
  Clock,
  Data,
  Duration,
  Effect,
  Context as EffectContext,
  Exit,
  Layer,
  Option,
  Schema,
  Struct,
  type Types,
} from "effect"
import { sqliteTaskTenancyOwnerAtomicParticipantFactory } from "#outer/roots/tenancy-owner-repository"
import { TASK_TENANCY_OWNER_SCHEMA_VERSION } from "@outer/gate/contracts/task-tenancy-owner"
import {
  computerName,
  leftBehindSaid,
} from "#outer/folders/copy-on-edit/held-aside"
import {
  afterSqliteTransactionCommit,
  afterSqliteTransactionRollback,
  beforeOtherSqliteCommitHooks,
  catchUnlessRunAgainOutside,
  SqliteTransactionContext,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { Journal } from "#outer/journal/journal"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  birthTaskWithLifecycle,
  commitAttemptProgressed,
  commitAttemptStarted,
  commitTaskGoalRevised,
  recordTaskState,
} from "#outer/task/persistence/task-stream"
import {
  type ForkedOutput,
  readTaskOutputsOf,
} from "#outer/task/outputs/task-outputs"
import { taskCitationResolves } from "#outer/task/outputs/task-evidence"
import { SpaceFolderRepository } from "#outer/folders/repository"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { dropTaskBranches } from "#outer/folders/branches/ended"
import {
  liveUsesOf,
  copiesStartedElsewhere,
  recordSealed,
  retireCopies,
} from "#outer/folders/copy-on-edit/copies"
import {
  SpaceFolderRuntimeService,
  type SealedTaskCopy,
} from "#outer/folders/service"
import {
  dropTurnEndRequests,
  filterAuthoritativeQueuedInputs,
  settleRequestOf,
  turnEndRequestOf,
  waitsOnItsDecider,
} from "#outer/execution-core/turn-end-requests"
import { dropTaskMerges, waitingMergesOf } from "#outer/folders/waiting-merges"
import { mayTellOfUnmerged } from "#outer/task/core/merge-turns"
import { unmergedWithin } from "#outer/task/core/unmerged"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { followsSpaceDefault } from "#outer/spaces/execution-selection-policy"
import {
  ConversationReader,
  countTaskTurns,
  journalEntryEvidenceRef,
  restoredConversationOf,
} from "#outer/conversation/conversation-reader"
import {
  ConversationJournal,
  type TaskTurnDraft,
} from "#outer/conversation/conversation-journal"
import type { TurnSender } from "@outer/gate/contracts/turn-from"
import {
  OuterTaskRepository,
  type TaskRepositoryFailure,
} from "#outer/task/persistence/repository"
import {
  hasRunningCommandChildren,
  openHoldingChildren,
} from "#outer/task/persistence/open-owned-children"
import { callEndedIn } from "#outer/task/core/call-end"
import { awayStopKey, stoppedAwayOrGivenUp } from "#outer/task/core/away-stop"
import {
  decideTaskProgress,
  derivedStatusForTask,
  hostGateRefusal,
  holdsLatestResult,
  isDoneTask,
  attemptResultText,
  directProgressReads,
  mayBeFinishing,
  mergingAtTurnEnd,
  stoppedAncestorHolding,
  aggregateResourceUsage,
  latestOwnAttempt,
  revisionResourceUsage,
  type TaskProgressDecision,
  type UnreadInputs,
} from "#outer/task/core/progress"
import { pendingResults, startGatesOf } from "#outer/task/core/dependency-gates"
import { takesQuestionTurn } from "#outer/task/core/question-rise"
import {
  mayTellOfRefusedRules,
  rulesNotAppliedText,
} from "#outer/task/core/rules-refused"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import {
  asksItsCreatorToDecide,
  attemptAsksPersonQuestion,
} from "#outer/task/core/asked-questions"
import {
  listTaskViewOutputs,
  projectTaskView,
  TaskContentProjectionError,
} from "#outer/task/projections/content"
import { createRuntimeEvent } from "#outer/runtime/events"
import * as Crypto from "@outer/utils/crypto"

export class TaskCommandMissingTaskError extends Data.TaggedError(
  "TaskCommandMissingTaskError",
)<{
  readonly taskId: string
  readonly operation: string
}> {}

export class TaskCommandMissingAttemptError extends Data.TaggedError(
  "TaskCommandMissingAttemptError",
)<{
  readonly taskId: string
  readonly attemptId: string
  readonly operation: string
}> {}

export class TaskCommandPolicyError extends Data.TaggedError(
  "TaskCommandPolicyError",
)<{
  readonly taskId: string
  readonly operation: string
  readonly reason: string
  readonly cause?: unknown
}> {
  override get message() {
    return this.reason
  }
}

export class TaskTurnAfterSettlementError extends TaskCommandPolicyError {}

export class TaskTurnOnRewoundTaskError extends TaskCommandPolicyError {}

export class TaskCommandLeaseLockOrderDefect extends Data.TaggedError(
  "TaskCommandLeaseLockOrderDefect",
)<{
  readonly taskId: string
  readonly databasePath: string
  readonly message: string
}> {}

export type TaskCommandFailure =
  | TaskCommandMissingAttemptError
  | TaskCommandMissingTaskError
  | TaskCommandPolicyError
  | TaskContentProjectionError
  | TaskRepositoryFailure

type TaskCommandEffect<A> = Effect.Effect<A, TaskCommandFailure>
type MutableFields<Value> = {
  -readonly [Key in keyof Value]: Value[Key]
}
type TaskRecordMetadata = MutableFields<NonNullable<TaskRecord["metadata"]>>

export type ArrivedCycle = {
  readonly cycle: ReadonlyArray<string>
  readonly dependentTaskId: string
  readonly dependencyTaskId: string
}
type TaskOutputMetadata = MutableFields<NonNullable<TaskOutput["metadata"]>>

export type TaskCommandServiceApi = {
  /**
   * Holds the canonical per-Task command lease without opening a SQLite
   * transaction. Multi-phase authority programs use this when each phase owns
   * an independent durable commit but the complete decision must remain
   * serialized for one Task item.
   */
  readonly withTaskLease: <A, E, R>(
    taskId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly withTaskPermit: <A, E, R>(
    taskId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  /**
   * Runs one cross-service program under the canonical per-Task command lease
   * and SQLite transaction, in that order. Nested Task commands join the held
   * lease and transaction so callers cannot invert the Task/SQLite lock order.
   */
  readonly withTaskTransaction: <A, E, R>(
    taskId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly withTaskTransactions: <A, E, R>(
    taskIds: ReadonlyArray<string>,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly appendTurn: (
    input: TaskTurnInput & {
      readonly turnId?: string
      readonly files?: ReadonlyArray<MessageFile>
      readonly from: TurnSender
    },
  ) => TaskCommandEffect<void>
  readonly addDependencies: (input: {
    readonly taskId: string
    readonly dependsOn: ReadonlyArray<TaskDependency>
    readonly reason: string
  }) => TaskCommandEffect<TaskView>
  readonly arrivedCycle: (
    taskId: string,
  ) => TaskCommandEffect<Option.Option<ArrivedCycle>>
  readonly dropDependency: (input: {
    readonly taskId: string
    readonly dependencyTaskId: string
  }) => TaskCommandEffect<TaskView>
  readonly appendLineage: (input: {
    readonly taskId: string
    readonly lineage: TaskLineageRef
  }) => TaskCommandEffect<TaskView>
  readonly recordAuthorityState: (input: {
    readonly taskId: string
    readonly authority: TaskRecord["authority"]
    readonly reason: string
    readonly metadata?: TaskRecordMetadata
    readonly updatedAt?: string
  }) => TaskCommandEffect<TaskView>
  readonly ensureAuthorityGrant: (input: {
    readonly taskId: string
    readonly grant: TaskAuthorityGrant
    readonly reason: string
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    readonly metadata?: TaskRecordMetadata
    readonly updatedAt?: string
  }) => TaskCommandEffect<TaskView>
  readonly recordExecutionSelection: (input: {
    readonly taskId: string
    readonly executionSelection: CommittedExecutionSelection
  }) => TaskCommandEffect<TaskRecord>
  readonly followDeclaration: (input: {
    readonly taskId: string
    readonly follow: (root: DeclaredRootRecord) => DeclaredRootRecord
  }) => TaskCommandEffect<TaskRecord>
  readonly followSettledTask: (input: {
    readonly taskId: string
    readonly from: string
    readonly to: string
  }) => TaskCommandEffect<TaskRecord>
  readonly replaceTriggers: (input: {
    readonly taskId: string
    readonly change: (
      triggers: ReadonlyArray<TaskTrigger>,
    ) => ReadonlyArray<TaskTrigger>
  }) => TaskCommandEffect<TaskRecord>
  readonly replaceMetadata: (input: {
    readonly taskId: string
    readonly change: (
      metadata: NonNullable<TaskRecord["metadata"]>,
    ) => NonNullable<TaskRecord["metadata"]>
  }) => TaskCommandEffect<TaskRecord>
  readonly setBudgets: (input: {
    readonly taskId: string
    readonly personId: string
    readonly spaceId: string
    readonly budgets: TaskBudgets | undefined
  }) => TaskCommandEffect<TaskRecord>
  readonly restoreRewoundTask: (input: {
    readonly task: TaskRecord
    readonly goal: TaskGoalRevision
    readonly author: JournalAuthorInput
    readonly content?: TaskContentProjection
  }) => TaskCommandEffect<TaskView>
  readonly recordAttempt: (
    attempt: TaskAttemptRef,
  ) => TaskCommandEffect<TaskAttemptRef>
  readonly recordStart: (
    attempt: TaskAttemptRef,
  ) => TaskCommandEffect<{ readonly resumes: boolean }>
  readonly stopWaitingAttempt: (input: {
    readonly taskId: string
    readonly recordedAt: string
    readonly pausedBy?: {
      readonly taskId: string
      readonly commandKey: string
    }
  }) => TaskCommandEffect<TaskView>
  readonly recordLandingNotes: (input: {
    readonly taskId: string
    readonly notes: ReadonlyArray<TaskLandingNote>
  }) => TaskCommandEffect<TaskView>
  readonly setMergeNote: (input: {
    readonly taskId: string
    readonly note: MergeNote | null
  }) => TaskCommandEffect<TaskView>
  readonly recordAttemptArtifact: (input: {
    readonly taskId: string
    readonly attemptId?: string | undefined
    readonly artifact: Omit<TaskArtifact, "listedAt">
  }) => TaskCommandEffect<{
    readonly disposition: "applied" | "replayed"
    readonly listing: TaskArtifactListing
  }>
  readonly recordSettlement: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly sequence: number
    readonly settlement: AttemptSettlement
    readonly metrics?: TaskAttemptMetrics
  }) => TaskCommandEffect<TaskView>
  readonly recordAttemptEnded: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly condition: "interrupted" | "crashed" | null
    readonly settlement: AttemptSettlement
    readonly recordedAt: string
  }) => TaskCommandEffect<TaskView>
  readonly gatherSettlement: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly sequence: number
    readonly settlement: AttemptSettlement
  }) => TaskCommandEffect<GatheredSettlement>
  readonly recordOutputRevision: (input: {
    readonly taskId: string
    readonly turnId: string
    readonly outputMutation: "create_initial" | "replace_current"
    readonly attemptId?: string
    readonly source?: { readonly taskId: string; readonly outputId: string }
    readonly kind?: TaskOutput["kind"]
    readonly title?: string
    readonly summary: string
    readonly body?: string
    readonly bodyEntryRef?: string
    readonly recordedAt?: string
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    readonly metadata?: TaskOutputMetadata
  }) => TaskCommandEffect<TaskView>
  readonly reconcileAdmittedGoal: (input: {
    readonly revision: TaskGoalRevision
    readonly causes: ReadonlyArray<FleetFactRef>
    readonly author: JournalAuthorInput
  }) => TaskCommandEffect<TaskView>
  readonly cancelTask: (input: {
    readonly taskId: string
    readonly reason: string
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    readonly canceledBy?: string
  }) => TaskCommandEffect<TaskView>
  readonly settleTask: (input: {
    readonly taskId: string
    readonly outcome: "succeeded" | "failed" | "canceled"
    readonly summary: string
    readonly refusalCode?: string
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    readonly endsStanding?: true
    readonly said?: string
  }) => TaskCommandEffect<TaskView>
  readonly settleDoneTask: (input: {
    readonly taskId: string
    readonly reason: string
  }) => TaskCommandEffect<TaskView>
  readonly advanceTask: (input: {
    readonly taskId: string
    readonly recordedAt?: string
  }) => TaskCommandEffect<{
    readonly task: TaskView
    readonly decision: TaskProgressDecision
  }>
  readonly bindRelease: (release: TaskReleases) => Effect.Effect<void>
  readonly releaseWithin: (
    sources: ReadonlyArray<string>,
  ) => TaskCommandEffect<void>
  readonly releaseOnceCommitted: (
    sources: ReadonlyArray<string>,
  ) => Effect.Effect<void>
}

export type ReleaseWithin = (
  sources: ReadonlyArray<string>,
) => Effect.Effect<void, TaskCommandPolicyError>

export type TaskReleases = {
  readonly within: ReleaseWithin
  readonly committed: (sources: ReadonlyArray<string>) => Effect.Effect<void>
}

export type GatheredSettlement = {
  readonly copies: ReadonlyArray<SealedTaskCopy>
  readonly withheld: ReadonlyArray<string>
  readonly dropped?: ReadonlyArray<string>
  readonly changed: boolean
  readonly waitsOnRulesChange: ReadonlyMap<string, boolean>
  readonly rulesRefused?: {
    readonly reason: string
    readonly tell: boolean
  }
  readonly unmerged?: {
    readonly text: string
    readonly next: "tell" | "keep" | "drop"
  }
  readonly away?: ReadonlyArray<string>
  readonly closesPlaces?: string
}

export const noSettlementGathered: GatheredSettlement = {
  copies: [],
  withheld: [],
  changed: false,
  waitsOnRulesChange: new Map(),
}

export const SettlementGathered =
  EffectContext.Reference<GatheredSettlement | null>(
    "@outer/distro/SettlementGathered",
    { defaultValue: () => null },
  )

/** Sole product mutation authority for the Task aggregate. */
export class TaskCommandService extends EffectContext.Service<
  TaskCommandService,
  TaskCommandServiceApi
>()("@outer/distro/TaskCommandService") {}

const TaskCommandLeaseContext = EffectContext.Reference<ReadonlySet<string>>(
  "@outer/distro/TaskCommandLeaseContext",
  { defaultValue: () => new Set() },
)

export function outsideTaskLeases<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.provideService(TaskCommandLeaseContext, new Set<string>()),
  )
}

function nowIso() {
  return new Date().toISOString()
}

const decodeRestoredTurnOrigin = Schema.decodeUnknownOption(
  Schema.Struct({ parentTaskId: Schema.String, parentTurnId: Schema.String }),
)
const decodeRestoredOutputOrigin = Schema.decodeUnknownOption(
  Schema.Struct({ parentTaskId: Schema.String, parentOutputId: Schema.String }),
)
const decodeRewindOrigin = Schema.decodeUnknownOption(
  Schema.Struct({ rewindId: Schema.String }),
)

const decodeDiagnosticId = Schema.decodeUnknownSync(DiagnosticIdSchema)
const decodeTurnDefinition = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    TaskRecordSchema.mapFields(
      Struct.pick(["metadata", "lineage", "returnTo"]),
    ),
  ),
)
function makeTurnId() {
  return `turn:${crypto.randomUUID()}`
}

function makeOutputId() {
  return `output:${crypto.randomUUID()}`
}

function landingNoteKey(note: TaskLandingNote) {
  const { recordedAt: _recordedAt, ...fact } = note
  return canonicalJson(fact)
}

export type MergeNote =
  | {
      readonly kind: "merge_waiting"
      readonly reason: string
      readonly inHead?: true
    }
  | { readonly kind: "merge_clashed"; readonly paths: ReadonlyArray<string> }

function isMergeNote(note: TaskLandingNote) {
  return note.kind === "merge_waiting" || note.kind === "merge_clashed"
}

function mergeLandingNotes(
  held: ReadonlyArray<TaskLandingNote> | undefined,
  added: ReadonlyArray<TaskLandingNote>,
): ReadonlyArray<TaskLandingNote> {
  const seen = new Set((held ?? []).map(landingNoteKey))
  const fresh = added.filter((note) => {
    const key = landingNoteKey(note)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return [...(held ?? []), ...fresh]
}

function appendEvidenceRefs(
  current: ReadonlyArray<TaskEvidenceRef>,
  next: ReadonlyArray<TaskEvidenceRef>,
) {
  const seen = new Set(current.map((ref) => ref.evidenceId))
  const merged = [...current]
  for (const ref of next) {
    if (seen.has(ref.evidenceId)) continue
    seen.add(ref.evidenceId)
    merged.push(ref)
  }
  return merged
}

/** Crosses explicitly from a computed Task view back into storage authority. */
export function persistedTaskRecord(task: TaskRecord | TaskView): TaskRecord {
  if (!("content" in task)) return task
  const {
    goal: _goal,
    goalContent: _goalContent,
    content: _content,
    spaceRef: _spaceRef,
    status: _status,
    waitingOn: _waitingOn,
    waitingReasons: _waitingReasons,
    blockedReason: _blockedReason,
    shortId: _shortId,
    currentResultEvidenceRefs: _currentResultEvidenceRefs,
    evidenceRefs: _evidenceRefs,
    turnRefs: _turnRefs,
    outputRefs: _outputRefs,
    ...record
  } = task
  return record
}

const TERMINAL_ATTEMPT_STATUSES: ReadonlySet<TaskAttemptStatus> = new Set([
  "completed",
  "failed",
  "canceled",
])

function refuseTerminalAttemptReopen(input: {
  readonly taskId: string
  readonly from: TaskAttemptStatus
  readonly to: TaskAttemptStatus
}) {
  return TERMINAL_ATTEMPT_STATUSES.has(input.from) && input.from !== input.to
    ? Effect.fail(
        new TaskCommandPolicyError({
          taskId: input.taskId,
          operation: "updateAttempt",
          reason: `A settled Attempt cannot move from ${input.from} to ${input.to}.`,
        }),
      )
    : Effect.void
}

function settlementToAttemptStatus(
  settlement: AttemptSettlement,
): TaskAttemptStatus {
  switch (settlement.lifecycle) {
    case "planned":
    case "queued":
    case "running":
    case "waiting":
    case "blocked":
      return settlement.lifecycle
    case "terminal":
      switch (settlement.terminalOutcome?.kind) {
        case "succeeded":
          return "completed"
        case "failed":
          return "failed"
        case "canceled":
          return "canceled"
        default:
          throw new Error("Terminal settlement is missing its outcome.")
      }
  }
  throw new Error("Unsupported settlement lifecycle.")
}

function isTerminalAttemptStatus(status: TaskAttemptStatus) {
  return status === "completed" || status === "failed" || status === "canceled"
}

function terminalAttemptProjection(input: {
  readonly current: TaskAttemptRef
  readonly incoming: TaskAttemptRef
  readonly sourceRevision: number
}): TaskAttemptRef {
  let projected: TaskAttemptRef = {
    ...input.current,
    evidenceRefs: [
      ...new Map(
        [...input.current.evidenceRefs, ...input.incoming.evidenceRefs].map(
          (ref) => [canonicalJson(ref), ref] as const,
        ),
      ).values(),
    ],
    sourceRevision: input.sourceRevision,
    condition:
      input.current.condition === "interrupted" &&
      input.current.settlement?.failureClass === "infrastructure_failure"
        ? input.current.condition
        : input.incoming.condition,
  }
  if (input.incoming.inputCommitRef) {
    projected = { ...projected, inputCommitRef: input.incoming.inputCommitRef }
  }
  if (input.incoming.historicalSkill) {
    projected = {
      ...projected,
      historicalSkill: input.incoming.historicalSkill,
    }
  }
  if (input.incoming.historicalExternalContext) {
    projected = {
      ...projected,
      historicalExternalContext: input.incoming.historicalExternalContext,
    }
  }
  return projected
}

function replaceAttempt(task: TaskRecord, attempt: TaskAttemptRef) {
  return task.attempts.map((item: TaskAttemptRef) =>
    item.execution.attemptRef.attemptId ===
    attempt.execution.attemptRef.attemptId
      ? attempt
      : item,
  )
}

const decodeTaskAttempt = Schema.decodeUnknownSync(TaskAttemptRefSchema)

function recordWithAttempt(
  task: TaskRecord,
  attempt: TaskAttemptRef,
  updatedAt: string,
): TaskRecord {
  const decoded = decodeTaskAttempt(attempt, { onExcessProperty: "error" })
  const owner = decoded.execution.attemptGrant.taskResourceRoot.owner
  const held = persistedTaskRecord(task)
  return owner.personId !== task.identity.personId ||
    owner.spaceId !== task.identity.spaceId ||
    decoded.taskId !== task.taskId ||
    decoded.execution.rootRef.taskId !== task.rootRef.taskId
    ? decodeTaskRecord({
        ...held,
        attempts: replaceAttempt(task, attempt),
        updatedAt,
      })
    : { ...held, attempts: replaceAttempt(task, decoded), updatedAt }
}

function shownRecordOf(task: TaskRecord): TaskRecord {
  return {
    ...task,
    attempts: task.attempts.map((attempt) => {
      if (attempt.waiting === undefined || attempt.settlement === null)
        return attempt
      const { waiting: _ended, ...shown } = attempt
      return shown
    }),
  }
}

function staleAttemptUpdateReason(input: {
  readonly task: TaskRecord
  readonly attempt: TaskAttemptRef
  readonly receivedSequence: number
}): string | null {
  if (input.receivedSequence <= input.attempt.sequence) {
    return `Dropped stale invocation update ${input.receivedSequence}; current sequence is ${input.attempt.sequence}.`
  }
  if (input.attempt.settlement?.lifecycle === "terminal") {
    return `Dropped invocation update after terminal outcome ${input.attempt.settlement.terminalOutcome?.kind ?? "unknown"}.`
  }
  return null
}

function completesSameSequenceOperationalProjection(input: {
  readonly attempt: TaskAttemptRef
  readonly sequence: number
  readonly settlement: AttemptSettlement
}) {
  return (
    input.attempt.sequence === input.sequence &&
    input.attempt.settlement == null &&
    input.settlement.lifecycle === "terminal"
  )
}

export const taskCommandServiceLayer = Layer.effectContext(
  Effect.gen(function* () {
    const commandConstructionCrypto = yield* Crypto.Crypto
    const contentStorageContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof storeJournalContent>>
      >()
    const sqlite = yield* SqliteGatewayDatabase
    const taskTenancy =
      sqliteTaskTenancyOwnerAtomicParticipantFactory.forTransaction(sqlite)
    const runtimePackSupply = yield* Effect.serviceOption(RuntimePackRepository)
    const repository = yield* OuterTaskRepository
    const conversations = yield* ConversationReader
    const conversation = yield* ConversationJournal
    const shortIds = yield* makeTaskShortIds
    const projectStoredTask = (task: TaskRecord) =>
      Effect.gen(function* () {
        const outputs = yield* listTaskViewOutputs({ database: sqlite, task })
        const goal = yield* makeTaskGoalProjection(sqlite)(task.goalRef).pipe(
          Effect.mapError(
            (cause) =>
              new TaskContentProjectionError({
                taskId: task.taskId,
                reason: String(cause),
                cause,
              }),
          ),
        )
        const spaceRef = decodeSpaceRef({ spaceId: task.identity.spaceId })
        const conversationContent = yield* conversations
          .taskContent({
            taskId: task.taskId,
            restored: restoredConversationOf(task.metadata),
            task,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new TaskContentProjectionError({
                  taskId: task.taskId,
                  reason: cause.message,
                  cause,
                }),
            ),
          )
        const { gates } = yield* startGatesOf({
          database: sqlite,
          task,
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
          open: true,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new TaskContentProjectionError({
                taskId: task.taskId,
                reason: String(cause),
                cause,
              }),
          ),
        )
        const name = yield* shortIds
          .nameOf({ task, spaceId: spaceRef.spaceId })
          .pipe(
            Effect.mapError(
              (cause) =>
                new TaskContentProjectionError({
                  taskId: task.taskId,
                  reason: cause.message,
                  cause,
                }),
            ),
          )
        const facts = { task, gates }
        const openChildren = mayBeFinishing(facts)
          ? yield* openHoldingChildren({
              database: sqlite,
              parentTaskId: task.taskId,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new TaskContentProjectionError({
                    taskId: task.taskId,
                    reason: String(cause),
                    cause,
                  }),
              ),
            )
          : []
        const heldUnder = yield* stoppedAncestorHolding({
          task,
          database: sqlite,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new TaskContentProjectionError({
                taskId: task.taskId,
                reason: String(cause),
                cause,
              }),
          ),
        )
        const merging = yield* mergingAtTurnEnd(
          task,
          directProgressReads(sqlite),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new TaskContentProjectionError({
                taskId: task.taskId,
                reason: String(cause),
                cause,
              }),
          ),
        )
        return yield* Effect.try({
          try: () =>
            projectTaskView({
              task,
              spaceRef,
              outputs,
              conversation: conversationContent,
              derived: derivedStatusForTask({
                ...facts,
                openChildren,
                merging,
                ...(heldUnder === undefined ? {} : { heldUnder }),
              }),
              shortId: name.shortId,
              ...goal,
            }),
          catch: (cause) =>
            cause instanceof TaskContentProjectionError
              ? cause
              : new TaskContentProjectionError({
                  taskId: task.taskId,
                  reason: `Task content projection failed: ${String(cause)}`,
                  cause,
                }),
        })
      })
    const journal = yield* Journal
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    const tellProgress = (attempt: TaskAttemptRef) =>
      Effect.gen(function* () {
        if (
          Option.isNone(pairings) ||
          (yield* pairings.value.listActivePairedComputers()).length === 0
        )
          return
        yield* commitAttemptProgressed({
          journal,
          place: yield* conversations.placeOfTask(attempt.taskId),
          taskId: attempt.taskId,
          attemptId: attempt.attemptId,
          ranIn: attempt.place,
          placeHost: attempt.placeHost,
          author: {
            kind: "runtime",
            personId:
              attempt.execution.attemptGrant.taskResourceRoot.owner.personId,
          },
        }).pipe(Effect.provideService(Crypto.Crypto, commandConstructionCrypto))
      })
    const progressNotTold = (
      attempt: TaskAttemptRef,
      cause: { message: string },
    ) =>
      Effect.logWarning(
        "Where a running Attempt is placed, and the turns it took, could not be told to the person's other computers; they learn them when it ends.",
        {
          taskId: attempt.taskId,
          attemptId: attempt.attemptId,
          cause: cause.message,
        },
      )
    const progressRecorded = (attempt: TaskAttemptRef) =>
      tellProgress(attempt).pipe(
        catchUnlessRunAgainOutside((cause) => progressNotTold(attempt, cause)),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: attempt.taskId,
              operation: "recordAttemptProgress",
              reason: cause.message,
              cause,
            }),
        ),
      )
    const lifecycleRefused = (taskId: string) => (cause: { message: string }) =>
      new TaskCommandPolicyError({
        taskId,
        operation: "recordTaskLifecycle",
        reason: cause.message,
        cause,
      })
    const resultDisclosure = (input: {
      readonly taskId: string
      readonly operation: string
    }) =>
      requireTaskSpace(input.taskId).pipe(
        Effect.flatMap((space) =>
          requireTaskDisclosure({
            taskId: input.taskId,
            targetSpaceId: space.spaceId,
            port: "result",
          }),
        ),
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.as(null),
        Effect.catchTag("TaskDisclosureRefused", (refusal) =>
          Effect.succeed(refusal),
        ),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: input.taskId,
              operation: input.operation,
              reason: cause.message,
              cause,
            }),
        ),
      )
    const promotionRefused = (input: {
      readonly taskId: string
      readonly actor: OwnerPrincipalRef
      readonly folders: typeof SpaceFolderRepository.Service
      readonly folderIds: ReadonlyArray<typeof SpaceFolderIdSchema.Type>
    }) =>
      Effect.gen(function* () {
        const spaceIds = new Set<string>()
        for (const folderId of input.folderIds)
          spaceIds.add(
            (yield* input.folders.getTaskRegisteredFolder(
              input.actor,
              input.taskId,
              folderId,
            )).spaceId,
          )
        for (const spaceId of spaceIds) {
          const refused = yield* requireTaskDisclosure({
            taskId: input.taskId,
            targetSpaceId: spaceId,
            port: "promotion",
          }).pipe(
            Effect.as(false),
            Effect.catchTag("TaskDisclosureRefused", () =>
              Effect.succeed(true),
            ),
          )
          if (refused) return true
        }
        return false
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: input.taskId,
              operation: "settleFolderWorkspaces",
              reason: cause.message,
              cause,
            }),
        ),
      )
    const withheldResult = (stored: TaskRecord, next: TaskRecord) =>
      Effect.gen(function* () {
        const settled =
          next.settlement?.lifecycle === "terminal" &&
          stored.settlement?.lifecycle !== "terminal"
            ? next.settlement
            : null
        const revision =
          next.currentRevision != null &&
          next.currentRevision.attemptId !== stored.currentRevision?.attemptId
            ? next.currentRevision
            : null
        if (settled === null && revision === null) return next
        const refusal = yield* resultDisclosure({
          taskId: next.taskId,
          operation: "recordTask",
        })
        if (refusal === null) return next
        const withheld = (settlement: TaskSettlement): TaskSettlement => {
          return {
            ...withoutProgramDiagnostics(settlement),
            terminalOutcome:
              settlement.terminalOutcome == null
                ? settlement.terminalOutcome
                : {
                    ...settlement.terminalOutcome,
                    kind: "failed",
                    summary: refusal.message,
                  },
          }
        }
        if (revision !== null)
          return decodeTaskRecord({
            ...next,
            currentRevision: {
              ...revision,
              outputId: null,
              settlement: withheld(revision.settlement),
            },
            currentOutputId: null,
          })
        return decodeTaskRecord({
          ...next,
          settlement: settled === null ? null : withheld(settled),
        })
      })
    const writeTaskState = (
      stored: TaskRecord,
      next: TaskRecord,
      attemptsChanged?: ReadonlyArray<string>,
    ) =>
      recordTaskState({
        database: sqlite,
        repository,
        journal,
        stored,
        next,
        place: conversations.placeOfTask(next.taskId),
        ...(attemptsChanged === undefined ? {} : { attemptsChanged }),
      }).pipe(
        Effect.provideService(Crypto.Crypto, commandConstructionCrypto),
        Effect.catchTags({
          JournalPersistenceError: (cause) =>
            Effect.fail(lifecycleRefused(next.taskId)(cause)),
          TaskLifecycleRefusal: (cause) =>
            Effect.fail(lifecycleRefused(next.taskId)(cause)),
          ConversationJournalError: (cause) =>
            Effect.fail(lifecycleRefused(next.taskId)(cause)),
          JournalCommitError: (cause) =>
            Effect.fail(lifecycleRefused(next.taskId)(cause)),
          JournalCommandConflict: (cause) =>
            Effect.fail(lifecycleRefused(next.taskId)(cause)),
          JournalRefusal: (cause) =>
            Effect.fail(lifecycleRefused(next.taskId)(cause)),
        }),
      )
    const recordTask = (
      candidate: TaskRecord,
      attemptsChanged?: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        const stored = yield* repository.getTask(candidate.taskId)
        if (Option.isNone(stored))
          return yield* Effect.fail(
            new TaskCommandMissingTaskError({
              taskId: candidate.taskId,
              operation: "recordTask",
            }),
          )
        return yield* writeTaskState(
          stored.value,
          yield* withheldResult(stored.value, persistedTaskRecord(candidate)),
          attemptsChanged,
        )
      })
    const upsertProjectedTask = (
      task: TaskRecord,
      attemptsChanged?: ReadonlyArray<string>,
    ) =>
      recordTask(task, attemptsChanged).pipe(Effect.flatMap(projectStoredTask))
    const birthRestoredTask = (
      restored: TaskRecord,
      goal: TaskGoalRevision,
      author: JournalAuthorInput,
    ) =>
      Effect.gen(function* () {
        const born = yield* birthTaskWithLifecycle({
          repository,
          journal,
          database: sqlite,
          place: yield* conversations.placeOfRoot(restored.rootRef.taskId),
          task: persistedTaskRecord(restored),
          goal,
          author,
        }).pipe(Effect.provideService(Crypto.Crypto, commandConstructionCrypto))
        return yield* projectStoredTask(born)
      }).pipe(
        Effect.catchTags({
          TaskLifecycleRefusal: (cause) =>
            Effect.fail(lifecycleRefused(restored.taskId)(cause)),
          ConversationJournalError: (cause) =>
            Effect.fail(lifecycleRefused(restored.taskId)(cause)),
          JournalCommitError: (cause) =>
            Effect.fail(lifecycleRefused(restored.taskId)(cause)),
          JournalCommandConflict: (cause) =>
            Effect.fail(lifecycleRefused(restored.taskId)(cause)),
          JournalRefusal: (cause) =>
            Effect.fail(lifecycleRefused(restored.taskId)(cause)),
          JournalPersistenceError: (cause) =>
            Effect.fail(lifecycleRefused(restored.taskId)(cause)),
        }),
      )
    const taskCommandPermits = makeKeyedPermits()
    const claimWhereWorkBegins = (taskId: string) =>
      Effect.gen(function* () {
        const holders = yield* Effect.serviceOption(TaskHolders)
        if (Option.isNone(holders) || holders.value.holdsHere(taskId)) return
        const place = yield* conversations.placeOfTask(taskId)
        yield* holders.value.claim({
          owner: place.owner,
          taskId,
          atOnce: true,
        })
      }).pipe(Effect.ignore)
    const withTaskCommand = <A, E, R>(
      taskId: string | undefined,
      effect: Effect.Effect<A, E, R>,
    ) =>
      taskId === undefined
        ? effect
        : Effect.gen(function* () {
            const heldTaskIds = yield* TaskCommandLeaseContext
            if (heldTaskIds.has(taskId)) return yield* effect
            const transaction = yield* SqliteTransactionContext
            const leased = effect.pipe(
              Effect.provideService(
                TaskCommandLeaseContext,
                new Set([...heldTaskIds, taskId]),
              ),
            )
            if (Option.isNone(transaction))
              return yield* taskCommandPermits.withPermit(
                taskId,
                claimWhereWorkBegins(taskId).pipe(
                  Effect.provideService(
                    TaskCommandLeaseContext,
                    new Set([...heldTaskIds, taskId]),
                  ),
                  Effect.andThen(leased),
                  Effect.provideService(LeadWaitForbidden, true),
                ),
              )
            const joined = yield* taskCommandPermits.withPermitIfAvailable(
              taskId,
              leased,
            )
            if (Option.isSome(joined)) return joined.value
            return yield* Effect.die(
              new TaskCommandLeaseLockOrderDefect({
                taskId,
                databasePath: transaction.value.databasePath,
                message:
                  "A SQLite root transaction cannot wait for a Task lease; take its Task leases before the database.",
              }),
            )
          })
    const withTaskPermitOnly = <A, E, R>(
      taskId: string,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.gen(function* () {
        const heldTaskIds = yield* TaskCommandLeaseContext
        if (heldTaskIds.has(taskId)) return yield* effect
        const leased = effect.pipe(
          Effect.provideService(
            TaskCommandLeaseContext,
            new Set([...heldTaskIds, taskId]),
          ),
        )
        if (Option.isSome(yield* SqliteTransactionContext)) {
          const joined = yield* taskCommandPermits.withPermitIfAvailable(
            taskId,
            leased,
          )
          return Option.isSome(joined) ? joined.value : yield* effect
        }
        return yield* taskCommandPermits.withPermit(taskId, leased)
      })
    const withTaskCommands = <A, E, R>(
      taskIds: ReadonlyArray<string>,
      effect: Effect.Effect<A, E, R>,
    ) =>
      canonicalTaskLeaseSet(taskIds).pipe(
        Effect.orDie,
        Effect.flatMap((canonicalTaskIds) =>
          canonicalTaskIds.reduceRight(
            (guarded, taskId) => withTaskCommand(taskId, guarded),
            effect,
          ),
        ),
      )

    const withTaskLeaseTransaction = <A, E, R>(
      taskIds: ReadonlyArray<string>,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.gen(function* () {
        const transaction = yield* SqliteTransactionContext
        if (Option.isSome(transaction) && Option.isSome(runtimePackSupply))
          yield* runtimePackSupply.value.withSupplyMutation(Effect.void)
        return yield* withTaskCommands(
          taskIds,
          Effect.scoped(
            Option.isSome(runtimePackSupply)
              ? withSqliteTransaction(
                  effect,
                  sqlite,
                  runtimePackSupply.value.withSupplyMutation,
                )
              : withSqliteTransaction(effect, sqlite),
          ),
        )
      })

    const commandCommit = <A, E, R>(
      taskIds: ReadonlyArray<string>,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.flatMap(SqliteTransactionContext, (transaction) =>
        Option.isSome(transaction)
          ? canonicalTaskLeaseSet(taskIds).pipe(
              Effect.orDie,
              Effect.flatMap((canonicalTaskIds) =>
                canonicalTaskIds.reduceRight(
                  (guarded, taskId) => withTaskPermitOnly(taskId, guarded),
                  effect,
                ),
              ),
            )
          : withTaskLeaseTransaction(taskIds, effect),
      )

    const retirePrivateStateWhenTerminal = (task: TaskRecord) =>
      task.settlement?.lifecycle === "terminal"
        ? Effect.serviceOption(SpaceFolderRuntimeService).pipe(
            Effect.flatMap((runtime) =>
              Option.isSome(runtime)
                ? afterSqliteTransactionCommit(
                    runtime.value.sweepTaskFolder(task.taskId),
                    sqlite,
                    `task-folder-swept:${task.taskId}`,
                  )
                : Effect.void,
            ),
          )
        : Effect.void

    const SETTLE_SEAL_WITHIN = Duration.seconds(45)

    const sealedBeforeSettling = (
      taskId: string,
      succeeded: boolean,
      which: "all" | "unsealed",
      within?: Duration.Input,
    ) =>
      Effect.gen(function* () {
        if (
          !succeeded ||
          Option.isSome(yield* SqliteTransactionContext) ||
          (yield* SettlementGathered) !== null
        )
          return null
        const task = yield* repository.getTask(taskId)
        if (
          Option.isNone(task) ||
          task.value.settlement?.lifecycle === "terminal"
        )
          return null
        const sealing = sealCopies(task.value, { which })
        if (within === undefined) return yield* sealing
        const gathered = yield* sealing.pipe(Effect.timeoutOption(within))
        if (Option.isSome(gathered)) return gathered.value
        yield* Effect.logWarning(
          "Sealing a Task's edit copies before settling timed out.",
          { taskId, waitedMs: Duration.toMillis(within) },
        )
        return yield* Effect.fail(
          new TaskCommandPolicyError({
            taskId,
            operation: "sealEditCopies",
            reason:
              "busy: Sealing this Task's edit copies took too long, so it was not settled. Try again in a moment.",
          }),
        )
      })

    const getRequiredStoredTask = (taskId: string) =>
      Effect.gen(function* () {
        const maybeTask = yield* repository.getTask(taskId)
        if (Option.isSome(maybeTask)) return maybeTask.value
        return yield* Effect.fail(
          new TaskCommandMissingTaskError({
            taskId,
            operation: "getRequiredTask",
          }),
        )
      })
    const getRequiredTask = (taskId: string) =>
      getRequiredStoredTask(taskId).pipe(Effect.flatMap(projectStoredTask))

    const unreadKeepsOpen = (
      task: TaskRecord,
      turns: TaskView["content"]["turns"],
    ) =>
      Effect.gen(function* () {
        const relevant = (yield* queuedInputsOf(task.taskId)).filter(
          (entry) => entry.kind === "turn" || entry.kind === "event",
        )
        if (relevant.length === 0) return false
        if (
          latestOwnAttempt(task)?.settlement?.terminalOutcome?.kind !==
          "succeeded"
        )
          return true
        if (!(yield* askedToSettle(task)))
          return (
            !(yield* endsItself(task)) ||
            relevant.some((entry) => entry.kind === "turn")
          )
        const authoritative = filterAuthoritativeQueuedInputs(relevant, turns)
        if (authoritative.length === 0) return false
        return (
          !(yield* endsItself(task)) ||
          authoritative.some((entry) => entry.kind === "turn")
        )
      }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))

    const unreadOf = (
      task: TaskRecord,
      resultsPending: boolean,
      turns: TaskView["content"]["turns"],
    ) =>
      Effect.gen(function* () {
        if (!resultsPending && !(yield* unreadKeepsOpen(task, turns)))
          return "none" satisfies UnreadInputs
        const latest = latestOwnAttempt(task)
        const outcome = latest?.settlement?.terminalOutcome?.kind
        return (outcome === "succeeded" || outcome === "failed") &&
          (yield* keepsOpenWhenSettled({ task, outcome, attempt: latest }))
          ? ("follow-revision" satisfies UnreadInputs)
          : ("keep-open" satisfies UnreadInputs)
      })

    const decideProgressOf = (
      record: TaskRecord,
      turns: TaskView["content"]["turns"],
    ) =>
      Effect.gen(function* () {
        const { gates, upstream, closed } = yield* startGatesOf({
          database: sqlite,
          task: record,
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
          open: true,
        })
        return decideTaskProgress({
          task: record,
          upstream,
          gates,
          closedGates: closed,
          turns,
          unread: yield* unreadOf(
            record,
            pendingResults(gates).length > 0,
            turns,
          ),
        })
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: record.taskId,
              operation: "decideTaskProgress",
              reason: String(cause),
              cause,
            }),
        ),
      )
    const decideProgress = (task: TaskView) =>
      decideProgressOf(persistedTaskRecord(task), task.content.turns)

    const settlementForDecision = (input: {
      readonly task: TaskRecord
      readonly decision: Extract<TaskProgressDecision, { kind: "settle" }>
      readonly recordedAt: string
      readonly canceledBy?: string
      readonly resourceUsage: ResourceUsage
    }): TaskSettlement => {
      const attemptSettlement = input.decision.attempt?.settlement
      return Object.assign(
        {
          lifecycle: "terminal" as const,
          terminalOutcome: {
            kind: input.decision.outcome,
            summary: input.decision.summary,
            ...(input.decision.refusalCode === undefined
              ? {}
              : { refusalCode: input.decision.refusalCode }),
            recordedAt: input.recordedAt,
            evidenceRefs: input.decision.evidenceRefs,
          },
          continuation: null,
          resourceUsage: input.resourceUsage,
          evidenceRefs: input.decision.evidenceRefs,
          sequence:
            (input.task.settlement?.sequence ??
              input.task.currentRevision?.settlement.sequence ??
              0) + 1,
          recordedAt: input.recordedAt,
        },
        input.canceledBy === undefined
          ? {}
          : { canceledBy: { commandKey: input.canceledBy } },
        input.task.external === undefined
          ? {}
          : {
              externalResult: {
                kind: "request" as const,
                outcome: "no_longer_needed" as const,
                bodyRef: null,
              },
            },
        input.decision.outcome !== "succeeded" &&
          (attemptSettlement?.diagnostics ?? []).length > 0
          ? { diagnostics: attemptSettlement?.diagnostics }
          : {},
        attemptSettlement?.executorClass
          ? { executorClass: attemptSettlement.executorClass }
          : {},
        input.decision.outcome === "failed" && attemptSettlement?.failureClass
          ? { failureClass: attemptSettlement.failureClass }
          : {},
      )
    }

    const cancelingCommandKey = (taskId: string) =>
      sqlite.db
        .select({ commandKey: outerTaskCancellationIntents.commandKey })
        .from(outerTaskCancellationIntents)
        .where(eq(outerTaskCancellationIntents.taskId, taskId))
        .orderBy(
          asc(outerTaskCancellationIntents.requestedAt),
          asc(outerTaskCancellationIntents.commandKey),
        )
        .limit(1)
        .pipe(
          Effect.map((rows) => rows[0]?.commandKey),
          Effect.mapError(
            () =>
              new TaskCommandPolicyError({
                taskId,
                operation: "settleTask",
                reason:
                  "The command canceling the Task could not be read for its settlement.",
              }),
          ),
        )

    const withheldCopiesOf = (input: {
      readonly taskId: string
      readonly actor: OwnerPrincipalRef
    }) =>
      Effect.gen(function* () {
        const folders = yield* Effect.serviceOption(SpaceFolderRepository)
        if (Option.isNone(folders)) return []
        const held = (yield* liveUsesOf(input.taskId)).filter(
          (copy) => copy.scope !== "attempt" && copy.sealedVersionId === null,
        )
        const withheld = yield* Effect.filter(held, (copy) =>
          promotionRefused({
            taskId: input.taskId,
            actor: input.actor,
            folders: folders.value,
            folderIds: [
              Schema.decodeUnknownSync(SpaceFolderIdSchema)(copy.folderId),
            ],
          }),
        )
        return withheld.map((copy) => copy.copyId)
      }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))

    const sealCopies = (
      task: TaskRecord,
      input: {
        readonly which: "all" | "unsealed"
      },
    ) =>
      Effect.gen(function* () {
        const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
        if (Option.isNone(folders)) return noSettlementGathered
        const owner = yield* taskTenancy.get({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: task.rootRef,
        })
        if (owner === null) return noSettlementGathered
        const withheld = yield* withheldCopiesOf({
          taskId: task.taskId,
          actor: owner.ownerPrincipal,
        })
        const onDisk = yield* folders.value.sealTaskCopies(
          owner.ownerPrincipal,
          {
            taskId: task.taskId,
            title: task.title ?? `Sealed for ${task.taskId}`,
            which: input.which,
            withheld,
          },
        )
        const started = yield* copiesStartedElsewhere(task.taskId).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        const dropped =
          (yield* folders.value.taskViewsAreCopies(task.taskId)) &&
          !(yield* folders.value.taskCopiesHeld(task.taskId))
            ? onDisk.flatMap((copy) =>
                copy.sealedVersionId === null && !started.has(copy.copyId)
                  ? [copy.copyId]
                  : [],
              )
            : []
        const copies = onDisk.filter((copy) => !dropped.includes(copy.copyId))
        const gathered: GatheredSettlement = {
          copies,
          withheld,
          dropped,
          changed: copies.some((copy) => copy.sealedVersionId !== null),
          waitsOnRulesChange: new Map(),
        }
        return gathered
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: task.taskId,
              operation: "sealEditCopies",
              reason: cause.message,
              cause,
            }),
        ),
      )

    const publishSealedDiffs = (input: {
      readonly task: TaskRecord
      readonly copies: ReadonlyArray<SealedTaskCopy>
    }) =>
      Effect.gen(function* () {
        const sealed = input.copies.flatMap((copy) =>
          copy.sealedVersionId === null ||
          (copy.changeSet === null && copy.readChangeSet === undefined)
            ? []
            : [copy],
        )
        if (sealed.length === 0) return
        const settledAt = new Date().toISOString()
        yield* afterSqliteTransactionCommit(
          Effect.gen(function* () {
            const eventBus = yield* Effect.serviceOption(GatewayEventBus)
            if (Option.isNone(eventBus)) return
            yield* Effect.forEach(
              sealed,
              (copy) =>
                Effect.gen(function* () {
                  const changeSet =
                    copy.readChangeSet === undefined
                      ? copy.changeSet
                      : yield* copy.readChangeSet
                  yield* (
                    eventBus.value.publishTransient ?? eventBus.value.publish
                  )(
                    createRuntimeEvent({
                      eventId: `folder-settled-diff:${input.task.taskId}:${copy.folderId}:${copy.sealedVersionId}`,
                      occurredAt: settledAt,
                      type: "folder.diff.settled",
                      personId: input.task.identity.personId,
                      source: "outer.folder-settlement",
                      requestId: `folder-settlement:${input.task.taskId}`,
                      spaceId: input.task.identity.spaceId,
                      properties: {
                        frame: Schema.decodeUnknownSync(
                          FolderSettledDiffFrameSchema,
                        )({
                          schemaVersion: FOLDER_SETTLED_DIFF_SCHEMA_VERSION,
                          state: "settled",
                          taskRef: {
                            kind: "task",
                            taskId: input.task.taskId,
                          },
                          folderId: copy.folderId,
                          settlementReceiptId: `receipt:sealed:${copy.copyId}`,
                          changeSet,
                          settledAt,
                        }),
                      },
                    }),
                  )
                }),
              { concurrency: "unbounded", discard: true },
            )
          }).pipe(Effect.ignore),
          sqlite,
          `folder-sealed-diff:${input.task.taskId}:${sealed.map((copy) => copy.sealedVersionId).join(",")}`,
        )
      })

    const commitSeals = (task: TaskRecord) =>
      Effect.gen(function* () {
        const gathered = yield* SettlementGathered
        const dropped = gathered?.dropped ?? []
        if (
          gathered === null ||
          (gathered.copies.length === 0 &&
            gathered.withheld.length === 0 &&
            dropped.length === 0)
        )
          return
        const at = new Date().toISOString()
        yield* Effect.forEach(
          gathered.copies,
          (copy) =>
            recordSealed({
              copyId: copy.copyId,
              sealedVersionId: copy.sealedVersionId,
              at,
            }),
          { discard: true },
        )
        yield* retireCopies({
          where: {
            kind: "copies",
            copyIds: [...gathered.withheld, ...dropped],
          },
          at,
        })
        if (dropped.length > 0) {
          const runtime = yield* Effect.serviceOption(SpaceFolderRuntimeService)
          if (Option.isSome(runtime))
            yield* afterSqliteTransactionCommit(
              runtime.value.sweepRetiredCopies,
              sqlite,
              `unchanged-copies-dropped:${task.taskId}:${dropped.join(",")}`,
            )
        }
        yield* publishSealedDiffs({ task, copies: gathered.copies })
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: task.taskId,
              operation: "recordSealedCopies",
              reason: cause.message,
              cause,
            }),
        ),
      )

    const retireTaskCopiesAndValues = (taskId: string) =>
      Effect.gen(function* () {
        const at = new Date().toISOString()
        yield* retireCopies({ where: { kind: "task", taskId }, at })
        yield* dropTaskBranches(taskId)
        yield* sqlite.db
          .delete(executionStoredValues)
          .where(eq(executionStoredValues.taskId, taskId))
          .run()
        yield* dropTurnEndRequests(taskId)
        yield* dropTaskMerges(taskId)
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId,
              operation: "retireTaskCopiesAndValues",
              reason: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        ),
      )

    const doneDecision = (
      task: TaskRecord,
      reason: string,
    ): Types.Mutable<Extract<TaskProgressDecision, { kind: "settle" }>> => {
      const outcome = task.currentRevision?.settlement.terminalOutcome
      return {
        kind: "settle",
        outcome: "succeeded",
        summary: outcome?.summary ?? reason,
        evidenceRefs: [...(outcome?.evidenceRefs ?? [])],
      }
    }

    const endsDone = (task: TaskRecord, ignoreOwnSettle = false) =>
      Effect.gen(function* () {
        if (task.standing === true || task.external !== undefined) return false
        const latest = latestOwnAttempt(task)
        if (latest === undefined) return false
        if ((yield* waitingMergesOf(task.taskId)).length > 0) return true
        const request = ignoreOwnSettle
          ? undefined
          : yield* turnEndRequestOf(latest.attemptId)
        if (
          task.executor?.kind === "program" ||
          request?.settle === true ||
          (yield* settleRequestOf(task.taskId)) !== null
        )
          return false
        return yield* waitsOnItsDecider(task)
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: task.taskId,
              operation: "endsDone",
              reason: cause.message,
              cause,
            }),
        ),
      )

    const askedToSettle = (task: TaskRecord, ignoreOwnSettle = false) =>
      Effect.gen(function* () {
        if (task.standing === true && task.declaration !== undefined)
          return false
        const latest = latestOwnAttempt(task)
        if (latest === undefined) return false
        const request = ignoreOwnSettle
          ? undefined
          : yield* turnEndRequestOf(latest.attemptId)
        return (
          request?.settle === true ||
          (yield* settleRequestOf(task.taskId)) !== null
        )
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: task.taskId,
              operation: "askedToSettle",
              reason: cause.message,
            }),
        ),
      )

    const endsItself = (task: TaskRecord, ignoreOwnSettle = false) =>
      Effect.gen(function* () {
        if (
          ignoreOwnSettle ||
          task.standing !== true ||
          task.declaration !== undefined
        )
          return false
        const latest = latestOwnAttempt(task)
        if (latest === undefined) return false
        const request = yield* turnEndRequestOf(latest.attemptId)
        return (
          request?.settle === true &&
          (yield* waitingMergesOf(task.taskId)).length === 0
        )
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: task.taskId,
              operation: "endsItself",
              reason: cause.message,
            }),
        ),
      )

    const personEndsStanding = (task: TaskRecord) =>
      Effect.gen(function* () {
        if (task.standing !== true) return false
        const request = yield* settleRequestOf(task.taskId)
        return (
          request?.endsStanding === true &&
          (yield* waitingMergesOf(task.taskId)).length === 0
        )
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId: task.taskId,
              operation: "personEndsStanding",
              reason: cause.message,
              cause,
            }),
        ),
      )

    const keepsOpenWhenSettled = (input: {
      readonly task: TaskRecord
      readonly outcome: Extract<
        TaskProgressDecision,
        { kind: "settle" }
      >["outcome"]
      readonly attempt: TaskAttemptRef | undefined
      readonly final?: boolean | undefined
      readonly endsStanding?: true | undefined
      readonly tellsCreator?: true | undefined
      readonly asksStillOpen?: true | undefined
    }) =>
      Effect.gen(function* () {
        if (
          input.outcome === "canceled" ||
          input.endsStanding === true ||
          (input.attempt ?? input.task.attempts.at(-1)) === undefined
        )
          return false
        const ignoreOwnSettle = input.asksStillOpen === true
        if (input.outcome === "succeeded") {
          if ((yield* SettlementGathered)?.unmerged?.next === "keep")
            return true
          if (
            (yield* endsItself(input.task, ignoreOwnSettle)) ||
            (yield* personEndsStanding(input.task))
          )
            return false
        }
        if (input.tellsCreator === true && input.outcome === "succeeded")
          return true
        return (
          input.task.standing === true ||
          (input.final !== true &&
            input.outcome === "succeeded" &&
            input.attempt !== undefined &&
            (yield* endsDone(input.task, ignoreOwnSettle)))
        )
      })

    const leftBehindAtSettling = (task: TaskRecord) =>
      Effect.gen(function* () {
        const none = { said: "", release: Effect.void }
        const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
        if (Option.isNone(folders)) return none
        const found = yield* folders.value.leftBehindOfTask(task.taskId)
        if (found.length === 0) return none
        const computer = yield* computerName
        const told = yield* Effect.forEach(found, (each) =>
          each.news.told.pipe(
            Effect.map(({ claimed, release }) => ({
              release,
              said:
                claimed.length === 0
                  ? ""
                  : leftBehindSaid({
                      computer,
                      folder:
                        task.folderBindings.bindings.find(
                          (binding) => binding.folderId === each.folderId,
                        )?.folderName ?? each.folderId,
                      leftBehind: claimed,
                    }),
            })),
          ),
        )
        return {
          said: told
            .map((each) => each.said)
            .filter((line) => line.length > 0)
            .join(" "),
          release: Effect.forEach(told, (each) => each.release, {
            discard: true,
          }),
        }
      })

    const settlementBlockers = (taskId: string) =>
      Effect.all([
        taskHasJobs(taskId).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        ),
        blockingHandlesOfTask(sqlite, taskId),
      ]).pipe(
        Effect.map(([jobs, handles]) => ({ jobs, handles })),
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId,
              operation: "settleTask",
              reason: cause.message,
              cause,
            }),
        ),
      )

    const hasRunningJobs = (taskId: string) =>
      settlementBlockers(taskId).pipe(
        Effect.map(({ jobs, handles }) => jobs || handles.length > 0),
      )

    const hasRunningCommands = (taskId: string) =>
      hasRunningCommandChildren({
        database: sqlite,
        parentTaskId: taskId,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TaskCommandPolicyError({
              taskId,
              operation: "hasRunningCommandChildren",
              reason: cause.message,
              cause,
            }),
        ),
      )

    const settlementBlockedReason = (
      blockers: Effect.Success<ReturnType<typeof settlementBlockers>>,
    ) => {
      const hasJobProcess =
        blockers.jobs ||
        blockers.handles.some(
          (row) => row.handle.serverId === OUTER_JOB_HANDLE_SERVER_ID,
        )
      const otherHandles = blockers.handles.filter(
        (row) => row.handle.serverId !== OUTER_JOB_HANDLE_SERVER_ID,
      )
      if (hasJobProcess && otherHandles.length === 0)
        return "processes_running: You still have a process Outer started running, so you did not settle. Wait for it to finish or stop it with the tool that started it. Then settle again."
      if (otherHandles.length > 0 && !hasJobProcess) {
        const named = otherHandles
          .map((row) =>
            row.handle.label === null
              ? `${row.handle.kind} handle ${row.handle.handleId}`
              : `${row.handle.kind} handle ${row.handle.handleId} (${row.handle.label})`,
          )
          .join(", ")
        return `processes_running: You still have an active handle that blocks settlement (${named}), so you did not settle. Wait for it to finish or close it with the tool that started it. Then settle again.`
      }
      return "processes_running: You still have a process or handle Outer started active, so you did not settle. Wait for it to finish or stop or close it with the tool that started it. Then settle again."
    }

    const settledTelling = (
      input: {
        readonly decision: Extract<TaskProgressDecision, { kind: "settle" }>
        readonly metadata?: TaskRecordMetadata
        readonly recordedAt: string
        readonly task: TaskRecord
        readonly final?: boolean
        readonly endsStanding?: true
        readonly canceledBy?: string
        readonly tellsCreator?: true
      },
      leftBehind: {
        readonly said: string
        readonly release: Effect.Effect<void>
      },
    ) =>
      Effect.gen(function* () {
        if (Option.isSome(yield* SqliteTransactionContext))
          yield* afterSqliteTransactionRollback(
            leftBehind.release,
            sqlite,
            `left-behind-released:${input.task.taskId}`,
          )
        const decision =
          leftBehind.said === ""
            ? input.decision
            : {
                ...input.decision,
                summary: `${input.decision.summary}\n\n${leftBehind.said}`,
              }
        const staysOpen = yield* keepsOpenWhenSettled({
          task: input.task,
          outcome: input.decision.outcome,
          attempt: input.decision.attempt,
          final: input.final,
          endsStanding: input.endsStanding,
          tellsCreator: input.tellsCreator,
          asksStillOpen: input.decision.asksStillOpen,
        })
        if (decision.outcome === "succeeded" && !staysOpen) {
          const blockers = yield* settlementBlockers(input.task.taskId)
          if (blockers.jobs || blockers.handles.length > 0) {
            return yield* new TaskCommandPolicyError({
              taskId: input.task.taskId,
              operation: "settleTask",
              reason: settlementBlockedReason(blockers),
            })
          }
        }
        const canceledBy =
          input.decision.outcome === "canceled"
            ? (input.canceledBy ??
              (yield* cancelingCommandKey(input.task.taskId)))
            : undefined
        const landed = (yield* getRequiredStoredTask(input.task.taskId)).landing
        const hasActiveFolderBindings = input.task.folderBindings.bindings.some(
          (binding) => binding.status === "active",
        )
        yield* commitSeals(input.task)
        const releaseWriting = (rows: boolean) =>
          Effect.serviceOption(SpaceFolderRepository).pipe(
            Effect.flatMap((folders) =>
              Option.isNone(folders)
                ? Effect.void
                : folders.value
                    .releaseSettledFolders(input.task.taskId)
                    .pipe(
                      Effect.andThen(
                        rows
                          ? folders.value.releaseTaskBindingRows(
                              input.task.taskId,
                            )
                          : Effect.void,
                      ),
                    ),
            ),
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: input.task.taskId,
                  operation: "settleFolderWorkspaces",
                  reason: cause.message,
                  cause,
                }),
            ),
          )
        const withReleasedBindings = (settledTask: TaskRecord) =>
          decodeTaskRecordRevision(input.task, {
            ...persistedTaskRecord(input.task),
            ...(settledTask.landing === undefined
              ? {}
              : {
                  landing: mergeLandingNotes(
                    input.task.landing,
                    settledTask.landing,
                  ),
                }),
            folderBindings: {
              ...input.task.folderBindings,
              revision: input.task.folderBindings.revision + 1,
              bindings: input.task.folderBindings.bindings.map((binding) =>
                binding.status === "active"
                  ? { ...binding, status: "released" as const }
                  : binding,
              ),
              primaryFolderId: null,
            },
          })
        const revisedAttemptId =
          input.decision.attempt?.attemptId ??
          input.task.attempts.at(-1)?.attemptId
        const decided = settlementForDecision({
          ...input,
          decision,
          ...(canceledBy === undefined ? {} : { canceledBy }),
          resourceUsage:
            staysOpen && revisedAttemptId !== undefined
              ? revisionResourceUsage(input.task, revisedAttemptId)
              : aggregateResourceUsage(input.task),
        })
        const settlement: TaskSettlement =
          landed === undefined || landed.length === 0
            ? decided
            : { ...decided, landing: landed }
        const keepsBindings = staysOpen
        let taskForProjection: TaskRecord = input.task
        if (hasActiveFolderBindings) {
          yield* releaseWriting(!keepsBindings)
          taskForProjection = keepsBindings
            ? yield* getRequiredStoredTask(input.task.taskId)
            : withReleasedBindings(
                yield* getRequiredStoredTask(input.task.taskId),
              )
        }
        if (!staysOpen) yield* retireTaskCopiesAndValues(input.task.taskId)
        const completedOutput = staysOpen
          ? (yield* listTaskViewOutputs({
              database: sqlite,
              task: taskForProjection,
            }))
              .map((listed) => listed.output)
              .filter(
                (output) =>
                  output.attemptId ===
                  input.decision.attempt?.execution.attemptRef.attemptId,
              )
              .toSorted((left, right) =>
                left.recordedAt.localeCompare(right.recordedAt),
              )
              .at(-1)
          : undefined
        const completedRevision =
          staysOpen && revisedAttemptId !== undefined
            ? {
                attemptId: revisedAttemptId,
                goalRef: input.task.goalRef,
                outputId: completedOutput?.outputId ?? null,
                settlement,
              }
            : undefined
        const updated = yield* upsertProjectedTask(
          decodeTaskRecordRevision(taskForProjection, {
            ...persistedTaskRecord(taskForProjection),
            settlement: completedRevision === undefined ? settlement : null,
            ...(completedRevision === undefined
              ? {}
              : {
                  currentRevision: completedRevision,
                  currentOutputId: completedRevision.outputId,
                }),
            updatedAt: input.recordedAt,
          }),
        )
        const supersededEntryRef =
          input.task.currentRevision?.settlement.entryRef
        if (completedRevision !== undefined && supersededEntryRef !== undefined)
          yield* releaseRevisionContent({
            database: sqlite,
            released: [
              { taskId: updated.taskId, settlementRef: supersededEntryRef },
            ],
          })
        yield* retirePrivateStateWhenTerminal(updated)
        return updated
      })

    const settleTaskWithDecision = (input: {
      readonly decision: Extract<TaskProgressDecision, { kind: "settle" }>
      readonly metadata?: TaskRecordMetadata
      readonly recordedAt: string
      readonly task: TaskRecord
      readonly final?: boolean
      readonly endsStanding?: true
      readonly canceledBy?: string
      readonly tellsCreator?: true
    }) =>
      leftBehindAtSettling(input.task).pipe(
        Effect.flatMap((leftBehind) =>
          settledTelling(input, leftBehind).pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit) ? Effect.void : leftBehind.release,
            ),
          ),
        ),
      )

    const askRulesChange = (
      task: TaskRecord,
      sealed: ReadonlyArray<SealedTaskCopy>,
    ) =>
      Effect.gen(function* () {
        if (
          !task.folderBindings.bindings.some(
            (binding) => binding.status === "active",
          )
        )
          return { waits: false, refused: undefined }
        const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
        if (Option.isNone(folders)) return { waits: false, refused: undefined }
        return yield* folders.value
          .askBeforeSettlement(task.taskId, sealed)
          .pipe(
            Effect.map((waits) => ({ waits, refused: undefined })),
            Effect.catchIf(
              (cause) => cause.refused === true,
              (cause) =>
                Effect.succeed({ waits: false, refused: cause.message }),
            ),
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: task.taskId,
                  operation: "askRulesChange",
                  reason: cause.message,
                  cause,
                }),
            ),
          )
      })

    const waitsOnRulesChange = (
      task: TaskRecord,
      sealed: ReadonlyArray<SealedTaskCopy>,
    ) => askRulesChange(task, sealed).pipe(Effect.map(({ waits }) => waits))

    const advance = (input: {
      readonly task: TaskView
      readonly recordedAt?: string
      readonly metadata?: TaskRecordMetadata
    }) =>
      Effect.gen(function* () {
        let decision = yield* decideProgress(input.task)
        const answered = (yield* SettlementGathered)?.waitsOnRulesChange.get(
          input.task.taskId,
        )
        if (
          decision.kind === "settle" &&
          decision.outcome === "succeeded" &&
          (answered ??
            (yield* waitsOnRulesChange(
              input.task,
              (yield* SettlementGathered)?.copies ?? [],
            )))
        )
          return {
            task: yield* getRequiredTask(input.task.taskId),
            decision: { kind: "open" } as const,
          }
        if (decision.kind !== "settle") return { task: input.task, decision }
        const ignoreOwnSettle = decision.asksStillOpen === true
        const asksAboveOnOpenQuestion =
          decision.asksStillOpen === true &&
          (yield* endsDone(persistedTaskRecord(input.task), ignoreOwnSettle)) &&
          decision.attempt !== undefined &&
          (yield* attemptAsksPersonQuestion({
            database: sqlite,
            taskId: input.task.taskId,
            attemptId: decision.attempt.attemptId,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: input.task.taskId,
                  operation: "attemptAsksPersonQuestion",
                  reason: cause.message,
                  cause,
                }),
            ),
          ))
        const decidedAbove =
          decision.asksStillOpen === true &&
          (asksAboveOnOpenQuestion ||
            (yield* askedToSettle(
              persistedTaskRecord(input.task),
              ignoreOwnSettle,
            )))
        const tellsCreator =
          decision.asksStillOpen === true &&
          !decidedAbove &&
          decision.attempt !== undefined &&
          (yield* asksItsCreatorToDecide({
            database: sqlite,
            task: input.task,
            attemptId: decision.attempt.attemptId,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: input.task.taskId,
                  operation: "asksItsCreatorToDecide",
                  reason: cause.message,
                  cause,
                }),
            ),
          ))
        if (decision.asksStillOpen === true && !decidedAbove && !tellsCreator)
          return { task: input.task, decision: { kind: "open" } as const }
        const final =
          decision.attempt !== undefined &&
          callEndedIn({
            turns: input.task.content.turns,
            attemptId: decision.attempt.execution.attemptRef.attemptId,
          }) !== undefined
        const staysOpen = yield* keepsOpenWhenSettled({
          task: persistedTaskRecord(input.task),
          outcome: decision.outcome,
          attempt: decision.attempt,
          final,
          ...(tellsCreator ? { tellsCreator: true as const } : {}),
          asksStillOpen: decision.asksStillOpen,
        })
        if (
          decision.outcome === "succeeded" &&
          !staysOpen &&
          ((yield* hasRunningJobs(input.task.taskId)) ||
            (!final && (yield* hasRunningCommands(input.task.taskId))))
        )
          return { task: input.task, decision: { kind: "open" } as const }
        if (decision.asksStillOpen === true && decision.attempt !== undefined) {
          const attempt = decision.attempt
          const ended = yield* turnEndRequestOf(attempt.attemptId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: input.task.taskId,
                  operation: "readTurnEndReply",
                  reason: cause.message,
                  cause,
                }),
            ),
          )
          decision = {
            ...decision,
            summary:
              ended?.reply ?? attemptResultText({ task: input.task, attempt }),
          }
        }
        const refused = (yield* SettlementGathered)?.rulesRefused
        if (
          refused !== undefined &&
          !refused.tell &&
          decision.outcome === "succeeded"
        )
          decision = {
            ...decision,
            summary: `${decision.summary}\n\n${rulesNotAppliedText(refused.reason)}`,
          }
        const open = (yield* openHoldingChildren({
          database: sqlite,
          parentTaskId: input.task.taskId,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new TaskCommandPolicyError({
                taskId: input.task.taskId,
                operation: "openHoldingChildren",
                reason: String(cause),
                cause,
              }),
          ),
        )).map((child) => child.taskId)
        if (open.length > 0 && decision.continues === true)
          return { task: input.task, decision: { kind: "open" } as const }
        if (open.length > 0)
          return {
            task: input.task,
            decision: {
              kind: "finishing",
              outcome: decision.outcome,
              cancel: decision.outcome === "succeeded" ? [] : open,
            } satisfies TaskProgressDecision,
          }
        const task = yield* settleTaskWithDecision({
          task: input.task,
          decision,
          recordedAt: input.recordedAt ?? new Date().toISOString(),
          metadata: input.metadata,
          ...(tellsCreator ? { tellsCreator: true as const } : {}),
          final,
        })
        return { task, decision }
      })

    const dependencyPathToTask = (input: {
      readonly dependsOn: ReadonlyArray<TaskDependency>
      readonly taskId: string
    }) =>
      Effect.gen(function* () {
        const visited = new Set<string>()
        const queue: Array<ReadonlyArray<string>> = input.dependsOn.map(
          (dependency) => [dependency.taskId],
        )
        while (queue.length > 0) {
          const path = queue.shift()
          const nextTaskId = path?.at(-1)
          if (path === undefined || nextTaskId === undefined) continue
          if (nextTaskId === input.taskId) return path
          if (visited.has(nextTaskId)) continue
          visited.add(nextTaskId)
          const maybeTask = yield* repository.getTask(nextTaskId)
          if (Option.isNone(maybeTask)) continue
          for (const dependency of maybeTask.value.dependsOn)
            if (!visited.has(dependency.taskId))
              queue.push([...path, dependency.taskId])
        }
        return null
      })

    const ancestorsOf = (task: TaskRecord) =>
      Effect.gen(function* () {
        const ancestors: Array<TaskRecord> = []
        const seen = new Set<string>([task.taskId])
        let parentTaskId = parentTaskIdOf(task)
        while (parentTaskId !== undefined && !seen.has(parentTaskId)) {
          seen.add(parentTaskId)
          const parent = yield* repository.getTask(parentTaskId)
          if (Option.isNone(parent)) break
          ancestors.push(parent.value)
          parentTaskId = parentTaskIdOf(parent.value)
        }
        return ancestors
      })

    const gateRefusal = (input: {
      readonly task: TaskRecord
      readonly dependsOn: ReadonlyArray<TaskDependency>
    }) =>
      Effect.gen(function* () {
        if (input.dependsOn.length === 0) return undefined
        const ancestors = yield* ancestorsOf(input.task)
        for (const dependency of input.dependsOn)
          if (
            ancestors.some(
              (candidate) => candidate.taskId === dependency.taskId,
            )
          )
            return `Task ${input.task.taskId} cannot wait to start on its own ancestor ${dependency.taskId}: that is a cycle.`
        return undefined
      })

    const rejectDependencyCycle = (input: {
      readonly dependsOn: ReadonlyArray<TaskDependency>
      readonly operation: string
      readonly taskId: string
    }) =>
      Effect.gen(function* () {
        if (input.dependsOn.length === 0) return
        const path = yield* dependencyPathToTask(input)
        if (path !== null)
          yield* Effect.fail(
            new TaskCommandPolicyError({
              taskId: input.taskId,
              operation: input.operation,
              reason: `cycle: Task ${input.taskId} cannot wait on Task ${path[0]}, because ${path.join(" waits on ")}; waiting would close that cycle, so nothing was created.`,
            }),
          )
      })

    const getAttempt = (task: TaskRecord, attemptId: string) => {
      const attempt = task.attempts.find(
        (item: TaskAttemptRef) =>
          item.execution.attemptRef.attemptId === attemptId,
      )
      return attempt ?? null
    }

    const recordStaleAttemptUpdate = (input: {
      readonly task: TaskRecord
      readonly attempt: TaskAttemptRef
      readonly receivedStatus: TaskAttemptStatus
      readonly receivedSequence: number
      readonly reason: string
      readonly recordedAt: string
      readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
    }) =>
      Effect.gen(function* () {
        const diagnosticId = decodeDiagnosticId(
          `diagnostic:stale-disposition:${crypto.randomUUID()}`,
        )
        const latest = yield* getRequiredTask(input.task.taskId)
        const latestAttempt =
          getAttempt(latest, input.attempt.execution.attemptRef.attemptId) ??
          input.attempt
        const diagnostic = {
          diagnosticId,
          receivedSequence: input.receivedSequence,
          currentSequence: latestAttempt.sequence,
          receivedStatus: input.receivedStatus,
          currentStatus: latestAttempt.status,
          reason: input.reason,
          recordedAt: input.recordedAt,
        }
        const nextAttempt: TaskAttemptRef = {
          ...latestAttempt,
          evidenceRefs: appendEvidenceRefs(
            latestAttempt.evidenceRefs,
            input.evidenceRefs,
          ),
          staleDispositionDiagnostics: [
            ...latestAttempt.staleDispositionDiagnostics,
            diagnostic,
          ],
        }
        const nextTask = decodeTaskRecordRevision(latest, {
          ...persistedTaskRecord(latest),
          attempts: replaceAttempt(latest, nextAttempt),
          updatedAt: input.recordedAt,
        })
        const updated = yield* upsertProjectedTask(nextTask)
        return updated
      })

    type AttemptUpdateInput = {
      taskId: string
      attemptId: string
      status: TaskAttemptStatus
      sequence: number
      reason: string
      recordedAt: string
      evidenceRefs: ReadonlyArray<TaskEvidenceRef>
      settlement?: AttemptSettlement
      projectToTaskLifecycle?: boolean
      completesSameSequenceOperationalProjection?: boolean
      metrics?: TaskAttemptMetrics
      read?: TaskRecord
    }

    const applyAttemptUpdate = (input: AttemptUpdateInput) =>
      Effect.gen(function* () {
        const task = input.read ?? (yield* getRequiredStoredTask(input.taskId))
        const attempt = getAttempt(task, input.attemptId)
        if (!attempt) {
          return yield* Effect.fail(
            new TaskCommandMissingAttemptError({
              taskId: input.taskId,
              attemptId: input.attemptId,
              operation: "applyAttemptUpdate",
            }),
          )
        }
        const staleReason = input.completesSameSequenceOperationalProjection
          ? null
          : staleAttemptUpdateReason({
              task,
              attempt,
              receivedSequence: input.sequence,
            })
        if (staleReason) {
          return yield* recordStaleAttemptUpdate({
            task,
            attempt,
            receivedStatus: input.status,
            receivedSequence: input.sequence,
            reason: staleReason,
            recordedAt: input.recordedAt,
            evidenceRefs: input.evidenceRefs,
          })
        }

        yield* commitSeals(persistedTaskRecord(task))
        const nextStatus = input.status
        yield* refuseTerminalAttemptReopen({
          taskId: task.taskId,
          from: attempt.status,
          to: nextStatus,
        })
        const nextEvidenceRefs = appendEvidenceRefs(attempt.evidenceRefs, [
          ...input.evidenceRefs,
        ])
        const nextAttempt: TaskAttemptRef = {
          ...attempt,
          status: nextStatus,
          sequence: input.sequence,
          metrics: input.metrics ?? attempt.metrics,
          settlement: input.settlement ?? attempt.settlement,
          evidenceRefs: nextEvidenceRefs,
        }
        if (input.settlement?.executorClass) {
          Object.assign(nextAttempt, {
            executorClass: input.settlement.executorClass,
          })
        }
        const nextAttempts = replaceAttempt(task, nextAttempt)
        const candidate = decodeTaskRecordRevision(task, {
          ...persistedTaskRecord(task),
          attempts: nextAttempts,
          updatedAt: input.recordedAt,
        })
        if (input.projectToTaskLifecycle === false) {
          const updated = yield* upsertProjectedTask(candidate, [
            input.attemptId,
          ])
          return updated
        }
        const stored = yield* upsertProjectedTask(candidate, [input.attemptId])
        const advanced = yield* advance({
          task: stored,
          recordedAt: input.recordedAt,
          metadata: {
            attemptId: input.attemptId,
            sequence: input.sequence,
            reason: input.reason,
          },
        })
        return advanced.task
      })

    const settlementReason = (settlement: TaskSettlement | AttemptSettlement) =>
      settlement.terminalOutcome?.summary ??
      settlement.continuation?.reason ??
      `Task lifecycle ${settlement.lifecycle}.`

    const deliversRecordedSettlement = (
      recorded: AttemptSettlement | null | undefined,
      delivered: AttemptSettlement,
    ) => {
      if (canonicalJson(recorded) === canonicalJson(delivered)) return true
      if (
        recorded === null ||
        recorded === undefined ||
        recorded.pausedBy === undefined ||
        delivered.pausedBy !== undefined
      )
        return false
      const { pausedBy: _heldByALaterStop, ...beforeTheHold } = recorded
      return canonicalJson(beforeTheHold) === canonicalJson(delivered)
    }
    const recordSettlement: TaskCommandServiceApi["recordSettlement"] = (
      input,
    ) =>
      Effect.gen(function* () {
        if (input.sequence !== input.settlement.sequence) {
          return yield* Effect.fail(
            new TaskCommandPolicyError({
              taskId: input.taskId,
              operation: "recordSettlement",
              reason:
                "Settlement sequence must equal the Invocation update sequence.",
            }),
          )
        }
        const current = yield* getRequiredStoredTask(input.taskId)
        const currentAttempt = getAttempt(current, input.attemptId)
        const completesOperationalProjection = currentAttempt
          ? completesSameSequenceOperationalProjection({
              attempt: currentAttempt,
              sequence: input.sequence,
              settlement: input.settlement,
            })
          : false
        if (
          currentAttempt?.sequence === input.sequence &&
          currentAttempt.settlement?.lifecycle === "terminal" &&
          input.settlement.lifecycle === "terminal"
        ) {
          const settlement = input.settlement
          if (
            deliversRecordedSettlement(currentAttempt.settlement, settlement)
          ) {
            return yield* projectStoredTask(current)
          }
          return yield* Effect.fail(
            new TaskCommandPolicyError({
              taskId: input.taskId,
              operation: "recordSettlement",
              reason: `Terminal settlement sequence ${input.sequence} conflicts with its prior complete semantics.`,
            }),
          )
        }
        if (
          currentAttempt?.sequence === input.sequence &&
          deliversRecordedSettlement(
            currentAttempt.settlement,
            input.settlement,
          )
        ) {
          return yield* projectStoredTask(current)
        }
        if (
          currentAttempt &&
          !completesOperationalProjection &&
          staleAttemptUpdateReason({
            task: persistedTaskRecord(current),
            attempt: currentAttempt,
            receivedSequence: input.sequence,
          })
        ) {
          const update: AttemptUpdateInput = {
            taskId: input.taskId,
            attemptId: input.attemptId,
            status: settlementToAttemptStatus(input.settlement),
            sequence: input.sequence,
            reason: settlementReason(input.settlement),
            recordedAt: input.settlement.recordedAt,
            evidenceRefs: input.settlement.evidenceRefs,
            settlement: input.settlement,
            metrics: input.metrics,
            read: current,
          }
          return yield* applyAttemptUpdate(update)
        }
        const settlement = input.settlement
        if (
          currentAttempt?.sequence === input.sequence &&
          deliversRecordedSettlement(currentAttempt.settlement, settlement)
        ) {
          return yield* projectStoredTask(current)
        }
        const update: AttemptUpdateInput = {
          taskId: input.taskId,
          attemptId: input.attemptId,
          status: settlementToAttemptStatus(settlement),
          sequence: input.sequence,
          reason: settlementReason(settlement),
          recordedAt: settlement.recordedAt,
          evidenceRefs: settlement.evidenceRefs,
          settlement,
          metrics: input.metrics,
          read: current,
        }
        if (completesOperationalProjection) {
          update.completesSameSequenceOperationalProjection = true
        }
        return yield* applyAttemptUpdate(update)
      })

    const recordAttemptEnded: TaskCommandServiceApi["recordAttemptEnded"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const task = yield* getRequiredTask(input.taskId)
        const attempt = getAttempt(task, input.attemptId)
        if (attempt === null)
          return yield* Effect.fail(
            new TaskCommandMissingAttemptError({
              taskId: input.taskId,
              attemptId: input.attemptId,
              operation: "recordAttemptEnded",
            }),
          )
        const nextStatus = settlementToAttemptStatus(input.settlement)
        yield* refuseTerminalAttemptReopen({
          taskId: input.taskId,
          from: attempt.status,
          to: nextStatus,
        })
        if (input.settlement.sequence < attempt.sequence)
          return yield* Effect.fail(
            new TaskCommandPolicyError({
              taskId: input.taskId,
              operation: "recordAttemptEnded",
              reason: `Attempt ${input.attemptId} cannot move backwards from sequence ${attempt.sequence} to ${input.settlement.sequence}.`,
            }),
          )
        const ended: TaskAttemptRef = {
          ...attempt,
          status: nextStatus,
          sequence: input.settlement.sequence,
          settlement: input.settlement,
          metrics: {
            ...attempt.metrics,
            time: {
              ...attempt.metrics.time,
              completedAt: attempt.metrics.time.completedAt ?? input.recordedAt,
            },
          },
        }
        return yield* upsertProjectedTask(
          decodeTaskRecordRevision(task, {
            ...persistedTaskRecord(task),
            attempts: replaceAttempt(
              task,
              input.condition === null
                ? ended
                : { ...ended, condition: input.condition },
            ),
            updatedAt: input.recordedAt,
          }),
        )
      })

    const withUnmerged = (
      gathered: GatheredSettlement,
      ends: {
        readonly task: TaskRecord
        readonly decision: Extract<TaskProgressDecision, { kind: "settle" }>
        readonly content: TaskView["content"]
      },
    ) =>
      Effect.gen(function* () {
        const { decision, task } = ends
        const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
        if (Option.isNone(folders) || decision.outcome === "canceled")
          return gathered
        const program = task.executor?.kind === "program"
        if (
          (decision.asksStillOpen === true &&
            !(yield* askedToSettle(task, true))) ||
          (yield* keepsOpenWhenSettled({
            task,
            outcome: decision.outcome,
            attempt: decision.attempt,
            final: false,
            asksStillOpen: decision.asksStillOpen,
          })) ||
          (decision.outcome === "succeeded" &&
            ((yield* hasRunningJobs(task.taskId)) ||
              (yield* hasRunningCommands(task.taskId))))
        )
          return gathered
        const merges = yield* folders.value.taskMerges
        const found = yield* unmergedWithin({
          merges,
          task,
          sealed: gathered.copies,
          recordOf: (taskId) =>
            repository.getTask(taskId).pipe(Effect.map(Option.getOrUndefined)),
        }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
        if (found.text === "")
          return found.away.length === 0
            ? gathered
            : { ...gathered, away: found.away }
        const drops = program || decision.outcome !== "succeeded"
        const tells =
          !drops && takesQuestionTurn(task) && mayTellOfUnmerged(ends.content)
        return {
          ...gathered,
          waitsOnRulesChange: new Map([
            ...gathered.waitsOnRulesChange,
            [task.taskId, tells],
          ]),
          unmerged: {
            text: found.text,
            next: drops ? "drop" : tells ? "tell" : "keep",
          },
        } satisfies GatheredSettlement
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "Whether a Task that ends has unmerged changes could not be read, so it stays open.",
            { taskId: ends.task.taskId, message: cause.message },
          ).pipe(
            Effect.as({
              ...gathered,
              unmerged: { text: "", next: "keep" },
            } satisfies GatheredSettlement),
          ),
        ),
      )

    const keepFolderBases = (input: {
      readonly taskId: string
      readonly attemptId: string
    }) =>
      Effect.gen(function* () {
        const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
        if (Option.isNone(folders)) return
        const binding = yield* latestTaskPlaceBinding(input.taskId).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
        )
        if (Option.isNone(binding)) return
        const copyPlaces = yield* Effect.serviceOption(TaskCopyPlaces)
        yield* folders.value
          .keepTaskFolderBases({
            ...input,
            place: binding.value,
            outputsOf: Option.isSome(copyPlaces)
              ? copyPlaces.value.outputsOf
              : undefined,
          })
          .pipe(Effect.withSpan("attempt_end.gather.keep_folder_bases"))
      })

    const prewarmFailed = (record: {
      readonly taskId: string
      readonly declaration?:
        | {
            readonly place?:
              | {
                  readonly placeId: string
                  readonly computer?: string | undefined
                }
              | undefined
          }
        | undefined
    }) =>
      Effect.gen(function* () {
        const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
        const place = record.declaration?.place
        if (Option.isNone(folders) || place?.computer === undefined) return
        yield* folders.value.prewarmFailed({
          taskId: record.taskId,
          place: { placeId: place.placeId, computerId: place.computer },
        })
      })

    const gatherSettlement: TaskCommandServiceApi["gatherSettlement"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const current = yield* getRequiredStoredTask(input.taskId).pipe(
          Effect.withSpan("attempt_end.gather.read_task"),
        )
        const attempt = getAttempt(current, input.attemptId)
        if (attempt === null) return noSettlementGathered
        const candidate = yield* projectStoredTask(
          decodeTaskRecordRevision(current, {
            ...persistedTaskRecord(current),
            attempts: replaceAttempt(current, {
              ...attempt,
              status: settlementToAttemptStatus(input.settlement),
              sequence: input.sequence,
              settlement: input.settlement,
            }),
          }),
        )
        const decision = yield* decideProgress(candidate)
        const record = persistedTaskRecord(candidate)
        const asks =
          decision.kind === "settle" && decision.outcome === "succeeded"
        const sealed = yield* sealCopies(record, { which: "all" })
        const prewarmEnd = input.settlement.terminalOutcome
        if (record.declaration?.plugin === PREWARM_PLUGIN_ID)
          yield* prewarmEnd?.kind === "succeeded"
            ? keepFolderBases({
                taskId: record.taskId,
                attemptId: input.attemptId,
              })
            : prewarmEnd === null || prewarmEnd === undefined
              ? Effect.void
              : Effect.logWarning(
                  "A Folder's prewarm run did not build, so Tasks keep the prewarmed build it made before, if any, and its next run starts on a new disk.",
                  {
                    code: "folder_prewarm_run_failed",
                    taskId: record.taskId,
                    attemptId: input.attemptId,
                    outcome: prewarmEnd.kind,
                    reason: prewarmEnd.summary,
                  },
                ).pipe(Effect.andThen(prewarmFailed(record)))
        const settled: GatheredSettlement =
          record.declaration?.plugin === PREWARM_PLUGIN_ID &&
          prewarmEnd !== null &&
          prewarmEnd !== undefined &&
          prewarmEnd.kind !== "succeeded"
            ? {
                ...sealed,
                closesPlaces:
                  "its prewarm run failed, so the next run starts on a new disk",
              }
            : sealed
        if (decision.kind !== "settle") return settled
        const ends = { task: record, decision, content: candidate.content }
        if (!asks) return yield* withUnmerged(settled, ends)
        const rules = yield* askRulesChange(record, settled.copies)
        const tell =
          rules.refused !== undefined &&
          takesQuestionTurn(current) &&
          mayTellOfRefusedRules(candidate.content)
        const waits = rules.waits || tell
        const gathered: GatheredSettlement = {
          ...settled,
          waitsOnRulesChange: new Map([[record.taskId, waits]]),
          ...(rules.refused === undefined
            ? {}
            : { rulesRefused: { reason: rules.refused, tell } }),
        }
        return waits ? gathered : yield* withUnmerged(gathered, ends)
      })

    const requireTurn = (input: {
      readonly task: TaskView
      readonly turnId: string
      readonly operation: string
    }) => {
      const turn = input.task.content.turns.find(
        (item) => item.turnId === input.turnId,
      )
      if (turn) return Effect.succeed(turn)
      return Effect.fail(
        new TaskCommandPolicyError({
          taskId: input.task.taskId,
          operation: input.operation,
          reason: `Task turn "${input.turnId}" was not found.`,
        }),
      )
    }

    const currentOutput = (task: TaskView) =>
      task.content.outputs.find(
        (output) => output.outputId === task.currentOutputId,
      )

    const validateOutputMutation = (input: {
      readonly task: TaskView
      readonly outputMutation: "create_initial" | "replace_current"
      readonly operation: string
    }) =>
      Effect.gen(function* () {
        const existing = currentOutput(input.task)
        if (input.outputMutation === "create_initial" && existing) {
          return yield* Effect.fail(
            new TaskCommandPolicyError({
              taskId: input.task.taskId,
              operation: input.operation,
              reason: "Initial output mutation cannot replace existing output.",
            }),
          )
        }
        if (input.outputMutation !== "create_initial" && !existing) {
          return yield* Effect.fail(
            new TaskCommandPolicyError({
              taskId: input.task.taskId,
              operation: input.operation,
              reason:
                "Non-initial output mutation requires an existing current output.",
            }),
          )
        }
        return { existing }
      })

    const recordOutputRevision: TaskCommandServiceApi["recordOutputRevision"] =
      (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          yield* requireTurn({
            task,
            turnId: input.turnId,
            operation: "recordOutputRevision",
          })
          yield* validateOutputMutation({
            task,
            outputMutation: input.outputMutation,
            operation: "recordOutputRevision",
          })
          const outputRefusal = yield* resultDisclosure({
            taskId: task.taskId,
            operation: "recordOutputRevision",
          })
          if (outputRefusal !== null)
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: task.taskId,
                operation: "recordOutputRevision",
                reason: outputRefusal.message,
              }),
            )
          const recordedAt = input.recordedAt ?? nowIso()
          const refused = (reason: string) =>
            new TaskCommandPolicyError({
              taskId: task.taskId,
              operation: "recordOutputRevision",
              reason,
            })
          const named = (outputId: string) => ({
            currentOutputId: outputId,
            updatedAt: recordedAt,
          })
          if (input.source !== undefined) {
            const source = input.source
            const sourceTask = Option.getOrUndefined(
              yield* repository.getTask(source.taskId),
            )
            if (
              sourceTask !== undefined &&
              sourceTask.rootRef.taskId !== task.rootRef.taskId
            )
              return yield* Effect.fail(
                refused(
                  "A Task copies an output only from a Task of its own root Task.",
                ),
              )
            const held = (yield* readTaskOutputsOf({
              database: sqlite,
              taskId: source.taskId,
            }).pipe(Effect.mapError((cause) => refused(cause.message)))).find(
              (listed) => listed.output.outputId === source.outputId,
            )
            if (held === undefined)
              return yield* Effect.fail(
                refused(
                  `Output ${source.outputId} of Task ${source.taskId} is not on this computer.`,
                ),
              )
            const outputId = makeOutputId()
            const forkedOutput: ForkedOutput = {
              outputId,
              turnId: input.turnId,
              recordedAt,
              sourceTaskId: source.taskId,
              sourceOutputId: source.outputId,
              metadata: {
                outputMutation: input.outputMutation,
                ...input.metadata,
              },
            }
            return yield* upsertProjectedTask(
              decodeTaskRecordRevision(task, {
                ...persistedTaskRecord(task),
                ...named(outputId),
                metadata: { ...task.metadata, forkedOutput },
              }),
            )
          }
          const attempt =
            input.attemptId === undefined
              ? null
              : getAttempt(task, input.attemptId)
          if (!attempt)
            return yield* Effect.fail(
              refused(
                "A Task output is produced by an Attempt of the Task or copied from another Task's output.",
              ),
            )
          if (attempt.output !== undefined) return task
          if (attempt.settlement?.lifecycle === "terminal")
            return yield* Effect.fail(
              refused(
                "An output is listed on its producing Attempt before that Attempt ends.",
              ),
            )
          if (
            task.standing !== true &&
            input.bodyEntryRef === undefined &&
            input.body !== undefined &&
            input.body !== input.summary
          )
            return yield* Effect.fail(
              refused(
                "An output's body is read from where it was produced: name the model call entry that holds it, or carry it on the Attempt's ended record.",
              ),
            )
          const bodyContent =
            task.standing === true && input.bodyEntryRef === undefined
              ? yield* journal
                  .shownContent(input.body ?? input.summary)
                  .pipe(Effect.mapError((cause) => refused(String(cause))))
              : undefined
          if (bodyContent !== undefined) {
            yield* storeJournalContent({
              database: sqlite,
              scope: journalSpaceScope(task.spaceRef.spaceId),
              subject: task.taskId,
              objects: [bodyContent],
            }).pipe(
              Effect.provide(contentStorageContext),
              Effect.mapError((cause) => refused(String(cause))),
            )
          }
          const output: TaskAttemptOutput = {
            outputId: makeOutputId(),
            turnId: input.turnId,
            kind: input.kind ?? "answer",
            summary: input.summary,
            recordedAt,
            evidenceRefs: [...(input.evidenceRefs ?? [])],
            metadata: {
              outputMutation: input.outputMutation,
              ...input.metadata,
            },
            ...(input.title ? { title: input.title } : {}),
            ...(bodyContent !== undefined
              ? { bodyRef: bodyContent.digest }
              : input.bodyEntryRef !== undefined
                ? { bodyEntryRef: input.bodyEntryRef }
                : {}),
          }
          return yield* upsertProjectedTask(
            decodeTaskRecordRevision(task, {
              ...persistedTaskRecord(task),
              ...named(output.outputId),
              attempts: replaceAttempt(task, { ...attempt, output }),
            }),
          )
        })

    const reconcileAdmittedGoal: TaskCommandServiceApi["reconcileAdmittedGoal"] =
      (input) =>
        Effect.gen(function* () {
          const revision = yield* Schema.decodeUnknownEffect(
            TaskGoalRevisionSchema,
            { onExcessProperty: "error" },
          )(input.revision)
          const task = yield* getRequiredTask(revision.ref.taskId)
          const refused = (reason: string) =>
            Effect.fail(
              new TaskCommandPolicyError({
                taskId: revision.ref.taskId,
                operation: "reconcileAdmittedGoal",
                reason,
              }),
            )
          if (task.rootRef.taskId !== revision.ref.rootId)
            return yield* refused("A Task's goal belongs to its own root Task.")
          if (task.settlement?.lifecycle === "terminal")
            return yield* refused("A terminal Task's goal cannot be revised.")
          const current = yield* readTaskGoal({
            database: sqlite,
            ref: task.goalRef,
          })
          if (Option.isNone(current))
            return yield* refused(
              "The Task's current goal is not on its stream.",
            )
          if (task.goalRef.revisionId === revision.ref.revisionId) {
            if (canonicalJson(current.value) !== canonicalJson(revision))
              return yield* refused(
                "This goal revision was already recorded with different content.",
              )
            return yield* projectStoredTask(task)
          }
          if (
            revision.parentRevisionId !== task.goalRef.revisionId ||
            revision.revision !== current.value.revision + 1
          )
            return yield* refused(
              "A goal change replaces the Task's exact current goal with its next revision.",
            )
          if (task.attempts.some((attempt) => attempt.status === "running"))
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: task.taskId,
                operation: "reconcileAdmittedGoal",
                reason:
                  "A running Invocation must stop before its Task Goal can be revised.",
              }),
            )
          yield* commitTaskGoalRevised({
            journal,
            place: yield* conversations.placeOfTask(task.taskId),
            goal: revision,
            author: input.author,
            causes: input.causes,
          }).pipe(
            Effect.provideService(Crypto.Crypto, commandConstructionCrypto),
          )
          return yield* projectStoredTask(yield* getRequiredTask(task.taskId))
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof TaskCommandPolicyError
              ? cause
              : new TaskCommandPolicyError({
                  taskId: input.revision.ref.taskId,
                  operation: "reconcileAdmittedGoal",
                  reason: String(cause),
                  cause,
                }),
          ),
        )

    const recordAuthorityState: TaskCommandServiceApi["recordAuthorityState"] =
      (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          const updatedAt = input.updatedAt ?? nowIso()
          const updated = yield* upsertProjectedTask(
            decodeTaskRecordRevision(task, {
              ...persistedTaskRecord(task),
              authority: input.authority,
              metadata: {
                ...task.metadata,
                ...input.metadata,
              },
              updatedAt,
            }),
          )
          return updated
        })

    const ensureAuthorityGrant: TaskCommandServiceApi["ensureAuthorityGrant"] =
      (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          const citedEvidenceRefs = [
            ...(input.grant.evidenceRef ? [input.grant.evidenceRef] : []),
            ...(input.evidenceRefs ?? []),
          ]
          for (const ref of citedEvidenceRefs) {
            if (ref.taskId !== input.taskId) {
              return yield* Effect.fail(
                new TaskCommandPolicyError({
                  taskId: input.taskId,
                  operation: "ensureAuthorityGrant",
                  reason: `Authority grant Evidence "${ref.evidenceId}" belongs to another Task.`,
                }),
              )
            }
            const resolvesUnderTask = yield* taskCitationResolves({
              database: sqlite,
              ref,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new TaskCommandPolicyError({
                    taskId: input.taskId,
                    operation: "ensureAuthorityGrant",
                    reason: cause.message,
                    cause,
                  }),
              ),
            )
            if (!resolvesUnderTask) {
              return yield* Effect.fail(
                new TaskCommandPolicyError({
                  taskId: input.taskId,
                  operation: "ensureAuthorityGrant",
                  reason: `Authority grant Evidence "${ref.evidenceId}" does not resolve under the target Task.`,
                }),
              )
            }
          }
          const existing = task.authority.grants.find(
            (grant) => grant.grantId === input.grant.grantId,
          )
          if (existing) {
            if (canonicalJson(existing) !== canonicalJson(input.grant)) {
              return yield* Effect.fail(
                new TaskCommandPolicyError({
                  taskId: input.taskId,
                  operation: "ensureAuthorityGrant",
                  reason: `Authority grant "${input.grant.grantId}" is already bound to different semantics.`,
                }),
              )
            }
            return task
          }
          return yield* recordAuthorityState({
            taskId: input.taskId,
            authority: {
              grants: [...task.authority.grants, input.grant],
              blockedReasons: task.authority.blockedReasons,
            },
            reason: input.reason,
            metadata: input.metadata,
            updatedAt: input.updatedAt,
          })
        })

    const recordExecutionSelection: TaskCommandServiceApi["recordExecutionSelection"] =
      (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredStoredTask(input.taskId)
          if (
            task.executionSelection.selection !== undefined &&
            (!followsSpaceDefault(task) ||
              canonicalJson(task.executionSelection) ===
                canonicalJson(input.executionSelection))
          )
            return task
          return yield* recordTask(
            decodeTaskRecordRevision(task, {
              ...task,
              executionSelection: input.executionSelection,
            }),
          )
        })

    const followDeclaration: TaskCommandServiceApi["followDeclaration"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const task = yield* getRequiredStoredTask(input.taskId)
        if (task.declaration === undefined || task.settlement !== null)
          return task
        const followed = input.follow({
          ...task,
          declaration: task.declaration,
        })
        if (canonicalJson(followed) === canonicalJson(task)) return task
        return yield* recordTask(
          decodeTaskRecord({ ...followed, updatedAt: nowIso() }),
        )
      })

    const followSettledTask: TaskCommandServiceApi["followSettledTask"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const task = yield* getRequiredStoredTask(input.taskId)
        if (task.settlement !== null || task.triggers === undefined) return task
        const triggers = task.triggers.map((trigger) =>
          trigger.source.kind === "task_settled" &&
          trigger.source.taskId === input.from
            ? {
                ...trigger,
                source: { ...trigger.source, taskId: input.to },
                label: taskTriggerLabel({
                  ...trigger.source,
                  taskId: input.to,
                }),
              }
            : trigger,
        )
        if (canonicalJson(triggers) === canonicalJson(task.triggers))
          return task
        return yield* recordTask(
          decodeTaskRecord({ ...task, triggers, updatedAt: nowIso() }),
        )
      })

    const replaceTriggers: TaskCommandServiceApi["replaceTriggers"] = (input) =>
      Effect.gen(function* () {
        const task = yield* getRequiredStoredTask(input.taskId)
        if (task.settlement !== null) return task
        const changed = input.change(task.triggers ?? [])
        const triggers = changed.length === 0 ? undefined : changed
        if (
          canonicalJson(triggers ?? null) ===
          canonicalJson(task.triggers ?? null)
        )
          return task
        return yield* recordTask(
          decodeTaskRecord({ ...task, triggers, updatedAt: nowIso() }),
        )
      })

    const replaceMetadata: TaskCommandServiceApi["replaceMetadata"] = (input) =>
      Effect.gen(function* () {
        const task = yield* getRequiredStoredTask(input.taskId)
        const changed = input.change(task.metadata ?? {})
        if (canonicalJson(changed) === canonicalJson(task.metadata ?? {}))
          return task
        return yield* recordTask(
          decodeTaskRecord({
            ...task,
            metadata: Object.keys(changed).length === 0 ? undefined : changed,
            updatedAt: nowIso(),
          }),
        )
      })

    const setBudgets: TaskCommandServiceApi["setBudgets"] = (input) =>
      Effect.gen(function* () {
        const task = yield* getRequiredStoredTask(input.taskId)
        if (
          task.identity.personId !== input.personId ||
          task.identity.spaceId !== input.spaceId
        )
          return yield* new TaskCommandPolicyError({
            taskId: input.taskId,
            operation: "setBudgets",
            reason: `Task ${input.taskId} belongs to another person or Space, so its budget was not changed.`,
          })
        if (
          canonicalJson(task.budgets ?? {}) ===
          canonicalJson(input.budgets ?? {})
        )
          return task
        const { budgets: _budgets, ...rest } = task
        return yield* recordTask(
          decodeTaskRecord({
            ...rest,
            ...(input.budgets === undefined ? {} : { budgets: input.budgets }),
            updatedAt: nowIso(),
          }),
        )
      })

    const stopWaitingAttempt: TaskCommandServiceApi["stopWaitingAttempt"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const task = yield* getRequiredTask(input.taskId)
        const latest = latestOwnAttempt(task)
        const endedWaiting =
          latest?.settlement?.lifecycle === "waiting" &&
          latest.settlement.continuation === null
        const idleStanding =
          task.standing === true &&
          latest !== undefined &&
          isTerminalAttemptStatus(latest.status)
        const stoppedWithoutHold =
          task.settlement === null &&
          latest?.settlement !== undefined &&
          latest.settlement !== null &&
          input.pausedBy !== undefined &&
          ((latest.condition === "interrupted" &&
            (latest.settlement.pausedBy === undefined ||
              (stoppedAwayOrGivenUp(latest) &&
                input.pausedBy.commandKey !==
                  awayStopKey(latest.attemptId)))) ||
            latest.condition === "crashed")
        if (stoppedWithoutHold)
          return yield* upsertProjectedTask(
            decodeTaskRecordRevision(task, {
              ...persistedTaskRecord(task),
              attempts: replaceAttempt(task, {
                ...latest,
                settlement: { ...latest.settlement, pausedBy: input.pausedBy },
              }),
              updatedAt: input.recordedAt,
            }),
          )
        if (
          task.settlement !== null ||
          latest === undefined ||
          latest.condition === "interrupted" ||
          !(endedWaiting || idleStanding)
        )
          return task
        const updated = yield* upsertProjectedTask(
          decodeTaskRecordRevision(task, {
            ...persistedTaskRecord(task),
            attempts: replaceAttempt(task, {
              ...latest,
              condition: "interrupted",
              ...(input.pausedBy === undefined || !latest.settlement
                ? {}
                : {
                    settlement: {
                      ...latest.settlement,
                      pausedBy: input.pausedBy,
                    },
                  }),
            }),
            updatedAt: input.recordedAt,
          }),
        )
        return updated
      })

    const restoreRewoundTask: TaskCommandServiceApi["restoreRewoundTask"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const task = decodeTaskRecord(persistedTaskRecord(input.task))
        if (input.content && input.content.taskId !== task.taskId) {
          return yield* Effect.fail(
            new TaskCommandPolicyError({
              taskId: task.taskId,
              operation: "restoreRewoundTask",
              reason: "Rewound Task content must belong to the restored Task.",
            }),
          )
        }
        if (!input.content) {
          const restored = yield* birthRestoredTask(
            task,
            input.goal,
            input.author,
          )
          return restored
        }

        const content = input.content
        const refused = (reason: string) =>
          new TaskCommandPolicyError({
            taskId: task.taskId,
            operation: "restoreRewoundTask",
            reason,
          })
        const restoredTurns = yield* Effect.forEach(content.turns, (value) =>
          Effect.gen(function* () {
            const parent = Option.getOrUndefined(
              decodeRestoredTurnOrigin(value.metadata),
            )
            if (parent === undefined)
              return yield* Effect.fail(
                refused("A restored turn names the parent turn it restores."),
              )
            const source = yield* conversations
              .turn({
                taskId: parent.parentTaskId,
                turnId: parent.parentTurnId,
              })
              .pipe(Effect.mapError((cause) => refused(cause.message)))
            if (source === undefined)
              return yield* Effect.fail(
                refused(
                  `Turn ${parent.parentTurnId} of Task ${parent.parentTaskId} is not on this computer.`,
                ),
              )
            return {
              parentTaskId: parent.parentTaskId,
              turnId: value.turnId,
              entryId: source.entry.entryId,
            }
          }),
        )
        const turnEvidenceRefs = restoredTurns.map(({ entryId }) =>
          journalEntryEvidenceRef({ taskId: task.taskId, entryId }),
        )
        const restoredOutputs = yield* Effect.forEach(
          content.outputs,
          (value) =>
            Effect.gen(function* () {
              const parent = Option.getOrUndefined(
                decodeRestoredOutputOrigin(value.metadata),
              )
              if (parent === undefined)
                return yield* Effect.fail(
                  refused(
                    "A restored output names the parent output it restores.",
                  ),
                )
              const held = (yield* readTaskOutputsOf({
                database: sqlite,
                taskId: parent.parentTaskId,
              }).pipe(Effect.mapError((cause) => refused(cause.message)))).find(
                (listed) => listed.output.outputId === parent.parentOutputId,
              )
              if (held === undefined)
                return yield* Effect.fail(
                  refused(
                    `Output ${parent.parentOutputId} of Task ${parent.parentTaskId} is not on this computer.`,
                  ),
                )
              return {
                outputId: value.outputId,
                turnId: value.turnId,
                parentOutputId: parent.parentOutputId,
                ref: { ...held.ref, taskId: task.taskId },
              }
            }),
        )
        const parentTaskId = restoredTurns[0]?.parentTaskId
        const rewind = Option.getOrUndefined(decodeRewindOrigin(task.metadata))
        const restoredConversation =
          parentTaskId === undefined || rewind === undefined
            ? undefined
            : {
                parentTaskId,
                rewindId: rewind.rewindId,
                turns: restoredTurns.map(({ turnId, entryId }) => ({
                  turnId,
                  entryId,
                })),
                outputs: restoredOutputs.map(
                  ({ outputId, turnId, parentOutputId }) => ({
                    outputId,
                    turnId,
                    parentOutputId,
                  }),
                ),
              }
        const restored = yield* birthRestoredTask(
          decodeTaskRecord({
            ...task,
            metadata:
              restoredConversation === undefined
                ? task.metadata
                : { ...task.metadata, restoredConversation },
            initiatingEvidenceRefs: turnEvidenceRefs.slice(0, 1),
          }),
          input.goal,
          input.author,
        )
        return restored
      })

    const advanceTask: TaskCommandServiceApi["advanceTask"] = (input) =>
      Effect.gen(function* () {
        const task = yield* getRequiredTask(input.taskId)
        return yield* advance({
          task,
          recordedAt: input.recordedAt ?? nowIso(),
          metadata: { reason: "Task progress decided from its Journal facts" },
        })
      })

    const commands = {
      appendTurn: ({ turnId, files, from, ...input }) =>
        Effect.gen(function* () {
          const turn = decodeTaskTurnInput(input)
          const found = yield* cachedTaskRow(sqlite, turn.taskId).pipe(
            Effect.map((held) =>
              held === undefined
                ? undefined
                : {
                    spaceId: held.row.spaceId,
                    personId: held.row.personId,
                    status: held.row.status,
                    definition: held.row.definitionJson,
                  },
            ),
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: turn.taskId,
                  operation: "appendTurn",
                  reason: cause.message,
                  cause,
                }),
            ),
          )
          if (found === undefined)
            return yield* new TaskCommandMissingTaskError({
              taskId: turn.taskId,
              operation: "appendTurn",
            })
          const refused = (reason: string) =>
            new TaskCommandPolicyError({
              taskId: turn.taskId,
              operation: "appendTurn",
              reason,
            })
          if (
            turnId !== undefined &&
            (yield* conversations
              .turn({ taskId: turn.taskId, turnId })
              .pipe(Effect.mapError((cause) => refused(cause.message)))) !==
              undefined
          )
            return yield* Effect.void
          if (
            found.status === "succeeded" ||
            found.status === "failed" ||
            found.status === "canceled"
          ) {
            return yield* Effect.fail(
              new TaskTurnAfterSettlementError({
                taskId: turn.taskId,
                operation: "appendTurn",
                reason:
                  "A terminal Task cannot accept a new turn; continuation requires a new Task under the owning root Task.",
              }),
            )
          }
          const { metadata, lineage, returnTo } = yield* decodeTurnDefinition(
            found.definition ?? "{}",
          ).pipe(Effect.mapError((cause) => refused(String(cause))))
          if (restoredConversationOf(metadata) !== undefined)
            return yield* new TaskTurnOnRewoundTaskError({
              taskId: turn.taskId,
              operation: "appendTurn",
              reason:
                "A rewound Task holds a restored history and cannot accept a new turn; continuation requires a new Task under the owning root Task.",
            })
          const turnRecord: TaskTurnDraft = {
            turnId: turnId ?? makeTurnId(),
            taskId: turn.taskId,
            sequence: yield* countTaskTurns({
              database: sqlite,
              spaceId: found.spaceId,
              taskId: turn.taskId,
            }).pipe(Effect.mapError((cause) => refused(cause.message))),
            origin: turn.origin,
            submission: turn.submission,
            appendedAt: nowIso(),
            evidenceRefs: [...(turn.evidenceRefs ?? [])],
            ...(turn.metadata ? { metadata: turn.metadata } : {}),
          }
          yield* conversation
            .commitTurn({
              taskId: turn.taskId,
              turn: turnRecord,
              from,
              receiving: {
                taskId: turn.taskId,
                spaceId: found.spaceId,
                parentTaskId: parentTaskIdOf({ lineage }),
                returnToTaskId: returnTo?.taskId,
              },
              author: {
                kind: typedByPerson(turn.origin) ? "person" : "runtime",
                personId: turn.origin.personId ?? found.personId,
              },
              files: files ?? [],
            })
            .pipe(Effect.mapError((cause) => refused(cause.message)))
          return yield* Effect.void
        }),
      addDependencies: (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          if (task.settlement?.lifecycle === "terminal")
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: task.taskId,
                operation: "addDependencies",
                reason: "A settled Task cannot take on new dependencies.",
              }),
            )
          const known = new Map(
            task.dependsOn.map((dependency) => [dependency.taskId, dependency]),
          )
          const added: Array<TaskDependency> = []
          for (const dependency of input.dependsOn) {
            const key = dependency.taskId
            const previous = known.get(key)
            if (previous !== undefined) {
              if (previous.deadline !== dependency.deadline)
                return yield* Effect.fail(
                  new TaskCommandPolicyError({
                    taskId: task.taskId,
                    operation: "addDependencies",
                    reason:
                      "An existing dependency edge cannot change its deadline.",
                  }),
                )
              continue
            }
            known.set(key, dependency)
            added.push(dependency)
          }
          if (added.length === 0) return task
          const refused = yield* gateRefusal({
            task: persistedTaskRecord(task),
            dependsOn: added,
          })
          if (refused !== undefined)
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: task.taskId,
                operation: "addDependencies",
                reason: refused,
              }),
            )
          yield* rejectDependencyCycle({
            taskId: task.taskId,
            dependsOn: added,
            operation: "addDependencies",
          })
          const recordedAt = nowIso()
          const updated = decodeTaskRecordRevision(task, {
            ...persistedTaskRecord(task),
            dependsOn: [...task.dependsOn, ...added],
            updatedAt: recordedAt,
          })
          const projected = yield* upsertProjectedTask(updated)
          return projected
        }),
      arrivedCycle: (taskId) =>
        Effect.gen(function* () {
          const task = yield* repository.getTask(taskId)
          if (Option.isNone(task)) return Option.none()
          const path = yield* dependencyPathToTask({
            dependsOn: task.value.dependsOn,
            taskId,
          })
          if (path === null) return Option.none()
          const cycle = [taskId, ...path]
          const members = yield* Effect.forEach(cycle.slice(0, -1), (id) =>
            repository.getTask(id),
          )
          const records = members.flatMap(Option.toArray)
          if (
            records.length !== members.length ||
            records.some(
              (member) => member.settlement?.lifecycle === "terminal",
            )
          )
            return Option.none()
          const later = records
            .map((dependent, index) => ({
              key: [
                dependent.createdAt,
                dependent.taskId,
                cycle[index + 1] ?? "",
              ],
              dependentTaskId: dependent.taskId,
              dependencyTaskId: cycle[index + 1] ?? "",
            }))
            .toSorted((left, right) => {
              for (const [index, part] of left.key.entries()) {
                const order = compareCanonicalText(part, right.key[index] ?? "")
                if (order !== 0) return order
              }
              return 0
            })
            .at(-1)
          return later === undefined
            ? Option.none()
            : Option.some({
                cycle,
                dependentTaskId: later.dependentTaskId,
                dependencyTaskId: later.dependencyTaskId,
              })
        }),
      dropDependency: (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          if (
            task.settlement?.lifecycle === "terminal" ||
            !task.dependsOn.some(
              (dependency) => dependency.taskId === input.dependencyTaskId,
            )
          )
            return task
          return yield* upsertProjectedTask(
            decodeTaskRecordRevision(task, {
              ...persistedTaskRecord(task),
              dependsOn: task.dependsOn.filter(
                (dependency) => dependency.taskId !== input.dependencyTaskId,
              ),
              updatedAt: nowIso(),
            }),
          )
        }),
      appendLineage: (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          const lineage = task.lineage ?? []
          const exists = lineage.some(
            (edge) =>
              edge.relation === input.lineage.relation &&
              edge.taskRef.kind === "task" &&
              input.lineage.taskRef.kind === "task" &&
              edge.taskRef.taskId === input.lineage.taskRef.taskId,
          )
          if (exists) return task
          const updated = decodeTaskRecordRevision(task, {
            ...persistedTaskRecord(task),
            lineage: [...lineage, input.lineage],
            updatedAt: input.lineage.createdAt,
          })
          const projected = yield* upsertProjectedTask(updated)
          return projected
        }),
      recordAuthorityState,
      ensureAuthorityGrant,
      recordExecutionSelection,
      followDeclaration,
      followSettledTask,
      replaceTriggers,
      replaceMetadata,
      setBudgets,
      stopWaitingAttempt,
      restoreRewoundTask,
      recordAttempt: (attempt) =>
        Effect.gen(function* () {
          const task = yield* getRequiredStoredTask(attempt.taskId)
          const recordedAt = nowIso()
          const existing = task.attempts.find(
            (candidate) =>
              candidate.execution.attemptRef.attemptId ===
              attempt.execution.attemptRef.attemptId,
          )
          if (existing === undefined)
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: task.taskId,
                operation: "recordAttempt",
                reason: `Attempt ${attempt.execution.attemptRef.attemptId} is not one of this Task's started Attempts.`,
              }),
            )
          if (existing.taskId !== attempt.taskId) {
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: task.taskId,
                operation: "recordAttempt",
                reason: `Attempt ${attempt.execution.attemptRef.attemptId} cannot move to another Task.`,
              }),
            )
          }
          if (existing.attemptId !== attempt.attemptId) {
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: task.taskId,
                operation: "recordAttempt",
                reason: `Attempt ${attempt.execution.attemptRef.attemptId} cannot replace current Attempt ${existing.attemptId} with ${attempt.attemptId}.`,
              }),
            )
          }
          const currentSourceRevision = existing.sourceRevision ?? 0
          const incomingSourceRevision = attempt.sourceRevision ?? 0
          if (
            existing.sourceRevision !== undefined &&
            attempt.sourceRevision !== undefined &&
            incomingSourceRevision < currentSourceRevision
          ) {
            return existing
          }
          if (
            isTerminalAttemptStatus(existing.status) &&
            attempt.sourceRevision === undefined
          ) {
            return existing
          }
          if (
            isTerminalAttemptStatus(existing.status) &&
            (existing.status !== attempt.status ||
              (incomingSourceRevision === currentSourceRevision &&
                (existing.condition ?? null) !== (attempt.condition ?? null)))
          ) {
            return existing
          }
          if (
            !isTerminalAttemptStatus(existing.status) &&
            existing.sourceRevision !== undefined &&
            attempt.sourceRevision !== undefined &&
            incomingSourceRevision === currentSourceRevision &&
            (existing.status !== attempt.status ||
              (existing.condition ?? null) !== (attempt.condition ?? null))
          ) {
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: task.taskId,
                operation: "recordAttempt",
                reason: `Attempt ${attempt.attemptId} projection revision ${incomingSourceRevision} conflicts with prior public ${existing.status}/${existing.condition ?? "none"} semantics via incoming ${attempt.status}/${attempt.condition ?? "none"}.`,
              }),
            )
          }
          const recordedAttempt: TaskAttemptRef =
            isTerminalAttemptStatus(existing.status) &&
            existing.status === attempt.status
              ? terminalAttemptProjection({
                  current: existing,
                  incoming: attempt,
                  sourceRevision: Math.max(
                    currentSourceRevision,
                    incomingSourceRevision,
                  ),
                })
              : existing.sourceRevision !== undefined &&
                  attempt.sourceRevision === undefined
                ? {
                    ...attempt,
                    status: existing.status,
                    settlement:
                      attempt.status === "waiting" &&
                      existing.status === "waiting" &&
                      attempt.settlement?.lifecycle === "waiting"
                        ? attempt.settlement
                        : existing.settlement,
                    sourceRevision: existing.sourceRevision,
                    ...(existing.condition !== undefined
                      ? { condition: existing.condition }
                      : {}),
                  }
                : attempt
          const written = yield* writeTaskState(
            task,
            yield* withheldResult(
              task,
              recordWithAttempt(task, recordedAttempt, recordedAt),
            ),
            [recordedAttempt.attemptId],
          )
          const shown = shownRecordOf(written)
          yield* commitSeals(shown)
          if (
            !isTerminalAttemptStatus(recordedAttempt.status) &&
            recordedAttempt.place !== undefined &&
            canonicalJson(existing.place ?? null) !==
              canonicalJson(recordedAttempt.place)
          )
            yield* progressRecorded(recordedAttempt)
          const content = yield* conversations
            .taskContent({
              taskId: written.taskId,
              restored: restoredConversationOf(written.metadata),
              task: written,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new TaskContentProjectionError({
                    taskId: written.taskId,
                    reason: cause.message,
                    cause,
                  }),
              ),
            )
          const decided = yield* decideProgressOf(
            shown,
            content.turns
              .map(({ turn }) => turn)
              .toSorted((left, right) => left.sequence - right.sequence),
          )
          if (decided.kind === "settle")
            yield* advance({
              task: yield* projectStoredTask(written),
              recordedAt,
              metadata: {
                attemptId: recordedAttempt.execution.attemptRef.attemptId,
                reason: "Invocation recorded and Task progress decided.",
              },
            })
          return recordedAttempt
        }),
      recordStart: (attempt) =>
        Effect.gen(function* () {
          const existing = yield* getRequiredStoredTask(attempt.taskId).pipe(
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: attempt.taskId,
                  operation: "recordStart",
                  reason: String(cause),
                  cause,
                }),
            ),
          )
          if (existing.settlement?.lifecycle === "terminal")
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: attempt.taskId,
                operation: "recordStart",
                reason: "A terminal Task cannot start a new Attempt.",
              }),
            )
          yield* repository.writePendingTask(attempt.taskId)
          const previous = yield* readAttemptView({
            database: sqlite,
            taskId: attempt.taskId,
            excluding: attempt.attemptId,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: attempt.taskId,
                  operation: "recordStart",
                  reason: cause.message,
                  cause,
                }),
            ),
          )
          const recordedAt = nowIso()
          yield* commitAttemptStarted({
            database: sqlite,
            journal,
            place: yield* conversations
              .placeOfTask(attempt.taskId)
              .pipe(Effect.mapError(lifecycleRefused(attempt.taskId))),
            attempt,
            author: {
              kind: "runtime",
              personId:
                attempt.execution.attemptGrant.taskResourceRoot.owner.personId,
            },
          }).pipe(
            Effect.provideService(Crypto.Crypto, commandConstructionCrypto),
            Effect.mapError(lifecycleRefused(attempt.taskId)),
          )
          yield* releaseRevisionContent({
            database: sqlite,
            released: releasedConsumptions({
              previous: previous?.dependencyResults ?? [],
              next: attempt.dependencyResults ?? [],
            }),
          })
          const gated = yield* dependsOnAny(sqlite, attempt.taskId).pipe(
            Effect.mapError(
              (cause) =>
                new TaskCommandPolicyError({
                  taskId: attempt.taskId,
                  operation: "recordStart",
                  reason: cause.message,
                  cause,
                }),
            ),
          )
          if (gated) {
            const record = yield* getRequiredStoredTask(attempt.taskId)
            if (
              hostGateRefusal({
                task: record,
                upstream: (yield* startGatesOf({
                  database: sqlite,
                  task: record,
                  at: recordedAt,
                  open: true,
                }).pipe(
                  Effect.mapError(
                    (cause) =>
                      new TaskCommandPolicyError({
                        taskId: attempt.taskId,
                        operation: "recordStart",
                        reason: String(cause),
                        cause,
                      }),
                  ),
                )).upstream,
              }) !== undefined
            ) {
              const written = yield* projectStoredTask(record)
              yield* advance({
                task: written,
                recordedAt,
                metadata: {
                  attemptId: attempt.execution.attemptRef.attemptId,
                  reason:
                    "Invocation recorded on a Task whose host-raised ask was refused.",
                },
              })
            }
          }
          return { resumes: previous?.condition === "interrupted" }
        }),
      recordLandingNotes: (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          const landing = mergeLandingNotes(task.landing, input.notes)
          if (landing.length === (task.landing?.length ?? 0)) return task
          return yield* upsertProjectedTask(
            decodeTaskRecordRevision(task, {
              ...persistedTaskRecord(task),
              landing,
            }),
          )
        }),
      setMergeNote: (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          const held = task.landing ?? []
          const kept = held.filter((note) => !isMergeNote(note))
          const current = held.find(isMergeNote)
          if (
            (current === undefined && input.note === null) ||
            (current !== undefined &&
              input.note !== null &&
              landingNoteKey(current) ===
                landingNoteKey({ ...input.note, recordedAt: "" }))
          )
            return task
          const landing = [
            ...kept,
            ...(input.note === null
              ? []
              : [{ ...input.note, recordedAt: nowIso() }]),
          ]
          return yield* upsertProjectedTask(
            decodeTaskRecordRevision(task, {
              ...persistedTaskRecord(task),
              landing,
            }),
          )
        }),
      recordAttemptArtifact: (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          const attempt =
            input.attemptId === undefined
              ? task.attempts.at(-1)
              : getAttempt(task, input.attemptId)
          if (!attempt)
            return yield* Effect.fail(
              new TaskCommandMissingAttemptError({
                taskId: input.taskId,
                attemptId: input.attemptId ?? "latest",
                operation: "recordAttemptArtifact",
              }),
            )
          const held = attempt.artifacts?.find(
            (item) => item.contentAddress === input.artifact.contentAddress,
          )
          if (held !== undefined)
            return {
              disposition: "replayed" as const,
              listing: {
                taskId: task.taskId,
                attemptId: attempt.attemptId,
                ...held,
              },
            }
          if (attempt.settlement?.lifecycle === "terminal")
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: input.taskId,
                operation: "recordAttemptArtifact",
                reason:
                  "An artifact is listed on its producing Attempt before that Attempt ends.",
              }),
            )
          const artifact = { ...input.artifact, listedAt: nowIso() }
          yield* upsertProjectedTask(
            decodeTaskRecordRevision(task, {
              ...persistedTaskRecord(task),
              attempts: replaceAttempt(task, {
                ...attempt,
                artifacts: [...(attempt.artifacts ?? []), artifact],
              }),
            }),
          )
          return {
            disposition: "applied" as const,
            listing: {
              taskId: task.taskId,
              attemptId: attempt.attemptId,
              ...artifact,
            },
          }
        }),
      recordSettlement,
      recordAttemptEnded,
      gatherSettlement,
      recordOutputRevision,
      reconcileAdmittedGoal,
      cancelTask: (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          if (task.settlement?.lifecycle === "terminal") return task
          return yield* settleTaskWithDecision({
            task,
            decision: {
              kind: "settle",
              outcome: "canceled",
              summary: input.reason,
              evidenceRefs: [...(input.evidenceRefs ?? [])],
            },
            recordedAt: nowIso(),
            metadata: { reason: input.reason },
            ...(input.canceledBy === undefined
              ? {}
              : { canceledBy: input.canceledBy }),
          })
        }),
      settleTask: (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          if (task.settlement?.lifecycle === "terminal")
            return yield* Effect.fail(
              new TaskCommandPolicyError({
                taskId: task.taskId,
                operation: "settleTask",
                reason: "A settled Task cannot settle again.",
              }),
            )
          if (
            input.outcome === "succeeded" &&
            (yield* waitsOnRulesChange(
              task,
              (yield* SettlementGathered)?.copies ?? [],
            ))
          )
            return yield* getRequiredTask(task.taskId)
          const decision: Types.Mutable<
            Extract<TaskProgressDecision, { kind: "settle" }>
          > =
            input.outcome === "succeeded" &&
            (input.endsStanding === true ||
            (yield* endsItself(persistedTaskRecord(task)))
              ? holdsLatestResult(task)
              : isDoneTask(task))
              ? doneDecision(task, input.summary)
              : {
                  kind: "settle",
                  outcome: input.outcome,
                  summary: input.summary,
                  evidenceRefs: [...(input.evidenceRefs ?? [])],
                }
          if (input.refusalCode !== undefined)
            decision.refusalCode = input.refusalCode
          if (input.said !== undefined)
            decision.summary = `${decision.summary}\n\n${input.said}`
          return yield* settleTaskWithDecision({
            task,
            decision,
            recordedAt: nowIso(),
            metadata: { reason: input.summary },
            final: true,
            ...(input.endsStanding === true ? { endsStanding: true } : {}),
          })
        }),
      settleDoneTask: (input) =>
        Effect.gen(function* () {
          const task = yield* getRequiredTask(input.taskId)
          if (task.settlement?.lifecycle === "terminal" || !isDoneTask(task))
            return task
          return yield* settleTaskWithDecision({
            task,
            decision: doneDecision(task, input.reason),
            recordedAt: nowIso(),
            metadata: { reason: input.reason },
            final: true,
          })
        }),
      advanceTask,
    } satisfies Omit<
      TaskCommandServiceApi,
      | "withTaskLease"
      | "withTaskPermit"
      | "withTaskTransaction"
      | "withTaskTransactions"
      | "bindRelease"
      | "releaseWithin"
      | "releaseOnceCommitted"
    >

    // Task commands are read-project-write programs over one durable aggregate.
    // Keep their critical sections per-Task and command-scoped: sibling Attempts
    // may execute concurrently, including re-entrant same-Task child Invocations,
    // but no stale command snapshot may erase a concurrently recorded sibling.
    let boundRelease: TaskReleases | null = null
    let releasesOnceCommitted = 0
    const releaseWithin = (sources: ReadonlyArray<string>) =>
      boundRelease === null || sources.length === 0
        ? Effect.void
        : boundRelease.within(sources)
    const releaseOnceCommitted = (sources: ReadonlyArray<string>) =>
      Effect.suspend(() => {
        const release = boundRelease?.committed
        if (release === undefined || sources.length === 0) return Effect.void
        releasesOnceCommitted += 1
        return beforeOtherSqliteCommitHooks(
          release(sources),
          sqlite,
          `task-release-once-committed:${releasesOnceCommitted}`,
        )
      })
    const service = TaskCommandService.of({
      bindRelease: (release) =>
        Effect.sync(() => {
          boundRelease = release
        }),
      releaseWithin,
      releaseOnceCommitted,
      withTaskLease: (taskId, effect) => withTaskCommand(taskId, effect),
      withTaskPermit: (taskId, effect) => withTaskPermitOnly(taskId, effect),
      withTaskTransaction: (taskId, effect) =>
        withTaskLeaseTransaction([taskId], effect),
      withTaskTransactions: (taskIds, effect) =>
        withTaskLeaseTransaction(taskIds, effect),
      appendTurn: (input) =>
        commandCommit([input.taskId], commands.appendTurn(input)),
      addDependencies: (input) =>
        commandCommit([input.taskId], commands.addDependencies(input)),
      arrivedCycle: (taskId) => commands.arrivedCycle(taskId),
      dropDependency: (input) =>
        commandCommit([input.taskId], commands.dropDependency(input)),
      appendLineage: (input) =>
        commandCommit([input.taskId], commands.appendLineage(input)),
      recordAuthorityState: (input) =>
        commandCommit([input.taskId], commands.recordAuthorityState(input)),
      ensureAuthorityGrant: (input) =>
        commandCommit([input.taskId], commands.ensureAuthorityGrant(input)),
      recordExecutionSelection: (input) =>
        commandCommit([input.taskId], commands.recordExecutionSelection(input)),
      followDeclaration: (input) =>
        commandCommit([input.taskId], commands.followDeclaration(input)),
      followSettledTask: (input) =>
        commandCommit([input.taskId], commands.followSettledTask(input)),
      replaceTriggers: (input) =>
        commandCommit([input.taskId], commands.replaceTriggers(input)),
      replaceMetadata: (input) =>
        commandCommit([input.taskId], commands.replaceMetadata(input)),
      setBudgets: (input) =>
        commandCommit([input.taskId], commands.setBudgets(input)),
      stopWaitingAttempt: (input) =>
        commandCommit([input.taskId], commands.stopWaitingAttempt(input)),
      restoreRewoundTask: (input) =>
        commandCommit([input.task.taskId], commands.restoreRewoundTask(input)),
      recordAttempt: (attempt) =>
        sealedBeforeSettling(
          attempt.taskId,
          attempt.settlement?.lifecycle === "terminal" &&
            attempt.settlement.terminalOutcome?.kind === "succeeded",
          "all",
        ).pipe(
          Effect.flatMap((gathered) =>
            commandCommit(
              [attempt.taskId],
              gathered === null
                ? commands.recordAttempt(attempt)
                : commands
                    .recordAttempt(attempt)
                    .pipe(Effect.provideService(SettlementGathered, gathered)),
            ),
          ),
        ),
      recordStart: (attempt) =>
        commandCommit([attempt.taskId], commands.recordStart(attempt)),
      recordLandingNotes: (input) =>
        commandCommit([input.taskId], commands.recordLandingNotes(input)),
      setMergeNote: (input) =>
        commandCommit([input.taskId], commands.setMergeNote(input)),
      recordAttemptArtifact: (input) =>
        commandCommit([input.taskId], commands.recordAttemptArtifact(input)),
      recordSettlement: (input) =>
        commandCommit([input.taskId], commands.recordSettlement(input)),
      recordAttemptEnded: (input) =>
        commandCommit([input.taskId], commands.recordAttemptEnded(input)),
      gatherSettlement: commands.gatherSettlement,
      recordOutputRevision: (input) =>
        commandCommit([input.taskId], commands.recordOutputRevision(input)),
      reconcileAdmittedGoal: (input) =>
        commandCommit(
          [input.revision.ref.taskId],
          commands.reconcileAdmittedGoal(input),
        ),
      cancelTask: (input) =>
        commandCommit([input.taskId], commands.cancelTask(input)),
      settleTask: (input) =>
        sealedBeforeSettling(
          input.taskId,
          input.outcome === "succeeded",
          "unsealed",
          SETTLE_SEAL_WITHIN,
        ).pipe(
          Effect.flatMap((gathered) =>
            commandCommit(
              [input.taskId],
              (gathered === null
                ? commands.settleTask(input)
                : commands
                    .settleTask(input)
                    .pipe(Effect.provideService(SettlementGathered, gathered))
              ).pipe(Effect.tap(() => releaseWithin([input.taskId]))),
            ),
          ),
        ),
      settleDoneTask: (input) =>
        commandCommit([input.taskId], commands.settleDoneTask(input)),
      advanceTask: (input) =>
        commandCommit([input.taskId], commands.advanceTask(input)),
    })
    return EffectContext.make(TaskCommandService, service)
  }),
)
