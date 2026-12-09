import type { TaskRecord } from "@outer/gate/contracts/task"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { Effect, Option } from "effect"

type Placed = Pick<TaskRecord, "taskId" | "rootRef" | "lineage">

export function startedFromTaskIdOf(task: Pick<TaskRecord, "lineage">) {
  const edge = task.lineage?.find(
    (candidate) => candidate.relation === "started_from",
  )?.taskRef
  return edge?.kind === "task" ? edge.taskId : undefined
}

export function sentFromAnotherSpace<
  T extends Pick<TaskRecord, "lineage" | "identity" | "returnTo">,
  E,
  R,
>(input: {
  readonly task: T
  readonly taskOf: (taskId: string) => Effect.Effect<Option.Option<T>, E, R>
}) {
  return Effect.gen(function* () {
    const sourceId = startedFromTaskIdOf(input.task)
    if (sourceId === undefined) return false
    const routedFrom = input.task.returnTo?.route?.spaceId
    if (routedFrom !== undefined)
      return routedFrom !== input.task.identity.spaceId
    const source = yield* input.taskOf(sourceId)
    return (
      Option.isSome(source) &&
      source.value.identity.spaceId !== input.task.identity.spaceId
    )
  })
}

export function nextInChain(current: Placed) {
  return (
    startedFromTaskIdOf(current) ??
    (current.rootRef.taskId === current.taskId
      ? undefined
      : (parentTaskIdOf(current) ?? current.rootRef.taskId))
  )
}

export function startedFromRoot<T extends Placed, E, R>(input: {
  readonly task: T
  readonly rootId: string
  readonly taskOf: (taskId: string) => Effect.Effect<Option.Option<T>, E, R>
}) {
  return Effect.gen(function* () {
    const visited = new Set<string>()
    let current = input.task
    while (!visited.has(current.taskId)) {
      if (current.rootRef.taskId === input.rootId) return true
      visited.add(current.taskId)
      const nextId = nextInChain(current)
      if (nextId === undefined) return false
      const next = yield* input.taskOf(nextId)
      if (Option.isNone(next)) return false
      current = next.value
    }
    return false
  })
}

export function startedElsewhereTaskId<T extends Placed, E, R>(input: {
  readonly task: T
  readonly taskOf: (taskId: string) => Effect.Effect<Option.Option<T>, E, R>
}) {
  return Effect.gen(function* () {
    const visited = new Set<string>()
    let current = input.task
    while (!visited.has(current.taskId)) {
      visited.add(current.taskId)
      if (startedFromTaskIdOf(current) !== undefined) return current.taskId
      if (current.rootRef.taskId === current.taskId) return undefined
      const next = yield* input.taskOf(
        parentTaskIdOf(current) ?? current.rootRef.taskId,
      )
      if (Option.isNone(next)) return undefined
      current = next.value
    }
    return undefined
  })
}

export function askedInRootId<T extends Placed, E, R>(input: {
  readonly task: T
  readonly taskOf: (taskId: string) => Effect.Effect<Option.Option<T>, E, R>
}) {
  return Effect.gen(function* () {
    const visited = new Set<string>()
    let current = input.task
    while (!visited.has(current.taskId)) {
      visited.add(current.taskId)
      const nextId = nextInChain(current)
      if (nextId === undefined) return current.taskId
      const next = yield* input.taskOf(nextId)
      if (Option.isNone(next)) return current.rootRef.taskId
      current = next.value
    }
    return current.rootRef.taskId
  })
}

export function answeredInRootId<T extends Placed, E, R>(input: {
  readonly task: T
  readonly listedIn: string
  readonly taskOf: (taskId: string) => Effect.Effect<Option.Option<T>, E, R>
}) {
  return Effect.gen(function* () {
    if ((yield* startedElsewhereTaskId(input)) === input.listedIn)
      return input.listedIn
    return yield* askedInRootId(input)
  })
}
