import { decodeAttemptInputPlace } from "@outer/gate/contracts/place"
import type { ResolvedAttemptStartInput } from "@outer/gate/contracts/invocation"
import type { AttemptResourceGrant } from "@outer/gate/contracts/invocation-resource-grant"
import {
  TaskAttemptRestackSchema,
  TaskDependencyInputSchema,
  type TaskAttemptExecutor,
  type TaskAttemptMetrics,
  type TaskAttemptRef,
  type TaskView,
} from "@outer/gate/contracts/task"
import { Option, Schema, type Types } from "effect"
import { attemptExecutionOf } from "#outer/task/invocation/scheduler-internal/attempt-input"
import { valueFromAttemptInput } from "#outer/task/invocation/scheduler-internal/coerce"

const decodeDependencyResults = Schema.decodeUnknownOption(
  Schema.Array(TaskDependencyInputSchema),
  { onExcessProperty: "ignore" },
)
const decodeRestack = Schema.decodeUnknownOption(TaskAttemptRestackSchema, {
  onExcessProperty: "ignore",
})

export function harnessAttemptView(input: {
  readonly start: ResolvedAttemptStartInput
  readonly task: TaskView
  readonly attemptGrant: AttemptResourceGrant
  readonly executor: TaskAttemptExecutor
  readonly display: TaskAttemptRef["display"]
  readonly metrics: TaskAttemptMetrics
}): TaskAttemptRef {
  const execution = attemptExecutionOf(
    input.start,
    input.task,
    input.attemptGrant,
  )
  const dependencyResults = decodeDependencyResults(
    valueFromAttemptInput(input.start.input, "dependencyResults"),
  )
  const restack = decodeRestack(
    valueFromAttemptInput(input.start.input, "restack"),
  )
  const dueAt = valueFromAttemptInput(input.start.input, "dueAt")
  const place = decodeAttemptInputPlace(input.start.input).pipe(
    Option.flatMapNullishOr((chosen) => chosen.place),
  )
  const view: Types.Mutable<TaskAttemptRef> = {
    attemptId: execution.attemptRef.attemptId,
    taskId: input.task.taskId,
    goalRef: input.task.goalRef,
    execution,
    proposalId: input.start.proposalId,
    executor: input.executor,
    display: input.display,
    metrics: input.metrics,
    status: "running",
    sequence: 0,
    settlement: null,
    staleDispositionDiagnostics: [],
    evidenceRefs: [...input.start.evidenceRefs],
  }
  if (Option.isSome(dependencyResults))
    view.dependencyResults = dependencyResults.value
  if (typeof dueAt === "string") view.dueAt = dueAt
  if (Option.isSome(restack)) view.restack = restack.value
  if (Option.isSome(place)) view.place = place.value
  return view
}
