import {
  factScopeAdmitted,
  publishRecordsChanges,
  recordsChangeOf,
} from "#outer/journal/records-admitted"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import type { JournalEntry } from "#outer/journal/entry"
import {
  afterSqliteTransactionCommit,
  afterSqliteTransactionRollback,
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import { lastWrittenAt, noteTablesRead } from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import {
  JOURNAL_READ_CACHE_BYTES,
  journalEntriesWeight,
} from "#outer/journal/journal-read-weights"
import {
  makeWeighedCache,
  type WeighedCache,
  type WeighedCacheLimits,
} from "#outer/util/weighed-cache"

const JOURNAL_READ_CACHE_SIZE = 512
const COUNTED_SCOPES_KEPT = 16_384
const APPENDS_PER_INCARNATION = 2 ** 26
const JOURNAL_FACT_TABLES = ["outer_fleet_facts"]
const WHOLE_SCOPE = "\u0000*"
const USAGE_FAMILY = "usage"

type ScopeCounters = {
  readonly incarnation: number
  generation: number
  authority: number
  appends: number
  rolledBack: number
}

type CollectedContent = {
  readonly collections: number
  readonly digests: ReadonlySet<string> | undefined
}

type ScopeGenerations = {
  epoch: number
  incarnations: number
  readonly counters: Map<string, ScopeCounters>
  readonly collections: Map<string, number>
  readonly collected: Map<string, Array<CollectedContent>>
  readonly collectedFloor: Map<string, number>
  readonly unsettled: Set<string>
}

const COLLECTIONS_LOGGED = 256

function countersOf(held: ScopeGenerations, scope: string) {
  const known = held.counters.get(scope)
  if (known !== undefined) return known
  held.incarnations += 1
  const made: ScopeCounters = {
    incarnation: held.incarnations,
    generation: 0,
    authority: 0,
    appends: 0,
    rolledBack: 0,
  }
  held.counters.set(scope, made)
  if (held.counters.size > COUNTED_SCOPES_KEPT) {
    const oldest = held.counters.keys().next()
    if (oldest.done !== true) held.counters.delete(oldest.value)
  }
  return made
}

function changedCounters(held: ScopeGenerations, scope: string) {
  const counters = countersOf(held, scope)
  held.counters.delete(scope)
  held.counters.set(scope, counters)
  return counters
}

const scopeGenerations = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  ScopeGenerations
>()

function generationsOf(database: SqliteGatewayDatabaseService) {
  const held = scopeGenerations.get(database.db)
  if (held !== undefined) return held
  const made: ScopeGenerations = {
    epoch: 0,
    incarnations: 0,
    counters: new Map(),
    collections: new Map(),
    collected: new Map(),
    collectedFloor: new Map(),
    unsettled: new Set(),
  }
  scopeGenerations.set(database.db, made)
  return made
}

function scopeKey(
  scopeKind: string,
  scopeIdentityId: string,
  subject?: string,
) {
  return subject === undefined
    ? `${scopeKind}\u0000${scopeIdentityId}`
    : `${scopeKind}\u0000${scopeIdentityId}\u0000${subject}`
}

const writeTransactionOn = (database: SqliteGatewayDatabaseService) =>
  Effect.map(
    SqliteTransactionContext,
    (active) =>
      Option.isSome(active) &&
      active.value.database === database.db &&
      !active.value.readOnly,
  )

export function journalSeatChannel(subject: string) {
  return `${subject}\u0000seat`
}

function kindOfVersion(recordSchemaVersion: string) {
  return recordSchemaVersion.replace(/\.v\d+$/, "")
}

export function journalKindChannel(
  subject: string,
  recordSchemaVersions: ReadonlyArray<string>,
) {
  const kinds = new Set(recordSchemaVersions.map(kindOfVersion))
  const [kind] = kinds
  return kinds.size === 1 && kind !== undefined
    ? `${subject}\u0000kind\u0000${kind}`
    : undefined
}

export function journalSubjectAppends(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
  subject: string,
) {
  const counters = countersOf(
    generationsOf(database),
    scopeKey(scopeKind, scopeIdentityId, subject),
  )
  return counters.incarnation * APPENDS_PER_INCARNATION + counters.appends
}

export function journalScopeCollections(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
) {
  const held = generationsOf(database)
  return `${held.epoch}:${held.collections.get(scopeKey(scopeKind, scopeIdentityId)) ?? 0}`
}

export type JournalCollectionMark = {
  readonly epoch: number
  readonly collections: number
}

export function journalCollectionMark(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
): JournalCollectionMark {
  const held = generationsOf(database)
  return {
    epoch: held.epoch,
    collections:
      held.collections.get(scopeKey(scopeKind, scopeIdentityId)) ?? 0,
  }
}

export function noteJournalContentCollected(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
  digests: ReadonlyArray<string> | undefined,
) {
  const held = generationsOf(database)
  const key = scopeKey(scopeKind, scopeIdentityId)
  const logged = held.collected.get(key) ?? []
  held.collected.set(key, logged)
  logged.push({
    collections: held.collections.get(key) ?? 0,
    digests: digests === undefined ? undefined : new Set(digests),
  })
  while (logged.length > COLLECTIONS_LOGGED) {
    const dropped = logged.shift()
    if (dropped !== undefined)
      held.collectedFloor.set(key, dropped.collections + 1)
  }
}

export function journalContentCollectedSince(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
  since: JournalCollectionMark,
): ReadonlySet<string> | undefined {
  const held = generationsOf(database)
  const key = scopeKey(scopeKind, scopeIdentityId)
  if (
    since.epoch !== held.epoch ||
    since.collections < (held.collectedFloor.get(key) ?? 0)
  )
    return undefined
  const digests = new Set<string>()
  for (const collected of held.collected.get(key) ?? []) {
    if (collected.collections < since.collections) continue
    if (collected.digests === undefined) return undefined
    for (const digest of collected.digests) digests.add(digest)
  }
  return digests
}

export const journalSnapshotBehind = (database: SqliteGatewayDatabaseService) =>
  Effect.map(
    SqliteTransactionContext,
    (transaction) =>
      Option.isSome(transaction) &&
      transaction.value.database === database.db &&
      transaction.value.readOnly === true &&
      (transaction.value.openedAt === undefined ||
        lastWrittenAt(writeClockOf(database), JOURNAL_FACT_TABLES) >
          transaction.value.openedAt),
  )

export type JournalSubjectCounts = {
  readonly incarnation: number
  readonly appends: number
  readonly rolledBack: number
  readonly unsettled: boolean
}

export function journalSubjectCounts(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
  subject: string,
): JournalSubjectCounts {
  const held = generationsOf(database)
  const scope = scopeKey(scopeKind, scopeIdentityId)
  const key = scopeKey(scopeKind, scopeIdentityId, subject)
  const counters = countersOf(held, key)
  return {
    incarnation: counters.incarnation,
    appends: counters.appends,
    rolledBack: counters.rolledBack,
    unsettled:
      held.unsettled.has(key) || held.unsettled.has(`${scope}${WHOLE_SCOPE}`),
  }
}

export function journalScopeUnsettled(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
) {
  const scope = scopeKey(scopeKind, scopeIdentityId)
  return [...generationsOf(database).unsettled].some(
    (key) => key === scope || key.startsWith(`${scope}\u0000`),
  )
}

export function journalScopeAuthorityMark(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
) {
  const held = generationsOf(database)
  const counters = countersOf(held, scopeKey(scopeKind, scopeIdentityId))
  return `${held.epoch}:${counters.incarnation}:${counters.authority}`
}

export function forgetJournalReads(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const held = generationsOf(database)
    const forget = Effect.sync(() => {
      held.epoch += 1
    })
    yield* forget
    if (yield* writeTransactionOn(database)) {
      yield* afterSqliteTransactionCommit(forget, database, "journal:forget")
      yield* afterSqliteTransactionRollback(forget, database, "journal:forget")
    }
  })
}

export function journalScopeChanged(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
  subject?: string,
  recordFamily?: string,
) {
  const key = scopeKey(scopeKind, scopeIdentityId)
  const authority = recordFamily !== USAGE_FAMILY
  const subjectKey =
    subject === undefined
      ? undefined
      : scopeKey(scopeKind, scopeIdentityId, subject)
  const changing = [key, subjectKey ?? `${key}${WHOLE_SCOPE}`]
  return Effect.gen(function* () {
    const held = generationsOf(database)
    const bump = Effect.sync(() => {
      const whole = changedCounters(held, key)
      whole.generation += 1
      if (authority) whole.authority += 1
      if (subjectKey !== undefined) {
        const counters = changedCounters(held, subjectKey)
        counters.generation += 1
        counters.appends += 1
      } else {
        held.collections.set(key, (held.collections.get(key) ?? 0) + 1)
        for (const [scope, counters] of held.counters)
          if (scope.startsWith(`${key}\u0000`)) counters.generation += 1
      }
    })
    yield* bump
    const change = recordsChangeOf(scopeKind, scopeIdentityId, subject)
    const told = factScopeAdmitted(database, scopeKind, scopeIdentityId)
    if (change !== undefined) yield* publishRecordsChanges(database, [change])
    if (!(yield* writeTransactionOn(database))) {
      yield* told
      return
    }
    yield* afterSqliteTransactionCommit(
      told,
      database,
      `records:${changing[1]}`,
    )
    for (const scope of changing) held.unsettled.add(scope)
    const settle = bump.pipe(
      Effect.andThen(
        Effect.sync(() => {
          for (const scope of changing) held.unsettled.delete(scope)
        }),
      ),
    )
    const hook = `journal:${changing[1]}${authority ? "" : "\u0000usage"}`
    yield* afterSqliteTransactionCommit(settle, database, hook)
    yield* afterSqliteTransactionRollback(
      Effect.sync(() => {
        if (subjectKey !== undefined)
          changedCounters(held, subjectKey).rolledBack += 1
      }).pipe(Effect.andThen(settle)),
      database,
      hook,
    )
  })
}

type HeldRead<A> = {
  readonly scope: string
  readonly subject: string | undefined
  readonly epoch: number
  readonly incarnation: number
  readonly generation: number
  readonly appended: number
  readonly rolledBack: number
  readonly value: A
}

const subjectForgetters = new Set<
  (database: SqliteGatewayDatabaseService, subject: string) => void
>()

export function onJournalSubjectForgotten(
  forget: (database: SqliteGatewayDatabaseService, subject: string) => void,
) {
  subjectForgetters.add(forget)
}

export function forgetJournalSubjectReads(
  database: SqliteGatewayDatabaseService,
  subject: string,
) {
  return Effect.sync(() => {
    for (const forget of subjectForgetters) forget(database, subject)
  })
}

export function makeJournalReadCache<A>(limits: WeighedCacheLimits<A>) {
  const readsInTransaction = new WeakMap<
    SqliteTransactionState,
    Map<string, HeldRead<A>>
  >()
  const heldReads = new WeakMap<
    SqliteGatewayDatabaseService["db"],
    WeighedCache<string, HeldRead<A>>
  >()
  subjectForgetters.add((database, subject) =>
    heldReads
      .get(database.db)
      ?.deleteWhere(
        (held) =>
          held.subject === subject ||
          held.subject?.startsWith(`${subject}\u0000`) === true,
      ),
  )
  const heldLimits: WeighedCacheLimits<HeldRead<A>> = {
    entries: limits.entries,
    bytes: limits.bytes,
    weigh: (held) => limits.weigh(held.value),
  }
  const heldFamilies = new WeakMap<
    SqliteGatewayDatabaseService["db"],
    WeighedCache<string, string>
  >()
  const familyLimits: WeighedCacheLimits<string> = {
    entries: limits.entries,
    bytes: Number.POSITIVE_INFINITY,
    weigh: (key) => key.length,
  }
  const replaceFamilyRead = (
    database: SqliteGatewayDatabaseService,
    reads: WeighedCache<string, HeldRead<A>>,
    family: string,
    key: string,
  ) => {
    const families =
      heldFamilies.get(database.db) ??
      makeWeighedCache<string, string>(familyLimits)
    heldFamilies.set(database.db, families)
    const earlier = families.get(family)
    if (earlier !== undefined && earlier !== key) reads.delete(earlier)
    families.set(family, key)
  }
  return <E, R>(input: {
    readonly database: SqliteGatewayDatabaseService
    readonly scopeKind: string
    readonly scopeIdentityId: string
    readonly subject: string | undefined
    readonly key: string
    readonly family?: string
    readonly read: Effect.Effect<A, E, R>
    readonly reuse?: (value: A) => boolean
    readonly appendsOnly?: boolean
    readonly extend?: ((held: A) => Effect.Effect<A, E, R>) | undefined
  }) =>
    Effect.gen(function* () {
      const reusable = (value: A) =>
        input.reuse === undefined || input.reuse(value)
      const transaction = yield* SqliteTransactionContext
      if (
        Option.isSome(transaction) &&
        transaction.value.database === input.database.db &&
        transaction.value.readOnly === true &&
        (transaction.value.openedAt === undefined ||
          lastWrittenAt(writeClockOf(input.database), JOURNAL_FACT_TABLES) >
            transaction.value.openedAt)
      )
        return yield* input.read
      const held = generationsOf(input.database)
      const scope = scopeKey(
        input.scopeKind,
        input.scopeIdentityId,
        input.subject,
      )
      const whole = `${scopeKey(input.scopeKind, input.scopeIdentityId)}${WHOLE_SCOPE}`
      const versionOf = (counters: ScopeCounters) =>
        input.appendsOnly === true ? counters.appends : counters.generation
      const counters = countersOf(held, scope)
      const incarnation = counters.incarnation
      const generation = versionOf(counters)
      const appended = counters.appends
      const rolledBack = counters.rolledBack
      const epoch = held.epoch
      const reads =
        heldReads.get(input.database.db) ??
        makeWeighedCache<string, HeldRead<A>>(heldLimits)
      heldReads.set(input.database.db, reads)
      const known = reads.get(input.key)
      if (
        known !== undefined &&
        known.scope === scope &&
        known.epoch === epoch &&
        known.incarnation === incarnation &&
        known.generation === generation &&
        reusable(known.value)
      ) {
        yield* noteTablesRead(JOURNAL_FACT_TABLES)
        return known.value
      }
      const unsettled =
        held.unsettled.has(scope) ||
        (input.appendsOnly !== true && held.unsettled.has(whole))
      const writing =
        Option.isSome(transaction) &&
        transaction.value.database === input.database.db &&
        transaction.value.readOnly !== true
          ? transaction.value
          : undefined
      const extend = input.extend
      const extendable = (
        candidate: HeldRead<A> | undefined,
      ): candidate is HeldRead<A> =>
        extend !== undefined &&
        candidate !== undefined &&
        candidate.scope === scope &&
        candidate.epoch === epoch &&
        candidate.incarnation === incarnation &&
        generation - candidate.generation === appended - candidate.appended &&
        candidate.rolledBack === rolledBack &&
        reusable(candidate.value)
      if (unsettled && writing !== undefined) {
        const local =
          readsInTransaction.get(writing) ?? new Map<string, HeldRead<A>>()
        readsInTransaction.set(writing, local)
        const own = local.get(input.key)
        if (
          own !== undefined &&
          own.scope === scope &&
          own.epoch === epoch &&
          own.incarnation === incarnation &&
          own.generation === generation &&
          reusable(own.value)
        )
          return own.value
        const base = extendable(own) ? own : extendable(known) ? known : null
        const value =
          base === null || extend === undefined
            ? yield* input.read
            : yield* extend(base.value)
        const after = countersOf(held, scope)
        if (
          held.epoch === epoch &&
          after.incarnation === incarnation &&
          versionOf(after) === generation
        )
          local.set(input.key, {
            scope,
            subject: input.subject,
            epoch,
            incarnation,
            generation,
            appended,
            rolledBack,
            value,
          })
        return value
      }
      const value =
        !unsettled &&
        writing === undefined &&
        extend !== undefined &&
        extendable(known)
          ? yield* extend(known.value)
          : yield* input.read
      if (unsettled) return value
      if (input.family !== undefined)
        replaceFamilyRead(input.database, reads, input.family, input.key)
      reads.set(input.key, {
        scope,
        subject: input.subject,
        epoch,
        incarnation,
        generation,
        appended,
        rolledBack,
        value,
      })
      return value
    })
}

export const cachedJournalEntries = makeJournalReadCache<
  ReadonlyArray<JournalEntry>
>({
  entries: JOURNAL_READ_CACHE_SIZE,
  bytes: JOURNAL_READ_CACHE_BYTES,
  weigh: journalEntriesWeight,
})
