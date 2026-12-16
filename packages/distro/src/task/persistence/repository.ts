import { forgetSpaceTasks } from "#outer/task/short-id"
import {
  keepsAdmittedTools,
  TOOLS_KEPT_MESSAGE,
} from "#outer/task/persistence/task-tools-kept"
import { type TaskRef, TaskRefSchema } from "@outer/gate/contracts/task-refs"
import {
  decodeTaskLookupInput,
  decodeTaskRecord,
  type TaskIdentityContext,
  TaskIdentityContextSchema,
  type TaskAttemptRef,
  type TaskLookupInput,
  type TaskRecord,
  TaskRecordSchema,
} from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { openOwnedChildTaskIds } from "#outer/task/persistence/open-owned-children"
import { hasRequestTasksInTree } from "#outer/task/persistence/task-tree-presence"
import {
  announceHistoryStale,
  taskHistoryChanged,
} from "#outer/history/history-stale"
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm"
import {
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
  Stream,
  Struct,
} from "effect"
import {
  recordSqliteTransactionBatchEnqueue,
  recordSqliteTransactionBatchFlush,
  registerSqliteTransactionFlusher,
  SqliteTransactionContext,
  sqliteTransactionBatch,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  dependenciesOf,
  sameDependencies,
  writeDependencyRows,
} from "#outer/execution-core/dependencies"
import {
  executionAttempts,
  executionDependencies,
  executionInputs,
} from "#outer/execution-core/schema"
import {
  readSummaryAttempts,
  readTaskAttempt,
  readTaskAttempts,
  taskAttemptsOfHeld,
  withTaskAttempts,
  writeAttemptViews,
  type StoredTask,
  type TaskAttempts,
} from "#outer/task/persistence/task-attempts"
import { conversationTurnKind } from "#outer/conversation/conversation-kinds"
import { outerRecords, recordTakesEffect } from "#outer/lead/records-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import {
  putTaskRow,
  storedTaskOfRow,
  storedTasksOfRows,
  type TaskRow,
  TaskRowUndecodable,
  taskRowJsonColumns,
} from "#outer/execution-core/task-rows"
import {
  rootRowWhere,
  RootSpaceMissingError,
  TaskSpaceMissingError,
} from "#outer/roots/root-space"
import {
  announceTaskCommit,
  openTaskCommitHub,
} from "#outer/task/persistence/task-commits"

export class TaskRepositoryMissingTaskError extends Data.TaggedError(
  "TaskRepositoryMissingTaskError",
)<{
  readonly taskId: string
  readonly operation: string
}> {}

export class TaskRepositoryDecodeError extends Data.TaggedError(
  "TaskRepositoryDecodeError",
)<{
  readonly operation: string
  readonly message: string
  readonly data?:
    | { readonly error: string }
    | { readonly databasePath: string }
    | { readonly taskId: string; readonly evidenceId?: string }
}> {}

export class TaskRepositoryOwnershipError extends Data.TaggedError(
  "TaskRepositoryOwnershipError",
)<{
  readonly taskId: string
  readonly rootId: string
  readonly operation: string
  readonly message: string
}> {}

export type TaskRepositoryFailure =
  | TaskRepositoryDecodeError
  | TaskRowUndecodable
  | TaskRepositoryMissingTaskError
  | TaskRepositoryOwnershipError
  | RootSpaceMissingError
  | TaskSpaceMissingError

export type TaskRepositoryEffect<A> = Effect.Effect<A, TaskRepositoryFailure>

const TaskLaunchRowSchema = Schema.Struct({
  taskId: Schema.String,
  rootId: Schema.String,
  personId: Schema.String,
  spaceId: Schema.String,
  standing: Schema.Boolean,
  definition: Schema.fromJsonString(
    TaskRecordSchema.mapFields(
      Struct.pick(["executor", "rules", "declaration", "place", "tools"]),
    ),
  ),
  priorAttemptIds: Schema.fromJsonString(Schema.Array(Schema.String)),
  latestAttemptId: Schema.NullOr(Schema.String),
})
const decodeTaskLaunchRow = Schema.decodeUnknownEffect(TaskLaunchRowSchema)

export type TaskLaunchRecord = Pick<
  TaskRecord,
  | "taskId"
  | "rootRef"
  | "identity"
  | "standing"
  | "executor"
  | "place"
  | "rules"
  | "declaration"
  | "tools"
> & {
  readonly priorAttemptIds: ReadonlyArray<string>
  readonly latestAttemptId: string | null
}

export type RequestTaskFilter =
  | { readonly rootId: string; readonly requestId: string }
  | { readonly rootId: string; readonly openFor: string }
  | { readonly openReviewed: true }

const attemptsChangedIn = new WeakMap<TaskRecord, ReadonlySet<string>>()

export type PendingAttemptChanges =
  | { readonly kind: "none" }
  | { readonly kind: "some"; readonly attemptIds: ReadonlySet<string> }
  | { readonly kind: "every" }

function pendingAttemptChanges(
  pending: TaskRecord | undefined,
): PendingAttemptChanges {
  if (pending === undefined) return { kind: "none" }
  const changed = attemptsChangedIn.get(pending)
  return changed === undefined
    ? { kind: "every" }
    : { kind: "some", attemptIds: changed }
}

function keepPendingAttemptChanges(
  pending: TaskRecord | undefined,
  task: TaskRecord,
) {
  const before = pendingAttemptChanges(pending)
  const now = attemptsChangedIn.get(task)
  if (before.kind === "none" || now === undefined) return
  if (before.kind === "every") {
    attemptsChangedIn.delete(task)
    return
  }
  attemptsChangedIn.set(task, new Set([...before.attemptIds, ...now]))
}

export type TaskWithAttempt = {
  readonly task: StoredTask
  readonly attempt: TaskAttemptRef | undefined
}

export type OuterTaskRepositoryApi = {
  readonly getTaskLaunch: (
    taskId: string,
  ) => TaskRepositoryEffect<Option.Option<TaskLaunchRecord>>
  readonly getTask: (
    taskId: string,
  ) => TaskRepositoryEffect<Option.Option<TaskRecord>>
  readonly getTaskWithAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) => TaskRepositoryEffect<Option.Option<TaskWithAttempt>>
  readonly hasTask: (taskId: string) => TaskRepositoryEffect<boolean>
  readonly getStoredTask: (
    taskId: string,
  ) => TaskRepositoryEffect<Option.Option<StoredTask>>
  readonly listTask: () => TaskRepositoryEffect<ReadonlyArray<TaskRecord>>
  readonly getOwnedTask: (
    input: TaskLookupInput,
  ) => TaskRepositoryEffect<Option.Option<TaskRecord>>
  readonly getTaskForIdentity: (input: {
    readonly taskId: string
    readonly identity: TaskIdentityContext
  }) => TaskRepositoryEffect<Option.Option<TaskRecord>>
  readonly listTaskForRoot: (input: {
    readonly rootRef: TaskRef
    readonly identity: TaskIdentityContext
  }) => TaskRepositoryEffect<ReadonlyArray<TaskRecord>>
  /** Structural root Task child query; tenancy is enforced by the caller first. */
  readonly listTaskForRootRef: (
    rootRef: TaskRef,
  ) => TaskRepositoryEffect<ReadonlyArray<TaskRecord>>
  readonly listTaskForRootRefs: (
    rootRefs: ReadonlyArray<TaskRef>,
    rootsOnly?: boolean,
  ) => TaskRepositoryEffect<ReadonlyArray<TaskRecord>>
  readonly listTaskForIds: (
    taskIds: ReadonlyArray<string>,
  ) => TaskRepositoryEffect<ReadonlyArray<TaskRecord>>
  readonly listTaskSummaryRecordsForIds: (
    taskIds: ReadonlyArray<string>,
  ) => TaskRepositoryEffect<
    ReadonlyArray<{ readonly task: TaskRecord; readonly attemptCount: number }>
  >
  readonly listTaskSummaryRecordsForRootRefs: (
    rootRefs: ReadonlyArray<TaskRef>,
  ) => TaskRepositoryEffect<
    ReadonlyArray<{ readonly task: TaskRecord; readonly attemptCount: number }>
  >
  readonly listTaskForIdentity: (input: {
    readonly identity: TaskIdentityContext
  }) => TaskRepositoryEffect<ReadonlyArray<TaskRecord>>
  readonly listTaskForPerson: (
    personId: string,
  ) => TaskRepositoryEffect<ReadonlyArray<TaskRecord>>
  readonly listTaskUnsettledOrAttempting: () => TaskRepositoryEffect<
    ReadonlyArray<TaskRecord>
  >
  readonly listTaskDependingOn: (
    taskId: string,
  ) => TaskRepositoryEffect<ReadonlyArray<TaskRecord>>
  readonly listOpenTasksForReleaseRecovery: () => TaskRepositoryEffect<
    ReadonlyArray<string>
  >
  readonly listRunningTaskIdsOfPerson: (
    personId: string,
  ) => TaskRepositoryEffect<ReadonlyArray<string>>
  readonly listUnstartedChildTaskIds: (
    parentTaskId: string,
  ) => TaskRepositoryEffect<ReadonlyArray<string>>
  readonly listOpenOwnedChildTaskIds: (
    parentTaskId: string,
  ) => TaskRepositoryEffect<ReadonlyArray<string>>
  readonly listChildTaskIds: (
    parentTaskId: string,
  ) => TaskRepositoryEffect<ReadonlyArray<string>>
  readonly listChildTaskIdsOf: (
    parentTaskIds: ReadonlyArray<string>,
  ) => TaskRepositoryEffect<
    ReadonlyArray<{ readonly taskId: string; readonly parentId: string }>
  >
  readonly listDependsOnTaskIds: (
    taskId: string,
  ) => TaskRepositoryEffect<ReadonlyArray<string>>
  readonly listRequestTaskIds: (
    input: RequestTaskFilter,
  ) => TaskRepositoryEffect<ReadonlyArray<string>>
  readonly listContinuingRootIds: (input: {
    readonly rootId: string
    readonly identity: TaskIdentityContext
  }) => TaskRepositoryEffect<ReadonlyArray<string>>
  readonly upsertTask: (task: TaskRecord) => TaskRepositoryEffect<TaskRecord>
  readonly upsertTaskAttempts: (
    task: TaskRecord,
    attemptIds: ReadonlyArray<string>,
  ) => TaskRepositoryEffect<TaskRecord>
  readonly writePendingTask: (taskId: string) => TaskRepositoryEffect<void>
  readonly takePendingTask: (
    taskId: string,
  ) => TaskRepositoryEffect<PendingAttemptChanges>
  readonly committed: Stream.Stream<string>
}

export class OuterTaskRepository extends EffectContext.Service<
  OuterTaskRepository,
  OuterTaskRepositoryApi
>()("@outer/distro/OuterTaskRepository") {}

export const TASK_GRAPH_CHILD_CREATOR = "task.create"

const TASK_RECORD_BATCH_KEY = "outer_tasks"

const TaskRecordBatch = EffectContext.Service<Map<string, TaskRecord>>(
  TASK_RECORD_BATCH_KEY,
)

const TaskRepositoryIdentityLookupSchema = Schema.Struct({
  taskId: Schema.Trim.check(Schema.isMinLength(1)),
  identity: TaskIdentityContextSchema,
})
const TaskRepositoryOwnerScopeSchema = Schema.Struct({
  rootRef: TaskRefSchema,
  identity: TaskIdentityContextSchema,
})
const TaskRepositoryIdentityListSchema = Schema.Struct({
  identity: TaskIdentityContextSchema,
})
const decodeTaskRepositoryIdentityLookup = Schema.decodeUnknownSync(
  TaskRepositoryIdentityLookupSchema,
)
const decodeTaskRepositoryOwnerScope = Schema.decodeUnknownSync(
  TaskRepositoryOwnerScopeSchema,
)
const decodeTaskRepositoryIdentityList = Schema.decodeUnknownSync(
  TaskRepositoryIdentityListSchema,
)

function identityScopeMatches(input: {
  readonly left: TaskIdentityContext
  readonly right: TaskIdentityContext
}) {
  if (input.left.personId !== input.right.personId) return false
  if (input.left.spaceId !== input.right.spaceId) return false
  return true
}

function repositoryError(
  operation: string,
  error: string,
): TaskRepositoryDecodeError {
  return new TaskRepositoryDecodeError({
    data: { error },
    message: `Task repository operation "${operation}" failed.`,
    operation,
  })
}

const decodeDependsOn = Schema.decodeUnknownEffect(
  Schema.fromJsonString(taskRowJsonColumns.dependsOnJson),
)

export function withRepositoryBoundary<A, E>(
  operation: string,
  effect: Effect.Effect<A, E>,
): TaskRepositoryEffect<A> {
  return effect.pipe(
    Effect.mapError((error) =>
      error instanceof TaskRepositoryMissingTaskError ||
      error instanceof TaskRepositoryOwnershipError ||
      error instanceof TaskRepositoryDecodeError ||
      error instanceof TaskRowUndecodable ||
      error instanceof RootSpaceMissingError ||
      error instanceof TaskSpaceMissingError
        ? error
        : repositoryError(operation, String(error)),
    ),
  )
}

export const outerTaskRepositoryLayer = Layer.effect(
  OuterTaskRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    const taskCommits = yield* openTaskCommitHub(sqlite)
    const tasksOf = (stored: ReadonlyArray<StoredTask>) =>
      withTaskAttempts({ database: sqlite, tasks: stored })
    const tasksOfRows = (
      rows: ReadonlyArray<typeof taskRows.$inferSelect>,
      keep: (task: StoredTask) => boolean = () => true,
    ) =>
      storedTasksOfRows(sqlite, rows).pipe(
        Effect.flatMap((stored) => tasksOf(stored.filter(keep))),
      )
    const taskOfRow = (row: typeof taskRows.$inferSelect | undefined) =>
      row === undefined
        ? Effect.succeed(Option.none<TaskRecord>())
        : storedTaskOfRow(sqlite, row).pipe(
            Effect.flatMap((stored) => tasksOf([stored])),
            Effect.map((tasks) => Option.fromUndefinedOr(tasks[0])),
          )
    const repositoryTransactionState = Effect.gen(function* () {
      const active = yield* SqliteTransactionContext
      if (Option.isNone(active)) return active
      if (active.value.database === sqlite.db) return active
      if (active.value.databasePath === sqlite.path) {
        return yield* Effect.fail(
          new TaskRepositoryDecodeError({
            operation: "joinSqliteTransaction",
            message:
              "Task repository cannot join an active transaction through a different connection to the same database file.",
            data: { databasePath: sqlite.path },
          }),
        )
      }
      return Option.none()
    })

    const taskSpace = (task: TaskRecord) =>
      Effect.gen(function* () {
        const read = yield* cachedTaskRow(sqlite, task.taskId)
        if (read !== undefined)
          return { own: read.row, attempts: read.attempts }
        const root = yield* db
          .select({ spaceId: taskRows.spaceId })
          .from(taskRows)
          .where(rootRowWhere(task.rootRef.taskId))
          .get()
        return root === undefined
          ? undefined
          : { own: undefined, attempts: undefined }
      })

    const assertTaskOwnership = (task: TaskRecord, operation: string) =>
      Effect.gen(function* () {
        const owner = yield* taskSpace(task)
        if (!owner) {
          yield* Effect.fail(
            new TaskRepositoryOwnershipError({
              taskId: task.taskId,
              rootId: task.rootRef.taskId,
              operation,
              message:
                "Task requires an existing canonical structural root Task owner.",
            }),
          )
        }
        const existing = owner?.own
        const existingTask =
          existing === undefined
            ? undefined
            : yield* storedTaskOfRow(sqlite, existing)
        if (
          existing &&
          (existing.rootId !== task.rootRef.taskId ||
            (existingTask !== undefined &&
              !identityScopeMatches({
                left: existingTask.identity,
                right: task.identity,
              })))
        ) {
          yield* Effect.fail(
            new TaskRepositoryOwnershipError({
              taskId: task.taskId,
              rootId: task.rootRef.taskId,
              operation,
              message:
                "A persisted Task cannot be reassigned to another root Task or local execution context.",
            }),
          )
        }
        if (
          existingTask !== undefined &&
          !keepsAdmittedTools({ stored: existingTask, next: task })
        )
          yield* Effect.fail(
            new TaskRepositoryOwnershipError({
              taskId: task.taskId,
              rootId: task.rootRef.taskId,
              operation,
              message: TOOLS_KEPT_MESSAGE,
            }),
          )
      })

    const putTaskDirect = (task: TaskRecord) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const owner = yield* taskSpace(task)
          if (!owner)
            return yield* new TaskRepositoryOwnershipError({
              taskId: task.taskId,
              rootId: task.rootRef.taskId,
              operation: "putTask",
              message:
                "Task requires an existing canonical structural root Task owner in its own Space.",
            })
          const held =
            owner.own === undefined || owner.attempts === undefined
              ? Option.none<TaskRecord>()
              : Option.some({
                  ...(yield* storedTaskOfRow(sqlite, owner.own)),
                  ...(yield* taskAttemptsOfHeld(
                    sqlite,
                    task.taskId,
                    owner.attempts,
                  )),
                })
          const changed = attemptsChangedIn.get(task)
          yield* writeAttemptViews({
            database: sqlite,
            spaceId: task.identity.spaceId,
            attempts: task.attempts,
            held: Option.match(held, {
              onNone: () => [],
              onSome: (stored) => stored.attempts,
            }),
            ...(changed === undefined ? {} : { changed }),
          })
          yield* putTaskRow({
            database: sqlite,
            task,
            held: Option.getOrNull(held),
          })
          if (owner.own === undefined)
            yield* forgetSpaceTasks(sqlite, task.identity.spaceId)
          if (
            Option.isNone(held) ||
            !sameDependencies(held.value.dependsOn, task.dependsOn)
          )
            yield* writeDependencyRows(sqlite, {
              dependentTaskId: task.taskId,
              dependsOn: task.dependsOn,
              at: task.updatedAt,
              previous: Option.getOrUndefined(held)?.dependsOn,
            })
          yield* announceTaskCommit(sqlite, task.taskId)
          if (Option.isNone(held) || taskHistoryChanged(held.value, task))
            yield* announceHistoryStale(sqlite, {
              taskIds: [task.taskId],
              content: [],
            })
          return task
        }),
        sqlite,
      )

    const transactionTaskBatch = (taskId?: string) =>
      Effect.gen(function* () {
        const active = yield* repositoryTransactionState
        if (Option.isNone(active)) return Option.none<TaskRecord>()
        const batch = yield* sqliteTransactionBatch(
          active.value,
          TaskRecordBatch,
        )
        if (!taskId) return Option.none<TaskRecord>()
        return Option.fromUndefinedOr(batch.get(taskId))
      })

    const putTask = (task: TaskRecord) =>
      Effect.gen(function* () {
        yield* assertTaskOwnership(task, "putTask")
        const active = yield* repositoryTransactionState
        if (Option.isNone(active)) return yield* putTaskDirect(task)
        const batch = yield* sqliteTransactionBatch(
          active.value,
          TaskRecordBatch,
        )
        keepPendingAttemptChanges(batch.get(task.taskId), task)
        batch.set(task.taskId, task)
        recordSqliteTransactionBatchEnqueue(active.value, TASK_RECORD_BATCH_KEY)
        registerSqliteTransactionFlusher(
          active.value,
          TASK_RECORD_BATCH_KEY,
          () =>
            Effect.gen(function* () {
              const tasks = [...batch.values()]
              yield* Effect.forEach(tasks, putTaskDirect, { concurrency: 1 })
              recordSqliteTransactionBatchFlush(
                active.value,
                TASK_RECORD_BATCH_KEY,
                tasks.length,
              )
            }).pipe(Effect.orDie),
        )
        return task
      })

    const writePendingTask = (taskId: string) =>
      withRepositoryBoundary(
        "writePendingTask",
        Effect.gen(function* () {
          const active = yield* repositoryTransactionState
          if (Option.isNone(active)) return
          const batch = yield* sqliteTransactionBatch(
            active.value,
            TaskRecordBatch,
          )
          const pending = batch.get(taskId)
          if (pending === undefined) return
          yield* putTaskDirect(pending)
          batch.delete(taskId)
        }),
      )

    const takePendingTask = (taskId: string) =>
      withRepositoryBoundary(
        "takePendingTask",
        Effect.gen(function* () {
          const active = yield* repositoryTransactionState
          if (Option.isNone(active)) return pendingAttemptChanges(undefined)
          const batch = yield* sqliteTransactionBatch(
            active.value,
            TaskRecordBatch,
          )
          const pending = batch.get(taskId)
          batch.delete(taskId)
          return pendingAttemptChanges(pending)
        }),
      )

    const getTaskLaunch: OuterTaskRepositoryApi["getTaskLaunch"] = (taskId) =>
      withRepositoryBoundary(
        "getTaskLaunch",
        Effect.gen(function* () {
          const row = yield* db
            .select({
              taskId: taskRows.taskId,
              rootId: taskRows.rootId,
              personId: taskRows.personId,
              spaceId: taskRows.spaceId,
              standing: taskRows.standing,
              definition: taskRows.definitionJson,
              priorAttemptIds: sql<string>`(select json_group_array(prior.attempt_id) from (select ${executionAttempts.attemptId} as attempt_id from ${executionAttempts} where ${and(eq(executionAttempts.taskId, taskRows.taskId), or(eq(taskRows.standing, false), isNull(executionAttempts.outcome)))} order by ${executionAttempts.number} desc) prior)`,
              latestAttemptId: sql<
                string | null
              >`(select ${executionAttempts.attemptId} from ${executionAttempts} where ${eq(executionAttempts.taskId, taskRows.taskId)} order by ${executionAttempts.number} desc limit 1)`,
            })
            .from(taskRows)
            .where(eq(taskRows.taskId, taskId))
            .get()
          if (row === undefined) return Option.none<TaskLaunchRecord>()
          const decoded = yield* decodeTaskLaunchRow(row).pipe(
            Effect.mapError(
              (cause) =>
                new TaskRepositoryDecodeError({
                  operation: "getTaskLaunch",
                  message: String(cause),
                  data: { taskId },
                }),
            ),
          )
          return Option.some<TaskLaunchRecord>({
            ...decoded.definition,
            taskId: decoded.taskId,
            rootRef: { kind: "task", taskId: decoded.rootId },
            identity: { personId: decoded.personId, spaceId: decoded.spaceId },
            standing: decoded.standing,
            priorAttemptIds: decoded.priorAttemptIds,
            latestAttemptId: decoded.latestAttemptId,
          })
        }),
      )

    const getTaskRaw = (taskId: string) =>
      Effect.gen(function* () {
        const pending = yield* transactionTaskBatch(taskId)
        if (Option.isSome(pending)) return pending
        const read = yield* cachedTaskRow(sqlite, taskId)
        if (read === undefined) return Option.none<TaskRecord>()
        const { attempts, row } = read
        const stored = yield* storedTaskOfRow(sqlite, row)
        return Option.some({
          ...stored,
          ...(yield* taskAttemptsOfHeld(sqlite, taskId, attempts)),
        })
      })

    const upsertTask = (task: TaskRecord) =>
      withRepositoryBoundary(
        "upsertTask",
        Effect.gen(function* () {
          return yield* putTask(decodeTaskRecord(task))
        }),
      )

    const upsertTaskAttempts = (
      task: TaskRecord,
      attemptIds: ReadonlyArray<string>,
    ) => {
      const changed = new Set(attemptIds)
      return task.attempts.every(
        (attempt) =>
          !changed.has(attempt.attemptId) ||
          (attempt.taskId === task.taskId &&
            attempt.execution.rootRef.taskId === task.rootRef.taskId &&
            attempt.execution.attemptGrant.taskResourceRoot.owner.personId ===
              task.identity.personId &&
            attempt.execution.attemptGrant.taskResourceRoot.owner.spaceId ===
              task.identity.spaceId),
      )
        ? withRepositoryBoundary(
            "upsertTask",
            Effect.suspend(() => {
              attemptsChangedIn.set(task, changed)
              return putTask(task)
            }),
          )
        : upsertTask(task)
    }

    const getTask: OuterTaskRepositoryApi["getTask"] = (taskId) =>
      withRepositoryBoundary("getTask", getTaskRaw(taskId))

    const hasTask: OuterTaskRepositoryApi["hasTask"] = (taskId) =>
      withRepositoryBoundary(
        "hasTask",
        Effect.gen(function* () {
          if (Option.isSome(yield* transactionTaskBatch(taskId))) return true
          return (yield* cachedTaskRow(sqlite, taskId)) !== undefined
        }),
      )

    const getStoredTask: OuterTaskRepositoryApi["getStoredTask"] = (taskId) =>
      withRepositoryBoundary(
        "getStoredTask",
        Effect.gen(function* () {
          const pending = yield* transactionTaskBatch(taskId)
          if (Option.isSome(pending)) {
            const {
              attempts: _attempts,
              withheldAttempts: _withheldAttempts,
              ...task
            } = pending.value
            return Option.some(task)
          }
          const read = yield* cachedTaskRow(sqlite, taskId)
          if (read === undefined) return Option.none<StoredTask>()
          return Option.some(yield* storedTaskOfRow(sqlite, read.row))
        }),
      )

    const getTaskWithAttempt: OuterTaskRepositoryApi["getTaskWithAttempt"] = (
      input,
    ) =>
      withRepositoryBoundary(
        "getTaskWithAttempt",
        Effect.gen(function* () {
          const pending = yield* transactionTaskBatch(input.taskId)
          if (Option.isSome(pending)) {
            const {
              attempts,
              withheldAttempts: _withheldAttempts,
              ...task
            } = pending.value
            return Option.some({
              task,
              attempt: attempts.find(
                (attempt) => attempt.attemptId === input.attemptId,
              ),
            })
          }
          const read = yield* cachedTaskRow(sqlite, input.taskId)
          if (read === undefined) return Option.none<TaskWithAttempt>()
          return Option.some({
            task: yield* storedTaskOfRow(sqlite, read.row),
            attempt: yield* readTaskAttempt({ database: sqlite, ...input }),
          })
        }),
      )

    const getOwnedTask: OuterTaskRepositoryApi["getOwnedTask"] = (input) =>
      withRepositoryBoundary(
        "getOwnedTask",
        Effect.gen(function* () {
          const decoded = decodeTaskLookupInput(input)
          const row = yield* db
            .select()
            .from(taskRows)
            .where(
              and(
                eq(taskRows.taskId, decoded.taskId),
                eq(taskRows.rootId, decoded.rootRef.taskId),
                eq(taskRows.personId, decoded.identity.personId),
                eq(taskRows.spaceId, decoded.identity.spaceId),
              ),
            )
            .get()
          const task = yield* taskOfRow(row)
          return Option.isSome(task) &&
            identityScopeMatches({
              left: task.value.identity,
              right: decoded.identity,
            })
            ? task
            : Option.none()
        }),
      )

    const getTaskForIdentity: OuterTaskRepositoryApi["getTaskForIdentity"] = (
      input,
    ) =>
      withRepositoryBoundary(
        "getTaskForIdentity",
        Effect.gen(function* () {
          const decoded = decodeTaskRepositoryIdentityLookup(input)
          const row = yield* db
            .select()
            .from(taskRows)
            .where(
              and(
                eq(taskRows.taskId, decoded.taskId),
                eq(taskRows.personId, decoded.identity.personId),
                eq(taskRows.spaceId, decoded.identity.spaceId),
              ),
            )
            .get()
          const task = yield* taskOfRow(row)
          return Option.isSome(task) &&
            identityScopeMatches({
              left: task.value.identity,
              right: decoded.identity,
            })
            ? task
            : Option.none()
        }),
      )

    const listTask: OuterTaskRepositoryApi["listTask"] = () =>
      withRepositoryBoundary(
        "listTask",
        Effect.gen(function* () {
          return yield* tasksOfRows(yield* db.select().from(taskRows).all())
        }),
      )

    const listTaskForRoot: OuterTaskRepositoryApi["listTaskForRoot"] = (
      input,
    ) =>
      withRepositoryBoundary(
        "listTaskForRoot",
        Effect.gen(function* () {
          const decoded = decodeTaskRepositoryOwnerScope(input)
          const rows = yield* db
            .select()
            .from(taskRows)
            .where(
              and(
                eq(taskRows.rootId, decoded.rootRef.taskId),
                eq(taskRows.personId, decoded.identity.personId),
                eq(taskRows.spaceId, decoded.identity.spaceId),
              ),
            )
            .orderBy(desc(taskRows.updatedAt))
            .all()
          return yield* tasksOfRows(rows, (task) =>
            identityScopeMatches({
              left: task.identity,
              right: decoded.identity,
            }),
          )
        }),
      )

    const listTaskForRootRef: OuterTaskRepositoryApi["listTaskForRootRef"] = (
      rootRef,
    ) =>
      withRepositoryBoundary(
        "listTaskForRootRef",
        Effect.gen(function* () {
          const decoded = Schema.decodeUnknownSync(TaskRefSchema)(rootRef)
          const rows = yield* db
            .select()
            .from(taskRows)
            .where(eq(taskRows.rootId, decoded.taskId))
            .orderBy(desc(taskRows.updatedAt))
            .all()
          return yield* tasksOfRows(
            rows,
            (task) => task.rootRef.taskId === decoded.taskId,
          )
        }),
      )

    const listTaskForRootRefs: OuterTaskRepositoryApi["listTaskForRootRefs"] = (
      rootRefs,
      rootsOnly,
    ) =>
      withRepositoryBoundary(
        "listTaskForRootRefs",
        Effect.gen(function* () {
          if (rootRefs.length === 0) return []
          const rootIds = rootRefs.map(
            (rootRef) =>
              Schema.decodeUnknownSync(TaskRefSchema)(rootRef).taskId,
          )
          const rows = yield* db
            .select()
            .from(taskRows)
            .where(inArray(taskRows.rootId, rootIds))
            .orderBy(desc(taskRows.rootId), desc(taskRows.updatedAt))
            .all()
          const inRoot = new Map<string, Array<TaskRecord>>()
          for (const task of yield* tasksOfRows(
            rootsOnly === true
              ? rows.filter((row) => row.taskId === row.rootId)
              : rows,
          )) {
            const held = inRoot.get(task.rootRef.taskId)
            if (held === undefined) inRoot.set(task.rootRef.taskId, [task])
            else held.push(task)
          }
          return rootIds.flatMap((rootId) => inRoot.get(rootId) ?? [])
        }),
      )

    const listTaskForIds: OuterTaskRepositoryApi["listTaskForIds"] = (
      taskIds,
    ) =>
      withRepositoryBoundary(
        "listTaskForIds",
        Effect.gen(function* () {
          if (taskIds.length === 0) return []
          const rows = yield* db
            .select()
            .from(taskRows)
            .where(inArray(taskRows.taskId, [...new Set(taskIds)]))
            .all()
          return yield* tasksOfRows(rows)
        }),
      )

    const summaryRecordsOfRows = (rows: ReadonlyArray<TaskRow>) =>
      Effect.gen(function* () {
        if (rows.length === 0) return []
        const stored = yield* storedTasksOfRows(sqlite, rows)
        const taskIds = stored.map((task) => task.taskId)
        const sources = new Set<string>()
        for (let at = 0; at < taskIds.length; at += 256) {
          const batch = yield* dependenciesOf(taskIds.slice(at, at + 256)).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
          )
          for (const dependency of batch) sources.add(dependency.sourceTaskId)
        }
        const whole = yield* readTaskAttempts({
          database: sqlite,
          taskIds: taskIds.filter((taskId) => sources.has(taskId)),
        })
        const narrowed = yield* readSummaryAttempts({
          database: sqlite,
          taskIds: taskIds.filter((taskId) => !sources.has(taskId)),
        })
        return stored.map((task) => {
          const summary = narrowed.get(task.taskId)
          const attempts: TaskAttempts = whole.get(task.taskId) ??
            summary ?? { attempts: [] }
          const record: TaskRecord = {
            ...task,
            attempts: attempts.attempts,
            ...(attempts.withheldAttempts === undefined
              ? {}
              : { withheldAttempts: attempts.withheldAttempts }),
          }
          return {
            task: record,
            attemptCount: summary?.attemptCount ?? record.attempts.length,
          }
        })
      })

    const listTaskSummaryRecordsForIds: OuterTaskRepositoryApi["listTaskSummaryRecordsForIds"] =
      (taskIds) =>
        withRepositoryBoundary(
          "listTaskSummaryRecordsForIds",
          Effect.gen(function* () {
            const unique = [...new Set(taskIds)]
            if (unique.length === 0) return []
            const rows: Array<TaskRow> = []
            for (let at = 0; at < unique.length; at += 256) {
              const batch = yield* db
                .select()
                .from(taskRows)
                .where(inArray(taskRows.taskId, unique.slice(at, at + 256)))
                .all()
              rows.push(...batch)
            }
            return yield* summaryRecordsOfRows(rows)
          }),
        )

    const listTaskSummaryRecordsForRootRefs: OuterTaskRepositoryApi["listTaskSummaryRecordsForRootRefs"] =
      (rootRefs) =>
        withRepositoryBoundary(
          "listTaskSummaryRecordsForRootRefs",
          Effect.gen(function* () {
            if (rootRefs.length === 0) return []
            const rootIds = rootRefs.map(
              (rootRef) =>
                Schema.decodeUnknownSync(TaskRefSchema)(rootRef).taskId,
            )
            const rows = yield* db
              .select()
              .from(taskRows)
              .where(inArray(taskRows.rootId, rootIds))
              .orderBy(desc(taskRows.rootId), desc(taskRows.updatedAt))
              .all()
            const records = yield* summaryRecordsOfRows(rows)
            const inRoot = new Map<
              string,
              Array<{
                readonly task: TaskRecord
                readonly attemptCount: number
              }>
            >()
            for (const entry of records) {
              const held = inRoot.get(entry.task.rootRef.taskId)
              if (held === undefined)
                inRoot.set(entry.task.rootRef.taskId, [entry])
              else held.push(entry)
            }
            return rootIds.flatMap((rootId) => inRoot.get(rootId) ?? [])
          }),
        )

    const listTaskForIdentity: OuterTaskRepositoryApi["listTaskForIdentity"] = (
      input,
    ) =>
      withRepositoryBoundary(
        "listTaskForIdentity",
        Effect.gen(function* () {
          const decoded = decodeTaskRepositoryIdentityList(input)
          const rows = yield* db
            .select()
            .from(taskRows)
            .where(
              and(
                eq(taskRows.personId, decoded.identity.personId),
                eq(taskRows.spaceId, decoded.identity.spaceId),
              ),
            )
            .orderBy(desc(taskRows.updatedAt))
            .all()
          return yield* tasksOfRows(rows, (task) =>
            identityScopeMatches({
              left: task.identity,
              right: decoded.identity,
            }),
          )
        }),
      )

    const listTaskForPerson: OuterTaskRepositoryApi["listTaskForPerson"] = (
      personId,
    ) =>
      withRepositoryBoundary(
        "listTaskForPerson",
        Effect.gen(function* () {
          const rows = yield* db
            .select()
            .from(taskRows)
            .where(eq(taskRows.personId, personId))
            .all()
          return yield* tasksOfRows(
            rows,
            (task) => task.identity.personId === personId,
          )
        }),
      )

    const listTaskUnsettledOrAttempting: OuterTaskRepositoryApi["listTaskUnsettledOrAttempting"] =
      () =>
        withRepositoryBoundary(
          "listTaskUnsettledOrAttempting",
          Effect.gen(function* () {
            const unsettled = yield* db
              .select({ taskId: taskRows.taskId })
              .from(taskRows)
              .where(isNull(taskRows.settlementJson))
              .all()
            const attempting = yield* db
              .select({ taskId: executionAttempts.taskId })
              .from(executionAttempts)
              .where(isNull(executionAttempts.outcome))
              .all()
            const taskIds = [
              ...new Set(
                [...unsettled, ...attempting].map((row) => row.taskId),
              ),
            ]
            if (taskIds.length === 0) return []
            return yield* tasksOfRows(
              yield* db
                .select()
                .from(taskRows)
                .where(inArray(taskRows.taskId, taskIds))
                .all(),
            )
          }),
        )

    const listTaskDependingOn: OuterTaskRepositoryApi["listTaskDependingOn"] = (
      taskId,
    ) =>
      withRepositoryBoundary(
        "listTaskDependingOn",
        Effect.gen(function* () {
          const upstream = yield* db
            .select({ rootId: taskRows.rootId })
            .from(taskRows)
            .where(eq(taskRows.taskId, taskId))
            .get()
          if (!upstream) return []
          const rows = yield* db
            .selectDistinct({
              taskId: executionDependencies.dependentTaskId,
            })
            .from(executionDependencies)
            .where(eq(executionDependencies.sourceTaskId, taskId))
            .all()
          const task: TaskRecord[] = []
          for (const { taskId: dependentTaskId } of rows) {
            const maybeTask = yield* getTaskRaw(dependentTaskId)
            if (Option.isSome(maybeTask)) task.push(maybeTask.value)
          }
          return task
        }),
      )

    const attempted = sql`EXISTS (SELECT 1 FROM ${executionAttempts} WHERE ${executionAttempts.taskId} = ${taskRows.taskId})`
    const unstartedGraphChild = sql`json_extract(${taskRows.definitionJson}, '$.metadata.createdBy') = ${TASK_GRAPH_CHILD_CREATOR} AND NOT ${attempted} AND ${taskRows.settlementJson} IS NULL`
    const turnsAfterTheFirst = sql`(SELECT count(*) FROM ${outerRecords} WHERE ${outerRecords.scopeKind} = 'space' AND ${outerRecords.scopeIdentityId} = ${taskRows.spaceId} AND ${outerRecords.recordFamily} = 'conversation' AND ${outerRecords.recordRef} = ${taskRows.taskId} AND ${inArray(outerRecords.recordSchemaVersion, [...conversationTurnKind.recordSchemaVersions])} AND ${recordTakesEffect}) > 1`
    const holdsQueuedInput = sql`EXISTS (SELECT 1 FROM ${executionInputs} WHERE ${executionInputs.taskId} = ${taskRows.taskId} AND ${executionInputs.state} = 'queued')`
    const dependsOnTasks = sql`json_array_length(${taskRows.dependsOnJson}) > 0`

    const listOpenTasksForReleaseRecovery: OuterTaskRepositoryApi["listOpenTasksForReleaseRecovery"] =
      () =>
        withRepositoryBoundary(
          "listOpenTasksForReleaseRecovery",
          db
            .select({ taskId: taskRows.taskId })
            .from(taskRows)
            .where(
              sql`${taskRows.settlementJson} IS NULL AND (CASE WHEN ${taskRows.status} = 'done' THEN ${dependsOnTasks} OR ${holdsQueuedInput} ELSE ${dependsOnTasks} OR ${attempted} OR ${turnsAfterTheFirst} OR (${unstartedGraphChild}) END)`,
            )
            .orderBy(sql`${taskRows}.rowid`)
            .all()
            .pipe(Effect.map((rows) => rows.map((row) => row.taskId))),
        )

    const listRunningTaskIdsOfPerson: OuterTaskRepositoryApi["listRunningTaskIdsOfPerson"] =
      (personId) =>
        withRepositoryBoundary(
          "listRunningTaskIdsOfPerson",
          db
            .selectDistinct({ taskId: taskRows.taskId })
            .from(taskRows)
            .innerJoin(
              executionAttempts,
              eq(executionAttempts.taskId, taskRows.taskId),
            )
            .where(
              and(
                eq(taskRows.personId, personId),
                isNull(executionAttempts.endedAt),
              ),
            )
            .all()
            .pipe(Effect.map((rows) => rows.map((row) => row.taskId))),
        )

    const listUnstartedChildTaskIds: OuterTaskRepositoryApi["listUnstartedChildTaskIds"] =
      (parentTaskId) =>
        withRepositoryBoundary(
          "listUnstartedChildTaskIds",
          db
            .select({ taskId: taskRows.taskId })
            .from(taskRows)
            .where(
              and(
                eq(taskRows.parentId, parentTaskId),
                sql`json_extract(${taskRows.definitionJson}, '$.metadata.parentTaskId') = ${parentTaskId} AND ${unstartedGraphChild}`,
              ),
            )
            .orderBy(taskRows.taskId)
            .all()
            .pipe(Effect.map((rows) => rows.map((row) => row.taskId))),
        )

    const listOpenOwnedChildTaskIds: OuterTaskRepositoryApi["listOpenOwnedChildTaskIds"] =
      (parentTaskId) =>
        withRepositoryBoundary(
          "listOpenOwnedChildTaskIds",
          openOwnedChildTaskIds({ database: sqlite, parentTaskId }),
        )

    const listDependsOnTaskIds: OuterTaskRepositoryApi["listDependsOnTaskIds"] =
      (taskId) =>
        withRepositoryBoundary(
          "listDependsOnTaskIds",
          cachedTaskRow(sqlite, taskId).pipe(
            Effect.flatMap((held) =>
              held === undefined
                ? Effect.succeed([])
                : decodeDependsOn(held.row.dependsOnJson),
            ),
            Effect.map((dependsOn) =>
              dependsOn.map((dependency) => dependency.taskId),
            ),
          ),
        )

    const listChildTaskIds: OuterTaskRepositoryApi["listChildTaskIds"] = (
      parentTaskId,
    ) =>
      withRepositoryBoundary(
        "listChildTaskIds",
        db
          .select({ taskId: taskRows.taskId })
          .from(taskRows)
          .where(eq(taskRows.parentId, parentTaskId))
          .orderBy(taskRows.taskId)
          .all()
          .pipe(Effect.map((rows) => rows.map((row) => row.taskId))),
      )

    const listChildTaskIdsOf: OuterTaskRepositoryApi["listChildTaskIdsOf"] = (
      parentTaskIds,
    ) =>
      withRepositoryBoundary(
        "listChildTaskIdsOf",
        parentTaskIds.length === 0
          ? Effect.succeed([])
          : db
              .select({ taskId: taskRows.taskId, parentId: taskRows.parentId })
              .from(taskRows)
              .where(inArray(taskRows.parentId, [...new Set(parentTaskIds)]))
              .orderBy(taskRows.taskId)
              .all()
              .pipe(
                Effect.map((rows) =>
                  rows.flatMap((row) =>
                    row.parentId === null
                      ? []
                      : [{ taskId: row.taskId, parentId: row.parentId }],
                  ),
                ),
              ),
      )

    const listContinuingRootIds: OuterTaskRepositoryApi["listContinuingRootIds"] =
      (input) =>
        withRepositoryBoundary(
          "listContinuingRootIds",
          db
            .select({ taskId: taskRows.taskId })
            .from(taskRows)
            .where(
              and(
                eq(taskRows.personId, input.identity.personId),
                eq(taskRows.spaceId, input.identity.spaceId),
                eq(taskRows.taskId, taskRows.rootId),
                sql`json_extract(${taskRows.forkTurnsJson}, '$.fromTaskId') = ${input.rootId} AND json_extract(${taskRows.definitionJson}, '$.metadata.createdBy') IS NULL`,
              ),
            )
            .orderBy(taskRows.createdAt, taskRows.taskId)
            .all()
            .pipe(Effect.map((rows) => rows.map((row) => row.taskId))),
        )

    const isRequest = sql`json_extract(${taskRows.definitionJson}, '$.external.kind') = 'request'`
    const isOpen = sql`${taskRows.settlementJson} IS NULL`
    const listRequestTaskIds: OuterTaskRepositoryApi["listRequestTaskIds"] = (
      input,
    ) =>
      withRepositoryBoundary(
        "listRequestTaskIds",
        Effect.gen(function* () {
          if (
            "rootId" in input &&
            !(yield* hasRequestTasksInTree(sqlite, input.rootId))
          )
            return []
          return yield* listRequestTaskIdsNow(input)
        }),
      )
    const listRequestTaskIdsNow = (
      input: Parameters<OuterTaskRepositoryApi["listRequestTaskIds"]>[0],
    ) =>
      db
        .select({ taskId: taskRows.taskId })
        .from(taskRows)
        .where(
          "requestId" in input
            ? and(
                eq(taskRows.rootId, input.rootId),
                sql`${isRequest} AND json_extract(${taskRows.definitionJson}, '$.external.requestId') = ${input.requestId}`,
              )
            : "openFor" in input
              ? and(
                  eq(taskRows.rootId, input.rootId),
                  sql`${isRequest} AND ${isOpen} AND json_extract(${taskRows.definitionJson}, '$.external.askingTaskId') = ${input.openFor}`,
                )
              : and(
                  isNotNull(taskRows.dueAt),
                  sql`${isRequest} AND ${isOpen} AND json_extract(${taskRows.definitionJson}, '$.external.reviewer') IS NOT NULL`,
                ),
        )
        .orderBy(taskRows.taskId)
        .all()
        .pipe(Effect.map((rows) => rows.map((row) => row.taskId)))

    return OuterTaskRepository.of({
      committed: Stream.fromPubSub(taskCommits),
      getOwnedTask,
      getTaskLaunch,
      getTask,
      getTaskWithAttempt,
      hasTask,
      getStoredTask,
      getTaskForIdentity,
      listTaskDependingOn,
      listTaskUnsettledOrAttempting,
      listOpenTasksForReleaseRecovery,
      listRunningTaskIdsOfPerson,
      listUnstartedChildTaskIds,
      listOpenOwnedChildTaskIds,
      listChildTaskIds,
      listChildTaskIdsOf,
      listDependsOnTaskIds,
      listRequestTaskIds,
      listContinuingRootIds,
      listTask,
      listTaskForIdentity,
      listTaskForPerson,
      listTaskForRoot,
      listTaskForRootRef,
      listTaskForRootRefs,
      listTaskForIds,
      listTaskSummaryRecordsForIds,
      listTaskSummaryRecordsForRootRefs,
      upsertTask,
      upsertTaskAttempts,
      writePendingTask,
      takePendingTask,
    })
  }),
)
