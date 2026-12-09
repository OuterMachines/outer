import type { TaskRecord } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import { loadAuthoringAddressForTask } from "#outer/task/queries/return-address"
import { type DeclaredRoot, declaredRootOf } from "#outer/spaces/default-root"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { typedByPerson } from "#outer/conversation/typed-by-person"
import { storedTask } from "#outer/task/composition/task-delivery"
import { askedInRootId } from "#outer/task/core/started-from"

function privateRootOf(taskId: string) {
  return Effect.gen(function* () {
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select({ rootId: taskRows.rootId })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
    return row === undefined
      ? Option.none<DeclaredRoot>()
      : yield* declaredRootOf(row.rootId)
  })
}

function declaredRootPerson(taskId: string) {
  return Effect.gen(function* () {
    const root = yield* privateRootOf(taskId)
    if (Option.isNone(root)) return undefined
    if (root.value.declaration.member !== undefined)
      return {
        kind: "context_identity" as const,
        contextIdentityId: root.value.declaration.member,
      }
    const space = yield* readRulesSpace(
      yield* SqliteGatewayDatabase,
      root.value.spaceId,
    )
    return space.owner.kind === "context_identity" ? space.owner : undefined
  })
}

function ownRequester(
  task: Pick<TaskRecord, "taskId" | "origin" | "identity">,
) {
  return Effect.gen(function* () {
    if (task.origin.kind === "user") return task.origin.personId
    if (typedByPerson(task.origin)) return task.identity.personId
    const address = yield* loadAuthoringAddressForTask(task.taskId)
    const viewer =
      address === null
        ? yield* declaredRootPerson(task.taskId)
        : address.viewer.kind === "context_identity"
          ? address.viewer
          : undefined
    return viewer?.contextIdentityId ?? null
  })
}

export function communicationRequesterPersonId(
  task: Pick<
    TaskRecord,
    "taskId" | "origin" | "identity" | "rootRef" | "lineage"
  >,
) {
  return Effect.gen(function* () {
    const own = yield* ownRequester(task)
    if (own !== null) return own
    const database = yield* SqliteGatewayDatabase
    const frontId = yield* askedInRootId({
      task,
      taskOf: (taskId) => storedTask(database, taskId),
    })
    if (frontId === task.taskId) return own
    const front = yield* storedTask(database, frontId)
    return Option.isNone(front) ? null : yield* ownRequester(front.value)
  })
}
