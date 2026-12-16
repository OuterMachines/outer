import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { Clock, Effect, Option, Schema } from "effect"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
  type SqliteTransactionState,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { wakeComputerWorkReports } from "#outer/fleet/computer-reports"
import { forgetProgramReplays } from "#outer/database/program-replays"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  executionAttempts,
  executionGrants,
  executionInputs,
  executionInstances,
  executionStoredValues,
  executionTurnEndRequests,
} from "#outer/execution-core/schema"
import { liveCopiesOf, retireCopies } from "#outer/folders/copy-on-edit/copies"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import {
  attemptRowsWritten,
  cachedTaskRow,
  keptTaskRowNow,
} from "#outer/task/persistence/task-row-cache"
import { taskRowsChanged } from "#outer/task/persistence/task-row-generations"
import { attemptHeadsOfHeld } from "#outer/task/persistence/task-attempts"
import {
  ExecutionCoreStoreError,
  GrantAuthorityRefsSchema,
  GrantBudgetsSchema,
  GrantFoldersSchema,
  GrantToolsSchema,
  InstanceProcessSchema,
  type AttemptOutcome,
  type AttemptRow,
  type ConsumedInput,
  type GrantPlan,
  type GrantRow,
  type InputState,
  type InstanceLease,
  type InstanceProcess,
  type InstanceRow,
  type HarnessSessionOrigin,
  type WaitingReason,
} from "#outer/execution-core/ports"
import { type PlannedAttempt, UNPLACED_PLACE } from "#outer/execution-core/plan"
import { outerRecords, outerJournalContent } from "#outer/lead/records-schema"

const ProcessesSchema = Schema.fromJsonString(
  Schema.Array(InstanceProcessSchema),
)
const encodeProcesses = Schema.encodeEffect(ProcessesSchema)
const decodeProcesses = Schema.decodeUnknownEffect(ProcessesSchema)
const GrantToolsJson = Schema.fromJsonString(GrantToolsSchema)
const GrantFoldersJson = Schema.fromJsonString(GrantFoldersSchema)
const GrantBudgetsJson = Schema.fromJsonString(GrantBudgetsSchema)
const GrantAuthorityRefsJson = Schema.fromJsonString(GrantAuthorityRefsSchema)
const decodeTools = Schema.decodeUnknownEffect(GrantToolsJson)
const decodeFolders = Schema.decodeUnknownEffect(GrantFoldersJson)
const decodeBudgets = Schema.decodeUnknownEffect(GrantBudgetsJson)
const decodeAuthorityRefs = Schema.decodeUnknownEffect(GrantAuthorityRefsJson)

export const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString()),
)

const READ_AS_TURNS: ReadonlyArray<ConsumedInput["kind"]> = ["turn", "answer"]

const oldestEvent = alias(executionInputs, "oldest_event")

function oldestQueuedEvent(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ ref: oldestEvent.ref })
    .from(oldestEvent)
    .where(
      and(
        eq(oldestEvent.taskId, taskId),
        eq(oldestEvent.kind, "event"),
        eq(oldestEvent.state, "queued"),
      ),
    )
    .orderBy(asc(oldestEvent.acceptOrder))
    .limit(1)
}

export function storeFailure(message: string) {
  return (cause: unknown) => new ExecutionCoreStoreError({ message, cause })
}

export type AcceptRead = {
  readonly existing: AttemptRow | null
  readonly live: AttemptRow | null
  readonly consumedBy: string | null
}

type AcceptReadInput = {
  readonly taskId: string
  readonly attemptId: string
  readonly inputs: ReadonlyArray<ConsumedInput>
}

function named(taskId: string, inputs: ReadonlyArray<ConsumedInput>) {
  return and(
    eq(executionInputs.taskId, taskId),
    or(
      ...inputs.map((input) =>
        and(
          eq(executionInputs.kind, input.kind),
          eq(executionInputs.ref, input.ref),
        ),
      ),
    ),
  )
}

export function acceptRows(input: AcceptReadInput) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(executionAttempts)
      .where(
        or(
          eq(executionAttempts.attemptId, input.attemptId),
          and(
            eq(executionAttempts.taskId, input.taskId),
            isNull(executionAttempts.outcome),
          ),
        ),
      )
      .all()
    const consumed =
      input.inputs.length === 0
        ? undefined
        : yield* database.db
            .select({ attemptId: executionInputs.attemptId })
            .from(executionInputs)
            .where(
              and(
                named(input.taskId, input.inputs),
                eq(executionInputs.state, "consumed"),
              ),
            )
            .limit(1)
            .get()
    const read: AcceptRead = {
      existing: rows.find((row) => row.attemptId === input.attemptId) ?? null,
      live:
        rows.find(
          (row) => row.taskId === input.taskId && row.outcome === null,
        ) ?? null,
      consumedBy: consumed?.attemptId ?? null,
    }
    return read
  }).pipe(
    Effect.mapError(storeFailure("The rows accept decides on read failed.")),
  )
}

export function inputRecorded(input: {
  readonly taskId: string
  readonly input: ConsumedInput
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ state: executionInputs.state })
      .from(executionInputs)
      .where(named(input.taskId, [input.input]))
      .get()
      .pipe(Effect.mapError(storeFailure("The input row read failed.")))
    return row !== undefined
  })
}

export function unconsumedInputs(input: {
  readonly taskId: string
  readonly inputs: ReadonlyArray<ConsumedInput>
}) {
  return Effect.gen(function* () {
    if (input.inputs.length === 0) return input.inputs
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({
        kind: executionInputs.kind,
        ref: executionInputs.ref,
        state: executionInputs.state,
      })
      .from(executionInputs)
      .where(named(input.taskId, input.inputs))
      .all()
      .pipe(Effect.mapError(storeFailure("The input rows read failed.")))
    const done = new Set(
      rows
        .filter((row) => row.state !== "queued")
        .map((row) => `${row.kind}:${row.ref}`),
    )
    const seen = new Set<string>()
    return input.inputs.filter((entry) => {
      const key = `${entry.kind}:${entry.ref}`
      if (done.has(key) || seen.has(key)) return false
      seen.add(key)
      return true
    })
  })
}

export function turnPlacement(input: {
  readonly taskId: string
  readonly turnId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({
        state: executionInputs.state,
        meantFor: executionInputs.meantFor,
      })
      .from(executionInputs)
      .where(named(input.taskId, [{ kind: "turn", ref: input.turnId }]))
      .get()
      .pipe(Effect.mapError(storeFailure("The turn's input row read failed.")))
    return row?.state === "consumed"
      ? "started"
      : row?.meantFor === null || row === undefined
        ? "queued"
        : "steered"
  })
}

export function consumedEventOf(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.attemptId, attemptId),
          eq(executionInputs.kind, "event"),
        ),
      )
      .get()
      .pipe(
        Effect.mapError(
          storeFailure("The event an Attempt consumed could not be read."),
        ),
      )
    return row?.ref ?? null
  })
}

export function readAttempt(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(executionAttempts)
      .where(eq(executionAttempts.attemptId, attemptId))
      .get()
      .pipe(Effect.mapError(storeFailure("The Attempt row read failed.")))
    return Option.fromNullishOr(row)
  })
}

export function lastRanAttempt(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({
        placeId: executionAttempts.placeId,
        computerId: executionAttempts.computerId,
        startedAt: executionAttempts.startedAt,
      })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, taskId),
          isNotNull(executionAttempts.outcome),
          ne(executionAttempts.outcome, "could-not-start"),
          ne(executionAttempts.placeId, UNPLACED_PLACE),
        ),
      )
      .orderBy(desc(executionAttempts.number))
      .limit(1)
      .get()
      .pipe(
        Effect.mapError(storeFailure("The Task's last Attempt read failed.")),
      )
    return Option.fromNullishOr(row)
  })
}

export function attemptsOfTask(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows: ReadonlyArray<AttemptRow> = yield* database.db
      .select()
      .from(executionAttempts)
      .where(eq(executionAttempts.taskId, taskId))
      .orderBy(asc(executionAttempts.number))
      .all()
      .pipe(
        Effect.mapError(storeFailure("The Task's Attempt rows read failed.")),
      )
    return rows
  })
}

export function liveAttemptsOf(taskIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows: ReadonlyArray<AttemptRow> = yield* database.db
      .select()
      .from(executionAttempts)
      .where(
        and(
          inArray(executionAttempts.taskId, [...taskIds]),
          isNull(executionAttempts.outcome),
        ),
      )
      .all()
      .pipe(Effect.mapError(storeFailure("The live Attempt rows read failed.")))
    return rows
  })
}

function attemptHeadsOf(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const held = yield* cachedTaskRow(database, taskId)
    return held === undefined
      ? undefined
      : yield* attemptHeadsOfHeld(held.attempts)
  }).pipe(Effect.mapError(storeFailure("The Task's Attempts read failed.")))
}

export function taskIsRecorded(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return (yield* cachedTaskRow(database, taskId)) !== undefined
  }).pipe(Effect.mapError(storeFailure("The Task row read failed.")))
}

export function liveAttemptOf(taskId: string) {
  return Effect.gen(function* () {
    const heads = yield* attemptHeadsOf(taskId)
    if (heads !== undefined && heads.every((head) => head.outcome !== null))
      return undefined
    const [live] = yield* liveAttemptsOf([taskId])
    return live
  })
}

export function attemptIsLive(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const head = (yield* attemptHeadsOf(input.taskId))?.find(
      (candidate) => candidate.attemptId === input.attemptId,
    )
    if (head !== undefined) return head.outcome === null
    return Option.exists(
      yield* readAttempt(input.attemptId),
      (attempt) => attempt.taskId === input.taskId && attempt.outcome === null,
    )
  })
}

export function latestAttemptOf(taskId: string) {
  return Effect.gen(function* () {
    const heads = yield* attemptHeadsOf(taskId)
    if (heads !== undefined) return heads.at(-1)
    const [latest] = yield* lastAttemptsOf(taskId, 1)
    return latest
  })
}

export function lastAttemptsOf(taskId: string, count: number) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows: ReadonlyArray<AttemptRow> = yield* database.db
      .select()
      .from(executionAttempts)
      .where(eq(executionAttempts.taskId, taskId))
      .orderBy(desc(executionAttempts.number))
      .limit(count)
      .all()
      .pipe(
        Effect.mapError(storeFailure("The latest Attempt rows read failed.")),
      )
    return rows
  })
}

export function consumedTurn(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.attemptId, attemptId),
          eq(executionInputs.kind, "turn"),
        ),
      )
      .limit(1)
      .get()
      .pipe(Effect.mapError(storeFailure("The consumed turn read failed.")))
    return row !== undefined
  })
}

export function consumedInputsOfAttempt(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({ kind: executionInputs.kind, ref: executionInputs.ref })
      .from(executionInputs)
      .where(eq(executionInputs.attemptId, attemptId))
      .orderBy(asc(executionInputs.acceptOrder))
      .all()
      .pipe(Effect.mapError(storeFailure("The consumed inputs read failed.")))
    return rows.map((row): ConsumedInput => ({ kind: row.kind, ref: row.ref }))
  })
}

export function turnInputsOfTask(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select({
        kind: executionInputs.kind,
        meantFor: executionInputs.meantFor,
        ref: executionInputs.ref,
        state: executionInputs.state,
        attemptId: executionInputs.attemptId,
        consumedAt: executionInputs.consumedAt,
      })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, taskId),
          inArray(executionInputs.kind, READ_AS_TURNS),
        ),
      )
      .all()
      .pipe(
        Effect.mapError(storeFailure("The Task's turn inputs read failed.")),
      )
  })
}

export function resultTakersOfTask(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({
        ref: executionInputs.ref,
        attemptId: executionInputs.attemptId,
      })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, taskId),
          eq(executionInputs.kind, "result"),
          eq(executionInputs.state, "consumed"),
        ),
      )
      .all()
      .pipe(
        Effect.mapError(storeFailure("The Task's taken results read failed.")),
      )
    return new Map(
      rows.flatMap((row) =>
        row.attemptId === null ? [] : [[row.ref, row.attemptId] as const],
      ),
    )
  })
}

export function queuedEventRefs(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({ ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, taskId),
          eq(executionInputs.kind, "event"),
          eq(executionInputs.state, "queued"),
        ),
      )
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("The Task's queued events could not be read."),
        ),
      )
    return rows.map((row) => row.ref)
  })
}

export function startInputsOf(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({
        kind: executionInputs.kind,
        ref: executionInputs.ref,
        attemptId: executionInputs.attemptId,
      })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, input.taskId),
          eq(executionInputs.state, "consumed"),
          or(
            eq(executionInputs.attemptId, input.attemptId),
            inArray(executionInputs.kind, READ_AS_TURNS),
          ),
        ),
      )
      .orderBy(asc(executionInputs.acceptOrder))
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("The inputs of a start could not be read."),
        ),
      )
    return {
      consumed: rows.flatMap(
        (row): ReadonlyArray<ConsumedInput> =>
          row.attemptId === input.attemptId
            ? [{ kind: row.kind, ref: row.ref }]
            : [],
      ),
      readBefore: new Set(
        rows.flatMap((row) =>
          row.attemptId === input.attemptId ? [] : [row.ref],
        ),
      ),
    }
  })
}

export function grantFromRow(row: typeof executionGrants.$inferSelect) {
  return Effect.gen(function* () {
    const grant: GrantRow = {
      grantId: row.grantId,
      attemptId: row.attemptId,
      tools: yield* decodeTools(row.toolsJson),
      folders: yield* decodeFolders(row.foldersJson),
      modelRoute: row.modelRoute,
      budgets: yield* decodeBudgets(row.budgetsJson),
      authorityRefs: yield* decodeAuthorityRefs(row.authorityRefsJson),
      issuedAt: row.issuedAt,
    }
    return grant
  }).pipe(Effect.mapError(storeFailure("The grant row is not an exact grant.")))
}

export function readGrant(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(executionGrants)
      .where(eq(executionGrants.attemptId, attemptId))
      .get()
      .pipe(Effect.mapError(storeFailure("The grant row read failed.")))
    if (row === undefined) return Option.none<GrantRow>()
    return Option.some(yield* grantFromRow(row))
  })
}

export function insertAttempt(input: {
  readonly attempt: Omit<
    AttemptRow,
    | "number"
    | "endedAt"
    | "outcome"
    | "resultRef"
    | "resumedAt"
    | "speed"
    | "goalRevision"
    | "account"
  > &
    Partial<Pick<AttemptRow, "speed" | "goalRevision" | "account">>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const before = yield* keptTaskRowNow(database, input.attempt.taskId)
    const written = yield* database.db
      .insert(executionAttempts)
      .values({
        ...input.attempt,
        number: sql`(SELECT coalesce(max(${executionAttempts.number}), 0) + 1 FROM ${executionAttempts} WHERE ${executionAttempts.taskId} = ${input.attempt.taskId})`,
      })
      .onConflictDoNothing()
      .returning()
      .all()
      .pipe(
        Effect.mapError(storeFailure("The Attempt row could not be written.")),
      )
    yield* attemptRowsWritten(database, before, input.attempt.taskId, written)
    const rows: ReadonlyArray<AttemptRow> = written
    return Option.fromNullishOr(rows[0])
  })
}

function acceptOrderAfter(taskId: string, position: number) {
  return sql<number>`(SELECT coalesce(max(${executionInputs.acceptOrder}), 0) FROM ${executionInputs} WHERE ${executionInputs.taskId} = ${taskId}) + ${position + 1}`
}

export function turnsTakenBy(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly attemptId: string
  readonly returning: boolean
}) {
  return input.database.db
    .select({ kind: executionInputs.kind, ref: executionInputs.ref })
    .from(executionInputs)
    .where(
      and(
        eq(executionInputs.attemptId, input.attemptId),
        eq(executionInputs.state, "consumed"),
        inArray(executionInputs.kind, READ_AS_TURNS),
        input.returning
          ? or(
              isNull(executionInputs.meantFor),
              ne(executionInputs.meantFor, input.attemptId),
            )
          : undefined,
      ),
    )
    .orderBy(asc(executionInputs.acceptOrder))
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap(({ kind, ref }) =>
          kind === "turn" || kind === "answer" ? [{ kind, ref }] : [],
        ),
      ),
    )
}

export function recordConsumedInputs(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly attemptId: string
  readonly inputs: ReadonlyArray<ConsumedInput>
  readonly consumedAt: string
  readonly takenAt?: (taken: ConsumedInput) => string | undefined
}) {
  return input.inputs.length === 0
    ? Effect.void
    : input.database.db
        .insert(executionInputs)
        .values(
          input.inputs.map((taken, position) => ({
            taskId: input.taskId,
            kind: taken.kind,
            ref: taken.ref,
            acceptOrder: acceptOrderAfter(input.taskId, position),
            state: "consumed" as const,
            attemptId: input.attemptId,
            meantFor: null,
            consumedAt: input.takenAt?.(taken) ?? input.consumedAt,
          })),
        )
        .onConflictDoUpdate({
          target: [
            executionInputs.taskId,
            executionInputs.kind,
            executionInputs.ref,
          ],
          set: {
            state: "consumed",
            attemptId: input.attemptId,
            consumedAt: sql`excluded.consumed_at`,
          },
          setWhere: eq(executionInputs.state, "queued"),
        })
        .run()
        .pipe(Effect.asVoid)
}

function insertInputs(input: {
  readonly taskId: string
  readonly inputs: ReadonlyArray<ConsumedInput>
  readonly state: InputState
  readonly attemptId: string | null
  readonly meantFor: string | null
  readonly consumedAt: string | null
}) {
  return Effect.gen(function* () {
    if (input.inputs.length === 0) return 0
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .insert(executionInputs)
      .values(
        input.inputs.map((entry, position) => ({
          taskId: input.taskId,
          kind: entry.kind,
          ref: entry.ref,
          acceptOrder: acceptOrderAfter(input.taskId, position),
          state: input.state,
          attemptId: input.attemptId,
          meantFor: input.meantFor,
          consumedAt: input.consumedAt,
        })),
      )
      .onConflictDoNothing()
      .returning({ ref: executionInputs.ref })
      .all()
    return rows.length
  })
}

function without(
  inputs: ReadonlyArray<ConsumedInput>,
  taken: ReadonlyArray<ConsumedInput>,
) {
  return inputs.filter(
    (input) =>
      !taken.some((each) => each.kind === input.kind && each.ref === input.ref),
  )
}

export function queueInput(input: {
  readonly taskId: string
  readonly input: ConsumedInput
  readonly meantFor: string | null
}) {
  return insertInputs({
    taskId: input.taskId,
    inputs: [input.input],
    state: "queued",
    attemptId: null,
    meantFor: input.meantFor,
    consumedAt: null,
  }).pipe(
    Effect.asVoid,
    Effect.mapError(storeFailure("The input row could not be queued.")),
  )
}

const unreadInputs = tableReadFamily<boolean>(256)
const queuedInputEntries = tableReadFamily<ReadonlyArray<ConsumedInput>>(256)

export function nextAttemptQueued(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, taskId),
          eq(executionInputs.state, "queued"),
          isNull(executionInputs.meantFor),
        ),
      )
      .limit(1)
      .get()
      .pipe(Effect.mapError(storeFailure("The queued inputs read failed.")))
    return row !== undefined
  })
}

export function queuedInputsOf(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* queuedInputEntries(database).read(
      taskId,
      "",
      database.db
        .select({ kind: executionInputs.kind, ref: executionInputs.ref })
        .from(executionInputs)
        .where(
          and(
            eq(executionInputs.taskId, taskId),
            eq(executionInputs.state, "queued"),
          ),
        )
        .all()
        .pipe(Effect.mapError(storeFailure("The queued inputs read failed."))),
    )
  })
}

export function hasUnreadInputs(
  taskId: string,
  kinds: ReadonlyArray<"turn" | "event"> = ["turn", "event"],
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* unreadInputs(database).read(
      `${taskId}\u0000${kinds.join(",")}`,
      "",
      database.db
        .select({ ref: executionInputs.ref })
        .from(executionInputs)
        .where(
          and(
            eq(executionInputs.taskId, taskId),
            inArray(executionInputs.kind, [...kinds]),
            eq(executionInputs.state, "queued"),
          ),
        )
        .limit(1)
        .get()
        .pipe(
          Effect.map((row) => row !== undefined),
          Effect.mapError(storeFailure("The queued input read failed.")),
        ),
    )
  })
}

export function turnsFor(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({ ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, input.taskId),
          eq(executionInputs.kind, "turn"),
          or(
            eq(executionInputs.state, "queued"),
            eq(executionInputs.attemptId, input.attemptId),
          ),
        ),
      )
      .all()
      .pipe(Effect.mapError(storeFailure("The Attempt's turns read failed.")))
    return rows.map((row) => row.ref)
  })
}

export function consumeInputs(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly named: ReadonlyArray<ConsumedInput>
  readonly folded: ReadonlyArray<ConsumedInput>
  readonly everyQueued: boolean
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const consumedAt = yield* nowIso
    const told = [...input.named, ...input.folded]
    const queued: ReadonlyArray<ConsumedInput> =
      !input.everyQueued && told.length === 0
        ? []
        : yield* database.db
            .update(executionInputs)
            .set({ state: "consumed", attemptId: input.attemptId, consumedAt })
            .where(
              and(
                input.everyQueued
                  ? and(
                      eq(executionInputs.taskId, input.taskId),
                      or(
                        ne(executionInputs.kind, "event"),
                        ...(told.length === 0
                          ? []
                          : [named(input.taskId, told)]),
                        ...(told.some((entry) => entry.kind === "event")
                          ? []
                          : [
                              eq(
                                executionInputs.ref,
                                oldestQueuedEvent(database, input.taskId),
                              ),
                            ]),
                      ),
                    )
                  : named(input.taskId, told),
                eq(executionInputs.state, "queued"),
              ),
            )
            .returning({ kind: executionInputs.kind, ref: executionInputs.ref })
            .all()
    const unqueued = without(input.named, queued)
    const consumed = {
      taskId: input.taskId,
      state: "consumed" as const,
      attemptId: input.attemptId,
      meantFor: null,
      consumedAt,
    }
    if (
      (yield* insertInputs({ ...consumed, inputs: unqueued })) !==
      unqueued.length
    )
      return null
    yield* insertInputs({
      ...consumed,
      inputs: without(input.folded, [...queued, ...input.named]),
    })
    const taken: ReadonlyArray<ConsumedInput> = [
      ...input.named,
      ...without(queued, input.named),
    ]
    if ([...taken, ...input.folded].some((entry) => entry.kind === "turn"))
      yield* wakeComputerWorkReports(database)
    return taken
  }).pipe(
    Effect.mapError(storeFailure("The consumed inputs could not be written.")),
  )
}

export function consumeHanded(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly inputs: ReadonlyArray<ConsumedInput>
}) {
  return Effect.gen(function* () {
    if (input.inputs.length === 0) return
    const database = yield* SqliteGatewayDatabase
    const taken = {
      state: "consumed" as const,
      attemptId: input.attemptId,
      consumedAt: yield* nowIso,
    }
    const queued: ReadonlyArray<ConsumedInput> = yield* database.db
      .update(executionInputs)
      .set({ ...taken, meantFor: null })
      .where(
        and(
          named(input.taskId, input.inputs),
          eq(executionInputs.state, "queued"),
        ),
      )
      .returning({ kind: executionInputs.kind, ref: executionInputs.ref })
      .all()
    yield* insertInputs({
      taskId: input.taskId,
      inputs: without(input.inputs, queued),
      ...taken,
      meantFor: null,
    })
    if (input.inputs.some((entry) => entry.kind === "turn")) {
      yield* announceTaskCommit(database, input.taskId)
      yield* wakeComputerWorkReports(database)
    }
  }).pipe(
    Effect.mapError(
      storeFailure("The inputs the live Attempt took were not recorded."),
    ),
  )
}

export function queuedSteersOf(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({ taskId: executionInputs.taskId, ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.meantFor, attemptId),
          eq(executionInputs.state, "queued"),
          eq(executionInputs.kind, "turn"),
        ),
      )
      .orderBy(asc(executionInputs.acceptOrder))
      .all()
      .pipe(Effect.mapError(storeFailure("The queued steers read failed.")))
    return rows
  })
}

// A trigger can be queued without an Attempt. The local queue is not a
// delivery receipt once its signed firing has been set aside.
// The caller first resolves the effective Task stream. Missing referenced
// values defer that refold through intake. Keep a queued input if an effective
// firing still lacks its key here; its absence cannot prove this input lost.
// Source handoff uses the signed record separately from this local queue.
export function dropSetAsideQueuedEvents(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly triggerVersions: ReadonlyArray<string>
}) {
  const versions = sql.join(
    input.triggerVersions.map((version) => sql`${version}`),
    sql`,`,
  )
  return input.database.db
    .run(sql`
    with firings as (
      select r.state,
        coalesce(json_extract(r.record_json,'$.body.value.value.trigger'),json_extract(c.value_json,'$.trigger')) || ':' ||
          coalesce(json_extract(r.record_json,'$.body.value.value.eventKey'),json_extract(c.value_json,'$.eventKey')) as ref,
        coalesce(json_extract(r.record_json,'$.body.value.value.outcome'),json_extract(c.value_json,'$.outcome')) as outcome
      from ${outerRecords} r left join ${outerJournalContent} c on c.digest=r.value_ref
      where r.record_ref=${input.taskId} and r.stream='task' and r.record_family='conversation'
        and r.record_schema_version in (${versions})
    )
    delete from ${executionInputs}
    where task_id=${input.taskId} and kind='event' and state='queued'
      and ref in (select ref from firings where state='set_aside' and outcome='fired')
      and not exists (select 1 from firings f where f.state<>'set_aside'
        and (f.ref is null or (f.ref=${executionInputs.ref} and f.outcome='fired')))`)
    .pipe(
      Effect.asVoid,
      Effect.mapError(
        storeFailure(
          "The Task's set-aside trigger inputs could not be removed.",
        ),
      ),
    )
}

export function dropSetAsideAttempts(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly standing: ReadonlyArray<string>
  readonly attemptVersions: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const { db } = input.database
    const setAside = yield* db.all<{
      attemptId: string
      version: string
      lostEnd: number
    }>(sql`
      select distinct coalesce(json_extract(r.record_json,'$.body.value.value.attemptId'),json_extract(c.value_json,'$.attemptId')) as attemptId,
        r.record_schema_version as version,
        (r.set_aside_reason='claim_not_current' and
          r.author_computer_id=a.computer_id and
          coalesce(json_extract(r.record_json,'$.body.value.value.outcome'),json_extract(c.value_json,'$.outcome')) is not null) as lostEnd
      from ${outerRecords} r left join ${outerJournalContent} c on c.digest=r.value_ref
      left join ${executionAttempts} a on a.task_id=r.record_ref and a.attempt_id=coalesce(json_extract(r.record_json,'$.body.value.value.attemptId'),json_extract(c.value_json,'$.attemptId'))
      where r.record_ref=${input.taskId} and r.stream='task' and r.record_family='conversation' and r.state='set_aside'
        and coalesce(json_extract(r.record_json,'$.body.value.value.attemptId'),json_extract(c.value_json,'$.attemptId')) is not null`)
    const setAsideIds = new Set(setAside.map((row) => row.attemptId))
    const rows = yield* db
      .select({
        attemptId: executionAttempts.attemptId,
        number: executionAttempts.number,
        outcome: executionAttempts.outcome,
      })
      .from(executionAttempts)
      .where(eq(executionAttempts.taskId, input.taskId))
      .orderBy(asc(executionAttempts.number))
      .all()
    const standing = new Set(input.standing)
    const gone = rows
      .filter(
        (row) => setAsideIds.has(row.attemptId) && !standing.has(row.attemptId),
      )
      .map((row) => row.attemptId)
    const returned =
      gone.length === 0
        ? []
        : yield* db
            .select({ ref: executionInputs.ref })
            .from(executionInputs)
            .where(
              and(
                eq(executionInputs.taskId, input.taskId),
                inArray(executionInputs.attemptId, gone),
                eq(executionInputs.kind, "turn"),
                eq(executionInputs.state, "consumed"),
              ),
            )
            .all()
    if (gone.length > 0) {
      // Accepted Journal entries restore their own inputs during the fold.
      // Requeuing the losing Attempt's private inputs here would run it again.
      yield* db
        .delete(executionInputs)
        .where(
          and(
            eq(executionInputs.taskId, input.taskId),
            inArray(executionInputs.attemptId, gone),
          ),
        )
        .run()
      yield* forgetProgramReplays(input.database, gone)
      const retiredAt = yield* nowIso
      for (const attemptId of gone)
        yield* retireCopies({
          where: { kind: "attempt", attemptId },
          at: retiredAt,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, input.database))
      yield* db
        .delete(executionTurnEndRequests)
        .where(inArray(executionTurnEndRequests.attemptId, gone))
        .run()
      yield* db
        .delete(executionStoredValues)
        .where(inArray(executionStoredValues.attemptId, gone))
        .run()
      yield* db
        .update(executionInputs)
        .set({ meantFor: null })
        .where(
          and(
            eq(executionInputs.taskId, input.taskId),
            inArray(executionInputs.meantFor, gone),
          ),
        )
        .run()
      yield* db
        .update(executionInstances)
        .set({ liveAttemptId: null })
        .where(inArray(executionInstances.liveAttemptId, gone))
        .run()
      yield* db
        .delete(executionGrants)
        .where(inArray(executionGrants.attemptId, gone))
        .run()
      const held = heldGrantsOf(input.database)
      const activeTx = yield* SqliteTransactionContext
      const txGrants =
        Option.isSome(activeTx) && activeTx.value.database === input.database.db
          ? grantsInTransaction.get(activeTx.value)
          : undefined
      for (const attemptId of gone) {
        held.delete(attemptId)
        txGrants?.delete(attemptId)
      }
      if (
        Option.isSome(activeTx) &&
        activeTx.value.database === input.database.db
      ) {
        const dropped = [...gone]
        yield* afterSqliteTransactionCommit(
          Effect.sync(() => {
            const current = heldGrantsOf(input.database)
            for (const attemptId of dropped) current.delete(attemptId)
          }),
          input.database,
          `execution-grants-dropped:${input.taskId}:${dropped.join(",")}`,
        )
      }
      yield* db
        .delete(executionAttempts)
        .where(inArray(executionAttempts.attemptId, gone))
        .run()
    }
    const kept = rows.filter((row) => !gone.includes(row.attemptId))
    const rank = (attemptId: string) => {
      const at = input.standing.indexOf(attemptId)
      return at === -1 ? input.standing.length : at
    }
    const ordered = kept.toSorted(
      (left, right) =>
        rank(left.attemptId) - rank(right.attemptId) ||
        left.number - right.number,
    )
    if (ordered.some((row, at) => row.number !== at + 1)) {
      for (const [at, row] of ordered.entries())
        yield* db
          .update(executionAttempts)
          .set({ number: -(at + 1) })
          .where(eq(executionAttempts.attemptId, row.attemptId))
          .run()
      yield* db
        .update(executionAttempts)
        .set({ number: sql`-${executionAttempts.number}` })
        .where(
          and(
            eq(executionAttempts.taskId, input.taskId),
            lt(executionAttempts.number, 0),
          ),
        )
        .run()
    }
    if (gone.length > 0) yield* taskRowsChanged(input.database, [input.taskId])
    const live = rows
      .filter(
        (row) =>
          row.outcome === null &&
          setAsideIds.has(row.attemptId) &&
          !input.standing.includes(row.attemptId),
      )
      .map((row) => row.attemptId)
    return {
      dropped: gone,
      turns: returned.map((row) => row.ref),
      live,
      affected: setAsideIds,
      rejectedEnds: new Set(
        setAside
          .filter(
            (row) => row.lostEnd && input.attemptVersions.includes(row.version),
          )
          .map((row) => row.attemptId),
      ),
    }
  }).pipe(
    Effect.mapError(
      storeFailure(
        "The Attempts the lead set aside could not be taken out of this computer's execution rows.",
      ),
    ),
  )
}

export function returnUnplacedResults(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionInputs)
      .set({ state: "queued", attemptId: null, consumedAt: null })
      .where(
        and(
          eq(executionInputs.taskId, input.taskId),
          eq(executionInputs.attemptId, input.attemptId),
          eq(executionInputs.kind, "result"),
          eq(executionInputs.state, "consumed"),
        ),
      )
      .run()
  }).pipe(
    Effect.mapError(
      storeFailure(
        "The results an Attempt took before it could be placed stayed with it.",
      ),
    ),
  )
}

export function returnStartInputs(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionInputs)
      .set({
        state: sql<InputState>`case when (${database.db
          .select({
            closed: sql<number>`${taskRows.status} in ('succeeded', 'failed', 'canceled')`,
          })
          .from(taskRows)
          .where(eq(taskRows.taskId, executionInputs.taskId))
          .limit(1)}) then 'withdrawn' else 'queued' end`,
        attemptId: null,
        consumedAt: null,
      })
      .where(
        and(
          eq(executionInputs.attemptId, attemptId),
          eq(executionInputs.meantFor, attemptId),
          eq(executionInputs.kind, "turn"),
          eq(executionInputs.state, "consumed"),
          inArray(
            executionInputs.attemptId,
            database.db
              .select({ attemptId: executionAttempts.attemptId })
              .from(executionAttempts)
              .where(eq(executionAttempts.outcome, "stopped")),
          ),
        ),
      )
      .run()
  }).pipe(
    Effect.mapError(
      storeFailure("The stopped turn's initial inputs stayed consumed."),
    ),
  )
}

export function takeQueuedSteers(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const attempt = yield* readAttempt(input.attemptId)
    if (Option.isNone(attempt) || attempt.value.outcome !== null)
      return yield* new ExecutionCoreStoreError({
        message: `Attempt ${input.attemptId} ended before its turn could take queued inputs.`,
      })
    const taken = yield* database.db
      .update(executionInputs)
      .set({
        state: "consumed",
        attemptId: input.attemptId,
        consumedAt: yield* nowIso,
      })
      .where(
        and(
          eq(executionInputs.taskId, input.taskId),
          eq(executionInputs.meantFor, input.attemptId),
          eq(executionInputs.state, "queued"),
        ),
      )
      .returning({ kind: executionInputs.kind, ref: executionInputs.ref })
      .all()
      .pipe(
        Effect.mapError(
          storeFailure(
            "The steers queued before the turn began were not taken.",
          ),
        ),
      )
    if (taken.some((entry) => entry.kind === "turn")) {
      yield* announceTaskCommit(database, input.taskId)
      yield* wakeComputerWorkReports(database)
    }
    return taken
  })
}

export function returnTurnsAReplyDidNotAnswer(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly answered: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionInputs)
      .set({
        state: "queued",
        attemptId: null,
        meantFor: null,
        consumedAt: null,
      })
      .where(
        and(
          eq(executionInputs.taskId, input.taskId),
          eq(executionInputs.attemptId, input.attemptId),
          eq(executionInputs.kind, "turn"),
          eq(executionInputs.state, "consumed"),
          input.answered.length === 0
            ? undefined
            : notInArray(executionInputs.ref, [...input.answered]),
        ),
      )
      .run()
    yield* announceTaskCommit(database, input.taskId)
  }).pipe(
    Effect.mapError(
      storeFailure(
        "The turns a handed-on reply did not answer stayed with its Attempt.",
      ),
    ),
  )
}

export function returnCutOffInputs(computerId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionInputs)
      .set({ state: "queued", attemptId: null, consumedAt: null })
      .where(
        and(
          eq(executionInputs.attemptId, executionInputs.meantFor),
          inArray(
            executionInputs.attemptId,
            database.db
              .select({ attemptId: executionAttempts.attemptId })
              .from(executionAttempts)
              .where(
                and(
                  eq(executionAttempts.computerId, computerId),
                  isNull(executionAttempts.outcome),
                  or(
                    isNotNull(executionAttempts.resumedAt),
                    notExists(
                      database.db
                        .select({ instanceId: executionInstances.instanceId })
                        .from(executionInstances)
                        .where(
                          eq(
                            executionInstances.liveAttemptId,
                            executionAttempts.attemptId,
                          ),
                        ),
                    ),
                  ),
                ),
              ),
          ),
        ),
      )
      .run()
  }).pipe(
    Effect.mapError(
      storeFailure(
        "The inputs handed to Attempts that were cut off could not be returned.",
      ),
    ),
  )
}

export function withdrawQueued(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionInputs)
      .set({ state: "withdrawn" })
      .where(
        and(
          eq(executionInputs.taskId, taskId),
          eq(executionInputs.state, "queued"),
        ),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The closed Task's queued turns stayed queued."),
        ),
      )
  })
}

export function insertGrant(input: {
  readonly attemptId: string
  readonly grant: GrantPlan
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row: GrantRow = {
      ...input.grant,
      attemptId: input.attemptId,
      issuedAt: input.at,
    }
    yield* database.db
      .insert(executionGrants)
      .values({
        grantId: input.grant.grantId,
        attemptId: input.attemptId,
        ...(yield* grantColumns(input.grant)),
        issuedAt: input.at,
      })
      .run()
    yield* grantHeld(database, input.attemptId)
    return row
  }).pipe(Effect.mapError(storeFailure("The grant row could not be written.")))
}

const GRANTS_KEPT = 4096

const heldGrants = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Set<string>
>()
const grantsInTransaction = new WeakMap<SqliteTransactionState, Set<string>>()

function heldGrantsOf(database: SqliteGatewayDatabaseService) {
  const known = heldGrants.get(database.db)
  if (known !== undefined) return known
  const made = new Set<string>()
  heldGrants.set(database.db, made)
  return made
}

function keepHeldGrant(
  database: SqliteGatewayDatabaseService,
  attemptId: string,
) {
  const held = heldGrantsOf(database)
  held.delete(attemptId)
  held.add(attemptId)
  if (held.size > GRANTS_KEPT) {
    const oldest = held.values().next()
    if (oldest.done !== true) held.delete(oldest.value)
  }
}

function grantHeld(database: SqliteGatewayDatabaseService, attemptId: string) {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    if (
      Option.isNone(active) ||
      active.value.database !== database.db ||
      active.value.readOnly === true
    ) {
      keepHeldGrant(database, attemptId)
      return
    }
    const local = grantsInTransaction.get(active.value) ?? new Set<string>()
    grantsInTransaction.set(active.value, local)
    local.add(attemptId)
    yield* afterSqliteTransactionCommit(
      Effect.sync(() => keepHeldGrant(database, attemptId)),
      database,
      `execution-grant-held:${attemptId}`,
    )
  })
}

export function attemptRanHere(
  database: SqliteGatewayDatabaseService,
  attemptId: string,
) {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    const writing =
      Option.isSome(active) &&
      active.value.database === database.db &&
      active.value.readOnly !== true
        ? active.value
        : undefined
    if (
      heldGrantsOf(database).has(attemptId) ||
      (writing !== undefined &&
        grantsInTransaction.get(writing)?.has(attemptId) === true)
    )
      return true
    const row = yield* database.db
      .select({ attemptId: executionGrants.attemptId })
      .from(executionGrants)
      .where(eq(executionGrants.attemptId, attemptId))
      .get()
    if (row === undefined) return false
    yield* grantHeld(database, attemptId)
    return true
  })
}

export function endAttempt(input: {
  readonly attemptId: string
  readonly taskId?: string
  readonly outcome: AttemptOutcome
  readonly at: string
  readonly resultRef: string | null
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const before =
      input.taskId === undefined
        ? undefined
        : yield* keptTaskRowNow(database, input.taskId)
    const written = yield* database.db
      .update(executionAttempts)
      .set({
        outcome: input.outcome,
        endedAt: input.at,
        resultRef: input.resultRef,
      })
      .where(
        and(
          eq(executionAttempts.attemptId, input.attemptId),
          input.taskId === undefined
            ? undefined
            : eq(executionAttempts.taskId, input.taskId),
          isNull(executionAttempts.outcome),
        ),
      )
      .returning()
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("The Attempt's outcome could not be written."),
        ),
      )
    yield* before === undefined || input.taskId === undefined
      ? taskRowsChanged(
          database,
          written.map((row) => row.taskId),
        )
      : attemptRowsWritten(database, before, input.taskId, written)
    const rows: ReadonlyArray<AttemptRow> = written
    const ended = Option.fromNullishOr(rows[0])
    if (
      Option.isSome(ended) &&
      (yield* liveCopiesOf(ended.value.taskId)).some(
        (copy) => copy.attemptId === input.attemptId,
      )
    )
      yield* retireCopies({
        where: { kind: "attempt", attemptId: input.attemptId },
        at: input.at,
      })
    if (input.outcome !== "crashed")
      yield* forgetProgramReplays(
        database,
        written.map((row) => row.attemptId),
      ).pipe(
        Effect.mapError(
          storeFailure(
            "The ended Attempt's program record could not be removed.",
          ),
        ),
      )
    return ended
  })
}

export function recordAttemptSession(input: {
  readonly attemptId: string
  readonly harnessSession: HarnessSessionOrigin
  readonly placeSessionOpened: boolean
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionAttempts)
      .set({
        harnessSession: input.harnessSession,
        placeSessionOpened: input.placeSessionOpened,
      })
      .where(
        and(
          eq(executionAttempts.attemptId, input.attemptId),
          isNull(executionAttempts.outcome),
        ),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure(
            "How the Attempt's sessions were found could not be recorded.",
          ),
        ),
      )
  })
}

export function recordAttemptWaited(input: {
  readonly attemptId: string
  readonly waitedFor: WaitingReason
  readonly waitedUntil: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionAttempts)
      .set({ waitedFor: input.waitedFor, waitedUntil: input.waitedUntil })
      .where(
        and(
          eq(executionAttempts.attemptId, input.attemptId),
          isNull(executionAttempts.outcome),
        ),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The wait before the Attempt could not be recorded."),
        ),
      )
  })
}

export function recordAttemptSelection(input: {
  readonly attemptId: string
  readonly plan: PlannedAttempt
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .update(executionAttempts)
      .set({
        executorId: input.plan.executorId,
        modelId: input.plan.modelId,
        effort: input.plan.effort,
        speed: input.plan.speed,
        promptRef: input.plan.promptRef,
      })
      .where(
        and(
          eq(executionAttempts.attemptId, input.attemptId),
          isNull(executionAttempts.outcome),
        ),
      )
      .returning({ attemptId: executionAttempts.attemptId })
      .all()
    if (rows.length === 0) return false
    yield* database.db
      .update(executionGrants)
      .set({ modelRoute: input.plan.grant.modelRoute })
      .where(eq(executionGrants.attemptId, input.attemptId))
      .run()
    return true
  }).pipe(
    Effect.mapError(
      storeFailure(
        "The selection its first start resolved could not be recorded on the Attempt.",
      ),
    ),
  )
}

export function recordAttemptPlan(input: {
  readonly attemptId: string
  readonly plan: PlannedAttempt
  readonly place?: {
    readonly placeId: string
    readonly computerId: string
  }
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .update(executionAttempts)
      .set({
        ...input.place,
        executorId: input.plan.executorId,
        modelId: input.plan.modelId,
        effort: input.plan.effort,
        speed: input.plan.speed,
        account: input.plan.account,
        promptRef: input.plan.promptRef,
      })
      .where(
        and(
          eq(executionAttempts.attemptId, input.attemptId),
          isNull(executionAttempts.outcome),
        ),
      )
      .returning({ attemptId: executionAttempts.attemptId })
      .all()
    if (rows.length === 0) return false
    yield* database.db
      .update(executionGrants)
      .set(yield* grantColumns(input.plan.grant))
      .where(eq(executionGrants.attemptId, input.attemptId))
      .run()
    return true
  }).pipe(
    Effect.mapError(
      storeFailure(
        "The plan its run made could not be recorded on the Attempt.",
      ),
    ),
  )
}

export function markResumed(attemptId: string, at: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .update(executionAttempts)
      .set({ resumedAt: at })
      .where(
        and(
          eq(executionAttempts.attemptId, attemptId),
          isNull(executionAttempts.outcome),
          isNull(executionAttempts.resumedAt),
        ),
      )
      .returning({ attemptId: executionAttempts.attemptId })
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("The Attempt could not be marked as resumed."),
        ),
      )
    return rows.length === 1
  })
}

export function releasePickUpsOfStoppedInstances() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionAttempts)
      .set({ resumedAt: null })
      .where(
        and(
          isNull(executionAttempts.outcome),
          isNotNull(executionAttempts.resumedAt),
          inArray(
            executionAttempts.attemptId,
            database.db
              .select({ attemptId: executionInstances.liveAttemptId })
              .from(executionInstances)
              .where(isNotNull(executionInstances.liveAttemptId)),
          ),
        ),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure(
            "The Attempts this computer stopped could not be marked as stopped on purpose.",
          ),
        ),
      )
  })
}

export function clearInstanceAttempt(attemptId: string, at: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionInstances)
      .set({ liveAttemptId: null, lastUsedAt: at })
      .where(eq(executionInstances.liveAttemptId, attemptId))
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The instance row could not let go of its Attempt."),
        ),
      )
  })
}

function grantColumns(grant: GrantPlan) {
  return Effect.gen(function* () {
    return {
      toolsJson: yield* Schema.encodeEffect(GrantToolsJson)(grant.tools),
      foldersJson: yield* Schema.encodeEffect(GrantFoldersJson)(grant.folders),
      modelRoute: grant.modelRoute,
      budgetsJson: yield* Schema.encodeEffect(GrantBudgetsJson)(grant.budgets),
      authorityRefsJson: yield* Schema.encodeEffect(GrantAuthorityRefsJson)(
        grant.authorityRefs,
      ),
    }
  })
}

export function holdInstance(input: {
  readonly instance: InstanceLease
  readonly attemptId: string
  readonly at: string
  readonly place?: {
    readonly computerId: string
    readonly plan: PlannedAttempt | null
  }
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const processesJson = yield* encodeProcesses(input.instance.processes)
    return yield* withSqliteTransaction(
      Effect.gen(function* () {
        const place = input.place
        const at =
          place === undefined
            ? undefined
            : {
                placeId: input.instance.placeId,
                computerId: place.computerId,
              }
        const live =
          place === undefined || at === undefined
            ? yield* database.db
                .select({ outcome: executionAttempts.outcome })
                .from(executionAttempts)
                .where(eq(executionAttempts.attemptId, input.attemptId))
                .get()
                .pipe(
                  Effect.map(
                    (attempt) =>
                      attempt !== undefined && attempt.outcome === null,
                  ),
                )
            : place.plan === null
              ? yield* placeAttemptRow({ attemptId: input.attemptId, ...at })
              : yield* recordAttemptPlan({
                  attemptId: input.attemptId,
                  plan: place.plan,
                  place: at,
                })
        const row = {
          harness: input.instance.harness,
          configurationDigest: input.instance.configurationDigest,
          keptForTaskId: input.instance.keptForTaskId,
          pool: input.instance.pool,
          processesJson,
          liveAttemptId: live ? input.attemptId : null,
          lastUsedAt: input.at,
        }
        yield* database.db
          .insert(executionInstances)
          .values({ instanceId: input.instance.instanceId, ...row })
          .onConflictDoUpdate({
            target: executionInstances.instanceId,
            set: row,
          })
          .run()
        return live
      }),
      database,
    )
  }).pipe(
    Effect.mapError(
      storeFailure("The instance row could not record its live Attempt."),
    ),
  )
}

export function noteInstanceProcesses(
  instanceId: string,
  processes: ReadonlyArray<InstanceProcess>,
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(executionInstances)
      .set({ processesJson: yield* encodeProcesses(processes) })
      .where(eq(executionInstances.instanceId, instanceId))
      .run()
  }).pipe(
    Effect.mapError(
      storeFailure("The instance row could not record its processes."),
    ),
  )
}

export function dropInstance(instanceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(executionInstances)
      .where(eq(executionInstances.instanceId, instanceId))
      .run()
      .pipe(
        Effect.mapError(storeFailure("The instance row could not be dropped.")),
      )
  })
}

export function dropIdleInstance(instanceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(executionInstances)
      .where(
        and(
          eq(executionInstances.instanceId, instanceId),
          isNull(executionInstances.liveAttemptId),
        ),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The idle instance row could not be dropped."),
        ),
      )
  })
}

export function readInstances(input: { readonly live: boolean }) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(executionInstances)
      .where(
        input.live
          ? isNotNull(executionInstances.liveAttemptId)
          : isNull(executionInstances.liveAttemptId),
      )
      .all()
      .pipe(Effect.mapError(storeFailure("The instance rows read failed.")))
    const instances: Array<InstanceRow> = []
    for (const row of rows)
      instances.push({
        instanceId: row.instanceId,
        harness: row.harness,
        configurationDigest: row.configurationDigest,
        keptForTaskId: row.keptForTaskId,
        pool: row.pool,
        processes: yield* decodeProcesses(row.processesJson).pipe(
          Effect.mapError(
            storeFailure("The instance row's processes are not exact."),
          ),
        ),
        liveAttemptId: row.liveAttemptId,
        lastUsedAt: row.lastUsedAt,
      })
    return instances
  })
}

export function liveAttemptsRecordedFor(computerId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows: ReadonlyArray<AttemptRow> = yield* database.db
      .select()
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.computerId, computerId),
          isNull(executionAttempts.outcome),
        ),
      )
      .orderBy(asc(executionAttempts.startedAt))
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("This computer's live Attempt rows read failed."),
        ),
      )
    return rows
  })
}

export function endAttemptsLeftOpenOnCanceledTasks(
  database: SqliteGatewayDatabaseService,
  taskIds?: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    if (taskIds !== undefined && taskIds.length === 0) return []
    const canceledTask = database.db
      .select({ taskId: taskRows.taskId })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.taskId, executionAttempts.taskId),
          sql`json_extract(${taskRows.settlementJson}, '$.lifecycle') = 'terminal'`,
          sql`json_extract(${taskRows.settlementJson}, '$.terminalOutcome.kind') = 'canceled'`,
        ),
      )
    const grantedHere = database.db
      .select({ attemptId: executionGrants.attemptId })
      .from(executionGrants)
      .where(eq(executionGrants.attemptId, executionAttempts.attemptId))
    const ended = yield* database.db
      .update(executionAttempts)
      .set({
        outcome: "canceled",
        endedAt: sql`coalesce(${executionAttempts.endedAt}, (SELECT json_extract(${taskRows.settlementJson}, '$.recordedAt') FROM ${taskRows} WHERE ${taskRows.taskId} = ${executionAttempts.taskId}))`,
      })
      .where(
        and(
          isNull(executionAttempts.outcome),
          exists(canceledTask),
          notExists(grantedHere),
          taskIds === undefined
            ? undefined
            : inArray(executionAttempts.taskId, [...taskIds]),
        ),
      )
      .returning({
        attemptId: executionAttempts.attemptId,
        taskId: executionAttempts.taskId,
      })
      .all()
      .pipe(
        Effect.mapError(
          storeFailure(
            "The Attempts of canceled Tasks that ran elsewhere could not be ended here.",
          ),
        ),
      )
    const endedTaskIds = [...new Set(ended.map((row) => row.taskId))]
    if (endedTaskIds.length === 0) return ended
    yield* taskRowsChanged(database, endedTaskIds)
    for (const taskId of endedTaskIds)
      yield* announceTaskCommit(database, taskId)
    return ended
  })
}

export function readsRunning(taskId: string) {
  return Effect.gen(function* () {
    const held = yield* cachedTaskRow(yield* SqliteGatewayDatabase, taskId)
    return held?.row.status === "running"
  }).pipe(
    Effect.mapError(storeFailure(`Task ${taskId}'s status could not be read.`)),
  )
}

export function stoppedLatestAttemptsFor(computerId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const later = alias(executionAttempts, "later_attempts")
    const rows: ReadonlyArray<AttemptRow> = yield* database.db
      .select()
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.computerId, computerId),
          eq(executionAttempts.outcome, "stopped"),
          notExists(
            database.db
              .select({ attemptId: later.attemptId })
              .from(later)
              .where(
                and(
                  eq(later.taskId, executionAttempts.taskId),
                  gt(later.number, executionAttempts.number),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(executionAttempts.endedAt))
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("This computer's stopped Attempt rows read failed."),
        ),
      )
    return rows
  })
}

export function crashedLatestAttemptsFor(computerId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const later = alias(executionAttempts, "later_attempts")
    const rows: ReadonlyArray<AttemptRow> = yield* database.db
      .select()
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.computerId, computerId),
          eq(executionAttempts.outcome, "crashed"),
          notExists(
            database.db
              .select({ attemptId: later.attemptId })
              .from(later)
              .where(
                and(
                  eq(later.taskId, executionAttempts.taskId),
                  gt(later.number, executionAttempts.number),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(executionAttempts.endedAt))
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("This computer's crashed Attempt rows read failed."),
        ),
      )
    return rows
  })
}

function placeAttemptRow(input: {
  readonly attemptId: string
  readonly placeId: string
  readonly computerId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .update(executionAttempts)
      .set({
        placeId: input.placeId,
        computerId: input.computerId,
      })
      .where(
        and(
          eq(executionAttempts.attemptId, input.attemptId),
          isNull(executionAttempts.outcome),
        ),
      )
      .returning({ attemptId: executionAttempts.attemptId })
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("The Attempt's place could not be recorded."),
        ),
      )
    return rows.length > 0
  })
}
