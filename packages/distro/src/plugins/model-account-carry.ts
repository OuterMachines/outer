import type { PluginAccountKind } from "@outer/gate/contracts/account-settings"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNotNull } from "drizzle-orm"
import { Effect, Option, Redacted, Schema } from "effect"
import { outerPluginAccounts } from "#outer/database/identity-auth-schema"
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
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import type { PluginAccountRow } from "#outer/plugins/plugin-accounts"
import { providerAuthAccountLabel } from "#outer/users/provider-auth-account-identity"

const decodeCredential = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayProviderAuthCredentialSchema),
)

const lastFour = (text: string) => `…${text.slice(-4)}`

function carriedIdentity(
  kind: PluginAccountKind,
  credential: GatewayProviderAuthCredential,
) {
  if (credential.type === "api_key")
    return `${kind.label} ${lastFour(credential.key)}`
  if (credential.refresh === undefined || credential.refresh.trim() === "")
    return `${kind.label} ${lastFour(credential.access)}`
  return (
    providerAuthAccountLabel(credential) ??
    credential.accountId?.trim() ??
    "Signed-in account"
  )
}

function carriedCredential(row: PluginAccountRow) {
  return Effect.gen(function* () {
    if (row.carriedFrom === null)
      return Option.none<GatewayProviderAuthCredential>()
    const held = yield* readOnComputer(row.carriedFrom)
    return Option.flatMap(held, (secret) =>
      decodeCredential(Redacted.value(secret)),
    )
  })
}

function pendingLogins() {
  return Effect.gen(function* () {
    return yield* (yield* SqliteGatewayDatabase).db
      .select()
      .from(outerPluginAccounts)
      .where(isNotNull(outerPluginAccounts.carriedFrom))
      .all()
      .pipe(Effect.orDie)
  })
}

export function dropCarriedLogin(row: PluginAccountRow) {
  return Effect.gen(function* () {
    yield* (yield* SqliteGatewayDatabase).db
      .delete(outerPluginAccounts)
      .where(eq(outerPluginAccounts.accountId, row.accountId))
      .run()
      .pipe(Effect.orDie)
    if (row.carriedFrom !== null) yield* forgetOnComputer(row.carriedFrom)
  })
}

export function carriedLoginKey(input: {
  readonly personId: string
  readonly providerId: string
}) {
  return Effect.gen(function* () {
    const row = (yield* pendingLogins()).find(
      (candidate) =>
        candidate.personId === input.personId &&
        candidate.providerId === input.providerId,
    )
    if (row === undefined) return Option.none()
    const credential = yield* carriedCredential(row)
    return Option.isSome(credential) && credential.value.type === "api_key"
      ? Option.some({ row, key: Redacted.make(credential.value.key) })
      : Option.none()
  })
}

function ownerKind(
  row: PluginAccountRow,
  kinds: ReadonlyArray<{
    readonly pluginId: string
    readonly kind: PluginAccountKind
  }>,
) {
  const candidates = kinds.filter(
    ({ kind }) => kind.providerId === row.providerId,
  )
  return (
    candidates.find(({ kind }) => kind.type === row.kindId) ??
    candidates.find(
      ({ kind }) =>
        (kind.type === "api_key") === (row.credentialType === "api_key"),
    ) ??
    candidates[0]
  )
}

export function carryOverModelLogins() {
  return Effect.gen(function* () {
    const pending = yield* pendingLogins()
    const carried = new Set<string>()
    if (pending.length === 0) return carried
    const database = yield* SqliteGatewayDatabase
    const kinds = (yield* (yield* LoadedPlugins).current).plugins.flatMap(
      (plugin) =>
        (plugin.artifact.contributions.contributes.accounts?.kinds ?? []).map(
          (kind) => ({ pluginId: plugin.pluginId, kind }),
        ),
    )
    for (const row of pending) {
      const owner = ownerKind(row, kinds)
      if (owner === undefined || row.carriedFrom === null) continue
      const credential = yield* carriedCredential(row)
      if (Option.isNone(credential)) {
        yield* dropCarriedLogin(row)
        continue
      }
      const refreshes =
        credential.value.type === "oauth" &&
        (credential.value.refresh?.trim().length ?? 0) > 0
      const lent = row.receivedFrom !== null && refreshes
      const secretName = lent
        ? yield* computerSecretRef({
            personId: row.personId,
            accountId: row.accountId,
          })
        : yield* keepOnComputer({
            personId: row.personId,
            accountId: row.accountId,
            secret: Redacted.make(JSON.stringify(credential.value)),
          })
      const identity = carriedIdentity(owner.kind, credential.value)
      const hasDefault =
        (yield* database.db
          .select({ accountId: outerPluginAccounts.accountId })
          .from(outerPluginAccounts)
          .where(
            and(
              eq(outerPluginAccounts.personId, row.personId),
              eq(outerPluginAccounts.pluginId, owner.pluginId),
              eq(outerPluginAccounts.isDefault, 1),
            ),
          )
          .all()
          .pipe(Effect.orDie)).length > 0
      yield* database.db
        .update(outerPluginAccounts)
        .set({
          pluginId: owner.pluginId,
          kindId: owner.kind.id,
          identity,
          label: identity,
          secretName,
          isDefault: hasDefault ? 0 : 1,
          egressOnly: 1,
          family:
            row.family ?? owner.kind.family ?? owner.kind.providerId ?? null,
          custody: lent ? "lent" : "computer",
          lentBy: lent ? row.receivedFrom : null,
          carriedFrom: null,
        })
        .where(eq(outerPluginAccounts.accountId, row.accountId))
        .run()
        .pipe(Effect.orDie)
      if (row.carriedFrom !== secretName)
        yield* forgetOnComputer(row.carriedFrom)
      carried.add(row.personId)
    }
    return carried
  })
}
