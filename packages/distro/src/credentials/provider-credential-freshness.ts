import {
  Clock,
  Context,
  Data,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect"
import {
  HostOAuthOperationError,
  makeEnrolledHostOAuthAdapter,
} from "#outer/credentials/host-provider-oauth"
import { executionProviderAuthProfile } from "#outer/credentials/provider-auth-projection"
import { StreamingHash } from "@outer/services/streaming-hash"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  GatewayProviderAuthCredentialSchema,
  type GatewayProviderAuthCredential,
  type GatewayProviderAuthRecord,
} from "#outer/gateway/http/types"
import { ImportedLoginSources } from "#outer/processor-setup/imported-login-source"
import { ProviderAuthCredentialSecretRefError } from "#outer/users/provider-auth-repository"
import { OuterUsersRepository } from "#outer/users/repository"
import { borrowLentAccess } from "#outer/plugins/account-borrow"
import * as Crypto from "@outer/utils/crypto"

const PROVIDER_CREDENTIAL_REFRESH_WINDOW_MS = 5 * 60_000

export type ProviderOAuthCredential = Extract<
  GatewayProviderAuthCredential,
  { readonly type: "oauth" }
>

export class ProviderCredentialFreshnessError extends Data.TaggedError(
  "ProviderCredentialFreshnessError",
)<{
  readonly code:
    | "reauthorize_required"
    | "refresh_failed"
    | "credential_unavailable"
    | "reconnect_needed"
  readonly providerId: string
  readonly connectionId?: string | undefined
  readonly message: string
}> {}

type ProviderCredentialRefreshPortApi = {
  readonly read: (input: {
    readonly personId: string
    readonly providerId: string
    readonly connectionId?: string
  }) => Effect.Effect<
    GatewayProviderAuthRecord | null,
    ProviderCredentialFreshnessError
  >
  readonly refresh: (input: {
    readonly personId: string
    readonly providerId: string
    readonly credential: ProviderOAuthCredential
  }) => Effect.Effect<
    Option.Option<ProviderOAuthCredential>,
    ProviderCredentialFreshnessError
  >
  readonly reread: (input: {
    readonly record: GatewayProviderAuthRecord
    readonly importSource: string
  }) => Effect.Effect<
    Option.Option<ProviderOAuthCredential>,
    ProviderCredentialFreshnessError
  >
  readonly store: (input: {
    readonly record: GatewayProviderAuthRecord
    readonly credential: ProviderOAuthCredential
    readonly refreshedAt: number
  }) => Effect.Effect<void, ProviderCredentialFreshnessError>
  readonly requireReconnect: (
    record: GatewayProviderAuthRecord,
  ) => Effect.Effect<void, ProviderCredentialFreshnessError>
  readonly borrow: (input: {
    readonly record: GatewayProviderAuthRecord
    readonly rejectedAccess: string | null
  }) => Effect.Effect<ProviderOAuthCredential, ProviderCredentialFreshnessError>
  readonly borrowAhead: (
    record: GatewayProviderAuthRecord,
  ) => Effect.Effect<void>
}

export type ProviderCredentialFreshnessOutcome =
  | "unchanged"
  | "refreshed"
  | "already_refreshed"

export type ProviderCredentialFreshnessApi = {
  readonly ensureFresh: (input: {
    readonly personId: string
    readonly providerId: string
    readonly connectionId?: string
  }) => Effect.Effect<
    ProviderCredentialFreshnessOutcome,
    ProviderCredentialFreshnessError
  >
  readonly refreshAfterUnauthorized: (input: {
    readonly personId: string
    readonly providerId: string
    readonly connectionId?: string
    readonly rejectedAccess: string
  }) => Effect.Effect<
    ProviderCredentialFreshnessOutcome,
    ProviderCredentialFreshnessError
  >
}

export class ProviderCredentialFreshness extends Context.Service<
  ProviderCredentialFreshness,
  ProviderCredentialFreshnessApi
>()("@outer/distro/ProviderCredentialFreshness") {}

function freshnessError(
  code: ProviderCredentialFreshnessError["code"],
  providerId: string,
  message: string,
) {
  return new ProviderCredentialFreshnessError({ code, providerId, message })
}

function sameImportedAccount(
  stored: ProviderOAuthCredential,
  candidate: ProviderOAuthCredential,
) {
  return stored.accountId === candidate.accountId
}

function reauthorize(providerId: string) {
  return freshnessError(
    "reauthorize_required",
    providerId,
    `The ${providerId} credential cannot be refreshed; reauthorize it to continue.`,
  )
}

type RefreshableOAuthCredential = ProviderOAuthCredential & {
  readonly refresh: string
  readonly expires: number
}

function refreshableCredential(
  credential: ProviderOAuthCredential,
): Option.Option<RefreshableOAuthCredential> {
  const { refresh, expires } = credential
  return refresh !== undefined &&
    refresh.trim().length > 0 &&
    expires !== undefined
    ? Option.some({ ...credential, refresh, expires })
    : Option.none()
}

function oauthCredential(source: {
  readonly access: string
  readonly refresh: string
  readonly expires: number
  readonly accountId?: string | undefined
  readonly enterpriseUrl?: string | undefined
}): RefreshableOAuthCredential {
  let credential: RefreshableOAuthCredential = {
    type: "oauth",
    access: source.access,
    refresh: source.refresh,
    expires: source.expires,
  }
  if (source.accountId) {
    credential = { ...credential, accountId: source.accountId }
  }
  if (source.enterpriseUrl) {
    credential = { ...credential, enterpriseUrl: source.enterpriseUrl }
  }
  return credential
}

type RefreshReason =
  | { readonly kind: "expiring" }
  | { readonly kind: "unauthorized"; readonly rejectedAccess: string }

type CredentialRefreshResult = {
  readonly record: GatewayProviderAuthRecord
  readonly credential: GatewayProviderAuthCredential
  readonly outcome: ProviderCredentialFreshnessOutcome
}

const equivalentCredential = Schema.toEquivalence(
  GatewayProviderAuthCredentialSchema,
)

function credentialRefreshKey(record: GatewayProviderAuthRecord) {
  return JSON.stringify([
    record.personId,
    record.providerId,
    record.connectionId ?? "legacy",
    record.credentialVersion ?? record.updatedAt,
  ])
}

type InflightFlight = {
  readonly deferred: Deferred.Deferred<
    CredentialRefreshResult | null,
    ProviderCredentialFreshnessError
  >
  waiters: number
  fiber: Fiber.Fiber<void> | null
  done: boolean
}

function makeProviderCredentialFreshness(input: {
  readonly port: ProviderCredentialRefreshPortApi
  readonly refreshWindowMs?: number
}): ProviderCredentialFreshnessApi {
  const refreshWindowMs =
    input.refreshWindowMs ?? PROVIDER_CREDENTIAL_REFRESH_WINDOW_MS
  const inflight = new Map<string, InflightFlight>()

  const singleFlight = (
    key: string,
    effect: Effect.Effect<
      CredentialRefreshResult | null,
      ProviderCredentialFreshnessError
    >,
  ) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let flight = inflight.get(key)
        if (flight === undefined) {
          const created: InflightFlight = {
            deferred: Deferred.makeUnsafe(),
            waiters: 1,
            fiber: null,
            done: false,
          }
          inflight.set(key, created)
          const runner = effect.pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => {
                created.done = true
                if (inflight.get(key) === created) inflight.delete(key)
              }).pipe(Effect.andThen(Deferred.done(created.deferred, exit))),
            ),
            Effect.ignore,
          )
          created.fiber = yield* Effect.forkDetach(runner)
          flight = created
        } else {
          flight.waiters += 1
        }
        const current = flight
        return yield* restore(Deferred.await(current.deferred)).pipe(
          Effect.onInterrupt(() =>
            Effect.suspend(() => {
              current.waiters -= 1
              if (
                current.waiters <= 0 &&
                !current.done &&
                current.fiber !== null
              ) {
                if (inflight.get(key) === current) inflight.delete(key)
                return Fiber.interrupt(current.fiber)
              }
              return Effect.void
            }),
          ),
        )
      }),
    )

  const readOAuth = (request: {
    readonly personId: string
    readonly providerId: string
    readonly connectionId?: string
  }) =>
    input.port
      .read(request)
      .pipe(
        Effect.flatMap((record) =>
          record?.credential
            ? Effect.succeed({ record, credential: record.credential })
            : Effect.fail(
                freshnessError(
                  "credential_unavailable",
                  request.providerId,
                  `The ${request.providerId} credential is not connected.`,
                ),
              ),
        ),
      )

  const refreshable = (credential: ProviderOAuthCredential) =>
    Option.isSome(refreshableCredential(credential))

  const expired = (credential: ProviderOAuthCredential, now: number) =>
    credential.expires !== undefined && credential.expires <= now

  const expiring = (credential: ProviderOAuthCredential, now: number) =>
    credential.expires !== undefined &&
    credential.expires - now <= refreshWindowMs

  const refresh = (request: {
    readonly personId: string
    readonly providerId: string
    readonly connectionId?: string
    readonly reason: RefreshReason
  }) =>
    Effect.gen(function* () {
      let outcome: ProviderCredentialFreshnessOutcome = "unchanged"
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const snapshot = yield* readOAuth(request)
        const snapshotNow = yield* Clock.currentTimeMillis
        if (request.reason.kind === "expiring") {
          if (snapshot.credential.type !== "oauth") return outcome
          if (!expiring(snapshot.credential, snapshotNow)) return outcome
          if (
            snapshot.record.lentBy !== undefined &&
            !expired(snapshot.credential, snapshotNow)
          ) {
            const key = credentialRefreshKey(snapshot.record)
            if (!inflight.has(key)) {
              yield* singleFlight(
                key,
                Effect.gen(function* () {
                  const { record, credential } = yield* readOAuth(request)
                  if (
                    credentialRefreshKey(record) !== key ||
                    !equivalentCredential(snapshot.credential, credential)
                  )
                    return null
                  if (
                    credential.type !== "oauth" ||
                    record.lentBy === undefined
                  )
                    return {
                      record,
                      credential,
                      outcome: "unchanged" as const,
                    }
                  const now = yield* Clock.currentTimeMillis
                  const borrowed = yield* input.port
                    .borrow({ record, rejectedAccess: null })
                    .pipe(Effect.option)
                  if (Option.isNone(borrowed))
                    return {
                      record,
                      credential,
                      outcome: "unchanged" as const,
                    }
                  yield* input.port.store({
                    record,
                    credential: borrowed.value,
                    refreshedAt: now,
                  })
                  return {
                    record,
                    credential: borrowed.value,
                    outcome:
                      borrowed.value.access === credential.access
                        ? ("unchanged" as const)
                        : ("refreshed" as const),
                  }
                }),
              ).pipe(Effect.ignore, Effect.forkDetach)
            }
            return outcome
          }
        }
        const key = credentialRefreshKey(snapshot.record)
        const result = yield* singleFlight(
          key,
          Effect.gen(function* () {
            const { record, credential } = yield* readOAuth(request)
            if (
              credentialRefreshKey(record) !== key ||
              !equivalentCredential(snapshot.credential, credential)
            )
              return null
            const complete = (
              result: ProviderCredentialFreshnessOutcome,
              value: GatewayProviderAuthCredential = credential,
            ): CredentialRefreshResult => ({
              record,
              credential: value,
              outcome: result,
            })
            if (credential.type !== "oauth") return complete("unchanged")
            const now = yield* Clock.currentTimeMillis
            if (
              request.reason.kind === "unauthorized" &&
              credential.access !== request.reason.rejectedAccess &&
              !expired(credential, now)
            ) {
              return complete("already_refreshed")
            }
            if (
              request.reason.kind === "expiring" &&
              !expiring(credential, now)
            ) {
              return complete("unchanged")
            }
            if (record.lentBy !== undefined) {
              if (
                request.reason.kind === "expiring" &&
                !expired(credential, now)
              ) {
                yield* input.port.borrowAhead(record)
                return complete("unchanged")
              }
              const borrowed = yield* input.port
                .borrow({
                  record,
                  rejectedAccess:
                    request.reason.kind === "unauthorized"
                      ? request.reason.rejectedAccess
                      : null,
                })
                .pipe(
                  Effect.map(Option.some),
                  Effect.catchTag("ProviderCredentialFreshnessError", (error) =>
                    request.reason.kind === "expiring" &&
                    !expired(credential, now)
                      ? Effect.succeed(Option.none<ProviderOAuthCredential>())
                      : Effect.fail(error),
                  ),
                )
              if (Option.isNone(borrowed)) return complete("unchanged")
              yield* input.port.store({
                record,
                credential: borrowed.value,
                refreshedAt: now,
              })
              return complete(
                borrowed.value.access === credential.access
                  ? "unchanged"
                  : "refreshed",
                borrowed.value,
              )
            }
            const importSource = record.importSource
            const refreshesWithToken =
              record.reconnectRequired !== true && refreshable(credential)
            if (importSource === undefined && !refreshesWithToken) {
              if (
                request.reason.kind === "expiring" &&
                !expired(credential, now)
              )
                return complete("unchanged")
              return yield* Effect.fail(reauthorize(request.providerId))
            }
            const stillValid =
              request.reason.kind === "expiring" && !expired(credential, now)
            const refreshed = input.port.refresh({
              personId: request.personId,
              providerId: request.providerId,
              credential,
            })
            const renewed =
              importSource === undefined
                ? refreshed
                : input.port.reread({ record, importSource }).pipe(
                    Effect.flatMap((candidate) =>
                      Option.isSome(candidate) &&
                      !sameImportedAccount(credential, candidate.value)
                        ? Effect.fail(
                            new ProviderCredentialFreshnessError({
                              code: "reconnect_needed",
                              providerId: request.providerId,
                              connectionId: record.connectionId,
                              message: `The ${request.providerId} sign-in in ${importSource} now belongs to another account; reconnect this account to continue.`,
                            }),
                          )
                        : Effect.succeed(candidate),
                    ),
                    Effect.map(
                      Option.filter(
                        (candidate) =>
                          candidate.access !== credential.access &&
                          !expired(candidate, now),
                      ),
                    ),
                    Effect.flatMap((candidate) =>
                      Option.isSome(candidate) || !refreshesWithToken
                        ? Effect.succeed(candidate)
                        : refreshed,
                    ),
                  )
            const renewAndStore = Effect.gen(function* () {
              const renewal = yield* renewed.pipe(
                Effect.tapError((error) =>
                  error.code === "reauthorize_required"
                    ? input.port.requireReconnect(record)
                    : Effect.void,
                ),
                Effect.catchTag("ProviderCredentialFreshnessError", (error) =>
                  stillValid &&
                  (error.code === "refresh_failed" ||
                    error.code === "reauthorize_required" ||
                    error.code === "reconnect_needed" ||
                    error.code === "credential_unavailable")
                    ? Effect.succeed(Option.none<ProviderOAuthCredential>())
                    : Effect.fail(error),
                ),
              )
              if (Option.isNone(renewal)) {
                if (stillValid) return complete("unchanged")
                return yield* Effect.fail(reauthorize(request.providerId))
              }
              yield* input.port.store({
                record,
                credential: renewal.value,
                refreshedAt: now,
              })
              return complete("refreshed", renewal.value)
            })
            return yield* renewAndStore
          }),
        ).pipe(
          Effect.catchTag("ProviderCredentialFreshnessError", (error) =>
            Effect.gen(function* () {
              const current = yield* readOAuth(request)
              if (
                credentialRefreshKey(current.record) !== key ||
                !equivalentCredential(snapshot.credential, current.credential)
              )
                return null
              return yield* Effect.fail(error)
            }),
          ),
        )
        if (result === null) {
          if (outcome === "unchanged") outcome = "already_refreshed"
          continue
        }
        if (result.outcome === "refreshed" || outcome === "unchanged")
          outcome = result.outcome
        const current = yield* readOAuth(request)
        const now = yield* Clock.currentTimeMillis
        const needsUnauthorizedRefresh =
          request.reason.kind === "unauthorized" &&
          result.outcome === "unchanged" &&
          current.credential.type === "oauth" &&
          current.credential.access === request.reason.rejectedAccess
        if (
          current.record.connectionId === result.record.connectionId &&
          current.record.accountId === result.record.accountId &&
          equivalentCredential(current.credential, result.credential) &&
          !needsUnauthorizedRefresh &&
          (current.credential.type !== "oauth" ||
            !expired(current.credential, now))
        )
          return outcome
        if (outcome === "unchanged" && !needsUnauthorizedRefresh)
          outcome = "already_refreshed"
      }
      return yield* freshnessError(
        "credential_unavailable",
        request.providerId,
        `The ${request.providerId} credential kept changing during refresh.`,
      )
    })

  return {
    ensureFresh: (request) =>
      refresh({ ...request, reason: { kind: "expiring" } }),
    refreshAfterUnauthorized: (request) =>
      refresh({
        personId: request.personId,
        providerId: request.providerId,
        ...(request.connectionId === undefined
          ? {}
          : { connectionId: request.connectionId }),
        reason: {
          kind: "unauthorized",
          rejectedAccess: request.rejectedAccess,
        },
      }),
  }
}

const providerCredentialRefreshPort = Effect.gen(function* () {
  const borrowingAhead = new Set<string>()
  const users = yield* OuterUsersRepository
  const importedLogins = yield* ImportedLoginSources
  const distribution = yield* ProductDistributionService
  const crypto = yield* Crypto.Crypto
  const fileSystem = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const streamingHash = yield* StreamingHash
  const lendServices =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof borrowLentAccess>>
    >()
  const adapterServices = Layer.mergeAll(
    Layer.succeed(ProductDistributionService, distribution),
    Layer.succeed(Crypto.Crypto, crypto),
    Layer.succeed(FileSystem.FileSystem, fileSystem),
    Layer.succeed(Path.Path, path),
    Layer.succeed(StreamingHash, streamingHash),
  )
  const port: ProviderCredentialRefreshPortApi = {
    borrow: ({ record, rejectedAccess }) =>
      record.connectionId === undefined || record.lentBy === undefined
        ? Effect.fail(
            freshnessError(
              "credential_unavailable",
              record.providerId,
              `The ${record.providerId} sign-in is not lent to this computer.`,
            ),
          )
        : borrowLentAccess({
            personId: record.personId,
            accountId: record.connectionId,
            version: Number(record.credentialVersion),
            lentBy: record.lentBy,
            rejectedAccess,
          }).pipe(
            Effect.provide(lendServices),
            Effect.mapError((cause) =>
              freshnessError(
                "refresh_failed",
                record.providerId,
                cause.message,
              ),
            ),
          ),
    borrowAhead: (record) =>
      Effect.suspend(() => {
        const key = credentialRefreshKey(record)
        if (borrowingAhead.has(key)) return Effect.void
        borrowingAhead.add(key)
        return port.borrow({ record, rejectedAccess: null }).pipe(
          Effect.flatMap((credential) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((refreshedAt) =>
                port.store({ record, credential, refreshedAt }),
              ),
            ),
          ),
          Effect.ignore,
          Effect.ensuring(Effect.sync(() => borrowingAhead.delete(key))),
          Effect.forkDetach,
          Effect.asVoid,
        )
      }),
    read: ({ personId, providerId, connectionId }) =>
      users
        .listProviderAuthCredentials({
          personId,
          providerIds: new Set([providerId]),
          ...(connectionId === undefined
            ? {}
            : { pinned: { providerId, connectionId } }),
        })
        .pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.map(
            (records) =>
              records.find((record) => record.providerId === providerId) ??
              null,
          ),
          Effect.mapError((cause) =>
            freshnessError(
              "credential_unavailable",
              providerId,
              cause instanceof ProviderAuthCredentialSecretRefError
                ? cause.reason
                : `The ${providerId} credential could not be read.`,
            ),
          ),
        ),
    refresh: ({ personId, providerId, credential }) =>
      Effect.gen(function* () {
        const enrollment = distribution.credentialOperationAdapters.find(
          (candidate) =>
            candidate.targetKind === "credentialProviderRegistry" &&
            candidate.subjectProviderIds.includes(providerId) &&
            candidate.operations.includes("oauth.refresh"),
        )
        const current = refreshableCredential(credential)
        if (!enrollment || Option.isNone(current)) return Option.none()
        const adapter = yield* makeEnrolledHostOAuthAdapter({
          pluginId: enrollment.pluginId,
          artifactFingerprint: enrollment.artifactFingerprint,
          targetKind: enrollment.targetKind,
          targetProviderId: enrollment.targetProviderId,
          subjectProviderId: providerId,
          personId,
        })
        const renewed = yield* adapter
          .refresh(oauthCredential(current.value))
          .pipe(
            Effect.map((result) => Option.some(result.credentials)),
            Effect.catchTag("HostOAuthOperationError", (error) =>
              error.receipt.reason === "unsupported_operation"
                ? Effect.succeed(Option.none())
                : Effect.fail(error),
            ),
          )
        return Option.map(renewed, (value) =>
          oauthCredential({
            access: value.access,
            refresh: value.refresh || current.value.refresh,
            expires: value.expires,
            accountId: value.accountId ?? credential.accountId,
            enterpriseUrl: value.enterpriseUrl ?? credential.enterpriseUrl,
          }),
        )
      }).pipe(
        Effect.provide(adapterServices),
        Effect.mapError((cause) =>
          cause instanceof HostOAuthOperationError &&
          cause.receipt.reason === "refresh_refused"
            ? reauthorize(providerId)
            : freshnessError(
                "refresh_failed",
                providerId,
                `The ${providerId} credential refresh did not complete.`,
              ),
        ),
      ),
    reread: ({ record, importSource }) =>
      importedLogins
        .reread({
          personId: record.personId,
          importSource,
          providerId: record.providerId,
          credentialType: "oauth",
        })
        .pipe(
          Effect.map((credential) =>
            credential.type === "oauth"
              ? Option.some(credential)
              : Option.none<ProviderOAuthCredential>(),
          ),
          Effect.catchTag("AccountSourceUnreadableError", (cause) =>
            Effect.fail(
              new ProviderCredentialFreshnessError({
                code: "credential_unavailable",
                providerId: record.providerId,
                connectionId: record.connectionId,
                message: cause.message,
              }),
            ),
          ),
          Effect.catchTag("ImportedLoginSourceMissingError", () =>
            Effect.fail(
              new ProviderCredentialFreshnessError({
                code: "reconnect_needed",
                providerId: record.providerId,
                connectionId: record.connectionId,
                message: `The ${record.providerId} sign-in was imported from ${importSource}, which this computer does not hold; reconnect it to continue.`,
              }),
            ),
          ),
        ),
    requireReconnect: (record) =>
      record.connectionId === undefined
        ? Effect.void
        : users
            .requireProviderAuthReconnect({
              personId: record.personId,
              connectionId: record.connectionId,
              credentialVersionId:
                executionProviderAuthProfile(record).credentialRef
                  ?.credentialVersionId,
            })
            .pipe(Effect.asVoid),
    store: ({ record, credential }) =>
      users
        .keepRefreshedProviderCredential({ record, credential })
        .pipe(
          Effect.flatMap((stored) =>
            stored
              ? Effect.void
              : Effect.fail(
                  freshnessError(
                    "credential_unavailable",
                    record.providerId,
                    `The ${record.providerId} account changed during refresh.`,
                  ),
                ),
          ),
        ),
  }
  return port
})

export const providerCredentialFreshnessLayer = Layer.effect(
  ProviderCredentialFreshness,
  providerCredentialRefreshPort.pipe(
    Effect.map((port) =>
      ProviderCredentialFreshness.of(makeProviderCredentialFreshness({ port })),
    ),
  ),
)
