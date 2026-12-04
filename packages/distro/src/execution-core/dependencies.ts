import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, notExists, notInArray } from "drizzle-orm"
import { Effect } from "effect"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { outerTaskErasures } from "#outer/database/task-erasure-schema"
import type { DependencyRow } from "#outer/execution-core/ports"
import { storeFailure } from "#outer/execution-core/rows"
import { executionDependencies } from "#outer/execution-core/schema"

const keptDependencyRows = tableReadFamily<ReadonlyArray<DependencyRow>>()

function dependencyReadKey(side: string, taskIds: ReadonlyArray<string>) {
  return JSON.stringify([side, [...new Set(taskIds)].toSorted()])
}

type DeclaredDependency = {
  readonly taskId: string
  readonly deadline?: string | undefined
}

export function dependencyRowValues(input: {
  readonly dependentTaskId: string
  readonly dependsOn: ReadonlyArray<DeclaredDependency>
  readonly at: string
}): Array<DependencyRow> {
  return input.dependsOn.map((dependency) => ({
    dependentTaskId: input.dependentTaskId,
    sourceTaskId: dependency.taskId,
    deadline: dependency.deadline ?? null,
    createdAt: input.at,
  }))
}

export function sameDependencies(
  left: ReadonlyArray<DeclaredDependency>,
  right: ReadonlyArray<DeclaredDependency>,
) {
  return (
    left === right ||
    (left.length === right.length &&
      left.every(
        (dependency, index) =>
          dependency.taskId === right[index]?.taskId &&
          dependency.deadline === right[index]?.deadline,
      ))
  )
}

export function writeDependencyRows(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly dependentTaskId: string
    readonly dependsOn: ReadonlyArray<DeclaredDependency>
    readonly at: string
    readonly previous?: ReadonlyArray<DeclaredDependency> | undefined
  },
) {
  return Effect.gen(function* () {
    const rows = dependencyRowValues(input)
    if (input.previous !== undefined) {
      const kept = new Set(rows.map((row) => row.sourceTaskId))
      const held = new Set(
        input.previous.map((dependency) => dependency.taskId),
      )
      const dropped = [...held].filter((taskId) => !kept.has(taskId))
      const added = rows.filter((row) => !held.has(row.sourceTaskId))
      if (dropped.length > 0)
        yield* database.db
          .delete(executionDependencies)
          .where(
            and(
              eq(executionDependencies.dependentTaskId, input.dependentTaskId),
              inArray(executionDependencies.sourceTaskId, dropped),
            ),
          )
          .run()
      if (added.length > 0)
        yield* database.db
          .insert(executionDependencies)
          .values(added)
          .onConflictDoNothing()
          .run()
      return
    }
    yield* database.db
      .delete(executionDependencies)
      .where(
        and(
          eq(executionDependencies.dependentTaskId, input.dependentTaskId),
          rows.length === 0
            ? undefined
            : notInArray(
                executionDependencies.sourceTaskId,
                rows.map((row) => row.sourceTaskId),
              ),
        ),
      )
      .run()
    if (rows.length > 0)
      yield* database.db
        .insert(executionDependencies)
        .values(rows)
        .onConflictDoNothing()
        .run()
  })
}

export function dependentsOf(sourceTaskIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (sourceTaskIds.length === 0) return []
    const database = yield* SqliteGatewayDatabase
    const rows: ReadonlyArray<DependencyRow> = yield* keptDependencyRows(
      database,
    )
      .read(
        dependencyReadKey("sources", sourceTaskIds),
        "",
        database.db
          .select()
          .from(executionDependencies)
          .where(
            inArray(executionDependencies.sourceTaskId, [
              ...new Set(sourceTaskIds),
            ]),
          )
          .all(),
      )
      .pipe(
        Effect.mapError(
          storeFailure("The dependency rows of the sources could not be read."),
        ),
      )
    return rows
  })
}

const keptDependingTasks = tableReadFamily<boolean>()

export function dependsOnAny(
  database: SqliteGatewayDatabaseService,
  dependentTaskId: string,
) {
  return keptDependingTasks(database).read(
    dependentTaskId,
    "",
    database.db
      .select({ taskId: executionDependencies.dependentTaskId })
      .from(executionDependencies)
      .where(eq(executionDependencies.dependentTaskId, dependentTaskId))
      .limit(1)
      .get()
      .pipe(Effect.map((row) => row !== undefined)),
  )
}

export function dependenciesOf(dependentTaskIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (dependentTaskIds.length === 0) return []
    const database = yield* SqliteGatewayDatabase
    const read = database.db
      .select()
      .from(executionDependencies)
      .where(
        and(
          inArray(executionDependencies.dependentTaskId, [
            ...new Set(dependentTaskIds),
          ]),
          notExists(
            database.db
              .select({ taskId: outerTaskErasures.taskId })
              .from(outerTaskErasures)
              .where(
                eq(
                  outerTaskErasures.taskId,
                  executionDependencies.sourceTaskId,
                ),
              ),
          ),
        ),
      )
      .all()
    const rows: ReadonlyArray<DependencyRow> = yield* keptDependencyRows(
      database,
    )
      .read(dependencyReadKey("dependents", dependentTaskIds), "", read)
      .pipe(
        Effect.mapError(
          storeFailure("The Task's dependency rows could not be read."),
        ),
      )
    return rows
  })
}

export function dropDependencyRows(taskIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (taskIds.length === 0) return
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(executionDependencies)
      .where(inArray(executionDependencies.dependentTaskId, [...taskIds]))
      .run()
      .pipe(
        Effect.mapError(
          storeFailure(
            "The erased Tasks' dependency rows could not be removed.",
          ),
        ),
      )
  })
}
