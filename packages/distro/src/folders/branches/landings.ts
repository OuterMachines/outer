import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"
import { ExecutionCoreStoreError } from "#outer/execution-core/ports"
import { taskBranchLandings } from "#outer/folders/branches/schema"
import type { BranchLine } from "#outer/folders/branches/start"

export type BranchLanding = typeof taskBranchLandings.$inferSelect

const failed = (message: string) => (cause: unknown) =>
  new ExecutionCoreStoreError({ message, cause })

export const LANDED_ON_FOLDER = "folder"

export function landedOnLine(line: BranchLine) {
  return `${line.key}:${line.name}`
}

export function landedOnTask(taskId: string) {
  return `task:${taskId}`
}

export function recordLanding(landing: BranchLanding) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .insert(taskBranchLandings)
      .values(landing)
      .onConflictDoUpdate({
        target: [taskBranchLandings.copyId, taskBranchLandings.line],
        set: {
          versionId: landing.versionId,
          revision: landing.revision,
          whereStarted: landing.whereStarted,
          landedAt: landing.landedAt,
        },
      })
      .run()
      .pipe(
        Effect.mapError(
          failed("Where the Task's changes landed could not be recorded."),
        ),
      )
  })
}

export function landingsOf(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select()
      .from(taskBranchLandings)
      .where(eq(taskBranchLandings.taskId, taskId))
      .all()
      .pipe(
        Effect.mapError(
          failed("Where the Task's changes landed could not be read."),
        ),
      )
  })
}

export function dropLandingsOf(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(taskBranchLandings)
      .where(eq(taskBranchLandings.taskId, taskId))
      .run()
      .pipe(
        Effect.mapError(
          failed("Where the ended Task's changes landed could not be removed."),
        ),
      )
  })
}

export function dropLandingsOfFolder(taskId: string, folderId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(taskBranchLandings)
      .where(
        and(
          eq(taskBranchLandings.taskId, taskId),
          eq(taskBranchLandings.folderId, folderId),
        ),
      )
      .run()
      .pipe(
        Effect.mapError(
          failed(
            "Where the dropped branch's changes landed could not be removed.",
          ),
        ),
      )
  })
}
