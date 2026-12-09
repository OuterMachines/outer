import { callableToolName } from "#outer/spaces/callable-admission"
import type { AttemptCallableRosterCommitment } from "@outer/gate/contracts/callable-admission"
import type { OuterSpaceProcessorRunInput } from "#outer/task/invocation/runtime/processor-execution-types"

export function committedNativeTools(input: {
  readonly roster: AttemptCallableRosterCommitment | undefined
  readonly processorId: string
  readonly toolMode: OuterSpaceProcessorRunInput["toolMode"]
  readonly harnessCodeModeTool: string | undefined
}): ReadonlyArray<string> {
  if (input.toolMode === "none") return []
  if (input.toolMode === "callables_only")
    return input.harnessCodeModeTool === undefined
      ? []
      : [input.harnessCodeModeTool]
  return (input.roster?.callables ?? []).flatMap((callable) =>
    callable.source.group === "processor_native" &&
    callable.source.sourceId === input.processorId
      ? [callableToolName(callable.address)]
      : [],
  )
}
