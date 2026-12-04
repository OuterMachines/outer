import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import {
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import {
  lastWrittenAt,
  pendingWritesReach,
} from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import { makeWeighedCache } from "#outer/util/weighed-cache"

const CERTIFICATE_HISTORY_TABLES = ["outer_fleet_facts"]
const VALIDATIONS_KEPT = 4096
const VALIDATION_BYTES_KEPT = 24 * 1024 * 1024
const VALIDATION_HELD_BYTES = 256
const VALIDATED_BYTES_PER_KEY_BYTE = 2

type CertificateValidationKeyPart = string | number | null | undefined | object

function validationWeight(key: ReadonlyArray<CertificateValidationKeyPart>) {
  let characters = 0
  for (const part of key)
    characters += typeof part === "string" ? part.length : 8
  return VALIDATION_HELD_BYTES + characters * VALIDATED_BYTES_PER_KEY_BYTE
}

type Forgetter = (
  owner: Option.Option<string>,
  transaction: Option.Option<SqliteTransactionState>,
) => void

type CertificateHistoryLedgerState = {
  readonly unsettled: WeakSet<SqliteTransactionState>
  readonly forgetters: Set<Forgetter>
}

type CertificateHistoryTable<A> = {
  readonly remember: <E, R>(
    key: string,
    owner: (value: A) => string,
    resolve: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly recall: (key: string) => Effect.Effect<Option.Option<A>>
  readonly retain: (key: string, owner: string, value: A) => Effect.Effect<void>
}

type CertificateValidationTable<K extends CertificateValidationKeyPart, A> = {
  readonly remember: <E, R>(
    owner: string,
    factId: string,
    key: ReadonlyArray<K>,
    validate: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
}

const ledgers = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  CertificateHistoryLedgerState
>()

function ledgerState(database: SqliteGatewayDatabaseService) {
  const known = ledgers.get(database.db)
  if (known !== undefined) return known
  const created: CertificateHistoryLedgerState = {
    unsettled: new WeakSet(),
    forgetters: new Set(),
  }
  ledgers.set(database.db, created)
  return created
}

function dropOwned<V extends { readonly owner: string }>(
  entries: Map<string, V> | undefined,
  owner: Option.Option<string>,
) {
  if (entries === undefined) return
  if (Option.isNone(owner)) entries.clear()
  else
    for (const [key, entry] of entries)
      if (entry.owner === owner.value) entries.delete(key)
}

export function certificateHistoryLedger(
  database: SqliteGatewayDatabaseService,
) {
  const state = ledgerState(database)
  const registered = new Set<Forgetter>()
  const register = (forget: Forgetter) => {
    registered.add(forget)
    state.forgetters.add(forget)
  }
  const unsettledTransaction = SqliteTransactionContext.pipe(
    Effect.map((active) =>
      Option.filter(active, (transaction) => state.unsettled.has(transaction)),
    ),
  )
  const snapshotBehind = SqliteTransactionContext.pipe(
    Effect.map((active) => {
      if (Option.isNone(active) || active.value.readOnly !== true) return false
      const openedAt = active.value.openedAt
      return (
        openedAt === undefined ||
        lastWrittenAt(writeClockOf(database), CERTIFICATE_HISTORY_TABLES) >
          openedAt ||
        pendingWritesReach(database, CERTIFICATE_HISTORY_TABLES)
      )
    }),
  )
  const forgetAll = (owner: Option.Option<string>) =>
    SqliteTransactionContext.pipe(
      Effect.flatMap((active) =>
        Effect.sync(() => {
          if (Option.isSome(active)) state.unsettled.add(active.value)
          for (const forget of state.forgetters) forget(owner, active)
        }),
      ),
    )
  const table = <A>(): CertificateHistoryTable<A> => {
    type Entry = { readonly owner: string; readonly value: A }
    const values = new Map<string, Entry>()
    const scratch = new WeakMap<SqliteTransactionState, Map<string, Entry>>()
    register((owner, transaction) => {
      dropOwned(values, owner)
      if (Option.isSome(transaction))
        dropOwned(scratch.get(transaction.value), owner)
    })
    const lookup = (key: string) =>
      unsettledTransaction.pipe(
        Effect.map((transaction) =>
          Option.fromUndefinedOr(
            (Option.isSome(transaction)
              ? scratch.get(transaction.value)?.get(key)
              : undefined) ?? values.get(key),
          ),
        ),
      )
    const retain = (key: string, owner: string, value: A) =>
      Effect.all([snapshotBehind, unsettledTransaction]).pipe(
        Effect.flatMap(([behind, transaction]) =>
          Effect.sync(() => {
            if (behind) return
            if (Option.isNone(transaction)) {
              values.set(key, { owner, value })
              return
            }
            const entries =
              scratch.get(transaction.value) ?? new Map<string, Entry>()
            entries.set(key, { owner, value })
            scratch.set(transaction.value, entries)
          }),
        ),
      )
    const current = (key: string) =>
      snapshotBehind.pipe(
        Effect.flatMap((behind) => (behind ? Effect.succeedNone : lookup(key))),
      )
    return {
      remember: (key, owner, resolve) =>
        current(key).pipe(
          Effect.flatMap((known) =>
            Option.isSome(known)
              ? Effect.succeed(known.value.value)
              : resolve.pipe(
                  Effect.tap((value) => retain(key, owner(value), value)),
                ),
          ),
        ),
      recall: (key) =>
        current(key).pipe(Effect.map(Option.map(({ value }) => value))),
      retain,
    }
  }
  const validations = <
    K extends CertificateValidationKeyPart,
    A,
  >(): CertificateValidationTable<K, A> => {
    type Validated = { readonly key: ReadonlyArray<K>; readonly value: A }
    const kept = makeWeighedCache<string, Validated>({
      entries: VALIDATIONS_KEPT,
      bytes: VALIDATION_BYTES_KEPT,
      weigh: (validated) => validationWeight(validated.key),
    })
    register((owner) => {
      if (Option.isNone(owner)) kept.clear()
    })
    const sameKey = (left: ReadonlyArray<K>, right: ReadonlyArray<K>) =>
      left.length === right.length &&
      left.every((value, index) => value === right[index])
    return {
      remember: (owner, factId, key, validate) =>
        Effect.suspend(() => {
          const slot = `${owner}\u0000${factId}`
          const known = kept.get(slot)
          if (known !== undefined && sameKey(known.key, key))
            return Effect.succeed(known.value)
          return validate.pipe(
            Effect.tap((value) =>
              Effect.sync(() => kept.set(slot, { key, value })),
            ),
          )
        }),
    }
  }
  return {
    table,
    validations,
    forget: (owner: string) => forgetAll(Option.some(owner)),
    forgetEverything: forgetAll(Option.none()),
    release: Effect.sync(() => {
      for (const forget of registered) state.forgetters.delete(forget)
      registered.clear()
    }),
  }
}

export type CertificateHistoryLedger = ReturnType<
  typeof certificateHistoryLedger
>
