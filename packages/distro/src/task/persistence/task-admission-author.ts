import { type SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  journalPersistence,
  journalSpaceScope,
  type JournalEntry,
  journalReadableRecordSchemaVersions,
} from "#outer/journal/entry"
import { readJournalEntries } from "#outer/journal/seated-stream"

export const TASK_ADMITTED = "task.admitted"
export const TASK_KIND_VERSION = 1
export const TASK_GOAL_REVISED = "task.goal.revised"

export function opensItsRoot(entry: JournalEntry) {
  return (
    entry.kind === TASK_ADMITTED &&
    entry.group === "conversation" &&
    entry.seat?.position === 1 &&
    entry.content.length === 4 &&
    typeof entry.value === "object" &&
    entry.value !== null &&
    "rootId" in entry.value &&
    entry.value.rootId === entry.subject
  )
}

export function taskAdmissionAuthor(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.gen(function* () {
    const row = yield* database.db
      .select({ spaceId: taskRows.spaceId })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
      .pipe(Effect.mapError(journalPersistence("The Task row is unreadable.")))
    if (row === undefined) return null
    const [admitted] = yield* readJournalEntries({
      database,
      scope: journalSpaceScope(row.spaceId),
      groups: ["conversation"],
      subject: taskId,
      recordSchemaVersions: journalReadableRecordSchemaVersions(
        TASK_ADMITTED,
        TASK_KIND_VERSION,
      ),
    })
    if (admitted === undefined) return null
    return admitted.author.kind === "person"
      ? admitted.author.person
      : admitted.author.for.kind === "context_identity"
        ? admitted.author.for
        : null
  })
}
