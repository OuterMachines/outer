import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import {
  sameDeclarationRef,
  taskDeclarationRef,
  type TaskDeclaration,
} from "@outer/gate/contracts/space-declaration"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import { type StoredTask } from "#outer/task/persistence/task-attempts"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"

export type DeclaredRoot = StoredTask & {
  readonly declaration: TaskDeclaration
  readonly spaceId: string
}

export function spaceDeclarationsAuthorityRef(spaceId: string) {
  return `space-declarations:${spaceId}`
}

export function declaredRootOf(rootId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const held = yield* cachedTaskRow(database, rootId)
    if (held === undefined) return Option.none<DeclaredRoot>()
    const row = held.row
    const task = yield* storedTaskOfRow(database, row)
    return task.declaration === undefined || task.rootRef.taskId !== rootId
      ? Option.none<DeclaredRoot>()
      : Option.some({
          ...task,
          declaration: task.declaration,
          spaceId: row.spaceId,
        })
  })
}

export function isGroupConversation(task: {
  readonly taskId: string
  readonly rootRef: { readonly taskId: string }
  readonly declaration?: TaskDeclaration | undefined
}) {
  return (
    task.taskId === task.rootRef.taskId &&
    task.declaration?.withoutGoal === true &&
    task.declaration.default === true &&
    task.declaration.member === undefined
  )
}

export function rulesNoLongerDeclare(
  declaration: TaskDeclaration,
  rules: SpaceRules,
) {
  const ref = taskDeclarationRef(declaration)
  return (
    rules.off.some((off) => sameDeclarationRef(off, ref)) ||
    (declaration.plugin === undefined &&
      !rules.declarations.some((declared) => declared.key === declaration.key))
  )
}
