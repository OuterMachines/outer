import { Option, Schema } from "effect"
import {
  journalReadableRecordSchemaVersions,
  type JournalEntry,
} from "#outer/journal/entry"
import { TaskPurgedSchema } from "#outer/roots/task-purge"
import {
  TASK_SUBTREE_PURGED,
  TaskSubtreePurgedSchema,
} from "#outer/roots/task-subtree-purge"
import { TASK_PURGED, TASK_PURGED_VERSION } from "#outer/roots/task-purged"

export const taskPurgeVersions = () => [
  ...journalReadableRecordSchemaVersions(TASK_PURGED, TASK_PURGED_VERSION),
  ...journalReadableRecordSchemaVersions(TASK_SUBTREE_PURGED, 1),
]

export function purgeIncludesTask(purge: JournalEntry, taskId: string) {
  const purged = Schema.decodeUnknownOption(
    purge.kind === TASK_SUBTREE_PURGED
      ? TaskSubtreePurgedSchema
      : TaskPurgedSchema,
  )(purge.value)
  return Option.isSome(purged) && purged.value.taskIds.includes(taskId)
}
