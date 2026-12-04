import type { TaskRecord } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import { taskDeliveryOf } from "#outer/task/composition/task-delivery"
import { takesQuestionTurn } from "#outer/task/core/question-rise"
import { nextInChain, startedFromTaskIdOf } from "#outer/task/core/started-from"

type Contactable = Pick<
  TaskRecord,
  | "taskId"
  | "rootRef"
  | "lineage"
  | "declaration"
  | "origin"
  | "identity"
  | "executor"
  | "settlement"
>

type ContactPorts<T extends Contactable, E, R> = {
  readonly taskOf: (taskId: string) => Effect.Effect<Option.Option<T>, E, R>
  readonly conversationOf: (input: {
    readonly spaceId: string
    readonly personId: string
  }) => Effect.Effect<string | undefined, E, R>
}

function speaksToItsPerson(task: Contactable) {
  return (
    Option.isSome(taskDeliveryOf(task)) ||
    (task.rootRef.taskId === task.taskId &&
      startedFromTaskIdOf(task) === undefined &&
      (task.declaration === undefined || task.declaration.default === true))
  )
}

export function pointOfContactOf<T extends Contactable, E, R>(input: {
  readonly task: T
  readonly ports: ContactPorts<T, E, R>
}): Effect.Effect<string | undefined, E, R> {
  return Effect.gen(function* () {
    const visited = new Set<string>([input.task.taskId])
    let top: T | undefined = takesQuestionTurn(input.task)
      ? input.task
      : undefined
    let nextId = nextInChain(input.task)
    while (nextId !== undefined && !visited.has(nextId)) {
      visited.add(nextId)
      const next = yield* input.ports.taskOf(nextId)
      if (Option.isNone(next)) break
      if (takesQuestionTurn(next.value)) top = next.value
      nextId = nextInChain(next.value)
    }
    if (top !== undefined && speaksToItsPerson(top)) return top.taskId
    return yield* input.ports.conversationOf({
      spaceId: input.task.identity.spaceId,
      personId: input.task.identity.personId,
    })
  })
}
