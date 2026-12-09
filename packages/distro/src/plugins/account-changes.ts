import type { FleetSpaceCredentialGrantV2 } from "@outer/gate/contracts/fleet-space-credential"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option, PubSub } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { ACCOUNT_TOKEN_PREFIX } from "#outer/passwords/vault-service"

type AccountChanges = {
  generation: number
  signIns: number
  readonly byPlugin: Map<string, number>
  readonly hub: PubSub.PubSub<void>
}

const accountChangesByDatabase = new WeakMap<object, AccountChanges>()
const custodyDueByDatabase = new WeakMap<object, PubSub.PubSub<void>>()

type AccountTakenHere = {
  readonly personId: string
  readonly accountId: string
}

const takenByDatabase = new WeakMap<object, PubSub.PubSub<AccountTakenHere>>()

export const EGRESS_ONLY_SECRET_SEGMENT = "egress."
const ACCOUNT_ID_SEPARATOR = ".account_"

export function pluginAccountSecretSegment(pluginId: string) {
  return pluginId.replaceAll(/[^A-Za-z0-9._-]/gu, "-")
}

function accountSecretPlugin(username: string) {
  if (!username.startsWith(ACCOUNT_TOKEN_PREFIX)) return Option.none<string>()
  const named = username.slice(ACCOUNT_TOKEN_PREFIX.length)
  const readable = named.startsWith(EGRESS_ONLY_SECRET_SEGMENT)
    ? named.slice(EGRESS_ONLY_SECRET_SEGMENT.length)
    : named
  const end = readable.lastIndexOf(ACCOUNT_ID_SEPARATOR)
  return end <= 0 ? Option.none<string>() : Option.some(readable.slice(0, end))
}

type AccountCustodyChange =
  | { readonly kind: "every_account" }
  | { readonly kind: "plugin"; readonly segment: string }
  | { readonly kind: "none" }

const everyAccount: AccountCustodyChange = { kind: "every_account" }
const noAccount: AccountCustodyChange = { kind: "none" }

function subjectChange(
  subject: FleetSpaceCredentialGrantV2["subject"] | undefined,
): AccountCustodyChange {
  if (subject === undefined) return everyAccount
  if (subject.kind !== "password") return noAccount
  return Option.match(accountSecretPlugin(subject.username), {
    onNone: () => noAccount,
    onSome: (segment): AccountCustodyChange => ({ kind: "plugin", segment }),
  })
}

function accountChangesOf(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = accountChangesByDatabase.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.sliding<void>(1)
    const raced = accountChangesByDatabase.get(database.db)
    if (raced !== undefined) return raced
    const made: AccountChanges = {
      generation: 0,
      signIns: 0,
      byPlugin: new Map(),
      hub,
    }
    accountChangesByDatabase.set(database.db, made)
    return made
  })
}

export function openAccountChanges(database: SqliteGatewayDatabaseService) {
  return accountChangesOf(database).pipe(Effect.map((changes) => changes.hub))
}

type AccountGenerations = {
  readonly generation: number
  readonly byPlugin: ReadonlyMap<string, number>
}

const NO_ACCOUNT_GENERATIONS: AccountGenerations = {
  generation: 0,
  byPlugin: new Map(),
}

export function accountGenerations(
  database: SqliteGatewayDatabaseService,
): AccountGenerations {
  const changes = accountChangesByDatabase.get(database.db)
  return changes === undefined
    ? NO_ACCOUNT_GENERATIONS
    : { generation: changes.generation, byPlugin: new Map(changes.byPlugin) }
}

type AccountsChangedSince =
  | { readonly kind: "every_account" }
  | { readonly kind: "plugins"; readonly segments: ReadonlySet<string> }

export function accountsChangedSince(
  seen: AccountGenerations,
  now: AccountGenerations,
): AccountsChangedSince {
  if (now.generation !== seen.generation) return { kind: "every_account" }
  return {
    kind: "plugins",
    segments: new Set(
      [...now.byPlugin]
        .filter(([segment, count]) => seen.byPlugin.get(segment) !== count)
        .map(([segment]) => segment),
    ),
  }
}

export function accountsChangedFor(
  changed: AccountsChangedSince,
  pluginId: string | undefined,
) {
  return changed.kind === "every_account"
    ? true
    : pluginId !== undefined &&
        changed.segments.has(pluginAccountSecretSegment(pluginId))
}

export function accountsGeneration(
  database: SqliteGatewayDatabaseService,
  pluginId: string,
) {
  const changes = accountChangesByDatabase.get(database.db)
  if (changes === undefined) return "0:0"
  return `${changes.generation}:${changes.byPlugin.get(pluginAccountSecretSegment(pluginId)) ?? 0}`
}

function noted(
  database: SqliteGatewayDatabaseService,
  change: AccountCustodyChange,
  refreshed = false,
) {
  if (change.kind === "none") return Effect.void
  return afterSqliteTransactionCommit(
    accountChangesOf(database).pipe(
      Effect.tap((changes) =>
        Effect.sync(() => {
          if (!refreshed) changes.signIns += 1
          if (change.kind === "every_account") changes.generation += 1
          else
            changes.byPlugin.set(
              change.segment,
              (changes.byPlugin.get(change.segment) ?? 0) + 1,
            )
        }),
      ),
      Effect.flatMap((changes) => PubSub.publish(changes.hub, undefined)),
      Effect.asVoid,
    ),
    database,
    change.kind === "every_account"
      ? "plugin-accounts-changed"
      : `plugin-accounts-changed:${change.segment}`,
  )
}

export function noteAccountChanged(
  database: SqliteGatewayDatabaseService,
  pluginId: string,
) {
  return noted(database, {
    kind: "plugin",
    segment: pluginAccountSecretSegment(pluginId),
  })
}

export function noteAccountRefreshed(
  database: SqliteGatewayDatabaseService,
  pluginId: string,
) {
  return noted(
    database,
    { kind: "plugin", segment: pluginAccountSecretSegment(pluginId) },
    true,
  )
}

export function accountSignIns(database: SqliteGatewayDatabaseService) {
  return accountChangesByDatabase.get(database.db)?.signIns ?? 0
}

export function openAccountCustodyDue(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = custodyDueByDatabase.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.sliding<void>(1)
    const raced = custodyDueByDatabase.get(database.db)
    if (raced !== undefined) return raced
    custodyDueByDatabase.set(database.db, hub)
    return hub
  })
}

export function noteAccountCustodyDue(database: SqliteGatewayDatabaseService) {
  return afterSqliteTransactionCommit(
    openAccountCustodyDue(database).pipe(
      Effect.flatMap((hub) => PubSub.publish(hub, undefined)),
      Effect.asVoid,
    ),
    database,
    "plugin-account-custody-due",
  )
}

export function openAccountsTakenHere(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = takenByDatabase.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.sliding<AccountTakenHere>(1024)
    const raced = takenByDatabase.get(database.db)
    if (raced !== undefined) return raced
    takenByDatabase.set(database.db, hub)
    return hub
  })
}

export function noteAccountTakenHere(
  database: SqliteGatewayDatabaseService,
  taken: AccountTakenHere,
) {
  return openAccountsTakenHere(database).pipe(
    Effect.flatMap((hub) => PubSub.publish(hub, taken)),
    Effect.asVoid,
  )
}

export function noteSpaceCredentialChanged(
  database: SqliteGatewayDatabaseService,
  subject: FleetSpaceCredentialGrantV2["subject"] | undefined,
) {
  return noted(database, subjectChange(subject))
}

export function noteCredentialRecipientChanged(
  database: SqliteGatewayDatabaseService,
) {
  return noted(database, everyAccount).pipe(
    Effect.andThen(noteAccountCustodyDue(database)),
  )
}
