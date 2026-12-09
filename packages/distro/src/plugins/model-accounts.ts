import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq, isNotNull, isNull, ne } from "drizzle-orm"
import { Effect, Option, Redacted, Schema, type Types } from "effect"
import { outerPluginAccounts } from "#outer/database/identity-auth-schema"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { lastWrittenAt } from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import {
  type GatewayProviderAuthCredential,
  GatewayProviderAuthCredentialSchema,
  type GatewayProviderAuthRecord,
} from "#outer/gateway/http/types"
import {
  noteAccountCustodyDue,
  noteAccountRefreshed,
} from "#outer/plugins/account-changes"
import { keepOnComputer, readOnComputer } from "#outer/plugins/account-custody"
import {
  heldLentAccess,
  holdLentAccess,
  type LentAccess,
} from "#outer/plugins/lent-access"
import type { PluginAccountRow } from "#outer/plugins/plugin-accounts"

const decodeCredential = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayProviderAuthCredentialSchema),
)

export type ModelAccountRow = PluginAccountRow & {
  readonly providerId: string
}

const isModelAccount = (row: PluginAccountRow): row is ModelAccountRow =>
  row.providerId !== null

const MODEL_ACCOUNT_TABLES = ["outer_plugin_accounts"]
const MODEL_ACCOUNTS_KEPT = 1024

const keptModelAccounts = new Map<
  string,
  { readonly generation: number; readonly rows: ReadonlyArray<ModelAccountRow> }
>()

function modelAccountRowsNow(
  database: SqliteGatewayDatabaseService,
  personId: string,
) {
  return database.db
    .select()
    .from(outerPluginAccounts)
    .where(
      and(
        eq(outerPluginAccounts.personId, personId),
        isNotNull(outerPluginAccounts.providerId),
        isNull(outerPluginAccounts.carriedFrom),
        ne(outerPluginAccounts.pluginId, ""),
      ),
    )
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) =>
        rows
          .filter(isModelAccount)
          .toSorted(
            (a, b) =>
              b.isDefault - a.isDefault ||
              a.createdAt.localeCompare(b.createdAt) ||
              a.accountId.localeCompare(b.accountId),
          ),
      ),
    )
}

export function modelAccountRows(personId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const key = `${database.path}\0${personId}`
    const generation = lastWrittenAt(
      writeClockOf(database),
      MODEL_ACCOUNT_TABLES,
    )
    const known = keptModelAccounts.get(key)
    if (known !== undefined && known.generation === generation)
      return known.rows
    const rows = yield* modelAccountRowsNow(database, personId)
    const active = yield* SqliteTransactionContext
    if (
      Option.isSome(active) &&
      active.value.database === database.db &&
      active.value.readOnly !== true
    )
      return rows
    if (keptModelAccounts.size >= MODEL_ACCOUNTS_KEPT) keptModelAccounts.clear()
    keptModelAccounts.set(key, { generation, rows })
    return rows
  })
}

const credentialTypeOf = (row: ModelAccountRow) =>
  row.credentialType === "api_key"
    ? ("api_key" as const)
    : row.credentialType === "oauth"
      ? ("oauth" as const)
      : null

export function modelAccountRecord(
  row: ModelAccountRow,
): GatewayProviderAuthRecord {
  const record: Types.Mutable<GatewayProviderAuthRecord> = {
    personId: row.personId,
    providerId: row.providerId,
    connectionId: row.accountId,
    credentialVersion: String(row.version),
    accountProviderId: row.family ?? row.providerId,
    accountId: row.accountId,
    methodId: row.kindId,
    credentialType: credentialTypeOf(row),
    credential: null,
    connected: true,
    updatedAt: row.updatedAt,
  }
  if (row.importSource !== null) record.importSource = row.importSource
  if (row.custody === "lent" && row.lentBy !== null) record.lentBy = row.lentBy
  if (row.problem !== null) record.reconnectRequired = true
  return record
}

const NOTHING_LENT_YET: LentAccess = { type: "oauth", access: "", expires: 0 }

export function modelAccountCredential(row: ModelAccountRow) {
  return Effect.gen(function* () {
    if (row.custody === "lent") {
      const held = heldLentAccess(row.accountId, row.version)
      if (held !== undefined)
        return Option.some<GatewayProviderAuthCredential>(held)
      const kept = Option.flatMap(
        yield* readOnComputer(row.secretName),
        (secret) => decodeCredential(Redacted.value(secret)),
      )
      if (Option.isSome(kept) && kept.value.type === "oauth")
        holdLentAccess({
          accountId: row.accountId,
          version: row.version,
          access: kept.value,
        })
      return Option.some(Option.getOrElse(kept, () => NOTHING_LENT_YET))
    }
    if (row.custody !== "computer")
      return Option.none<GatewayProviderAuthCredential>()
    const held = yield* readOnComputer(row.secretName)
    return Option.flatMap(held, (secret) =>
      decodeCredential(Redacted.value(secret)),
    )
  })
}

export function keepRefreshedModelCredential(input: {
  readonly row: ModelAccountRow
  readonly credential: GatewayProviderAuthCredential
}) {
  return Effect.gen(function* () {
    if (input.row.custody === "lent") {
      if (input.credential.type !== "oauth") return true
      holdLentAccess({
        accountId: input.row.accountId,
        version: input.row.version,
        access: input.credential,
      })
      const { refresh: _refresh, ...lent } = input.credential
      yield* keepOnComputer({
        personId: input.row.personId,
        accountId: input.row.accountId,
        secret: Redacted.make(JSON.stringify(lent)),
      })
      return true
    }
    if (input.row.custody !== "computer") return false
    yield* keepOnComputer({
      personId: input.row.personId,
      accountId: input.row.accountId,
      secret: Redacted.make(JSON.stringify(input.credential)),
    })
    const database = yield* SqliteGatewayDatabase
    yield* noteAccountRefreshed(database, input.row.pluginId)
    yield* noteAccountCustodyDue(database)
    return true
  })
}

export function markModelAccountSignInAgain(input: {
  readonly row: ModelAccountRow
  readonly problem: string
}) {
  return Effect.gen(function* () {
    yield* (yield* SqliteGatewayDatabase).db
      .update(outerPluginAccounts)
      .set({
        problem: input.problem,
        version: input.row.version + 1,
        updatedAt: new Date().toISOString(),
      })
      .where(
        and(
          eq(outerPluginAccounts.accountId, input.row.accountId),
          eq(outerPluginAccounts.version, input.row.version),
        ),
      )
      .run()
      .pipe(Effect.orDie)
  })
}
