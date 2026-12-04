import { canonicalJson } from "@outer/utils/canonical-json"
import type { AuthoredSubmission, TaskTurn } from "@outer/gate/contracts/task"
import { Option } from "effect"
import { recordValue } from "#outer/task/invocation/scheduler-internal/coerce"

type WithTurns = {
  readonly content: { readonly turns: ReadonlyArray<TaskTurn> }
}

function steeringCommandKey(turn: Pick<TaskTurn, "metadata">) {
  const steering = recordValue(recordValue(turn.metadata).steering)
  return typeof steering.commandKey === "string"
    ? steering.commandKey
    : undefined
}

export function taskSteeredByCommand<W extends WithTurns>(
  tasks: ReadonlyArray<W>,
  commandKey: string,
) {
  return Option.fromUndefinedOr(
    tasks.find((task) =>
      task.content.turns.some(
        (turn) => steeringCommandKey(turn) === commandKey,
      ),
    ),
  )
}

function steeringTurn(task: WithTurns, commandKey: string) {
  return task.content.turns.find(
    (candidate) => steeringCommandKey(candidate) === commandKey,
  )
}

export function steeringTurnMatches(
  task: WithTurns,
  commandKey: string,
  submission: AuthoredSubmission,
) {
  const turn = steeringTurn(task, commandKey)
  return (
    turn !== undefined &&
    canonicalJson(turn.submission) === canonicalJson(submission)
  )
}
