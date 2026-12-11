import type { TaskArtifactListing } from "@outer/gate/contracts/task"
import type { TaskListProjection } from "#outer/task/projections/content"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  EffectDrizzleSqlite,
  type EffectSQLiteDatabase,
} from "@outer/effect-drizzle-sqlite"
import { BunSqliteClient } from "@outer/effect-sqlite-bun"
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  PubSub,
  Queue,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import * as SqlClientContext from "effect/sql/SqlClient"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { asReadOnlySqliteWork } from "#outer/database/sqlite-transaction"
import { watchTableWrites } from "#outer/database/table-writes"
import { hasUnreadInputs, liveAttemptOf } from "#outer/execution-core/rows"
import { heldElsewhereOf } from "#outer/conversation/held-elsewhere"
import type { ConversationItem } from "#outer/conversation/conversation-reader"
import {
  type TranscriptMark,
  transcriptMarkedAfter,
  transcriptMarkedOf,
} from "#outer/conversation/transcript-source"
import {
  type TranscriptSection,
  type TranscriptTail,
  transcriptAfter,
  transcriptDrawn,
} from "#outer/conversation/transcript-text"
import {
  outerJournalContent,
  outerRecords,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import { TASK_REWIND_SET } from "#outer/roots/task-rewound"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  type HistoryArtifact,
  historyArtifactOf,
} from "#outer/history/history-artifacts"
import { ContentObjects } from "#outer/content-objects/content-objects"
import {
  HISTORY_SCHEMA_VERSION,
  historyArtifacts,
  historyEntries,
  historyFileStatements,
  historyMeta,
  historyTasks,
} from "#outer/history/history-schema"
import { JournalReader } from "#outer/journal/read"
import { recordsChangedHubOf } from "#outer/journal/records-admitted"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import { privateRootHiddenFromPerson } from "#outer/spaces/private-root-reader"
import { spaceStanders } from "#outer/spaces/space-standing"
import { sharedDataUserDir } from "#outer/task/invocation/runtime/runtime-file-paths"
import { openHistoryStaleHub } from "#outer/history/history-stale"
import {
  clearEarlierIndexStep,
  earlierIndexState,
} from "#outer/search/earlier-search-index"
import { openTaskErasureHub } from "#outer/task/persistence/task-erasures"
import { readTaskArtifactsAfter } from "#outer/task/artifacts/task-artifacts"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { TaskQueryService } from "#outer/task/queries/service"
import * as NodeCrypto from "@outer/utils/node-crypto"
import {
  redactCredentialTextForModel,
  redactCredentialTextForModelKeepingLength,
} from "@outer/utils/credential-text"

const MEMBERSHIP_KIND = "space.membership.recorded"
const COLLECTIVE_PERSON_SET_KIND = "collective.person.set"
const COLLECTIVE_INVITE_ANSWERED_KIND = "collective.invite.answered"
const RECORDS_PER_READ = 2_000
const ROWS_PER_INSERT = 200
const BACKFILL_TASKS_PER_STEP = 8
const BACKFILL_PAUSE = Duration.millis(250)
const CHANGES_SETTLE = Duration.millis(400)
const LOOK_AGAIN = Duration.seconds(30)
const CATCH_UP_WITHIN = Duration.seconds(3)
const HELD_LOOK_AGAIN = Duration.millis(500)
const HELD_AT_MOST_MS = 10_000
const GIVE_WAY_AT_MOST_MS = 10_000
const BETWEEN_REFRESHES = Duration.millis(5)
const WAL_KEPT_BYTES = 4 * 1024 * 1024
const DRAWN_KEPT = 128
const EARLIER_INDEX_DOCUMENTS_PER_STEP = 20
const EARLIER_INDEX_STEP_PAUSE = Duration.millis(50)
const EARLIER_INDEX_LOOK_AGAIN = Duration.seconds(30)
const UNFINISHED_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "finishing",
])
const DIGESTS_PER_READ = 500
const HISTORY_FOLDER = "history"
const decodeBackfillAfter = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
)
const decodeBackfillAfterOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
)
const HISTORY_FILE = "history.sqlite"

type HistoryAudience = "space" | "person"

export type HistoryProgress = {
  readonly filled: boolean
  readonly through: string | null
  readonly tasksLeft: number
  readonly current: boolean
  readonly held: ReadonlyArray<string>
  readonly cursor: number
  readonly undrawnAfter: {
    readonly createdAt: string
    readonly taskId: string
  } | null
}

type HistoryFileRef = {
  readonly file: string
  readonly folder: string
  readonly progress: HistoryProgress
}

export class HistoryUnavailable extends Data.TaggedError("HistoryUnavailable")<{
  readonly message: string
  readonly cause?: unknown
}> {}

type HistoryApi = {
  readonly fileOf: (
    personId: string,
    wait: boolean,
  ) => Effect.Effect<HistoryFileRef, HistoryUnavailable>
  readonly changed: (taskIds: ReadonlyArray<string>) => Effect.Effect<void>
  readonly readableSpaces: (
    personId: string,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly spaceId: string; readonly slug: string }>,
    HistoryUnavailable
  >
  readonly fill: Effect.Effect<
    void,
    never,
    Scope.Scope | TaskQueryService | ConversationReader | JournalReader
  >
}

export class History extends Context.Service<History, HistoryApi>()(
  "@outer/distro/History",
) {}

type Handle = {
  readonly personId: string
  readonly folder: string
  readonly file: string
  readonly db: EffectSQLiteDatabase
  readonly scope: Scope.Closeable
}

type Row = typeof historyEntries.$inferInsert

type ArtifactsDrawn = {
  readonly endedThrough: number
  readonly addresses: ReadonlySet<string>
}

type Drawn = {
  readonly taskId: string
  readonly spaceId: string
  readonly readers: string
  readonly mark: TranscriptMark
  readonly tail: TranscriptTail
  readonly pending: ReadonlyArray<string>
  readonly rows: number
  readonly end: number | null
  readonly artifacts: ArtifactsDrawn
  readonly row: TaskRow
  readonly predecessor: string | null
}

type Drawing = {
  readonly personId: string
  readonly sections: ReadonlyArray<TranscriptSection>
  readonly mark: TranscriptMark | undefined
  readonly tail: TranscriptTail
  readonly pending: ReadonlyArray<string>
  readonly held: Drawn | undefined
}

function drawnKey(taskId: string, personId: string) {
  return `${taskId}\u0000${personId}`
}

function contentMissing(item: ConversationItem) {
  switch (item.kind) {
    case "tool_call":
      return item.inputs === null || item.outputs === null
    case "turn":
      return item.turn === null
    case "message":
      return item.content === null
    case "model_call":
      return item.response === null
    default:
      return false
  }
}

function digestOf(text: string) {
  return Bun.hash(text).toString(36)
}

function metaOf(db: EffectSQLiteDatabase) {
  return db
    .select()
    .from(historyMeta)
    .all()
    .pipe(
      Effect.map(
        (rows) => new Map(rows.map((row) => [row.key, row.value] as const)),
      ),
    )
}

function setMeta(db: EffectSQLiteDatabase, values: Record<string, string>) {
  const rows = Object.entries(values).map(([key, value]) => ({ key, value }))
  return rows.length === 0
    ? Effect.void
    : db
        .insert(historyMeta)
        .values(rows)
        .onConflictDoUpdate({
          target: historyMeta.key,
          set: { value: sql`excluded.value` },
        })
        .run()
        .pipe(Effect.asVoid)
}

const decodeHeldTasks = (value: string) =>
  Schema.decodeUnknownOption(
    Schema.fromJsonString(Schema.Array(Schema.String)),
  )(value).pipe(Option.getOrElse((): ReadonlyArray<string> => []))

function progressOf(
  meta: ReadonlyMap<string, string>,
  current: boolean,
  held: ReadonlyArray<string>,
): HistoryProgress {
  const left = Number(meta.get("backfill_left") ?? "0")
  const cursor = Number(meta.get("cursor_rowid") ?? "0")
  const after = meta.get("backfill_after") ?? ""
  const undrawn =
    after === "done"
      ? null
      : after === ""
        ? (["", ""] as const)
        : Option.getOrNull(decodeBackfillAfterOption(after))
  return {
    undrawnAfter:
      undrawn === null ? null : { createdAt: undrawn[0], taskId: undrawn[1] },
    filled: after === "done",
    through: meta.get("filled_through") ?? null,
    tasksLeft: Number.isFinite(left) ? left : 0,
    current,
    cursor: Number.isFinite(cursor) ? cursor : 0,
    held,
  }
}

function parentOf(task: TaskListProjection) {
  return (
    (task.lineage ?? []).find(
      (edge) => edge.relation === "parent" && edge.taskRef.kind === "task",
    )?.taskRef.taskId ?? null
  )
}

function maskedOrNull(text: string | null | undefined) {
  return Predicate.isString(text) ? redactCredentialTextForModel(text) : null
}

function taskRowOf(task: TaskListProjection, audience: HistoryAudience) {
  const outcome =
    task.settlement?.terminalOutcome ??
    task.currentRevision?.settlement.terminalOutcome ??
    null
  return {
    taskId: task.taskId,
    spaceId: task.spaceRef.spaceId,
    parentId: parentOf(task),
    rootId: task.rootRef.taskId,
    shortId: task.shortId,
    title: maskedOrNull(task.title),
    status: task.status,
    startedBy: task.identity.personId,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    outcomeKind: outcome?.kind ?? null,
    outcomeSummary: maskedOrNull(outcome?.summary),
    audience,
  }
}

type TaskRow = ReturnType<typeof taskRowOf>

type StoredTaskRow = Readonly<
  Record<
    | "spaceId"
    | "rootId"
    | "shortId"
    | "status"
    | "startedBy"
    | "createdAt"
    | "updatedAt"
    | "audience",
    string
  > &
    Record<
      "parentId" | "title" | "outcomeKind" | "outcomeSummary",
      string | null
    >
>

function sameTaskRow(held: StoredTaskRow, next: TaskRow) {
  return (
    held.spaceId === next.spaceId &&
    held.parentId === next.parentId &&
    held.rootId === next.rootId &&
    held.shortId === next.shortId &&
    held.title === next.title &&
    held.status === next.status &&
    held.startedBy === next.startedBy &&
    held.createdAt === next.createdAt &&
    held.updatedAt === next.updatedAt &&
    held.outcomeKind === next.outcomeKind &&
    held.outcomeSummary === next.outcomeSummary &&
    held.audience === next.audience
  )
}

function sectionKey(section: TranscriptSection) {
  return `${section.entryId}\u0000${section.start}\u0000${digestOf(section.text)}`
}

function sameRow(
  stored: Pick<
    Row,
    "position" | "length" | "digest" | "audience" | "entryId" | "heldOn"
  >,
  wanted: Row,
) {
  return (
    stored.position === wanted.position &&
    stored.length === wanted.length &&
    stored.digest === wanted.digest &&
    stored.audience === wanted.audience &&
    stored.entryId === wanted.entryId &&
    (stored.heldOn ?? null) === (wanted.heldOn ?? null)
  )
}

export const historyLayer = Layer.effect(
  History,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const contentObjects = yield* ContentObjects
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const handles = new Map<string, Handle>()
    const opening = yield* Semaphore.make(1)
    const dirty = new Set<string>()
    const spacesToRebuild = new Set<string>()
    const erased = new Set<string>()
    const rewritten = new Map<string, Set<string> | "all">()
    const drawn = new Map<string, Drawn>()
    const cursors = new Map<string, number>()
    const backfilled = new Set<string>()
    const busySince = new Map<string, number>()
    const roundReaders = new Map<string, ReadonlyArray<string>>()
    const roundHidden = new Map<string, boolean>()
    const wake = yield* Queue.sliding<void>(1)
    const urgent = yield* Queue.sliding<void>(1)
    const searchWake = yield* Queue.sliding<void>(1)
    const attemptWrites = yield* watchTableWrites(database, [
      "outer_execution_attempts",
      "outer_tasks",
    ])
    const settled = yield* PubSub.unbounded<void>()
    const spacesSeen = new Set<string>()
    const changedAt = new Map<string, number>()
    const heldSince = new Map<string, number>()
    const heldTasks = new Set<string>()
    const answering = new Set<string>()
    const lookedForTurns = new Set<string>()
    let recordsMoved = false
    let waiting = 0
    let seenThrough = -1

    yield* Effect.addFinalizer(() =>
      Effect.forEach(
        [...handles.values()],
        (handle) => Scope.close(handle.scope, Exit.void),
        { discard: true },
      ),
    )

    const unavailable = (message: string) => (cause: unknown) =>
      new HistoryUnavailable({ message, cause })

    const folderOf = (personId: string) =>
      sharedDataUserDir({
        path,
        dataRoot: outerRuntimeRoots(path).dataRoot,
        personId,
      }).pipe(
        Effect.map((dir) => path.join(dir, HISTORY_FOLDER)),
        Effect.provide(NodeCrypto.layer),
      )

    const connect = (file: string) =>
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        const context = yield* Layer.buildWithScope(
          BunSqliteClient.layer({
            filename: file,
            timeout: 5_000,
            readConnections: 0,
          }),
          scope,
        )
        const db = yield* EffectDrizzleSqlite.makeWithDefaults().pipe(
          Effect.provideService(
            SqlClientContext.SqlClient,
            Context.get(context, SqlClientContext.SqlClient),
          ),
        )
        yield* db.run(sql`PRAGMA synchronous = NORMAL`)
        yield* db.run(sql.raw(`PRAGMA journal_size_limit = ${WAL_KEPT_BYTES}`))
        return { db, scope }
      })

    const newestRecord = database.db
      .select({ rowid: sql<number>`max(${outerRecords}.rowid)` })
      .from(outerRecords)
      .get()
      .pipe(Effect.map((row) => row?.rowid ?? 0))

    const recordAt = (rowid: number) =>
      database.db
        .select({ recordId: outerRecords.recordId })
        .from(outerRecords)
        .where(sql`${outerRecords}.rowid = ${rowid}`)
        .get()
        .pipe(Effect.map((row) => row?.recordId ?? ""))

    const remove = (file: string) =>
      Effect.forEach(
        [file, `${file}-wal`, `${file}-shm`],
        (name) => fs.remove(name, { force: true }),
        { discard: true },
      )

    const fresh = (personId: string, folder: string, file: string) =>
      Effect.gen(function* () {
        yield* remove(file)
        const connection = yield* connect(file)
        return yield* Effect.gen(function* () {
          const through = yield* newestRecord
          yield* connection.db.transaction((tx) =>
            Effect.forEach(
              historyFileStatements,
              (statement) => tx.run(statement),
              {
                discard: true,
              },
            ),
          )
          yield* setMeta(connection.db, {
            person_id: personId,
            cursor_rowid: String(through),
            cursor_fact: yield* recordAt(through),
            backfill_after: "",
            backfill_left: "0",
          })
          yield* setMeta(connection.db, {
            schema_version: HISTORY_SCHEMA_VERSION,
          })
          return { personId, folder, file, ...connection }
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit)
              ? Effect.void
              : Scope.close(connection.scope, Exit.void),
          ),
        )
      })

    const open = (personId: string) =>
      Effect.gen(function* () {
        const folder = yield* folderOf(personId)
        const file = path.join(folder, HISTORY_FILE)
        yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 })
        const existing = yield* fs.exists(file)
        if (existing) {
          const connection = yield* connect(file)
          const reusable = yield* Effect.gen(function* () {
            const meta = yield* metaOf(connection.db).pipe(
              Effect.orElseSucceed(() => new Map<string, string>()),
            )
            const cursor = Number(meta.get("cursor_rowid") ?? "-1")
            const sameRun =
              cursor >= 0 &&
              (yield* recordAt(cursor)) === meta.get("cursor_fact")
            return (
              meta.get("schema_version") === HISTORY_SCHEMA_VERSION &&
              meta.get("person_id") === personId &&
              (cursor === 0 || sameRun)
            )
          }).pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit)
                ? Effect.void
                : Scope.close(connection.scope, Exit.void),
            ),
          )
          if (reusable) return { personId, folder, file, ...connection }
          yield* Effect.logInfo(
            "A person's history file was made by another version of Outer or for another store, so it is made again from the Journal.",
            { personId, file },
          )
          yield* Scope.close(connection.scope, Exit.void)
        }
        return yield* fresh(personId, folder, file)
      })

    const handleOf = (personId: string) =>
      opening.withPermits(1)(
        Effect.gen(function* () {
          const held = handles.get(personId)
          if (held !== undefined) return held
          const made = yield* open(personId)
          yield* backfillStart(made).pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit)
                ? Effect.void
                : Scope.close(made.scope, Exit.void),
            ),
          )
          handles.set(personId, made)
          return made
        }),
      )

    const spacesOf = (personId: string) =>
      Effect.gen(function* () {
        const spaces = yield* database.db
          .select({ spaceId: outerUserSpaces.id, slug: outerUserSpaces.slug })
          .from(outerUserSpaces)
          .all()
        const readable: Array<{
          readonly spaceId: string
          readonly slug: string
        }> = []
        for (const space of spaces)
          if (
            (yield* spaceStanders(database, space.spaceId)).some(
              (reader) => reader.contextIdentityId === personId,
            )
          )
            readable.push(space)
        return readable
      })

    const readableSpaces = (personId: string) =>
      spacesOf(personId).pipe(
        Effect.map((spaces) => spaces.map((space) => space.spaceId)),
      )

    const backfillStart = (handle: Handle) =>
      Effect.gen(function* () {
        const meta = yield* metaOf(handle.db)
        if (meta.get("backfill_after") !== "") return
        const spaces = yield* readableSpaces(handle.personId)
        const total =
          spaces.length === 0
            ? 0
            : ((yield* database.db
                .select({ count: sql<number>`count(*)` })
                .from(taskRows)
                .where(inArray(taskRows.spaceId, spaces))
                .get())?.count ?? 0)
        yield* setMeta(handle.db, {
          backfill_after: total === 0 ? "done" : JSON.stringify(["", ""]),
          backfill_left: String(total),
        })
      })

    const cursorOf = (handle: Handle) => {
      const known = cursors.get(handle.personId)
      return known !== undefined
        ? Effect.succeed(known)
        : metaOf(handle.db).pipe(
            Effect.map((meta) => {
              const cursor = Number(meta.get("cursor_rowid") ?? "0")
              cursors.set(handle.personId, cursor)
              return cursor
            }),
          )
    }

    const caughtUp = (handle: Handle, wait: boolean) =>
      wait
        ? waitedFor(handle)
        : Effect.gen(function* () {
            const target = yield* newestRecord
            return (yield* cursorOf(handle)) >= target
          })

    const waitedFor = (handle: Handle) =>
      Effect.scoped(
        Effect.gen(function* () {
          const target = yield* newestRecord
          if ((yield* cursorOf(handle)) >= target) return true
          const rounds = yield* PubSub.subscribe(settled)
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              waiting += 1
            }),
            () =>
              Effect.sync(() => {
                waiting -= 1
              }),
          )
          yield* Queue.offer(urgent, undefined)
          yield* Queue.offer(searchWake, undefined)
          yield* Queue.offer(wake, undefined)
          while ((yield* cursorOf(handle)) < target) yield* PubSub.take(rounds)
          return true
        }),
      ).pipe(Effect.timeoutOption(CATCH_UP_WITHIN), Effect.map(Option.isSome))

    const visibleHeldTasksFor = (
      personId: string,
      taskIds: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        const empty: ReadonlyArray<string> = []
        if (taskIds.length === 0) return empty
        const spaces = new Set(yield* readableSpaces(personId))
        if (spaces.size === 0) return empty
        const rows = yield* database.db
          .select({
            taskId: taskRows.taskId,
            spaceId: taskRows.spaceId,
            rootId: taskRows.rootId,
          })
          .from(taskRows)
          .where(inArray(taskRows.taskId, [...taskIds]))
          .all()
        const visible: Array<string> = []
        for (const row of rows) {
          if (!spaces.has(row.spaceId)) continue
          if (
            yield* privateRootHiddenFromPerson({
              personId,
              rootId: row.rootId,
            }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
          )
            continue
          visible.push(row.taskId)
        }
        return visible
      })

    const fileOf: HistoryApi["fileOf"] = (personId, wait) =>
      Effect.gen(function* () {
        const handle = yield* handleOf(personId)
        const current = yield* caughtUp(handle, wait)
        const visibleHeld = yield* visibleHeldTasksFor(personId, [...heldTasks])
        return {
          file: handle.file,
          folder: handle.folder,
          progress: progressOf(yield* metaOf(handle.db), current, visibleHeld),
        }
      }).pipe(
        Effect.mapError(
          unavailable("This person's history file could not be opened."),
        ),
      )

    const changed: HistoryApi["changed"] = (taskIds) =>
      Effect.gen(function* () {
        markChanged(taskIds, yield* Clock.currentTimeMillis)
        yield* Queue.offer(wake, undefined)
      })

    const removeTasks = (handle: Handle, taskIds: ReadonlyArray<string>) =>
      taskIds.length === 0
        ? Effect.void
        : handle.db.transaction((tx) =>
            Effect.gen(function* () {
              yield* tx
                .delete(historyEntries)
                .where(inArray(historyEntries.taskId, [...taskIds]))
                .run()
              yield* tx
                .delete(historyTasks)
                .where(inArray(historyTasks.taskId, [...taskIds]))
                .run()
              yield* tx
                .delete(historyArtifacts)
                .where(inArray(historyArtifacts.taskId, [...taskIds]))
                .run()
            }),
          )

    const removeSpace = (handle: Handle, spaceId: string) =>
      handle.db.transaction((tx) =>
        Effect.gen(function* () {
          yield* tx
            .delete(historyEntries)
            .where(eq(historyEntries.spaceId, spaceId))
            .run()
          yield* tx
            .delete(historyTasks)
            .where(eq(historyTasks.spaceId, spaceId))
            .run()
          yield* tx
            .delete(historyArtifacts)
            .where(eq(historyArtifacts.spaceId, spaceId))
            .run()
        }),
      )

    const writeArtifacts = (input: {
      readonly handle: Handle
      readonly task: TaskListProjection
      readonly audience: HistoryAudience
      readonly wanted: ReadonlySet<string>
      readonly bodies: ReadonlyMap<string, HistoryArtifact>
    }) =>
      input.handle.db.transaction((tx) =>
        Effect.gen(function* () {
          const stored = yield* tx
            .select({
              id: historyArtifacts.id,
              contentAddress: historyArtifacts.contentAddress,
              audience: historyArtifacts.audience,
            })
            .from(historyArtifacts)
            .where(eq(historyArtifacts.taskId, input.task.taskId))
            .all()
          const stale = stored.filter(
            (row) =>
              !input.wanted.has(row.contentAddress) ||
              row.audience !== input.audience,
          )
          if (stale.length > 0)
            yield* tx
              .delete(historyArtifacts)
              .where(
                inArray(
                  historyArtifacts.id,
                  stale.map((row) => row.id),
                ),
              )
              .run()
          const kept = new Set(
            stored
              .filter((row) => !stale.includes(row))
              .map((row) => row.contentAddress),
          )
          const added = [...input.wanted].flatMap((contentAddress) => {
            const body = input.bodies.get(contentAddress)
            return kept.has(contentAddress) || body === undefined ? [] : [body]
          })
          if (added.length > 0)
            yield* tx
              .insert(historyArtifacts)
              .values(
                added.map((artifact) => ({
                  ...artifact,
                  taskId: input.task.taskId,
                  spaceId: input.task.spaceRef.spaceId,
                  audience: input.audience,
                })),
              )
              .run()
        }),
      )

    const keptArtifacts = (input: {
      readonly handle: Handle
      readonly taskId: string
      readonly audience: HistoryAudience
    }) =>
      input.handle.db
        .select({ contentAddress: historyArtifacts.contentAddress })
        .from(historyArtifacts)
        .where(
          and(
            eq(historyArtifacts.taskId, input.taskId),
            eq(historyArtifacts.audience, input.audience),
          ),
        )
        .all()
        .pipe(
          Effect.map((rows) => new Set(rows.map((row) => row.contentAddress))),
        )

    const artifactBodies = (listings: ReadonlyArray<TaskArtifactListing>) =>
      Effect.gen(function* () {
        const bodies = new Map<string, HistoryArtifact>()
        for (const listing of listings)
          bodies.set(
            listing.contentAddress,
            yield* historyArtifactOf(listing).pipe(
              Effect.provideService(ContentObjects, contentObjects),
            ),
          )
        return bodies
      })

    const refreshArtifacts = (input: {
      readonly task: TaskListProjection
      readonly audience: HistoryAudience
      readonly people: ReadonlyArray<string>
      readonly held: ArtifactsDrawn | undefined
    }) =>
      Effect.gen(function* () {
        const read = yield* readTaskArtifactsAfter({
          database,
          taskId: input.task.taskId,
          afterNumber: input.held?.endedThrough ?? 0,
        })
        const held = input.held
        if (held !== undefined) {
          const added = read.listings.filter(
            (listing) => !held.addresses.has(listing.contentAddress),
          )
          if (added.length === 0) {
            const same: ArtifactsDrawn = {
              endedThrough: read.endedThrough,
              addresses: held.addresses,
            }
            return same
          }
          const addresses = new Set([
            ...held.addresses,
            ...added.map((listing) => listing.contentAddress),
          ])
          const bodies = yield* artifactBodies(added)
          for (const personId of input.people)
            yield* writeArtifacts({
              handle: yield* handleOf(personId),
              task: input.task,
              audience: input.audience,
              wanted: addresses,
              bodies,
            })
          const grown: ArtifactsDrawn = {
            endedThrough: read.endedThrough,
            addresses,
          }
          return grown
        }
        const wanted = new Set(
          read.listings.map((listing) => listing.contentAddress),
        )
        const known = new Map<string, ReadonlySet<string>>()
        for (const personId of input.people)
          known.set(
            personId,
            yield* keptArtifacts({
              handle: yield* handleOf(personId),
              taskId: input.task.taskId,
              audience: input.audience,
            }),
          )
        const bodies = yield* artifactBodies(
          read.listings.filter((listing) =>
            [...known.values()].some(
              (kept) => !kept.has(listing.contentAddress),
            ),
          ),
        )
        for (const personId of input.people) {
          const kept = known.get(personId)
          if (
            kept !== undefined &&
            kept.size === wanted.size &&
            [...wanted].every((contentAddress) => kept.has(contentAddress))
          )
            continue
          yield* writeArtifacts({
            handle: yield* handleOf(personId),
            task: input.task,
            audience: input.audience,
            wanted,
            bodies,
          })
        }
        const whole: ArtifactsDrawn = {
          endedThrough: read.endedThrough,
          addresses: wanted,
        }
        return whole
      })

    const writeTaskRow = (
      tx: EffectSQLiteDatabase,
      task: TaskListProjection,
      audience: HistoryAudience,
    ) =>
      Effect.gen(function* () {
        const row = taskRowOf(task, audience)
        const held = yield* tx
          .select()
          .from(historyTasks)
          .where(eq(historyTasks.taskId, row.taskId))
          .get()
        if (held !== undefined && sameTaskRow(held, row)) return
        yield* tx
          .insert(historyTasks)
          .values(row)
          .onConflictDoUpdate({ target: historyTasks.taskId, set: row })
          .run()
      })

    const write = (input: {
      readonly handle: Handle
      readonly task: TaskListProjection
      readonly audience: HistoryAudience
      readonly rows: ReadonlyArray<Row>
    }) =>
      input.handle.db.transaction((tx) =>
        Effect.gen(function* () {
          const stored = yield* tx
            .select({
              id: historyEntries.id,
              position: historyEntries.position,
              length: historyEntries.length,
              digest: historyEntries.digest,
              audience: historyEntries.audience,
              entryId: historyEntries.entryId,
              heldOn: historyEntries.heldOn,
            })
            .from(historyEntries)
            .where(eq(historyEntries.taskId, input.task.taskId))
            .orderBy(asc(historyEntries.position))
            .all()
          let kept = 0
          while (
            kept < stored.length &&
            kept < input.rows.length &&
            sameRow(stored[kept]!, input.rows[kept]!)
          )
            kept += 1
          const stale = stored.slice(kept).map((row) => row.id)
          for (let at = 0; at < stale.length; at += ROWS_PER_INSERT)
            yield* tx
              .delete(historyEntries)
              .where(
                inArray(
                  historyEntries.id,
                  stale.slice(at, at + ROWS_PER_INSERT),
                ),
              )
              .run()
          const added = input.rows.slice(kept)
          for (let at = 0; at < added.length; at += ROWS_PER_INSERT)
            yield* tx
              .insert(historyEntries)
              .values(added.slice(at, at + ROWS_PER_INSERT))
              .run()
          yield* writeTaskRow(tx, input.task, input.audience)
        }),
      )

    const append = (input: {
      readonly handle: Handle
      readonly task: TaskListProjection
      readonly audience: HistoryAudience
      readonly rows: ReadonlyArray<Row>
      readonly held: Drawn
    }) =>
      input.handle.db.transaction((tx) =>
        Effect.gen(function* () {
          const stored = yield* tx
            .select({
              rows: sql<number>`count(*)`,
              end: sql<number | null>`max(${historyEntries.position})`,
            })
            .from(historyEntries)
            .where(eq(historyEntries.taskId, input.task.taskId))
            .get()
          if (
            (stored?.rows ?? 0) !== input.held.rows ||
            (stored?.end ?? null) !== input.held.end
          )
            return false
          for (let at = 0; at < input.rows.length; at += ROWS_PER_INSERT)
            yield* tx
              .insert(historyEntries)
              .values(input.rows.slice(at, at + ROWS_PER_INSERT))
              .run()
          if (
            !sameTaskRow(input.held.row, taskRowOf(input.task, input.audience))
          )
            yield* writeTaskRow(tx, input.task, input.audience)
          return true
        }),
      )

    const remember = (personId: string, held: Drawn) => {
      const key = drawnKey(held.taskId, personId)
      drawn.delete(key)
      drawn.set(key, held)
      while (drawn.size > DRAWN_KEPT) {
        const oldest = drawn.keys().next()
        if (oldest.done === true) break
        drawn.delete(oldest.value)
      }
    }

    const forgetDrawn = (taskId: string) => {
      for (const [key, held] of drawn)
        if (held.taskId === taskId) drawn.delete(key)
    }

    const rewrite = (
      taskId: string,
      content: ReadonlyArray<string> | "all",
    ) => {
      const held = rewritten.get(taskId)
      if (held === "all") return
      if (content === "all") rewritten.set(taskId, "all")
      else rewritten.set(taskId, new Set([...(held ?? []), ...content]))
    }

    const touches = (held: Drawn, content: Set<string> | "all") =>
      content === "all" ||
      [...content].some(
        (digest) =>
          held.mark.order.digests.has(digest) ||
          held.mark.replyContent.has(digest) ||
          held.pending.includes(digest),
      )

    const redrawRewritten = () => {
      const named = new Map(rewritten)
      rewritten.clear()
      if (named.size === 0) return
      for (const [key, held] of drawn)
        for (const taskId of [held.taskId, ...held.mark.tasks]) {
          const content = named.get(taskId)
          if (content === undefined || !touches(held, content)) continue
          drawn.delete(key)
          dirty.add(held.taskId)
          break
        }
    }

    const presentAmong = (digests: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const present = new Set<string>()
        for (let at = 0; at < digests.length; at += DIGESTS_PER_READ)
          for (const row of yield* database.db
            .select({ digest: outerJournalContent.digest })
            .from(outerJournalContent)
            .where(
              inArray(
                outerJournalContent.digest,
                digests.slice(at, at + DIGESTS_PER_READ),
              ),
            )
            .all())
            present.add(row.digest)
        return present
      })

    const stillMissing = (input: {
      readonly items: ReadonlyArray<ConversationItem>
      readonly replies: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const candidates = [
          ...new Set([
            ...input.items.flatMap((item) =>
              contentMissing(item) ? item.entry.content : [],
            ),
            ...input.replies,
          ]),
        ]
        if (candidates.length === 0) return []
        const present = yield* presentAmong(candidates)
        return candidates.filter((digest) => !present.has(digest))
      })

    const drawAfter = (input: {
      readonly taskId: string
      readonly personId: string
      readonly held: Drawn
    }) =>
      Effect.gen(function* () {
        if (
          input.held.pending.length > 0 &&
          (yield* presentAmong(input.held.pending)).size > 0
        )
          return undefined
        const after = yield* transcriptMarkedAfter({
          taskId: input.taskId,
          personId: input.personId,
          mark: input.held.mark,
        })
        if (after === undefined) return undefined
        const appended = transcriptAfter(
          input.held.tail,
          after.source,
          yield* heldElsewhereOf(after.source.items),
        )
        if (appended === undefined) return undefined
        const drawing: Drawing = {
          personId: input.personId,
          sections: appended.sections,
          mark: after.mark,
          tail: appended.tail,
          pending: [
            ...input.held.pending,
            ...(yield* stillMissing({
              items: after.source.items,
              replies: after.missing,
            })),
          ],
          held: input.held,
        }
        return drawing
      })

    const drawWhole = (input: {
      readonly taskId: string
      readonly personId: string
    }) =>
      Effect.gen(function* () {
        const read = yield* transcriptMarkedOf(input)
        const whole = transcriptDrawn(
          read.source,
          yield* heldElsewhereOf(read.source.items),
        )
        const drawing: Drawing = {
          personId: input.personId,
          sections: whole.sections,
          mark: read.mark,
          tail: whole.tail,
          pending: yield* stillMissing({
            items: read.source.items,
            replies: read.missing,
          }),
          held: undefined,
        }
        return drawing
      })

    const unreadable =
      (taskId: string, personId: string) => (cause: Cause.Cause<unknown>) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "A Task's transcript could not be read for a person's history, so its rows there are left as they were.",
              { taskId, personId, cause: Cause.pretty(cause) },
            ).pipe(Effect.as(undefined))

    const readersOf = (spaceId: string) =>
      Effect.gen(function* () {
        const known = roundReaders.get(spaceId)
        if (known !== undefined) return known
        const readers = (yield* spaceStanders(database, spaceId)).map(
          (reader) => reader.contextIdentityId,
        )
        roundReaders.set(spaceId, readers)
        return readers
      })

    const hiddenFrom = (personId: string, rootId: string) =>
      Effect.gen(function* () {
        const key = `${personId}\u0000${rootId}`
        const known = roundHidden.get(key)
        if (known !== undefined) return known
        const hidden = yield* privateRootHiddenFromPerson({ personId, rootId })
        roundHidden.set(key, hidden)
        return hidden
      })

    const drawTask = (taskId: string, whole: boolean) =>
      Effect.gen(function* () {
        const queries = yield* TaskQueryService
        const found = yield* queries.getTaskItem(taskId)
        if (Option.isNone(found)) {
          forgetDrawn(taskId)
          for (const handle of handles.values())
            yield* removeTasks(handle, [taskId])
          return true
        }
        const task = found.value
        const readers = yield* readersOf(task.spaceRef.spaceId)
        const hidden: Array<string> = []
        const visible: Array<string> = []
        for (const personId of readers)
          if (yield* hiddenFrom(personId, task.rootRef.taskId))
            hidden.push(personId)
          else visible.push(personId)
        const readersKey = JSON.stringify([readers, hidden])
        let drawings: Array<Drawing> | undefined = whole ? undefined : []
        for (const personId of visible) {
          if (drawings === undefined) break
          const held = drawn.get(drawnKey(taskId, personId))
          const drawing =
            held === undefined ||
            held.readers !== readersKey ||
            held.spaceId !== task.spaceRef.spaceId
              ? undefined
              : yield* drawAfter({ taskId, personId, held }).pipe(
                  Effect.catchCause(unreadable(taskId, personId)),
                )
          if (drawing === undefined) drawings = undefined
          else drawings.push(drawing)
        }
        if (drawings === undefined) {
          forgetDrawn(taskId)
          drawings = []
          for (const personId of visible) {
            const drawing = yield* drawWhole({ taskId, personId }).pipe(
              Effect.catchCause(unreadable(taskId, personId)),
            )
            if (drawing !== undefined) drawings.push(drawing)
          }
        }
        const everyone =
          hidden.length === 0 && drawings.length === readers.length
        const audience: HistoryAudience = everyone ? "space" : "person"
        const own = new Map(
          drawings.map(
            (drawing) =>
              [
                drawing.personId,
                drawing.sections.filter((section) => section.taskId === taskId),
              ] as const,
          ),
        )
        const counts = new Map<string, number>()
        for (const sections of own.values())
          for (const section of sections) {
            const key = sectionKey(section)
            counts.set(key, (counts.get(key) ?? 0) + 1)
          }
        for (const personId of hidden) {
          drawn.delete(drawnKey(taskId, personId))
          yield* removeTasks(yield* handleOf(personId), [taskId])
        }
        const kept: Array<
          Omit<
            Drawn,
            | "taskId"
            | "spaceId"
            | "readers"
            | "artifacts"
            | "row"
            | "predecessor"
          > & {
            readonly personId: string
          }
        > = []
        for (const drawing of drawings) {
          const handle = yield* handleOf(drawing.personId)
          const rows = (own.get(drawing.personId) ?? []).map((section): Row => {
            const text = redactCredentialTextForModelKeepingLength(section.text)
            return {
              taskId: section.taskId,
              spaceId: task.spaceRef.spaceId,
              entryId: section.entryId,
              position: section.start,
              length: section.text.length,
              at: section.at,
              kind: section.kind,
              author: section.author,
              tool: section.tool,
              heldOn: section.heldOn,
              audience:
                everyone && counts.get(sectionKey(section)) === readers.length
                  ? "space"
                  : "person",
              digest: digestOf(text),
              text,
            }
          })
          const held = drawing.held
          if (held !== undefined) {
            if (!(yield* append({ handle, task, audience, rows, held })))
              return false
          } else yield* write({ handle, task, audience, rows })
          const mark = drawing.mark
          if (mark === undefined) {
            drawn.delete(drawnKey(taskId, drawing.personId))
            continue
          }
          kept.push({
            personId: drawing.personId,
            mark,
            tail: drawing.tail,
            pending: drawing.pending,
            rows: (held?.rows ?? 0) + rows.length,
            end: rows.at(-1)?.position ?? held?.end ?? null,
          })
        }
        const artifacts = yield* refreshArtifacts({
          task,
          audience,
          people: drawings.map((drawing) => drawing.personId),
          held: drawings[0]?.held?.artifacts,
        })
        const known = drawings[0]?.held?.predecessor
        const predecessor =
          known !== undefined
            ? known
            : ((yield* database.db
                .select({
                  from: sql<
                    string | null
                  >`json_extract(${taskRows.forkTurnsJson}, '$.fromTaskId')`,
                })
                .from(taskRows)
                .where(
                  and(eq(taskRows.taskId, taskId), eq(taskRows.rootId, taskId)),
                )
                .get())?.from ?? null)
        for (const { personId, ...state } of kept)
          remember(personId, {
            ...state,
            taskId,
            spaceId: task.spaceRef.spaceId,
            readers: readersKey,
            artifacts,
            row: taskRowOf(task, audience),
            predecessor,
          })
        if (predecessor !== null) dirty.add(predecessor)
        return true
      })

    const refresh = (taskId: string) =>
      drawTask(taskId, false).pipe(
        Effect.flatMap((done) =>
          done ? Effect.void : drawTask(taskId, true).pipe(Effect.asVoid),
        ),
      )

    const rebuildSpace = (spaceId: string) =>
      Effect.gen(function* () {
        const readers = new Set(
          (yield* spaceStanders(database, spaceId)).map(
            (reader) => reader.contextIdentityId,
          ),
        )
        for (const handle of handles.values())
          if (!readers.has(handle.personId)) yield* removeSpace(handle, spaceId)
        for (const personId of readers) yield* handleOf(personId)
        const tasks = yield* database.db
          .select({ taskId: taskRows.taskId })
          .from(taskRows)
          .where(eq(taskRows.spaceId, spaceId))
          .all()
        for (const task of tasks) dirty.add(task.taskId)
      })

    const readChangesAfter = (from: "cursors" | "seen") =>
      Effect.gen(function* () {
        const held =
          from === "seen"
            ? []
            : yield* Effect.forEach([...handles.values()], cursorOf)
        let through: { rowid: number; recordId: string } | undefined
        const now = yield* Clock.currentTimeMillis
        if (seenThrough < 0) seenThrough = yield* newestRecord
        const floor = Math.min(seenThrough, ...held)
        let after = floor
        while (true) {
          const read = yield* database.db
            .select({
              rowid: sql<number>`${outerRecords}.rowid`,
              recordId: outerRecords.recordId,
              spaceId: outerRecords.scopeIdentityId,
              subject: outerRecords.recordRef,
              version: outerRecords.recordSchemaVersion,
              scopeKind: outerRecords.scopeKind,
            })
            .from(outerRecords)
            .where(
              and(gt(sql`${outerRecords}.rowid`, after), recordTakesEffect),
            )
            .orderBy(sql`${outerRecords}.rowid`)
            .limit(RECORDS_PER_READ)
            .all()
          if (read.length === 0) break
          const collectiveIds = [
            ...new Set(
              read
                .filter(
                  (fact) =>
                    fact.scopeKind === "collective" &&
                    (fact.version.startsWith(
                      `${COLLECTIVE_PERSON_SET_KIND}.`,
                    ) ||
                      fact.version.startsWith(
                        `${COLLECTIVE_INVITE_ANSWERED_KIND}.`,
                      )),
                )
                .map((fact) => fact.spaceId),
            ),
          ]
          if (collectiveIds.length > 0) {
            const collectiveSpaces = yield* database.db
              .select({ spaceId: outerUserSpaces.id })
              .from(outerUserSpaces)
              .where(
                and(
                  eq(outerUserSpaces.ownerPrincipalKind, "collective"),
                  inArray(outerUserSpaces.ownerPrincipalId, collectiveIds),
                ),
              )
              .all()
            for (const row of collectiveSpaces) spacesToRebuild.add(row.spaceId)
          }
          const facts = read.filter((fact) => fact.scopeKind === "space")
          for (const spaceId of new Set(facts.map((fact) => fact.spaceId))) {
            if (spacesSeen.has(spaceId)) continue
            spacesSeen.add(spaceId)
            for (const reader of yield* spaceStanders(database, spaceId))
              yield* handleOf(reader.contextIdentityId)
          }
          const subjects = [...new Set(facts.map((fact) => fact.subject))]
          const known = new Set(
            (yield* database.db
              .select({ taskId: taskRows.taskId })
              .from(taskRows)
              .where(inArray(taskRows.taskId, subjects))
              .all()).map((row) => row.taskId),
          )
          for (const fact of facts) {
            if (fact.version.startsWith(`${MEMBERSHIP_KIND}.`))
              spacesToRebuild.add(fact.spaceId)
            else if (known.has(fact.subject)) markChanged([fact.subject], now)
            if (fact.version.startsWith(`${TASK_REWIND_SET}.`))
              rewrite(fact.subject, "all")
          }
          const last = read.at(-1)!
          after = last.rowid
          seenThrough = Math.max(seenThrough, last.rowid)
          through = { rowid: last.rowid, recordId: last.recordId }
          if (read.length < RECORDS_PER_READ) break
        }
        return { through, floor }
      })

    const readChanges = readChangesAfter("cursors")

    const markChanged = (taskIds: Iterable<string>, at: number) => {
      for (const taskId of taskIds) {
        dirty.add(taskId)
        changedAt.set(taskId, at)
      }
    }

    const busy = (taskId: string) =>
      Effect.gen(function* () {
        if ((yield* liveAttemptOf(taskId)) !== undefined) return true
        if (yield* hasUnreadInputs(taskId)) return true
        const held = yield* cachedTaskRow(database, taskId)
        return (
          held !== undefined &&
          !held.row.standing &&
          UNFINISHED_STATUSES.has(held.row.status)
        )
      }).pipe(Effect.provideService(SqliteGatewayDatabase, database))

    const stillBusy = (taskId: string, changed: number) =>
      busySince.get(taskId) === changed
        ? Effect.succeed(true)
        : busy(taskId).pipe(
            Effect.tap((found) =>
              Effect.sync(() => {
                if (found) busySince.set(taskId, changed)
              }),
            ),
          )

    const standing = (taskId: string) =>
      cachedTaskRow(database, taskId).pipe(
        Effect.map((held) => held?.row.standing === true),
      )

    const answerRunning = (taskId: string) =>
      Effect.gen(function* () {
        if ((yield* liveAttemptOf(taskId)) !== undefined) return true
        return yield* hasUnreadInputs(taskId)
      }).pipe(Effect.provideService(SqliteGatewayDatabase, database))

    const searchWaiting = () => waiting > 0

    const turnsStarted = Effect.gen(function* () {
      if (!recordsMoved) return undefined
      recordsMoved = false
      const { through } = yield* readChangesAfter("seen")
      for (const taskId of dirty) {
        if (lookedForTurns.has(taskId)) continue
        lookedForTurns.add(taskId)
        if ((yield* standing(taskId)) && (yield* answerRunning(taskId)))
          answering.add(taskId)
      }
      return through
    })

    const giveWay = Effect.gen(function* () {
      const through = yield* turnsStarted
      const started = yield* Clock.currentTimeMillis
      while (answering.size > 0 && !searchWaiting()) {
        for (const taskId of answering)
          if (!(yield* answerRunning(taskId))) answering.delete(taskId)
        const remaining =
          GIVE_WAY_AT_MOST_MS - ((yield* Clock.currentTimeMillis) - started)
        if (answering.size === 0 || remaining <= 0) break
        yield* Effect.raceFirst(
          attemptWrites.wait(remaining),
          Queue.take(searchWake),
        )
      }
      return through
    })

    const refreshLater = (taskId: string, now: number) =>
      Effect.gen(function* () {
        const since = heldSince.get(taskId) ?? now
        const changed = changedAt.get(taskId) ?? 0
        if (
          waiting === 0 &&
          now - since < HELD_AT_MOST_MS &&
          (yield* stillBusy(taskId, changed))
        ) {
          heldSince.set(taskId, since)
          if (yield* standing(taskId)) answering.add(taskId)
          return true
        }
        heldSince.delete(taskId)
        changedAt.delete(taskId)
        busySince.delete(taskId)
        return false
      })

    const settleChanges = Effect.gen(function* () {
      roundReaders.clear()
      roundHidden.clear()
      lookedForTurns.clear()
      recordsMoved = false
      const initialRead = yield* readChanges
      let through = initialRead.through
      const floor = initialRead.floor
      const gone = [...erased]
      erased.clear()
      if (gone.length > 0) {
        drawn.clear()
        for (const handle of handles.values()) yield* removeTasks(handle, gone)
      }
      const spaces = [...spacesToRebuild]
      spacesToRebuild.clear()
      if (spaces.length > 0) drawn.clear()
      for (const spaceId of spaces) yield* rebuildSpace(spaceId)
      redrawRewritten()
      const held = new Set<string>()
      while (dirty.size > 0) {
        const taskIds = [...dirty]
        dirty.clear()
        for (const taskId of taskIds) {
          if (yield* refreshLater(taskId, yield* Clock.currentTimeMillis)) {
            held.add(taskId)
            continue
          }
          through = (yield* giveWay) ?? through
          yield* refresh(taskId).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A Task's history rows could not be brought up to date; the next change to it tries again.",
                    { taskId, cause: Cause.pretty(cause) },
                  ),
            ),
          )
          yield* Effect.sleep(BETWEEN_REFRESHES)
        }
      }
      for (const taskId of held) dirty.add(taskId)
      const heldBefore = JSON.stringify([...heldTasks])
      heldTasks.clear()
      for (const taskId of held) heldTasks.add(taskId)
      const heldNow = JSON.stringify([...heldTasks])
      let needsReplay = false
      for (const handle of handles.values()) {
        const currentCursor = yield* cursorOf(handle)
        if (currentCursor < floor) {
          needsReplay = true
        }
        const moved =
          through !== undefined &&
          currentCursor >= floor &&
          currentCursor < through.rowid
        const values: Record<string, string> = {}
        if (moved && through !== undefined) {
          values["cursor_rowid"] = String(through.rowid)
          values["cursor_fact"] = through.recordId
        }
        if (heldNow !== heldBefore) {
          values["held_tasks"] = JSON.stringify(
            yield* visibleHeldTasksFor(handle.personId, [...heldTasks]),
          )
        }
        yield* setMeta(handle.db, values)
        if (moved && through !== undefined)
          cursors.set(handle.personId, through.rowid)
      }
      if (needsReplay) yield* Queue.offer(wake, undefined)
      yield* PubSub.publish(settled, undefined)
    })

    const backfillStep = Effect.gen(function* () {
      let worked = false
      for (const handle of handles.values()) {
        if (backfilled.has(handle.personId)) continue
        const meta = yield* metaOf(handle.db)
        const after = meta.get("backfill_after")
        if (after === "done") backfilled.add(handle.personId)
        if (after === undefined || after === "" || after === "done") continue
        const [createdAt, taskId] = decodeBackfillAfter(after)
        const spaces = yield* readableSpaces(handle.personId)
        const next =
          spaces.length === 0
            ? []
            : yield* database.db
                .select({
                  taskId: taskRows.taskId,
                  createdAt: taskRows.createdAt,
                })
                .from(taskRows)
                .where(
                  and(
                    inArray(taskRows.spaceId, spaces),
                    sql`(${taskRows.createdAt}, ${taskRows.taskId}) > (${createdAt}, ${taskId})`,
                  ),
                )
                .orderBy(asc(taskRows.createdAt), asc(taskRows.taskId))
                .limit(BACKFILL_TASKS_PER_STEP)
                .all()
        for (const task of next) {
          yield* giveWay
          yield* refresh(task.taskId).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A Task's history rows could not be filled; the history goes on without them until the Task changes again.",
                    { taskId: task.taskId, cause: Cause.pretty(cause) },
                  ),
            ),
          )
        }
        const last = next.at(-1)
        const left = Math.max(
          0,
          Number(meta.get("backfill_left") ?? "0") - next.length,
        )
        yield* setMeta(handle.db, {
          backfill_after:
            next.length < BACKFILL_TASKS_PER_STEP || last === undefined
              ? "done"
              : JSON.stringify([last.createdAt, last.taskId]),
          backfill_left: String(
            next.length < BACKFILL_TASKS_PER_STEP ? 0 : left,
          ),
          ...(last === undefined ? {} : { filled_through: last.createdAt }),
        })
        worked = true
      }
      return worked
    })

    const people = Effect.gen(function* () {
      const spaces = yield* database.db
        .select({ id: outerUserSpaces.id })
        .from(outerUserSpaces)
        .all()
      const persons = new Set<string>()
      for (const space of spaces)
        for (const reader of yield* spaceStanders(database, space.id))
          persons.add(reader.contextIdentityId)
      return persons
    })

    const everyFileFilled = Effect.gen(function* () {
      for (const personId of yield* people) {
        const meta = yield* metaOf((yield* handleOf(personId)).db)
        if (meta.get("backfill_after") !== "done") return false
      }
      return true
    })

    const clearEarlierIndex = Effect.gen(function* () {
      while (!(yield* everyFileFilled))
        yield* Effect.sleep(EARLIER_INDEX_LOOK_AGAIN)
      while (
        (yield* clearEarlierIndexStep({
          database,
          documents: EARLIER_INDEX_DOCUMENTS_PER_STEP,
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })) > 0
      )
        yield* Effect.sleep(EARLIER_INDEX_STEP_PAUSE)
    }).pipe(
      Effect.tap(() =>
        Effect.logInfo(
          "Every history file is filled, so the search index kept from before the history is cleared.",
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "The search index kept from before the history could not be cleared; it is tried again at the next start.",
              { cause: Cause.pretty(cause) },
            ),
      ),
    )

    const fill = Effect.gen(function* () {
      for (const personId of yield* people) {
        const handle = yield* handleOf(personId)
        yield* backfillStart(handle)
        for (const taskId of decodeHeldTasks(
          (yield* metaOf(handle.db)).get("held_tasks") ?? "[]",
        ))
          dirty.add(taskId)
      }
      if ((yield* earlierIndexState(database)) !== "absent")
        yield* clearEarlierIndex.pipe(Effect.forkScoped)
      const records = yield* PubSub.subscribe(
        yield* recordsChangedHubOf(database),
      )
      const erasures = yield* PubSub.subscribe(
        yield* openTaskErasureHub(database),
      )
      const stale = yield* PubSub.subscribe(
        yield* openHistoryStaleHub(database),
      )
      yield* PubSub.take(stale).pipe(
        Effect.flatMap((announced) =>
          Effect.gen(function* () {
            if (announced.content === "all" || announced.content.length > 0)
              for (const taskId of announced.taskIds)
                rewrite(taskId, announced.content)
            yield* changed(announced.taskIds)
          }),
        ),
        Effect.forever,
        Effect.forkScoped,
      )
      yield* PubSub.take(records).pipe(
        Effect.flatMap(() =>
          Effect.sync(() => {
            recordsMoved = true
          }).pipe(Effect.andThen(Queue.offer(wake, undefined))),
        ),
        Effect.forever,
        Effect.forkScoped,
      )
      yield* PubSub.take(erasures).pipe(
        Effect.flatMap((taskIds) =>
          Effect.gen(function* () {
            for (const taskId of taskIds) erased.add(taskId)
            yield* Queue.offer(wake, undefined)
          }),
        ),
        Effect.forever,
        Effect.forkScoped,
      )
      const round = Effect.gen(function* () {
        yield* Effect.sleep(CHANGES_SETTLE).pipe(
          Effect.raceFirst(Queue.take(urgent)),
        )
        yield* settleChanges
        const backfilling = yield* backfillStep
        if (backfilling) {
          yield* Effect.sleep(BACKFILL_PAUSE)
          return
        }
        yield* Queue.take(wake).pipe(
          Effect.timeoutOption(dirty.size > 0 ? HELD_LOOK_AGAIN : LOOK_AGAIN),
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "The history files could not be brought up to date this round; they are tried again shortly.",
                { cause: Cause.pretty(cause) },
              ).pipe(Effect.andThen(Effect.sleep(LOOK_AGAIN))),
        ),
      )
      yield* round.pipe(asReadOnlySqliteWork, Effect.forever)
    })

    return History.of({
      fileOf,
      changed,
      readableSpaces: (personId) =>
        spacesOf(personId).pipe(
          Effect.mapError(
            unavailable("The Spaces this person reads could not be listed."),
          ),
        ),
      fill: fill.pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logError(
                "The history files stopped being filled; search_history and query_history read what they hold.",
                { cause: Cause.pretty(cause) },
              ),
        ),
        Effect.forkScoped,
        Effect.asVoid,
      ),
    })
  }),
)
