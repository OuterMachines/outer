import {
  SqliteGatewayDatabase,
  SqliteTablesRead,
} from "@outer/gate-adapters/sqlite"
import { getTableName } from "drizzle-orm"
import { Clock, Effect, Option, type Redacted, type Schema } from "effect"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { lastWrittenAt, noteTablesRead } from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import { outerRecords } from "#outer/lead/records-schema"
import { accountsGeneration } from "#outer/plugins/account-changes"
import {
  personHasPluginAccount,
  personPluginAccountSecret,
  pluginAccountRows,
} from "#outer/plugins/plugin-accounts"
import {
  PasswordVault,
  withPasswordVaultOf,
} from "#outer/passwords/vault-service"
import { OuterUsersRepository } from "#outer/users/repository"

const FOUND_ACCOUNT_KEPT_MILLIS = 15 * 60_000

const MISSING_ACCOUNT_KEPT_MILLIS = 30_000

const RECORD_STORE_TABLES: ReadonlySet<string> = new Set([
  getTableName(outerRecords),
])

type KeptForHostOwner<A> = {
  readonly generation: string
  readonly rows: string
  readonly keptAt: number
  readonly value: A
  readonly missing: {
    readonly tables: ReadonlySet<string>
    readonly localTables: ReadonlySet<string>
    readonly readFrom: number
  } | null
}

type KeptByDatabase<A> = WeakMap<object, Map<string, KeptForHostOwner<A>>>

function keptForHostOwner<A, E, R>(input: {
  readonly kept: KeptByDatabase<A>
  readonly pluginId: string
  readonly kindId?: string
  readonly withoutOwner: A
  readonly holds: (value: A) => boolean
  readonly read: (personId: string) => Effect.Effect<A, E, R>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const personId = (yield* (yield* OuterUsersRepository).getServerSettings(
      null,
    )).hostOwnerPersonId
    if (personId === null) return input.withoutOwner
    const generation = accountsGeneration(database, input.pluginId)
    const rows = JSON.stringify(
      yield* pluginAccountRows(personId, input.pluginId),
    )
    const now = yield* Clock.currentTimeMillis
    const clock = writeClockOf(database)
    const key =
      input.kindId === undefined
        ? `${personId}\n${input.pluginId}`
        : `${personId}\n${input.pluginId}\n${input.kindId}`
    const held =
      input.kept.get(database.db) ?? new Map<string, KeptForHostOwner<A>>()
    const known = held.get(key)
    if (
      known !== undefined &&
      known.generation === generation &&
      known.rows === rows &&
      (known.missing === null
        ? now - known.keptAt < FOUND_ACCOUNT_KEPT_MILLIS
        : now - known.keptAt < MISSING_ACCOUNT_KEPT_MILLIS &&
          lastWrittenAt(clock, known.missing.localTables) <=
            known.missing.readFrom)
    ) {
      if (known.missing !== null) yield* noteTablesRead(known.missing.tables)
      return known.value
    }
    const readFrom = clock.generation
    const tablesRead = new Set<string>()
    const [vaultHeld, value] = yield* Effect.all([
      Effect.serviceOption(PasswordVault).pipe(Effect.map(Option.isSome)),
      input.read(personId),
    ]).pipe(
      withPasswordVaultOf(database),
      Effect.provideService(SqliteTablesRead, tablesRead),
    )
    yield* noteTablesRead(tablesRead)
    const transaction = yield* SqliteTransactionContext
    const writing =
      Option.isSome(transaction) && transaction.value.readOnly !== true
    if (input.holds(value))
      held.set(key, {
        generation,
        rows,
        keptAt: now,
        value,
        missing: null,
      })
    else if (vaultHeld && !writing)
      held.set(key, {
        generation,
        rows,
        keptAt: now,
        value,
        missing: {
          tables: tablesRead,
          localTables: new Set(
            [...tablesRead].filter((table) => !RECORD_STORE_TABLES.has(table)),
          ),
          readFrom,
        },
      })
    else held.delete(key)
    input.kept.set(database.db, held)
    return value
  })
}

const keptSecrets: KeptByDatabase<Option.Option<Redacted.Redacted>> =
  new WeakMap()

const keptAccounts: KeptByDatabase<boolean> = new WeakMap()

export type HostAccountPluginOptions = {
  readonly [key: string]: Schema.Json
}

type HostAccountSettingsReader = (personId: string) => Effect.Effect<{
  readonly plugins?: Readonly<
    Record<string, { readonly options?: HostAccountPluginOptions | undefined }>
  >
} | null>

const settingsReadersByDatabase = new WeakMap<
  object,
  HostAccountSettingsReader
>()

export const holdHostOwnerAccountSettingsReader = (
  database: SqliteGatewayDatabase["Service"],
  readSettings: HostAccountSettingsReader,
) =>
  Effect.sync(() => {
    settingsReadersByDatabase.set(database.db, readSettings)
  })

export function hostOwnerPluginOptions(
  pluginId: string,
): Effect.Effect<
  Option.Option<HostAccountPluginOptions>,
  never,
  SqliteGatewayDatabase | OuterUsersRepository
> {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const readSettings = settingsReadersByDatabase.get(database.db)
    if (readSettings === undefined)
      return Option.none<HostAccountPluginOptions>()
    const personId = (yield* (yield* OuterUsersRepository).getServerSettings(
      null,
    )).hostOwnerPersonId
    if (personId === null) return Option.none<HostAccountPluginOptions>()
    const settings = yield* readSettings(personId)
    return Option.fromNullishOr(settings?.plugins?.[pluginId]?.options)
  })
}

export function hostOwnerAccountSecret(pluginId: string, kindId?: string) {
  return keptForHostOwner({
    kept: keptSecrets,
    pluginId,
    ...(kindId === undefined ? {} : { kindId }),
    withoutOwner: Option.none<Redacted.Redacted>(),
    holds: Option.isSome,
    read: (personId) =>
      personPluginAccountSecret({
        personId,
        pluginId,
        ...(kindId === undefined ? {} : { kindId }),
      }),
  })
}

export function hostOwnerHasAccount(pluginId: string, kindId?: string) {
  return keptForHostOwner({
    kept: keptAccounts,
    pluginId,
    ...(kindId === undefined ? {} : { kindId }),
    withoutOwner: false,
    holds: (held) => held,
    read: (personId) =>
      personHasPluginAccount({
        personId,
        pluginId,
        ...(kindId === undefined ? {} : { kindId }),
      }),
  })
}
