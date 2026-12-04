import { projectLandingMessages } from "#outer/task/projections/messages"
import {
  type GoalContent,
  type TaskGoalRevision,
} from "@outer/gate/contracts/root-goal"
import { derivedStatusForTask } from "#outer/task/core/progress"
import {
  PERSON_TASK_OUTPUTS_SHOWN,
  PERSON_TASK_TURNS_SHOWN,
  type TaskContentProjection,
  TaskContentProjectionSchema,
  type TaskEvidenceRef,
  type TaskOutput,
  TaskOutputSchema,
  type TaskRecord,
  type TaskTurn,
  TaskTurnSchema,
  type TaskView,
} from "@outer/gate/contracts/task"
import type { SpaceMessageProjection } from "@outer/gate/contracts/space-messages"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Exit, Schema, type Types } from "effect"
import { type ConversationTaskContent } from "#outer/conversation/conversation-reader"
import {
  type ListedTaskOutput,
  readTaskOutputs,
  taskOutputIds,
  type TaskOutputReads,
} from "#outer/task/outputs/task-outputs"
import {
  currentResultEvidenceRefs,
  ownTaskEvidenceRefs,
  taskRecordEvidenceRefs,
} from "#outer/task/projections/evidence-refs"

const decodeProjection = Schema.decodeUnknownSync(TaskContentProjectionSchema)
const decodeTurnExit = Schema.decodeUnknownExit(TaskTurnSchema)
const decodeOutputExit = Schema.decodeUnknownExit(TaskOutputSchema)

const projectedTurns = new WeakMap<
  TaskTurn,
  TaskContentProjection["turns"][number]
>()
const projectedOutputs = new WeakMap<
  TaskOutput,
  TaskContentProjection["outputs"][number]
>()

function projectedEach<V extends TaskTurn | TaskOutput, A, E>(
  values: ReadonlyArray<V>,
  held: WeakMap<V, A>,
  decode: (value: V) => Exit.Exit<A, E>,
): ReadonlyArray<A> | undefined {
  const projected: Array<A> = []
  for (const value of values) {
    const known = held.get(value)
    if (known !== undefined) {
      projected.push(known)
      continue
    }
    const decoded = decode(value)
    if (Exit.isFailure(decoded)) return undefined
    held.set(value, decoded.value)
    projected.push(decoded.value)
  }
  return projected
}

function decodeContentProjection(input: {
  readonly taskId: string
  readonly messages: ReadonlyArray<SpaceMessageProjection>
  readonly turns: ReadonlyArray<TaskTurn>
  readonly outputs: ReadonlyArray<TaskOutput>
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
}): TaskContentProjection {
  const turns = projectedEach(input.turns, projectedTurns, decodeTurnExit)
  const outputs = projectedEach(
    input.outputs,
    projectedOutputs,
    decodeOutputExit,
  )
  if (turns === undefined || outputs === undefined)
    return decodeProjection(
      input.messages.length > 0 ? input : withoutMessages(input),
    )
  return {
    ...decodeProjection(
      input.messages.length > 0
        ? { ...input, turns: [], outputs: [] }
        : { ...withoutMessages(input), turns: [], outputs: [] },
    ),
    turns,
    outputs,
  }
}

function withoutMessages(input: Parameters<typeof decodeContentProjection>[0]) {
  const { messages: _none, ...rest } = input
  return rest
}

export class TaskContentProjectionError extends Data.TaggedError(
  "TaskContentProjectionError",
)<{
  readonly taskId: string
  readonly reason: string
  readonly evidenceId?: string
  readonly cause?: unknown
}> {}

function evidenceRefKey(ref: TaskEvidenceRef) {
  return `${ref.taskId}:${ref.evidenceId}:${ref.kind}`
}

function uniqueEvidenceRefs(refs: ReadonlyArray<TaskEvidenceRef>) {
  const seen = new Set<string>()
  return refs.filter((ref) => {
    const key = evidenceRefKey(ref)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function projectTaskEvidenceRefs(input: {
  readonly task: TaskRecord
  readonly outputs: ReadonlyArray<ListedTaskOutput>
  readonly content: Pick<TaskContentProjection, "evidenceRefs" | "turns">
}): Pick<TaskView, "currentResultEvidenceRefs" | "evidenceRefs"> {
  return {
    currentResultEvidenceRefs: currentResultEvidenceRefs(input),
    evidenceRefs: ownTaskEvidenceRefs(input.task.taskId, [
      ...taskRecordEvidenceRefs(input.task),
      ...input.content.turns.flatMap((turn) => turn.evidenceRefs),
      ...input.content.evidenceRefs,
    ]),
  }
}

function projectTaskContent(input: {
  readonly task: TaskRecord
  readonly outputs: ReadonlyArray<ListedTaskOutput>
  readonly conversation: ConversationTaskContent
}): TaskContentProjection {
  const turns = input.conversation.turns.map(({ turn }) => turn)
  const turnRefs = new Map(
    input.conversation.turns.map(({ turn, ref }) => [turn.turnId, ref]),
  )
  const outputs = new Map<string, ListedTaskOutput>()
  for (const listed of input.outputs) {
    if (listed.output.taskId !== input.task.taskId)
      throw new TaskContentProjectionError({
        taskId: input.task.taskId,
        evidenceId: listed.ref.evidenceId,
        reason: "A Task output belongs to a different Task.",
      })
    if (outputs.has(listed.output.outputId))
      throw new TaskContentProjectionError({
        taskId: input.task.taskId,
        evidenceId: listed.ref.evidenceId,
        reason: `Duplicate Task output "${listed.output.outputId}".`,
      })
    outputs.set(listed.output.outputId, listed)
  }
  turns.sort((left, right) => left.sequence - right.sequence)
  const ordered = [...outputs.values()].sort((left, right) =>
    left.output.recordedAt.localeCompare(right.output.recordedAt),
  )
  const orderedEvidenceRefs = [
    ...turns.map((turn) => turnRefs.get(turn.turnId)),
    ...ordered.map((listed) => listed.ref),
  ].filter((ref): ref is TaskEvidenceRef => ref !== undefined)

  return decodeContentProjection({
    taskId: input.task.taskId,
    messages: projectLandingMessages(input),
    turns,
    outputs: ordered.map((listed) => listed.output),
    evidenceRefs: uniqueEvidenceRefs(orderedEvidenceRefs),
  })
}

const shownAttempts = new WeakMap<
  TaskRecord["attempts"][number],
  TaskRecord["attempts"][number]
>()

function shownAttemptOf(attempt: TaskRecord["attempts"][number]) {
  if (attempt.waiting === undefined || attempt.settlement === null)
    return attempt
  const known = shownAttempts.get(attempt)
  if (known !== undefined) return known
  const { waiting: _ended, ...shown } = attempt
  shownAttempts.set(attempt, shown)
  return shown
}

export type TaskViewWindow = {
  readonly turns: number
  readonly outputs: number
}

export const NO_TASK_CONTENT: TaskViewWindow = { turns: 0, outputs: 0 }

export const PERSON_TASK_WINDOW: TaskViewWindow = {
  turns: PERSON_TASK_TURNS_SHOWN,
  outputs: PERSON_TASK_OUTPUTS_SHOWN,
}

export function projectTaskView(input: {
  readonly goal: TaskGoalRevision
  readonly goalContent: GoalContent
  readonly task: TaskRecord
  readonly spaceRef: { readonly spaceId: string }
  readonly outputs: ReadonlyArray<ListedTaskOutput>
  readonly conversation: ConversationTaskContent
  readonly derived: ReturnType<typeof derivedStatusForTask>
  readonly shortId: string
  readonly windowed?: boolean
}): TaskView {
  const content = projectTaskContent(input)
  const view: Types.Mutable<TaskView> = {
    ...input.task,
    turnRefs: content.turns.map((turn) => ({
      kind: "task_turn" as const,
      taskId: input.task.taskId,
      turnId: turn.turnId,
    })),
    outputRefs: taskOutputIds(input.task).map((outputId) => ({
      kind: "task_output" as const,
      taskId: input.task.taskId,
      outputId,
    })),
    attempts: input.task.attempts.map(shownAttemptOf),
    ...projectTaskEvidenceRefs({
      task: input.task,
      outputs: input.outputs,
      content,
    }),
    shortId: input.shortId,
    status: input.derived.status,
    waitingOn: input.derived.waitingOn,
    spaceRef: input.spaceRef,
    goal: input.goal,
    goalContent: input.goalContent,
    content,
  }
  if (input.derived.waitingReasons !== undefined)
    view.waitingReasons = input.derived.waitingReasons
  if (input.windowed === true) {
    view.turnCount = input.conversation.count ?? content.turns.length
    view.outputCount = taskOutputIds(input.task).length
  }
  return view
}

export type TaskListProjection = Omit<
  TaskView,
  | "turnRefs"
  | "outputRefs"
  | "goal"
  | "goalContent"
  | "content"
  | "evidenceRefs"
  | "currentResultEvidenceRefs"
  | "turnCount"
  | "outputCount"
>

export function projectTaskListItem(input: {
  readonly task: TaskRecord
  readonly spaceRef: { readonly spaceId: string }
  readonly derived: ReturnType<typeof derivedStatusForTask>
  readonly shortId: string
}): TaskListProjection {
  const item: Types.Mutable<TaskListProjection> = {
    ...input.task,
    attempts: input.task.attempts.map(shownAttemptOf),
    shortId: input.shortId,
    status: input.derived.status,
    waitingOn: input.derived.waitingOn,
    spaceRef: input.spaceRef,
  }
  if (input.derived.waitingReasons !== undefined)
    item.waitingReasons = input.derived.waitingReasons
  return item
}

export function listTaskViewOutputs(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: TaskRecord
  readonly reads?: TaskOutputReads | undefined
  readonly only?: ReadonlySet<string> | undefined
}) {
  return readTaskOutputs(input).pipe(
    Effect.mapError(
      (cause) =>
        new TaskContentProjectionError({
          taskId: input.task.taskId,
          reason: cause.message,
        }),
    ),
  )
}
