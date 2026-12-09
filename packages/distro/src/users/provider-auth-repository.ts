import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { RuntimeSecretStoreService } from "@outer/services/secret-store"
import { and, eq, isNotNull, lte } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { executionProviderAuthProfile } from "#outer/credentials/provider-auth-projection"
import {
  outerPluginAccountRemovals,
  outerPluginAccounts,
} from "#outer/database/identity-auth-schema"
import type {
  GatewayProviderAuthCredential,
  GatewayProviderAuthRecord,
} from "#outer/gateway/http/types"
import {
  forgetOnComputer,
  secretMissingOnComputer,
  unreadableHere,
} from "#outer/plugins/account-custody"
import { forgetLentAccess } from "#outer/plugins/lent-access"
import {
  keepRefreshedModelCredential,
  markModelAccountSignInAgain,
  modelAccountCredential,
  modelAccountRecord,
  modelAccountRows,
  type ModelAccountRow,
} from "#outer/plugins/model-accounts"
import type { PluginAccountRow } from "#outer/plugins/plugin-accounts"
import * as Crypto from "@outer/utils/crypto"

export class ProviderAuthCredentialSecretRefError extends Schema.TaggedError<ProviderAuthCredentialSecretRefError>()(
  "ProviderAuthCredentialSecretRefError",
  {
    providerId: Schema.String,
    reason: Schema.String,
  },
) {}

export type ProviderAuthAccountConnection = {
  readonly connectionId: string
  readonly accountProviderId: string
  readonly accountId: string
  readonly providerId: string
  readonly methodId: string
  readonly credentialType: "api_key" | "oauth" | null
  readonly connected: boolean
  readonly reconnectRequired: boolean
  readonly label?: string
  readonly updatedAt: string
}

export type ProviderAuthPinnedConnection = {
  readonly providerId: string
  readonly connectionId: string
}

export type OuterProviderAuthRepositoryApi = {
  readonly listAccounts: (
    personId: string,
  ) => Effect.Effect<ReadonlyArray<ProviderAuthAccountConnection>>
  readonly requireReconnect: (input: {
    readonly personId: string
    readonly connectionId: string
    readonly credentialVersionId: string | undefined
  }) => Effect.Effect<boolean>
  readonly listProviderAuth: (
    personId: string,
    pinned?: ProviderAuthPinnedConnection,
  ) => Effect.Effect<ReadonlyArray<GatewayProviderAuthRecord>>
  readonly listProviderAuthCredentials: (input: {
    readonly personId: string
    readonly providerIds?: ReadonlySet<string>
    readonly pinned?: ProviderAuthPinnedConnection
  }) => Effect.Effect<
    ReadonlyArray<GatewayProviderAuthRecord>,
    ProviderAuthCredentialSecretRefError | PlatformError,
    Crypto.Crypto
  >
  readonly keepRefreshedCredential: (input: {
    readonly record: GatewayProviderAuthRecord
    readonly credential: GatewayProviderAuthCredential
  }) => Effect.Effect<boolean>
  readonly removeProviderAccounts: (input: {
    readonly personId: string
    readonly providerId: string
  }) => Effect.Effect<number>
  readonly deleteProviderAuthForPerson: (
    personId: string,
  ) => Effect.Effect<number, PlatformError, Crypto.Crypto>
  readonly forgetLogins: (input: {
    readonly personId: string
    readonly before: string
  }) => Effect.Effect<number, PlatformError>
}

export class OuterProviderAuthRepository extends EffectContext.Service<
  OuterProviderAuthRepository,
  OuterProviderAuthRepositoryApi
>()("@outer/distro/OuterProviderAuthRepository") {}

function usableAccounts(
  rows: ReadonlyArray<ModelAccountRow>,
  pinned: ProviderAuthPinnedConnection | undefined,
) {
  const selected = [...new Set(rows.map((row) => row.providerId))].flatMap(
    (providerId) => {
      const first = rows.find((row) => row.providerId === providerId)
      return first === undefined ? [] : [first]
    },
  )
  if (pinned === undefined) return selected
  return [
    ...selected.filter((row) => row.providerId !== pinned.providerId),
    ...rows.filter(
      (row) =>
        row.providerId === pinned.providerId &&
        row.accountId === pinned.connectionId,
    ),
  ]
}

export const outerProviderAuthRepositoryLayer = Layer.effect(
  OuterProviderAuthRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const secretStore = yield* RuntimeSecretStoreService
    const crypto = yield* Crypto.Crypto
    const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.provideService(RuntimeSecretStoreService, secretStore),
        Effect.provideService(Crypto.Crypto, crypto),
      )
    const rowsOf = (personId: string) => provided(modelAccountRows(personId))
    const forgetRows = (rows: ReadonlyArray<PluginAccountRow>) =>
      Effect.gen(function* () {
        for (const row of rows) {
          yield* sqlite.db
            .delete(outerPluginAccounts)
            .where(eq(outerPluginAccounts.accountId, row.accountId))
            .run()
            .pipe(Effect.orDie)
          if (row.custody !== "vault")
            yield* provided(forgetOnComputer(row.secretName))
          forgetLentAccess(row.accountId)
        }
        return rows.length
      })
    return OuterProviderAuthRepository.of({
      listAccounts: (personId) =>
        rowsOf(personId).pipe(
          Effect.flatMap((rows) =>
            Effect.forEach(rows, (row) =>
              provided(secretMissingOnComputer(row)).pipe(
                Effect.map((missing) => {
                  const record = modelAccountRecord(row)
                  return {
                    connectionId: row.accountId,
                    accountProviderId:
                      record.accountProviderId ?? row.providerId,
                    accountId: row.accountId,
                    providerId: row.providerId,
                    methodId: row.kindId,
                    credentialType: record.credentialType,
                    connected: true,
                    reconnectRequired: row.problem !== null || missing,
                    label: row.label,
                    updatedAt: row.updatedAt,
                  }
                }),
              ),
            ),
          ),
        ),
      requireReconnect: (input) =>
        Effect.gen(function* () {
          const row = (yield* rowsOf(input.personId)).find(
            (candidate) => candidate.accountId === input.connectionId,
          )
          if (
            row === undefined ||
            executionProviderAuthProfile(modelAccountRecord(row)).credentialRef
              ?.credentialVersionId !== input.credentialVersionId
          )
            return false
          yield* provided(
            markModelAccountSignInAgain({
              row,
              problem:
                row.custody === "lent"
                  ? "The provider refused the access your other computer lent. Sign in again."
                  : "The provider refused this sign-in. Sign in again.",
            }),
          )
          return true
        }),
      listProviderAuth: (personId, pinned) =>
        rowsOf(personId).pipe(
          Effect.map((rows) =>
            usableAccounts(rows, pinned).map(modelAccountRecord),
          ),
        ),
      listProviderAuthCredentials: (input) =>
        Effect.gen(function* () {
          const records: GatewayProviderAuthRecord[] = []
          for (const row of usableAccounts(
            yield* rowsOf(input.personId),
            input.pinned,
          )) {
            if (
              input.providerIds !== undefined &&
              !input.providerIds.has(row.providerId)
            )
              continue
            const credential = yield* provided(modelAccountCredential(row))
            if (Option.isNone(credential))
              return yield* new ProviderAuthCredentialSecretRefError({
                providerId: row.providerId,
                reason: unreadableHere({
                  type: row.credentialType,
                  label: row.label,
                }),
              })
            records.push({
              ...modelAccountRecord(row),
              credential: credential.value,
            })
          }
          return records
        }),
      keepRefreshedCredential: (input) =>
        Effect.gen(function* () {
          const row = (yield* rowsOf(input.record.personId)).find(
            (candidate) =>
              candidate.accountId === input.record.connectionId &&
              String(candidate.version) === input.record.credentialVersion,
          )
          if (row === undefined) return false
          return yield* provided(
            keepRefreshedModelCredential({
              row,
              credential: input.credential,
            }),
          )
        }),
      removeProviderAccounts: (input) =>
        Effect.gen(function* () {
          const rows = (yield* rowsOf(input.personId)).filter(
            (row) => row.providerId === input.providerId,
          )
          if (rows.length > 0)
            yield* sqlite.db
              .insert(outerPluginAccountRemovals)
              .values(
                rows.map((row) => ({
                  accountId: row.accountId,
                  personId: row.personId,
                  version: row.version + 1,
                  removedAt: new Date().toISOString(),
                })),
              )
              .onConflictDoNothing()
              .run()
              .pipe(Effect.orDie)
          return yield* forgetRows(rows)
        }),
      deleteProviderAuthForPerson: (personId) =>
        sqlite.db
          .select()
          .from(outerPluginAccounts)
          .where(eq(outerPluginAccounts.personId, personId))
          .all()
          .pipe(Effect.orDie, Effect.flatMap(forgetRows)),
      forgetLogins: (input) =>
        sqlite.db
          .select()
          .from(outerPluginAccounts)
          .where(
            and(
              eq(outerPluginAccounts.personId, input.personId),
              isNotNull(outerPluginAccounts.receivedFrom),
              lte(outerPluginAccounts.updatedAt, input.before),
            ),
          )
          .all()
          .pipe(Effect.orDie, Effect.flatMap(forgetRows)),
    })
  }),
)
