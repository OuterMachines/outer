import {
  TaskControlRecordSchema,
  taskControlDomain,
} from "@outer/gate/contracts/task-commands"
import type { TaskSnapshotRoot } from "@outer/gate/contracts/task-authority"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Schema } from "effect"
import { journalEntryEvidenceRef } from "#outer/conversation/conversation-reader"
import {
  readTaskCommandRecords,
  type TaskCommandRecord,
} from "#outer/task/commands/task-command-kind"

type TaskControlRecord = Schema.Schema.Type<typeof TaskControlRecordSchema>

export class TaskControlCommitError extends Data.TaggedError(
  "TaskControlCommitError",
)<{
  readonly code:
    | "invalid_record"
    | "not_found"
    | "stale_head"
    | "idempotency_conflict"
    | "authority_refused"
    | "persistence"
  readonly message: string
}> {}

const decodeControl = Schema.decodeUnknownEffect(TaskControlRecordSchema, {
  onExcessProperty: "error",
})

export function taskCommandEffectRef(record: {
  readonly entry: Pick<TaskCommandRecord["entry"], "entryId">
  readonly command: TaskCommandRecord["command"]
}) {
  return journalEntryEvidenceRef({
    taskId: record.command.rootId,
    entryId: record.entry.entryId,
  })
}

export function taskControlOf(record: TaskCommandRecord) {
  return decodeControl({
    rootId: record.command.rootId,
    revisionId: record.revisionId,
    parentRevisionId: record.parentRevisionId,
    command: record.command,
    effectEvidenceRef: taskCommandEffectRef(record),
    committedAt: record.entry.authoredAt,
  })
}

export function readTaskControls(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
}) {
  return readTaskCommandRecords(input).pipe(
    Effect.flatMap((records) => Effect.forEach(records, taskControlOf)),
  )
}

export function taskControlHeads(
  controls: ReadonlyArray<TaskControlRecord>,
): TaskSnapshotRoot["controlHeads"] {
  const head = (domain: "result" | "retention") => {
    const chain = controls.filter(
      (control) => taskControlDomain(control.command) === domain,
    )
    const replaced = new Set(chain.map((control) => control.parentRevisionId))
    return (
      chain.findLast((control) => !replaced.has(control.revisionId))
        ?.revisionId ?? null
    )
  }
  return {
    result: head("result"),
    retention: head("retention"),
  }
}
