import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"

import { Effect, Option } from "effect"
import {
  OuterRootRepository,
  type RootRepositoryFailure,
} from "#outer/roots/repository"
import { TaskPolicyError } from "#outer/roots/service"

export const taskExecutionIdentity = (rootId: string) =>
  Effect.gen(function* () {
    const taskTrees = yield* OuterRootRepository
    const identity = yield* taskTrees.getTaskIdentity(rootId)
    if (Option.isNone(identity))
      return yield* Effect.fail(
        new TaskPolicyError({
          rootId,
          operation: "requireExecutionIdentity",
          reason: "The root Task execution context is absent.",
        }),
      )
    return identity.value
  })

export function rootForRuntimeIdentity(input: {
  readonly rootId: string
  readonly personId: string
  readonly spaceId?: string | null
}): Effect.Effect<
  TaskSnapshot | null,
  RootRepositoryFailure,
  OuterRootRepository
> {
  return Effect.gen(function* () {
    const taskTrees = yield* OuterRootRepository
    const taskTree = yield* taskTrees.getRoot(input.rootId)
    if (Option.isNone(taskTree)) return null
    const identity = yield* taskTrees.getTaskIdentity(input.rootId)
    if (Option.isNone(identity)) return null
    if (identity.value.personId !== input.personId) return null
    if (input.spaceId && identity.value.spaceId !== input.spaceId) {
      return null
    }
    return taskTree.value
  })
}
