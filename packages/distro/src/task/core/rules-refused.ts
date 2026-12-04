import { RULES_REFUSED_SOURCE, type TaskTurn } from "@outer/gate/contracts/task"

const RULES_REFUSAL_TELLINGS = 2

export function rulesRefusedCommandKey(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return `${RULES_REFUSED_SOURCE}:${input.attemptId}:${input.taskId}`
}

export function mayTellOfRefusedRules(task: {
  readonly turns: ReadonlyArray<Pick<TaskTurn, "origin">>
}) {
  return (
    task.turns.filter(
      ({ origin }) =>
        origin.kind === "system" && origin.source === RULES_REFUSED_SOURCE,
    ).length < RULES_REFUSAL_TELLINGS
  )
}

export function rulesRefusedText(reason: string) {
  return `Your change to this Space's rules was refused, so it was not applied and nobody was asked: ${reason} Correct it, or put the rules back as they were, then finish. Your other changes are kept.`
}

export function rulesNotAppliedText(reason: string) {
  return `The change to this Space's rules was not applied: ${reason}`
}
