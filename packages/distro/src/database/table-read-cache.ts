import {
  SQLITE_ANY_TABLE,
  SqliteTablesRead,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Context, Effect, Option, Scope } from "effect"
import {
  type DistroCurrentSchemaInventory,
  distroCurrentSchemaInventory,
} from "#outer/database/current-schema/roster"
import {
  SqliteTransactionContext,
  type SqliteTransactionState,
  withSqliteReadSnapshot,
} from "#outer/database/sqlite-transaction"
import { type WriteClock, writeClockOf } from "#outer/database/write-clock"

const TRIGGER_WRITE_PATTERN =
  /\b(insert\s+(?:or\s+([a-z]+)\s+)?into|update|delete\s+from)\s+["`[]?([a-z0-9_]+)/g

const TRIGGER_EVENT_PATTERN =
  /\b(?:before|after|instead\s+of)\s+(insert|delete|update)(?:\s+of\s+([\s\S]+?))?\s+on\s+["`[]?([a-z0-9_]+)/

function triggerSourcesOf(header: string) {
  const event = TRIGGER_EVENT_PATTERN.exec(header)
  const table = event?.[3]
  if (event === undefined || event === null || table === undefined) return null
  if (event[1] === "insert") return [`${table}:insert`]
  if (event[1] === "delete") return [`${table}:delete`]
  const columns = event[2]
  if (columns === undefined) return [`${table}:update`]
  return [
    `${table}:update:*`,
    ...columns
      .split(",")
      .map((column) => column.trim().replace(/^["`[]|["`\]]$/g, ""))
      .map((column) => `${table}:update:${column}`),
  ]
}

function triggerTargetsOf(
  verb: string,
  conflict: string | undefined,
  table: string,
) {
  if (verb.startsWith("insert"))
    return [
      table,
      `${table}:insert`,
      ...(conflict === "replace" ? [`${table}:delete`] : []),
    ]
  if (verb.startsWith("delete")) return [table, `${table}:delete`]
  return [table, `${table}:update`, `${table}:update:*`]
}

function triggerWritesOf(inventory: DistroCurrentSchemaInventory) {
  const objects = inventory.modules.flatMap((module) => module.objects)
  const tables = new Set(
    objects
      .filter((object) => object.type === "table")
      .map((object) => object.tableName.toLowerCase()),
  )
  const writes = new Map<string, Set<string>>()
  const reach = (from: string, to: ReadonlyArray<string>) => {
    const reached = writes.get(from) ?? new Set<string>()
    for (const target of to) reached.add(target)
    writes.set(from, reached)
  }
  for (const object of objects) {
    if (object.type !== "trigger") continue
    const source = object.sql.toLowerCase()
    const begin = source.search(/\bbegin\b/)
    if (begin < 0) continue
    const on = object.tableName.toLowerCase()
    const sources = triggerSourcesOf(source.slice(0, begin)) ?? [
      `${on}:insert`,
      `${on}:delete`,
      `${on}:update`,
      `${on}:update:*`,
    ]
    for (const match of source.slice(begin).matchAll(TRIGGER_WRITE_PATTERN)) {
      const verb = match[1]
      const target = match[3]
      if (verb === undefined || target === undefined || !tables.has(target))
        continue
      const targets = triggerTargetsOf(verb, match[2], target)
      for (const from of sources) reach(from, targets)
    }
  }
  return writes
}

let knownTriggerWrites: ReadonlyMap<string, ReadonlySet<string>> | undefined

function triggerWrites() {
  knownTriggerWrites ??= triggerWritesOf(distroCurrentSchemaInventory)
  return knownTriggerWrites
}

export function tablesReachedByWrites(
  tables: Iterable<string>,
): ReadonlySet<string> {
  const reached = new Set<string>()
  const pending = [...tables]
  while (pending.length > 0) {
    const table = pending.pop()
    if (table === undefined || reached.has(table)) continue
    reached.add(table)
    for (const next of triggerWrites().get(table) ?? []) pending.push(next)
  }
  return reached
}

const TimedRead = Context.Reference<{ timed: boolean } | null>(
  "@outer/distro/TimedRead",
  { defaultValue: () => null },
)

const readDependsOnTime = Effect.gen(function* () {
  const marker = yield* TimedRead
  if (marker !== null) marker.timed = true
})

const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>()
let knownReachers: ReadonlyMap<string, ReadonlySet<string>> | undefined

function reachersOf(table: string): ReadonlySet<string> {
  if (knownReachers === undefined) {
    const reachers = new Map<string, Set<string>>()
    for (const [from, targets] of triggerWrites())
      for (const target of tablesReachedByWrites(targets)) {
        const known = reachers.get(target) ?? new Set<string>()
        known.add(from)
        reachers.set(target, known)
      }
    knownReachers = reachers
  }
  return knownReachers.get(table) ?? EMPTY_STRING_SET
}

export function lastWrittenAt(clock: WriteClock, tables: Iterable<string>) {
  let latest = clock.writtenAt.get(SQLITE_ANY_TABLE) ?? 0
  for (const table of tables) {
    latest = Math.max(latest, clock.writtenAt.get(table) ?? 0)
    for (const reacher of reachersOf(table))
      latest = Math.max(latest, clock.writtenAt.get(reacher) ?? 0)
  }
  return latest
}

function pendingWritesSince(
  database: SqliteGatewayDatabaseService,
  tables: ReadonlySet<string>,
  since: number,
) {
  const pending = database.pendingWrittenAt()
  if (pending === null) return false
  for (const [written, at] of pending) {
    if (at <= since) continue
    const reached = tablesReachedByWrites([written])
    if (reached.has(SQLITE_ANY_TABLE)) return true
    for (const table of tables) if (reached.has(table)) return true
  }
  return false
}

export function pendingWritesReach(
  database: SqliteGatewayDatabaseService,
  tables: Iterable<string>,
) {
  const pending = database.pendingWrites()
  if (pending === null) return false
  const reached = tablesReachedByWrites(pending)
  if (reached.has(SQLITE_ANY_TABLE)) return true
  for (const table of tables) if (reached.has(table)) return true
  return false
}

type KeptRead<A> = {
  readonly value: A
  readonly tables: ReadonlySet<string>
  readonly generation: number
  readonly stamp: string
}

type WrittenRead<A> = KeptRead<A> & { readonly sequence: number }

type TableReadCache<A> = {
  readonly read: <E, R>(
    key: string,
    stamp: string,
    compute: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
}

export type WatchedWrites = (tables: ReadonlySet<string>) => ReadonlySet<string>

function tableReadCacheOn<A>(
  database: SqliteGatewayDatabaseService,
  size: number,
  watching?: WatchedWrites,
): TableReadCache<A> {
  const clock = writeClockOf(database)
  const kept = new Map<string, KeptRead<A>>()
  const keptInTransaction = new WeakMap<
    SqliteTransactionState,
    Map<string, WrittenRead<A>>
  >()
  const read: TableReadCache<A>["read"] = (key, stamp, compute) =>
    Effect.gen(function* () {
      const transaction = yield* SqliteTransactionContext
      if (
        Option.isSome(transaction) &&
        (transaction.value.database !== database.db ||
          (transaction.value.readOnly === true &&
            transaction.value.openedAt === undefined))
      )
        return yield* compute
      const openedAt =
        Option.isSome(transaction) && transaction.value.readOnly === true
          ? (transaction.value.openedAt ?? 0)
          : null
      const writing = Option.isSome(transaction) && openedAt === null
      const outer = yield* SqliteTablesRead
      const local =
        writing && Option.isSome(transaction)
          ? keptInTransaction.get(transaction.value)
          : undefined
      const own = local?.get(key)
      if (
        own !== undefined &&
        own.stamp === stamp &&
        lastWrittenAt(clock, own.tables) <= own.generation &&
        !pendingWritesSince(database, own.tables, own.sequence)
      ) {
        if (outer !== null) for (const table of own.tables) outer.add(table)
        return own.value
      }
      const known = kept.get(key)
      if (known !== undefined && known.stamp === stamp) {
        const changed = lastWrittenAt(clock, known.tables)
        if (
          changed <= known.generation &&
          (openedAt === null || changed <= openedAt) &&
          !(writing && pendingWritesReach(database, known.tables))
        ) {
          if (outer !== null) for (const table of known.tables) outer.add(table)
          return known.value
        }
      }
      const startedAt = clock.generation
      const sequence = database.writeSequence()
      const read = new Set<string>()
      const timing = { timed: false }
      const tablesRead = () => (watching === undefined ? read : watching(read))
      const dependOn = (tables: ReadonlySet<string>) =>
        Effect.suspend(() => {
          if (outer !== null) for (const table of tables) outer.add(table)
          return timing.timed ? readDependsOnTime : Effect.void
        })
      const value = yield* compute.pipe(
        Effect.provideService(SqliteTablesRead, read),
        Effect.provideService(TimedRead, timing),
        Effect.onError(() => dependOn(tablesRead())),
      )
      const tables = tablesRead()
      yield* dependOn(tables)
      if (writing && !timing.timed && Option.isSome(transaction)) {
        const held = local ?? new Map<string, WrittenRead<A>>()
        keptInTransaction.set(transaction.value, held)
        held.set(key, {
          value,
          tables,
          generation: startedAt,
          stamp,
          sequence,
        })
      }
      if (
        timing.timed ||
        (writing && pendingWritesReach(database, tables)) ||
        (openedAt !== null && lastWrittenAt(clock, tables) > openedAt)
      )
        return value
      kept.delete(key)
      kept.set(key, { value, tables, generation: startedAt, stamp })
      if (kept.size > size) {
        const oldest = kept.keys().next()
        if (oldest.done !== true) kept.delete(oldest.value)
      }
      return value
    })
  return { read }
}

export function makeTableReadCache<A>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly size: number
}): Effect.Effect<TableReadCache<A>, never, Scope.Scope> {
  return Effect.sync(() => tableReadCacheOn<A>(input.database, input.size))
}

export function tableReadFamily<A>(size = 256, watching?: WatchedWrites) {
  const caches = new WeakMap<object, TableReadCache<A>>()
  return (database: SqliteGatewayDatabaseService) => {
    const known = caches.get(database.db)
    if (known !== undefined) return known
    const made = tableReadCacheOn<A>(database, size, watching)
    caches.set(database.db, made)
    return made
  }
}

export function noteTablesRead(tables: Iterable<string>) {
  return Effect.map(SqliteTablesRead, (outer) => {
    if (outer !== null) for (const table of tables) outer.add(table)
  })
}

export function consistentRead<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  database: SqliteGatewayDatabaseService,
): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    if (Option.isSome(yield* SqliteTransactionContext))
      return yield* withSqliteReadSnapshot(effect, database)
    const clock = writeClockOf(database)
    const startedAt = clock.generation
    const tables = new Set<string>()
    const exit = yield* Effect.exit(
      effect.pipe(Effect.provideService(SqliteTablesRead, tables)),
    )
    yield* noteTablesRead(tables)
    if (lastWrittenAt(clock, tables) <= startedAt) return yield* exit
    return yield* withSqliteReadSnapshot(effect, database)
  })
}
