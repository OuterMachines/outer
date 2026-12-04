import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { FleetFactEnvelope } from "@outer/gate/contracts/fleet-fact"
import { Effect, Option } from "effect"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import {
  lastWrittenAt,
  pendingWritesReach,
} from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import type { CommandFilter } from "#outer/journal/command-filter"
import type { JournalEntry } from "#outer/journal/entry"
import { journalSubjectAppends } from "#outer/journal/journal-read-cache"
import type { LocalSeatedPlacement } from "#outer/journal/registry"

const QUARANTINE_TABLES = ["outer_fleet_fact_equivocations"]
const STREAMS_KEPT = 128

export type LocalStream = {
  readonly scopeKind: string
  readonly scopeIdentityId: string
  readonly subject: string
}

export type LocalStreamMemo = {
  readonly heads: ReadonlyMap<string, FleetFactEnvelope>
  readonly placed: LocalSeatedPlacement
  readonly entries: ReadonlyMap<string, JournalEntry>
  readonly commands: CommandFilter | undefined
}

type HeldMemo = LocalStreamMemo & {
  readonly appends: number
  readonly clock: number
}

const sharedMemos = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Map<string, HeldMemo>
>()
const writtenMemos = new WeakMap<
  SqliteTransactionState,
  Map<string, HeldMemo>
>()

function streamKey(stream: LocalStream) {
  return `${stream.scopeKind}\u0000${stream.scopeIdentityId}\u0000${stream.subject}`
}

export function localStreamAppends(
  database: SqliteGatewayDatabaseService,
  stream: LocalStream,
) {
  return appendsOf(database, stream)
}

function appendsOf(
  database: SqliteGatewayDatabaseService,
  stream: LocalStream,
) {
  return journalSubjectAppends(
    database,
    stream.scopeKind,
    stream.scopeIdentityId,
    stream.subject,
  )
}

function sharedOf(database: SqliteGatewayDatabaseService) {
  const known = sharedMemos.get(database.db)
  if (known !== undefined) return known
  const made = new Map<string, HeldMemo>()
  sharedMemos.set(database.db, made)
  return made
}

const writeTransactionOn = (database: SqliteGatewayDatabaseService) =>
  Effect.map(SqliteTransactionContext, (active) =>
    Option.isSome(active) &&
    active.value.database === database.db &&
    active.value.readOnly !== true
      ? active.value
      : undefined,
  )

export function writingOn(database: SqliteGatewayDatabaseService) {
  return Effect.map(
    writeTransactionOn(database),
    (transaction) => transaction !== undefined,
  )
}

function quarantineUnchanged(
  database: SqliteGatewayDatabaseService,
  since: number,
) {
  return (
    lastWrittenAt(writeClockOf(database), QUARANTINE_TABLES) <= since &&
    !pendingWritesReach(database, QUARANTINE_TABLES)
  )
}

export function localStreamMemo(
  database: SqliteGatewayDatabaseService,
  stream: LocalStream,
) {
  return Effect.map(
    writeTransactionOn(database),
    (transaction): LocalStreamMemo | undefined => {
      if (transaction === undefined) return undefined
      const key = streamKey(stream)
      const held =
        writtenMemos.get(transaction)?.get(key) ?? sharedOf(database).get(key)
      if (held === undefined) return undefined
      return held.appends === appendsOf(database, stream) &&
        quarantineUnchanged(database, held.clock)
        ? held
        : undefined
    },
  )
}

export function keepLocalStreamMemo(
  database: SqliteGatewayDatabaseService,
  stream: LocalStream,
  memo: LocalStreamMemo,
) {
  return Effect.gen(function* () {
    const transaction = yield* writeTransactionOn(database)
    if (transaction === undefined) return
    const key = streamKey(stream)
    const written = writtenMemos.get(transaction) ?? new Map<string, HeldMemo>()
    writtenMemos.set(transaction, written)
    if (pendingWritesReach(database, QUARANTINE_TABLES)) {
      written.delete(key)
      return
    }
    written.set(key, {
      ...memo,
      appends: appendsOf(database, stream),
      clock: writeClockOf(database).generation,
    })
    yield* afterSqliteTransactionCommit(
      Effect.sync(() => {
        const latest = writtenMemos.get(transaction)?.get(key)
        if (latest === undefined) return
        const settled = appendsOf(database, stream)
        if (
          settled !== latest.appends + 1 ||
          lastWrittenAt(writeClockOf(database), QUARANTINE_TABLES) >
            latest.clock
        )
          return
        const shared = sharedOf(database)
        shared.delete(key)
        shared.set(key, {
          ...latest,
          appends: settled,
          clock: writeClockOf(database).generation,
        })
        if (shared.size > STREAMS_KEPT) {
          const oldest = shared.keys().next()
          if (oldest.done !== true) shared.delete(oldest.value)
        }
      }),
      database,
      `journal-stream-memo:${key}`,
    )
  })
}
