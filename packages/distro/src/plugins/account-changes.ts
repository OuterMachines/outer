import type { FleetFactEnvelope } from "@outer/gate/contracts/fleet-fact"
import {
  FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
  FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-roster"
import {
  SPACE_CREDENTIAL_ENVELOPE_VERSION,
  SPACE_CREDENTIAL_GRANT_VERSION,
} from "@outer/gate/contracts/fleet-space-credential"
import {
  FLEET_CREDENTIAL_RECIPIENT_VERSION,
  PERSON_ACCOUNT_RECORD_VERSIONS,
} from "@outer/gate/contracts/fleet-space-credential-custody"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option, PubSub, Schema } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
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

const CUSTODY_TRUST_VERSIONS: ReadonlySet<string> = new Set([
  FLEET_CREDENTIAL_RECIPIENT_VERSION,
  FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
  FLEET_COLLECTIVE_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
])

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

const decodeGrantSubject = Schema.decodeUnknownOption(
  Schema.Struct({
    schemaVersion: Schema.Literal(SPACE_CREDENTIAL_GRANT_VERSION),
    subject: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("password"),
        username: Schema.String,
      }),
      Schema.Struct({ kind: Schema.String }),
    ]),
  }),
)

const decodeEnvelopeGrant = Schema.decodeUnknownOption(
  Schema.Struct({
    header: Schema.Struct({
      schemaVersion: Schema.Literal(SPACE_CREDENTIAL_ENVELOPE_VERSION),
      grantFactId: Schema.String,
    }),
  }),
)

const decodeStoredEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      payload: Schema.Struct({
        payload: Schema.Struct({ value: Schema.optional(Schema.Unknown) }),
      }),
    }),
  ),
)

type AccountCustodyChange =
  | { readonly kind: "every_account" }
  | { readonly kind: "plugin"; readonly segment: string }
  | { readonly kind: "none" }

const everyAccount: AccountCustodyChange = { kind: "every_account" }
const noAccount: AccountCustodyChange = { kind: "none" }

function grantChange(
  grant: Option.Option<{
    readonly subject:
      | { readonly kind: "password"; readonly username: string }
      | { readonly kind: string }
  }>,
): AccountCustodyChange {
  if (Option.isNone(grant)) return everyAccount
  const subject = grant.value.subject
  if (subject.kind !== "password" || !("username" in subject)) return noAccount
  return Option.match(accountSecretPlugin(subject.username), {
    onNone: () => noAccount,
    onSome: (segment): AccountCustodyChange => ({ kind: "plugin", segment }),
  })
}

function storedGrantChange(
  database: SqliteGatewayDatabaseService,
  grantFactId: string,
) {
  return database.db
    .select({ envelopeJson: outerFleetFacts.envelopeJson })
    .from(outerFleetFacts)
    .where(eq(outerFleetFacts.factId, grantFactId))
    .limit(1)
    .all()
    .pipe(
      Effect.map(([fact]) =>
        fact === undefined
          ? everyAccount
          : Option.match(decodeStoredEnvelope(fact.envelopeJson), {
              onNone: () => everyAccount,
              onSome: (stored) =>
                grantChange(decodeGrantSubject(stored.payload.payload.value)),
            }),
      ),
      Effect.orElseSucceed(() => everyAccount),
    )
}

function accountCustodyChange(
  database: SqliteGatewayDatabaseService,
  envelope: FleetFactEnvelope,
): Effect.Effect<AccountCustodyChange> {
  const fact = envelope.payload
  if (fact.recordFamily === "fleet_trust")
    return Effect.succeed(
      CUSTODY_TRUST_VERSIONS.has(fact.recordSchemaVersion)
        ? everyAccount
        : noAccount,
    )
  if (fact.recordFamily !== "space_law") return Effect.succeed(noAccount)
  const record = fact.payload.kind === "inline" ? fact.payload.value : undefined
  if (fact.recordSchemaVersion === SPACE_CREDENTIAL_GRANT_VERSION)
    return Effect.succeed(grantChange(decodeGrantSubject(record)))
  if (fact.recordSchemaVersion !== SPACE_CREDENTIAL_ENVELOPE_VERSION)
    return Effect.succeed(noAccount)
  return Option.match(decodeEnvelopeGrant(record), {
    onNone: () => Effect.succeed(everyAccount),
    onSome: (sealed) => storedGrantChange(database, sealed.header.grantFactId),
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

const custodyDueVersions: ReadonlySet<string> = new Set([
  FLEET_CREDENTIAL_RECIPIENT_VERSION,
  ...PERSON_ACCOUNT_RECORD_VERSIONS,
])

export function noteAccountCustodyFact(
  database: SqliteGatewayDatabaseService,
  envelope: FleetFactEnvelope,
) {
  return accountCustodyChange(database, envelope).pipe(
    Effect.flatMap((change) => noted(database, change)),
    Effect.andThen(
      envelope.payload.recordFamily === "fleet_trust" &&
        custodyDueVersions.has(envelope.payload.recordSchemaVersion)
        ? noteAccountCustodyDue(database)
        : Effect.void,
    ),
  )
}
