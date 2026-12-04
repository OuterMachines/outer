import type { RootQueryApi } from "#outer/roots/service"
import type { TaskQueryApi } from "#outer/task/queries/service"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import type { TaskView } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"

export function resolveTaskRootBacklink(input: {
  readonly taskTrees: Pick<
    RootQueryApi,
    "getRootForIdentity" | "getRootForOwner"
  >
  readonly queries: Pick<TaskQueryApi, "getTaskOwnerBinding">
  readonly task: Pick<TaskView, "taskId" | "rootRef" | "identity">
}) {
  return Effect.gen(function* () {
    const authored = yield* input.taskTrees.getRootForIdentity({
      rootId: input.task.rootRef.taskId,
      identity: input.task.identity,
    })
    if (Option.isSome(authored)) return authored
    const binding = yield* input.queries.getTaskOwnerBinding(input.task.taskId)
    if (binding === null) return Option.none<TaskSnapshot>()
    return yield* input.taskTrees.getRootForOwner({
      rootId: input.task.rootRef.taskId,
      ownerPrincipal: binding.ownerPrincipal,
    })
  })
}
