import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import type { TaskView } from "@outer/gate/contracts/task"
import { canonicalJson } from "@outer/utils/canonical-json"

export function conversationProcessIdentity(input: {
  readonly task: Pick<
    TaskView,
    "taskId" | "rootRef" | "declaration" | "standing"
  >
  readonly execution: ProcessorExecutionCommit | null | undefined
}) {
  if (
    input.task.taskId !== input.task.rootRef.taskId ||
    input.task.standing !== true ||
    input.task.declaration?.warm !== "always" ||
    !input.execution
  )
    return undefined
  const selected = input.execution.decision.selection
  return canonicalJson({
    processorId: selected.execution.processorId,
    modelId: selected.modelId,
    modelRoute: selected.execution.modelRouteRef,
  })
}
