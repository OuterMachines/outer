import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { ProviderCredentialFreshness } from "#outer/credentials/provider-credential-freshness"
import { and, eq, ne } from "drizzle-orm"
import { Effect, Option, Redacted, Schema, type Types } from "effect"
import {
  outerPluginAccountRemovals,
  outerPluginAccounts,
} from "#outer/database/identity-auth-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  type GatewayProviderAuthCredential,
  GatewayProviderAuthCredentialSchema,
} from "#outer/gateway/http/types"
import {
  computerSecretRef,
  forgetOnComputer,
  keepOnComputer,
  readOnComputer,
} from "#outer/plugins/account-custody"
import { noteAccountChanged } from "#outer/plugins/account-changes"
import { rowFamily } from "#outer/plugins/account-families"
import { LentAccessSchema } from "#outer/plugins/account-borrow"
import { modelAccountCredential } from "#outer/plugins/model-accounts"
import { forgetLentAccess } from "#outer/plugins/lent-access"
import {
  followReplacedAccounts,
  noteReplacedAccounts,
} from "#outer/plugins/replaced-accounts"
import {
  dropPluginAccountRow,
  forgetDroppedPluginAccount,
  keepSmallestTwin,
  type PluginAccountRow,
} from "#outer/plugins/plugin-accounts"

export const CustodyAccountSchema = Schema.Struct({
  accountId: Schema.NonEmptyString,
  pluginId: Schema.NonEmptyString,
  identity: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  kindId: Schema.NonEmptyString,
  scopes: Schema.Array(Schema.String),
  isDefault: Schema.Boolean,
  egressOnly: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  providerId: Schema.NullOr(Schema.String),
  family: Schema.NullOr(Schema.String),
  credentialType: Schema.NullOr(Schema.Literals(["api_key", "oauth"])),
  version: Schema.Int,
  importSource: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  vaultName: Schema.NullOr(Schema.String),
  secret: Schema.NullOr(Schema.String),
  lentBy: Schema.NullOr(Schema.String),
  lentAccess: Schema.NullOr(LentAccessSchema),
})
export type CustodyAccount = typeof CustodyAccountSchema.Type

const decodeScopes = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)
const decodeCredential = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayProviderAuthCredentialSchema),
)

function lentAccessOf(
  credential: Extract<
    GatewayProviderAuthCredential,
    { readonly type: "oauth" }
  >,
) {
  const access: Types.Mutable<typeof LentAccessSchema.Type> = {
    access: credential.access,
  }
  if (credential.expires !== undefined) access.expires = credential.expires
  if (credential.accountId !== undefined)
    access.accountId = credential.accountId
  if (credential.enterpriseUrl !== undefined)
    access.enterpriseUrl = credential.enterpriseUrl
  return access
}

const credentialTypeOf = (value: string | null) =>
  value === "api_key" || value === "oauth" ? value : null

export const sharedAccountRow = (row: PluginAccountRow) =>
  row.pluginId !== "" && row.carriedFrom === null

export function custodyAccountOf(row: PluginAccountRow, keeper: string) {
  return Effect.gen(function* () {
    const held =
      row.custody === "computer"
        ? yield* readOnComputer(row.secretName)
        : Option.none<Redacted.Redacted>()
    const credential = Option.flatMap(held, (secret) =>
      decodeCredential(Redacted.value(secret)),
    )
    const lends =
      row.custody === "computer" &&
      (row.importSource !== null ||
        (Option.isSome(credential) &&
          credential.value.type === "oauth" &&
          (credential.value.refresh?.trim().length ?? 0) > 0))
    if (row.custody === "computer" && Option.isNone(held))
      return Option.none<CustodyAccount>()
    const lentAccess = lends
      ? Option.getOrNull(credential)
      : row.custody === "lent" && row.providerId !== null
        ? Option.getOrNull(
            yield* modelAccountCredential({
              ...row,
              providerId: row.providerId,
            }),
          )
        : null
    const account: CustodyAccount = {
      accountId: row.accountId,
      pluginId: row.pluginId,
      identity: row.identity,
      label: row.label,
      kindId: row.kindId,
      scopes: Option.getOrElse(
        decodeScopes(row.scopesJson),
        (): ReadonlyArray<string> => [],
      ),
      isDefault: row.isDefault === 1,
      egressOnly: row.egressOnly === 1,
      problem: row.problem,
      providerId: row.providerId,
      family: row.family,
      credentialType: credentialTypeOf(row.credentialType),
      version: row.version,
      importSource: row.importSource,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      vaultName: row.custody === "vault" ? row.secretName : null,
      secret:
        row.custody === "computer" && !lends && Option.isSome(held)
          ? Redacted.value(held.value)
          : null,
      lentBy: lends ? keeper : row.custody === "lent" ? row.lentBy : null,
      lentAccess:
        lentAccess?.type === "oauth" && lentAccess.access !== ""
          ? lentAccessOf(lentAccess)
          : null,
    }
    return Option.some(account)
  })
}

export function removeAccountHere(input: {
  readonly personId: string
  readonly accountId: string
  readonly version: number
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const outcome = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const existing = yield* database.db
          .select()
          .from(outerPluginAccounts)
          .where(eq(outerPluginAccounts.accountId, input.accountId))
          .get()
          .pipe(Effect.orDie)
        if (existing !== undefined && existing.personId !== input.personId)
          return { held: undefined, allowed: false }
        const existingRemoval = yield* database.db
          .select()
          .from(outerPluginAccountRemovals)
          .where(eq(outerPluginAccountRemovals.accountId, input.accountId))
          .get()
          .pipe(Effect.orDie)
        if (
          existingRemoval !== undefined &&
          existingRemoval.personId !== input.personId
        )
          return { held: undefined, allowed: false }
        if (existing !== undefined && existing.version > input.version)
          return { held: undefined, allowed: false }
        yield* database.db
          .delete(outerPluginAccounts)
          .where(
            and(
              eq(outerPluginAccounts.accountId, input.accountId),
              eq(outerPluginAccounts.personId, input.personId),
            ),
          )
          .run()
          .pipe(Effect.orDie)
        yield* database.db
          .insert(outerPluginAccountRemovals)
          .values({
            accountId: input.accountId,
            personId: input.personId,
            version: input.version,
            removedAt: new Date().toISOString(),
          })
          .onConflictDoUpdate({
            target: outerPluginAccountRemovals.accountId,
            set: { version: input.version },
          })
          .run()
          .pipe(Effect.orDie)
        return { held: existing, allowed: true }
      }),
      database,
    )
    if (!outcome.allowed) return { removed: false, moved: false }
    const held = outcome.held
    if (held?.custody === "computer" || held?.custody === "lent")
      yield* forgetOnComputer(held.secretName)
    forgetLentAccess(input.accountId)
    if (held !== undefined) yield* noteAccountChanged(database, held.pluginId)
    return {
      removed: held !== undefined,
      moved: held !== undefined && held.providerId !== null,
    }
  })
}

function keptAccessOutlasts(
  secretName: string,
  incoming: typeof LentAccessSchema.Type,
) {
  return readOnComputer(secretName).pipe(
    Effect.map((held) =>
      Option.exists(
        Option.flatMap(held, (secret) =>
          decodeCredential(Redacted.value(secret)),
        ),
        (kept) =>
          kept.type === "oauth" &&
          (kept.expires ?? 0) > (incoming.expires ?? 0),
      ),
    ),
  )
}

function laterDefaultHeld(input: {
  readonly personId: string
  readonly family: string
  readonly account: CustodyAccount
  readonly twinId: string | undefined
}) {
  return Effect.gen(function* () {
    const rows = yield* (yield* SqliteGatewayDatabase).db
      .select({
        accountId: outerPluginAccounts.accountId,
        updatedAt: outerPluginAccounts.updatedAt,
      })
      .from(outerPluginAccounts)
      .where(
        and(
          eq(outerPluginAccounts.personId, input.personId),
          eq(outerPluginAccounts.family, input.family),
          eq(outerPluginAccounts.isDefault, 1),
          ne(outerPluginAccounts.accountId, input.account.accountId),
        ),
      )
      .all()
      .pipe(Effect.orDie)
    return rows.some(
      (row) =>
        row.accountId !== input.twinId &&
        (row.updatedAt > input.account.updatedAt ||
          (row.updatedAt === input.account.updatedAt &&
            row.accountId > input.account.accountId)),
    )
  })
}

function secretMissingHere(held: PluginAccountRow, account: CustodyAccount) {
  const carried =
    (held.custody === "computer" && account.secret !== null) ||
    (held.custody === "lent" && account.lentAccess !== null)
  return carried
    ? readOnComputer(held.secretName).pipe(Effect.map(Option.isNone))
    : Effect.succeed(false)
}

export function installAccountHere(input: {
  readonly personId: string
  readonly account: CustodyAccount
  readonly localComputerId: string
  readonly receivedFrom: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const account = input.account
    const accountId = account.accountId
    const version = account.version
    const existingById = yield* database.db
      .select()
      .from(outerPluginAccounts)
      .where(eq(outerPluginAccounts.accountId, accountId))
      .get()
      .pipe(Effect.orDie)
    if (existingById !== undefined && existingById.personId !== input.personId)
      return { installed: false, moved: false }
    const held = existingById
    if (held !== undefined && held.version > version)
      return { installed: false, moved: false }
    const secretMissing =
      held !== undefined && (yield* secretMissingHere(held, account))
    const twin = (yield* database.db
      .select()
      .from(outerPluginAccounts)
      .where(
        and(
          eq(outerPluginAccounts.personId, input.personId),
          eq(outerPluginAccounts.pluginId, account.pluginId),
          eq(outerPluginAccounts.kindId, account.kindId),
          eq(outerPluginAccounts.identity, account.identity),
          ne(outerPluginAccounts.accountId, accountId),
        ),
      )
      .all()
      .pipe(Effect.orDie)).find((row) => row.carriedFrom === null)
    if (twin !== undefined && twin.accountId < accountId) {
      const replaced = [{ accountId, keptId: twin.accountId }]
      yield* noteReplacedAccounts({ personId: input.personId, replaced })
      yield* followReplacedAccounts({ personId: input.personId, replaced })
      return { installed: false, moved: false }
    }
    const family = yield* rowFamily(account)
    const isDefault =
      account.isDefault &&
      !(yield* laterDefaultHeld({
        personId: input.personId,
        family,
        account,
        twinId: twin?.accountId,
      }))
    const keptHere =
      account.lentBy === input.localComputerId && held?.custody === "computer"
    const custody: Types.Mutable<{
      custody: "vault" | "computer" | "lent"
      secretName: string
      lentBy: string | null
    }> = keptHere
      ? { custody: "computer", secretName: held.secretName, lentBy: null }
      : account.lentBy !== null
        ? {
            custody: "lent",
            secretName: yield* computerSecretRef({
              personId: input.personId,
              accountId,
            }),
            lentBy: account.lentBy,
          }
        : account.vaultName !== null
          ? { custody: "vault", secretName: account.vaultName, lentBy: null }
          : { custody: "computer", secretName: "", lentBy: null }
    const freshAccess =
      !keptHere &&
      custody.custody === "lent" &&
      account.lentAccess !== null &&
      !(
        held?.custody === "lent" &&
        (yield* keptAccessOutlasts(custody.secretName, account.lentAccess))
      )
    if (freshAccess && account.lentAccess !== null)
      yield* keepOnComputer({
        personId: input.personId,
        accountId,
        secret: Redacted.make(
          JSON.stringify({ type: "oauth", ...account.lentAccess }),
        ),
      })
    if (!keptHere && custody.custody === "computer") {
      if (account.secret === null) return { installed: false, moved: false }
      custody.secretName = yield* keepOnComputer({
        personId: input.personId,
        accountId,
        secret: Redacted.make(account.secret),
      })
    }
    const fields = {
      personId: input.personId,
      pluginId: account.pluginId,
      identity: account.identity,
      label: account.label,
      kindId: account.kindId,
      secretName: custody.secretName,
      scopesJson: JSON.stringify(account.scopes),
      isDefault: isDefault ? 1 : 0,
      egressOnly: account.egressOnly ? 1 : 0,
      problem: account.problem,
      providerId: account.providerId,
      family,
      credentialType: account.credentialType,
      version,
      custody: custody.custody,
      lentBy: custody.lentBy,
      importSource: account.importSource,
      receivedFrom: keptHere ? null : input.receivedFrom,
      carriedFrom: null,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    }
    const replacedTwin =
      twin === undefined
        ? []
        : [{ accountId: twin.accountId, keptId: accountId }]
    yield* noteReplacedAccounts({
      personId: input.personId,
      replaced: replacedTwin,
    })
    const committed = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const currentById = yield* database.db
          .select({ personId: outerPluginAccounts.personId })
          .from(outerPluginAccounts)
          .where(eq(outerPluginAccounts.accountId, accountId))
          .get()
          .pipe(Effect.orDie)
        if (
          currentById !== undefined &&
          currentById.personId !== input.personId
        )
          return false
        if (twin !== undefined) yield* dropPluginAccountRow(twin)
        if (isDefault)
          yield* database.db
            .update(outerPluginAccounts)
            .set({ isDefault: 0 })
            .where(
              and(
                eq(outerPluginAccounts.personId, input.personId),
                eq(outerPluginAccounts.family, family),
                ne(outerPluginAccounts.accountId, accountId),
              ),
            )
            .run()
            .pipe(Effect.orDie)
        yield* database.db
          .insert(outerPluginAccounts)
          .values({ accountId, ...fields })
          .onConflictDoUpdate({
            target: outerPluginAccounts.accountId,
            set: fields,
          })
          .run()
          .pipe(Effect.orDie)
        yield* database.db
          .delete(outerPluginAccountRemovals)
          .where(
            and(
              eq(outerPluginAccountRemovals.accountId, accountId),
              eq(outerPluginAccountRemovals.personId, input.personId),
            ),
          )
          .run()
          .pipe(Effect.orDie)
        return true
      }),
      database,
    )
    if (!committed) return { installed: false, moved: false }
    yield* followReplacedAccounts({
      personId: input.personId,
      replaced: replacedTwin,
    })
    if (twin !== undefined) yield* forgetDroppedPluginAccount(twin)
    if (held?.custody === "computer" && custody.custody === "lent")
      yield* forgetOnComputer(held.secretName)
    if (custody.custody !== "lent" || freshAccess) forgetLentAccess(accountId)
    const merged = yield* keepSmallestTwin({
      personId: input.personId,
      pluginId: account.pluginId,
      kindId: account.kindId,
      identity: account.identity,
    })
    yield* noteAccountChanged(database, account.pluginId)
    const rowMoved =
      held === undefined ||
      secretMissing ||
      held.problem !== account.problem ||
      held.label !== account.label ||
      held.isDefault !== fields.isDefault
    return {
      installed: true,
      moved:
        (account.providerId !== null && rowMoved) ||
        (twin !== undefined && twin.providerId !== null) ||
        merged.removed.some((row) => row.providerId !== null),
    }
  })
}

export function warmLentAccount(input: {
  readonly personId: string
  readonly account: {
    readonly accountId: string
    readonly providerId: string | null
  }
}) {
  return Effect.gen(function* () {
    const providerId = input.account.providerId
    if (providerId === null) return
    yield* (yield* ProviderCredentialFreshness)
      .ensureFresh({
        personId: input.personId,
        providerId,
        connectionId: input.account.accountId,
      })
      .pipe(Effect.ignore, Effect.forkDetach)
  })
}

export function warmLentAccounts() {
  return Effect.gen(function* () {
    const lent = yield* (yield* SqliteGatewayDatabase).db
      .select()
      .from(outerPluginAccounts)
      .where(eq(outerPluginAccounts.custody, "lent"))
      .all()
      .pipe(Effect.orDie)
    for (const row of lent)
      yield* warmLentAccount({ personId: row.personId, account: row })
    return lent.length
  })
}
