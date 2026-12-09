import { storedTasksOfRows } from "#outer/execution-core/task-rows"
import {
  sameDeclarationRef,
  taskDeclarationRef,
} from "@outer/gate/contracts/space-declaration"
import { type SpaceRules } from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, isNotNull } from "drizzle-orm"
import { Effect, Option } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { claimedDefaultRef } from "#outer/spaces/space-declarations"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  declaredRootOf,
  type DeclaredRoot,
  isGroupConversation,
} from "#outer/spaces/declared-root"

export { declaredRootOf, type DeclaredRoot } from "#outer/spaces/declared-root"

export function declaredRootsInSpace(spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(taskRows)
      .where(
        and(
          eq(taskRows.spaceId, spaceId),
          eq(taskRows.rootId, taskRows.taskId),
          isNotNull(taskRows.declaredKey),
        ),
      )
      .orderBy(asc(taskRows.createdAt), asc(taskRows.taskId))
      .all()
    const tasks = yield* storedTasksOfRows(database, rows)
    return tasks.flatMap(
      (task): ReadonlyArray<DeclaredRoot> =>
        task.declaration === undefined
          ? []
          : [
              {
                ...task,
                declaration: task.declaration,
                spaceId: task.identity.spaceId,
              },
            ],
    )
  })
}

export function openDeclaredRoots(spaceId: string) {
  return declaredRootsInSpace(spaceId).pipe(
    Effect.map((roots) => roots.filter((root) => root.settlement === null)),
  )
}

export function conversationRootOf(rootId: string) {
  return declaredRootOf(rootId).pipe(
    Effect.map(Option.filter((root) => root.declaration.withoutGoal === true)),
  )
}

export function groupConversationOf(rootId: string) {
  return conversationRootOf(rootId).pipe(
    Effect.map(Option.filter(isGroupConversation)),
  )
}

export function privateRootHides(input: {
  readonly root: Pick<DeclaredRoot, "declaration">
  readonly viewer: string
}) {
  return (
    input.root.declaration.member !== undefined &&
    input.root.declaration.member !== input.viewer
  )
}

export function defaultRootFor(input: {
  readonly spaceId: string
  readonly viewer: string
}) {
  return Effect.gen(function* () {
    const rules = yield* (yield* SpaceRulesStore).current(input.spaceId).pipe(
      Effect.map((view) => Option.some(view.rules)),
      Effect.catchIf(
        (cause) => cause.code === "rules_missing",
        () => Effect.succeed(Option.none()),
      ),
    )
    if (Option.isNone(rules)) return Option.none<DeclaredRoot>()
    return yield* defaultRootUnder({ ...input, rules: rules.value })
  })
}

export function defaultRootUnder(input: {
  readonly spaceId: string
  readonly rules: SpaceRules
  readonly viewer: string
}) {
  return Effect.gen(function* () {
    const reachable = (yield* openDeclaredRoots(input.spaceId)).filter(
      (root) => !privateRootHides({ root, viewer: input.viewer }),
    )
    const chosen = claimedDefaultRef({
      rules: input.rules,
      claims: reachable
        .filter((root) => root.declaration.default === true)
        .map((root) => taskDeclarationRef(root.declaration)),
    })
    if (Option.isNone(chosen)) return Option.none<DeclaredRoot>()
    const matching = reachable.filter((root) =>
      sameDeclarationRef(taskDeclarationRef(root.declaration), chosen.value),
    )
    return Option.fromUndefinedOr(
      matching.find((root) => root.declaration.member === input.viewer) ??
        matching.find((root) => root.declaration.member === undefined),
    )
  })
}
