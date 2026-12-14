import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm"
import { Effect, Option, Schema, Struct } from "effect"
import {
  ATTEMPT_OUTCOMES,
  executionInputs,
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
import { readJournalContent } from "#outer/journal/content"
import {
  TASK_ATTEMPT_PROGRESSED,
  TaskAttemptProgressedSchema,
} from "#outer/task/persistence/attempt-progress"
import type { HeldAttemptRow } from "#outer/task/persistence/task-row-generations"
import {
  attemptRowsWritten,
  heldAttemptColumns,
  keptTaskRowNow,
} from "#outer/task/persistence/task-row-cache"
import {
  journalInputKeyed,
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

export const attemptIdsInStreamOrder = (entries: ReadonlyArray<JournalEntry>) =>
  Effect.gen(function* () {
    const found: Array<string> = []
    for (const entry of entries) {
      if (!isAttemptEntry(entry)) continue
      const value = yield* decodeAttemptedValue(entry.value).pipe(Effect.option)
      if (Option.isSome(value) && !found.includes(value.value.attemptId))
        found.push(value.value.attemptId)
    }
    return found
  })

// A start may still be authoritative when only its local end or placement
// was rejected. Rebuild that running Attempt from the accepted start and
// placement records; its previous outcome must not survive the takeover.
export const restoreSetAsideAttempt = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entries: ReadonlyArray<JournalEntry>
  readonly affected: ReadonlySet<string>
}) =>
  Effect.gen(function* () {
    if (input.affected.size === 0) return
    let open: { attemptId: string; start: JournalEntry } | undefined
    const placement = new Map<
      string,
      {
        entry: JournalEntry
        value: Schema.Schema.Type<typeof TaskAttemptProgressedSchema>
      }
    >()
    for (const entry of input.entries) {
      if (isAttemptEntry(entry)) {
        const value = yield* decodeAttemptedValue(entry.value).pipe(
          Effect.mapError(inexactValue(entry)),
        )
        if (value.outcome === null)
          open = { attemptId: value.attemptId, start: entry }
        else if (open?.attemptId === value.attemptId) open = undefined
      } else if (
        entry.kind === TASK_ATTEMPT_PROGRESSED &&
        open !== undefined &&
        input.affected.has(open.attemptId)
      ) {
        const value = yield* Schema.decodeUnknownEffect(
          TaskAttemptProgressedSchema,
        )(entry.value).pipe(Effect.mapError(inexactValue(entry)))
        if (value.attemptId === open.attemptId && value.place !== null)
          placement.set(value.attemptId, { entry, value })
      }
    }
    if (open === undefined || !input.affected.has(open.attemptId)) return
    const { start, attemptId } = open
    const digest = start.content[0]
    const contents = yield* readJournalContent({
      database: input.database,
      digests: digest === undefined ? [] : [digest],
    })
    const source = digest === undefined ? undefined : contents.get(digest)
    const attempt =
      source === undefined
        ? undefined
        : yield* decodeAttemptContent(source).pipe(
            Effect.mapError(inexactValue(start)),
          )
    const before = yield* keptTaskRowNow(input.database, start.subject)
    const viewJson =
      source === undefined
        ? null
        : yield* encodedView({
            database: input.database,
            entry: start,
            content: source,
          })
    const written = yield* input.database.db
      .update(executionAttempts)
      .set({
        viewJson,
        endedAt: null,
        outcome: null,
        resultRef: null,
        waitedFor: null,
        waitedUntil: null,
        placeId: attempt?.place?.placeId ?? null,
        computerId:
          attempt?.place?.host?.computerId ??
          start.writtenBy.computer.computerId,
      })
      .where(eq(executionAttempts.attemptId, attemptId))
      .returning(heldAttemptColumns)
      .all()
    yield* attemptRowsWritten(input.database, before, start.subject, written)
    const placed = placement.get(attemptId)
    if (placed !== undefined)
      yield* foldAttemptProgress({ database: input.database, ...placed })
  })

// A retained start can have two different endings. The uniqueness index on
// inputs otherwise leaves a Turn consumed by the rejected ending even when
// an accepted Attempt subsequently records taking that same Turn.
export const clearRejectedAttemptInputs = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entries: ReadonlyArray<JournalEntry>
  readonly rejectedEnds: ReadonlySet<string>
}) =>
  Effect.gen(function* () {
    const returned: string[] = []
    if (input.rejectedEnds.size === 0) return returned
    const surviving = new Map<string, Set<string>>()
    const withheld = new Set<string>()
    for (const entry of input.entries) {
      if (!isAttemptEntry(entry)) continue
      const value = yield* decodeAttemptedValue(entry.value).pipe(
        Effect.mapError(inexactValue(entry)),
      )
      if (!input.rejectedEnds.has(value.attemptId)) continue
      const digest = entry.content[0]
      const content =
        digest === undefined
          ? undefined
          : (yield* readJournalContent({
              database: input.database,
              digests: [digest],
            })).get(digest)
      if (content === undefined) {
        withheld.add(value.attemptId)
        continue
      }
      const view = yield* decodeAttemptContent(content).pipe(
        Effect.mapError(inexactValue(entry)),
      )
      const kept = surviving.get(value.attemptId) ?? new Set<string>()
      for (const taken of view.turnsTaken ?? [])
        kept.add(JSON.stringify([taken.kind, taken.ref]))
      for (const result of view.dependencyResults ?? [])
        kept.add(JSON.stringify(["result", result.releaseRef]))
      surviving.set(value.attemptId, kept)
    }
    for (const [id, kept] of surviving) {
      if (withheld.has(id)) continue
      const rows = yield* input.database.db
        .select({ kind: executionInputs.kind, ref: executionInputs.ref })
        .from(executionInputs)
        .where(
          and(
            eq(executionInputs.attemptId, id),
            inArray(executionInputs.kind, ["turn", "answer", "result"]),
          ),
        )
        .all()
      for (const row of rows) {
        if (kept.has(JSON.stringify([row.kind, row.ref]))) continue
        yield* input.database.db
          .delete(executionInputs)
          .where(
            and(
              eq(executionInputs.attemptId, id),
              eq(executionInputs.kind, row.kind),
              eq(executionInputs.ref, row.ref),
            ),
          )
          .run()
        if (row.kind === "turn") returned.push(row.ref)
      }
    }
    return returned
  })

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

function letGoRemoteOpenAttempts(
  database: SqliteGatewayDatabaseService,
  entry: JournalEntry,
  attemptId: string,
) {
  return Effect.gen(function* () {
    const open = yield* database.db
      .select({
        attemptId: executionAttempts.attemptId,
      })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, entry.subject),
          ne(executionAttempts.attemptId, attemptId),
          isNull(executionAttempts.outcome),
        ),
      )
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence(
            "Open Attempts on the Task could not be checked before folding.",
          ),
        ),
      )
    if (open.length === 0) return false
    const remote: Array<string> = []
    for (const row of open) {
      if (
        !(yield* attemptRanHere(database, row.attemptId).pipe(
          Effect.mapError(
            journalPersistence("The open Attempt's grant is unreadable."),
          ),
        ))
      )
        remote.push(row.attemptId)
    }
    const runsHere = remote.length < open.length
    if (remote.length === 0) return runsHere
    const before = yield* keptTaskRowNow(database, entry.subject)
    const written = yield* database.db
      .update(executionAttempts)
      .set({
        endedAt: sql`coalesce(${executionAttempts.endedAt}, ${executionAttempts.startedAt})`,
        outcome: "crashed",
      })
      .where(
        and(
          eq(executionAttempts.taskId, entry.subject),
          inArray(executionAttempts.attemptId, remote),
          isNull(executionAttempts.outcome),
        ),
      )
      .returning(heldAttemptColumns)
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence(
            "An earlier open Attempt from another computer could not be cleared before folding.",
          ),
        ),
      )
    if (written.length === 0) return runsHere
    yield* attemptRowsWritten(database, before, entry.subject, written)
    yield* Effect.logInfo(
      "Another computer's open Attempt row stood in the way of folding an Attempt start, so it was cleared until its own end arrives.",
      {
        taskId: entry.subject,
        attemptId,
        cleared: written.map((row) => row.attemptId),
      },
    )
    return runsHere
  })
}

export function foldAttemptRow(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
  readonly content: ReadonlyMap<string, FleetFactJsonValue>
  readonly replayEnded?: Set<string> | undefined
}): Effect.Effect<FoldedAttempt, RowFoldError> {
  return Effect.gen(function* () {
    const { database, entry } = input
    const value = yield* decodeAttemptedValue(entry.value).pipe(
      Effect.mapError(inexactValue(entry)),
    )
    const ranHere = yield* attemptRanHere(database, value.attemptId).pipe(
      Effect.mapError(journalPersistence("The Attempt's grant is unreadable.")),
    )
    if (ranHere && value.outcome === null && input.replayEnded === undefined)
      return { kind: "kept" } satisfies FoldedAttempt
    const digest = entry.content[0]
    const content = digest === undefined ? undefined : input.content.get(digest)
    if (content === undefined && !journalInputKeyed(entry))
      return yield* journalRefusal(
        "content_missing",
        "The Attempt's recorded state has not arrived.",
      )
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
    if (ranHere && value.outcome === null) return folded
    const existing = yield* database.db
      .select({
        outcome: executionAttempts.outcome,
        viewJson: executionAttempts.viewJson,
        computerId: executionAttempts.computerId,
      })
      .from(executionAttempts)
      .where(eq(executionAttempts.attemptId, value.attemptId))
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("The Attempt's existing row is unreadable."),
        ),
      )
    const existingView =
      existing === undefined || existing.viewJson === null
        ? Option.none()
        : yield* attemptViewOf(
            database,
            value.attemptId,
            existing.viewJson,
          ).pipe(Effect.option)
    const endRecorded =
      (input.replayEnded === undefined ||
        input.replayEnded.has(value.attemptId)) &&
      existing !== undefined &&
      existing.outcome !== null &&
      Option.isSome(existingView) &&
      existingView.value.settlement !== null
    const endsItsWait =
      endRecorded &&
      existingView.value.settlement.lifecycle !== "terminal" &&
      value.outcome !== null &&
      folded.view !== null &&
      folded.view.settlement !== null &&
      folded.view.settlement.sequence > existingView.value.settlement.sequence
    const alreadyEnded = endRecorded && !endsItsWait
    const stopsExisting =
      alreadyEnded &&
      value.outcome === "stopped" &&
      existing.outcome !== "stopped"
    const pausesExisting =
      alreadyEnded &&
      folded.view?.settlement?.pausedBy !== undefined &&
      existingView.value.settlement.pausedBy === undefined
    const replacesCutOff =
      alreadyEnded &&
      existing.outcome === "crashed" &&
      existingView.value.output === undefined &&
      value.outcome !== null &&
      entry.writtenBy.computer.computerId === existing.computerId &&
      (value.outcome !== "crashed" ||
        (folded.view !== null && folded.view.output !== undefined))
    if (alreadyEnded && !replacesCutOff && !stopsExisting && !pausesExisting)
      return { kind: "kept" } satisfies FoldedAttempt
    const keepWaitEnd =
      endsItsWait || (stopsExisting && existing?.outcome === "waiting")
    const attemptEndedAt = attempt?.metrics.time.completedAt ?? entry.authoredAt
    const replaceOutcome =
      value.outcome !== null &&
      (input.replayEnded !== undefined ||
        endsItsWait ||
        replacesCutOff ||
        stopsExisting ||
        (existing !== undefined && existing.outcome !== null && !endRecorded))
    if (value.outcome !== null) input.replayEnded?.add(value.attemptId)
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
          endedAt: keepWaitEnd
            ? sql`coalesce(${executionAttempts.endedAt}, ${attemptEndedAt})`
            : replaceOutcome
              ? attemptEndedAt
              : sql`coalesce(${executionAttempts.endedAt}, ${attemptEndedAt})`,
          outcome: replaceOutcome
            ? value.outcome
            : sql`coalesce(${executionAttempts.outcome}, ${value.outcome})`,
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
    const anotherRunsHere =
      value.outcome === null &&
      (yield* letGoRemoteOpenAttempts(database, entry, value.attemptId))
    const replaysStart =
      input.replayEnded !== undefined && value.outcome === null
    const endsUntilItsEndArrives = replaysStart && anotherRunsHere
    const reopenOnReplay = replaysStart && !anotherRunsHere && !endRecorded
    const startedAt = attempt?.metrics.time.startedAt ?? entry.authoredAt
    const host = attempt?.place?.host?.computerId ?? null
    yield* database.db
      .insert(executionAttempts)
      .values({
        attemptId: value.attemptId,
        taskId: entry.subject,
        number: sql`(SELECT coalesce(max(${executionAttempts.number}), 0) + 1 FROM ${executionAttempts} WHERE ${executionAttempts.taskId} = ${entry.subject})`,
        placeId: attempt?.place?.placeId ?? null,
        executorId: executorIdOf(attempt),
        computerId: host ?? entry.writtenBy.computer.computerId,
        grantId: attempt?.execution.attemptGrant.grantId ?? null,
        startedAt,
        endedAt: endsUntilItsEndArrives
          ? startedAt
          : value.outcome === null
            ? null
            : attemptEndedAt,
        outcome: endsUntilItsEndArrives ? "crashed" : value.outcome,
        viewJson,
      })
      .onConflictDoUpdate({
        target: executionAttempts.attemptId,
        set: {
          placeId: sql`coalesce(excluded.place_id, ${executionAttempts.placeId})`,
          executorId: sql`coalesce(${executionAttempts.executorId}, excluded.executor_id)`,
          computerId: sql`coalesce(${host}, ${executionAttempts.computerId})`,
          grantId: sql`coalesce(excluded.grant_id, ${executionAttempts.grantId})`,
          endedAt: reopenOnReplay
            ? null
            : keepWaitEnd
              ? sql`coalesce(${executionAttempts.endedAt}, excluded.ended_at)`
              : replaceOutcome
                ? sql`excluded.ended_at`
                : sql`coalesce(${executionAttempts.endedAt}, excluded.ended_at)`,
          outcome: reopenOnReplay
            ? null
            : replaceOutcome
              ? sql`excluded.outcome`
              : sql`coalesce(${executionAttempts.outcome}, excluded.outcome)`,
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
