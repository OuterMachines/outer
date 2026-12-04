import type { Attempt } from "@outer/gate/contracts/invocation"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import { Option, Schema, type Types } from "effect"
import {
  decodeCommittedLlmExecution,
  type LlmExecution,
} from "#outer/task/invocation/runtime/llm-execution"
import { valueFromAttemptInput } from "#outer/task/invocation/scheduler-internal/coerce"

const decodeProgramOperations = Schema.decodeUnknownOption(
  Schema.Array(Schema.String),
)

type AttemptSessionFields = {
  readonly rootTaskId: string
  readonly executionCommit?: ProcessorExecutionCommit
  readonly llmExecution?: LlmExecution
  readonly programOperations?: ReadonlyArray<string>
}

export function sessionFieldsOf(input: {
  readonly commit: ProcessorExecutionCommit | undefined
  readonly input: Attempt["input"]
  readonly task: Pick<TaskRecord, "rootRef">
}) {
  const commit = input.commit
  const llmExecution = Option.getOrUndefined(
    decodeCommittedLlmExecution(
      valueFromAttemptInput(input.input, "llmExecution"),
    ),
  )
  const programOperations = Option.getOrUndefined(
    decodeProgramOperations(
      valueFromAttemptInput(input.input, "programOperations"),
    ),
  )
  const fields: Types.Mutable<AttemptSessionFields> = {
    rootTaskId: input.task.rootRef.taskId,
  }
  if (commit !== undefined) fields.executionCommit = commit
  if (llmExecution !== undefined) fields.llmExecution = llmExecution
  if (programOperations !== undefined)
    fields.programOperations = programOperations
  return fields
}
