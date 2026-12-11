import {
  connectModelLogin,
  importModelLogin,
  removeModelLogins,
} from "#outer/plugins/model-logins"
import {
  modelAccountsChanged,
  modelAccountVersions,
} from "#outer/users/model-accounts-changed"
import { personRef } from "@outer/gate/contracts/context-identity"
import { recordAccountEnded } from "#outer/users/account-ended"
import { mainSpaceSlugOf } from "#outer/spaces/designations"
import { OuterAppsRepository } from "#outer/apps/repository"
import { listLegacyAuthRemediationNotifications } from "#outer/credentials/legacy-auth-remediation"
import { resolveLocalAuthOwnerPrincipal } from "#outer/database/context-identity-repository"
import { PasswordOnOtherComputers } from "#outer/fleet/password-on-other-computers"
import { recordKnownSpacePlaces } from "#outer/execution-host/space-place-records"
import { stringField } from "#outer/gateway/http/fields"
import type {
  GatewayProviderAuthCredential,
  GatewayUserRecord,
} from "#outer/gateway/http/types"
import { eraseStoppedUserTaskGraphs } from "#outer/retention/user-erasure"
import { cleanupUserRuntimeRoots } from "#outer/runtime/services/user-runtime-roots"
import { OuterUserRuntimeRepository } from "#outer/runtime/user-runtime-repository"
import { nowIso } from "#outer/shared/time"
import { OuterSpacesRepository } from "#outer/spaces/repository"

import {
  OuterUsersRepository,
  normalizeOuterUserId,
} from "#outer/users/repository"
import {
  accountSettingsForPerson,
  resetAccountSettings,
} from "#outer/users/account-settings"
import { withAccountSelections } from "#outer/users/provider-account-choice"
import { agentsInPlaceOf } from "#outer/plugins/replaced-accounts"
import {
  createRuntimeTokenRecord,
  createRuntimeTokenSecret,
  createUserAccessTokenRecord,
  createUserAccessTokenSecret,
  hashAuthToken,
  userAccessTokenResponse,
} from "#outer/users/services/auth-tokens"
import {
  deprovisionLocalContextUser,
  provisionLocalContextUser,
} from "#outer/users/services/local-context-provisioning"
import {
  listActiveDistributionProviderAuthDefinitions,
  providerAuthMethods,
  resolveActiveDistributionProviderAuthDefinition,
} from "#outer/users/services/provider-auth-catalog"
import { OuterUserDataCleanupRepository } from "#outer/users/user-data-cleanup-repository"
import { RuntimeTokenInstanceInactive } from "#outer/users/runtime-token-lease"
import { JournalCommitError } from "#outer/journal/journal"
import {
  type GatewayAuthContext,
  GatewayEventBus,
  GatewayRequestAuth,
  GatewayRuntimePlanContext,
  UserRuntimeService,
  UsersAuthService,
} from "@outer/gate"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { RUNTIME_EVENT_ACCESS_TOKEN_REVOKED } from "@outer/gate/contracts/runtime-rpc"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  type AuthBootstrapAdminInput,
  type AuthLogoutInput,
  type AuthSignupInput,
  normalizeProviderAuthToken,
  ProviderAuthTokenSchema,
  type ProviderAuthUpdateInput,
  type UserCreateInput,
} from "@outer/gate/contracts/users-auth"
import { importSourceDeclared } from "#outer/processor-setup/imported-login-source"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { capturedServices } from "#outer/effect/captured-services"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { resolveComputerProof } from "#outer/computers/computer-key"
import {
  namePairedDevice,
  redeemedWhile,
  redeemPairingCode,
} from "#outer/pairing/device-pairings"
import { normalizeProviderID } from "@outer/services/sandbox"
import {
  accountInviteCodeRequired,
  joinedWithInvite,
} from "#outer/users/account-invites"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Semaphore,
} from "effect"
import { HttpServerRequest } from "effect/http"
import { recordMemberAccess } from "#outer/spaces/space-member-access"
import { isFrontEntranceRequest } from "@outer/gate/http"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const BEARER_TOKEN_RESOLUTION_CACHE_TTL_MS = 5_000
const BEARER_TOKEN_CACHE_MAX_ENTRIES = 1_024
const bootstrapAdminLocks = new WeakMap<
  SqliteGatewayDatabaseService,
  Semaphore.Semaphore
>()

function bootstrapAdminSemaphore(
  database: SqliteGatewayDatabaseService,
): Semaphore.Semaphore {
  let semaphore = bootstrapAdminLocks.get(database)
  if (semaphore === undefined) {
    semaphore = Semaphore.makeUnsafe(1)
    bootstrapAdminLocks.set(database, semaphore)
  }
  return semaphore
}

export class InvalidProviderTokenError extends Schema.TaggedError<InvalidProviderTokenError>()(
  "InvalidProviderTokenError",
  {
    message: Schema.String,
  },
) {}

export const PROVIDER_TOKEN_METHOD_UNAVAILABLE =
  "This provider does not accept a pasted token."

export class ProviderTokenMethodUnavailableError extends Schema.TaggedError<ProviderTokenMethodUnavailableError>()(
  "ProviderTokenMethodUnavailableError",
  {
    message: Schema.String,
  },
) {}

export class InvalidCurrentPasswordError extends Schema.TaggedError<InvalidCurrentPasswordError>()(
  "InvalidCurrentPasswordError",
  {
    message: Schema.String,
  },
) {}

export class AuthRefused extends Schema.TaggedError<AuthRefused>()(
  "AuthRefused",
  {
    code: Schema.Literals([
      "invalid_credentials",
      "password_required",
      "password_not_configured",
      "password_unchecked",
      "setup_complete",
      "setup_incomplete",
      "admin_not_removable",
      "admin_not_pausable",
      "token_inactive",
      "account_missing",
      "account_paused",
      "signup_closed",
    ]),
    message: Schema.String,
  },
) {}

type AuthNamedInput = { readonly name?: string }
type AuthPasswordInput = { readonly password: string }

function inputToken(input: AuthLogoutInput) {
  return input.token
}

function inputName(input: AuthNamedInput, fallback: string) {
  return input.name ?? fallback
}

function requiredStringField(
  input: AuthPasswordInput,
  field: "password",
  message: string,
) {
  return Effect.gen(function* () {
    const value = stringField(input, field)
    if (!value)
      return yield* new AuthRefused({ code: "password_required", message })
    return value
  })
}

function isSelfPasswordChange(input: {
  readonly userId: string
  readonly actorUserId?: string | null
}): boolean {
  return (
    input.actorUserId != null &&
    normalizeOuterUserId(input.actorUserId) ===
      normalizeOuterUserId(input.userId)
  )
}

function envInternalToken(): string | null {
  const token =
    process.env.OUTER_GATEWAY_INTERNAL_TOKEN ??
    process.env.OUTER_GATEWAY_RUNTIME_TOKEN
  const trimmed = token?.trim()
  return trimmed || null
}

function ensureEnvInternalToken(): string {
  const token = envInternalToken()
  if (token) {
    process.env.OUTER_GATEWAY_INTERNAL_TOKEN = token
    return token
  }
  const generated = createRuntimeTokenSecret()
  process.env.OUTER_GATEWAY_INTERNAL_TOKEN = generated
  return generated
}

function constantTimeStringMatches(expected: string, actual: string) {
  if (expected.length !== actual.length) return false
  return (
    Array.from(expected).reduce(
      (difference, character, index) =>
        difference | (character.charCodeAt(0) ^ actual.charCodeAt(index)),
      0,
    ) === 0
  )
}

function internalTokenMatches(expected: string, actual: string) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const expectedDigest = yield* crypto
      .digest("SHA-256", new TextEncoder().encode(expected))
      .pipe(Effect.map(Hex.encode), Effect.orDie)
    const actualDigest = yield* crypto
      .digest("SHA-256", new TextEncoder().encode(actual))
      .pipe(Effect.map(Hex.encode), Effect.orDie)
    return constantTimeStringMatches(expectedDigest, actualDigest)
  })
}

function nonEmptyString(value: unknown) {
  return Schema.decodeUnknownEffect(Schema.String)(value).pipe(
    Effect.match({
      onFailure: () => null,
      onSuccess: (text) => text.trim() || null,
    }),
  )
}

function finiteNumber(value: unknown) {
  return Schema.decodeUnknownEffect(Schema.Number.check(Schema.isFinite()))(
    value,
  ).pipe(Effect.match({ onFailure: () => null, onSuccess: (number) => number }))
}

type ParsedProviderCredential = {
  readonly credentialType: "api_key" | "oauth" | null
  readonly credential: GatewayProviderAuthCredential | null
  readonly pastedToken?: true
  readonly refused?: true
}

function providerCredentialFromInput(input: ProviderAuthUpdateInput) {
  return Effect.gen(function* () {
    const credentials = input.credentials ?? {}
    const requestedType =
      (yield* nonEmptyString(input.credentialType)) ??
      (yield* nonEmptyString(credentials.type))
    if (requestedType === "token") {
      const token = normalizeProviderAuthToken(
        (yield* nonEmptyString(input.token)) ?? "",
      )
      if (!Schema.is(ProviderAuthTokenSchema)(token)) {
        return {
          credentialType: "oauth",
          credential: null,
          pastedToken: true,
          refused: true,
        } satisfies ParsedProviderCredential
      }
      return {
        credentialType: "oauth",
        credential: { type: "oauth", access: token },
        pastedToken: true,
      } satisfies ParsedProviderCredential
    }
    if (requestedType === "oauth") {
      const access = yield* nonEmptyString(credentials.access)
      const refresh = yield* nonEmptyString(credentials.refresh)
      const expiryUnknown =
        input.importSource !== undefined && credentials.expires === undefined
      const expires = expiryUnknown
        ? undefined
        : yield* finiteNumber(credentials.expires)
      if (!access || !refresh || expires === null) {
        return {
          credentialType: "oauth",
          credential: null,
        } satisfies ParsedProviderCredential
      }
      const accountId = yield* nonEmptyString(credentials.accountId)
      const enterpriseUrl = yield* nonEmptyString(credentials.enterpriseUrl)
      const credential: Extract<
        GatewayProviderAuthCredential,
        { type: "oauth" }
      > =
        expires === undefined
          ? { type: "oauth", access, refresh }
          : { type: "oauth", access, refresh, expires }
      const withAccount = accountId ? { ...credential, accountId } : credential
      return {
        credentialType: "oauth",
        credential: enterpriseUrl
          ? { ...withAccount, enterpriseUrl }
          : withAccount,
      } satisfies ParsedProviderCredential
    }
    const key =
      (yield* nonEmptyString(input.apiKey)) ??
      (yield* nonEmptyString(credentials.key))
    return {
      credentialType: "api_key",
      credential: key ? { type: "api_key", key } : null,
    } satisfies ParsedProviderCredential
  })
}

function resolveAppToken(token: string) {
  return Effect.gen(function* () {
    if (!token.startsWith("app_")) return null
    const apps = yield* OuterAppsRepository
    const users = yield* OuterUsersRepository
    const connection = yield* apps.getActiveConnectionByToken(token)
    if (!connection) return null
    const user = yield* users.loginOfPerson(connection.personId)
    if (user?.status !== "active") return null
    return {
      personId: connection.personId,
      tokenId: connection.id,
      authPrincipal: "app_token" as const,
      tokenPrefix: "app",
      appConnectionId: connection.id,
      appConnectionName: connection.name,
      appScopes: connection.scopes,
      appSpaceIds: connection.reach?.spaceIds ?? null,
      appSpaceSlugs: connection.reach?.spaceSlugs ?? null,
      appSpacesToMake: connection.spacesToMake,
      appPairedDevice: connection.pairedDevice,
    }
  })
}

function serverName() {
  return Effect.gen(function* () {
    return (yield* GatewayRuntimePlanContext).identity.name
  })
}

function responseForUser(user: GatewayUserRecord) {
  return Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const contextIdentity = yield* resolveLocalAuthOwnerPrincipal(user.id)
    const defaultSpaceSlug =
      contextIdentity.kind === "context_identity"
        ? Option.getOrNull(
            yield* mainSpaceSlugOf(contextIdentity.contextIdentityId),
          )
        : null
    const matchingUserSpace = defaultSpaceSlug
      ? yield* spaces.getUserSpace(contextIdentity, defaultSpaceSlug)
      : null
    return {
      ...user,
      defaultSpaceSlug,
      contextIdentity,
      defaultSpaceId: matchingUserSpace?.id ?? null,
      connectionCapabilities: {
        acceptsDesktopPathInputs: true,
      },
    }
  })
}

function resolvedRequestUserId() {
  return Effect.gen(function* () {
    const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
    const users = yield* OuterUsersRepository
    if (Option.isSome(requestAuth) && requestAuth.value.auth) {
      const auth = requestAuth.value.auth
      if (auth.localAuthUserId !== undefined)
        return normalizeOuterUserId(auth.localAuthUserId)
      const login = yield* users.loginOfPerson(auth.personId)
      if (login === null)
        return yield* new AuthRefused({
          code: "account_missing",
          message: "The requesting person has no account on this computer.",
        })
      return login.id
    }
    return yield* users.currentUserId()
  })
}

function resolvedRequestPersonId() {
  return Effect.gen(function* () {
    const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
    if (Option.isSome(requestAuth) && requestAuth.value.auth)
      return requestAuth.value.auth.personId
    return yield* (yield* OuterUsersRepository).currentPersonId()
  })
}

function currentUserRecord() {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const userId = yield* resolvedRequestUserId()
    const user = yield* users.getUser(userId)
    if (!user) {
      return yield* new AuthRefused({
        code: "account_missing",
        message: "Current user not found",
      })
    }
    return user
  })
}

function readEnvironmentBearerToken(token: string) {
  return Effect.gen(function* () {
    const expected = envInternalToken()
    if (!expected || !(yield* internalTokenMatches(expected, token)))
      return Option.none<GatewayAuthContext | null>()
    const user = yield* currentUserRecord().pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.succeed(null),
      ),
    )
    if (!user || user.status !== "active") return Option.some(null)
    const personId = yield* (yield* OuterUsersRepository).personOfLogin(user.id)
    if (personId === null) return Option.some(null)
    return Option.some<GatewayAuthContext>({
      personId,
      localAuthUserId: user.id,
      tokenId: null,
      authPrincipal: "admin_env",
      tokenPrefix: "env",
    })
  })
}

const reachedThroughFrontEntrance = Effect.map(
  Effect.serviceOption(HttpServerRequest.HttpServerRequest),
  (request) => Option.isSome(request) && isFrontEntranceRequest(request.value),
)

function refusedAtFrontEntrance(auth: GatewayAuthContext | null) {
  return auth?.authPrincipal === "admin_env"
    ? Effect.map(reachedThroughFrontEntrance, (front) => (front ? null : auth))
    : Effect.succeed(auth)
}

export function readOnlyOwnerBearerToken(token: string) {
  return Effect.gen(function* () {
    const trimmed = token.trim()
    if (!trimmed) return null
    const environment = yield* readEnvironmentBearerToken(trimmed)
    if (Option.isSome(environment))
      return yield* refusedAtFrontEntrance(environment.value)
    return yield* (yield* OuterUsersRepository).resolveBearerToken({
      token: trimmed,
      tokenHash: yield* hashAuthToken(trimmed),
      recordUsage: false,
    })
  })
}

function activeUserRecord(userId: string) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const user = yield* users.getUser(userId)
    return user?.status === "active" ? user : null
  })
}

function authContextExpiresAtMs(
  auth: GatewayAuthContext | null,
): number | null {
  const expiresAt = auth?.expiresAt
  if (!expiresAt) return null
  const parsed = Date.parse(expiresAt)
  return Number.isFinite(parsed) ? parsed : null
}

function passwordCheckedOnOtherComputers(input: {
  readonly userId: string
  readonly password: string
}) {
  return Effect.gen(function* () {
    const otherComputers = yield* Effect.serviceOption(PasswordOnOtherComputers)
    const owner = yield* resolveLocalAuthOwnerPrincipal(input.userId)
    const checked =
      Option.isSome(otherComputers) && owner.kind === "context_identity"
        ? yield* otherComputers.value.check({
            personId: owner.contextIdentityId,
            password: input.password,
          })
        : ({ kind: "no-password" } as const)
    if (checked.kind !== "matched")
      yield* new AuthRefused(
        checked.kind === "wrong"
          ? { code: "invalid_credentials", message: "Invalid credentials" }
          : checked.kind === "unchecked"
            ? { code: "password_unchecked", message: checked.message }
            : {
                code: "password_not_configured",
                message: "Password is not configured for this user",
              },
      )
  })
}

function issueUserAccessToken(input: { userId: string; name?: string }) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const user = yield* activeUserRecord(input.userId)
    if (!user)
      return yield* new AuthRefused({
        code: "invalid_credentials",
        message: "Invalid credentials",
      })
    const token = createUserAccessTokenSecret()
    const tokenHash = yield* hashAuthToken(token)
    const issuedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const record = createUserAccessTokenRecord({
      userId: input.userId,
      name: input.name,
      tokenHash,
      issuedAt,
    })
    yield* users.insertUserAccessToken(record)
    return {
      userId: input.userId,
      token,
      tokenId: record.id,
      tokenInfo: userAccessTokenResponse(record),
    }
  })
}

function requireRuntimeTokenAccount(personId: string) {
  return Effect.gen(function* () {
    const user = yield* (yield* OuterUsersRepository).loginOfPerson(personId)
    if (user === null)
      return yield* new AuthRefused({
        code: "account_missing",
        message: "A runtime token needs an account on this computer",
      })
    if (user.status !== "active")
      return yield* new AuthRefused({
        code: "account_paused",
        message: "A runtime token needs an active account",
      })
    return user
  })
}

function issueRuntimeToken(input: {
  personId: string
  name?: string
  runtimeInstanceId: string
  leasedByTokenId: string | null
}) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const token = createRuntimeTokenSecret()
    const tokenHash = yield* hashAuthToken(token)
    const record = createRuntimeTokenRecord({
      personId: input.personId,
      name: input.name,
      tokenHash,
      runtimeInstanceId: input.runtimeInstanceId,
      leasedByTokenId: input.leasedByTokenId,
    })
    yield* users.insertRuntimeAuthToken(record)
    return {
      personId: input.personId,
      token,
      tokenId: record.id,
      runtimeInstanceId: input.runtimeInstanceId,
    }
  })
}

function announceAccessTokenRevoked(input: {
  readonly personId: string
  readonly tokenId: string
}) {
  return Effect.gen(function* () {
    const bus = yield* GatewayEventBus
    yield* (bus.publishTransient ?? bus.publish)(
      createRuntimeEvent({
        personId: input.personId,
        type: RUNTIME_EVENT_ACCESS_TOKEN_REVOKED,
        source: "users-auth",
        properties: { tokenId: input.tokenId },
      }),
    ).pipe(Effect.orDie)
  })
}

export const bootstrapAdmin = (input: AuthBootstrapAdminInput) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* bootstrapAdminSemaphore(database).withPermits(1)(
      Effect.gen(function* () {
        const users = yield* OuterUsersRepository
        const settings = yield* users.getServerSettings(yield* serverName())
        if (settings.setupCompletedAt !== null) {
          return yield* new AuthRefused({
            code: "setup_complete",
            message: "Server setup is already complete",
          })
        }
        const requestedUserId = stringField(input, "userId")
        const password = yield* requiredStringField(
          input,
          "password",
          "Password is required for setup",
        )
        const provisioned = yield* provisionLocalContextUser({
          localAuthUserId: requestedUserId || "admin",
          displayName: inputName(input, requestedUserId || "admin"),
          role: "admin",
          password,
          allowExistingUser: true,
          beforeTransactionCommit: ({ personId }) =>
            Effect.gen(function* () {
              const latestSettings = yield* users.getServerSettings(null)
              if (latestSettings.setupCompletedAt !== null) {
                yield* new AuthRefused({
                  code: "setup_complete",
                  message: "Server setup is already complete",
                })
              } else {
                yield* users.markServerSetupComplete(personId)
              }
            }),
        })
        const user = provisioned.user
        yield* recordKnownSpacePlaces(
          provisioned.identity.contextIdentityId,
        ).pipe(Effect.forkDetach({ startImmediately: false }))
        const created = yield* issueUserAccessToken({
          userId: user.id,
          name: inputName(input, "Desktop Session"),
        })
        return {
          user: yield* responseForUser(user),
          alreadyComplete: false,
          token: created.token,
          tokenInfo: created.tokenInfo,
        }
      }),
    )
  })

export class ProviderAccountUnavailableError extends Schema.TaggedError<ProviderAccountUnavailableError>()(
  "ProviderAccountUnavailableError",
  { message: Schema.String },
) {}

export class ProviderImportSourceUndeclaredError extends Schema.TaggedError<ProviderImportSourceUndeclaredError>()(
  "ProviderImportSourceUndeclaredError",
  { message: Schema.String },
) {}

const updateProviderAuthWith =
  (resolveProvider: typeof resolveActiveDistributionProviderAuthDefinition) =>
  (input: ProviderAuthUpdateInput) =>
    Effect.gen(function* () {
      const users = yield* OuterUsersRepository
      const providerId = normalizeProviderID(stringField(input, "providerId"))
      const personId = yield* resolvedRequestPersonId()
      const before = yield* modelAccountVersions(personId)
      let imported = true
      if (input.operation === "delete_connection") {
        const owned = yield* users.listProviderAuthAccounts(personId)
        const valid = owned.some(
          (connection) =>
            connection.connectionId === input.connectionId &&
            connection.providerId === providerId,
        )
        if (!valid || input.connectionId === undefined)
          return yield* new ProviderAccountUnavailableError({
            message:
              "The requested provider account or connection is unavailable.",
          })
        yield* removeModelLogins({
          personId,
          providerId,
          accountId: input.connectionId,
        })
      } else {
        if (
          input.importSource !== undefined &&
          !(yield* importSourceDeclared(personId, input.importSource))
        )
          return yield* new ProviderImportSourceUndeclaredError({
            message: `No active plugin declares the ${input.importSource} sign-in source.`,
          })
        const provider = yield* resolveProvider(providerId, { personId })
        const parsed = yield* providerCredentialFromInput(input)
        if (parsed.pastedToken) {
          if (!provider?.methods?.some((method) => method.type === "token"))
            return yield* Effect.fail(
              new ProviderTokenMethodUnavailableError({
                message: PROVIDER_TOKEN_METHOD_UNAVAILABLE,
              }),
            )
        }
        if (parsed.refused)
          return yield* Effect.fail(
            new InvalidProviderTokenError({
              message:
                "That does not look like a valid token. Copy the whole token and try again.",
            }),
          )
        const credential = parsed.credential
        if (input.connected === false && credential === null)
          yield* removeModelLogins({
            personId,
            providerId,
            accountId: input.connectionId,
          })
        else if (credential === null)
          return yield* new ProviderAccountUnavailableError({
            message: "The provider account was not given a credential.",
          })
        else if (input.importSource !== undefined)
          imported = yield* importModelLogin({
            personId,
            providerId,
            importSource: input.importSource,
            credential,
          }).pipe(Effect.mapError(unavailableLogin))
        else if (parsed.pastedToken && credential.type === "oauth")
          yield* connectModelLogin({
            personId,
            providerId,
            type: "token",
            secret: Redacted.make(credential.access),
          }).pipe(Effect.mapError(unavailableLogin))
        else if (credential.type === "api_key")
          yield* connectModelLogin({
            personId,
            providerId,
            type: "api_key",
            secret: Redacted.make(credential.key),
          }).pipe(Effect.mapError(unavailableLogin))
        else
          return yield* new ProviderAccountUnavailableError({
            message: `Sign in to ${providerId} on its plugin's page.`,
          })
      }
      yield* modelAccountsChanged({
        personId,
        before,
        reason: `provider_auth:${providerId}`,
      })
      return { providerId, imported }
    })

const unavailableLogin = (cause: { readonly message: string }) =>
  new ProviderAccountUnavailableError({ message: cause.message })

export const updateProviderAuth = updateProviderAuthWith(
  resolveActiveDistributionProviderAuthDefinition,
)

class LoginSessions extends Context.Service<
  LoginSessions,
  {
    readonly endSignIns: (input: {
      readonly userId: string
      readonly personId: string
    }) => Effect.Effect<void, GatewayUnknownValue>
    readonly forgetResolvedTokens: Effect.Effect<void>
  }
>()("@outer/distro/LoginSessions") {}

export const currentRuntimeToken = (input: {
  readonly personId?: string
  readonly name?: string
  readonly runtimeInstanceId: string
  readonly leasedBy: GatewayAuthContext | null
}) =>
  Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const runtimeInstanceId = yield* nonEmptyString(input.runtimeInstanceId)
    if (!runtimeInstanceId) {
      return yield* Effect.fail(
        new Error("Runtime token requires a runtime instance id"),
      )
    }
    const personId = input.personId?.trim() || (yield* users.currentPersonId())
    yield* requireRuntimeTokenAccount(personId)
    const userRuntime = yield* UserRuntimeService
    const runtime = yield* userRuntime.get(personId)
    if (
      !runtime ||
      runtime.runtimeInstanceId !== runtimeInstanceId ||
      !runtime.ready ||
      runtime.lifecycleState === "stopped" ||
      runtime.lifecycleState === "error"
    ) {
      return yield* new RuntimeTokenInstanceInactive({
        message: "Runtime token requires the active runtime instance",
      })
    }
    const leasedByTokenId =
      input.leasedBy?.authPrincipal === "user_access_token"
        ? input.leasedBy.tokenId
        : input.leasedBy?.authPrincipal === "runtime" && input.leasedBy.tokenId
          ? ((yield* users.getRuntimeAuthToken(input.leasedBy.tokenId))
              ?.leasedByTokenId ?? null)
          : null
    if (
      leasedByTokenId !== null &&
      !(yield* users.accessTokenIsActive(leasedByTokenId))
    ) {
      return yield* new AuthRefused({
        code: "token_inactive",
        message: "The sign-in leasing this runtime token is no longer active",
      })
    }
    return yield* issueRuntimeToken({
      personId,
      name: input.name ?? "Runtime Lease",
      runtimeInstanceId,
      leasedByTokenId,
    })
  })

export const createUserAccount = (input: UserCreateInput) =>
  Effect.gen(function* () {
    const localAuthUserId = stringField(
      input,
      "userId",
      `user:${yield* (yield* Crypto.Crypto).randomUUIDv4.pipe(Effect.orDie)}`,
    )
    const provisioned = yield* provisionLocalContextUser({
      localAuthUserId,
      displayName: localAuthUserId,
      role: "member",
      password: yield* requiredStringField(
        input,
        "password",
        "Password is required for users.create",
      ),
    })
    const user = provisioned.user
    const runtime = yield* UserRuntimeService
    yield* runtime.start({
      personId: provisioned.identity.contextIdentityId,
      reason: "user_created",
    })
    return { user: yield* responseForUser(user) }
  })

export const setUserAccountStatus = (
  userId: string,
  status: "active" | "paused",
) =>
  Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    if (
      status === "paused" &&
      (yield* users.getUser(userId))?.role === "admin"
    ) {
      return yield* new AuthRefused({
        code: "admin_not_pausable",
        message: "Cannot revoke an admin's access",
      })
    }
    const user = yield* users.setUserStatus(userId, status)
    yield* (yield* LoginSessions).forgetResolvedTokens
    const personId = yield* users.personOfLogin(userId)
    if (user && personId !== null) {
      const runtime = yield* UserRuntimeService
      if (status === "active") {
        yield* runtime.start({ personId, reason: "user_resumed" })
      } else {
        yield* (yield* LoginSessions).endSignIns({ userId, personId })
        yield* runtime.stop({ personId, reason: "user_paused" })
      }
      yield* recordMemberAccess({
        memberId: personId,
        paused: status !== "active",
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The person's access change was not told to the computers holding the Spaces they are a member of.",
            cause,
          ),
        ),
      )
    }
    return { user: user ? yield* responseForUser(user) : null }
  })

export const deleteUserAccount = (userId: string) =>
  Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const user = yield* users.getUser(userId)
    if (user?.role === "admin") {
      return yield* new AuthRefused({
        code: "admin_not_removable",
        message: "Cannot remove admin user",
      })
    }
    const personId = yield* users.personOfLogin(userId)
    if (personId !== null) {
      yield* (yield* LoginSessions).endSignIns({ userId, personId })
      const runtime = yield* UserRuntimeService
      yield* runtime.stop({ personId, reason: "user_removed" })
      if (user) yield* eraseStoppedUserTaskGraphs(personId)
      yield* resetAccountSettings(personId)
      yield* (yield* OuterUserDataCleanupRepository).deleteUserOwnedData(
        personId,
      )
    }
    if (personId !== null)
      yield* recordAccountEnded({
        person: personRef(personId),
        author: {
          kind: "person",
          person: personRef(yield* resolvedRequestPersonId()),
        },
      }).pipe(
        Effect.catchIf(
          (cause) =>
            cause instanceof JournalCommitError &&
            (cause.code === "context_unavailable" ||
              cause.code === "author_unavailable" ||
              cause.code === "admission_refused"),
          () => Effect.void,
        ),
      )
    const deleted = yield* deprovisionLocalContextUser(userId)
    if (deleted && personId !== null) {
      const runtimes = yield* OuterUserRuntimeRepository
      yield* runtimes.deleteUserRuntime(personId)
      yield* cleanupUserRuntimeRoots(personId)
    }
    return { deleted }
  })

export const signUpUser = (input: AuthSignupInput) =>
  Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const settings = yield* users.getServerSettings(yield* serverName())
    if (settings.setupCompletedAt === null) {
      return yield* new AuthRefused({
        code: "setup_incomplete",
        message: "Server setup is not complete yet",
      })
    }
    if (!settings.selfSignupEnabled) {
      return yield* new AuthRefused({
        code: "signup_closed",
        message: "This Outer isn't taking new accounts",
      })
    }
    const inviteCode = stringField(input, "inviteCode")
    if (!inviteCode) {
      return yield* accountInviteCodeRequired()
    }
    const userId = stringField(input, "userId")
    const password = yield* requiredStringField(
      input,
      "password",
      "Password is required for signup",
    )
    const provision = provisionLocalContextUser({
      localAuthUserId: userId,
      displayName: inputName(input, userId),
      role: "member",
      password,
    }).pipe(
      Effect.map((provisioned) => ({
        ...provisioned,
        personId: provisioned.identity.contextIdentityId,
      })),
    )
    const provisioned = yield* joinedWithInvite(inviteCode, provision)
    const user = provisioned.user
    const created = yield* issueUserAccessToken({
      userId,
      name: inputName(input, "Desktop Session"),
    })
    return {
      user: yield* responseForUser(user),
      token: created.token,
      tokenInfo: created.tokenInfo,
    }
  })

export const listPersonProviderAuth = () =>
  Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const personId = yield* resolvedRequestPersonId()
    const stored = new Map(
      (yield* users.listProviderAuth(personId)).map((record) => [
        record.providerId,
        record,
      ]),
    )
    const held = yield* users.listProviderAuthAccounts(personId)
    const accounts = withAccountSelections(
      held,
      agentsInPlaceOf({
        database: yield* SqliteGatewayDatabase,
        personId,
        agents: (yield* accountSettingsForPerson(personId))?.agents ?? {},
        held: new Set(held.map((account) => account.accountId)),
      }),
    )
    const providers = yield* listActiveDistributionProviderAuthDefinitions({
      personId,
    })
    const remediations = yield* listLegacyAuthRemediationNotifications(personId)
    const globalRemediation = remediations.find(
      ({ providerId }) => providerId === null,
    )
    return {
      providers: providers.map((provider) => {
        const record = stored.get(provider.id)
        const remediation =
          remediations.find(({ providerId }) => providerId === provider.id) ??
          globalRemediation
        return {
          id: provider.id,
          name: provider.name ?? provider.id,
          accounts: accounts.filter(
            (account) => account.providerId === provider.id,
          ),
          sourcePlugin: provider.sourcePlugin,
          connected: record?.connected ?? false,
          credentialType: record?.credentialType ?? null,
          methods: providerAuthMethods(provider),
          remediation: remediation
            ? {
                action: remediation.action,
                remediatedAt: remediation.remediatedAt,
              }
            : null,
        }
      }),
    }
  })

export const deleteProviderAuth = (providerId: string) =>
  Effect.gen(function* () {
    const normalizedProviderId = normalizeProviderID(providerId)
    const personId = yield* resolvedRequestPersonId()
    const before = yield* modelAccountVersions(personId)
    yield* removeModelLogins({
      personId,
      providerId: normalizedProviderId,
    })
    yield* modelAccountsChanged({
      personId,
      before,
      reason: `provider_auth:${normalizedProviderId}:deleted`,
    })
    return { providerId: normalizedProviderId, cleared: true }
  })

type UsersAuthOperationServices =
  | Crypto.Crypto
  | FleetEd25519Verifier
  | GatewayEventBus
  | GatewayRuntimePlanContext
  | LocalComputerIdentity
  | OuterAppsRepository
  | OuterComputerPairingRepository
  | OuterSpacesRepository
  | OuterUsersRepository
  | SqliteGatewayDatabase

type DesktopAuthSessionSecret = {
  readonly userId: string
  readonly token: string
  readonly tokenId: string
}

export const outerUsersAuthServiceLayer = Layer.effectContext(
  Effect.gen(function* () {
    yield* Effect.sync(ensureEnvInternalToken)
    const currentUserRepository = yield* OuterUsersRepository
    const currentUserRuntimePlan = yield* GatewayRuntimePlanContext
    const desktopSession = yield* Ref.make<DesktopAuthSessionSecret | null>(
      null,
    )
    const bearerTokenCache = new Map<
      string,
      {
        readonly createdAtMs: number
        readonly expiresAtMs: number
        readonly auth: GatewayAuthContext | null
      }
    >()
    const bearerTokenInflight = new Map<
      string,
      {
        readonly deferred: Deferred.Deferred<GatewayAuthContext | null>
      }
    >()

    let bearerTokenCacheEpoch = 0

    const clearBearerTokenCache = (token: string) => {
      bearerTokenCacheEpoch += 1
      const trimmed = token.trim()
      if (!trimmed) return
      bearerTokenCache.delete(trimmed)
      bearerTokenInflight.delete(trimmed)
    }

    const clearAllBearerTokenCaches = () => {
      bearerTokenCacheEpoch += 1
      bearerTokenCache.clear()
      bearerTokenInflight.clear()
    }

    const endSignIns = (input: {
      readonly userId: string
      readonly personId: string
    }) =>
      Effect.gen(function* () {
        const users = yield* OuterUsersRepository
        const tokenIds = yield* users.revokeAccessTokensOfLogin(input.userId)
        yield* users.revokeRuntimeTokensForPerson(input.personId)
        clearAllBearerTokenCaches()
        yield* Effect.forEach(
          tokenIds,
          (tokenId) =>
            announceAccessTokenRevoked({ personId: input.personId, tokenId }),
          { discard: true },
        )
      })

    const resolveBearerTokenUncached = (trimmed: string) =>
      Effect.gen(function* () {
        const environment = yield* readEnvironmentBearerToken(trimmed)
        if (Option.isSome(environment)) return environment.value
        const appToken = yield* resolveAppToken(trimmed)
        if (appToken) return appToken
        const computerProof = yield* resolveComputerProof(trimmed)
        if (computerProof) return computerProof
        const users = yield* OuterUsersRepository
        return yield* users.resolveBearerToken({
          token: trimmed,
          tokenHash: yield* hashAuthToken(trimmed),
        })
      })

    const resolveBearerTokenCached = (trimmed: string) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const cached = bearerTokenCache.get(trimmed)
        if (cached && cached.expiresAtMs > now) {
          bearerTokenCache.delete(trimmed)
          bearerTokenCache.set(trimmed, cached)
          return cached.auth
        }
        if (cached) {
          bearerTokenCache.delete(trimmed)
        }

        const inFlight = bearerTokenInflight.get(trimmed)
        if (inFlight) {
          return yield* Deferred.await(inFlight.deferred)
        }

        const startEpoch = bearerTokenCacheEpoch
        const deferred = yield* Deferred.make<GatewayAuthContext | null>()
        bearerTokenInflight.set(trimmed, { deferred })
        const exit = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const exit = yield* Effect.exit(resolveBearerTokenUncached(trimmed))
            if (bearerTokenInflight.get(trimmed)?.deferred === deferred) {
              bearerTokenInflight.delete(trimmed)
            }
            const shouldCache =
              bearerTokenCacheEpoch === startEpoch &&
              Exit.isSuccess(exit) &&
              exit.value !== null &&
              exit.value.authPrincipal !== "runtime" &&
              exit.value.authPrincipal !== "app_token" &&
              !trimmed.startsWith("computer_")
            if (shouldCache) {
              const createdAtMs = yield* Clock.currentTimeMillis
              const authExpiresAtMs = authContextExpiresAtMs(exit.value)
              const cacheExpiresAtMs =
                createdAtMs + BEARER_TOKEN_RESOLUTION_CACHE_TTL_MS
              const expiresAtMs =
                authExpiresAtMs === null
                  ? cacheExpiresAtMs
                  : Math.min(cacheExpiresAtMs, authExpiresAtMs)
              if (expiresAtMs <= createdAtMs) {
                yield* Deferred.done(deferred, exit)
                return exit
              }
              if (
                !bearerTokenCache.has(trimmed) &&
                bearerTokenCache.size >= BEARER_TOKEN_CACHE_MAX_ENTRIES
              ) {
                const oldestKey = bearerTokenCache.keys().next().value
                if (oldestKey !== undefined) {
                  bearerTokenCache.delete(oldestKey)
                }
              }
              bearerTokenCache.set(trimmed, {
                createdAtMs,
                expiresAtMs,
                auth: exit.value,
              })
            }
            yield* Deferred.done(deferred, exit)
            return exit
          }),
        )
        if (Exit.isSuccess(exit)) return exit.value
        return yield* Effect.failCause(exit.cause)
      })

    const services = yield* capturedServices<UsersAuthOperationServices>()
    const auth = UsersAuthService.of({
      currentUserId: () =>
        resolvedRequestUserId().pipe(
          Effect.provideService(OuterUsersRepository, currentUserRepository),
          Effect.provideService(
            GatewayRuntimePlanContext,
            currentUserRuntimePlan,
          ),
        ),
      currentPersonId: () =>
        resolvedRequestPersonId().pipe(
          Effect.provideService(OuterUsersRepository, currentUserRepository),
        ),
      currentAuthToken: () =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          const fallbackUser = yield* currentUserRecord()
          const session = yield* users.getAuthSession({
            fallbackUserId: fallbackUser.id,
          })
          const cached = yield* Ref.get(desktopSession)
          if (
            cached &&
            cached.userId === session.userId &&
            cached.tokenId === session.tokenId
          ) {
            const tokenInfo = yield* users.resolveBearerToken({
              token: cached.token,
              tokenHash: yield* hashAuthToken(cached.token),
            })
            if (
              tokenInfo?.authPrincipal === "user_access_token" &&
              tokenInfo.localAuthUserId === cached.userId &&
              tokenInfo.tokenId === cached.tokenId
            ) {
              return cached
            }
          }

          if (session.tokenId) {
            if (cached?.token) {
              clearBearerTokenCache(cached.token)
            }
            yield* users
              .revokeAccessToken(session.userId, session.tokenId)
              .pipe(Effect.catch(() => Effect.succeed(false)))
          }
          const created = yield* issueUserAccessToken({
            userId: fallbackUser.id,
            name: "Desktop Session",
          })
          const now = nowIso()
          yield* Ref.set(desktopSession, {
            userId: created.userId,
            token: created.token,
            tokenId: created.tokenId,
          })
          yield* users.setAuthSession({
            userId: created.userId,
            token: null,
            tokenId: created.tokenId,
            createdAt: session.createdAt ?? now,
            updatedAt: now,
          })
          return {
            userId: created.userId,
            token: created.token,
            tokenId: created.tokenId,
          }
        }).pipe(Effect.provide(services)),
      resolveBearerToken: (token) =>
        Effect.gen(function* () {
          const trimmed = token.trim()
          if (!trimmed) return null
          return yield* refusedAtFrontEntrance(
            yield* resolveBearerTokenCached(trimmed),
          )
        }).pipe(Effect.provide(services)),
      revokeBearerToken: (token) =>
        Effect.gen(function* () {
          const trimmed = token.trim()
          if (!trimmed) return { revoked: false as const }
          clearBearerTokenCache(trimmed)
          const users = yield* OuterUsersRepository
          const result = yield* users.revokeBearerToken({
            tokenHash: yield* hashAuthToken(trimmed),
          })
          clearBearerTokenCache(trimmed)
          if (result?.authPrincipal === "user_access_token")
            yield* announceAccessTokenRevoked(result)
          return result ?? { revoked: false as const }
        }).pipe(Effect.provide(services)),
      getSetupStatus: () =>
        Effect.gen(function* () {
          const settings = yield* currentUserRepository.getServerSettings(
            currentUserRuntimePlan.identity.name,
          )
          return {
            setupRequired: settings.setupCompletedAt === null,
            selfSignupEnabled: settings.selfSignupEnabled,
          }
        }),
      getSelfSignup: () =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          const settings = yield* users.getServerSettings(yield* serverName())
          return { selfSignup: { enabled: settings.selfSignupEnabled } }
        }).pipe(Effect.provide(services)),
      setSelfSignup: (input) =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          const settings = yield* users.setSelfSignup(input.enabled)
          return { selfSignup: { enabled: settings.selfSignupEnabled } }
        }).pipe(Effect.provide(services)),
      listUsers: () =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          return {
            users: yield* Effect.forEach(
              yield* users.listUsers(),
              responseForUser,
            ),
          }
        }).pipe(Effect.provide(services)),
      getCurrentUser: () =>
        Effect.gen(function* () {
          const user = yield* currentUserRecord()
          return { user: yield* responseForUser(user) }
        }).pipe(Effect.provide(services)),
      login: (input) =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          const requestedUserId = stringField(input, "userId")
          const userId = requestedUserId || (yield* users.currentUserId())
          const user = yield* activeUserRecord(userId)
          if (!user)
            return yield* new AuthRefused({
              code: "invalid_credentials",
              message: "Invalid credentials",
            })
          const password = yield* requiredStringField(
            input,
            "password",
            "Password is required for this user",
          )
          const passwordStatus = yield* users.getPassword(userId)
          if (!passwordStatus.required)
            yield* passwordCheckedOnOtherComputers({ userId, password })
          else if (!(yield* users.verifyPassword(userId, password))) {
            return yield* new AuthRefused({
              code: "invalid_credentials",
              message: "Invalid credentials",
            })
          }
          const created = yield* issueUserAccessToken({
            userId,
            name: inputName(input, "Desktop Session"),
          })
          return {
            user: yield* responseForUser(user),
            token: created.token,
            tokenInfo: created.tokenInfo,
          }
        }).pipe(Effect.provide(services)),
      signInWithPairing: (input) =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          const name = input.name ?? "Browser"
          const redeemed = yield* redeemPairingCode({
            kind: "client",
            code: input.code,
            added: { kind: "client", id: "sign-in", name },
          })
          return yield* redeemedWhile(
            redeemed,
            Effect.gen(function* () {
              const account = yield* users.loginOfPerson(redeemed.personId)
              const user =
                account === null ? null : yield* activeUserRecord(account.id)
              if (!user)
                return yield* new AuthRefused({
                  code: "invalid_credentials",
                  message: "The person who made that code has no account here.",
                })
              const created = yield* issueUserAccessToken({
                userId: user.id,
                name,
              })
              yield* namePairedDevice({
                pairingId: redeemed.pairingId,
                added: { kind: "client", id: created.tokenId, name },
              })
              return {
                user: yield* responseForUser(user),
                token: created.token,
                tokenInfo: created.tokenInfo,
              }
            }),
          )
        }).pipe(Effect.provide(services)),
      logout: (input) =>
        Effect.gen(function* () {
          const token = inputToken(input)
          if (!token) return { revoked: false as const }
          const users = yield* OuterUsersRepository
          const result = yield* users.revokeBearerToken({
            tokenHash: yield* hashAuthToken(token),
          })
          clearBearerTokenCache(token)
          if (result?.authPrincipal === "user_access_token")
            yield* announceAccessTokenRevoked(result)
          return result ?? { revoked: false as const }
        }).pipe(Effect.provide(services)),
      getPassword: (userId) =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          const password = yield* users.getPassword(userId)
          return {
            password: {
              required: password.required,
              updatedAt: password.updatedAt,
            },
          }
        }).pipe(Effect.provide(services)),
      setPassword: (userId, input, context) =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          const existingPassword = yield* users.getPassword(userId)
          if (
            existingPassword.required &&
            isSelfPasswordChange({
              userId,
              actorUserId: context?.actorUserId,
            })
          ) {
            const currentPassword = stringField(input, "currentPassword")
            const verified = currentPassword
              ? yield* users.verifyPassword(userId, currentPassword)
              : false
            if (!verified) {
              return yield* Effect.fail(
                new InvalidCurrentPasswordError({
                  message: "Current password is required to change password",
                }),
              )
            }
          }
          const password = yield* users.setPassword(
            userId,
            stringField(input, "password"),
          )
          const personId = yield* users.personOfLogin(userId)
          if (
            personId !== null &&
            context?.actorUserId != null &&
            !isSelfPasswordChange({ userId, actorUserId: context.actorUserId })
          ) {
            yield* endSignIns({ userId, personId })
          }
          return {
            password: {
              required: password.required,
              updatedAt: password.updatedAt,
            },
          }
        }).pipe(Effect.provide(services)),
      listAccessTokens: (userId) =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          return {
            tokens: (yield* users.listAccessTokens(userId)).map(
              userAccessTokenResponse,
            ),
          }
        }).pipe(Effect.provide(services)),
      createAccessToken: (userId, input) =>
        Effect.gen(function* () {
          const created = yield* issueUserAccessToken({
            userId,
            name: inputName(input, "Access token"),
          })
          return {
            token: created.token,
            tokenInfo: created.tokenInfo,
          }
        }).pipe(Effect.provide(services)),
      refreshAccessToken: (input) =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          const previous = (yield* users.listAccessTokens(input.userId)).find(
            (token) => token.id === input.tokenId,
          )
          const created = yield* issueUserAccessToken({
            userId: input.userId,
            name: previous?.name ?? "Refreshed Access Token",
          })
          const revoked = yield* withSqliteTransaction(
            Effect.gen(function* () {
              const revoked = yield* users.revokeAccessToken(
                input.userId,
                input.tokenId,
              )
              if (revoked)
                yield* users.moveRuntimeTokenLeases({
                  from: input.tokenId,
                  to: created.tokenId,
                })
              return revoked
            }),
            yield* SqliteGatewayDatabase,
          )
          clearAllBearerTokenCaches()
          if (!revoked) {
            yield* users
              .revokeAccessToken(created.userId, created.tokenId)
              .pipe(Effect.catch(() => Effect.succeed(false)))
            return yield* new AuthRefused({
              code: "token_inactive",
              message: "Access token is not active",
            })
          }
          return {
            token: created.token,
            tokenInfo: created.tokenInfo,
          }
        }).pipe(Effect.provide(services)),
      revokeAccessToken: (userId, tokenId) =>
        Effect.gen(function* () {
          const users = yield* OuterUsersRepository
          const revoked = yield* users.revokeAccessToken(userId, tokenId)
          clearAllBearerTokenCaches()
          const personId = revoked ? yield* users.personOfLogin(userId) : null
          if (personId !== null)
            yield* announceAccessTokenRevoked({ personId, tokenId })
          return {
            revoked,
            tokenId,
            userId,
          }
        }).pipe(Effect.provide(services)),
    })
    return Context.make(UsersAuthService, auth).pipe(
      Context.add(
        LoginSessions,
        LoginSessions.of({
          endSignIns: (input) =>
            endSignIns(input).pipe(Effect.provide(services)),
          forgetResolvedTokens: Effect.sync(clearAllBearerTokenCaches),
        }),
      ),
    )
  }),
)
