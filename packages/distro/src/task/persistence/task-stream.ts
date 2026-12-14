import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { startsAgain } from "#outer/task/core/starts-again"
import { awayGivenUpKey, stoppedForAway } from "#outer/task/core/away-stop"
import { waitsOnTriggers } from "#outer/task/triggers/task-wait"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import { forgetSpaceTasks } from "#outer/task/short-id"
import {
  TaskResponsibilityGraphRevisionSchema,
  type TaskResponsibilityGraphRevision,
} from "@outer/gate/contracts/task-responsibility-graph"
import {
  forgetSetAsideGraphRevisions,
  priorRowDiverged,
  keepGraphRevision,
} from "#outer/roots/graph-revision-row"
import {
  TASK_GRAPH_REVISED,
  TASK_GRAPH_REVISED_VERSION,
} from "#outer/roots/task-graph-revised"
import {
  CHANNEL_CARD_COMMAND,
  channelCardCommandId,
  shownChannelCardCommandId,
} from "#outer/task/core/channel-card-command"
import {
  TaskTriggerInputSchema,
  TASK_WEBHOOK_SOURCE,
} from "@outer/gate/contracts/task-trigger"
import {
  announceHistoryStale,
  taskHistoryChanged,
} from "#outer/history/history-stale"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import {
  opensItsRoot,
  TASK_ADMITTED,
  TASK_GOAL_REVISED,
  TASK_KIND_VERSION,
} from "#outer/task/persistence/task-admission-author"
import {
  type AdmittedGoal,
  admittedGoalContent,
  admittedGoalOf,
  goalOf,
} from "#outer/task/persistence/task-goals"
import {
  currentSpaceRulesPin,
  SpaceRulesStore,
} from "#outer/spaces/space-rules"
import { enqueueCommand } from "#outer/journal/command-outbox"
import { ASK_SHOWN_REASON, shownByOf } from "#outer/task/core/held-asks"
import { TaskReturnDeliverySchema } from "@outer/gate/contracts/journal-command-kinds"
import { resultValueContent } from "#outer/task/core/stored-value-references"
import { latestOwnAttempt, taskContentKey } from "#outer/task/core/progress"
import { resultValuesOf } from "#outer/task/core/dependency-gates"
import { asksItsCreatorToDecide } from "#outer/task/core/asked-questions"
import {
  sameDependencies,
  writeDependencyRows,
} from "#outer/execution-core/dependencies"
import {
  foldAttemptProgress,
  foldAttemptRow,
  isAttemptEntry,
  releaseOfEntry,
  type TaskRowRelease,
} from "#outer/execution-core/task-row-fold"
import {
  putTaskRow,
  storedTaskOfRow,
  taskRowValues,
  type TaskRow,
  type TaskRowPlacement,
} from "#outer/execution-core/task-rows"
import { retractTaskFolderBindings } from "#outer/folders/task-folder-bindings"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  executionAttempts,
  ATTEMPT_OUTCOMES,
} from "#outer/execution-core/schema"
import {
  endAttemptsLeftOpenOnCanceledTasks,
  turnsTakenBy,
} from "#outer/execution-core/rows"
import { statusOfTaskInCommit } from "#outer/execution-core/task-status"
import { releaseTaskPlaceVms } from "#outer/execution-host/place-vms"
import { START_FAILED } from "#outer/execution-host/place-start"
import { requestAnswerAwaitsDomain } from "#outer/task/persistence/request-task-projection"
import {
  TASK_DEFINITION_FIELDS,
  TASK_REMOVABLE_FIELDS,
  TaskRowStatusSchema,
  TaskReleaseSchema,
  TaskUpdatedSchema,
  type TaskUpdated,
} from "#outer/execution-core/task-row-schema"
import { programResultText } from "#outer/task/persistence/program-result"
import {
  forkedOutputOf,
  producingAttemptOf,
  readTaskOutputs,
} from "#outer/task/outputs/task-outputs"
import {
  decodeTaskRecordRevision,
  TaskResultRevisionSchema,
  TaskOutputSchema,
  type AuthoredSubmission,
  type TaskResultRevision,
  type TaskOutput,
} from "@outer/gate/contracts/task"
import { heldJournalContent } from "#outer/journal/content"
import {
  FleetFactJsonValueSchema,
  type FleetFactJsonValue,
  type FleetFactRef,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  JournalActorSchema,
  journalDisclosureRestriction,
  type JournalContentObject,
} from "@outer/gate/contracts/journal"
import {
  TaskGoalRefSchema,
  type TaskGoalRevision,
} from "@outer/gate/contracts/root-goal"
import {
  TaskDependencySchema,
  TaskSettlementSchema,
  type TaskAttemptRef,
  type TaskDependency,
  type TaskRecord,
  type TaskSettlement,
} from "@outer/gate/contracts/task"
import {
  RequestAppliedSchema,
  type RequestTaskResult,
} from "@outer/gate/contracts/task-external"
import { TaskTriggeredSchema } from "@outer/gate/contracts/task-trigger"
import { type TaskPlaceChoice } from "@outer/gate/contracts/place"
import { FleetSeatLateDecisionDispositionSchema } from "@outer/gate/contracts/fleet-seat"
import {
  TaskFolderScopeRevisionSchema,
  type TaskFolderScopeRevision,
} from "@outer/gate/contracts/space-folders"
import { foldTaskOpening } from "#outer/roots/task-opening"
import {
  keptTitle,
  readTaskTitleEntries,
  TASK_TITLE_SET,
  titleText,
} from "#outer/roots/task-title-fold"
import { RECORD_PENDING_POSITION } from "#outer/lead/records-schema"
import {
  taskPurgeVersions,
  purgeIncludesTask,
} from "#outer/roots/task-purge-read"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson, sameCanonicalJson } from "@outer/utils/canonical-json"
import {
  keepsAdmittedTools,
  TOOLS_KEPT_MESSAGE,
} from "#outer/task/persistence/task-tools-kept"
import { and, eq, isNull } from "drizzle-orm"
import { Context, Data, Effect, Option, Schema, Struct } from "effect"
import { taskProgressFor } from "#outer/lead/task-heads"
import { taskHead } from "#outer/lead/lead-task-head"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import { rememberTaskProjection } from "#outer/lead/task-checkpoint-projection"
import { sha256Hex } from "#outer/crypto/hash"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  decodeStoredTaskValue,
  readAttemptView,
  readTaskAttempts,
  readTaskRecordRow,
  encodeAttemptView,
  withoutAttemptsLetGoHere,
  writeAttemptViews,
  type StoredTask,
  type TaskAttempts,
} from "#outer/task/persistence/task-attempts"
import { rootRowWhere } from "#outer/roots/root-space"
import { readJournalContent } from "#outer/journal/content"
import {
  journalPersistence,
  journalRefusal,
  journalSpaceScope,
  type JournalEntry,
  type JournalPersistenceError,
  JournalRefusal,
  journalReadableRecordSchemaVersions,
} from "#outer/journal/entry"
import type { JournalApi, JournalCommitError } from "#outer/journal/journal"
import {
  taskRecordBetween,
  setAsideRefusedRows,
} from "#outer/journal/record-rows"
import { defineJournalKind, type JournalKind } from "#outer/journal/registry"
import { reviewerAnswerBound } from "#outer/task/core/reviewer-approval"
import {
  readJournalEntries,
  readJournalEntry,
  readObjectStream,
} from "#outer/journal/record-reads"
import type { OuterTaskRepositoryApi } from "#outer/task/persistence/repository"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import {
  TASK_ATTEMPT_PROGRESSED,
  TASK_ATTEMPT_PROGRESSED_VERSION,
  TaskAttemptProgressedSchema,
  type TaskAttemptProgressed,
} from "#outer/task/persistence/attempt-progress"
import {
  attemptRowsWritten,
  heldAttemptColumns,
  keptTaskRowNow,
} from "#outer/task/persistence/task-row-cache"
import {
  withheldSettlement,
  withheldTask,
} from "#outer/task/core/withheld-settlement"
import {
  addTaskReadSpaces,
  combineReadRestrictions,
  readTaskReadRestriction,
} from "#outer/task/core/read-restriction-record"
import {
  projectRequestTask,
  taskClockDueAt,
} from "#outer/task/persistence/request-task-projection"
import * as Crypto from "@outer/utils/crypto"
import {
  taskRowKinds,
  TASK_ATTEMPTED,
  TASK_DEPENDED,
  TASK_DEPENDENCY_DROPPED,
  TASK_SETTLED,
  TASK_REQUESTED,
  TASK_REQUEST_APPLIED,
  TASK_REVISED,
  TASK_TRIGGERED,
  TASK_WEBHOOK_CONFIGURED,
  TASK_WEBHOOK_ROTATED,
  TASK_WEBHOOK_CONNECTION_REVEALED,
  TASK_UPDATED,
} from "#outer/task/persistence/task-row-kinds"

const TaskWebhookConfiguredSchema = Schema.Struct({
  trigger: TaskTriggerInputSchema,
})
const TaskWebhookRotatedSchema = Schema.Struct({
  trigger: Schema.NonEmptyString,
  requestId: Schema.NonEmptyString,
})
const TASK_UPDATED_VERSION = 5
const TaskRevisedSchema = Schema.Struct({
  ...TaskReleaseSchema.fields,
  status: TaskRowStatusSchema,
  attemptId: Schema.NonEmptyString,
  sequence: Schema.Number,
})

const Text = Schema.String.check(Schema.isMinLength(1))

export const TaskAdmittedSchema = Schema.Struct({
  status: TaskRowStatusSchema,
  rootId: Text,
  dependsOn: Schema.Array(TaskDependencySchema),
  standing: Schema.Boolean,
})
const TaskAttemptEndingSchema = Schema.Literals([
  "waiting",
  "succeeded",
  "failed",
  "canceled",
  "stopped",
])
type TaskAttemptEnding = Schema.Schema.Type<typeof TaskAttemptEndingSchema>
export const TaskAttemptedSchema = Schema.Union([
  Schema.Struct({
    status: TaskRowStatusSchema,
    outcome: Schema.Null,
    attemptId: Text,
    ended: Schema.Null,
  }),
  Schema.Struct({
    status: TaskRowStatusSchema,
    outcome: Schema.Literals(ATTEMPT_OUTCOMES),
    attemptId: Text,
    ended: TaskAttemptEndingSchema,
  }),
])
const TaskDependedSchema = Schema.Struct({
  status: TaskRowStatusSchema,
  dependsOn: Schema.Array(TaskDependencySchema).check(Schema.isMinLength(1)),
})
const EndedAttemptOutputSchema = Schema.Struct({
  taskId: Text,
  attemptId: Text,
  output: Schema.optional(Schema.Struct({ outputId: Text })),
})
const TaskDependencyDroppedSchema = Schema.Struct({
  status: TaskRowStatusSchema,
  dropped: Schema.Array(TaskDependencySchema).check(Schema.isMinLength(1)),
})
export const TaskSettledSchema = Schema.Struct({
  ...TaskReleaseSchema.fields,
  status: TaskRowStatusSchema,
  outcome: Schema.Literals(["succeeded", "failed", "canceled"]),
  sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})

const TaskGoalRevisedSchema = Schema.Struct({
  revisionId: Text,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)),
})

export const TaskRevisionPublishedSchema = Schema.Struct({
  revision: TaskResultRevisionSchema,
  output: Schema.NullOr(TaskOutputSchema),
})

const refuse = (message: string) =>
  Effect.fail(journalRefusal("domain_refused", message))

const decodeSettlement = Schema.decodeUnknownEffect(TaskSettlementSchema)

function decodeRecord(value: FleetFactJsonValue | StoredTask) {
  return decodeStoredTaskValue(value).pipe(
    Effect.mapError((cause) =>
      journalRefusal(
        "invalid_entry",
        "A Task entry's record is not an exact current Task.",
        cause,
      ),
    ),
  )
}

export function attemptEnding(
  attempt: Pick<TaskAttemptRef, "status" | "condition" | "settlement">,
): TaskAttemptEnding | null {
  if (attempt.condition === "interrupted" || attempt.condition === "crashed")
    return "stopped"
  if (
    attempt.settlement?.lifecycle === "waiting" &&
    (attempt.settlement.continuation === null ||
      waitsOnTriggers(attempt.settlement))
  )
    return "waiting"
  switch (attempt.status) {
    case "completed":
      return "succeeded"
    case "failed":
      return "failed"
    case "canceled":
      return "canceled"
    default:
      return null
  }
}

const liveAttemptStatuses: ReadonlySet<TaskAttemptRef["status"]> = new Set([
  "planned",
  "queued",
  "running",
  "waiting",
  "blocked",
])

function dependencyKey(dependency: TaskDependency) {
  return dependency.taskId
}

function contentOf(
  content: ReadonlyMap<string, FleetFactJsonValue>,
  entry: JournalEntry,
) {
  const digest = entry.content[0]
  return digest === undefined ? undefined : content.get(digest)
}

function entryPersonOf(entry: JournalEntry) {
  return entry.author.kind === "person"
    ? entry.author.person.contextIdentityId
    : entry.author.for.kind === "context_identity"
      ? entry.author.for.contextIdentityId
      : null
}

type TaskFoldStep = {
  readonly attemptOf: (
    taskId: string,
    attemptId: string,
  ) => Effect.Effect<TaskAttemptRef | undefined, JournalPersistenceError>
  readonly goalRevisions: ReadonlyMap<string, number>
  readonly spaceId: string
  readonly authorPersonId: string | null
  readonly entry: JournalEntry
  readonly content: FleetFactJsonValue | undefined
  readonly resultBody: FleetFactJsonValue | undefined
  readonly cited: CitedSettlement | null
  readonly inStreamOrder: boolean
}

type CitedSettlement =
  | { readonly kind: "unreadable" }
  | {
      readonly kind: "read"
      readonly entry: JournalEntry
      readonly body: FleetFactJsonValue | undefined
    }

function answerBound(input: {
  readonly entry: JournalEntry
  readonly resultBody: FleetFactJsonValue | undefined
  readonly cited: CitedSettlement | null
  readonly answeredBy: RequestTaskResult["answeredBy"]
  readonly outcome: RequestTaskResult["outcome"]
  readonly reviewed: TaskAttemptRef | undefined
  readonly record: StoredTask & {
    readonly external: Extract<TaskRecord["external"], { kind: "request" }>
  }
}) {
  const answeredBy = input.answeredBy
  const author = input.entry.author
  if (answeredBy?.kind === "task")
    return (
      author.kind === "runtime" &&
      input.record.external.reviewer === undefined &&
      answeredBy.taskId !== input.record.external.askingTaskId &&
      answeredBy.taskId !== input.record.taskId
    )
  if (input.record.external.reviewer === undefined)
    return (
      answeredBy === undefined &&
      author.kind === "person" &&
      input.record.executor?.kind === "person" &&
      ownerPrincipalRefsEqual(author.person, input.record.executor.person)
    )
  if (answeredBy === undefined || author.kind !== "runtime") return false
  if (answeredBy.kind === "reviewer")
    return (
      input.record.dependsOn.some(
        (dependency) => dependency.taskId === answeredBy.taskId,
      ) &&
      reviewerAnswerBound({
        task: {
          attempts: input.reviewed === undefined ? [] : [input.reviewed],
        },
        attemptId: answeredBy.attemptId,
        outcome: input.outcome,
        response: input.resultBody,
      })
    )
  return (
    input.record.dependsOn.some(
      (dependency) => dependency.taskId === answeredBy.taskId,
    ) &&
    input.entry.causes.some(
      (cause) => cause.factId === answeredBy.settlementRef,
    ) &&
    input.cited !== null &&
    input.cited.kind === "read" &&
    input.cited.entry.kind === TASK_SETTLED &&
    input.cited.entry.subject === answeredBy.taskId &&
    (input.cited.body === undefined ||
      canonicalJson(input.cited.body) ===
        canonicalJson(input.resultBody ?? null))
  )
}

export const WITHHELD_REFUSAL_MESSAGE =
  "The domain's refusal is withheld from readers who cannot read every Space this request read."

function contentWithheld(entry: JournalEntry) {
  return journalDisclosureRestriction(entry.disclosure).length > 0
}

function withheldTaskSettlement(entry: JournalEntry) {
  return Schema.decodeUnknownEffect(TaskSettledSchema)(entry.value).pipe(
    Effect.mapError((cause) =>
      journalRefusal(
        "invalid_entry",
        "A withheld Task settlement entry does not name an exact outcome.",
        cause,
      ),
    ),
    Effect.flatMap((value) =>
      withheldSettlement({
        outcome: value.outcome,
        sequence: value.sequence,
        recordedAt: entry.authoredAt,
        entryRef: entry.entryId,
      }),
    ),
  )
}

function publishedRevisionSequence(record: StoredTask) {
  return Math.max(
    record.currentRevision?.settlement.sequence ?? 0,
    record.withheldRevisionSequence ?? 0,
  )
}

function endedAttemptOutputOf(step: Pick<TaskFoldStep, "entry" | "content">) {
  const attempted = Schema.decodeUnknownOption(TaskAttemptedSchema)(
    step.entry.value,
  )
  const ended = Schema.decodeUnknownOption(EndedAttemptOutputSchema)(
    step.content,
  )
  return Option.isSome(attempted) &&
    attempted.value.ended !== null &&
    Option.isSome(ended) &&
    ended.value.taskId === step.entry.subject &&
    ended.value.attemptId === attempted.value.attemptId
    ? ended.value.output?.outputId
    : undefined
}

function applyTaskEntry(
  record: StoredTask | null,
  step: TaskFoldStep,
): Effect.Effect<
  StoredTask | null,
  ReturnType<typeof journalRefusal> | JournalPersistenceError
> {
  return Effect.gen(function* () {
    const { entry, content } = step
    if (entry.kind === TASK_ADMITTED) {
      const value = yield* Schema.decodeUnknownEffect(TaskAdmittedSchema)(
        entry.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A Task admission entry is not an exact current contract.",
            cause,
          ),
        ),
      )
      if (content === undefined) {
        if (record !== null) return record
        if (!contentWithheld(entry) || step.authorPersonId === null)
          return yield* Effect.fail(
            journalRefusal(
              "content_missing",
              `Task ${entry.subject} arrived without its admitted record, so it cannot fold.`,
            ),
          )
        return yield* withheldTask({
          taskId: entry.subject,
          rootId: value.rootId,
          personId: step.authorPersonId,
          spaceId: step.spaceId,
          admittedAt: entry.authoredAt,
          entryRef: entry.entryId,
          dependsOn: value.dependsOn,
          standing: value.standing,
        })
      }
      const admitted = yield* decodeRecord(content)
      if (admitted.taskId !== entry.subject)
        return yield* refuse("A Task's admission names that Task.")
      const goal = yield* admittedGoalOf(step.resultBody)
      if (
        canonicalJson(goal.ref) !== canonicalJson(admitted.goalRef) ||
        goal.revision !== 1 ||
        goal.parentRevisionId !== null
      )
        return yield* refuse(
          "A Task's admission carries the initial goal its record names.",
        )
      if (
        value.rootId !== admitted.rootRef.taskId ||
        canonicalJson(value.dependsOn) !== canonicalJson(admitted.dependsOn) ||
        value.standing !== (admitted.standing === true)
      )
        return yield* refuse(
          "A Task's admission names the root Task, dependencies and standing of the record it carries.",
        )
      if (record === null) return admitted
      if (
        record.taskId !== admitted.taskId ||
        record.rootRef.taskId !== admitted.rootRef.taskId
      )
        return yield* refuse(
          "A Task's admission names the Task and root Task this computer holds.",
        )
      return record
    }
    if (record === null)
      return yield* refuse("A Task's stream begins with its admission.")
    const touched = {
      ...record,
      updatedAt:
        entry.authoredAt > record.updatedAt
          ? entry.authoredAt
          : record.updatedAt,
    }
    if (entry.kind === TASK_GOAL_REVISED) {
      if (record.settlement?.lifecycle === "terminal")
        return yield* refuse("A terminal Task's goal cannot be revised.")
      const value = yield* Schema.decodeUnknownEffect(TaskGoalRevisedSchema)(
        entry.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A goal change is not an exact current contract.",
            cause,
          ),
        ),
      )
      const current = step.goalRevisions.get(record.goalRef.revisionId) ?? 1
      if (
        record.goalRef.revisionId === value.revisionId ||
        current > value.revision
      )
        return touched
      if (value.revision !== current + 1)
        return yield* refuse(
          "A goal change names the revision right after the Task's current goal.",
        )
      if (content === undefined && contentWithheld(entry))
        return {
          ...touched,
          goalRef: { ...record.goalRef, revisionId: value.revisionId },
        }
      const goal = yield* goalOf(content)
      if (
        goal.ref.taskId !== record.taskId ||
        goal.ref.rootId !== record.rootRef.taskId ||
        goal.ref.revisionId !== value.revisionId ||
        goal.revision !== value.revision ||
        goal.parentRevisionId !== record.goalRef.revisionId
      )
        return yield* refuse(
          "A goal change replaces the Task's current goal with its next revision.",
        )
      return { ...touched, goalRef: goal.ref }
    }
    if (entry.kind === TASK_REQUESTED) {
      if (
        content === undefined &&
        contentWithheld(entry) &&
        record.external === undefined
      )
        return touched
      if (
        record.external?.kind !== "request" ||
        entry.content[0] !== record.external.bodyRef
      )
        return yield* refuse(
          "A request entry carries exactly the private body its Task admitted.",
        )
      return touched
    }
    if (entry.kind === TASK_REQUEST_APPLIED) {
      const value = yield* Schema.decodeUnknownEffect(RequestAppliedSchema)(
        content ?? entry.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A request's applied entry is not an exact current contract.",
            cause,
          ),
        ),
      )
      const settlement = record.settlement
      const result = settlement?.externalResult
      if (
        contentWithheld(entry) &&
        settlement?.lifecycle === "terminal" &&
        result === undefined
      )
        return touched
      if (
        settlement === null ||
        result?.kind !== "request" ||
        record.external?.kind !== "request" ||
        !record.external.appliedByDomain ||
        (result.outcome !== "answered" && result.outcome !== "skipped")
      )
        return yield* refuse(
          "Only an answered request that a domain acts on records what its domain applied.",
        )
      if (result.applied !== undefined) return touched
      return {
        ...touched,
        settlement: {
          ...settlement,
          externalResult: { ...result, applied: value },
        },
      }
    }
    if (entry.kind === TASK_WEBHOOK_CONFIGURED) {
      const value = yield* Schema.decodeUnknownEffect(
        TaskWebhookConfiguredSchema,
      )(entry.value).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "Invalid webhook configuration.",
            cause,
          ),
        ),
      )
      const source = value.trigger.source
      if (
        source.kind !== "source" ||
        source.bundle !== TASK_WEBHOOK_SOURCE.bundle ||
        source.event !== TASK_WEBHOOK_SOURCE.event ||
        source.webhook === undefined ||
        record.standing !== true
      )
        return yield* refuse(
          "A webhook configuration belongs to a standing Task and the built-in webhook source.",
        )
      const trigger = { ...value.trigger, label: "Webhook" }
      return {
        ...touched,
        triggers: [
          ...(record.triggers ?? []).filter(
            (current) => current.key !== trigger.key,
          ),
          trigger,
        ],
      }
    }
    if (
      entry.kind === TASK_WEBHOOK_ROTATED ||
      entry.kind === TASK_WEBHOOK_CONNECTION_REVEALED
    )
      return touched
    if (entry.kind === TASK_TRIGGERED) {
      const value = yield* Schema.decodeUnknownEffect(TaskTriggeredSchema)(
        entry.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A trigger entry is not an exact current contract.",
            cause,
          ),
        ),
      )
      const trigger = record.triggers?.find(
        (candidate) => candidate.key === value.trigger,
      )
      const fitsTrigger =
        trigger !== undefined &&
        (trigger.source.kind === "schedule") === (value.nextAt !== undefined)
      if (!fitsTrigger && record.declaration !== undefined) return touched
      if (trigger === undefined)
        return yield* refuse("A trigger entry names a trigger its Task owns.")
      if (!fitsTrigger)
        return yield* refuse(
          "Only a schedule trigger's entry carries the schedule's next time.",
        )
      if (value.nextAt === undefined) return touched
      return {
        ...touched,
        triggers: (record.triggers ?? []).map((candidate) =>
          candidate.key === value.trigger
            ? { ...candidate, nextAt: value.nextAt ?? null }
            : candidate,
        ),
      }
    }
    if (entry.kind === TASK_UPDATED) {
      const value = yield* Schema.decodeUnknownEffect(TaskUpdatedSchema)(
        entry.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A Task update is not an exact current contract.",
            cause,
          ),
        ),
      )
      if (
        Object.hasOwn(value.changed, "external") ||
        value.removed.includes("external") ||
        (record.external?.kind === "request" &&
          (Object.hasOwn(value.changed, "executor") ||
            value.removed.includes("executor")))
      )
        return yield* refuse(
          "A Task update cannot mutate or remove external or a request Task's executor.",
        )
      if (
        record.place?.vm !== undefined &&
        (Object.hasOwn(value.changed, "place") ||
          value.removed.includes("place"))
      )
        return yield* refuse("A Task keeps the VM it named at creation.")
      const nextTools = value.removed.includes("tools")
        ? undefined
        : (value.changed.tools ?? record.tools)
      if (
        !keepsAdmittedTools({
          stored: { tools: record.tools },
          next: { tools: nextTools },
        })
      )
        return yield* refuse(
          "A Task update cannot expand a Task's admitted tools.",
        )
      const next = Struct.omit({ ...touched, ...value.changed }, value.removed)
      const forked =
        value.changed.metadata === undefined
          ? undefined
          : forkedOutputOf(value.changed.metadata)
      return forked === undefined ||
        forked.outputId === forkedOutputOf(record.metadata)?.outputId
        ? next
        : { ...next, currentOutputId: forked.outputId }
    }
    if (entry.kind === TASK_ATTEMPTED) {
      const outputId = endedAttemptOutputOf(step)
      return outputId === undefined
        ? touched
        : { ...touched, currentOutputId: outputId }
    }
    if (entry.kind === TASK_DEPENDED) {
      const value = yield* Schema.decodeUnknownEffect(TaskDependedSchema)(
        entry.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A Task dependency entry is not an exact current contract.",
            cause,
          ),
        ),
      )
      const known = new Set(touched.dependsOn.map(dependencyKey))
      return {
        ...touched,
        dependsOn: [
          ...touched.dependsOn,
          ...value.dependsOn.filter(
            (dependency) => !known.has(dependencyKey(dependency)),
          ),
        ],
      }
    }
    if (entry.kind === TASK_DEPENDENCY_DROPPED) {
      const value = yield* Schema.decodeUnknownEffect(
        TaskDependencyDroppedSchema,
      )(entry.value).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A dropped dependency entry is not an exact current contract.",
            cause,
          ),
        ),
      )
      const dropped = new Set(value.dropped.map(dependencyKey))
      return {
        ...touched,
        dependsOn: touched.dependsOn.filter(
          (dependency) => !dropped.has(dependencyKey(dependency)),
        ),
      }
    }
    if (entry.kind === TASK_REVISED) {
      if (content === undefined) {
        if (!contentWithheld(entry))
          return yield* journalRefusal(
            "content_missing",
            "The standing revision metadata has not arrived.",
          )
        const withheld = yield* Schema.decodeUnknownEffect(TaskRevisedSchema)(
          entry.value,
        ).pipe(
          Effect.mapError((cause) =>
            journalRefusal(
              "invalid_entry",
              "A withheld standing revision's value is invalid.",
              cause,
            ),
          ),
        )
        return withheld.sequence > publishedRevisionSequence(record)
          ? { ...touched, withheldRevisionSequence: withheld.sequence }
          : touched
      }
      const { revision, output } = yield* Schema.decodeUnknownEffect(
        TaskRevisionPublishedSchema,
      )(content).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A standing revision has invalid content.",
            cause,
          ),
        ),
      )
      if (record.currentRevision?.settlement.entryRef === entry.entryId)
        return record
      if (
        revision.goalRef.taskId !== record.taskId ||
        revision.settlement.terminalOutcome == null ||
        revision.settlement.terminalOutcome.kind === "canceled"
      )
        return yield* refuse(
          "A revision publishes a completed, uncanceled result of its own Task's goal.",
        )
      const value = yield* Schema.decodeUnknownEffect(TaskRevisedSchema)(
        entry.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A standing revision's value is invalid.",
            cause,
          ),
        ),
      )
      if (
        value.attemptId !== revision.attemptId ||
        value.sequence !== revision.settlement.sequence
      )
        return yield* refuse("A revision's metadata must match its entry.")
      if (
        !step.inStreamOrder &&
        revision.settlement.sequence < publishedRevisionSequence(record)
      )
        return touched
      if (record.settlement !== null)
        return yield* refuse(
          "A canceled standing Task cannot publish a new revision.",
        )
      const attempt = yield* step.attemptOf(record.taskId, revision.attemptId)
      if (
        attempt === undefined ||
        (attemptEnding(attempt) !== "succeeded" &&
          attemptEnding(attempt) !== "failed" &&
          attemptEnding(attempt) !== "waiting") ||
        attempt.goalRef?.revisionId !== revision.goalRef.revisionId
      )
        return yield* refuse(
          "A revision names the completed Attempt and goal it evaluated.",
        )
      if (
        !step.inStreamOrder &&
        revision.settlement.sequence !== publishedRevisionSequence(record) + 1
      )
        return yield* refuse("Standing revisions form one ordered sequence.")
      if (
        output !== null &&
        (output.taskId !== record.taskId ||
          output.outputId !== revision.outputId ||
          output.bodyRef !== entry.content[1])
      )
        return yield* refuse(
          "A standing revision carries its exact output and body.",
        )
      const { withheldRevisionSequence: _withheld, ...published } = touched
      return {
        ...published,
        currentRevision: {
          ...revision,
          settlement: { ...revision.settlement, entryRef: entry.entryId },
        },
        currentOutputId: revision.outputId,
      }
    }
    if (entry.kind === TASK_SETTLED) {
      if (content === undefined) {
        if (!contentWithheld(entry))
          return yield* journalRefusal(
            "content_missing",
            "The Task's settlement has not arrived.",
          )
        if (record.settlement?.lifecycle === "terminal") return touched
        return {
          ...touched,
          settlement: yield* withheldTaskSettlement(entry),
        }
      }
      const settlement = yield* decodeSettlement(content).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A Task settlement entry does not carry an exact settlement.",
            cause,
          ),
        ),
      )
      const settled = yield* Schema.decodeUnknownEffect(TaskSettledSchema)(
        entry.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A Task settlement entry's value is not an exact current contract.",
            cause,
          ),
        ),
      )
      if (
        settled.sequence !== settlement.sequence ||
        settled.outcome !== settlement.terminalOutcome?.kind
      )
        return yield* refuse(
          "A Task settlement entry names the outcome and sequence of the settlement it carries.",
        )
      if (record.settlement?.lifecycle === "terminal") {
        if (record.settlement.entryRef !== entry.entryId)
          return yield* refuse(
            "A Task settles once; its first result is immutable.",
          )
        return record
      }
      if (record.external !== undefined) {
        const result = settlement.externalResult
        if (result === undefined || result.kind !== record.external.kind)
          return yield* refuse(
            "An external Task settles with its matching typed result.",
          )
        if (result.bodyRef !== null && entry.content[1] !== result.bodyRef)
          return yield* refuse(
            "An external Task's private result must be carried by its settlement entry.",
          )
        if (result.bodyRef === null && entry.content.length !== 1)
          return yield* refuse(
            "An external Task without a result body has only its settlement content.",
          )
        if (
          result.kind === "request" &&
          record.external.kind === "request" &&
          (result.outcome === "answered" || result.outcome === "skipped") &&
          (result.bodyRef === null ||
            !answerBound({
              entry,
              resultBody: step.resultBody,
              cited: step.cited,
              answeredBy: result.answeredBy,
              outcome: result.outcome,
              reviewed:
                result.answeredBy?.kind === "reviewer"
                  ? yield* step.attemptOf(
                      result.answeredBy.taskId,
                      result.answeredBy.attemptId,
                    )
                  : undefined,
              record: { ...record, external: record.external },
            }))
        )
          return yield* refuse(
            "A person answers their own request; a reviewed request is answered by the successful Attempt of the review it waits on or by the person request it depends on, with its private result body.",
          )
      } else if (
        settlement.externalResult !== undefined ||
        entry.content.length !== 1
      ) {
        return yield* refuse(
          "An ordinary Task has no external result or private answer body.",
        )
      }
      return {
        ...touched,
        settlement: { ...settlement, entryRef: entry.entryId },
      }
    }
    return touched
  })
}

function readHeldTask(database: SqliteGatewayDatabaseService, taskId: string) {
  return readTaskRecordRow({ database, taskId }).pipe(
    Effect.mapError(journalPersistence("The Task row is unreadable.")),
  )
}

function storedOf(task: TaskRecord): StoredTask {
  return Struct.omit(task, ["attempts", "withheldAttempts"])
}

type TaskStateWrite = {
  local: TaskRecord | null
  readonly attemptsChanged: ReadonlySet<string> | undefined
  folded: TaskRecord | null
}

export class TaskStateWrites extends Context.Service<
  TaskStateWrites,
  ReadonlyMap<string, TaskStateWrite>
>()("@outer/distro/TaskStateWrites") {}

const PLACEMENT_COLUMNS = [
  "goalRevision",
  "dueAt",
  "status",
  "author",
  "resultRef",
  "resultRecordedAt",
  "resultOutcome",
  "awaitingApplication",
] as const

function placementChanges(
  row: TaskRow | null,
  placement: TaskRowPlacement,
): TaskRowPlacement {
  if (row === null) return placement
  return Struct.pick(
    placement,
    PLACEMENT_COLUMNS.filter(
      (column) =>
        placement[column] !== undefined && placement[column] !== row[column],
    ),
  )
}

type TaskOpeningStep = {
  readonly goal: AdmittedGoal
  readonly title: string | null
  readonly scope: TaskFolderScopeRevision
}

function taskOpeningOf(
  entry: JournalEntry,
  content: ReadonlyMap<string, FleetFactJsonValue>,
) {
  return Effect.gen(function* () {
    if (!opensItsRoot(entry)) return null
    const [, goalDigest, titleDigest, scopeDigest] = entry.content
    const goal = goalDigest === undefined ? undefined : content.get(goalDigest)
    const title =
      titleDigest === undefined ? undefined : content.get(titleDigest)
    const scope =
      scopeDigest === undefined ? undefined : content.get(scopeDigest)
    if (goal === undefined || title === undefined || scope === undefined)
      return null
    if (title !== null && typeof title !== "string")
      return yield* refuse("A root Task's opening carries its first title.")
    return {
      goal: yield* admittedGoalOf(goal),
      title,
      scope: yield* Schema.decodeUnknownEffect(TaskFolderScopeRevisionSchema)(
        scope,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A root Task's opening carries its first Folder scope.",
            cause,
          ),
        ),
      ),
    } satisfies TaskOpeningStep
  })
}

function foldWaitingTasks(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
  readonly spaceId: string
}): Effect.Effect<void, JournalRefusal | JournalPersistenceError> {
  return Effect.gen(function* () {
    const scope = journalSpaceScope(input.spaceId)
    const admitted = journalReadableRecordSchemaVersions(
      TASK_ADMITTED,
      TASK_KIND_VERSION,
    )
    const admissions = yield* readJournalEntries({
      database: input.database,
      scope,
      groups: ["conversation"],
      rootId: input.rootId,
      recordSchemaVersions: admitted,
    })
    const held = new Set(
      (yield* input.database.db
        .select({ taskId: taskRows.taskId })
        .from(taskRows)
        .where(eq(taskRows.rootId, input.rootId))
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence("The root Task's Tasks are unreadable."),
          ),
        )).map((row) => row.taskId),
    )
    for (const admission of admissions) {
      const subject = admission.subject
      if (subject === input.rootId || held.has(subject)) continue
      yield* Effect.suspend(() =>
        foldTaskStream({
          database: input.database,
          taskId: subject,
          spaceId: input.spaceId,
          fromAdmission: true,
        }),
      )
    }
  })
}

function treeRootPlace(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly spaceId: string
  readonly opening: TaskOpeningStep | null
}) {
  return Effect.gen(function* () {
    const opensRoot = input.task.taskId === input.task.rootRef.taskId
    if (!opensRoot) {
      const root = yield* input.database.db
        .select({ spaceId: taskRows.spaceId })
        .from(taskRows)
        .where(rootRowWhere(input.task.rootRef.taskId))
        .get()
        .pipe(
          Effect.mapError(
            journalPersistence("The Task's root Task is unreadable."),
          ),
        )
      if (root !== undefined)
        return root.spaceId === input.spaceId
          ? ("held" as const)
          : yield* refuse("A Task's stream names its root Task's one Space.")
    }
    const space = yield* input.database.db
      .select({ slug: outerUserSpaces.slug })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, input.spaceId))
      .get()
      .pipe(
        Effect.mapError(journalPersistence("The Task's Space is unreadable.")),
      )
    if (space === undefined) return "absent" as const
    return opensRoot && input.opening !== null
      ? ("opens" as const)
      : ("replica" as const)
  })
}

function writeTaskDependencyRows(
  database: SqliteGatewayDatabaseService,
  task: StoredTask,
  previous?: StoredTask,
  addedAt?: ReadonlyMap<string, string>,
) {
  return writeDependencyRows(database, {
    dependentTaskId: task.taskId,
    dependsOn: task.dependsOn,
    at: task.updatedAt,
    previous: previous?.dependsOn,
    addedAt,
  }).pipe(
    Effect.mapError(
      journalPersistence("The Task's dependency rows could not be folded."),
    ),
  )
}

function writeTaskRow(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly held: StoredTask | null
  readonly dependencyAddedAt: ReadonlyMap<string, string> | undefined
  readonly row: TaskRow | null
  readonly spaceId: string
  readonly opening: TaskOpeningStep | null
  readonly placement: TaskRowPlacement
  readonly attempts: TaskRecord["attempts"]
  readonly write: TaskStateWrite | undefined
}) {
  return Effect.gen(function* () {
    const task = yield* decodeRecord(input.task)
    if (task.identity.spaceId !== input.spaceId)
      return yield* refuse("A Task's stream names the Task's own Space.")
    const placement = placementChanges(input.row, {
      ...input.placement,
      dueAt: taskClockDueAt(task),
    })
    if (input.held !== null) {
      const written = yield* putTaskRow({
        database: input.database,
        task,
        held: input.held,
        placement,
      }).pipe(
        Effect.mapError(
          journalPersistence("The Task's row could not be written."),
        ),
      )
      if (
        input.dependencyAddedAt !== undefined ||
        !sameDependencies(input.held.dependsOn, task.dependsOn)
      )
        yield* writeTaskDependencyRows(
          input.database,
          task,
          input.held,
          input.dependencyAddedAt,
        )
      if (taskHistoryChanged(input.held, task))
        yield* announceHistoryStale(input.database, {
          taskIds: [task.taskId],
          content: [],
        })
      return { place: "held" as const, written }
    }
    const place = yield* treeRootPlace({ ...input, task })
    if (place === "absent" || place === "replica")
      return { place, written: undefined }
    yield* putTaskRow({
      database: input.database,
      task,
      held: null,
      placement,
    }).pipe(
      Effect.mapError(
        journalPersistence("The Task's row could not be admitted."),
      ),
    )
    yield* forgetSpaceTasks(input.database, task.identity.spaceId)
    yield* writeTaskDependencyRows(
      input.database,
      task,
      undefined,
      input.dependencyAddedAt,
    )
    if (place === "opens" && input.opening !== null)
      yield* foldTaskOpening({
        database: input.database,
        task,
        goal: input.opening.goal,
        scope: input.opening.scope,
      })
    yield* announceHistoryStale(input.database, {
      taskIds: [task.taskId],
      content: [],
    })
    if (place === "opens")
      yield* foldWaitingTasks({
        database: input.database,
        rootId: task.rootRef.taskId,
        spaceId: input.spaceId,
      })
    return { place: "held" as const, written: undefined }
  })
}

function spaceOf(
  entry: JournalEntry,
): Effect.Effect<string, ReturnType<typeof journalRefusal>> {
  return entry.scope.kind === "space"
    ? Effect.succeed(entry.scope.space.spaceId)
    : refuse("A Task entry is scoped to the Task's Space.")
}

function citedSettlement(
  database: SqliteGatewayDatabaseService,
  entry: JournalEntry,
  content: FleetFactJsonValue | undefined,
) {
  return Effect.gen(function* () {
    if (entry.kind !== TASK_SETTLED) return null
    const settlement = Schema.decodeUnknownOption(TaskSettlementSchema)(content)
    const answeredBy =
      settlement._tag === "Some" &&
      settlement.value.externalResult?.kind === "request"
        ? settlement.value.externalResult.answeredBy
        : undefined
    if (answeredBy?.kind !== "person") return null
    const cited = yield* readJournalEntry({
      database,
      entryId: answeredBy.settlementRef,
    }).pipe(Effect.catchTag("JournalRefusal", () => Effect.succeed(undefined)))
    if (cited === null) return null
    if (cited === undefined) return { kind: "unreadable" as const }
    const digest = cited.content[1]
    const body =
      digest === undefined
        ? undefined
        : (yield* readJournalContent({ database, digests: [digest] })).get(
            digest,
          )
    return { kind: "read" as const, entry: cited, body }
  })
}

function taskPurged(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly admission: JournalEntry
}) {
  return Effect.gen(function* () {
    const admitted = Schema.decodeUnknownOption(TaskAdmittedSchema)(
      input.admission.value,
    )
    if (Option.isNone(admitted)) return false
    const purges = yield* readJournalEntries({
      database: input.database,
      scope: journalSpaceScope(input.spaceId),
      groups: ["conversation"],
      subject: admitted.value.rootId,
      recordSchemaVersions: taskPurgeVersions(),
    })
    return purges.some((purge) =>
      purgeIncludesTask(purge, input.admission.subject),
    )
  })
}

function streamRevisionsBefore(
  input: {
    readonly database: SqliteGatewayDatabaseService
    readonly taskId: string
    readonly spaceId: string
  },
  incoming: ReadonlyArray<JournalEntry>,
) {
  return readObjectStream({
    database: input.database,
    scope: journalSpaceScope(input.spaceId),
    groups: ["conversation"],
    subject: input.taskId,
    readable: (group) => group === "conversation",
  }).pipe(
    Effect.map((stream) => {
      const arriving = new Set(incoming.map((entry) => entry.entryId))
      return stream.filter(
        (entry) =>
          entry.kind === TASK_REVISED &&
          entry.subject === input.taskId &&
          !arriving.has(entry.entryId),
      )
    }),
  )
}

function withoutRevision(task: StoredTask): StoredTask {
  const {
    currentRevision: _revision,
    withheldRevisionSequence: _withheld,
    ...unrevised
  } = task
  return unrevised
}

function revisionsLeaveTheSequence(
  held: StoredTask,
  incoming: ReadonlyArray<JournalEntry>,
) {
  let published = publishedRevisionSequence(held)
  for (const entry of incoming) {
    if (
      entry.kind !== TASK_REVISED ||
      entry.entryId === held.currentRevision?.settlement.entryRef
    )
      continue
    const revised = Schema.decodeUnknownOption(TaskRevisedSchema)(entry.value)
    if (Option.isNone(revised)) continue
    if (revised.value.sequence !== published + 1) return true
    published = revised.value.sequence
  }
  return false
}

type TaskRefold = {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly spaceId: string
}

export const recordsForTaskRefold = (input: TaskRefold) =>
  readObjectStream({
    database: input.database,
    scope: journalSpaceScope(input.spaceId),
    groups: ["conversation"],
    subject: input.taskId,
    readable: (group) => group === "conversation",
  })

export const refoldTaskFromRecordsInEffect = (
  input: TaskRefold & {
    readonly stream?: ReadonlyArray<JournalEntry>
  },
) =>
  Effect.gen(function* () {
    const stream = input.stream ?? (yield* recordsForTaskRefold(input))
    const refused: Array<RefusedByItsStream> = []
    yield* foldTaskSteps({
      database: input.database,
      taskId: input.taskId,
      spaceId: input.spaceId,
      entries: stream,
      attemptRows: true,
      fromAdmission: true,
      refused,
    })
    const skipped = new Set(refused.map((entry) => entry.recordId))
    if (skipped.size > 0 && stream[0] !== undefined) {
      const owner = leadOwnerId(stream[0].record.body.owner)
      const [progress] = yield* taskProgressFor(input.database, owner, [
        input.taskId,
      ])
      const head = yield* taskHead(input.database, owner, input.taskId)
      if (
        head === null ||
        progress === undefined ||
        stream.some(
          (entry) =>
            skipped.has(entry.entryId) &&
            (entry.revision ?? head) > progress.takenThrough,
        )
      )
        return yield* journalRefusal(
          "awaits_record",
          "The Task is missing earlier history needed to decide these records in the lead's order.",
        )
      yield* setAsideRefusedRows(input.database, [...skipped])
    }
    return {
      stream: stream.filter((entry) => !skipped.has(entry.entryId)),
      refused,
    }
  })

type RefusedByItsStream = {
  readonly recordId: string
  readonly kind: string
  readonly message: string
}

const refusedHere = <A, E, R>(
  refused: Array<RefusedByItsStream> | undefined,
  entry: JournalEntry,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<Option.Option<A>, E, R> =>
  refused === undefined
    ? Effect.map(effect, Option.some)
    : effect.pipe(
        Effect.map(Option.some),
        Effect.catchIf(
          (failure: E): failure is E & JournalRefusal =>
            failure instanceof JournalRefusal &&
            failure.code === "domain_refused",
          (failure) =>
            Effect.sync(() => {
              refused.push({
                recordId: entry.entryId,
                kind: entry.kind,
                message: failure.message,
              })
              return Option.none<A>()
            }),
        ),
      )

function foldTaskSteps(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly spaceId: string
  readonly entries: ReadonlyArray<JournalEntry>
  readonly attemptRows: boolean
  readonly fromAdmission?: boolean
  readonly extendsStream?: boolean
  readonly revisionsInStreamOrder?: boolean
  readonly refused?: Array<RefusedByItsStream>
}) {
  return Effect.gen(function* () {
    const isTaskEntry = (entry: JournalEntry) =>
      entry.group === "conversation" &&
      entry.subject === input.taskId &&
      taskRowKinds.has(entry.kind)
    const incoming = input.entries.filter(isTaskEntry)
    if (incoming.length === 0) return
    const held = yield* readHeldTask(input.database, input.taskId)
    const existing = held === null ? null : storedOf(held.record)
    const outOfStep =
      input.extendsStream === true &&
      existing !== null &&
      revisionsLeaveTheSequence(existing, incoming)
    const earlierRevisions = outOfStep
      ? yield* streamRevisionsBefore(input, incoming)
      : []
    const revisionsInStreamOrder =
      outOfStep || (input.revisionsInStreamOrder === true && existing !== null)
    const following =
      (existing !== null && input.fromAdmission !== true) ||
      incoming[0]?.kind === TASK_ADMITTED
        ? incoming
        : yield* Effect.gen(function* () {
            const chain = yield* readObjectStream({
              database: input.database,
              scope: journalSpaceScope(input.spaceId),
              groups: ["conversation"],
              subject: input.taskId,
              readable: (group) => group === "conversation",
            })
            const known = new Set(incoming.map((entry) => entry.entryId))
            return [
              ...chain.filter(
                (entry) => isTaskEntry(entry) && !known.has(entry.entryId),
              ),
              ...incoming,
            ]
          })
    const baseEntries = [...earlierRevisions, ...following]
    const admission = baseEntries.find((entry) => entry.kind === TASK_ADMITTED)
    const titleEntries =
      input.fromAdmission === true && admission !== undefined
        ? yield* readTaskTitleEntries({
            database: input.database,
            opening: admission,
          })
        : []
    const entryOrder = (entry: JournalEntry) =>
      entry.revision ?? RECORD_PENDING_POSITION + entry.log.sequence
    const entries =
      titleEntries.length === 0
        ? baseEntries
        : [...baseEntries, ...titleEntries].toSorted(
            (left, right) => entryOrder(left) - entryOrder(right),
          )
    const content = yield* readJournalContent({
      database: input.database,
      digests: entries.flatMap((entry) => entry.content),
    })
    if (
      admission !== undefined &&
      contentOf(content, admission) === undefined &&
      !contentWithheld(admission) &&
      (yield* taskPurged({
        database: input.database,
        spaceId: input.spaceId,
        admission,
      }))
    )
      return
    const stamp = addTaskReadSpaces({
      database: input.database,
      taskId: input.taskId,
      spaceIds: combineReadRestrictions(
        ...entries.map((entry) =>
          journalDisclosureRestriction(entry.disclosure),
        ),
      ),
    })
    const writes = yield* Effect.serviceOption(TaskStateWrites)
    const write = Option.isSome(writes)
      ? writes.value.get(input.taskId)
      : undefined
    const local =
      input.fromAdmission === true || held === null
        ? null
        : (write?.local ?? null)
    if (write !== undefined) write.local = null
    const startedFrom =
      input.fromAdmission === true
        ? null
        : local === null
          ? existing
          : storedOf(local)
    let record: StoredTask | null =
      revisionsInStreamOrder && startedFrom !== null
        ? withoutRevision(startedFrom)
        : startedFrom
    const dependencyAddedAt = input.fromAdmission
      ? new Map<string, string>()
      : undefined
    const replayEnded = input.fromAdmission ? new Set<string>() : undefined
    let attempts: ReadonlyArray<TaskAttemptRef> =
      input.fromAdmission === true
        ? []
        : (local?.attempts ?? held?.record.attempts ?? [])
    const written = new Set<string>()
    let withheldAttemptFolded = false
    let release: TaskRowRelease = input.fromAdmission
      ? {
          author: null,
          resultRef: null,
          resultRecordedAt: null,
          resultOutcome: null,
          awaitingApplication: false,
        }
      : {}
    let opening: TaskOpeningStep | null = null
    const goalRevisions = new Map<string, number>()
    const earlierGoalChanges =
      entries === incoming &&
      existing !== null &&
      incoming.some((entry) => entry.kind === TASK_GOAL_REVISED)
        ? yield* readJournalEntries({
            database: input.database,
            scope: journalSpaceScope(input.spaceId),
            groups: ["conversation"],
            subject: input.taskId,
            recordSchemaVersions: journalReadableRecordSchemaVersions(
              TASK_GOAL_REVISED,
              TASK_KIND_VERSION,
            ),
          })
        : []
    for (const entry of [...earlierGoalChanges, ...entries]) {
      if (entry.kind === TASK_GOAL_REVISED) {
        const revised = Schema.decodeUnknownOption(TaskGoalRevisedSchema)(
          entry.value,
        )
        if (Option.isSome(revised))
          goalRevisions.set(revised.value.revisionId, revised.value.revision)
      }
      if (entry.kind === TASK_ADMITTED) {
        const admitted = Schema.decodeUnknownOption(
          Schema.Struct({ goalRef: TaskGoalRefSchema }),
        )(contentOf(content, entry))
        if (Option.isSome(admitted))
          goalRevisions.set(admitted.value.goalRef.revisionId, 1)
      }
    }
    const attemptOf = (taskId: string, attemptId: string) => {
      const held =
        taskId === input.taskId
          ? attempts.find((attempt) => attempt.attemptId === attemptId)
          : undefined
      return held !== undefined ||
        (input.fromAdmission === true && taskId === input.taskId)
        ? Effect.succeed(held)
        : readAttemptView({
            database: input.database,
            taskId,
            attemptId,
          }).pipe(
            Effect.mapError(
              journalPersistence("The Task's Attempt row is unreadable."),
            ),
          )
    }
    const seenTitles: Array<JournalEntry> = []
    for (const entry of entries) {
      if (entry.group === "task_settings" && entry.kind === TASK_TITLE_SET) {
        seenTitles.push(entry)
        if (record !== null && admission !== undefined) {
          const kept = yield* keptTitle(admission, seenTitles)
          const title = yield* titleText(content, kept.entry).pipe(
            Effect.option,
          )
          if (Option.isSome(title)) {
            const nextRecord =
              title.value === null
                ? Struct.omit(record, ["title"])
                : { ...record, title: title.value }
            yield* rememberTaskProjection(
              input.database,
              entry.entryId,
              record,
              nextRecord,
              true,
            ).pipe(
              Effect.mapError(
                journalPersistence(
                  "The Task title checkpoint state could not be recorded.",
                ),
              ),
            )
            record = nextRecord
          }
        }
        continue
      }
      const body = contentOf(content, entry)
      if (entry.kind === TASK_ADMITTED)
        opening = yield* taskOpeningOf(entry, content)
      const resultDigest = entry.content[1]
      const applied = yield* refusedHere(
        input.refused,
        entry,
        applyTaskEntry(record, {
          attemptOf,
          goalRevisions,
          spaceId: input.spaceId,
          authorPersonId:
            entry.kind === TASK_ADMITTED && body === undefined
              ? entryPersonOf(entry)
              : null,
          entry,
          content: body,
          resultBody:
            resultDigest === undefined ? undefined : content.get(resultDigest),
          cited: yield* citedSettlement(input.database, entry, body),
          inStreamOrder:
            revisionsInStreamOrder ||
            (input.fromAdmission === true &&
              entries[0]?.kind === TASK_ADMITTED),
        }),
      )
      if (Option.isNone(applied)) continue
      if (input.attemptRows && isAttemptEntry(entry)) {
        const attempted = yield* refusedHere(
          input.refused,
          entry,
          foldAttemptRow({
            database: input.database,
            entry,
            content,
            replayEnded,
          }),
        )
        if (Option.isNone(attempted)) continue
        const folded = attempted.value
        if (folded.kind === "written") {
          written.add(folded.attemptId)
          const view = folded.view
          const listed = attempts.some(
            (attempt) => attempt.attemptId === folded.attemptId,
          )
          if (view === null) withheldAttemptFolded = true
          else if (!listed) attempts = [...attempts, view]
          else if (!folded.started)
            attempts = attempts.map((attempt) =>
              attempt.attemptId === view.attemptId ? view : attempt,
            )
        }
      }
      if (applied.value !== null)
        yield* rememberTaskProjection(
          input.database,
          entry.entryId,
          record,
          applied.value,
          input.fromAdmission === true,
        ).pipe(
          Effect.mapError(
            journalPersistence(
              "The Task checkpoint state could not be recorded.",
            ),
          ),
        )
      if (
        dependencyAddedAt !== undefined &&
        applied.value !== null &&
        record?.dependsOn !== applied.value.dependsOn
      ) {
        const present = new Set(applied.value.dependsOn.map(dependencyKey))
        for (const source of dependencyAddedAt.keys())
          if (!present.has(source)) dependencyAddedAt.delete(source)
        for (const source of present)
          if (!dependencyAddedAt.has(source))
            dependencyAddedAt.set(source, applied.value.updatedAt)
      }
      record = applied.value
      release = { ...release, ...(yield* releaseOfEntry(entry)) }
    }
    if (local !== null && held !== null)
      yield* writeAttemptViews({
        database: input.database,
        spaceId: input.spaceId,
        attempts: local.attempts.filter(
          (attempt) => !written.has(attempt.attemptId),
        ),
        held: held.record.attempts,
        changed: write?.attemptsChanged,
      }).pipe(
        Effect.mapError(
          journalPersistence("The Task's Attempt views could not be written."),
        ),
      )
    if (record === null) return
    const listed: TaskAttempts = withheldAttemptFolded
      ? ((yield* readTaskAttempts({
          database: input.database,
          taskIds: [input.taskId],
        }).pipe(
          Effect.mapError(
            journalPersistence("The Task's Attempt rows are unreadable."),
          ),
        )).get(input.taskId) ?? { attempts: [] })
      : {
          attempts: [...attempts],
          ...((local ?? held?.record)?.withheldAttempts === undefined
            ? {}
            : { withheldAttempts: (local ?? held?.record)?.withheldAttempts }),
        }
    const task: TaskRecord = { ...record, ...listed }
    const goalRevision = goalRevisions.get(record.goalRef.revisionId)
    const status = yield* statusOfTaskInCommit({
      database: input.database,
      task: yield* withoutAttemptsLetGoHere(input.database, task).pipe(
        Effect.mapError(
          journalPersistence("The Task's let-go Attempts are unreadable."),
        ),
      ),
    })
    const { place, written: writtenRow } = yield* writeTaskRow({
      database: input.database,
      task: record,
      held: existing,
      dependencyAddedAt,
      row: held?.row ?? null,
      spaceId: input.spaceId,
      opening,
      placement:
        goalRevision === undefined
          ? { status, ...release }
          : { status, ...release, goalRevision },
      attempts: task.attempts,
      write,
    })
    if (place === "absent") return
    if (record.settlement?.lifecycle === "terminal") {
      if (record.settlement.terminalOutcome?.kind === "canceled")
        yield* endAttemptsLeftOpenOnCanceledTasks(input.database, [
          input.taskId,
        ]).pipe(
          Effect.mapError(
            journalPersistence(
              "The canceled Task's Attempts that ran elsewhere could not be ended here.",
            ),
          ),
        )
      yield* releaseTaskPlaceVms(
        input.database,
        input.taskId,
        Date.parse(record.updatedAt),
      ).pipe(
        Effect.mapError(
          journalPersistence(
            "The settled Task's VM holds could not be released here.",
          ),
        ),
      )
      yield* retractTaskFolderBindings(input.database, {
        taskId: input.taskId,
        status: "released",
        retireEditCopies: true,
        at: record.updatedAt,
      }).pipe(
        Effect.mapError(
          journalPersistence(
            "The settled Task's Folder bindings and edit copies could not be released here.",
          ),
        ),
      )
    }
    yield* stamp
    const projected = yield* projectRequestTask({
      rebuilding: input.fromAdmission,
      database: input.database,
      task: record,
      spaceId: input.spaceId,
    })
    if (place === "replica" && !projected) return
    if (write !== undefined && held !== null)
      write.folded = {
        ...(yield* storedTaskOfRow(
          input.database,
          writtenRow ?? {
            ...held.row,
            ...taskRowValues(yield* decodeRecord(record)),
          },
        ).pipe(
          Effect.mapError(
            journalPersistence("The folded Task does not decode."),
          ),
        )),
        ...listed,
      }
    yield* announceTaskCommit(input.database, input.taskId)
  })
}

function foldTaskStream(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly spaceId: string
  readonly fromAdmission?: boolean
}) {
  return Effect.gen(function* () {
    const chain = yield* readObjectStream({
      database: input.database,
      scope: journalSpaceScope(input.spaceId),
      groups: ["conversation"],
      subject: input.taskId,
      readable: (group) => group === "conversation",
    })
    yield* foldTaskSteps({ ...input, entries: chain, attemptRows: true })
  })
}

const TASK_RECORD_GROUP = "conversation"

const onTaskStream = {
  version: TASK_KIND_VERSION,
  group: TASK_RECORD_GROUP,
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  replayContent: (entry: JournalEntry) =>
    contentWithheld(entry) ? [] : entry.content,
  fold: ({
    entry,
    stream,
    database,
  }: {
    readonly entry: JournalEntry
    readonly stream: ReadonlyArray<JournalEntry>
    readonly database: SqliteGatewayDatabaseService
  }) =>
    spaceOf(entry).pipe(
      Effect.flatMap((spaceId) =>
        foldTaskSteps({
          database,
          taskId: entry.subject,
          spaceId,
          entries: stream.length === 0 ? [entry] : stream,
          attemptRows: stream.length === 0 || isAttemptEntry(entry),
          revisionsInStreamOrder: stream.some(
            (chained) =>
              chained.kind === TASK_ADMITTED &&
              chained.subject === entry.subject,
          ),
        }),
      ),
    ),
  extend: ({
    entry,
    database,
  }: {
    readonly entry: JournalEntry
    readonly database: SqliteGatewayDatabaseService
  }) =>
    spaceOf(entry).pipe(
      Effect.flatMap((spaceId) =>
        Effect.gen(function* () {
          const earlier =
            entry.revision !== null &&
            (yield* taskRecordBetween(
              database,
              spaceId,
              entry.subject,
              entry.revision,
            ).pipe(
              Effect.mapError(
                journalPersistence(
                  "The Task's applied revisions could not be read.",
                ),
              ),
            ))
          const entries = earlier
            ? yield* readObjectStream({
                database,
                scope: journalSpaceScope(spaceId),
                groups: ["conversation"],
                subject: entry.subject,
              })
            : [entry]
          yield* foldTaskSteps({
            database,
            taskId: entry.subject,
            spaceId,
            entries,
            attemptRows: true,
            extendsStream: !earlier,
            fromAdmission: earlier,
          })
        }),
      ),
    ),
  resetFold: (_database: SqliteGatewayDatabaseService) => Effect.void,
} as const

function oneContent(entry: JournalEntry) {
  return entry.content.length === 1 && entry.changes.length === 0
}

export const taskAdmittedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_ADMITTED,
  consumer:
    "The Task row on every computer holding the Task's Space (so a peer lists, places and reads the Task and derives its status), the Task's initial goal (which its Attempts freeze and its check is judged against), the person who asks who created this Task, with what goal and whether it is reviewed, and the check that the seat holder's row names the admitted Task and root Task. A root Task's admission is its opening: it carries the root Task's first title, which the root Task's retitles and rewinds build on, and the Folder scope the root Task was opened with, so every computer holding the Space places, lists and reads the root Task.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next starts from the admitted Task and its first goal, and every computer holding the Space lists, places and reads the Task while the one that admitted it is asleep.",
  },
  schema: TaskAdmittedSchema,
  validate: ({ entry, value }) =>
    entry.content.length === (value.rootId === entry.subject ? 4 : 2) &&
    entry.changes.length === 0 &&
    entry.stream !== null &&
    value.rootId.length > 0
      ? Effect.void
      : refuse(
          "A Task's admission carries its admitted record and its initial goal, and a root Task's also carries its first title and Folder scope.",
        ),
  admitted: ({ entry, value, database }) =>
    value.rootId !== entry.subject
      ? Effect.void
      : readJournalEntries({
          database,
          scope: entry.scope,
          groups: [entry.group],
          subject: entry.subject,
        }).pipe(
          Effect.flatMap((entries) =>
            entries.some(
              (earlier) =>
                earlier.kind === TASK_ADMITTED &&
                earlier.entryId !== entry.entryId,
            )
              ? refuse(
                  "A root Task opens once, with the first admission on its stream.",
                )
              : Effect.void,
          ),
        ),
  summary: ({ value }) => `Admitted the Task into root Task ${value.rootId}.`,
})

const TaskGraphRevisedSchema = Schema.Struct({
  revision: TaskResponsibilityGraphRevisionSchema,
})

const taskGraphRevisedKind = defineJournalKind({
  version: TASK_GRAPH_REVISED_VERSION,
  group: TASK_RECORD_GROUP,
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  kind: TASK_GRAPH_REVISED,
  schema: TaskGraphRevisedSchema,
  consumer:
    "The chain of a root Task's graph revisions on every computer holding its Space: this entry on the root's own stream has one writer, the computer holding the root, so a tree's graph never forks, and a computer that takes the root continues the same chain and sees what was already admitted.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the root Task next continues the same chain of graph revisions, so the tree never forks while the computer that held it is away.",
  },
  validate: ({ entry, value }) =>
    value.revision.rootId === entry.subject &&
    entry.content.length === 0 &&
    entry.changes.length === 0 &&
    entry.stream !== null
      ? Effect.void
      : refuse(
          "A graph revision is recorded on its own root Task's stream and carries nothing else.",
        ),
  summary: ({ value }) => `Recorded graph revision ${value.revision.revision}.`,
  fold: ({ entry, value, database }) =>
    priorRowDiverged(database, value.revision).pipe(
      Effect.flatMap((diverged) =>
        diverged
          ? Effect.fail(
              new Error(
                "The graph revision this one follows is held here as this computer wrote it, which the lead set aside for another; it is kept once that one is undone here.",
              ),
            )
          : keepGraphRevision(database, value.revision),
      ),
      Effect.andThen(announceTaskCommit(database, entry.subject)),
      Effect.andThen(
        Effect.forEach(
          value.revision.mutations.flatMap((mutation) =>
            mutation.kind === "admit_task" ||
            mutation.kind === "admit_replay_task"
              ? [mutation.goalRef.taskId]
              : [],
          ),
          (taskId) => announceTaskCommit(database, taskId),
          { discard: true },
        ),
      ),
      Effect.mapError(
        journalPersistence("The root Task's graph revision was not kept."),
      ),
    ),
  resetFold: () => Effect.void,
})

export const keepGraphWithoutSetAside = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
  readonly setAside: {
    readonly recordSchemaVersion: string
    readonly revisionId: string | null
    readonly contentAddress: string | null
  }
  readonly entries: ReadonlyArray<JournalEntry>
}) =>
  Effect.gen(function* () {
    const { revisionId, contentAddress } = input.setAside
    if (
      revisionId === null ||
      contentAddress === null ||
      !journalReadableRecordSchemaVersions(
        TASK_GRAPH_REVISED,
        TASK_GRAPH_REVISED_VERSION,
      ).includes(input.setAside.recordSchemaVersion)
    )
      return false
    const effective = input.entries.flatMap((entry) => {
      if (entry.kind !== TASK_GRAPH_REVISED || entry.subject !== input.rootId)
        return []
      const revised = Schema.decodeUnknownOption(TaskGraphRevisedSchema)(
        entry.value,
      )
      return Option.isSome(revised) ? [revised.value.revision] : []
    })
    if (
      effective.some(
        (revision) =>
          revision.revisionId === revisionId &&
          revision.contentAddress === contentAddress,
      )
    )
      return false
    yield* forgetSetAsideGraphRevisions(input.database, {
      rootId: input.rootId,
      effective,
    })
    for (const revision of effective)
      yield* keepGraphRevision(input.database, revision)
    return true
  })

export const taskAttemptedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_ATTEMPTED,
  replayContent: (entry) =>
    contentWithheld(entry) ? [] : entry.content.slice(0, 1),
  consumer:
    "A Task's Attempts on every computer: its derived status is running while an Attempt is live and stopped after a stop; the control loop deciding whether the Task settles or fails; the single resume of a dependent (the Attempt names what it consumed); and the person who asks when each try started and how it ended.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next knows each try that started and how it ended, so it neither repeats an ended one nor resumes a dependent twice, and every computer holding the Space shows them while the one that ran them is asleep.",
  },
  schema: TaskAttemptedSchema,
  validate: ({ entry, value }) =>
    entry.changes.length === 0 &&
    (value.ended === null
      ? entry.content.length === 1
      : entry.content.length >= 1)
      ? Effect.void
      : refuse(
          "An Attempt entry carries the Attempt as it started or ended, followed only by the stored values its ended Attempt hands on by reference.",
        ),
  summary: ({ value }) =>
    value.ended === null
      ? `Started Attempt ${value.attemptId}.`
      : `Attempt ${value.attemptId} ${value.ended === "stopped" ? "was stopped" : value.ended}.`,
})

export function stoppedAttemptOf(entry: {
  readonly kind: string
  readonly value: unknown
}) {
  if (entry.kind !== TASK_ATTEMPTED) return null
  const attempted = Schema.decodeUnknownOption(TaskAttemptedSchema)(entry.value)
  return Option.isSome(attempted) && attempted.value.ended === "stopped"
    ? attempted.value.attemptId
    : null
}

const taskDependedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_DEPENDED,
  consumer:
    "The Tasks this Task waits on after its admission (a parent depending on the children it created), its derived status waiting on N Tasks on every computer, and its single resume when they settle.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next waits on the same Tasks and resumes it once when they settle.",
  },
  schema: TaskDependedSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse("A dependency entry carries its edges in its value."),
  summary: ({ value }) =>
    `Waits on ${value.dependsOn.length === 1 ? "1 more Task" : `${value.dependsOn.length} more Tasks`}.`,
})

const taskDependencyDroppedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_DEPENDENCY_DROPPED,
  consumer:
    "The waits removed from a Task when one arriving from the paired computer closed a cycle, on every computer, so both computers drop the same wait and its dependent stops waiting on it.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next drops the same wait, so the Task does not wait on a cycle again.",
  },
  schema: TaskDependencyDroppedSchema,
  validate: ({ entry }) =>
    entry.content.length === 0 && entry.changes.length === 0
      ? Effect.void
      : refuse("A dropped dependency entry carries its edges in its value."),
  summary: ({ value }) =>
    `No longer waits on ${value.dropped.map((dependency) => dependency.taskId).join(", ")}.`,
})

const taskUpdatedKind = defineJournalKind({
  ...onTaskStream,
  version: TASK_UPDATED_VERSION,
  kind: TASK_UPDATED,
  schema: TaskUpdatedSchema,
  consumer:
    "The Task's definition and title on every computer after an authorized change, which its own row and record take from this entry alone: who runs it once its first start chooses, where its next Attempt runs after update_task's move, what a declared root follows from its Space's declaration, the grants, lineage and landing notes added to it; and the person who asks what changed on a Task, when and why.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next runs it by its latest definition, where to run it included, and every computer holding the Space shows what changed while the one that changed it is asleep.",
  },
  validate: ({ entry, value }) =>
    entry.content.length === 0 &&
    entry.changes.length === 0 &&
    (Object.keys(value.changed).length > 0 || value.removed.length > 0)
      ? Effect.void
      : refuse("A Task update carries the fields it changes in its value."),
  summary: ({ value }) =>
    `Updated ${[...Object.keys(value.changed), ...value.removed].join(", ")} on the Task${value.reason === undefined ? "." : `: ${value.reason}`}`,
  admitted: ({ entry, value, database }) =>
    value.reason !== ASK_SHOWN_REASON ||
    shownByOf(value.changed.metadata) === undefined
      ? Effect.void
      : enqueueCommand(database, {
          commandId: shownChannelCardCommandId(entry.subject),
          kind: CHANNEL_CARD_COMMAND,
          sourceEntryId: entry.entryId,
          sourceTaskId: entry.subject,
          target: entry.subject,
          payload: { requestTaskId: entry.subject },
        }).pipe(
          Effect.mapError((cause) =>
            journalRefusal(
              "domain_refused",
              "The shown request could not be queued to be shown in the chat it came from.",
              cause,
            ),
          ),
        ),
})

const TASK_LATE_DECISION = "task.late-decision"
const TASK_WINDOW_ENTRIES_COMMAND = "task.window-entries"

const TaskLateDecisionSchema = Schema.Struct({
  taskId: Text,
  recoveryId: Text,
  decisions: Schema.Array(FleetSeatLateDecisionDispositionSchema),
  merged: Schema.Array(
    Schema.Struct({
      entryId: Text,
      group: Text,
      recordSchemaVersion: Text,
      author: JournalActorSchema,
      value: FleetFactJsonValueSchema,
      content: Schema.Array(Text),
    }),
  ),
})

export const taskLateDecisionKind = defineJournalKind({
  kind: TASK_LATE_DECISION,
  version: 1,
  group: "task_settings",
  scope: "space",
  disclosure: "private",
  consumer:
    "The person who asks what a computer did with a Task after another computer took it over: each decision it made on the Task that the take-over set aside, as rejected or as an Attempt whose effects may have reached the outside, and the turns and replies it recorded, which the computer that holds the Task records again; and the computer that holds the Task, which releases the Task's parked return once it is recorded.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows what a computer did with a Task after it was taken over, and the computer holding the Task records those turns again, while the computer that made them is away.",
  },
  schema: TaskLateDecisionSchema,
  subject: (value) => Effect.succeed(value.taskId),
  validate: ({ entry, value }) => {
    const carried = value.merged.flatMap((merged) => merged.content)
    return entry.changes.length === 0 &&
      entry.content.length === carried.length &&
      carried.every((digest, at) => entry.content[at] === digest)
      ? Effect.void
      : refuse(
          "A late decision names the decisions and their dispositions in its value, and carries the content of each turn and reply it records again, in the order its value names them.",
        )
  },
  summary: ({ value }) =>
    `This computer came back after the Task was taken over: ${value.decisions.length} of its decisions were set aside${value.decisions.some((decision) => decision.disposition === "external_effect_uncertain") ? ", including an Attempt that may have reached the outside" : ""}, and ${value.merged.length} of its turns and replies are recorded again where the Task is held.`,
  admitted: ({ entry, value, database }) =>
    value.merged.length === 0
      ? Effect.void
      : enqueueCommand(database, {
          commandId: `${TASK_WINDOW_ENTRIES_COMMAND}:${entry.entryId}`,
          kind: TASK_WINDOW_ENTRIES_COMMAND,
          sourceEntryId: entry.entryId,
          sourceTaskId: entry.subject,
          target: entry.subject,
          payload: {},
        }).pipe(
          Effect.mapError((cause) =>
            journalRefusal(
              "domain_refused",
              "The turns a late decision names could not be queued to be recorded again.",
              cause,
            ),
          ),
        ),
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

export const taskSettledKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_SETTLED,
  consumer:
    "The Task's final disposition on every computer (settled, failed or canceled, and the check it relied on), the dependents that resume or learn they can never be satisfied, and the person who asks how the Task ended.",
  continuity: {
    reader: "seat-successor",
    why: "The Task's dependents resume, or learn they never can, on whichever computer holds them, and every computer holding the Space shows how the Task ended while the one that settled it is asleep.",
  },
  schema: TaskSettledSchema,
  validate: ({ entry }) =>
    (entry.content.length === 1 || entry.content.length === 2) &&
    entry.changes.length === 0
      ? Effect.void
      : refuse(
          "A Task's settlement carries the settlement as its one content object.",
        ),
  summary: ({ value }) =>
    value.outcome === "succeeded"
      ? "Settled the Task."
      : value.outcome === "failed"
        ? "The Task failed."
        : "Canceled the Task.",
})

export const taskRequestedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_REQUESTED,
  schema: Schema.Struct({ requestId: Text }),
  consumer:
    "The request Task's addressed person and asking author read its private body; interaction surfaces rebuild their view from this Task entry.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the request Task's seat next rebuilds the question from it, and the asked person reads it on any of their computers while the asking one is asleep.",
  },
  validate: ({ entry }) =>
    oneContent(entry)
      ? Effect.void
      : refuse(
          "A request Task carries its private request body as one content object.",
        ),
  summary: () => "Asked the addressed person to respond.",
  admitted: ({ entry, database }) =>
    enqueueCommand(database, {
      commandId: channelCardCommandId(entry.subject),
      kind: CHANNEL_CARD_COMMAND,
      sourceEntryId: entry.entryId,
      sourceTaskId: entry.subject,
      target: entry.subject,
      payload: { requestTaskId: entry.subject },
    }).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "domain_refused",
          "The request could not be queued to be shown in the chat it came from.",
          cause,
        ),
      ),
    ),
})

export const taskRequestAppliedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_REQUEST_APPLIED,
  schema: RequestAppliedSchema,
  consumer:
    "The asking Task's single resume, which waits until the domain that asked has applied what the answer permits and carries its typed refusal when it could not; and the person who asks why an approval did not take effect.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the asking Task's seat next resumes it once, with the refusal when the answer could not be applied, even while the computer that applied it is away.",
  },
  validate: ({ entry, value }) =>
    entry.changes.length === 0 &&
    (contentWithheld(entry) && value.refusal !== null
      ? entry.content.length === 1 &&
        value.refusal.message === WITHHELD_REFUSAL_MESSAGE
      : entry.content.length === 0)
      ? Effect.void
      : refuse(
          "A request's applied entry carries its outcome in its value, or its refusal in one content object when the request is restricted.",
        ),
  summary: ({ value }) =>
    value.refusal === null
      ? "Applied what the answer permits."
      : `Refused what the answer permits: ${value.refusal.message}`,
})

export const taskRevisedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_REVISED,
  schema: TaskRevisedSchema,
  replayContent: (entry) =>
    contentWithheld(entry) ? [] : entry.content.slice(0, 1),
  collectibleBody: (entry) =>
    entry.content[1] !== entry.content[0] ? entry.content[1] : undefined,
  consumer:
    "Dependents compare a standing Task's published results; replay restores its current revision while retaining collectible output bodies separately.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the standing Task's seat next restores its current revision, and its dependents compare the published results on whichever computer holds them.",
  },
  validate: ({ entry }) =>
    (entry.content.length === 1 || entry.content.length === 2) &&
    entry.changes.length === 0
      ? Effect.void
      : refuse("A revision carries its metadata and optional output body."),
  summary: ({ value }) => `Published standing revision ${value.sequence}.`,
})

export const taskWebhookConfiguredKind = defineJournalKind({
  ...onTaskStream,
  version: 3,
  kind: TASK_WEBHOOK_CONFIGURED,
  schema: TaskWebhookConfiguredSchema,
  consumer:
    "The standing Task's webhook declaration and trigger index follow authorized configuration changes across paired computers.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the standing Task's seat next, and the computer that receives its events, follow its webhook declaration while the one that configured it is away.",
  },
  validate: ({ entry }) =>
    entry.changes.length === 0 && entry.content.length === 0
      ? Effect.void
      : refuse("A webhook configuration carries no secret content."),
  summary: ({ value }) => `Configured webhook ${value.trigger.key}.`,
})

export const taskWebhookConnectionRevealedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_WEBHOOK_CONNECTION_REVEALED,
  schema: TaskWebhookRotatedSchema,
  consumer:
    "The person can audit release of a webhook sender credential without recording its value.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows when a webhook sender credential was released, while the computer that released it is away.",
  },
  validate: ({ entry }) =>
    entry.changes.length === 0 && entry.content.length === 0
      ? Effect.void
      : refuse("A connection receipt carries no secret content."),
  summary: ({ value }) =>
    `Revealed webhook ${value.trigger} connection details.`,
})

export const taskWebhookRotatedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_WEBHOOK_ROTATED,
  schema: TaskWebhookRotatedSchema,
  consumer:
    "The person can audit webhook credential rotation without recording the credentials in the Task Journal.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows when the webhook's credentials were rotated, while the computer that rotated them is away.",
  },
  validate: ({ entry }) =>
    entry.changes.length === 0 && entry.content.length === 0
      ? Effect.void
      : refuse("A rotation receipt carries no secret content."),
  summary: ({ value }) => `Rotated webhook ${value.trigger} credentials.`,
})

export const taskTriggeredKind = defineJournalKind({
  ...onTaskStream,
  version: 2,
  kind: TASK_TRIGGERED,
  schema: TaskTriggeredSchema,
  consumer:
    "The Attempt a trigger event starts, which reads the event as its input; a schedule's next time, which the Task clock sleeps until; and the person who asks what fired a run, or whether a schedule time was skipped.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next reads the event a run started from and sleeps until the schedule's next time, so no run is lost or repeated while the computer that fired it is away.",
  },
  validate: ({ entry }) =>
    oneContent(entry)
      ? Effect.void
      : refuse("A trigger entry carries its event as one content object."),
  summary: ({ value }) =>
    value.outcome === "fired"
      ? `Trigger ${value.trigger} fired.`
      : `Trigger ${value.trigger} dropped an event.`,
})

const taskGoalRevisedKind = defineJournalKind({
  ...onTaskStream,
  kind: TASK_GOAL_REVISED,
  schema: TaskGoalRevisedSchema,
  consumer:
    "The Task's goal on every computer after an authorized change: the Task's next Attempt freezes it, its check is judged against it, a root Task's goal APIs read the root Task's, and the person who asks who changed the goal, when and why.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next freezes the revised goal into the next Attempt and judges the check against it, and every computer holding the Space shows who changed it while the one that changed it is asleep.",
  },
  validate: ({ entry }) =>
    oneContent(entry)
      ? Effect.void
      : refuse(
          "A goal change carries its goal revision as one content object.",
        ),
  summary: ({ value }) => `Revised the goal to revision ${value.revision}.`,
})

const taskAttemptProgressedKind = defineJournalKind({
  version: TASK_ATTEMPT_PROGRESSED_VERSION,
  group: TASK_RECORD_GROUP,
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  kind: TASK_ATTEMPT_PROGRESSED,
  schema: TaskAttemptProgressedSchema,
  consumer:
    "Every other computer holding the Task's Space while the Attempt runs elsewhere: where the running Attempt is placed, which the person sees as its place. Its turns are always empty from this build: which turns a running Attempt has taken is asked from the computer running it, and only an ended Attempt records which turns it consumed. Entries older builds wrote may still list turns, and nothing reads them.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows where a running Attempt is placed, and places nothing else there, while the computer running it is away.",
  },
  validate: ({ entry }) =>
    entry.content.length === 0 &&
    entry.changes.length === 0 &&
    entry.stream !== null
      ? Effect.void
      : refuse(
          "An Attempt's progress is recorded by the computer running it, on the Task's own stream, and carries nothing else.",
        ),
  summary: ({ value }) =>
    value.place === null
      ? `Attempt ${value.attemptId} runs.`
      : `Attempt ${value.attemptId} runs in ${value.place.placeId}.`,
  fold: ({ entry, value, database }) =>
    foldAttemptProgress({ database, entry, value }).pipe(
      Effect.andThen(announceTaskCommit(database, entry.subject)),
    ),
  resetFold: () => Effect.void,
})

export function commitAttemptProgressed(input: {
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly taskId: string
  readonly attemptId: string
  readonly ranIn: TaskPlaceChoice | undefined
  readonly placeHost: ComputerIdentityRef | undefined
  readonly author: JournalAuthorInput
}) {
  return Effect.gen(function* () {
    if (input.ranIn === undefined) return
    const value: TaskAttemptProgressed = {
      attemptId: input.attemptId,
      place: {
        placeId: input.ranIn.placeId,
        computerId: input.ranIn.host?.computerId ?? null,
        ...(input.placeHost === undefined
          ? {}
          : { placeComputerId: input.placeHost.computerId }),
        source: input.ranIn.source,
      },
      turns: [],
    }
    yield* commitTaskEntry({
      journal: input.journal,
      place: input.place,
      taskId: input.taskId,
      author: input.author,
      kind: taskAttemptProgressedKind,
      value,
      content: [],
      idempotencyKey: [TASK_ATTEMPT_PROGRESSED, canonicalJson(value)],
    })
  })
}

export const taskStreamKinds: ReadonlyArray<JournalKind> = [
  taskAdmittedKind,
  taskGoalRevisedKind,
  taskAttemptedKind,
  taskDependedKind,
  taskDependencyDroppedKind,
  taskSettledKind,
  taskRequestedKind,
  taskRequestAppliedKind,
  taskRevisedKind,
  taskTriggeredKind,
  taskWebhookConfiguredKind,
  taskWebhookRotatedKind,
  taskWebhookConnectionRevealedKind,
  taskUpdatedKind,
  taskGraphRevisedKind,
  taskAttemptProgressedKind,
]

export type TaskStreamPlace = {
  readonly spaceId: string
  readonly owner: FleetOwnerRef
}

export function commitTaskEntry<Value>(input: {
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly taskId: string
  readonly kind: JournalKind & {
    readonly encode: (
      value: Value,
    ) => Effect.Effect<FleetFactJsonValue, ReturnType<typeof journalRefusal>>
  }
  readonly value: Value
  readonly content: ReadonlyArray<FleetFactJsonValue>
  readonly contentObjects?: ReadonlyArray<JournalContentObject>
  readonly storedContent?: ReadonlyArray<string>
  readonly idempotencyKey: ReadonlyArray<string>
  readonly author: JournalAuthorInput
  readonly causes?: ReadonlyArray<FleetFactRef>
  readonly outbox?: (
    entries: ReadonlyArray<JournalEntry>,
  ) => Effect.Effect<
    void,
    JournalCommitError | ReturnType<typeof journalRefusal>,
    Crypto.Crypto
  >
}) {
  return Effect.gen(function* () {
    const value = yield* input.kind.encode(input.value)
    const idempotencyKey = yield* sha256Hex([
      canonicalJson(input.idempotencyKey),
    ]).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "The Task entry's command key could not be digested.",
          cause,
        ),
      ),
    )
    return yield* input.journal.commit<
      JournalCommitError | ReturnType<typeof journalRefusal>,
      Crypto.Crypto
    >({
      owner: input.place.owner,
      stream: {
        family: "task",
        objectId: input.taskId,
        spaceId: input.place.spaceId,
      },
      kind: input.kind.kind,
      subject: input.taskId,
      idempotencyKey,
      input: { kind: input.kind.kind, taskId: input.taskId, value },
      author: input.author,
      outbox: input.outbox,
      decide: Effect.gen(function* () {
        const content: Array<JournalContentObject> = []
        for (const object of input.content)
          content.push(yield* input.journal.content(object))
        content.push(...(input.contentObjects ?? []))
        return [
          {
            kind: input.kind,
            value,
            changes: [],
            causes: input.causes ?? [],
            content,
            storedContent: input.storedContent ?? [],
          },
        ]
      }),
    })
  })
}

const decodeJsonValue = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FleetFactJsonValueSchema),
)

function jsonOf(
  value:
    | StoredTask
    | TaskAttemptRef
    | TaskSettlement
    | AdmittedGoal
    | TaskFolderScopeRevision
    | Schema.Schema.Type<typeof TaskRevisionPublishedSchema>,
) {
  return decodeJsonValue(JSON.stringify(value)).pipe(
    Effect.mapError((cause) =>
      journalRefusal("invalid_entry", "A Task record is not JSON.", cause),
    ),
  )
}

type TaskRootOpening = {
  readonly title: string | null
  readonly scope: TaskFolderScopeRevision
}

export function commitTaskGraphRevised(input: {
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly revision: TaskResponsibilityGraphRevision
  readonly author: JournalAuthorInput
}) {
  return commitTaskEntry({
    journal: input.journal,
    place: input.place,
    taskId: input.revision.rootId,
    kind: taskGraphRevisedKind,
    value: { revision: input.revision },
    content: [],
    idempotencyKey: [TASK_GRAPH_REVISED, input.revision.revisionId],
    author: input.author,
  })
}

export function commitTaskAdmitted(input: {
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly task: TaskRecord
  readonly goal: TaskGoalRevision
  readonly goalTurn?: {
    readonly turnId: string
    readonly submission: AuthoredSubmission
  }
  readonly author: JournalAuthorInput
  readonly causes?: ReadonlyArray<FleetFactRef>
  readonly opensRoot?: TaskRootOpening
}) {
  return Effect.gen(function* () {
    if (
      canonicalJson(input.goal.ref) !== canonicalJson(input.task.goalRef) ||
      input.goal.revision !== 1
    )
      return yield* refuse(
        "A Task is admitted with the initial goal its record names.",
      )
    return yield* commitTaskEntry({
      journal: input.journal,
      place: input.place,
      taskId: input.task.taskId,
      kind: taskAdmittedKind,
      value: {
        status: "waiting",
        rootId: input.task.rootRef.taskId,
        dependsOn: input.task.dependsOn,
        standing: input.task.standing === true,
      },
      content: [
        yield* jsonOf(
          Struct.omit(input.task, ["attempts", "withheldAttempts"]),
        ),
        yield* jsonOf(
          admittedGoalContent({ goal: input.goal, turn: input.goalTurn }),
        ),
        ...(input.opensRoot === undefined
          ? []
          : [input.opensRoot.title, yield* jsonOf(input.opensRoot.scope)]),
      ],
      idempotencyKey: [TASK_ADMITTED],
      author: input.author,
      ...(input.causes === undefined ? {} : { causes: input.causes }),
    })
  })
}

export function commitTaskGoalRevised(input: {
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly goal: TaskGoalRevision
  readonly author: JournalAuthorInput
  readonly causes?: ReadonlyArray<FleetFactRef>
}) {
  return Effect.gen(function* () {
    return yield* commitTaskEntry({
      journal: input.journal,
      place: input.place,
      taskId: input.goal.ref.taskId,
      causes: input.causes ?? [],
      kind: taskGoalRevisedKind,
      value: {
        revisionId: input.goal.ref.revisionId,
        revision: input.goal.revision,
      },
      content: [yield* jsonOf(input.goal)],
      idempotencyKey: [TASK_GOAL_REVISED, input.goal.ref.revisionId],
      author: input.author,
    })
  })
}

export function commitTaskUpdated(input: {
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly taskId: string
  readonly updated: TaskUpdated
  readonly key: ReadonlyArray<string>
  readonly author: JournalAuthorInput
}) {
  return commitTaskEntry({
    journal: input.journal,
    place: input.place,
    taskId: input.taskId,
    kind: taskUpdatedKind,
    value: input.updated,
    content: [],
    idempotencyKey: [TASK_UPDATED, ...input.key],
    author: input.author,
  })
}

export function commitAttemptStarted(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly attempt: TaskAttemptRef
  readonly author: JournalAuthorInput
}) {
  return Effect.gen(function* () {
    const { attempt } = input
    const viewJson = yield* encodeAttemptView({
      database: input.database,
      spaceId: input.place.spaceId,
      attempt,
    }).pipe(
      Effect.mapError(
        journalPersistence("The started Attempt's view could not be kept."),
      ),
    )
    const before = yield* keptTaskRowNow(input.database, attempt.taskId)
    const written = yield* input.database.db
      .update(executionAttempts)
      .set({ viewJson })
      .where(
        and(
          eq(executionAttempts.attemptId, attempt.attemptId),
          eq(executionAttempts.taskId, attempt.taskId),
          isNull(executionAttempts.viewJson),
        ),
      )
      .returning(heldAttemptColumns)
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("The started Attempt's view could not be kept."),
        ),
      )
    if (written.length > 0)
      yield* attemptRowsWritten(input.database, before, attempt.taskId, written)
    const recorded =
      written.length > 0
        ? undefined
        : yield* input.database.db
            .select({ attemptId: executionAttempts.attemptId })
            .from(executionAttempts)
            .where(eq(executionAttempts.attemptId, attempt.attemptId))
            .get()
            .pipe(
              Effect.mapError(
                journalPersistence("The started Attempt's row is unreadable."),
              ),
            )
    if (recorded !== undefined)
      return yield* refuse(
        `Attempt ${attempt.attemptId} is already recorded; a start records a new Attempt.`,
      )
    yield* commitTaskEntry({
      journal: input.journal,
      place: input.place,
      taskId: attempt.taskId,
      author: input.author,
      kind: taskAttemptedKind,
      value: {
        attemptId: attempt.attemptId,
        ended: null,
        outcome: null,
        status: "running",
      },
      content: [yield* jsonOf(attempt)],
      idempotencyKey: [attempt.attemptId],
    })
    return yield* Effect.void
  })
}

function withTurnsTaken(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly attempt: TaskAttemptRef
  readonly returning: boolean
}) {
  return turnsTakenBy({
    database: input.database,
    attemptId: input.attempt.attemptId,
    returning: input.returning,
  }).pipe(
    Effect.map(
      (turnsTaken): TaskAttemptRef =>
        turnsTaken.length === 0
          ? input.attempt
          : { ...input.attempt, turnsTaken },
    ),
    Effect.mapError(
      journalPersistence("The turns an Attempt took are unreadable."),
    ),
  )
}

type TaskLifecycleChanges = {
  readonly local: TaskRecord
  readonly ended: ReadonlyArray<{
    readonly attempt: TaskAttemptRef
    readonly outcome: TaskAttemptEnding
  }>
  readonly stoppedEnded: ReadonlyArray<TaskAttemptRef>
  readonly stoppedHeld: ReadonlyArray<TaskAttemptRef>
  readonly dependsOn: ReadonlyArray<TaskDependency>
  readonly droppedDependsOn: ReadonlyArray<TaskDependency>
  readonly settlement: TaskSettlement | null
  readonly revision: TaskResultRevision | null
  readonly updated: TaskUpdated | null
}

const UPDATED_FIELDS = ["title", ...TASK_DEFINITION_FIELDS] as const

function taskUpdateOf(stored: TaskRecord, next: TaskRecord) {
  const changed = UPDATED_FIELDS.filter(
    (field) =>
      canonicalJson(stored[field] ?? null) !==
      canonicalJson(next[field] ?? null),
  )
  if (changed.length === 0) return null
  return {
    changed: Struct.pick(
      next,
      changed.filter((field) => next[field] !== undefined),
    ),
    removed: TASK_REMOVABLE_FIELDS.filter(
      (field) => changed.includes(field) && next[field] === undefined,
    ),
  }
}

export class TaskLifecycleRefusal extends Data.TaggedError(
  "TaskLifecycleRefusal",
)<{
  readonly message: string
}> {}

function taskLifecycleChanges(input: {
  readonly stored: TaskRecord
  readonly next: TaskRecord
}): Effect.Effect<TaskLifecycleChanges, TaskLifecycleRefusal> {
  const { stored, next } = input
  if (
    stored.taskId !== next.taskId ||
    stored.rootRef.taskId !== next.rootRef.taskId
  )
    return Effect.fail(
      new TaskLifecycleRefusal({
        message: "A Task keeps its identity and its root Task.",
      }),
    )
  if (
    (stored.place?.vm !== undefined || next.place?.vm !== undefined) &&
    canonicalJson(stored.place ?? null) !== canonicalJson(next.place ?? null)
  )
    return Effect.fail(
      new TaskLifecycleRefusal({
        message: "A Task keeps the VM it named at creation.",
      }),
    )
  if (!keepsAdmittedTools({ stored, next }))
    return Effect.fail(
      new TaskLifecycleRefusal({ message: TOOLS_KEPT_MESSAGE }),
    )
  const nextById = new Map(
    next.attempts.map((attempt) => [attempt.attemptId, attempt]),
  )
  const storedIds = new Set(stored.attempts.map((attempt) => attempt.attemptId))
  if (next.attempts.some((attempt) => !storedIds.has(attempt.attemptId)))
    return Effect.fail(
      new TaskLifecycleRefusal({
        message: "An Attempt joins its Task only through its start entry.",
      }),
    )
  const ended: Array<{
    attempt: TaskAttemptRef
    outcome: TaskAttemptEnding
  }> = []
  const stoppedEnded: Array<TaskAttemptRef> = []
  const stoppedHeld: Array<TaskAttemptRef> = []
  const attempts = stored.attempts.map((current) => {
    const incoming = nextById.get(current.attemptId)
    if (incoming === undefined) return current
    const was = attemptEnding(current)
    const now = attemptEnding(incoming)
    if (
      was === "stopped" &&
      now === "stopped" &&
      liveAttemptStatuses.has(current.status) &&
      !liveAttemptStatuses.has(incoming.status)
    ) {
      stoppedEnded.push(incoming)
      return {
        ...incoming,
        status: current.status,
        settlement: current.settlement,
        condition: current.condition,
      }
    }
    if (
      was === "stopped" &&
      now === "stopped" &&
      (current.settlement?.pausedBy === undefined ||
        startsAgain(current) ||
        (stoppedForAway(current) &&
          incoming.settlement?.pausedBy?.commandKey ===
            awayGivenUpKey(current.attemptId))) &&
      incoming.settlement?.pausedBy !== undefined &&
      incoming.settlement.pausedBy.commandKey !==
        current.settlement?.pausedBy?.commandKey
    ) {
      stoppedHeld.push(incoming)
      return {
        ...incoming,
        status: current.status,
        settlement: current.settlement,
        condition: current.condition,
      }
    }
    if (was === now) return incoming
    if (
      now !== null &&
      (was === null ||
        was === "stopped" ||
        (was === "waiting" &&
          (now === "stopped" || now === "succeeded" || now === "failed")) ||
        (now === "stopped" &&
          was === "failed" &&
          stored.settlement === null &&
          current.settlement?.failureClass === "infrastructure_failure") ||
        (now === "stopped" &&
          next.standing === true &&
          (was === "succeeded" || was === "failed" || was === "canceled")))
    )
      ended.push({ attempt: incoming, outcome: now })
    return {
      ...incoming,
      status: current.status,
      settlement: current.settlement,
      condition: current.condition,
    }
  })
  const kept = new Set(next.dependsOn.map(dependencyKey))
  const droppedDependsOn = stored.dependsOn.filter(
    (dependency) => !kept.has(dependencyKey(dependency)),
  )
  const known = new Set(stored.dependsOn.map(dependencyKey))
  const dependsOn = next.dependsOn.filter((dependency) => {
    const key = dependencyKey(dependency)
    if (known.has(key)) return false
    known.add(key)
    return true
  })
  const settlementChanged = !sameCanonicalJson(
    stored.settlement,
    next.settlement,
  )
  if (settlementChanged && stored.settlement !== null)
    return Effect.fail(
      new TaskLifecycleRefusal({
        message: "A settled Task cannot settle again.",
      }),
    )
  if (settlementChanged && next.settlement?.lifecycle !== "terminal")
    return Effect.fail(
      new TaskLifecycleRefusal({
        message: "A Task's settlement is its final disposition.",
      }),
    )
  return Effect.succeed({
    local: {
      ...Struct.omit(next, UPDATED_FIELDS),
      ...Struct.pick(stored, UPDATED_FIELDS),
      goalRef: stored.goalRef,
      attempts,
      dependsOn: stored.dependsOn,
      settlement: stored.settlement,
      currentRevision: stored.currentRevision,
    },
    ended,
    stoppedEnded,
    stoppedHeld,
    dependsOn,
    droppedDependsOn,
    settlement: settlementChanged ? next.settlement : null,
    updated: taskUpdateOf(stored, next),
    revision: sameCanonicalJson(
      stored.currentRevision ?? null,
      next.currentRevision ?? null,
    )
      ? null
      : (next.currentRevision ?? null),
  })
}

function commitTaskLifecycle(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly taskId: string
  readonly author: JournalAuthorInput
  readonly changes: TaskLifecycleChanges
}) {
  return Effect.gen(function* () {
    const common = {
      journal: input.journal,
      place: input.place,
      taskId: input.taskId,
      author: input.author,
    }
    const ending = new Map(
      input.changes.ended.map(({ attempt }) => [attempt.attemptId, attempt]),
    )
    const held = {
      ...input.changes.local,
      attempts: input.changes.local.attempts.map(
        (attempt) => ending.get(attempt.attemptId) ?? attempt,
      ),
    }
    const outputOf = (outputId: string | null) =>
      outputId === null
        ? Effect.succeed(null)
        : readTaskOutputs({ database: input.database, task: held }).pipe(
            Effect.map(
              (outputs) =>
                outputs.find((listed) => listed.output.outputId === outputId)
                  ?.output ?? null,
            ),
            Effect.mapError((cause) =>
              journalRefusal(
                "domain_refused",
                "The returned output is unavailable.",
                cause,
              ),
            ),
          )
    const returnOutbox =
      (settlement: TaskSettlement, outputId: string | null) =>
      (entries: ReadonlyArray<JournalEntry>) =>
        Effect.gen(function* () {
          const task = input.changes.local
          if (task.returnTo === undefined) return yield* Effect.void
          const entry = entries[0]
          if (entry === undefined)
            return yield* refuse(
              "A return requires its committed source entry.",
            )
          const output = (yield* outputOf(outputId)) ?? undefined
          const values = resultValuesOf({ ...task, settlement })
          const payload = yield* Schema.encodeEffect(TaskReturnDeliverySchema)({
            sourceTaskId: task.taskId,
            sourceRootRef: task.rootRef,
            sourceEntryId: entry.entryId,
            sourceResultRef:
              input.changes.revision?.attemptId ??
              latestOwnAttempt(held)?.attemptId ??
              task.taskId,
            returnTo: task.returnTo,
            settlement: { ...settlement, entryRef: entry.entryId },
            contentKey: yield* taskContentKey({
              task: { ...task, settlement },
              output,
            }),
            ...(values.length === 0
              ? {}
              : {
                  values,
                  valueContent: yield* resultValueContent({
                    database: input.database,
                    values,
                  }),
                }),
            readRestriction: combineReadRestrictions(
              [input.place.spaceId],
              yield* readTaskReadRestriction(input.database, task.taskId),
            ),
            body:
              output?.body ??
              output?.summary ??
              programResultText({
                taskId: task.taskId,
                attempt: latestOwnAttempt(task),
              }) ??
              ((task.executor?.kind ?? "agent") === "agent" &&
              settlement.terminalOutcome?.kind === "succeeded"
                ? settlement.terminalOutcome.summary
                : undefined) ??
              "",
          })
          const encoded = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.JsonObject),
          )(JSON.stringify(payload))
          yield* enqueueCommand(input.database, {
            commandId: `return:${entry.entryId}`,
            kind: "task.return",
            sourceEntryId: entry.entryId,
            sourceTaskId: task.taskId,
            target: task.returnTo.taskId,
            payload: encoded,
          })
          return yield* Effect.void
        }).pipe(
          Effect.mapError((cause) =>
            journalRefusal(
              "domain_refused",
              "The Task return could not be enqueued with its result.",
              cause,
            ),
          ),
        )
    let statusTask = input.changes.local
    const status = () =>
      statusOfTaskInCommit({ database: input.database, task: statusTask })
    const actualOutcome = (attempt: TaskAttemptRef, ended: TaskAttemptEnding) =>
      attempt.condition === "crashed"
        ? ("crashed" as const)
        : attempt.condition === "interrupted"
          ? ("stopped" as const)
          : ended === "failed" &&
              attempt.settlement?.failureClass === START_FAILED
            ? ("could-not-start" as const)
            : ended
    const releaseValue = (settlement: TaskSettlement, resultRef: string) =>
      Schema.decodeUnknownEffect(TaskReleaseSchema)({
        resultRef,
        resultRecordedAt: settlement.recordedAt,
        resultOutcome: settlement.terminalOutcome?.kind,
        awaitingApplication: requestAnswerAwaitsDomain({
          ...statusTask,
          settlement,
        }),
      }).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A Task release must carry its exact terminal outcome.",
            cause,
          ),
        ),
      )
    if (input.changes.updated !== null)
      yield* commitTaskUpdated({
        ...common,
        updated: input.changes.updated,
        key: [
          input.changes.local.updatedAt,
          canonicalJson(input.changes.updated),
        ],
      })
    for (const { attempt, outcome } of input.changes.ended) {
      statusTask = {
        ...statusTask,
        attempts: statusTask.attempts.map((current) =>
          current.attemptId === attempt.attemptId ? attempt : current,
        ),
      }
      yield* commitTaskEntry({
        ...common,
        kind: taskAttemptedKind,
        value: {
          attemptId: attempt.attemptId,
          ended: outcome,
          outcome: actualOutcome(attempt, outcome),
          status: yield* status(),
        },
        content: [
          yield* jsonOf(
            yield* withTurnsTaken({
              database: input.database,
              attempt,
              returning: false,
            }),
          ),
        ],
        contentObjects: yield* resultValueContent({
          database: input.database,
          values: attempt.settlement?.values ?? [],
        }).pipe(
          Effect.mapError(
            journalPersistence(
              "An Attempt's referenced values are unreadable.",
            ),
          ),
        ),
        idempotencyKey: [attempt.attemptId, outcome],
      })
    }
    for (const attempt of input.changes.stoppedEnded) {
      statusTask = {
        ...statusTask,
        attempts: statusTask.attempts.map((current) =>
          current.attemptId === attempt.attemptId ? attempt : current,
        ),
      }
      yield* commitTaskEntry({
        ...common,
        kind: taskAttemptedKind,
        value: {
          attemptId: attempt.attemptId,
          ended: "stopped",
          outcome: actualOutcome(attempt, "stopped"),
          status: yield* status(),
        },
        content: [
          yield* jsonOf(
            yield* withTurnsTaken({
              database: input.database,
              attempt,
              returning: true,
            }),
          ),
        ],
        contentObjects: yield* resultValueContent({
          database: input.database,
          values: attempt.settlement?.values ?? [],
        }).pipe(
          Effect.mapError(
            journalPersistence(
              "An Attempt's referenced values are unreadable.",
            ),
          ),
        ),
        idempotencyKey: [attempt.attemptId, "stopped", attempt.status],
      })
    }
    for (const attempt of input.changes.stoppedHeld) {
      statusTask = {
        ...statusTask,
        attempts: statusTask.attempts.map((current) =>
          current.attemptId === attempt.attemptId ? attempt : current,
        ),
      }
      yield* commitTaskEntry({
        ...common,
        kind: taskAttemptedKind,
        value: {
          attemptId: attempt.attemptId,
          ended: "stopped",
          outcome: actualOutcome(attempt, "stopped"),
          status: yield* status(),
        },
        content: [yield* jsonOf(attempt)],
        contentObjects: yield* resultValueContent({
          database: input.database,
          values: attempt.settlement?.values ?? [],
        }).pipe(
          Effect.mapError(
            journalPersistence(
              "An Attempt's referenced values are unreadable.",
            ),
          ),
        ),
        idempotencyKey: [
          attempt.attemptId,
          "stopped",
          "held",
          attempt.settlement?.pausedBy?.taskId ?? "",
          attempt.settlement?.pausedBy?.commandKey ?? "",
        ],
      })
    }
    if (input.changes.dependsOn.length > 0) {
      statusTask = {
        ...statusTask,
        dependsOn: [...statusTask.dependsOn, ...input.changes.dependsOn],
      }
      yield* commitTaskEntry({
        ...common,
        kind: taskDependedKind,
        value: { dependsOn: input.changes.dependsOn, status: yield* status() },
        content: [],
        idempotencyKey: input.changes.dependsOn.map(dependencyKey),
      })
    }
    if (input.changes.droppedDependsOn.length > 0) {
      const dropped = new Set(input.changes.droppedDependsOn.map(dependencyKey))
      statusTask = {
        ...statusTask,
        dependsOn: statusTask.dependsOn.filter(
          (dependency) => !dropped.has(dependencyKey(dependency)),
        ),
      }
      yield* commitTaskEntry({
        ...common,
        kind: taskDependencyDroppedKind,
        value: {
          dropped: input.changes.droppedDependsOn,
          status: yield* status(),
        },
        content: [],
        idempotencyKey: [
          "dropped",
          ...input.changes.droppedDependsOn.map(dependencyKey),
        ],
      })
    }
    const revision = input.changes.revision
    if (revision !== null) {
      const produced =
        revision.outputId === null
          ? undefined
          : producingAttemptOf(held, revision.outputId)
      const listing = produced?.output
      const { bodyEntryRef: _bodyEntryRef, ...published } = listing ?? {}
      const output: TaskOutput | null =
        produced === undefined || listing === undefined
          ? null
          : yield* Schema.decodeUnknownEffect(TaskOutputSchema)({
              ...published,
              taskId: input.taskId,
              attemptId: produced.attemptId,
              status: "current",
            }).pipe(
              Effect.mapError((cause) =>
                journalRefusal(
                  "invalid_entry",
                  "A revision output is malformed.",
                  cause,
                ),
              ),
            )
      const storedContent =
        output?.bodyRef === undefined
          ? []
          : yield* heldJournalContent({
              database: input.database,
              digests: [output.bodyRef],
            })
      statusTask = { ...statusTask, currentRevision: revision }
      yield* commitTaskEntry({
        ...common,
        kind: taskRevisedKind,
        value: {
          attemptId: revision.attemptId,
          sequence: revision.settlement.sequence,
          status: yield* status(),
          ...(yield* releaseValue(revision.settlement, revision.attemptId)),
        },
        content: [yield* jsonOf({ revision, output })],
        storedContent,
        idempotencyKey: [TASK_REVISED, revision.attemptId],
        ...(input.changes.local.standing ||
        (yield* asksItsCreatorToDecide({
          database: input.database,
          task: input.changes.local,
          attemptId: revision.attemptId,
        }).pipe(
          Effect.mapError(
            journalPersistence(
              "Whether the revision asks its creator to decide could not be read.",
            ),
          ),
        ))
          ? { outbox: returnOutbox(revision.settlement, revision.outputId) }
          : {}),
      })
    }
    const settlement = input.changes.settlement
    const outcome = settlement?.terminalOutcome?.kind
    if (settlement !== null && outcome !== undefined) {
      statusTask = { ...statusTask, settlement }
      const latest = latestOwnAttempt(statusTask)
      yield* commitTaskEntry({
        ...common,
        kind: taskSettledKind,
        value: {
          outcome,
          sequence: settlement.sequence,
          status: yield* status(),
          ...(yield* releaseValue(
            settlement,
            latest?.settlement?.lifecycle === "terminal" &&
              latest.condition !== "crashed" &&
              latest.condition !== "interrupted"
              ? latest.attemptId
              : input.taskId,
          )),
        },
        content: [yield* jsonOf(settlement)],
        idempotencyKey: [TASK_SETTLED],
        outbox: returnOutbox(settlement, input.changes.local.currentOutputId),
      })
    }
  })
}

function taskLifecycleHasEntries(changes: TaskLifecycleChanges) {
  return (
    changes.ended.length > 0 ||
    changes.stoppedEnded.length > 0 ||
    changes.stoppedHeld.length > 0 ||
    changes.dependsOn.length > 0 ||
    changes.droppedDependsOn.length > 0 ||
    changes.settlement !== null ||
    changes.revision !== null ||
    changes.updated !== null
  )
}

function attemptsBesides(stored: TaskRecord, next: TaskRecord) {
  const kept = new Set(stored.attempts)
  return next.attempts
    .filter((attempt) => !kept.has(attempt))
    .map((attempt) => attempt.attemptId)
}

export function recordTaskState<E, R>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly repository: OuterTaskRepositoryApi
  readonly journal: JournalApi
  readonly stored: TaskRecord
  readonly next: TaskRecord
  readonly place: Effect.Effect<TaskStreamPlace, E, R>
  readonly attemptsChanged?: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const changes = yield* taskLifecycleChanges({
      stored: input.stored,
      next: input.next,
    })
    if (!taskLifecycleHasEntries(changes)) {
      if (input.attemptsChanged !== undefined)
        return yield* input.repository.upsertTaskAttempts(
          changes.local,
          input.attemptsChanged,
        )
      const local = decodeTaskRecordRevision(input.stored, changes.local)
      return yield* input.repository.upsertTaskAttempts(
        local,
        attemptsBesides(input.stored, local),
      )
    }
    const taskId = input.next.taskId
    const pending = yield* input.repository.takePendingTask(taskId)
    const ownChanges =
      input.attemptsChanged ?? attemptsBesides(input.stored, input.next)
    const write: TaskStateWrite = {
      local: changes.local,
      attemptsChanged:
        pending.kind === "every"
          ? undefined
          : new Set(
              pending.kind === "some"
                ? [...pending.attemptIds, ...ownChanges]
                : ownChanges,
            ),
      folded: null,
    }
    yield* commitTaskLifecycle({
      database: input.database,
      journal: input.journal,
      place: yield* input.place,
      taskId,
      author: { kind: "runtime", personId: input.next.identity.personId },
      changes,
    }).pipe(Effect.provideService(TaskStateWrites, new Map([[taskId, write]])))
    if (write.folded !== null) return write.folded
    const local = yield* input.repository.upsertTask(
      write.local ?? changes.local,
    )
    yield* input.repository.writePendingTask(taskId)
    return Option.getOrElse(
      yield* input.repository.getTask(taskId),
      () => local,
    )
  })
}

export function birthTaskWithLifecycle(input: {
  readonly repository: OuterTaskRepositoryApi
  readonly journal: JournalApi
  readonly database: SqliteGatewayDatabaseService
  readonly place: TaskStreamPlace
  readonly task: TaskRecord
  readonly goal: TaskGoalRevision
  readonly author: JournalAuthorInput
}) {
  return Effect.gen(function* () {
    const rules = yield* Effect.serviceOption(SpaceRulesStore)
    const pin =
      input.task.rules !== undefined || Option.isNone(rules)
        ? input.task.rules
        : yield* currentSpaceRulesPin(rules.value, input.place.spaceId).pipe(
            Effect.mapError(
              (cause) =>
                new TaskLifecycleRefusal({
                  message: `The Space's current rules could not be pinned to the Task: ${cause.message}`,
                }),
            ),
          )
    const born = { ...input.task, ...(pin === undefined ? {} : { rules: pin }) }
    const admitted = yield* input.repository.upsertTask({
      ...born,
      attempts: [],
      dependsOn: [],
      settlement: null,
    })
    yield* commitTaskAdmitted({
      journal: input.journal,
      place: input.place,
      task: admitted,
      goal: input.goal,
      author: input.author,
    })
    return yield* recordTaskState({
      database: input.database,
      repository: input.repository,
      journal: input.journal,
      stored: admitted,
      next: born,
      place: Effect.succeed(input.place),
    })
  })
}
