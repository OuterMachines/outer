import {
  type ContractRule,
  contractRule,
} from "@outer/gate/contracts/contract-rule"

const TASK_CREATE_NODE_DEPTHS = 31

const taskCreateTakesNoDue = Array.from(
  { length: TASK_CREATE_NODE_DEPTHS },
  (_, depth) =>
    contractRule({
      id: `task-create-takes-no-due-at-depth-${depth}`,
      message: "http:task.create",
      direction: "request",
      pointer: `/trees/*${"/children/*".repeat(depth)}/due`,
      change: { kind: "remove" },
    }),
)

export const CONTRACT_RULES: ReadonlyArray<ContractRule> = [
  ...taskCreateTakesNoDue,
]
