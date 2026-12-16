export * as BunSqliteClient from "./index.js"

import { Database, type Statement as BunStatement } from "bun:sqlite"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { identity } from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import type * as Scheduler from "effect/Scheduler"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as Tracer from "effect/Tracer"
import * as Reactivity from "effect/reactivity/Reactivity"
import * as Client from "effect/sql/SqlClient"
import type { Connection } from "effect/sql/SqlConnection"
import {
  classifySqliteError,
  LockTimeoutError,
  SqlError,
  type SqlErrorReason,
} from "effect/sql/SqlError"
import * as Statement from "effect/sql/Statement"

const ATTR_DB_SYSTEM_NAME = "db.system.name"
const SQLITE_BUSY = 5
const SQLITE_LOCKED = 6

export const TypeId: TypeId = "~@outer/effect-sqlite-bun/BunSqliteClient"
export type TypeId = "~@outer/effect-sqlite-bun/BunSqliteClient"

export type CommittedWritesListener = (tables: ReadonlySet<string>) => void

export interface SqliteClient extends Client.SqlClient {
  readonly [TypeId]: TypeId
  readonly config: SqliteClientConfig
  readonly loadExtension: (path: string) => Effect.Effect<void, SqlError>
  readonly onCommittedWrites: (listener: CommittedWritesListener) => () => void
  readonly onWritesAhead: (listener: CommittedWritesListener) => () => void
  readonly pendingWrites: () => ReadonlySet<string> | null
  readonly pendingWrittenAt: () => ReadonlyMap<string, number> | null
  readonly writeSequence: () => number
}

export const ANY_TABLE = "*"

export const SqliteClient = Context.Service<SqliteClient>(
  "@outer/effect-sqlite-bun/BunSqliteClient",
)

export type SqliteSpanAttributeValue =
  | string
  | number
  | boolean
  | ReadonlyArray<string | number | boolean>

const SqliteTypedArraySchema = Schema.declare<NodeJS.TypedArray>(
  (value): value is NodeJS.TypedArray =>
    ArrayBuffer.isView(value) && !(value instanceof DataView),
)

const SqliteScalarBindingSchema = Schema.Union([
  Schema.String,
  Schema.BigInt,
  SqliteTypedArraySchema,
  Schema.Number,
  Schema.Boolean,
  Schema.Null,
])

const SqliteQueryBindingSchema = Schema.Union([
  SqliteScalarBindingSchema,
  Schema.Record(Schema.String, SqliteScalarBindingSchema),
])

export type SqliteQueryBinding = Schema.Schema.Type<
  typeof SqliteQueryBindingSchema
>

const SqliteQueryBindingsSchema = Schema.Array(SqliteQueryBindingSchema)

type SqliteStatement = BunStatement<SqliteRow>
type SqliteResultValue = string | bigint | number | boolean | null | Uint8Array
type SqliteRow = Record<string, SqliteResultValue>

const STATEMENTS_KEPT = 1024
const LONGEST_KEPT_STATEMENT = 16384
const WRITER_CACHE_SIZE_KIB = 65536
const READER_CACHE_SIZE_KIB = 16384
const MMAP_SIZE_BYTES = 268_435_456
const ANALYSIS_LIMIT = 400

const SqliteDriverErrorDetailsSchema = Schema.Struct({
  errno: Schema.optional(Schema.Number),
  errcode: Schema.optional(Schema.Number),
  message: Schema.optional(Schema.String),
})
type SqliteDriverErrorDetails = Schema.Schema.Type<
  typeof SqliteDriverErrorDetailsSchema
>

const decodeSqliteDriverErrorDetails = Schema.decodeUnknownOption(
  SqliteDriverErrorDetailsSchema,
)

interface SqliteErrorContext {
  readonly message: string
  readonly operation: string
}

type SqliteConnectionParameters = Parameters<Connection["executeRaw"]>[1]

export interface SqliteClientConfig {
  readonly filename: string
  readonly readonly?: boolean | undefined
  readonly create?: boolean | undefined
  readonly readwrite?: boolean | undefined
  readonly disableWAL?: boolean | undefined
  readonly timeout?: number | undefined
  readonly readConnections?: number | undefined
  readonly spanAttributes?:
    | Readonly<Record<string, SqliteSpanAttributeValue>>
    | undefined
  readonly transformResultNames?: ((str: string) => string) | undefined
  readonly transformQueryNames?: ((str: string) => string) | undefined
  readonly beforeExecute?:
    | ((input: SqliteClientBeforeExecuteInput) => Effect.Effect<void>)
    | undefined
}

export interface SqliteClientBeforeExecuteInput {
  readonly sql: string
  readonly params: ReadonlyArray<SqliteQueryBinding>
  readonly operation: "execute" | "executeValues"
}

export const ReadOnlyTransaction = Context.Reference<boolean>(
  "@outer/effect-sqlite-bun/ReadOnlyTransaction",
  { defaultValue: () => false },
)

export const ReadOnlyWork = Context.Reference<boolean>(
  "@outer/effect-sqlite-bun/ReadOnlyWork",
  { defaultValue: () => false },
)

export const TablesRead = Context.Reference<Set<string> | null>(
  "@outer/effect-sqlite-bun/TablesRead",
  { defaultValue: () => null },
)

const READ_TABLE_PATTERN =
  /\b(?:from|join)\s+(?:main\s*\.\s*)?["`[]?([a-z0-9_]+)/g
const tablesNamedBySource = new Map<string, ReadonlyArray<string>>()

function tablesNamed(source: string) {
  const known = tablesNamedBySource.get(source)
  if (known !== undefined) return known
  const tables = [
    ...new Set(
      [...source.toLowerCase().matchAll(READ_TABLE_PATTERN)].flatMap((match) =>
        match[1] === undefined ? [] : [match[1]],
      ),
    ),
  ]
  if (tablesNamedBySource.size >= STATEMENT_KINDS_KEPT)
    tablesNamedBySource.clear()
  tablesNamedBySource.set(source, tables)
  return tables
}

const READ_ONLY_PRAGMAS = new Set([
  "collation_list",
  "compile_options",
  "database_list",
  "foreign_key_check",
  "foreign_key_list",
  "function_list",
  "index_info",
  "index_list",
  "index_xinfo",
  "integrity_check",
  "module_list",
  "quick_check",
  "schema_version",
  "table_info",
  "table_list",
  "table_xinfo",
])

const WRITE_KEYWORD_PATTERN =
  /(?:^|[\s(;,])(alter|attach|begin|commit|create|delete|detach|drop|insert|pragma|reindex|release|replace|rollback|savepoint|update|vacuum)\b/i

const CONNECTION_STATE_PATTERN =
  /\b(?:changes|total_changes|last_insert_rowid)\s*\(|\bdata_version\b|\btemp\s*\.|\bsqlite_temp_/i

function stripLeadingSqlComments(source: string) {
  let sql = source.trimStart()
  while (sql.startsWith("--") || sql.startsWith("/*")) {
    if (sql.startsWith("--")) {
      const end = sql.indexOf("\n")
      sql = end === -1 ? "" : sql.slice(end + 1).trimStart()
      continue
    }
    const end = sql.indexOf("*/")
    sql = end === -1 ? "" : sql.slice(end + 2).trimStart()
  }
  return sql
}

function classifyReadOnlySql(source: string) {
  const sql = stripLeadingSqlComments(source)
  const keyword = /^[a-zA-Z]+/.exec(sql)?.[0]?.toLowerCase()
  if (keyword === undefined) return false
  if (keyword === "select" || keyword === "explain") return true
  if (keyword === "pragma") {
    if (/=/.test(sql)) return false
    const pragma = /^pragma\s+([a-zA-Z_][a-zA-Z0-9_]*)/i
      .exec(sql)?.[1]
      ?.toLowerCase()
    return pragma === undefined ? false : READ_ONLY_PRAGMAS.has(pragma)
  }
  if (keyword === "with") return !WRITE_KEYWORD_PATTERN.test(sql)
  return false
}

type StatementKind = "write" | "read" | "connectionRead"

const statementKindBySource = new Map<string, StatementKind>()
const STATEMENT_KINDS_KEPT = 4096

function statementKind(source: string): StatementKind {
  const known = statementKindBySource.get(source)
  if (known !== undefined) return known
  const kind: StatementKind = !classifyReadOnlySql(source)
    ? "write"
    : CONNECTION_STATE_PATTERN.test(source)
      ? "connectionRead"
      : "read"
  if (statementKindBySource.size >= STATEMENT_KINDS_KEPT)
    statementKindBySource.clear()
  statementKindBySource.set(source, kind)
  return kind
}

export function isReadOnlySql(source: string) {
  return statementKind(source) !== "write"
}

type WriteEffect =
  | { readonly kind: "none" | "begin" | "commit" | "rollback" | "undo" }
  | { readonly kind: "tables"; readonly tables: ReadonlySet<string> }

const NO_WRITE: WriteEffect = { kind: "none" }
const writeEffectBySource = new Map<string, WriteEffect>()

const WRITTEN_TABLE_PATTERN =
  /^(?:insert(?:\s+or\s+[a-z]+)?\s+into|replace\s+into|update(?:\s+or\s+[a-z]+)?|delete\s+from)\s+(?:main\s*\.\s*)?["`[]?([a-z0-9_]+)/

function classifyWriteEffect(source: string): WriteEffect {
  if (statementKind(source) !== "write") return NO_WRITE
  const sql = stripLeadingSqlComments(source).toLowerCase()
  if (/^begin\b/.test(sql)) return { kind: "begin" }
  if (/^(?:commit|end)\b/.test(sql)) return { kind: "commit" }
  if (/^(?:savepoint|release|pragma)\b/.test(sql)) return NO_WRITE
  if (/^rollback\s+to\b/.test(sql)) return { kind: "undo" }
  if (/^rollback\b/.test(sql)) return { kind: "rollback" }
  const table = WRITTEN_TABLE_PATTERN.exec(sql)?.[1]
  if (table === undefined)
    return { kind: "tables", tables: new Set([ANY_TABLE]) }
  return {
    kind: "tables",
    tables: new Set([table, ...writeEventsOf(sql, table)]),
  }
}

const ASSIGNED_COLUMN_PATTERN =
  /(?:"([a-z0-9_]+)"|`([a-z0-9_]+)`|\b([a-z_][a-z0-9_]*))\s*=(?!=)/g

function updatedColumnEvents(table: string, assignments: string) {
  if (/^\s*\(/.test(assignments)) return [`${table}:update:*`]
  const columns = [...assignments.matchAll(ASSIGNED_COLUMN_PATTERN)].flatMap(
    (match) => {
      const column = match[1] ?? match[2] ?? match[3]
      return column === undefined ? [] : [`${table}:update:${column}`]
    },
  )
  return columns.length === 0 ? [`${table}:update:*`] : columns
}

function writeEventsOf(sql: string, table: string): ReadonlyArray<string> {
  if (/^(?:insert|replace)\b/.test(sql)) {
    const replacing = /^(?:replace\b|insert\s+or\s+replace\b)/.test(sql)
    const upserting = /\bon\s+conflict\b[\s\S]*\bdo\s+update\b/.test(sql)
    return [
      `${table}:insert`,
      ...(replacing ? [`${table}:delete`] : []),
      ...(upserting ? [`${table}:update`, `${table}:update:*`] : []),
    ]
  }
  if (/^delete\b/.test(sql)) return [`${table}:delete`]
  const set = /\bset\b/.exec(sql)
  return [
    `${table}:update`,
    ...(set === null
      ? [`${table}:update:*`]
      : updatedColumnEvents(table, sql.slice(set.index + 3))),
  ]
}

function writeEffect(source: string): WriteEffect {
  const known = writeEffectBySource.get(source)
  if (known !== undefined) return known
  const effect = classifyWriteEffect(source)
  if (writeEffectBySource.size >= STATEMENT_KINDS_KEPT)
    writeEffectBySource.clear()
  writeEffectBySource.set(source, effect)
  return effect
}

interface SqliteConnection extends Connection {
  readonly loadExtension: (path: string) => Effect.Effect<void, SqlError>
}

type HeldReservation = { reservation: SqliteConnection | null }

type HeldTransaction = {
  readonly since: number
  readonly span: Option.Option<Tracer.AnySpan>
  slowWaiters: number
  nextToldAtHeldMs: number
}

type ConnectionHolder = { transaction: HeldTransaction | null }

const SLOW_CONNECTION_WAIT = Duration.seconds(5)
const SLOW_TRANSACTION_RETOLD_FROM_MS = 10_000
const SPAN_ATTRIBUTE_TEXT_LIMIT = 200

const THREAD_SLICE_MS = 50

type Restore = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>

let threadSliceStartedAt: number | null = null

const endThreadSlice = () => {
  threadSliceStartedAt = null
}

function threadSliceSpent() {
  const now = performance.now()
  if (threadSliceStartedAt === null) {
    threadSliceStartedAt = now
    setImmediate(endThreadSlice)
    return false
  }
  return now - threadSliceStartedAt > THREAD_SLICE_MS
}

function firstDoublingAbove(heldMs: number, from: number): number {
  return from > heldMs ? from : firstDoublingAbove(heldMs, from * 2)
}

function spanTrail(span: Option.Option<Tracer.AnySpan>) {
  const names: Array<string> = []
  const attributes: Record<string, string | number | boolean> = {}
  let current = Option.getOrUndefined(span)
  while (current !== undefined) {
    if (current._tag === "Span") {
      names.push(current.name)
      for (const [key, value] of current.attributes)
        if (!(key in attributes) && Predicate.isString(value))
          attributes[key] = value.slice(0, SPAN_ATTRIBUTE_TEXT_LIMIT)
        else if (
          !(key in attributes) &&
          (Predicate.isNumber(value) || Predicate.isBoolean(value))
        )
          attributes[key] = value
      current = Option.getOrUndefined(current.parent)
    } else current = undefined
  }
  return { spans: names, attributes }
}

export type StatementTrailLabelListener = (id: number, label: string) => void

export interface StatementTrail {
  readonly buffer: SharedArrayBuffer
  readonly labels: () => ReadonlyArray<readonly [number, string]>
  readonly onLabel: (listener: StatementTrailLabelListener) => () => void
}

export const STATEMENT_TRAIL_WORDS = {
  sequence: 0,
  statement: 1,
  work: 2,
  database: 3,
  rows: 4,
  fiber: 5,
  fiberSlices: 6,
} as const

export const STATEMENT_TRAIL_TIMES = {
  offset: 32,
  startedAt: 0,
  endedAt: 1,
} as const

const TRAIL_LABELS_KEPT = 4096
const TRAIL_LABEL_LENGTH = 400
const SQL_EXECUTE_SPAN = "sql.execute"
const EFFECT_CURRENT_FIBER_KEY = "~effect/Fiber/currentFiber"
const FIBER_WITHOUT_SPAN = "a fiber with no span"

const trailBuffer = new SharedArrayBuffer(
  STATEMENT_TRAIL_TIMES.offset + 2 * Float64Array.BYTES_PER_ELEMENT,
)
const trailWords = new Int32Array(trailBuffer, 0, 7)
const trailTimes = new Float64Array(
  trailBuffer,
  STATEMENT_TRAIL_TIMES.offset,
  2,
)
const trailLabelIds = new Map<string, number>()
const trailLabelListeners = new Set<StatementTrailLabelListener>()
const workLabelBySpan = new WeakMap<Tracer.AnySpan, number>()
let nextTrailLabel = 1
let fiberWithoutSpanLabel = 0

function trailLabel(text: string) {
  const known = trailLabelIds.get(text)
  if (known !== undefined) return known
  if (trailLabelIds.size >= TRAIL_LABELS_KEPT) trailLabelIds.clear()
  const id = nextTrailLabel
  nextTrailLabel += 1
  trailLabelIds.set(text, id)
  const label = text.slice(0, TRAIL_LABEL_LENGTH)
  for (const listener of trailLabelListeners) listener(id, label)
  return id
}

function workLabelText(span: Tracer.AnySpan) {
  const names: Array<string> = []
  let request = ""
  let current: Tracer.AnySpan | undefined = span
  while (current !== undefined && current._tag === "Span") {
    if (current.name !== SQL_EXECUTE_SPAN) names.push(current.name)
    const path = current.attributes.get("http.path")
    if (request === "" && Predicate.isString(path)) {
      const method = current.attributes.get("http.method")
      request = `${Predicate.isString(method) ? `${method} ` : ""}${path} `
    }
    current = Option.getOrUndefined(current.parent)
  }
  return `${request}${names.reverse().join(" > ")}`
}

function workLabel(span: Tracer.AnySpan | undefined) {
  if (span === undefined) return 0
  const known = workLabelBySpan.get(span)
  if (known !== undefined) return known
  const id = trailLabel(workLabelText(span))
  workLabelBySpan.set(span, id)
  return id
}

function noteStatementStarted(
  statementLabel: number,
  database: number,
  span: Tracer.AnySpan | undefined,
) {
  trailWords[STATEMENT_TRAIL_WORDS.statement] = statementLabel
  trailWords[STATEMENT_TRAIL_WORDS.work] = workLabel(span)
  trailWords[STATEMENT_TRAIL_WORDS.database] = database
  trailWords[STATEMENT_TRAIL_WORDS.rows] = -1
  trailTimes[STATEMENT_TRAIL_TIMES.startedAt] = Date.now()
  Atomics.add(trailWords, STATEMENT_TRAIL_WORDS.sequence, 1)
}

function noteStatementEnded(rows: number) {
  trailWords[STATEMENT_TRAIL_WORDS.rows] = rows
  trailTimes[STATEMENT_TRAIL_TIMES.endedAt] = Date.now()
  Atomics.add(trailWords, STATEMENT_TRAIL_WORDS.sequence, 1)
}

type RunningFiber = Fiber.Fiber<unknown, unknown>

const fiberSpan = (fiber: RunningFiber) =>
  Context.getOrUndefined(fiber.context, Tracer.ParentSpan)

interface FiberContextOwner {
  setContext?: (this: RunningFiber, context: Context.Context<never>) => void
}

function noteFiberSpan(fiber: RunningFiber | undefined) {
  if (fiber === undefined) {
    trailWords[STATEMENT_TRAIL_WORDS.fiber] = 0
    return false
  }
  const span = fiberSpan(fiber)
  if (span !== undefined)
    trailWords[STATEMENT_TRAIL_WORDS.fiber] = workLabel(span)
  else {
    if (fiberWithoutSpanLabel === 0)
      fiberWithoutSpanLabel = trailLabel(FIBER_WITHOUT_SPAN)
    trailWords[STATEMENT_TRAIL_WORDS.fiber] = fiberWithoutSpanLabel
  }
  return true
}

function noteFiberSlice(fiber: RunningFiber | undefined) {
  if (noteFiberSpan(fiber))
    Atomics.add(trailWords, STATEMENT_TRAIL_WORDS.fiberSlices, 1)
}

function followFiberContext(isRunning: (fiber: RunningFiber) => boolean) {
  const fiber = Fiber.getCurrent()
  if (fiber === undefined) return () => {}
  const owner: FiberContextOwner = Object.getPrototypeOf(fiber)
  const setContext = owner.setContext
  if (setContext === undefined) return () => {}
  owner.setContext = function followed(context) {
    setContext.call(this, context)
    if (isRunning(this)) noteFiberSpan(this)
  }
  return () => {
    owner.setContext = setContext
  }
}

export function watchFiberSlices() {
  let current: RunningFiber | undefined = Fiber.getCurrent()
  Object.defineProperty(globalThis, EFFECT_CURRENT_FIBER_KEY, {
    configurable: true,
    get: () => current,
    set: (fiber: RunningFiber | undefined) => {
      current = fiber
      noteFiberSlice(fiber)
    },
  })
  const stopFollowing = followFiberContext((fiber) => fiber === current)
  noteFiberSlice(current)
  return () => {
    stopFollowing()
    Object.defineProperty(globalThis, EFFECT_CURRENT_FIBER_KEY, {
      configurable: true,
      enumerable: true,
      writable: true,
      value: current,
    })
    trailWords[STATEMENT_TRAIL_WORDS.fiber] = 0
  }
}

export const statementTrail: StatementTrail = {
  buffer: trailBuffer,
  labels: () =>
    [...trailLabelIds].map(
      ([text, id]) => [id, text.slice(0, TRAIL_LABEL_LENGTH)] as const,
    ),
  onLabel: (listener) => {
    trailLabelListeners.add(listener)
    return () => {
      trailLabelListeners.delete(listener)
    }
  },
}

interface ConnectionLock {
  readonly takeIfAvailable: Effect.Effect<boolean>
  readonly take: Effect.Effect<void>
  readonly release: Effect.Effect<void>
}

type ConnectionWaiter = { handed: boolean; readonly wake: () => void }

function makeConnectionLock(): ConnectionLock {
  let held = false
  const waiting: Array<ConnectionWaiter> = []
  const handOn = (dispatcher: Scheduler.SchedulerDispatcher) => {
    const next = waiting.shift()
    if (next === undefined) {
      held = false
      return
    }
    next.handed = true
    dispatcher.scheduleTask(next.wake, 0)
  }
  return {
    takeIfAvailable: Effect.sync(() => {
      if (held) return false
      held = true
      return true
    }),
    take: Effect.withFiber(() => {
      if (!held) {
        held = true
        return Effect.void
      }
      return Effect.callback<void>((resume) => {
        const waiter: ConnectionWaiter = {
          handed: false,
          wake: () => resume(Effect.void),
        }
        waiting.push(waiter)
        return Effect.withFiber((fiber) =>
          Effect.sync(() => {
            if (waiter.handed) handOn(fiber.currentDispatcher)
            else {
              const at = waiting.indexOf(waiter)
              if (at >= 0) waiting.splice(at, 1)
            }
          }),
        )
      })
    }),
    release: Effect.withFiber((fiber) =>
      Effect.sync(() => handOn(fiber.currentDispatcher)),
    ),
  }
}

function takeConnectionNamingHolder(
  lock: ConnectionLock,
  holder: ConnectionHolder,
  restore: Restore,
) {
  const reportSlowWait = Effect.gen(function* () {
    const waiter = spanTrail(yield* Effect.option(Effect.currentSpan))
    const transaction = holder.transaction
    if (transaction === null)
      return yield* Effect.logWarning(
        "A database statement has waited 5 seconds for the database connection, which a single statement holds.",
        { waiter, holder: null },
      )
    transaction.slowWaiters += 1
    for (;;) {
      if (holder.transaction !== transaction) return yield* Effect.void
      const heldMs = (yield* Clock.currentTimeMillis) - transaction.since
      if (heldMs >= transaction.nextToldAtHeldMs) {
        transaction.nextToldAtHeldMs = firstDoublingAbove(
          heldMs,
          SLOW_TRANSACTION_RETOLD_FROM_MS,
        )
        yield* Effect.logWarning(
          "An open transaction holds the database connection while statements wait for it; every other statement waits behind it until the transaction ends. This is told when a statement has waited 5 seconds and again each time the hold doubles.",
          {
            waiter,
            holder: {
              heldMs,
              slowWaiters: transaction.slowWaiters,
              ...spanTrail(transaction.span),
            },
          },
        )
      }
      yield* Effect.sleep(
        Duration.millis(Math.max(1, transaction.nextToldAtHeldMs - heldMs)),
      )
    }
  })
  const slowWaitMs = Duration.toMillis(SLOW_CONNECTION_WAIT)
  return Effect.flatMap(lock.takeIfAvailable, (taken) =>
    taken
      ? Effect.void
      : Effect.withFiber<void>((fiber) => {
          let reportFiber: Fiber.Fiber<void> | undefined
          let acquired = false
          const timer = setTimeout(() => {
            reportFiber = Effect.runForkWith(fiber.context)(reportSlowWait)
          }, slowWaitMs)
          timer.unref()
          return Effect.tap(restore(lock.take), () =>
            Effect.sync(() => {
              acquired = true
            }),
          ).pipe(
            Effect.onInterrupt(() => (acquired ? lock.release : Effect.void)),
            Effect.ensuring(
              Effect.sync(() => {
                clearTimeout(timer)
                reportFiber?.interruptUnsafe()
              }),
            ),
          )
        }),
  )
}

function sqliteDriverErrorDetails(
  cause: unknown,
): SqliteDriverErrorDetails | undefined {
  return Option.getOrUndefined(decodeSqliteDriverErrorDetails(cause))
}

function classifyBunSqliteError(
  cause: unknown,
  options: SqliteErrorContext,
): SqlErrorReason {
  const reason = classifySqliteError(cause, options)
  if (reason._tag !== "UnknownError") return reason

  const details = sqliteDriverErrorDetails(cause)
  const code = details?.errno ?? details?.errcode
  const message = details?.message?.toLowerCase()
  if (
    code === SQLITE_BUSY ||
    code === SQLITE_LOCKED ||
    message?.includes("database is locked") ||
    message?.includes("database is busy")
  ) {
    return new LockTimeoutError({ cause, ...options })
  }

  return reason
}

function sqlError(cause: unknown, options: SqliteErrorContext) {
  return new SqlError({
    reason: classifyBunSqliteError(cause, options),
  })
}

function isScalarSqliteBinding(value: unknown): value is SqliteQueryBinding {
  return (
    value === null ||
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBigInt(value) ||
    Predicate.isBoolean(value)
  )
}

function decodeSqliteQueryBindings(
  params: SqliteConnectionParameters,
): Effect.Effect<ReadonlyArray<SqliteQueryBinding>, SqlError> {
  if (params.every(isScalarSqliteBinding)) return Effect.succeed(params)
  return Schema.decodeUnknownEffect(SqliteQueryBindingsSchema)(params).pipe(
    Effect.mapError((cause) =>
      sqlError(cause, {
        message: "Unsupported SQLite query bindings",
        operation: "bind",
      }),
    ),
  )
}

function busyTimeout(timeout: number | undefined): number | undefined {
  if (timeout === undefined) return undefined
  if (!Number.isFinite(timeout) || timeout < 0) return 0
  return Math.trunc(timeout)
}

type ConnectionRole = "writer" | "reader"

type PooledReader = { readonly connection: SqliteConnection }

type ReaderPool = {
  readonly tryTake: Effect.Effect<Option.Option<PooledReader>>
  readonly give: (reader: PooledReader) => Effect.Effect<void>
}

function readConnectionCount(options: SqliteClientConfig) {
  if (options.readonly === true || options.disableWAL === true) return 0
  if (options.filename === ":memory:" || options.filename === "") return 0
  return Math.max(0, Math.trunc(options.readConnections ?? 0))
}

function makeReaderPool(
  size: number,
  open: Effect.Effect<SqliteConnection, SqlError>,
) {
  return Effect.sync((): ReaderPool => {
    const idle: Array<PooledReader> = []
    let opened = 0
    return {
      tryTake: Effect.suspend(() => {
        const reader = idle.pop()
        if (reader !== undefined) return Effect.succeedSome(reader)
        if (opened >= size) return Effect.succeedNone
        opened += 1
        return open.pipe(
          Effect.map((connection) => Option.some({ connection })),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              opened -= 1
            }),
          ),
          Effect.catch(() =>
            Effect.sync(() => {
              opened -= 1
              return Option.none<PooledReader>()
            }),
          ),
        )
      }),
      give: (reader) =>
        Effect.sync(() => {
          idle.push(reader)
        }),
    }
  })
}

const WAL_SYNC_DELAY_MS = 1_000
const WAL_RESTART_HOLD_MS = 1_000
const WAL_CHECKPOINT_CLOSE_WAIT = Duration.seconds(2)
const WAL_CHECKPOINT_ANSWER_DEADLINE_MS = 30_000
const WAL_AUTOCHECKPOINT_PAGES = 1_000
const WAL_BACKFILL_FRAMES = 4_000
const WAL_BACKFILL_QUIET_MS = 30_000
const WAL_RESTART_FRAMES = 2 * WAL_BACKFILL_FRAMES
const DARWIN_SYSTEM_LIBRARY = "/usr/lib/libSystem.B.dylib"
const DARWIN_BARRIER_FSYNC = 85

const walCheckpointWorkerSource = `
import { Database } from "bun:sqlite"
import { dlopen, FFIType } from "bun:ffi"
import { closeSync, fsyncSync, openSync, readSync } from "node:fs"
let settings = null
let database = null
let pinner = null
let pinned = false
let restartDue = false
let committedSince = false
let timer = null
let quiet = null
let holding = null
let shm = null
let logSync
const header = new Uint8Array(100)
const words = new Uint32Array(header.buffer)
const closeShm = () => {
  if (shm === null) return
  const fd = shm
  shm = null
  try {
    closeSync(fd)
  } catch {}
}
const readHeader = () => {
  try {
    shm ??= openSync(settings.filename + "-shm", "r")
    return readSync(shm, header, 0, 100, 0) === 100
  } catch {
    closeShm()
    return false
  }
}
const open = () => {
  if (database === null) {
    database = new Database(settings.filename, { readwrite: true, create: false })
    database.exec("PRAGMA busy_timeout = " + settings.busyTimeoutMs)
  }
  pinner ??= new Database(settings.filename, { readwrite: true, create: false })
}
const pin = () => {
  pinner.exec("BEGIN")
  pinned = true
  pinner.query("SELECT count(*) FROM sqlite_master").get()
}
const unpin = () => {
  if (!pinned) return
  pinned = false
  pinner.exec("COMMIT")
}
const backfill = () => {
  const [, frames, backfilled] = database.query("PRAGMA wal_checkpoint(PASSIVE)").values()[0]
  return { frames: Number(frames), backfilled: Number(backfilled) }
}
const fail = (cause) => {
  try {
    unpin()
  } catch {}
  postMessage({ kind: "failed", message: String(cause) })
}
const makeLogSync = () => {
  if (settings.platform !== "darwin")
    return (descriptor) => {
      fsyncSync(descriptor)
      return true
    }
  try {
    const system = dlopen(settings.systemLibrary, {
      fcntl: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    })
    return (descriptor) => system.symbols.fcntl(descriptor, settings.barrierFsync) === 0
  } catch {
    return null
  }
}
const syncLog = () => {
  logSync ??= makeLogSync()
  if (logSync === null) return false
  let descriptor
  try {
    descriptor = openSync(settings.filename + "-wal", "r")
  } catch {
    return false
  }
  try {
    return logSync(descriptor)
  } catch {
    return false
  } finally {
    closeSync(descriptor)
  }
}
const stopQuiet = () => {
  if (quiet !== null) clearTimeout(quiet)
  quiet = null
}
const letGo = () => {
  if (holding !== null) clearTimeout(holding)
  holding = null
}
const checkpoint = () => {
  if (timer !== null) clearTimeout(timer)
  timer = null
  stopQuiet()
  committedSince = false
  try {
    open()
    unpin()
    pin()
    const log = backfill()
    restartDue = log.frames > 0 && log.backfilled === log.frames
    if (!restartDue) unpin()
    else holding = setTimeout(release, settings.holdMs)
    postMessage({ kind: "checkpointed", frames: log.frames, restartDue })
  } catch (cause) {
    fail(cause)
  }
}
const logFrames = () => (readHeader() ? words[4] : settings.restartFrames)
const tick = () => {
  if (timer !== null) clearTimeout(timer)
  timer = null
  if (logFrames() >= settings.frames || !syncLog()) {
    checkpoint()
    return
  }
  stopQuiet()
  quiet = setTimeout(checkpoint, settings.quietMs)
  postMessage({ kind: "synced" })
}
const arm = () => {
  if (logFrames() >= settings.restartFrames) checkpoint()
  else if (timer === null) timer = setTimeout(tick, settings.delayMs)
}
const release = () => {
  holding = null
  if (!restartDue) return
  try {
    unpin()
  } catch (cause) {
    fail(cause)
    return
  }
  restartDue = false
  if (committedSince) arm()
}
const backfilled = () => readHeader() && words[4] > 0 && words[24] === words[4]
const restart = (long) => {
  letGo()
  try {
    open()
    unpin()
    if (long) backfill()
    const restarting = backfilled()
    if (restarting) {
      database.exec("BEGIN IMMEDIATE")
      try {
        const [[version]] = database.query("PRAGMA user_version").values()
        database.exec("PRAGMA user_version = " + Number(version))
        database.exec("COMMIT")
      } catch (cause) {
        if (database.inTransaction) database.exec("ROLLBACK")
        throw cause
      }
    }
    restartDue = false
    postMessage({ kind: "restarted", restarted: restarting && !backfilled() })
    if (committedSince) arm()
  } catch (cause) {
    fail(cause)
  }
}
self.onmessage = (event) => {
  const message = event.data
  if (message.kind === "start") settings = message
  else if (message.kind === "committed") {
    if (settings === null) return
    stopQuiet()
    if (restartDue) committedSince = true
    else arm()
  } else if (message.kind === "restart") restart(message.long === true)
  else if (message.kind === "close") {
    if (timer !== null) clearTimeout(timer)
    timer = null
    stopQuiet()
    letGo()
    try {
      unpin()
    } catch {}
    try {
      database?.close()
    } catch {}
    try {
      pinner?.close()
    } catch {}
    closeShm()
    database = null
    pinner = null
    postMessage({ kind: "closed" })
  }
}
`

type WalCheckpointer = {
  readonly committed: () => void
  readonly onFailure: (fallBack: (reason: string) => void) => void
}

type WalCheckpointMessage = {
  readonly kind: "checkpointed" | "synced" | "restarted" | "failed" | "closed"
  readonly message?: string
  readonly frames?: number
  readonly restartDue?: boolean
}

const closeWalCheckpointWorker = (worker: Worker) =>
  Effect.callback<void>((resume) => {
    worker.addEventListener(
      "message",
      (event: MessageEvent<WalCheckpointMessage>) => {
        if (event.data.kind === "closed") resume(Effect.void)
      },
    )
    worker.postMessage({ kind: "close" })
  }).pipe(
    Effect.timeoutOption(WAL_CHECKPOINT_CLOSE_WAIT),
    Effect.ensuring(Effect.sync(() => worker.terminate())),
    Effect.asVoid,
  )

const makeWalCheckpointer = (
  filename: string,
  busyTimeoutMs: number,
  whileWriterHeld: (restart: Effect.Effect<void>) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const services = yield* Effect.context()
    let stopping = false
    let finishRestart: (() => void) | null = null
    let restarting: Fiber.Fiber<void> | undefined
    let workerUrl: string | null = null
    const revokeWorkerUrl = () => {
      if (workerUrl === null) return
      const url = workerUrl
      workerUrl = null
      try {
        URL.revokeObjectURL(url)
      } catch {}
    }
    const worker = yield* Effect.acquireRelease(
      Effect.try(() => {
        workerUrl = URL.createObjectURL(
          new Blob([walCheckpointWorkerSource], {
            type: "application/javascript",
          }),
        )
        try {
          const started = new Worker(workerUrl)
          started.postMessage({
            kind: "start",
            filename,
            delayMs: WAL_SYNC_DELAY_MS,
            holdMs: WAL_RESTART_HOLD_MS,
            frames: WAL_BACKFILL_FRAMES,
            restartFrames: WAL_RESTART_FRAMES,
            quietMs: WAL_BACKFILL_QUIET_MS,
            platform: process.platform,
            systemLibrary: DARWIN_SYSTEM_LIBRARY,
            barrierFsync: DARWIN_BARRIER_FSYNC,
            busyTimeoutMs,
          })
          return started
        } catch (cause) {
          revokeWorkerUrl()
          throw cause
        }
      }),
      (started) =>
        Effect.suspend(() => {
          stopping = true
          finishRestart?.()
          return Effect.andThen(
            restarting === undefined
              ? Effect.void
              : Fiber.interrupt(restarting),
            closeWalCheckpointWorker(started).pipe(
              Effect.ensuring(Effect.sync(revokeWorkerUrl)),
            ),
          )
        }),
    )
    let armed = false
    let commitsWhileArmed = 0
    let restartDue = false
    let restartQuiet = false
    let notifiedRestart = false
    let failure: string | null = null
    let deadline: ReturnType<typeof setTimeout> | null = null
    let restartDeadline: ReturnType<typeof setTimeout> | null = null
    let fallBack: ((reason: string) => void) | undefined
    const settle = () => {
      armed = false
      commitsWhileArmed = 0
      if (deadline !== null) clearTimeout(deadline)
      deadline = null
    }
    const settleRestart = () => {
      restartDue = false
      restartQuiet = false
      notifiedRestart = false
      if (restartDeadline !== null) clearTimeout(restartDeadline)
      restartDeadline = null
      const finish = finishRestart
      finishRestart = null
      finish?.()
    }
    const fail = (reason: string) => {
      if (failure !== null || stopping) return
      failure = reason
      settle()
      settleRestart()
      worker.terminate()
      fallBack?.(reason)
    }
    const restart = (long: boolean) =>
      Effect.callback<void>((resume) => {
        if (failure !== null || stopping || !restartDue) {
          settleRestart()
          resume(Effect.void)
          return
        }
        finishRestart = () => resume(Effect.void)
        restartDeadline = setTimeout(
          () =>
            fail(
              `the worker did not restart the log within ${WAL_CHECKPOINT_ANSWER_DEADLINE_MS} ms`,
            ),
          WAL_CHECKPOINT_ANSWER_DEADLINE_MS,
        )
        restartDeadline.unref()
        worker.postMessage({ kind: "restart", long })
      })
    const dueRestart = (long: boolean) => {
      if (failure !== null || stopping) return
      if (!long) restartQuiet = true
      if (restartDue) return
      restartDue = true
      restarting = Effect.runForkWith(services)(whileWriterHeld(restart(long)))
    }
    worker.addEventListener(
      "message",
      (event: MessageEvent<WalCheckpointMessage>) => {
        if (event.data.kind === "checkpointed") {
          settle()
          if (event.data.restartDue === true) dueRestart(false)
          else if ((event.data.frames ?? 0) >= WAL_RESTART_FRAMES)
            dueRestart(true)
        } else if (event.data.kind === "synced") settle()
        else if (event.data.kind === "restarted") settleRestart()
        else if (event.data.kind === "failed")
          fail(event.data.message ?? "the checkpoint failed")
      },
    )
    worker.addEventListener("error", (event: ErrorEvent) =>
      fail(event.message || "the worker failed"),
    )
    worker.addEventListener("messageerror", () =>
      fail("the worker sent an unreadable message"),
    )
    worker.addEventListener("close", () => fail("the worker exited"))
    return {
      committed: () => {
        if (failure !== null) return
        if (restartQuiet) {
          if (!notifiedRestart) {
            notifiedRestart = true
            worker.postMessage({ kind: "committed" })
          }
          return
        }
        if (armed) {
          commitsWhileArmed += 1
          if (commitsWhileArmed >= 256) {
            commitsWhileArmed = 0
            worker.postMessage({ kind: "committed" })
          }
          return
        }
        armed = true
        commitsWhileArmed = 0
        worker.postMessage({ kind: "committed" })
        deadline = setTimeout(
          () =>
            fail(
              `the worker did not confirm a checkpoint within ${WAL_CHECKPOINT_ANSWER_DEADLINE_MS} ms`,
            ),
          WAL_CHECKPOINT_ANSWER_DEADLINE_MS,
        )
        deadline.unref()
      },
      onFailure: (run) => {
        fallBack = run
        if (failure !== null) run(failure)
      },
    } satisfies WalCheckpointer
  })

export const make = (
  options: SqliteClientConfig,
): Effect.Effect<SqliteClient, SqlError, Scope.Scope | Reactivity.Reactivity> =>
  Effect.gen(function* () {
    const services = yield* Effect.context()
    const compiler = Statement.makeCompilerSqlite(options.transformQueryNames)
    const transformRows = options.transformResultNames
      ? Statement.defaultTransforms(options.transformResultNames).array
      : undefined

    const writeListeners = new Set<CommittedWritesListener>()
    const announce = (tables: ReadonlySet<string>) => {
      for (const listener of writeListeners) listener(tables)
    }
    const aheadListeners = new Set<CommittedWritesListener>()
    const announceAhead = (tables: ReadonlySet<string>) => {
      for (const listener of aheadListeners) listener(tables)
    }
    let written: Set<string> | null = null
    let writtenAt: Map<string, number> | null = null
    let writeSequence = 0
    const connectionInTransaction = new WeakMap<Connection, () => boolean>()
    const makeConnection = Effect.fnUntraced(function* (
      role: ConnectionRole,
      checkpointer?: WalCheckpointer,
    ) {
      const openHandle = (safeIntegers: boolean) =>
        role === "reader"
          ? new Database(options.filename, {
              readwrite: true,
              create: false,
              safeIntegers,
              strict: true,
            })
          : new Database(options.filename, {
              readonly: options.readonly,
              create: options.create,
              readwrite: options.readwrite,
              safeIntegers,
              strict: true,
            })
      const isFileBacked =
        options.filename !== ":memory:" && options.filename !== ""
      const configureHandle = (handle: Database) => {
        const timeout = busyTimeout(options.timeout)
        if (timeout !== undefined)
          handle.exec(`PRAGMA busy_timeout = ${timeout};`)
        if (role === "reader") handle.exec("PRAGMA query_only = ON;")
        else if (options.disableWAL !== true && options.readonly !== true)
          handle.exec("PRAGMA journal_mode = WAL;")
        handle.exec("PRAGMA temp_store = MEMORY;")
        if (isFileBacked) {
          handle.exec(
            `PRAGMA cache_size = -${role === "reader" ? READER_CACHE_SIZE_KIB : WRITER_CACHE_SIZE_KIB};`,
          )
          handle.exec(`PRAGMA mmap_size = ${MMAP_SIZE_BYTES};`)
          if (role === "writer" && options.readonly !== true)
            handle.exec(`PRAGMA analysis_limit = ${ANALYSIS_LIMIT};`)
        }
        if (checkpointer !== undefined)
          handle.exec("PRAGMA wal_autocheckpoint = 0;")
      }
      const db = yield* Effect.try({
        try: () => openHandle(false),
        catch: (cause) =>
          sqlError(cause, {
            message: "Failed to open SQLite database",
            operation: "open",
          }),
      })
      yield* Effect.try({
        try: () => configureHandle(db),
        catch: (cause) => {
          if (
            isFileBacked &&
            role === "writer" &&
            options.readonly !== true &&
            !db.inTransaction
          ) {
            try {
              db.exec("PRAGMA optimize;")
            } catch {}
          }
          try {
            db.close()
          } catch {}
          return sqlError(cause, {
            message: "Failed to configure SQLite database",
            operation: "configure",
          })
        },
      })
      let safeIntegersDb: Database | null = null
      const databaseLabel = trailLabel(`${options.filename} ${role}`)
      const statements = new Map<
        string,
        { readonly statement: SqliteStatement; readonly label: number }
      >()
      let closed = false
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed = true
          for (const entry of statements.values()) {
            try {
              entry.statement.finalize()
            } catch {}
          }
          statements.clear()
          if (safeIntegersDb !== null) {
            const handle = safeIntegersDb
            safeIntegersDb = null
            try {
              handle.close()
            } catch {}
          }
          if (
            isFileBacked &&
            role === "writer" &&
            options.readonly !== true &&
            !db.inTransaction
          ) {
            try {
              db.exec("PRAGMA optimize;")
            } catch {}
          }
          try {
            db.close()
          } catch {}
        }),
      )
      checkpointer?.onFailure((reason) => {
        if (closed) return
        Effect.runForkWith(services)(
          Effect.try(() =>
            db.exec(`PRAGMA wal_autocheckpoint = ${WAL_AUTOCHECKPOINT_PAGES};`),
          ).pipe(
            Effect.andThen(
              Effect.logWarning(
                "SQLite checkpoints its log on the Gateway's thread again because the checkpoint worker stopped.",
                { database: options.filename, reason },
              ),
            ),
            Effect.ignore,
          ),
        )
      })

      const beforeExecute = (
        sql: string,
        params: ReadonlyArray<SqliteQueryBinding>,
        operation: SqliteClientBeforeExecuteInput["operation"],
      ) =>
        options.beforeExecute
          ? options.beforeExecute({ sql, params, operation })
          : Effect.void

      const keptStatement = (sql: string) => {
        const kept = statements.get(sql)
        if (kept !== undefined) {
          statements.delete(sql)
          statements.set(sql, kept)
          return kept
        }
        const entry = {
          statement: db.prepare<SqliteRow, SqliteQueryBinding[]>(sql),
          label: trailLabel(sql),
        }
        statements.set(sql, entry)
        if (statements.size > STATEMENTS_KEPT) {
          const oldest = statements.entries().next()
          if (oldest.done !== true) {
            statements.delete(oldest.value[0])
            oldest.value[1].statement.finalize()
          }
        }
        return entry
      }

      const withStatement = <A>(
        sql: string,
        operation: SqliteClientBeforeExecuteInput["operation"],
        read: (statement: SqliteStatement) => A,
      ) =>
        Effect.withFiber<A, SqlError>((fiber) => {
          const reading = Context.get(fiber.context, TablesRead)
          if (reading !== null)
            for (const table of tablesNamed(sql)) reading.add(table)
          const safeIntegers = Context.get(fiber.context, Client.SafeIntegers)
          const kept = !safeIntegers && sql.length <= LONGEST_KEPT_STATEMENT
          let statement: SqliteStatement
          let statementLabel: number
          try {
            if (kept) {
              const entry = keptStatement(sql)
              statement = entry.statement
              statementLabel = entry.label
            } else if (safeIntegers && isFileBacked) {
              if (db.inTransaction) {
                throw new Error(
                  "SafeIntegers cannot switch to a separate SQLite handle inside an active transaction",
                )
              }
              if (safeIntegersDb === null) {
                const handle = openHandle(true)
                try {
                  configureHandle(handle)
                } catch (configureCause) {
                  try {
                    handle.close()
                  } catch {}
                  throw configureCause
                }
                safeIntegersDb = handle
              }
              statement = safeIntegersDb.prepare<
                SqliteRow,
                SqliteQueryBinding[]
              >(sql)
              statementLabel = trailLabel(sql)
            } else {
              statement = db.prepare<SqliteRow, SqliteQueryBinding[]>(sql)
              statementLabel = trailLabel(sql)
            }
          } catch (cause) {
            noteStatementStarted(
              trailLabel(sql),
              databaseLabel,
              fiberSpan(fiber),
            )
            noteStatementEnded(-1)
            return Effect.fail(
              sqlError(cause, {
                message: "Failed to prepare statement",
                operation,
              }),
            )
          }
          noteStatementStarted(statementLabel, databaseLabel, fiberSpan(fiber))
          let rows = -1
          try {
            const result = read(statement)
            if (Array.isArray(result)) rows = result.length
            return Effect.succeed(result)
          } catch (cause) {
            return Effect.fail(
              sqlError(cause, {
                message: "Failed to execute statement",
                operation,
              }),
            )
          } finally {
            if (!kept) statement.finalize()
            noteStatementEnded(rows)
          }
        })

      const checkpointed = () => {
        checkpointer?.committed()
      }
      const noteWriteEffect = (effect: WriteEffect) => {
        switch (effect.kind) {
          case "none":
            return
          case "begin":
            written = new Set()
            writtenAt = new Map()
            return
          case "rollback":
            written = null
            writtenAt = null
            return
          case "undo":
            writeSequence += 1
            writtenAt?.set(ANY_TABLE, writeSequence)
            return
          case "commit": {
            const committed = written
            written = null
            writtenAt = null
            if (committed !== null && committed.size > 0) {
              checkpointed()
              announce(committed)
            }
            return
          }
          case "tables":
            if (written === null) {
              checkpointed()
              announce(effect.tables)
            } else {
              writeSequence += 1
              for (const table of effect.tables) {
                written.add(table)
                writtenAt?.set(table, writeSequence)
              }
            }
        }
      }
      const writeAheadEffect = (effect: WriteEffect) => {
        if (effect.kind === "commit") {
          if (written !== null && written.size > 0) announceAhead(written)
        } else if (effect.kind === "tables" && written === null)
          announceAhead(effect.tables)
      }
      const noted = <A>(sql: string, statement: Effect.Effect<A, SqlError>) => {
        if (role !== "writer") return statement
        const effect = writeEffect(sql)
        if (effect.kind === "none") return statement
        return Effect.suspend(() => {
          writeAheadEffect(effect)
          return Effect.tap(statement, () =>
            Effect.sync(() => {
              noteWriteEffect(effect)
            }),
          )
        })
      }

      const run = (sql: string, params: SqliteConnectionParameters = []) =>
        Effect.flatMap(decodeSqliteQueryBindings(params), (bindings) =>
          Effect.andThen(
            beforeExecute(sql, bindings, "execute"),
            noted(
              sql,
              withStatement(sql, "execute", (statement) =>
                statement.all(...bindings),
              ),
            ),
          ),
        )

      const runValues = (
        sql: string,
        params: SqliteConnectionParameters = [],
      ) =>
        Effect.flatMap(decodeSqliteQueryBindings(params), (bindings) =>
          Effect.andThen(
            beforeExecute(sql, bindings, "executeValues"),
            noted(
              sql,
              withStatement(sql, "executeValues", (statement) =>
                statement.values(...bindings),
              ),
            ),
          ),
        )

      const built = identity<SqliteConnection>({
        execute(sql, params, transformRows) {
          return transformRows
            ? Effect.map(run(sql, params), transformRows)
            : run(sql, params)
        },
        executeRaw(sql, params) {
          return run(sql, params)
        },
        executeValues(sql, params) {
          return runValues(sql, params)
        },
        executeValuesUnprepared(sql, params) {
          return runValues(sql, params)
        },
        executeUnprepared(sql, params, transformRows) {
          return this.execute(sql, params, transformRows)
        },
        executeStream() {
          return Stream.die("executeStream not implemented")
        },
        loadExtension: (path) =>
          Effect.try({
            try: () => db.loadExtension(path),
            catch: (cause) =>
              sqlError(cause, {
                message: "Failed to load extension",
                operation: "loadExtension",
              }),
          }),
      })
      connectionInTransaction.set(built, () => !closed && db.inTransaction)
      return built
    })

    const lock = makeConnectionLock()
    const holder: ConnectionHolder = { transaction: null }
    const takenOrYielded = (restore: Restore): Effect.Effect<void> =>
      Effect.flatMap(
        Effect.flatMap(lock.takeIfAvailable, (taken) =>
          taken
            ? Effect.void
            : takeConnectionNamingHolder(lock, holder, restore),
        ),
        () =>
          threadSliceSpent()
            ? lock.release.pipe(
                Effect.andThen(restore(Effect.yieldNow)),
                Effect.andThen(Effect.suspend(() => takenOrYielded(restore))),
              )
            : Effect.void,
      )
    const takeConnectionInSlice = (restore: Restore): Effect.Effect<void> =>
      Effect.flatMap(lock.takeIfAvailable, (taken) =>
        taken ? Effect.void : takenOrYielded(restore),
      )
    const withConnection = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.flatMap(takeConnectionInSlice(restore), () =>
          restore(effect).pipe(Effect.ensuring(lock.release)),
        ),
      )
    const checkpointer =
      options.readonly === true ||
      options.disableWAL === true ||
      options.filename === ":memory:" ||
      options.filename === ""
        ? undefined
        : Option.getOrUndefined(
            yield* Effect.option(
              makeWalCheckpointer(
                options.filename,
                busyTimeout(options.timeout) ?? 0,
                withConnection,
              ),
            ),
          )
    const connection = yield* makeConnection("writer", checkpointer)
    const readers = yield* makeReaderPool(
      readConnectionCount(options),
      Effect.provideService(
        makeConnection("reader"),
        Scope.Scope,
        yield* Effect.scope,
      ),
    )
    const onWriter = <A>(
      statement: (connection: SqliteConnection) => Effect.Effect<A, SqlError>,
    ) => withConnection(statement(connection))
    const routed = <A>(
      sql: string,
      statement: (connection: SqliteConnection) => Effect.Effect<A, SqlError>,
    ) =>
      Effect.flatMap(ReadOnlyWork, (readOnlyWork) =>
        readOnlyWork && statementKind(sql) === "read"
          ? Effect.acquireUseRelease(
              readers.tryTake,
              (reader) =>
                Option.isNone(reader)
                  ? onWriter(statement)
                  : statement(reader.value.connection),
              (reader) =>
                Option.isNone(reader)
                  ? Effect.void
                  : readers.give(reader.value),
            )
          : onWriter(statement),
      )
    const router: SqliteConnection = {
      execute: (sql, params, transformRows) =>
        routed(sql, (target) => target.execute(sql, params, transformRows)),
      executeRaw: (sql, params) =>
        routed(sql, (target) => target.executeRaw(sql, params)),
      executeValues: (sql, params) =>
        routed(sql, (target) => target.executeValues(sql, params)),
      executeValuesUnprepared: (sql, params) =>
        routed(sql, (target) => target.executeValuesUnprepared(sql, params)),
      executeUnprepared: (sql, params, transformRows) =>
        routed(sql, (target) =>
          target.executeUnprepared(sql, params, transformRows),
        ),
      executeStream: (sql, params, transformRows) =>
        connection.executeStream(sql, params, transformRows),
      loadExtension: (path) => onWriter((target) => target.loadExtension(path)),
    }
    const acquirer = Effect.succeed(router)
    const held: HeldReservation = { reservation: null }
    const reservationEndedError = (operation: string) =>
      sqlError(new Error("SQLite transaction reservation has ended"), {
        message: "SQLite transaction has already ended",
        operation,
      })
    const reserve = (): SqliteConnection => {
      const whileHeld = <A>(
        operation: string,
        statement: Effect.Effect<A, SqlError>,
      ) =>
        Effect.suspend(() =>
          held.reservation === reservation
            ? statement
            : Effect.fail(reservationEndedError(operation)),
        )
      const reservation: SqliteConnection = {
        execute: (sql, params, transformRows) =>
          whileHeld("execute", connection.execute(sql, params, transformRows)),
        executeRaw: (sql, params) =>
          whileHeld("executeRaw", connection.executeRaw(sql, params)),
        executeValues: (sql, params) =>
          whileHeld("executeValues", connection.executeValues(sql, params)),
        executeValuesUnprepared: (sql, params) =>
          whileHeld(
            "executeValuesUnprepared",
            connection.executeValuesUnprepared(sql, params),
          ),
        executeUnprepared: (sql, params, transformRows) =>
          whileHeld(
            "executeUnprepared",
            connection.executeUnprepared(sql, params, transformRows),
          ),
        executeStream: (sql, params, transformRows) =>
          connection.executeStream(sql, params, transformRows),
        loadExtension: (path) =>
          whileHeld("loadExtension", connection.loadExtension(path)),
      }
      connectionInTransaction.set(
        reservation,
        () =>
          held.reservation === reservation &&
          (connectionInTransaction.get(connection)?.() ?? false),
      )
      return reservation
    }
    const writerTransactionAcquirer = Effect.uninterruptibleMask((restore) => {
      const fiber = Fiber.getCurrent()!
      const scope = Context.getUnsafe(fiber.context, Scope.Scope)
      return Effect.flatMap(
        Effect.andThen(takeConnectionInSlice(restore), Clock.currentTimeMillis),
        (since) => {
          const reservation = reserve()
          held.reservation = reservation
          const transaction: HeldTransaction = {
            since,
            span: Context.getOption(fiber.context, Tracer.ParentSpan),
            slowWaiters: 0,
            nextToldAtHeldMs: 0,
          }
          holder.transaction = transaction
          return Effect.as(
            Scope.addFinalizer(
              scope,
              Effect.suspend(() => {
                if (held.reservation === reservation) held.reservation = null
                if (holder.transaction === transaction)
                  holder.transaction = null
                return transaction.slowWaiters === 0
                  ? lock.release
                  : Effect.andThen(
                      lock.release,
                      Effect.flatMap(Clock.currentTimeMillis, (now) =>
                        Effect.logInfo(
                          "A transaction that kept statements waiting for the database connection released it.",
                          {
                            heldMs: now - transaction.since,
                            slowWaiters: transaction.slowWaiters,
                            ...spanTrail(transaction.span),
                          },
                        ),
                      ),
                    )
              }),
            ),
            reservation,
          )
        },
      )
    })
    const readerTransactionAcquirer = Effect.uninterruptibleMask((restore) =>
      Effect.flatMap(readers.tryTake, (reader) => {
        if (Option.isNone(reader)) return restore(writerTransactionAcquirer)
        const scope = Context.getUnsafe(
          Fiber.getCurrent()!.context,
          Scope.Scope,
        )
        const target = reader.value.connection
        let active = true
        const whileActive = <A>(
          operation: string,
          statement: Effect.Effect<A, SqlError>,
        ) =>
          Effect.suspend(() =>
            active ? statement : Effect.fail(reservationEndedError(operation)),
          )
        const reservation: SqliteConnection = {
          execute: (sql, params, transformRows) =>
            whileActive("execute", target.execute(sql, params, transformRows)),
          executeRaw: (sql, params) =>
            whileActive("executeRaw", target.executeRaw(sql, params)),
          executeValues: (sql, params) =>
            whileActive("executeValues", target.executeValues(sql, params)),
          executeValuesUnprepared: (sql, params) =>
            whileActive(
              "executeValuesUnprepared",
              target.executeValuesUnprepared(sql, params),
            ),
          executeUnprepared: (sql, params, transformRows) =>
            whileActive(
              "executeUnprepared",
              target.executeUnprepared(sql, params, transformRows),
            ),
          executeStream: (sql, params, transformRows) =>
            target.executeStream(sql, params, transformRows),
          loadExtension: (path) =>
            whileActive("loadExtension", target.loadExtension(path)),
        }
        connectionInTransaction.set(
          reservation,
          () => active && (connectionInTransaction.get(target)?.() ?? false),
        )
        return Effect.as(
          Scope.addFinalizer(
            scope,
            Effect.suspend(() => {
              active = false
              return readers.give(reader.value)
            }),
          ),
          reservation,
        )
      }),
    )
    const transactionAcquirer = Effect.flatMap(
      Effect.all([ReadOnlyTransaction, ReadOnlyWork]),
      ([readOnlyTransaction, readOnlyWork]) =>
        readOnlyTransaction && readOnlyWork
          ? readerTransactionAcquirer
          : writerTransactionAcquirer,
    )

    const isConnectionInTransaction = (conn: Connection) =>
      connectionInTransaction.get(conn)?.() ?? false

    const client = yield* Client.make({
      acquirer,
      compiler,
      driver: "outer-sqlite-bun",
      transactionAcquirer,
      isTransaction: isConnectionInTransaction,
      onCommitFailure: (conn) =>
        isConnectionInTransaction(conn)
          ? conn.executeRaw("ROLLBACK", []).pipe(Effect.asVoid)
          : Effect.void,
      releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
      spanAttributes: [
        ...(options.spanAttributes
          ? Object.entries(options.spanAttributes)
          : []),
        [ATTR_DB_SYSTEM_NAME, "sqlite"],
      ],
      transformRows,
    })

    return Object.assign(client, {
      [TypeId]: TypeId,
      config: options,
      loadExtension: (path: string) =>
        Effect.flatMap(acquirer, (_) => _.loadExtension(path)),
      onCommittedWrites: (listener: CommittedWritesListener) => {
        writeListeners.add(listener)
        return () => {
          writeListeners.delete(listener)
        }
      },
      onWritesAhead: (listener: CommittedWritesListener) => {
        aheadListeners.add(listener)
        return () => {
          aheadListeners.delete(listener)
        }
      },
      pendingWrites: () => written,
      pendingWrittenAt: () => writtenAt,
      writeSequence: () => writeSequence,
    }) satisfies SqliteClient
  })

export const layer = (
  config: SqliteClientConfig,
): Layer.Layer<SqliteClient | Client.SqlClient, SqlError> =>
  Layer.effectContext(
    Effect.map(make(config), (client) =>
      Context.make(SqliteClient, client).pipe(
        Context.add(Client.SqlClient, client),
      ),
    ),
  ).pipe(Layer.provide(Reactivity.layer))
