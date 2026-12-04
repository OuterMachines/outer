import {
  EVIDENCE_SCHEMA_VERSION,
  type EvidenceRecord,
} from "@outer/gate/contracts/evidence"
import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { type TaskEvidenceRef } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  readTaskArtifactListings,
  taskArtifactEvidenceRecord,
} from "#outer/task/artifacts/task-artifacts"
import {
  type ListedTaskOutput,
  readTaskOutputsOf,
  TaskOutputReadError,
} from "#outer/task/outputs/task-outputs"
import {
  JOURNAL_ENTRY_REF_KIND,
  journalEntryIdOf,
} from "#outer/conversation/conversation-reader"
import { readJournalEntry } from "#outer/journal/seated-stream"

function taskOutputEvidenceRecord(listed: ListedTaskOutput): EvidenceRecord {
  const subject = { kind: "task" as const, taskId: listed.output.taskId }
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    evidenceId: listed.ref.evidenceId,
    taskId: listed.output.taskId,
    kind: "fact",
    source: { kind: "system", label: "task output", ref: subject },
    subject,
    summary: `Authoritative Task output ${listed.output.outputId}.`,
    visibility: "task",
    createdAt: listed.output.recordedAt,
    metadata: { taskContent: { kind: "output", value: listed.output } },
  }
}

function readAdmission(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const row = yield* input.database.db
      .select()
      .from(taskRows)
      .where(eq(taskRows.taskId, input.taskId))
      .get()
    if (row === undefined) return undefined
    return yield* storedTaskOfRow(input.database, row)
  }).pipe(
    Effect.mapError(
      (cause) =>
        new TaskOutputReadError({
          taskId: input.taskId,
          message: "The Task's admission record is unreadable.",
          cause,
        }),
    ),
  )
}

function taskAdmissionEvidenceRecords(admitted: {
  readonly taskId: string
  readonly createdAt: string
  readonly initiatingEvidenceRefs: ReadonlyArray<TaskEvidenceRef>
}): ReadonlyArray<EvidenceRecord> {
  const subject = { kind: "task" as const, taskId: admitted.taskId }
  return admitted.initiatingEvidenceRefs.flatMap((ref) =>
    ref.taskId !== admitted.taskId ||
    journalEntryIdOf(ref.evidenceId) !== null ||
    (ref.kind !== "fact" && ref.kind !== "diagnostic")
      ? []
      : [
          {
            schemaVersion: EVIDENCE_SCHEMA_VERSION,
            evidenceId: ref.evidenceId,
            taskId: admitted.taskId,
            kind: ref.kind,
            source: { kind: "system", label: "task admission", ref: subject },
            subject,
            summary: `Task ${admitted.taskId} was admitted.`,
            visibility: "task",
            createdAt: admitted.createdAt,
          } satisfies EvidenceRecord,
        ],
  )
}

function admittedWith(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly ref: TaskEvidenceRef
}) {
  return readAdmission({
    database: input.database,
    taskId: input.ref.taskId,
  }).pipe(
    Effect.map(
      (admitted) =>
        admitted?.initiatingEvidenceRefs.some(
          (ref) =>
            ref.evidenceId === input.ref.evidenceId &&
            ref.taskId === input.ref.taskId &&
            ref.kind === input.ref.kind,
        ) ?? false,
    ),
  )
}

function readTaskEvidence(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}): Effect.Effect<ReadonlyArray<EvidenceRecord>, TaskOutputReadError> {
  return Effect.gen(function* () {
    const outputs = yield* readTaskOutputsOf(input)
    const artifacts = yield* readTaskArtifactListings(input).pipe(
      Effect.mapError(
        (cause) =>
          new TaskOutputReadError({
            taskId: input.taskId,
            message: "The Task's artifact listing is unreadable.",
            cause,
          }),
      ),
    )
    const admitted = yield* readAdmission(input)
    return [
      ...(admitted === undefined ? [] : taskAdmissionEvidenceRecords(admitted)),
      ...outputs.map(taskOutputEvidenceRecord),
      ...artifacts.map(taskArtifactEvidenceRecord),
    ].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  })
}

function readTaskEvidenceRecord(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly evidenceId: string
}) {
  return readTaskEvidence(input).pipe(
    Effect.map((records) =>
      Option.fromNullishOr(
        records.find((record) => record.evidenceId === input.evidenceId),
      ),
    ),
  )
}

export function taskCitationResolves(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly ref: TaskEvidenceRef
}): Effect.Effect<boolean, TaskOutputReadError> {
  return Effect.gen(function* () {
    const entryId = journalEntryIdOf(input.ref.evidenceId)
    const entry =
      entryId === null
        ? null
        : yield* readJournalEntry({ database: input.database, entryId }).pipe(
            Effect.mapError(
              (cause) =>
                new TaskOutputReadError({
                  taskId: input.ref.taskId,
                  message: "The cited Journal entry is unreadable.",
                  cause,
                }),
            ),
          )
    if (entry !== null && entry.subject === input.ref.taskId)
      return input.ref.kind === JOURNAL_ENTRY_REF_KIND
    if (yield* admittedWith(input)) return true
    const record = yield* readTaskEvidenceRecord({
      database: input.database,
      taskId: input.ref.taskId,
      evidenceId: input.ref.evidenceId,
    })
    return Option.isSome(record) && record.value.kind === input.ref.kind
  })
}

export type TaskEvidenceReads = {
  readonly getEvidence: (
    evidenceId: string,
    taskId: string,
  ) => Effect.Effect<Option.Option<EvidenceRecord>, TaskOutputReadError>
  readonly listEvidenceForTask: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<EvidenceRecord>, TaskOutputReadError>
}

export function taskEvidenceOf(
  database: SqliteGatewayDatabaseService,
): TaskEvidenceReads {
  return {
    getEvidence: (evidenceId, taskId) =>
      readTaskEvidenceRecord({ database, taskId, evidenceId }),
    listEvidenceForTask: (taskId) => readTaskEvidence({ database, taskId }),
  }
}
