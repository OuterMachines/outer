import type { AccountAgent } from "@outer/gate/contracts/account-settings"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import type { SpaceExecutionSetup } from "@outer/gate/contracts/space-messages"
import type { Types } from "effect"

const withoutAgent = (execution: ExecutionSelectionTuple) => {
  const { agentId: _agent, ...rest } = execution
  return rest
}

export function seededAgent(input: {
  readonly name: string
  readonly setup: SpaceExecutionSetup
}): AccountAgent | undefined {
  const defaults = input.setup.defaults
  const allowed = input.setup.processors.filter(
    (processor) =>
      (processor.models ?? []).some((model) => model.liveCall !== true) &&
      (defaults === undefined ||
        defaults.processorSelection.mode === "all" ||
        defaults.processorSelection.processorIds.includes(
          processor.processorId,
        )),
  )
  if (allowed.length === 0) return undefined
  const agent: Types.Mutable<AccountAgent> = {
    name: input.name,
    harnesses: allowed.map((processor) => ({
      processorId: processor.processorId,
    })),
  }
  if (defaults?.modelSelection?.mode === "selected")
    agent.models = defaults.modelSelection.modelRouteRefs
  if (defaults?.default !== undefined)
    agent.default = withoutAgent(defaults.default)
  if (defaults?.permission !== undefined)
    agent.permission = withoutAgent(defaults.permission)
  if (defaults?.permissionReviewer !== undefined)
    agent.permissionReviewer = defaults.permissionReviewer
  if (defaults?.voice !== undefined) agent.voice = withoutAgent(defaults.voice)
  return agent
}
