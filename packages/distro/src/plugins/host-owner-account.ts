import {
  SqliteGatewayDatabase,
  SqliteTablesRead,
} from "@outer/gate-adapters/sqlite"
import { getTableName } from "drizzle-orm"
import { Clock, Effect, Option, type Redacted } from "effect"
import {
  outerFleetCertifiedComputerAuthorProjections,
  outerFleetCertifiedComputerAuthorTransitions,
  outerFleetFactAuthorSequences,
  outerFleetFactCausalEdges,
  outerFleetFactEquivocations,
  outerFleetFactFrontierMembers,
  outerFleetFactFrontiers,
  outerFleetFacts,
} from "#outer/database/fleet-fact-schema"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { lastWrittenAt, noteTablesRead } from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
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

const FACT_STORE_TABLES: ReadonlySet<string> = new Set(
  [
    outerFleetFacts,
    outerFleetFactAuthorSequences,
    outerFleetFactCausalEdges,
    outerFleetFactFrontiers,
    outerFleetFactFrontierMembers,
    outerFleetCertifiedComputerAuthorProjections,
    outerFleetCertifiedComputerAuthorTransitions,
    outerFleetFactEquivocations,
  ].map((table) => getTableName(table)),
)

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
    const key = `${personId}\n${input.pluginId}`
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
            [...tablesRead].filter((table) => !FACT_STORE_TABLES.has(table)),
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

export function hostOwnerAccountSecret(pluginId: string) {
  return keptForHostOwner({
    kept: keptSecrets,
    pluginId,
    withoutOwner: Option.none<Redacted.Redacted>(),
    holds: Option.isSome,
    read: (personId) => personPluginAccountSecret({ personId, pluginId }),
  })
}

export function hostOwnerHasAccount(pluginId: string) {
  return keptForHostOwner({
    kept: keptAccounts,
    pluginId,
    withoutOwner: false,
    holds: (held) => held,
    read: (personId) => personHasPluginAccount({ personId, pluginId }),
  })
}
