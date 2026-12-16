import {
  RecordedTaskAttemptRefSchema,
  TaskRecordSchema,
  type TaskAttemptRef,
  type TaskRecord,
  type TaskView,
  type TaskWithheldAttempt,
} from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { sameCanonicalJson } from "@outer/utils/canonical-json"
import { and, asc, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm"
import { Data, Effect, Option, Schema, Struct } from "effect"
import {
  ATTEMPT_OUTCOMES,
  executionAttempts,
} from "#outer/execution-core/schema"
import type { AttemptOutcome } from "#outer/execution-core/ports"
import { storedTaskOfRow, type TaskRow } from "#outer/execution-core/task-rows"
import { taskRows } from "#outer/execution-core/task-row-schema"
import type { HeldAttempts } from "#outer/task/persistence/task-row-generations"
import {
  attemptRowsWritten,
  cachedTaskRow,
  cachedTaskRows,
  heldAttemptColumns,
  heldAttemptRows,
  keptTaskRowNow,
} from "#outer/task/persistence/task-row-cache"
import {
  decodeJournalObject,
  encodeJournalObject,
  journalJsonOf,
  storeJournalTexts,
  taskTextPlace,
} from "#outer/journal/texts"
import { makeWeighedCache } from "#outer/util/weighed-cache"

export type StoredTask = Omit<TaskRecord, "attempts" | "withheldAttempts">

export type TaskAttempts = Pick<TaskRecord, "attempts" | "withheldAttempts">

export class TaskAttemptsError extends Data.TaggedError("TaskAttemptsError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const StoredTaskSchema = TaskRecordSchema.mapFields(
  Struct.omit(["attempts", "withheldAttempts"]),
)
export const decodeStoredTaskValue =
  Schema.decodeUnknownEffect(StoredTaskSchema)
export const decodeStoredTaskValueSync =
  Schema.decodeUnknownSync(StoredTaskSchema)

const decodeAttemptView = Schema.decodeUnknownEffect(
  RecordedTaskAttemptRefSchema,
)

const VIEWS_KEPT = 16_384
const VIEW_BYTES = 16 * 1024 * 1024
const decodedViews = makeWeighedCache<
  string,
  { readonly json: string; readonly view: TaskAttemptRef }
>({
  entries: VIEWS_KEPT,
  bytes: VIEW_BYTES,
  weigh: (held) => held.json.length * 2,
})

export function attemptViewOf(
  database: SqliteGatewayDatabaseService,
  attemptId: string,
  json: string,
) {
  const kept = decodedViews.get(attemptId)
  if (kept !== undefined && kept.json === json) return Effect.succeed(kept.view)
  return decodeJournalObject(database, json).pipe(
    Effect.flatMap(decodeAttemptView),
    Effect.tap((view) =>
      Effect.sync(() => {
        decodedViews.set(attemptId, { json, view })
      }),
    ),
    Effect.mapError(
      (cause) =>
        new TaskAttemptsError({
          message: `Attempt ${attemptId}'s view is not an exact Attempt.`,
          cause,
        }),
    ),
  )
}

function letGoHere(view: TaskAttemptRef, outcome: AttemptOutcome | null) {
  return (
    outcome === "crashed" &&
    (view.status === "planned" ||
      view.status === "queued" ||
      view.status === "running")
  )
}

function canceledUnshownHere(
  view: TaskAttemptRef,
  outcome: AttemptOutcome | null,
) {
  return (
    outcome === "canceled" &&
    (view.status === "planned" ||
      view.status === "queued" ||
      view.status === "running")
  )
}

function endedHere(
  view: TaskAttemptRef,
  outcome: AttemptOutcome | null,
): TaskAttemptRef {
  if (letGoHere(view, outcome))
    return { ...view, status: "canceled", condition: "crashed" }
  return canceledUnshownHere(view, outcome)
    ? { ...view, status: "canceled" }
    : view
}

export function withoutAttemptsLetGoHere<
  T extends Pick<TaskRecord, "taskId" | "attempts">,
>(database: SqliteGatewayDatabaseService, task: T) {
  return Effect.gen(function* () {
    if (
      !task.attempts.some(
        (attempt) =>
          attempt.status === "canceled" && attempt.condition === "crashed",
      )
    )
      return task
    const crashed = yield* database.db
      .select({
        attemptId: executionAttempts.attemptId,
        viewJson: executionAttempts.viewJson,
      })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, task.taskId),
          eq(executionAttempts.outcome, "crashed"),
          isNotNull(executionAttempts.viewJson),
        ),
      )
      .all()
      .pipe(
        Effect.mapError(
          (cause) =>
            new TaskAttemptsError({
              message: `Task ${task.taskId}'s crashed Attempt rows are unreadable.`,
              cause,
            }),
        ),
      )
    const letGo = new Set<string>()
    for (const row of crashed)
      if (
        row.viewJson !== null &&
        letGoHere(
          yield* attemptViewOf(database, row.attemptId, row.viewJson),
          "crashed",
        )
      )
        letGo.add(row.attemptId)
    return letGo.size === 0
      ? task
      : {
          ...task,
          attempts: task.attempts.filter(
            (attempt) => !letGo.has(attempt.attemptId),
          ),
        }
  })
}

export function withoutLetGoAttempts(task: TaskView) {
  return Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    return Option.isNone(database)
      ? task
      : yield* withoutAttemptsLetGoHere(database.value, task)
  })
}

function withheldOf(row: {
  readonly attemptId: string
  readonly startedAt: string
  readonly outcome: AttemptOutcome | null
}): TaskWithheldAttempt {
  const held = { attemptId: row.attemptId, startedAt: row.startedAt }
  switch (row.outcome) {
    case null:
      return { ...held, status: "running" }
    case "waiting":
      return { ...held, status: "waiting" }
    case "succeeded":
      return { ...held, status: "completed" }
    case "failed":
    case "could-not-start":
      return { ...held, status: "failed" }
    case "canceled":
      return { ...held, status: "canceled" }
    case "stopped":
    case "crashed":
      return { ...held, status: "canceled", condition: "interrupted" }
  }
  return row.outcome satisfies never
}

type AttemptRowValues = {
  readonly attemptId: string
  readonly startedAt: string
  readonly outcome: AttemptOutcome | null
  readonly viewJson: string | null
}

function attemptsOfRows(
  database: SqliteGatewayDatabaseService,
  rows: ReadonlyArray<AttemptRowValues>,
) {
  return Effect.gen(function* () {
    const attempts: Array<TaskAttemptRef> = []
    const withheldAttempts: Array<TaskWithheldAttempt> = []
    for (const row of rows)
      if (row.viewJson === null) withheldAttempts.push(withheldOf(row))
      else
        attempts.push(
          endedHere(
            yield* attemptViewOf(database, row.attemptId, row.viewJson),
            row.outcome,
          ),
        )
    return withheldAttempts.length === 0
      ? ({ attempts } satisfies TaskAttempts)
      : ({ attempts, withheldAttempts } satisfies TaskAttempts)
  })
}

export function attemptHeadsOfHeld(attempts: HeldAttempts) {
  return heldAttemptRows(attempts).pipe(
    Effect.map((rows) =>
      rows.map(({ attemptId, outcome }) => ({ attemptId, outcome })),
    ),
  )
}

const ATTEMPT_LISTS_KEPT = 256
const ATTEMPT_LIST_BYTES = 8 * 1024 * 1024
const decodedAttemptLists = makeWeighedCache<
  string,
  { readonly held: HeldAttempts; readonly attempts: TaskAttempts }
>({
  entries: ATTEMPT_LISTS_KEPT,
  bytes: ATTEMPT_LIST_BYTES,
  weigh: (kept) =>
    typeof kept.held === "string"
      ? kept.held.length * 2
      : kept.held.reduce(
          (bytes, row) => bytes + 64 + (row.viewJson?.length ?? 0) * 2,
          0,
        ),
})

export function taskAttemptsOfHeld(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  held: HeldAttempts,
) {
  const kept = decodedAttemptLists.get(taskId)
  if (kept !== undefined && kept.held === held)
    return Effect.succeed(kept.attempts)
  if (
    kept !== undefined &&
    Array.isArray(kept.held) &&
    Array.isArray(held) &&
    kept.attempts.withheldAttempts === undefined
  ) {
    const prevRows = kept.held
    const nextRows = held
    const prevAttempts = kept.attempts.attempts
    if (prevRows.length === prevAttempts.length) {
      const limit = Math.min(prevRows.length, nextRows.length)
      let shared = 0
      while (shared < limit && prevRows[shared] === nextRows[shared])
        shared += 1
      if (shared > 0) {
        const tailRows = nextRows.slice(shared)
        if (tailRows.every((row) => row.viewJson !== null)) {
          return attemptsOfRows(database, tailRows).pipe(
            Effect.map(
              (tail): TaskAttempts => ({
                attempts: [...prevAttempts.slice(0, shared), ...tail.attempts],
              }),
            ),
            Effect.tap((attempts) =>
              Effect.sync(() => {
                decodedAttemptLists.set(taskId, { held, attempts })
              }),
            ),
          )
        }
      }
    }
  }
  return heldAttemptRows(held).pipe(
    Effect.mapError(
      (cause) =>
        new TaskAttemptsError({
          message: `Task ${taskId}'s Attempt rows are unreadable.`,
          cause,
        }),
    ),
    Effect.flatMap((rows) => attemptsOfRows(database, rows)),
    Effect.tap((attempts) =>
      Effect.sync(() => {
        decodedAttemptLists.set(taskId, { held, attempts })
      }),
    ),
  )
}

type HeldTaskRecord = {
  readonly row: TaskRow
  readonly record: TaskRecord
}

export function readTaskRecordRow(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const read = yield* cachedTaskRow(input.database, input.taskId).pipe(
      Effect.mapError(
        (cause) =>
          new TaskAttemptsError({
            message: `Task ${input.taskId}'s row is unreadable.`,
            cause,
          }),
      ),
    )
    if (read === undefined) return null
    const { attempts, row } = read
    const stored = yield* storedTaskOfRow(input.database, row).pipe(
      Effect.mapError(
        (cause) => new TaskAttemptsError({ message: cause.message, cause }),
      ),
    )
    const record: TaskRecord = {
      ...stored,
      ...(yield* taskAttemptsOfHeld(input.database, input.taskId, attempts)),
    }
    return { row, record } satisfies HeldTaskRecord
  })
}

export function readTaskAttempts(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const held = new Map<string, TaskAttempts>()
    if (input.taskIds.length === 0) return held
    const rowsHeld = yield* cachedTaskRows(input.database, input.taskIds).pipe(
      Effect.mapError(
        (cause) =>
          new TaskAttemptsError({
            message: "The Tasks' Attempt rows are unreadable.",
            cause,
          }),
      ),
    )
    for (const [taskId, row] of rowsHeld)
      held.set(
        taskId,
        yield* taskAttemptsOfHeld(input.database, taskId, row.attempts),
      )
    const unheld = input.taskIds.filter((taskId) => !held.has(taskId))
    if (unheld.length === 0) return held
    const rows = yield* input.database.db
      .select({
        attemptId: executionAttempts.attemptId,
        taskId: executionAttempts.taskId,
        startedAt: executionAttempts.startedAt,
        outcome: executionAttempts.outcome,
        viewJson: executionAttempts.viewJson,
      })
      .from(executionAttempts)
      .where(inArray(executionAttempts.taskId, unheld))
      .orderBy(asc(executionAttempts.number))
      .all()
      .pipe(
        Effect.mapError(
          (cause) =>
            new TaskAttemptsError({
              message: "The Tasks' Attempt rows are unreadable.",
              cause,
            }),
        ),
      )
    const byTask = new Map<string, Array<AttemptRowValues>>()
    for (const row of rows) {
      const listed = byTask.get(row.taskId)
      if (listed === undefined) byTask.set(row.taskId, [row])
      else listed.push(row)
    }
    for (const taskId of unheld)
      held.set(
        taskId,
        yield* attemptsOfRows(input.database, byTask.get(taskId) ?? []),
      )
    return held
  })
}

type SummaryAttempts = TaskAttempts & {
  readonly attemptCount: number
}

const ACTIVE_ATTEMPT_STATUSES = ["planned", "queued", "running"]

const decodeSummaryRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      attemptId: Schema.String,
      taskId: Schema.String,
      startedAt: Schema.String,
      outcome: Schema.NullOr(Schema.Literals(ATTEMPT_OUTCOMES)),
      viewJson: Schema.NullOr(Schema.String),
      attemptCount: Schema.Number,
    }),
  ),
)

export function readSummaryAttempts(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const held = new Map<string, SummaryAttempts>()
    if (input.taskIds.length === 0) return held
    const taskIds = JSON.stringify([...new Set(input.taskIds)])
    const unreadable = (cause: unknown) =>
      new TaskAttemptsError({
        message: "The Tasks' Attempt rows are unreadable.",
        cause,
      })
    const rows = yield* input.database.db
      .all(
        sql`with facts as materialized (select attempt.attempt_id as attemptId, attempt.task_id as taskId, attempt.number as number, attempt.view_json is null as withheld, coalesce(json_extract(attempt.view_json, '$.metrics.time.startedAt'), attempt.attempt_id) as started, json_extract(attempt.view_json, '$.status') as status, json_array_length(attempt.view_json, '$.dependencyResults') as dependencyResults, json_extract(attempt.view_json, '$.output.outputId') as outputId, task.current_output_id as currentOutputId, json_extract(task.revision_json, '$.outputId') as revisionOutputId from ${executionAttempts} attempt left join ${taskRows} task on task.task_id = attempt.task_id where attempt.task_id in (select value from json_each(${taskIds}))), ranked as (select attemptId, taskId, number, withheld, status, dependencyResults, outputId, currentOutputId, revisionOutputId, count(*) filter (where not withheld) over (partition by taskId) as attemptCount, row_number() over (partition by taskId order by withheld, started desc, number desc) as latestRank, row_number() over (partition by taskId order by withheld, number desc) as newestRank from facts) select attempt.attempt_id as attemptId, attempt.task_id as taskId, attempt.started_at as startedAt, attempt.outcome as outcome, attempt.view_json as viewJson, ranked.attemptCount as attemptCount from ranked join ${executionAttempts} attempt on attempt.attempt_id = ranked.attemptId where ranked.withheld or ranked.latestRank = 1 or ranked.newestRank = 1 or ranked.status in (select value from json_each(${JSON.stringify(ACTIVE_ATTEMPT_STATUSES)})) or ranked.dependencyResults > 0 or (ranked.outputId is not null and (ranked.outputId = ranked.currentOutputId or ranked.outputId = ranked.revisionOutputId)) order by ranked.taskId, ranked.number`,
      )
      .pipe(Effect.flatMap(decodeSummaryRows), Effect.mapError(unreadable))
    const byTask = new Map<string, Array<AttemptRowValues>>()
    const counts = new Map<string, number>()
    for (const { taskId, attemptCount, ...row } of rows) {
      counts.set(taskId, attemptCount)
      const listed = byTask.get(taskId)
      if (listed === undefined) byTask.set(taskId, [row])
      else listed.push(row)
    }
    for (const taskId of new Set(input.taskIds))
      held.set(taskId, {
        ...(yield* attemptsOfRows(input.database, byTask.get(taskId) ?? [])),
        attemptCount: counts.get(taskId) ?? 0,
      })
    return held
  })
}

export function withTaskAttempts(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly tasks: ReadonlyArray<StoredTask>
}) {
  return readTaskAttempts({
    database: input.database,
    taskIds: input.tasks.map((task) => task.taskId),
  }).pipe(
    Effect.map((held) =>
      input.tasks.map(
        (task): TaskRecord => ({
          ...task,
          ...(held.get(task.taskId) ?? { attempts: [] }),
        }),
      ),
    ),
  )
}

export function taskWithAttempts(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
}) {
  return readTaskAttempts({
    database: input.database,
    taskIds: [input.task.taskId],
  }).pipe(
    Effect.map(
      (held): TaskRecord => ({
        ...input.task,
        ...(held.get(input.task.taskId) ?? { attempts: [] }),
      }),
    ),
  )
}

const AttemptUsageViewSchema = Schema.fromJsonString(
  Schema.Struct({
    taskId: Schema.String,
    display: Schema.Struct({
      label: Schema.String,
    }),
    status: Schema.String,
    metrics: Schema.Struct({
      tools: Schema.Struct({
        requested: Schema.Number,
        completed: Schema.Number,
        failed: Schema.Number,
        syncKernel: Schema.Number,
        batchedRuntime: Schema.Number,
      }),
      time: Schema.Struct({
        startedAt: Schema.String,
        completedAt: Schema.NullOr(Schema.String),
        durationMs: Schema.NullOr(Schema.Number),
      }),
    }),
  }),
)

const decodeAttemptUsageView = Schema.decodeUnknownEffect(
  AttemptUsageViewSchema,
)

export type AttemptUsageMetrics = {
  readonly attemptId: string
  readonly taskId: string
  readonly label: string
  readonly status: string
  readonly toolCalls: {
    readonly requested: number
    readonly completed: number
    readonly failed: number
    readonly syncKernel: number
    readonly batchedRuntime: number
  }
  readonly durationMs: number | undefined
  readonly startedAt: string
  readonly completedAt: string | undefined
}

const ATTEMPT_METRICS_BATCH_SIZE = 256

export function readAttemptUsageMetrics(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly attemptIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const unique = [...new Set(input.attemptIds)]
    const metrics: Array<AttemptUsageMetrics> = []
    for (let at = 0; at < unique.length; at += ATTEMPT_METRICS_BATCH_SIZE) {
      const rows = yield* input.database.db
        .select({
          attemptId: executionAttempts.attemptId,
          outcome: executionAttempts.outcome,
          viewJson: executionAttempts.viewJson,
        })
        .from(executionAttempts)
        .where(
          and(
            inArray(
              executionAttempts.attemptId,
              unique.slice(at, at + ATTEMPT_METRICS_BATCH_SIZE),
            ),
            isNotNull(executionAttempts.viewJson),
          ),
        )
        .all()
        .pipe(
          Effect.mapError(
            (cause) =>
              new TaskAttemptsError({
                message: "Attempt rows are unreadable.",
                cause,
              }),
          ),
        )
      for (const row of rows) {
        if (row.viewJson === null) continue
        const view = yield* decodeAttemptUsageView(row.viewJson).pipe(
          Effect.mapError(
            (cause) =>
              new TaskAttemptsError({
                message: `Attempt ${row.attemptId}'s usage view is unreadable.`,
                cause,
              }),
          ),
        )
        const live =
          view.status === "planned" ||
          view.status === "queued" ||
          view.status === "running"
        const status =
          (row.outcome === "crashed" || row.outcome === "canceled") && live
            ? "canceled"
            : view.status
        metrics.push({
          attemptId: row.attemptId,
          taskId: view.taskId,
          label: view.display.label,
          status,
          toolCalls: { ...view.metrics.tools },
          durationMs: view.metrics.time.durationMs ?? undefined,
          startedAt: view.metrics.time.startedAt,
          completedAt: view.metrics.time.completedAt ?? undefined,
        })
      }
    }
    return metrics
  })
}

export function readTaskAttempt(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const row = yield* input.database.db
      .select({
        attemptId: executionAttempts.attemptId,
        outcome: executionAttempts.outcome,
        viewJson: executionAttempts.viewJson,
      })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.attemptId, input.attemptId),
          eq(executionAttempts.taskId, input.taskId),
        ),
      )
      .get()
      .pipe(
        Effect.mapError(
          (cause) =>
            new TaskAttemptsError({
              message: `Attempt ${input.attemptId}'s row is unreadable.`,
              cause,
            }),
        ),
      )
    return row === undefined || row.viewJson === null
      ? undefined
      : endedHere(
          yield* attemptViewOf(input.database, row.attemptId, row.viewJson),
          row.outcome,
        )
  })
}

export function readAttemptView(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly attemptId?: string
  readonly excluding?: string
}) {
  return Effect.gen(function* () {
    const row = yield* input.database.db
      .select({
        attemptId: executionAttempts.attemptId,
        viewJson: executionAttempts.viewJson,
      })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, input.taskId),
          isNotNull(executionAttempts.viewJson),
          input.attemptId === undefined
            ? undefined
            : eq(executionAttempts.attemptId, input.attemptId),
          input.excluding === undefined
            ? undefined
            : ne(executionAttempts.attemptId, input.excluding),
        ),
      )
      .orderBy(desc(executionAttempts.number))
      .limit(1)
      .get()
      .pipe(
        Effect.mapError(
          (cause) =>
            new TaskAttemptsError({
              message: "The Attempt's row is unreadable.",
              cause,
            }),
        ),
      )
    return row === undefined || row.viewJson === null
      ? undefined
      : yield* attemptViewOf(input.database, row.attemptId, row.viewJson)
  })
}

export const ATTEMPT_VIEW_TEXTS: ReadonlySet<string> = new Set([
  "/settlement/terminalOutcome/summary",
  "/settlement/programBody",
  "/output/summary",
])

export function encodeAttemptView(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly attempt: TaskAttemptRef
}) {
  const place = taskTextPlace(input.spaceId, input.attempt.taskId)
  return journalJsonOf(input.attempt).pipe(
    Effect.map((value) =>
      encodeJournalObject(value, place, ATTEMPT_VIEW_TEXTS),
    ),
    Effect.tap((encoded) =>
      storeJournalTexts({
        database: input.database,
        place,
        texts: encoded.texts,
      }),
    ),
    Effect.map((encoded) => encoded.json),
    Effect.mapError(
      (cause) =>
        new TaskAttemptsError({
          message: `Attempt ${input.attempt.attemptId}'s view texts could not be stored.`,
          cause,
        }),
    ),
  )
}

export function writeAttemptViews(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly attempts: ReadonlyArray<TaskAttemptRef>
  readonly held: ReadonlyArray<TaskAttemptRef>
  readonly changed?: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const known = new Map(
      input.held.map((attempt) => [attempt.attemptId, attempt]),
    )
    const changed = input.changed
    for (const attempt of input.attempts) {
      if (
        changed !== undefined &&
        !changed.has(attempt.attemptId) &&
        known.has(attempt.attemptId)
      )
        continue
      if (sameCanonicalJson(known.get(attempt.attemptId) ?? null, attempt))
        continue
      const viewJson = yield* encodeAttemptView({
        database: input.database,
        spaceId: input.spaceId,
        attempt,
      })
      const before = yield* keptTaskRowNow(input.database, attempt.taskId)
      const [written] = yield* input.database.db
        .update(executionAttempts)
        .set({ viewJson })
        .where(eq(executionAttempts.attemptId, attempt.attemptId))
        .returning(heldAttemptColumns)
        .all()
        .pipe(
          Effect.mapError(
            (cause) =>
              new TaskAttemptsError({
                message: `Attempt ${attempt.attemptId}'s view could not be written.`,
                cause,
              }),
          ),
        )
      if (written === undefined)
        return yield* new TaskAttemptsError({
          message: `Attempt ${attempt.attemptId} has no row to hold its view.`,
        })
      yield* attemptRowsWritten(input.database, before, attempt.taskId, [
        written,
      ])
    }
    return yield* Effect.void
  })
}
