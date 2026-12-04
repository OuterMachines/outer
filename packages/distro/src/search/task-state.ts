import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import type { TaskRecord, TaskView } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import {
  registerSqliteTransactionFlusher,
  SqliteTransactionContext,
  sqliteTransactionBatch,
} from "#outer/database/sqlite-transaction"
import {
  indexSearchDocument,
  type PendingTaskSearchState,
  PendingTaskSearchStates,
  removeSearchDocumentsOfTasks,
  searchDocumentId,
  searchDocumentIndexed,
} from "#outer/search/search-index"
import { outerSearchDocuments } from "#outer/database/search-index-schema"
import { readTaskOutputs } from "#outer/task/outputs/task-outputs"
import { readTaskGoal } from "#outer/task/persistence/task-goals"
import {
  journalPersistence,
  type JournalPersistenceError,
} from "#outer/journal/entry"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  taskWithAttempts,
  type StoredTask,
} from "#outer/task/persistence/task-attempts"

type TaskStateSource = Pick<
  TaskView,
  "title" | "goalContent" | "settlement" | "currentRevision"
> & {
  readonly content: Pick<TaskView["content"], "outputs">
}

function taskStateFieldParts(task: TaskStateSource) {
  const result =
    task.content.outputs.find((output) => output.status === "current") ??
    task.content.outputs.at(-1)
  return [
    { name: "title", parts: [task.title ?? ""] },
    {
      name: "goal",
      parts: [task.goalContent.statement, task.goalContent.details].filter(
        (part) => part !== null,
      ),
    },
    {
      name: "outcome",
      parts: [
        task.settlement?.terminalOutcome?.summary ??
          task.currentRevision?.settlement.terminalOutcome?.summary ??
          "",
      ],
    },
    {
      name: "result",
      parts: [result?.title, result?.summary, result?.body].filter(
        (part): part is string => part !== undefined,
      ),
    },
  ].filter(
    (field) => field.parts.length > 1 || (field.parts[0]?.length ?? 0) > 0,
  )
}

export function taskStateFields(task: TaskStateSource) {
  return taskStateFieldParts(task).map((field) => ({
    name: field.name,
    text: field.parts.join("\n"),
  }))
}

function taskStateSearchText(task: TaskStateSource) {
  return [
    ...new Set(taskStateFieldParts(task).flatMap((field) => field.parts)),
  ].join("\n")
}

function searchedRefsOf(task: StoredTask) {
  return canonicalJson({
    goalRef: task.goalRef,
    metadata: task.metadata ?? null,
  })
}

export function taskSearchStateChanged(held: StoredTask, next: StoredTask) {
  return (
    (held.title ?? null) !== (next.title ?? null) ||
    (held.settlement?.terminalOutcome?.summary ?? null) !==
      (next.settlement?.terminalOutcome?.summary ?? null) ||
    (held.currentRevision?.settlement.terminalOutcome?.summary ?? null) !==
      (next.currentRevision?.settlement.terminalOutcome?.summary ?? null) ||
    (held.currentOutputId ?? null) !== (next.currentOutputId ?? null) ||
    searchedRefsOf(held) !== searchedRefsOf(next)
  )
}

export function indexTaskSearchState(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly attempts?: TaskRecord["attempts"]
}): Effect.Effect<void, JournalPersistenceError> {
  return Effect.gen(function* () {
    const document = {
      source: "task" as const,
      kind: "task.state" as const,
      taskId: input.task.taskId,
      at: input.task.updatedAt,
    }
    const goal = yield* readTaskGoal({
      database: input.database,
      ref: input.task.goalRef,
    })
    if (Option.isNone(goal))
      return yield* removeSearchDocumentsOfTasks({
        database: input.database,
        taskIds: [input.task.taskId],
      }).pipe(Effect.asVoid)
    const task =
      input.attempts === undefined
        ? yield* taskWithAttempts({
            database: input.database,
            task: input.task,
          })
        : { ...input.task, attempts: input.attempts }
    const result = task.attempts.findLast(
      (attempt) =>
        attempt.output !== undefined &&
        (input.task.currentOutputId === null ||
          attempt.output.outputId === input.task.currentOutputId),
    )
    const outputs = (yield* readTaskOutputs({
      database: input.database,
      task: {
        ...input.task,
        attempts: result === undefined ? [] : [result],
      },
    })).map((listed) => listed.output)
    const output =
      outputs.find(
        (candidate) => candidate.outputId === input.task.currentOutputId,
      ) ?? outputs.at(-1)
    const latest = output === undefined ? [] : [output]
    yield* indexSearchDocument({
      database: input.database,
      document,
      text: taskStateSearchText({
        ...input.task,
        goalContent: goal.value.goal,
        content: { outputs: latest },
      }),
    })
    return yield* Effect.void
  }).pipe(
    Effect.mapError(
      journalPersistence("The Task's search state could not be indexed."),
    ),
  )
}

const TASK_SEARCH_STATE_BATCH_KEY = "outer_search_documents:task.state"

export function indexTaskSearchStateAtCommit(input: PendingTaskSearchState) {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    if (
      Option.isNone(active) ||
      active.value.database !== input.database.db ||
      active.value.readOnly === true
    )
      return yield* indexTaskSearchState(input)
    const batch = yield* sqliteTransactionBatch(
      active.value,
      PendingTaskSearchStates,
    )
    batch.set(input.task.taskId, input)
    registerSqliteTransactionFlusher(
      active.value,
      TASK_SEARCH_STATE_BATCH_KEY,
      () =>
        Effect.forEach([...batch.values()], indexTaskSearchState, {
          concurrency: 1,
          discard: true,
        }).pipe(Effect.orDie),
    )
    return yield* Effect.void
  })
}

export function taskStateIndexed(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  const document = {
    source: "task" as const,
    kind: "task.state" as const,
    taskId: input.taskId,
    at: "",
  }
  if (searchDocumentIndexed(input.database, document))
    return Effect.succeed(true)
  return input.database.db
    .select({ documentId: outerSearchDocuments.documentId })
    .from(outerSearchDocuments)
    .where(
      eq(
        outerSearchDocuments.documentId,
        searchDocumentId({
          source: "task",
          kind: "task.state",
          taskId: input.taskId,
          at: "",
        }),
      ),
    )
    .get()
    .pipe(
      Effect.map((row) => row !== undefined),
      Effect.mapError(journalPersistence("The search index is unreadable.")),
    )
}

export function refreshTaskSearchState(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}): Effect.Effect<void, JournalPersistenceError> {
  return Effect.gen(function* () {
    const held = yield* cachedTaskRow(input.database, input.taskId)
    if (held !== undefined)
      yield* indexTaskSearchStateAtCommit({
        database: input.database,
        task: yield* storedTaskOfRow(input.database, held.row),
      })
  }).pipe(
    Effect.mapError(
      journalPersistence("The Task's search state could not be refreshed."),
    ),
  )
}
