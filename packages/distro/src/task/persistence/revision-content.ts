import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { storedTaskOfRow, type TaskRow } from "#outer/execution-core/task-rows"
import {
  taskAttemptsOfHeld,
  taskWithAttempts,
} from "#outer/task/persistence/task-attempts"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { hasOtherTasksInTree } from "#outer/task/persistence/task-tree-presence"
import type {
  TaskDependencyInputSchema,
  TaskRecord,
} from "@outer/gate/contracts/task"
import { and, eq, ne, sql } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { restoredConversationOf } from "#outer/conversation/conversation-reader"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { executionDependencies } from "#outer/execution-core/schema"
import { collectJournalContent } from "#outer/journal/content"
import { readJournalEntry } from "#outer/journal/seated-stream"
import { latestOwnAttempt } from "#outer/task/core/progress"
import {
  forkedOutputOf,
  producingAttemptOf,
} from "#outer/task/outputs/task-outputs"

type Consumption = Pick<
  Schema.Schema.Type<typeof TaskDependencyInputSchema>,
  "taskId" | "settlementRef"
>

const TASK_REVISED = "task.revised"

const decodeRevisedValue = Schema.decodeUnknownOption(
  Schema.Struct({ attemptId: Schema.String }),
)

function taskOfRow(database: SqliteGatewayDatabaseService, row: TaskRow) {
  return storedTaskOfRow(database, row).pipe(
    Effect.flatMap((task) => taskWithAttempts({ database, task })),
  )
}

function revisionBody(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entryRef: string
}) {
  return readJournalEntry({
    database: input.database,
    entryId: input.entryRef,
  }).pipe(
    Effect.map((entry) =>
      entry === null ||
      entry.kind !== TASK_REVISED ||
      entry.content[1] === undefined
        ? null
        : {
            scope: entry.scope,
            bodyRef: entry.content[1],
            attemptId: Option.match(decodeRevisedValue(entry.value), {
              onNone: () => null,
              onSome: (value) => value.attemptId,
            }),
          },
    ),
  )
}

const dependentsHeld = tableReadFamily<boolean>(1024)

function hasRevisionDependents(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly sourceTaskId: string
}) {
  return dependentsHeld(input.database).read(
    input.sourceTaskId,
    "",
    input.database.db
      .select({ taskId: executionDependencies.dependentTaskId })
      .from(executionDependencies)
      .where(eq(executionDependencies.sourceTaskId, input.sourceTaskId))
      .limit(1)
      .get()
      .pipe(Effect.map((row) => row !== undefined)),
  )
}

function revisionDependentsQuery(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly sourceTaskId: string
}) {
  return input.database.db
    .selectDistinct({ task: taskRows })
    .from(executionDependencies)
    .innerJoin(
      taskRows,
      eq(taskRows.taskId, executionDependencies.dependentTaskId),
    )
    .where(eq(executionDependencies.sourceTaskId, input.sourceTaskId))
}

const decodeTaskMetadata = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
)

function copiedByAnotherTask(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly source: Pick<TaskRecord, "attempts" | "rootRef" | "taskId">
  readonly bodyRef: string
}) {
  return Effect.gen(function* () {
    const outputIds = new Set(
      input.source.attempts.flatMap((attempt) =>
        attempt.output?.bodyRef === input.bodyRef
          ? [attempt.output.outputId]
          : [],
      ),
    )
    if (outputIds.size === 0) return false
    if (
      !(yield* hasOtherTasksInTree(input.database, {
        rootId: input.source.rootRef.taskId,
        taskId: input.source.taskId,
      }))
    )
      return false
    const rows = yield* input.database.db
      .select({
        metadataJson: sql<
          string | null
        >`json_extract(${taskRows.definitionJson}, '$.metadata')`,
      })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.rootId, input.source.rootRef.taskId),
          ne(taskRows.taskId, input.source.taskId),
        ),
      )
      .all()
    for (const row of rows) {
      if (row.metadataJson === null) continue
      const metadata = yield* decodeTaskMetadata(row.metadataJson)
      const forked = forkedOutputOf(metadata)
      if (
        forked?.sourceTaskId === input.source.taskId &&
        outputIds.has(forked.sourceOutputId)
      )
        return true
      const restored = restoredConversationOf(metadata)
      if (
        restored?.parentTaskId === input.source.taskId &&
        restored.outputs.some((output) => outputIds.has(output.parentOutputId))
      )
        return true
    }
    return false
  })
}

function collectOneRevision(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly sourceTaskId: string
  readonly entryRef: string
}) {
  return Effect.gen(function* () {
    const released = yield* revisionBody(input)
    if (released === null) return
    const held = yield* cachedTaskRow(input.database, input.sourceTaskId)
    if (held === undefined) return
    const source = {
      ...(yield* storedTaskOfRow(input.database, held.row)),
      ...(yield* taskAttemptsOfHeld(
        input.database,
        input.sourceTaskId,
        held.attempts,
      )),
    }
    const currentEntryRef = source.currentRevision?.settlement.entryRef
    if (source.standing !== true || currentEntryRef === input.entryRef) return
    const currentOutputId =
      source.currentRevision?.outputId ?? source.currentOutputId
    if (
      currentOutputId !== null &&
      currentOutputId !== undefined &&
      producingAttemptOf(source, currentOutputId)?.output?.bodyRef ===
        released.bodyRef
    )
      return
    const dependentRows = (yield* hasRevisionDependents(input))
      ? yield* revisionDependentsQuery(input).all()
      : []
    for (const row of dependentRows) {
      const dependent = yield* taskOfRow(input.database, row.task)
      const consumed = latestOwnAttempt(dependent)?.dependencyResults ?? []
      if (
        consumed.some(
          (result) =>
            result.taskId === input.sourceTaskId &&
            result.settlementRef === input.entryRef,
        )
      )
        return
    }
    if (
      yield* copiedByAnotherTask({
        database: input.database,
        source,
        bodyRef: released.bodyRef,
      })
    )
      return
    const releasedValues =
      source.attempts.find(
        (attempt) => attempt.attemptId === released.attemptId,
      )?.settlement?.values ?? []
    yield* collectJournalContent({
      database: input.database,
      scope: released.scope,
      subject: input.sourceTaskId,
      digests: [released.bodyRef, ...releasedValues.map((value) => value.ref)],
    })
  })
}

export function releaseRevisionContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly released: ReadonlyArray<Consumption>
}) {
  return Effect.forEach(
    input.released,
    (released) =>
      collectOneRevision({
        database: input.database,
        sourceTaskId: released.taskId,
        entryRef: released.settlementRef,
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            `Revision ${released.settlementRef} of Task ${released.taskId} stays stored: ${String(cause)}`,
          ),
        ),
      ),
    { discard: true },
  )
}

export function releasedConsumptions(input: {
  readonly previous: ReadonlyArray<Consumption>
  readonly next: ReadonlyArray<Consumption>
}) {
  const kept = new Set(input.next.map((result) => result.settlementRef))
  return input.previous.filter((result) => !kept.has(result.settlementRef))
}
