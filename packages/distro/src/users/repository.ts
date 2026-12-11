import { type GatewayAuthContext, GatewayAuthContextSchema } from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Clock, Effect, Context as EffectContext, Layer, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import {
  outerRuntimeAuthTokens,
  outerServerSettings,
} from "#outer/database/identity-auth-schema"
import {
  outerAuthSessions,
  outerUserAccessTokens,
  outerUserPasswords,
  outerUsers,
} from "#outer/database/sign-in-schema"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  type GatewayProviderAuthRecord,
  type GatewayUserAccessTokenRecord,
  GatewayUserAccessTokenRecordSchema,
  type GatewayUserRecord,
  GatewayUserRecordSchema,
  type RuntimeAuthSessionRecord,
  RuntimeAuthSessionRecordSchema,
  type RuntimeAuthTokenRecord,
  RuntimeAuthTokenRecordSchema,
} from "#outer/gateway/http/types"
import { nowIso } from "#outer/shared/time"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { announceServerSetupCompleted } from "#outer/users/server-setup-completed"
import {
  OuterProviderAuthRepository,
  type OuterProviderAuthRepositoryApi,
  outerProviderAuthRepositoryLayer,
  type ProviderAuthCredentialSecretRefError,
  type ProviderAuthPinnedConnection,
} from "#outer/users/provider-auth-repository"
import {
  hashUserPassword,
  type PasswordRefused,
  verifyUserPassword,
} from "#outer/users/services/user-password"
import * as Crypto from "@outer/utils/crypto"

const AUTH_SESSION_ID = "current"
const SERVER_SETTINGS_ID = "server"

const ServerSettingsSchema = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  selfSignupEnabled: Schema.Boolean,
  setupCompletedAt: Schema.NullOr(Schema.String),
  hostOwnerPersonId: Schema.NullOr(Schema.String),
})

type ServerSettings = Schema.Schema.Type<typeof ServerSettingsSchema>

const decodeUser = Schema.decodeUnknownSync(GatewayUserRecordSchema)
const decodeAccessToken = Schema.decodeUnknownSync(
  GatewayUserAccessTokenRecordSchema,
)
const decodeRuntimeToken = Schema.decodeUnknownSync(
  RuntimeAuthTokenRecordSchema,
)
const decodeAuthSession = Schema.decodeUnknownSync(
  RuntimeAuthSessionRecordSchema,
)
const decodeAuthContext = Schema.decodeUnknownSync(GatewayAuthContextSchema)

export const personAccessRevoked = (personId: string) =>
  OuterUsersRepository.pipe(
    Effect.flatMap((users) => users.loginOfPerson(personId)),
    Effect.map((login) => login?.status === "paused"),
  )

export const personIsActiveAdmin = (personId: string) =>
  OuterUsersRepository.pipe(
    Effect.flatMap((users) => users.loginOfPerson(personId)),
    Effect.map((login) => login?.role === "admin" && login.status === "active"),
  )

export type OuterUsersRepositoryApi = {
  readonly hasUsers: () => Effect.Effect<boolean>
  readonly currentUserId: () => Effect.Effect<string>
  readonly currentPersonId: () => Effect.Effect<string>
  readonly personOfLogin: (userId: string) => Effect.Effect<string | null>
  readonly loginOfPerson: (
    personId: string,
  ) => Effect.Effect<GatewayUserRecord | null>
  readonly listUsers: () => Effect.Effect<ReadonlyArray<GatewayUserRecord>>
  readonly listActivePersons: () => Effect.Effect<ReadonlyArray<string>>
  readonly listHeldPersons: () => Effect.Effect<ReadonlyArray<string>>
  readonly getUser: (userId: string) => Effect.Effect<GatewayUserRecord | null>
  readonly createUser: (input: {
    readonly userId: string
    readonly role?: "admin" | "member"
  }) => Effect.Effect<GatewayUserRecord>
  readonly setUserStatus: (
    userId: string,
    status: "active" | "paused",
  ) => Effect.Effect<GatewayUserRecord | null>
  readonly deleteUser: (
    userId: string,
    personId: string | null,
  ) => Effect.Effect<boolean, PlatformError, Crypto.Crypto>
  readonly getPassword: (userId: string) => Effect.Effect<{
    readonly required: boolean
    readonly updatedAt: string | null
  }>
  readonly verifyPassword: (
    userId: string,
    password: string,
  ) => Effect.Effect<boolean>
  readonly setPassword: (
    userId: string,
    password: string,
  ) => Effect.Effect<
    { readonly required: true; readonly updatedAt: string },
    PasswordRefused
  >
  readonly deletePassword: (
    userId: string,
  ) => Effect.Effect<{ readonly required: false; readonly updatedAt: null }>
  readonly getServerSettings: (
    fallbackName: string | null,
  ) => Effect.Effect<ServerSettings>
  readonly setSelfSignup: (enabled: boolean) => Effect.Effect<ServerSettings>
  readonly markServerSetupComplete: (
    hostOwnerPersonId: string,
  ) => Effect.Effect<ServerSettings>
  readonly getAuthSession: (input: {
    readonly fallbackUserId: string
  }) => Effect.Effect<RuntimeAuthSessionRecord>
  readonly setAuthSession: (
    session: RuntimeAuthSessionRecord,
  ) => Effect.Effect<void>
  readonly insertUserAccessToken: (
    token: GatewayUserAccessTokenRecord,
  ) => Effect.Effect<void>
  readonly insertRuntimeAuthToken: (
    token: RuntimeAuthTokenRecord,
  ) => Effect.Effect<void>
  readonly listAccessTokens: (
    userId: string,
  ) => Effect.Effect<ReadonlyArray<GatewayUserAccessTokenRecord>>
  readonly revokeAccessToken: (
    userId: string,
    tokenId: string,
  ) => Effect.Effect<boolean>
  readonly revokeAccessTokensOfLogin: (
    userId: string,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly resolveBearerToken: (input: {
    readonly token: string
    readonly tokenHash: string
    readonly recordUsage?: boolean
  }) => Effect.Effect<GatewayAuthContext | null>
  readonly revokeBearerToken: (input: {
    readonly tokenHash: string
  }) => Effect.Effect<{
    readonly personId: string
    readonly tokenId: string
    readonly authPrincipal: "runtime" | "user_access_token"
    readonly revoked: true
  } | null>
  readonly revokeRuntimeTokensForPerson: (
    personId: string,
  ) => Effect.Effect<number>
  readonly getRuntimeAuthToken: (
    tokenId: string,
  ) => Effect.Effect<RuntimeAuthTokenRecord | null>
  readonly accessTokenIsActive: (tokenId: string) => Effect.Effect<boolean>
  readonly moveRuntimeTokenLeases: (input: {
    readonly from: string
    readonly to: string
  }) => Effect.Effect<void>
  readonly listProviderAuthAccounts: OuterProviderAuthRepositoryApi["listAccounts"]
  readonly requireProviderAuthReconnect: OuterProviderAuthRepositoryApi["requireReconnect"]
  readonly listProviderAuth: OuterProviderAuthRepositoryApi["listProviderAuth"]
  readonly listProviderAuthCredentials: (input: {
    readonly personId: string
    readonly providerIds?: ReadonlySet<string>
    readonly pinned?: ProviderAuthPinnedConnection
  }) => Effect.Effect<
    ReadonlyArray<GatewayProviderAuthRecord>,
    ProviderAuthCredentialSecretRefError | PlatformError,
    Crypto.Crypto
  >
  readonly keepRefreshedProviderCredential: OuterProviderAuthRepositoryApi["keepRefreshedCredential"]
  readonly removeProviderAccounts: OuterProviderAuthRepositoryApi["removeProviderAccounts"]
  readonly forgetProviderLogins: OuterProviderAuthRepositoryApi["forgetLogins"]
}

export class OuterUsersRepository extends EffectContext.Service<
  OuterUsersRepository,
  OuterUsersRepositoryApi
>()("@outer/distro/OuterUsersRepository") {}

export function normalizeOuterUserId(userId: string): string {
  return userId.trim().toLowerCase()
}

function tokenPrefix(token: string): string {
  const index = token.indexOf("_")
  return index > 0 ? token.slice(0, index) : ""
}

function createUserRecord(input: {
  readonly userId: string
  readonly role: "admin" | "member"
}): GatewayUserRecord {
  const createdAt = nowIso()
  return decodeUser({
    id: normalizeOuterUserId(input.userId),
    role: input.role,
    status: "active",
    createdAt,
    updatedAt: createdAt,
  })
}

function toUserRecord(row: typeof outerUsers.$inferSelect): GatewayUserRecord {
  return decodeUser({
    id: row.id,
    role: row.role,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })
}

const LAST_USE_RESOLUTION_MS = 60_000

function lastUseOutdated(lastUsedAt: string | null, now: string) {
  const recorded = lastUsedAt === null ? Number.NaN : Date.parse(lastUsedAt)
  const at = Date.parse(now)
  return (
    !Number.isFinite(recorded) ||
    at < recorded ||
    at - recorded >= LAST_USE_RESOLUTION_MS
  )
}

function toAccessTokenRecord(
  row: typeof outerUserAccessTokens.$inferSelect,
): GatewayUserAccessTokenRecord {
  return decodeAccessToken(row)
}

function toRuntimeTokenRecord(
  row: typeof outerRuntimeAuthTokens.$inferSelect,
): RuntimeAuthTokenRecord {
  return decodeRuntimeToken(row)
}

function toAuthSessionRecord(
  row: typeof outerAuthSessions.$inferSelect,
): RuntimeAuthSessionRecord {
  return decodeAuthSession({
    userId: row.userId,
    token: null,
    tokenId: row.tokenId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })
}

const keptUsers = tableReadFamily<GatewayUserRecord | null>()
const keptRuntimeTokens = tableReadFamily<
  typeof outerRuntimeAuthTokens.$inferSelect | undefined
>()
const keptRuntimeTokensById = tableReadFamily<RuntimeAuthTokenRecord | null>()
const keptAccessTokens = tableReadFamily<
  typeof outerUserAccessTokens.$inferSelect | undefined
>()
const keptAccessTokenStateById = tableReadFamily<{
  readonly userId: string
  readonly expiresAt: string | null
} | null>()
const keptPersonOfLogin = tableReadFamily<string | null>()
const keptLoginOfPerson = tableReadFamily<GatewayUserRecord | null>()
const keptUserLists = tableReadFamily<ReadonlyArray<GatewayUserRecord>>(4)

export const outerUsersRepositoryLayer = Layer.effect(
  OuterUsersRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const providerAuth = yield* OuterProviderAuthRepository
    const db = sqlite.db
    const withOuterUserTables = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect

    const ensureServerSettings = (fallbackName: string | null) =>
      Effect.gen(function* () {
        const existing = yield* db
          .select()
          .from(outerServerSettings)
          .where(eq(outerServerSettings.id, SERVER_SETTINGS_ID))
          .limit(1)
          .get()
        if (existing) {
          return Schema.decodeUnknownSync(ServerSettingsSchema)({
            name: existing.name ?? fallbackName,
            selfSignupEnabled: existing.selfSignupEnabled === 1,
            setupCompletedAt: existing.setupCompletedAt ?? null,
            hostOwnerPersonId: existing.hostOwnerPersonId ?? null,
          })
        }
        yield* db
          .insert(outerServerSettings)
          .values({
            id: SERVER_SETTINGS_ID,
            name: fallbackName,
            selfSignupEnabled: 0,
            setupCompletedAt: null,
            hostOwnerPersonId: null,
          })
          .run()
        return Schema.decodeUnknownSync(ServerSettingsSchema)({
          name: fallbackName,
          selfSignupEnabled: false,
          setupCompletedAt: null,
          hostOwnerPersonId: null,
        })
      }).pipe(Effect.orDie, withOuterUserTables)

    const getUser = (userId: string) =>
      keptUsers(sqlite)
        .read(
          normalizeOuterUserId(userId),
          "",
          Effect.gen(function* () {
            const row = yield* db
              .select()
              .from(outerUsers)
              .where(eq(outerUsers.id, normalizeOuterUserId(userId)))
              .limit(1)
              .get()
            return row ? toUserRecord(row) : null
          }),
        )
        .pipe(Effect.orDie, withOuterUserTables)

    const personOfLogin = (userId: string) =>
      keptPersonOfLogin(sqlite)
        .read(
          normalizeOuterUserId(userId),
          "",
          Effect.gen(function* () {
            const row = yield* db
              .select({
                person: outerLocalAuthContextBindings.contextIdentityId,
              })
              .from(outerLocalAuthContextBindings)
              .where(
                and(
                  eq(
                    outerLocalAuthContextBindings.localAuthUserId,
                    normalizeOuterUserId(userId),
                  ),
                  eq(outerLocalAuthContextBindings.status, "active"),
                ),
              )
              .get()
            return row?.person ?? null
          }),
        )
        .pipe(Effect.orDie, withOuterUserTables)

    const loginOfPerson = (personId: string) =>
      keptLoginOfPerson(sqlite)
        .read(
          personId,
          "",
          Effect.gen(function* () {
            const row = yield* db
              .select({ user: outerUsers })
              .from(outerLocalAuthContextBindings)
              .innerJoin(
                outerUsers,
                eq(
                  outerUsers.id,
                  outerLocalAuthContextBindings.localAuthUserId,
                ),
              )
              .where(
                and(
                  eq(outerLocalAuthContextBindings.contextIdentityId, personId),
                  eq(outerLocalAuthContextBindings.status, "active"),
                ),
              )
              .get()
            return row ? toUserRecord(row.user) : null
          }),
        )
        .pipe(Effect.orDie, withOuterUserTables)

    const listHeldPersons = () =>
      db
        .select({ personId: outerLocalAuthContextBindings.contextIdentityId })
        .from(outerLocalAuthContextBindings)
        .where(eq(outerLocalAuthContextBindings.status, "active"))
        .all()
        .pipe(
          Effect.map((rows) => rows.map((row) => row.personId)),
          Effect.orDie,
          withOuterUserTables,
        )

    const listActivePersons = () =>
      db
        .select({ personId: outerLocalAuthContextBindings.contextIdentityId })
        .from(outerLocalAuthContextBindings)
        .innerJoin(
          outerUsers,
          eq(outerUsers.id, outerLocalAuthContextBindings.localAuthUserId),
        )
        .where(
          and(
            eq(outerLocalAuthContextBindings.status, "active"),
            eq(outerUsers.status, "active"),
          ),
        )
        .all()
        .pipe(
          Effect.map((rows) => rows.map((row) => row.personId)),
          Effect.orDie,
          withOuterUserTables,
        )

    const selectCurrentUserId = () =>
      Effect.gen(function* () {
        const activeAdmin = yield* db
          .select()
          .from(outerUsers)
          .where(
            and(eq(outerUsers.role, "admin"), eq(outerUsers.status, "active")),
          )
          .limit(1)
          .get()
        if (activeAdmin) return activeAdmin.id

        const activeUser = yield* db
          .select()
          .from(outerUsers)
          .where(eq(outerUsers.status, "active"))
          .limit(1)
          .get()
        if (activeUser) return activeUser.id

        const hasAnyUser =
          (yield* db.select().from(outerUsers).limit(1).get()) != null
        return yield* Effect.die(
          new Error(
            hasAnyUser
              ? "No active user is available"
              : "Server setup is not complete yet",
          ),
        )
      }).pipe(Effect.orDie, withOuterUserTables)

    const updateTokenLastUsed = (input: {
      readonly kind: "runtime" | "user_access_token"
      readonly id: string
    }) =>
      Effect.gen(function* () {
        const now = nowIso()
        const table =
          input.kind === "runtime"
            ? outerRuntimeAuthTokens
            : outerUserAccessTokens
        yield* db
          .update(table)
          .set({ lastUsedAt: now, updatedAt: now })
          .where(eq(table.id, input.id))
          .run()
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A sign-in's last use was not recorded; the request goes on.",
            { kind: input.kind, cause },
          ),
        ),
        Effect.forkDetach,
        Effect.asVoid,
      )

    const revokeToken = (input: {
      readonly kind: "runtime" | "user_access_token"
      readonly id: string
    }) =>
      Effect.gen(function* () {
        const now = nowIso()
        const table =
          input.kind === "runtime"
            ? outerRuntimeAuthTokens
            : outerUserAccessTokens
        yield* db
          .update(table)
          .set({ status: "revoked", revokedAt: now, updatedAt: now })
          .where(eq(table.id, input.id))
          .run()
      })

    return OuterUsersRepository.of({
      hasUsers: () =>
        Effect.gen(function* () {
          return (yield* db.select().from(outerUsers).limit(1).get()) != null
        }).pipe(Effect.orDie, withOuterUserTables),
      currentUserId: () => selectCurrentUserId(),
      currentPersonId: () =>
        Effect.gen(function* () {
          const userId = yield* selectCurrentUserId()
          const personId = yield* personOfLogin(userId)
          if (personId === null)
            return yield* Effect.die(
              new Error(`Account ${userId} names no person on this computer.`),
            )
          return personId
        }),
      personOfLogin,
      loginOfPerson,
      listActivePersons,
      listHeldPersons,
      listUsers: () =>
        keptUserLists(sqlite)
          .read(
            "users",
            "",
            Effect.gen(function* () {
              const rows = yield* db.select().from(outerUsers).all()
              return rows.map(toUserRecord)
            }),
          )
          .pipe(Effect.orDie, withOuterUserTables),
      getUser,
      createUser: (input) =>
        Effect.gen(function* () {
          const user = createUserRecord({
            userId: normalizeOuterUserId(input.userId),
            role: input.role ?? "member",
          })
          yield* db
            .insert(outerUsers)
            .values(user)
            .onConflictDoUpdate({
              target: outerUsers.id,
              set: {
                role: user.role,
                status: user.status,
                updatedAt: user.updatedAt,
              },
            })
            .run()
          return user
        }).pipe(Effect.orDie, withOuterUserTables),
      setUserStatus: (userId, status) =>
        Effect.gen(function* () {
          const normalizedUserId = normalizeOuterUserId(userId)
          const user = yield* getUser(normalizedUserId)
          if (!user) return null
          const updated = decodeUser({
            ...user,
            status,
            updatedAt: nowIso(),
          })
          yield* db
            .update(outerUsers)
            .set({ status, updatedAt: updated.updatedAt })
            .where(eq(outerUsers.id, normalizedUserId))
            .run()
          return updated
        }).pipe(Effect.orDie, withOuterUserTables),
      deleteUser: (userId, personId) =>
        Effect.gen(function* () {
          const normalizedUserId = normalizeOuterUserId(userId)
          yield* db
            .delete(outerUserPasswords)
            .where(eq(outerUserPasswords.userId, normalizedUserId))
            .run()
            .pipe(Effect.orDie)
          yield* db
            .delete(outerUserAccessTokens)
            .where(eq(outerUserAccessTokens.userId, normalizedUserId))
            .run()
            .pipe(Effect.orDie)
          if (personId !== null) {
            yield* db
              .delete(outerRuntimeAuthTokens)
              .where(eq(outerRuntimeAuthTokens.personId, personId))
              .run()
              .pipe(Effect.orDie)
            yield* providerAuth.deleteProviderAuthForPerson(personId)
          }
          const deleted = yield* db
            .delete(outerUsers)
            .where(eq(outerUsers.id, normalizedUserId))
            .returning({ id: outerUsers.id })
            .pipe(Effect.orDie)
          return deleted.length > 0
        }).pipe(withOuterUserTables),
      getPassword: (userId) =>
        Effect.gen(function* () {
          const normalizedUserId = normalizeOuterUserId(userId)
          const row = yield* db
            .select()
            .from(outerUserPasswords)
            .where(eq(outerUserPasswords.userId, normalizedUserId))
            .limit(1)
            .get()
          return {
            required: row != null,
            updatedAt: row?.updatedAt ?? null,
          }
        }).pipe(Effect.orDie, withOuterUserTables),
      verifyPassword: (userId, password) =>
        Effect.gen(function* () {
          const normalizedUserId = normalizeOuterUserId(userId)
          const row = yield* db
            .select()
            .from(outerUserPasswords)
            .where(eq(outerUserPasswords.userId, normalizedUserId))
            .limit(1)
            .get()
          if (!row) return false
          return yield* verifyUserPassword({
            rawPassword: password,
            passwordHash: row.password,
          })
        }).pipe(Effect.orDie, withOuterUserTables),
      setPassword: (userId, password) =>
        hashUserPassword(password).pipe(
          Effect.flatMap((passwordHash) =>
            Effect.gen(function* () {
              const updatedAt = nowIso()
              yield* db
                .insert(outerUserPasswords)
                .values({
                  userId: normalizeOuterUserId(userId),
                  password: passwordHash,
                  updatedAt,
                })
                .onConflictDoUpdate({
                  target: outerUserPasswords.userId,
                  set: { password: passwordHash, updatedAt },
                })
                .run()
              return { required: true as const, updatedAt }
            }).pipe(Effect.orDie),
          ),
          withOuterUserTables,
        ),
      deletePassword: (userId) =>
        Effect.gen(function* () {
          yield* db
            .delete(outerUserPasswords)
            .where(eq(outerUserPasswords.userId, normalizeOuterUserId(userId)))
            .run()
          return { required: false as const, updatedAt: null }
        }).pipe(Effect.orDie, withOuterUserTables),
      getServerSettings: ensureServerSettings,
      setSelfSignup: (enabled) =>
        Effect.gen(function* () {
          const current = yield* ensureServerSettings(null)
          yield* db
            .update(outerServerSettings)
            .set({ selfSignupEnabled: enabled ? 1 : 0 })
            .where(eq(outerServerSettings.id, SERVER_SETTINGS_ID))
            .run()
          return { ...current, selfSignupEnabled: enabled }
        }).pipe(Effect.orDie, withOuterUserTables),
      markServerSetupComplete: (hostOwnerPersonId) =>
        Effect.gen(function* () {
          const current = yield* ensureServerSettings(null)
          const setupCompletedAt = nowIso()
          yield* db
            .update(outerServerSettings)
            .set({ setupCompletedAt, hostOwnerPersonId })
            .where(eq(outerServerSettings.id, SERVER_SETTINGS_ID))
            .run()
          yield* afterSqliteTransactionCommit(
            announceServerSetupCompleted(sqlite),
            sqlite,
            "users:server-setup-completed",
          )
          return { ...current, setupCompletedAt, hostOwnerPersonId }
        }).pipe(Effect.orDie, withOuterUserTables),
      getAuthSession: (input) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerAuthSessions)
            .where(eq(outerAuthSessions.id, AUTH_SESSION_ID))
            .limit(1)
            .get()
          if (row) return toAuthSessionRecord(row)
          return decodeAuthSession({
            userId: input.fallbackUserId,
            token: null,
            tokenId: null,
            createdAt: null,
            updatedAt: nowIso(),
          })
        }).pipe(Effect.orDie, withOuterUserTables),
      setAuthSession: (session) =>
        Effect.gen(function* () {
          yield* db
            .insert(outerAuthSessions)
            .values({
              id: AUTH_SESSION_ID,
              userId: session.userId,
              tokenId: session.tokenId,
              createdAt: session.createdAt,
              updatedAt: session.updatedAt,
            })
            .onConflictDoUpdate({
              target: outerAuthSessions.id,
              set: {
                userId: session.userId,
                tokenId: session.tokenId,
                createdAt: session.createdAt,
                updatedAt: session.updatedAt,
              },
            })
            .run()
        }).pipe(Effect.orDie, withOuterUserTables),
      insertUserAccessToken: (token) =>
        Effect.gen(function* () {
          yield* db
            .insert(outerUserAccessTokens)
            .values({
              ...token,
              userId: normalizeOuterUserId(token.userId),
            })
            .run()
        }).pipe(Effect.orDie, withOuterUserTables),
      insertRuntimeAuthToken: (token) =>
        Effect.gen(function* () {
          yield* db
            .insert(outerRuntimeAuthTokens)
            .values({
              ...token,
              runtimeInstanceId: token.runtimeInstanceId ?? null,
              expiresAt: token.expiresAt,
            })
            .run()
        }).pipe(Effect.orDie, withOuterUserTables),
      listAccessTokens: (userId) =>
        Effect.gen(function* () {
          const rows = yield* db
            .select()
            .from(outerUserAccessTokens)
            .where(
              eq(outerUserAccessTokens.userId, normalizeOuterUserId(userId)),
            )
            .all()
          return rows.map(toAccessTokenRecord)
        }).pipe(Effect.orDie, withOuterUserTables),
      revokeAccessToken: (userId, tokenId) =>
        Effect.gen(function* () {
          const normalizedUserId = normalizeOuterUserId(userId)
          const token = yield* db
            .select()
            .from(outerUserAccessTokens)
            .where(
              and(
                eq(outerUserAccessTokens.id, tokenId),
                eq(outerUserAccessTokens.userId, normalizedUserId),
                eq(outerUserAccessTokens.status, "active"),
              ),
            )
            .limit(1)
            .get()
          if (!token) return false
          const now = nowIso()
          yield* db
            .update(outerUserAccessTokens)
            .set({ status: "revoked", updatedAt: now, revokedAt: now })
            .where(eq(outerUserAccessTokens.id, tokenId))
            .run()
          yield* db
            .update(outerRuntimeAuthTokens)
            .set({ status: "revoked", updatedAt: now, revokedAt: now })
            .where(
              and(
                eq(outerRuntimeAuthTokens.leasedByTokenId, tokenId),
                eq(outerRuntimeAuthTokens.status, "active"),
              ),
            )
            .run()
          return true
        }).pipe(Effect.orDie, withOuterUserTables),
      revokeAccessTokensOfLogin: (userId) =>
        Effect.gen(function* () {
          const now = nowIso()
          const revoked = yield* db
            .update(outerUserAccessTokens)
            .set({ status: "revoked", updatedAt: now, revokedAt: now })
            .where(
              and(
                eq(outerUserAccessTokens.userId, normalizeOuterUserId(userId)),
                eq(outerUserAccessTokens.status, "active"),
              ),
            )
            .returning({ id: outerUserAccessTokens.id })
          const revokedIds = revoked.map(({ id }) => id)
          if (revokedIds.length > 0) {
            yield* db
              .update(outerRuntimeAuthTokens)
              .set({ status: "revoked", updatedAt: now, revokedAt: now })
              .where(
                and(
                  inArray(outerRuntimeAuthTokens.leasedByTokenId, revokedIds),
                  eq(outerRuntimeAuthTokens.status, "active"),
                ),
              )
              .run()
          }
          return revokedIds
        }).pipe(Effect.orDie, withOuterUserTables),
      resolveBearerToken: (input) =>
        Effect.gen(function* () {
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          const runtimeRow = yield* keptRuntimeTokens(sqlite).read(
            input.tokenHash,
            "",
            db
              .select()
              .from(outerRuntimeAuthTokens)
              .where(eq(outerRuntimeAuthTokens.tokenHash, input.tokenHash))
              .limit(1)
              .get(),
          )
          const runtimeToken =
            runtimeRow !== undefined &&
            runtimeRow.status === "active" &&
            runtimeRow.expiresAt > now
              ? runtimeRow
              : undefined
          if (runtimeToken) {
            const token = toRuntimeTokenRecord(runtimeToken)
            const leaseActive =
              token.leasedByTokenId === null
                ? true
                : yield* Effect.gen(function* () {
                    const parentRow = yield* db
                      .select({
                        userId: outerUserAccessTokens.userId,
                        expiresAt: outerUserAccessTokens.expiresAt,
                      })
                      .from(outerUserAccessTokens)
                      .where(
                        and(
                          eq(outerUserAccessTokens.id, token.leasedByTokenId!),
                          eq(outerUserAccessTokens.status, "active"),
                        ),
                      )
                      .limit(1)
                      .get()
                    if (
                      !parentRow ||
                      (parentRow.expiresAt !== null &&
                        parentRow.expiresAt <= now)
                    )
                      return false
                    return (
                      (yield* getUser(parentRow.userId))?.status === "active"
                    )
                  })
            const user = leaseActive
              ? yield* loginOfPerson(token.personId)
              : null
            if (user?.status === "active") {
              if (
                input.recordUsage !== false &&
                lastUseOutdated(runtimeToken.lastUsedAt, now)
              )
                yield* updateTokenLastUsed({ kind: "runtime", id: token.id })
              return decodeAuthContext({
                personId: token.personId,
                tokenId: token.id,
                authPrincipal: "runtime",
                tokenPrefix: tokenPrefix(input.token),
                runtimeInstanceId: token.runtimeInstanceId ?? null,
              })
            }
          }

          const userRow = yield* keptAccessTokens(sqlite).read(
            input.tokenHash,
            "",
            db
              .select()
              .from(outerUserAccessTokens)
              .where(eq(outerUserAccessTokens.tokenHash, input.tokenHash))
              .limit(1)
              .get(),
          )
          const userToken =
            userRow !== undefined &&
            userRow.status === "active" &&
            (userRow.expiresAt === null || userRow.expiresAt > now)
              ? userRow
              : undefined
          if (!userToken) return null
          const token = toAccessTokenRecord(userToken)
          const user = yield* getUser(token.userId)
          if (user?.status !== "active") return null
          const personId = yield* personOfLogin(token.userId)
          if (personId === null) return null
          if (
            input.recordUsage !== false &&
            lastUseOutdated(userToken.lastUsedAt, now)
          )
            yield* updateTokenLastUsed({
              kind: "user_access_token",
              id: token.id,
            })
          return decodeAuthContext({
            personId,
            localAuthUserId: token.userId,
            tokenId: token.id,
            authPrincipal: "user_access_token",
            tokenPrefix: tokenPrefix(input.token),
            expiresAt: token.expiresAt,
          })
        }).pipe(Effect.orDie, withOuterUserTables),
      revokeBearerToken: (input) =>
        Effect.gen(function* () {
          const userToken = yield* db
            .select()
            .from(outerUserAccessTokens)
            .where(
              and(
                eq(outerUserAccessTokens.tokenHash, input.tokenHash),
                eq(outerUserAccessTokens.status, "active"),
              ),
            )
            .limit(1)
            .get()
          if (userToken) {
            const token = toAccessTokenRecord(userToken)
            yield* revokeToken({ kind: "user_access_token", id: token.id })
            const now = nowIso()
            yield* db
              .update(outerRuntimeAuthTokens)
              .set({ status: "revoked", updatedAt: now, revokedAt: now })
              .where(
                and(
                  eq(outerRuntimeAuthTokens.leasedByTokenId, token.id),
                  eq(outerRuntimeAuthTokens.status, "active"),
                ),
              )
              .run()
            const personId = yield* personOfLogin(token.userId)
            if (personId === null) return null
            return {
              personId,
              tokenId: token.id,
              authPrincipal: "user_access_token" as const,
              revoked: true as const,
            }
          }

          const runtimeToken = yield* db
            .select()
            .from(outerRuntimeAuthTokens)
            .where(
              and(
                eq(outerRuntimeAuthTokens.tokenHash, input.tokenHash),
                eq(outerRuntimeAuthTokens.status, "active"),
              ),
            )
            .limit(1)
            .get()
          if (runtimeToken) {
            const token = toRuntimeTokenRecord(runtimeToken)
            yield* revokeToken({ kind: "runtime", id: token.id })
            return {
              personId: token.personId,
              tokenId: token.id,
              authPrincipal: "runtime" as const,
              revoked: true as const,
            }
          }

          return null
        }).pipe(Effect.orDie, withOuterUserTables),
      revokeRuntimeTokensForPerson: (personId) =>
        Effect.gen(function* () {
          const now = nowIso()
          const updated = yield* db
            .update(outerRuntimeAuthTokens)
            .set({ status: "revoked", revokedAt: now, updatedAt: now })
            .where(
              and(
                eq(outerRuntimeAuthTokens.personId, personId),
                eq(outerRuntimeAuthTokens.status, "active"),
              ),
            )
            .returning({ id: outerRuntimeAuthTokens.id })
          return updated.length
        }).pipe(Effect.orDie, withOuterUserTables),
      getRuntimeAuthToken: (tokenId) =>
        keptRuntimeTokensById(sqlite)
          .read(
            tokenId,
            "",
            Effect.gen(function* () {
              const row = yield* db
                .select()
                .from(outerRuntimeAuthTokens)
                .where(eq(outerRuntimeAuthTokens.id, tokenId))
                .limit(1)
                .get()
              return row ? toRuntimeTokenRecord(row) : null
            }),
          )
          .pipe(Effect.orDie, withOuterUserTables),
      accessTokenIsActive: (tokenId) =>
        Effect.gen(function* () {
          const row = yield* keptAccessTokenStateById(sqlite).read(
            tokenId,
            "",
            db
              .select({
                userId: outerUserAccessTokens.userId,
                expiresAt: outerUserAccessTokens.expiresAt,
              })
              .from(outerUserAccessTokens)
              .where(
                and(
                  eq(outerUserAccessTokens.id, tokenId),
                  eq(outerUserAccessTokens.status, "active"),
                ),
              )
              .limit(1)
              .get()
              .pipe(Effect.map((found) => found ?? null)),
          )
          if (!row) return false
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          if (row.expiresAt !== null && row.expiresAt <= now) return false
          return (yield* getUser(row.userId))?.status === "active"
        }).pipe(Effect.orDie, withOuterUserTables),
      moveRuntimeTokenLeases: (input) =>
        db
          .update(outerRuntimeAuthTokens)
          .set({ leasedByTokenId: input.to, updatedAt: nowIso() })
          .where(eq(outerRuntimeAuthTokens.leasedByTokenId, input.from))
          .run()
          .pipe(Effect.asVoid, Effect.orDie, withOuterUserTables),
      listProviderAuthAccounts: providerAuth.listAccounts,
      requireProviderAuthReconnect: providerAuth.requireReconnect,
      listProviderAuth: providerAuth.listProviderAuth,
      listProviderAuthCredentials: providerAuth.listProviderAuthCredentials,
      keepRefreshedProviderCredential: providerAuth.keepRefreshedCredential,
      removeProviderAccounts: providerAuth.removeProviderAccounts,
      forgetProviderLogins: providerAuth.forgetLogins,
    })
  }),
).pipe(Layer.provide(outerProviderAuthRepositoryLayer))
