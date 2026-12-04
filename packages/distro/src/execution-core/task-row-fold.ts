import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm"
import { Effect, Schema, Struct } from "effect"
import {
  ATTEMPT_OUTCOMES,
  executionAttempts,
} from "#outer/execution-core/schema"
import {
  attemptRanHere,
  recordConsumedInputs,
} from "#outer/execution-core/rows"
import { attemptsLeftWithoutOutcome } from "#outer/execution-core/run"
import {
  taskRows,
  TaskReleaseSchema,
} from "#outer/execution-core/task-row-schema"
import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import {
  RecordedTaskAttemptRefSchema,
  type TaskAttemptExecutor,
  type TaskAttemptRef,
} from "@outer/gate/contracts/task"
import {
  ATTEMPT_VIEW_TEXTS,
  attemptViewOf,
} from "#outer/task/persistence/task-attempts"
import {
  decodeJournalObject,
  encodeJournalObject,
  journalTextPlace,
  storeJournalTexts,
} from "#outer/journal/texts"
import type { HeldAttemptRow } from "#outer/task/persistence/task-row-generations"
import {
  attemptRowsWritten,
  heldAttemptColumns,
  keptTaskRowNow,
} from "#outer/task/persistence/task-row-cache"
import {
  journalPersistence,
  journalRefusal,
  type JournalEntry,
  type JournalPersistenceError,
  type JournalRefusal,
} from "#outer/journal/entry"
import { TASK_ADMITTED } from "#outer/task/persistence/task-admission-author"
import { seenTurnAt } from "#outer/fleet/seen-turns"

const TASK_ATTEMPTED = "task.attempted"
const TASK_REQUEST_APPLIED = "task.request.applied"
const releaseKinds = new Set(["task.settled", "task.revised"])

type RowFoldError = JournalRefusal | JournalPersistenceError

export type TaskRowRelease = Partial<
  Pick<
    typeof taskRows.$inferSelect,
    | "author"
    | "resultRef"
    | "resultRecordedAt"
    | "resultOutcome"
    | "awaitingApplication"
  >
>

const decodeReleaseValue = Schema.decodeUnknownEffect(TaskReleaseSchema)
const decodeAttemptedValue = Schema.decodeUnknownEffect(
  Schema.Struct({
    attemptId: Schema.String,
    outcome: Schema.NullOr(Schema.Literals(ATTEMPT_OUTCOMES)),
  }),
)
const decodeAttemptContent = Schema.decodeUnknownEffect(
  RecordedTaskAttemptRefSchema.mapFields(
    Struct.pick([
      "attemptId",
      "taskId",
      "execution",
      "executor",
      "metrics",
      "place",
      "settlement",
      "dependencyResults",
      "turnsTaken",
    ]),
  ),
)

function inexactValue(entry: JournalEntry) {
  return (cause: unknown) =>
    journalRefusal(
      "invalid_entry",
      `A ${entry.kind} entry is not an exact current contract.`,
      cause,
    )
}

function admittingPerson(entry: JournalEntry) {
  return entry.author.kind === "person"
    ? entry.author.person.contextIdentityId
    : entry.author.for.kind === "context_identity"
      ? entry.author.for.contextIdentityId
      : null
}

export function releaseOfEntry(
  entry: JournalEntry,
): Effect.Effect<TaskRowRelease | null, JournalRefusal> {
  if (entry.group !== "conversation") return Effect.succeed(null)
  if (entry.kind === TASK_ADMITTED)
    return Effect.succeed({ author: admittingPerson(entry) })
  if (entry.kind === TASK_REQUEST_APPLIED)
    return Effect.succeed({ awaitingApplication: false })
  if (!releaseKinds.has(entry.kind)) return Effect.succeed(null)
  return decodeReleaseValue(entry.value).pipe(
    Effect.mapError(inexactValue(entry)),
  )
}

type FoldedAttempt =
  | { readonly kind: "kept" }
  | {
      readonly kind: "written"
      readonly attemptId: string
      readonly started: boolean
      readonly view: TaskAttemptRef | null
    }

function executorIdOf(
  attempt: { readonly executor: TaskAttemptExecutor } | undefined,
) {
  return attempt?.executor.kind === "agent" ? attempt.executor.harness : null
}

export function isAttemptEntry(entry: JournalEntry) {
  return entry.group === "conversation" && entry.kind === TASK_ATTEMPTED
}

function encodedView(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
  readonly content: FleetFactJsonValue
}) {
  const place = journalTextPlace(input.entry.scope, input.entry.subject)
  const encoded = encodeJournalObject(input.content, place, ATTEMPT_VIEW_TEXTS)
  return storeJournalTexts({
    database: input.database,
    place,
    texts: encoded.texts,
  }).pipe(
    Effect.as(encoded.json),
    Effect.mapError(
      journalPersistence("The Attempt view's texts could not be stored."),
    ),
  )
}

function isJsonObject(
  value: FleetFactJsonValue,
): value is Exclude<
  FleetFactJsonValue,
  ReadonlyArray<FleetFactJsonValue> | string | number | boolean | null
> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function foldAttemptProgress(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
  readonly value: {
    readonly attemptId: string
    readonly place: {
      readonly placeId: string
      readonly computerId: string | null
      readonly placeComputerId?: string
      readonly source: "chosen" | "default"
    } | null
  }
}): Effect.Effect<void, RowFoldError> {
  return Effect.gen(function* () {
    const { database, entry, value } = input
    const placed = value.place
    if (placed === null) return
    const row = yield* database.db
      .select({
        viewJson: executionAttempts.viewJson,
        outcome: executionAttempts.outcome,
      })
      .from(executionAttempts)
      .where(eq(executionAttempts.attemptId, value.attemptId))
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("The running Attempt's row is unreadable."),
        ),
      )
    if (row === undefined || row.outcome !== null || row.viewJson === null)
      return
    const shown = yield* decodeJournalObject(database, row.viewJson).pipe(
      Effect.mapError(
        journalPersistence("The running Attempt's view is unreadable."),
      ),
    )
    if (!isJsonObject(shown)) return
    const held = shown["place"]
    const heldPlace = shown["placeHost"]
    if (
      held !== undefined &&
      isJsonObject(held) &&
      held["placeId"] === placed.placeId &&
      (placed.computerId === null ||
        (held["host"] !== undefined &&
          isJsonObject(held["host"]) &&
          held["host"]["computerId"] === placed.computerId)) &&
      (placed.placeComputerId === undefined ||
        (heldPlace !== undefined &&
          isJsonObject(heldPlace) &&
          heldPlace["computerId"] === placed.placeComputerId))
    )
      return
    const { placeHost: _placeHost, ...unplaced } = shown
    const viewJson = yield* encodedView({
      database,
      entry,
      content: {
        ...unplaced,
        place: {
          placeId: placed.placeId,
          ...(placed.computerId === null
            ? {}
            : { host: { computerId: placed.computerId } }),
          source: placed.source,
        },
        ...(placed.placeComputerId === undefined
          ? {}
          : { placeHost: { computerId: placed.placeComputerId } }),
      },
    })
    const before = yield* keptTaskRowNow(database, entry.subject)
    yield* database.db
      .update(executionAttempts)
      .set({
        viewJson,
        placeId: placed.placeId,
        ...(placed.computerId === null
          ? {}
          : { computerId: placed.computerId }),
      })
      .where(
        and(
          eq(executionAttempts.attemptId, value.attemptId),
          isNull(executionAttempts.outcome),
        ),
      )
      .returning(heldAttemptColumns)
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("The running Attempt's place could not be kept."),
        ),
        Effect.flatMap((written) =>
          attemptRowsWritten(database, before, entry.subject, written),
        ),
      )
  })
}

function letGoAttemptsLeftHere(
  database: SqliteGatewayDatabaseService,
  entry: JournalEntry,
  attemptId: string,
) {
  return Effect.gen(function* () {
    const left = [...attemptsLeftWithoutOutcome]
    if (left.length === 0) return
    const before = yield* keptTaskRowNow(database, entry.subject)
    const written = yield* database.db
      .update(executionAttempts)
      .set({
        endedAt: sql`coalesce(${executionAttempts.endedAt}, ${entry.authoredAt})`,
        outcome: "crashed",
      })
      .where(
        and(
          eq(executionAttempts.taskId, entry.subject),
          ne(executionAttempts.attemptId, attemptId),
          inArray(executionAttempts.attemptId, left),
          isNull(executionAttempts.outcome),
        ),
      )
      .returning(heldAttemptColumns)
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence(
            "The Attempt this computer could not end could not be let go.",
          ),
        ),
      )
    if (written.length === 0) return
    yield* attemptRowsWritten(database, before, entry.subject, written)
    yield* Effect.logInfo(
      "Another computer's Attempt of a Task arrived while this computer still listed its own as running, though it could not end it; its own is let go here.",
      {
        taskId: entry.subject,
        attemptId,
        letGo: written.map((row) => row.attemptId),
      },
    )
  })
}

export function foldAttemptRow(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
  readonly content: ReadonlyMap<string, FleetFactJsonValue>
}): Effect.Effect<FoldedAttempt, RowFoldError> {
  return Effect.gen(function* () {
    const { database, entry } = input
    const value = yield* decodeAttemptedValue(entry.value).pipe(
      Effect.mapError(inexactValue(entry)),
    )
    const ranHere = yield* attemptRanHere(database, value.attemptId).pipe(
      Effect.mapError(journalPersistence("The Attempt's grant is unreadable.")),
    )
    if (ranHere && value.outcome === null)
      return { kind: "kept" } satisfies FoldedAttempt
    const digest = entry.content[0]
    const content = digest === undefined ? undefined : input.content.get(digest)
    const attempt =
      content === undefined
        ? undefined
        : yield* decodeAttemptContent(content).pipe(
            Effect.mapError(inexactValue(entry)),
          )
    if (
      attempt !== undefined &&
      (attempt.taskId !== entry.subject ||
        attempt.attemptId !== value.attemptId ||
        canonicalJson(entry.content.slice(1)) !==
          canonicalJson(
            value.outcome === null
              ? []
              : (attempt.settlement?.values ?? []).map((held) => held.ref),
          ))
    )
      return yield* Effect.fail(
        journalRefusal(
          "domain_refused",
          "An Attempt entry carries the Attempt it names, of the Task whose stream records it, and exactly the stored values an ended Attempt hands on, in order.",
        ),
      )
    const viewJson =
      content === undefined
        ? null
        : yield* encodedView({ database, entry, content })
    const folded: FoldedAttempt = {
      kind: "written",
      attemptId: value.attemptId,
      started: value.outcome === null,
      view:
        viewJson === null
          ? null
          : yield* attemptViewOf(database, value.attemptId, viewJson).pipe(
              Effect.mapError(inexactValue(entry)),
            ),
    }
    const consumedAt = attempt?.metrics.time.startedAt ?? entry.authoredAt
    const recordTurnsTaken = recordConsumedInputs({
      database,
      taskId: entry.subject,
      attemptId: value.attemptId,
      inputs: attempt?.turnsTaken ?? [],
      consumedAt: value.outcome === null ? consumedAt : entry.authoredAt,
      takenAt: (taken) =>
        seenTurnAt(database, {
          taskId: entry.subject,
          turnId: taken.ref,
          attemptId: value.attemptId,
        }),
    }).pipe(
      Effect.mapError(
        journalPersistence("The turns the Attempt took could not be folded."),
      ),
    )
    const before = yield* keptTaskRowNow(database, entry.subject)
    const kept = (
      written: ReadonlyArray<HeldAttemptRow & { readonly taskId: string }>,
    ) => attemptRowsWritten(database, before, entry.subject, written)
    if (ranHere) {
      yield* database.db
        .update(executionAttempts)
        .set({
          viewJson: viewJson ?? sql`${executionAttempts.viewJson}`,
          endedAt: sql`coalesce(${executionAttempts.endedAt}, ${entry.authoredAt})`,
          outcome: sql`coalesce(${executionAttempts.outcome}, ${value.outcome})`,
        })
        .where(eq(executionAttempts.attemptId, value.attemptId))
        .returning(heldAttemptColumns)
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence("The ended Attempt's view could not be kept."),
          ),
          Effect.flatMap(kept),
        )
      yield* recordTurnsTaken
      return folded
    }
    if (value.outcome === null)
      yield* letGoAttemptsLeftHere(database, entry, value.attemptId)
    const host = attempt?.place?.host?.computerId ?? null
    yield* database.db
      .insert(executionAttempts)
      .values({
        attemptId: value.attemptId,
        taskId: entry.subject,
        number: sql`(SELECT coalesce(max(${executionAttempts.number}), 0) + 1 FROM ${executionAttempts} WHERE ${executionAttempts.taskId} = ${entry.subject})`,
        placeId: attempt?.place?.placeId ?? null,
        executorId: executorIdOf(attempt),
        computerId: host ?? entry.admittedBy.computer.computerId,
        grantId: attempt?.execution.attemptGrant.grantId ?? null,
        startedAt: attempt?.metrics.time.startedAt ?? entry.authoredAt,
        endedAt: value.outcome === null ? null : entry.authoredAt,
        outcome: value.outcome,
        viewJson,
      })
      .onConflictDoUpdate({
        target: executionAttempts.attemptId,
        set: {
          placeId: sql`coalesce(excluded.place_id, ${executionAttempts.placeId})`,
          executorId: sql`coalesce(${executionAttempts.executorId}, excluded.executor_id)`,
          computerId: sql`coalesce(${host}, ${executionAttempts.computerId})`,
          grantId: sql`coalesce(excluded.grant_id, ${executionAttempts.grantId})`,
          endedAt: sql`coalesce(${executionAttempts.endedAt}, excluded.ended_at)`,
          outcome: sql`coalesce(${executionAttempts.outcome}, excluded.outcome)`,
          viewJson:
            value.outcome === null
              ? sql`coalesce(${executionAttempts.viewJson}, excluded.view_json)`
              : sql`coalesce(excluded.view_json, ${executionAttempts.viewJson})`,
        },
      })
      .returning(heldAttemptColumns)
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("The Attempt's row could not be folded."),
        ),
        Effect.flatMap(kept),
      )
    yield* recordConsumedInputs({
      database,
      taskId: entry.subject,
      attemptId: value.attemptId,
      inputs: [
        ...new Set(
          (attempt?.dependencyResults ?? []).map((result) => result.releaseRef),
        ),
      ].map((ref) => ({ kind: "result" as const, ref })),
      consumedAt,
    }).pipe(
      Effect.mapError(
        journalPersistence(
          "The results the Attempt consumed could not be folded.",
        ),
      ),
    )
    yield* recordTurnsTaken
    return folded
  })
}
