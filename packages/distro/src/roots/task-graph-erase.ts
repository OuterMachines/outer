import { forgetSpaceTasks } from "#outer/task/short-id"
import { withTaskAttempts } from "#outer/task/persistence/task-attempts"
import { readStoredTasks } from "#outer/execution-core/task-rows"
import {
  executionAttempts,
  executionDependencies,
} from "#outer/execution-core/schema"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, ne } from "drizzle-orm"
import { Clock, Data, Effect } from "effect"
import {
  outerRootResponsibilityGraphRevisions,
  outerRootViewerStates,
} from "#outer/database/task-authority-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { dropDependencyRows } from "#outer/execution-core/dependencies"
import { rootRowWhere, subtreeOf } from "#outer/roots/root-space"
import { outerTaskErasures } from "#outer/database/task-erasure-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  collectJournalContent,
  collectJournalTextsOf,
} from "#outer/journal/content"
import { journalSpaceScope } from "#outer/journal/entry"
import type { FleetFactScope } from "@outer/gate/contracts/fleet-fact"
import { removeSearchDocumentsOfTasks } from "#outer/search/search-index"
import {
  eraseFolderRecordsOfTasks,
  eraseTaskFolderRecordsForRetention,
} from "#outer/folders/retention"
import { eraseTaskAdmissionRecordsForRetention } from "#outer/spaces/space-retention"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { releaseRevisionContent } from "#outer/task/persistence/revision-content"
import { everyTaskRowChanged } from "#outer/task/persistence/task-row-generations"
import { announceTaskErasure } from "#outer/task/persistence/task-erasures"
import { stageMessageFilesOfErasedTasks } from "#outer/retention/erased-message-files"

export class TaskGraphEraseError extends Data.TaggedError(
  "TaskGraphEraseError",
)<{
  readonly rootId: string
  readonly message: string
  readonly cause?: unknown
}> {}

export function eraseTaskGraph(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
  readonly scope: FleetFactScope
  readonly subjects: ReadonlyArray<string>
}) {
  const { database, rootId } = input
  const db = database.db
  return withSqliteTransaction(
    Effect.gen(function* () {
      const taskTree = yield* db
        .select({ spaceId: taskRows.spaceId })
        .from(taskRows)
        .where(rootRowWhere(rootId))
        .get()
      const ownedTasks =
        taskTree === undefined
          ? []
          : yield* withTaskAttempts({
              database,
              tasks: yield* readStoredTasks(
                database,
                eq(taskRows.rootId, rootId),
              ),
            })
      const collected = new Map<string, FleetFactScope>([
        ...[rootId, ...input.subjects].map(
          (subject) => [subject, input.scope] as const,
        ),
        ...ownedTasks.map(
          (task) =>
            [task.taskId, journalSpaceScope(task.identity.spaceId)] as const,
        ),
      ])
      yield* stageMessageFilesOfErasedTasks({
        database,
        places: [...collected].map(([subject, scope]) => ({ scope, subject })),
        tasks: ownedTasks,
      })
      for (const [subject, scope] of collected)
        yield* collectJournalContent({ database, scope, subject })
      yield* removeSearchDocumentsOfTasks({
        database,
        taskIds: [...collected.keys()],
      })
      if (taskTree === undefined) return false
      for (const row of yield* db
        .select()
        .from(outerRootResponsibilityGraphRevisions)
        .where(eq(outerRootResponsibilityGraphRevisions.rootId, rootId))
        .orderBy(desc(outerRootResponsibilityGraphRevisions.revision))
        .all())
        yield* db
          .delete(outerRootResponsibilityGraphRevisions)
          .where(
            and(
              eq(outerRootResponsibilityGraphRevisions.rootId, rootId),
              eq(
                outerRootResponsibilityGraphRevisions.revisionId,
                row.revisionId,
              ),
            ),
          )
          .run()
      yield* db
        .delete(outerRootViewerStates)
        .where(eq(outerRootViewerStates.rootId, rootId))
        .run()
      yield* eraseTaskFolderRecordsForRetention(rootId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      )
      yield* eraseTaskAdmissionRecordsForRetention(rootId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      )
      yield* dropDependencyRows(
        (yield* db
          .select({ taskId: taskRows.taskId })
          .from(taskRows)
          .where(eq(taskRows.rootId, rootId))
          .all()).map((row) => row.taskId),
      ).pipe(Effect.provideService(SqliteGatewayDatabase, database))
      yield* db
        .delete(taskRows)
        .where(and(eq(taskRows.rootId, rootId), ne(taskRows.taskId, rootId)))
        .run()
      yield* db.delete(taskRows).where(rootRowWhere(rootId)).run()
      yield* everyTaskRowChanged(database)
      yield* announceTaskErasure(database, [
        ...new Set([rootId, ...ownedTasks.map((task) => task.taskId)]),
      ])
      yield* forgetSpaceTasks(database)
      yield* db
        .update(executionAttempts)
        .set({ viewJson: null })
        .where(
          inArray(
            executionAttempts.taskId,
            ownedTasks.map((task) => task.taskId),
          ),
        )
        .run()
      for (const task of ownedTasks)
        yield* collectJournalTextsOf({
          database,
          scope: journalSpaceScope(task.identity.spaceId),
          subject: task.taskId,
        })
      yield* releaseRevisionContent({
        database,
        released: ownedTasks.flatMap(
          (task) => latestOwnAttempt(task)?.dependencyResults ?? [],
        ),
      })
      return true
    }),
    database,
  ).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskGraphEraseError
        ? cause
        : new TaskGraphEraseError({
            rootId,
            message: "The root Task's graph could not be erased.",
            cause,
          }),
    ),
  )
}

export function eraseTaskSubtree(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
  readonly taskId: string
}) {
  const { database, rootId, taskId } = input
  const db = database.db
  return withSqliteTransaction(
    Effect.gen(function* () {
      if (taskId === rootId) return []
      const rows = yield* db
        .select({
          taskId: taskRows.taskId,
          parentId: taskRows.parentId,
          spaceId: taskRows.spaceId,
        })
        .from(taskRows)
        .where(eq(taskRows.rootId, rootId))
        .all()
      const erased = [...subtreeOf(rows, { rootId, taskId })].toSorted(
        (left, right) => left.localeCompare(right),
      )
      if (erased.length === 0) return []
      const ownedTasks = yield* withTaskAttempts({
        database,
        tasks: yield* readStoredTasks(
          database,
          inArray(taskRows.taskId, erased),
        ),
      })
      yield* stageMessageFilesOfErasedTasks({
        database,
        places: rows
          .filter((candidate) => erased.includes(candidate.taskId))
          .map((row) => ({
            scope: journalSpaceScope(row.spaceId),
            subject: row.taskId,
          })),
        tasks: ownedTasks,
      })
      yield* eraseFolderRecordsOfTasks(erased).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      )
      for (const row of rows.filter((candidate) =>
        erased.includes(candidate.taskId),
      ))
        yield* collectJournalContent({
          database,
          scope: journalSpaceScope(row.spaceId),
          subject: row.taskId,
        })
      yield* dropDependencyRows(erased).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      )
      yield* db
        .delete(executionDependencies)
        .where(inArray(executionDependencies.sourceTaskId, erased))
        .run()
      const erasedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      for (const row of rows.filter((candidate) =>
        erased.includes(candidate.taskId),
      ))
        yield* db
          .insert(outerTaskErasures)
          .values({
            taskId: row.taskId,
            rootId,
            spaceId: row.spaceId,
            subtreeTaskId: taskId,
            erasedAt,
          })
          .onConflictDoNothing()
          .run()
      yield* db.delete(taskRows).where(inArray(taskRows.taskId, erased)).run()
      yield* everyTaskRowChanged(database)
      yield* announceTaskErasure(database, erased)
      yield* forgetSpaceTasks(database)
      yield* db
        .update(executionAttempts)
        .set({ viewJson: null })
        .where(inArray(executionAttempts.taskId, erased))
        .run()
      for (const row of rows.filter((candidate) =>
        erased.includes(candidate.taskId),
      ))
        yield* collectJournalTextsOf({
          database,
          scope: journalSpaceScope(row.spaceId),
          subject: row.taskId,
        })
      yield* removeSearchDocumentsOfTasks({ database, taskIds: erased })
      yield* releaseRevisionContent({
        database,
        released: ownedTasks.flatMap(
          (task) => latestOwnAttempt(task)?.dependencyResults ?? [],
        ),
      })
      return erased
    }),
    database,
  ).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskGraphEraseError
        ? cause
        : new TaskGraphEraseError({
            rootId,
            message: `Task ${taskId}'s subtree could not be erased.`,
            cause,
          }),
    ),
  )
}
