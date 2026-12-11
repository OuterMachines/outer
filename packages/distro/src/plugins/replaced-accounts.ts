import type {
  AccountAgents,
  AccountSettings,
} from "@outer/gate/contracts/account-settings"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Cause, Clock, Effect } from "effect"
import { outerPluginAccounts } from "#outer/database/identity-auth-schema"
import {
  accountSettingsForPerson,
  updateAccountSettings,
} from "#outer/users/account-settings"

const REPLACEMENTS_KEPT_MS = 10 * 60 * 1_000
const REPLACEMENT_HOPS = 8

type Replacement = { readonly keptId: string; readonly at: number }

const replacementsByDatabase = new WeakMap<object, Map<string, Replacement>>()

const replacementKey = (personId: string, accountId: string) =>
  `${personId}\u0000${accountId}`

type ReplacedAccount = {
  readonly accountId: string
  readonly keptId: string
}

export function accountInPlaceOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly personId: string
  readonly accountId: string
  readonly held: ReadonlySet<string>
}) {
  if (input.held.has(input.accountId)) return input.accountId
  const replacements = replacementsByDatabase.get(input.database.db)
  let current = input.accountId
  for (let hop = 0; hop < REPLACEMENT_HOPS; hop += 1) {
    const replaced = replacements?.get(replacementKey(input.personId, current))
    if (replaced === undefined) return input.accountId
    if (input.held.has(replaced.keptId)) return replaced.keptId
    current = replaced.keptId
  }
  return input.accountId
}

export function agentsInPlaceOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly personId: string
  readonly agents: AccountAgents
  readonly held: ReadonlySet<string>
}): AccountAgents {
  return Object.fromEntries(
    Object.entries(input.agents).map(([agentId, agent]) => [
      agentId,
      {
        ...agent,
        harnesses: agent.harnesses.map((harness) =>
          harness.accounts === undefined
            ? harness
            : {
                ...harness,
                accounts: Object.fromEntries(
                  Object.entries(harness.accounts).map(
                    ([family, accountId]) => [
                      family,
                      accountId === null
                        ? null
                        : accountInPlaceOf({ ...input, accountId }),
                    ],
                  ),
                ),
              },
        ),
      },
    ]),
  )
}

export function noteReplacedAccounts(input: {
  readonly personId: string
  readonly replaced: ReadonlyArray<ReplacedAccount>
}) {
  return Effect.gen(function* () {
    if (input.replaced.length === 0) return
    const database = yield* SqliteGatewayDatabase
    const now = yield* Clock.currentTimeMillis
    const held =
      replacementsByDatabase.get(database.db) ?? new Map<string, Replacement>()
    for (const [key, replaced] of held)
      if (now - replaced.at > REPLACEMENTS_KEPT_MS) held.delete(key)
    for (const { accountId, keptId } of input.replaced)
      if (accountId !== keptId)
        held.set(replacementKey(input.personId, accountId), {
          keptId,
          at: now,
        })
    replacementsByDatabase.set(database.db, held)
  })
}

function heldAccountIds(personId: string) {
  return Effect.gen(function* () {
    const rows = yield* (yield* SqliteGatewayDatabase).db
      .select({ accountId: outerPluginAccounts.accountId })
      .from(outerPluginAccounts)
      .where(eq(outerPluginAccounts.personId, personId))
      .all()
      .pipe(Effect.orDie)
    return new Set(rows.map((row) => row.accountId))
  })
}

const namesReplacedAccount = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly personId: string
  readonly settings: AccountSettings | null
  readonly held: ReadonlySet<string>
}) =>
  Object.values(input.settings?.agents ?? {}).some((agent) =>
    agent.harnesses.some((harness) =>
      Object.values(harness.accounts ?? {}).some(
        (accountId) =>
          accountId !== null &&
          accountInPlaceOf({ ...input, accountId }) !== accountId,
      ),
    ),
  )

function settingsFollowReplacedAccounts(personId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const held = yield* heldAccountIds(personId)
    if (
      !namesReplacedAccount({
        database,
        personId,
        held,
        settings: yield* accountSettingsForPerson(personId),
      })
    )
      return
    yield* updateAccountSettings({
      personId,
      change: (settings) =>
        settings.agents === undefined
          ? settings
          : {
              ...settings,
              agents: agentsInPlaceOf({
                database,
                personId,
                held,
                agents: settings.agents,
              }),
            },
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "An agent's settings still name an account its twin replaced; its Tasks on this computer sign in with the twin.",
            { personId, cause },
          ),
    ),
  )
}

export function followReplacedAccounts(input: {
  readonly personId: string
  readonly replaced: ReadonlyArray<ReplacedAccount>
}) {
  return input.replaced.length === 0
    ? Effect.void
    : settingsFollowReplacedAccounts(input.personId).pipe(
        Effect.forkDetach,
        Effect.asVoid,
      )
}
