import { Context, Data, Effect, Layer } from "effect"
import type {
  ExecutionCredentialRef,
  ExecutionCredentialScope,
} from "@outer/gate/contracts/execution-credentials"
import { executionProviderAuthProfile } from "#outer/credentials/provider-auth-projection"
import type { GatewayProviderAuthCredential } from "#outer/gateway/http/types"
import type { ProviderAuthPinnedConnection } from "#outer/users/provider-auth-repository"
import { OuterUsersRepository } from "#outer/users/repository"
import {
  isRemoteRoomCredentialRef,
  remoteRoomPlaceholderCredential,
} from "#outer/spaces/shared-rooms/room-member-bridge"
import * as Crypto from "@outer/utils/crypto"

export class HostCredentialAuthorityError extends Data.TaggedError(
  "HostCredentialAuthorityError",
)<{
  readonly code:
    | "credential_missing"
    | "credential_version_mismatch"
    | "grant_refused"
    | "replay_refused"
  readonly message: string
}> {}

export type SpendExecutionCredentialGrantInput = {
  readonly commandId: string
  readonly idempotencyKey: string
  readonly grantId: string
  readonly personId: string
  readonly spaceId: string
  readonly taskId: string
  readonly attemptId: string
  readonly cellId: string
  readonly credentialRef: ExecutionCredentialRef
  readonly slotId: string
  readonly scope: ExecutionCredentialScope
  readonly issuedAt: string
  readonly expiresAt: string
}

type CredentialGrantUse = <A, E>(input: {
  readonly grants: ReadonlyArray<SpendExecutionCredentialGrantInput>
  readonly pinned?: ProviderAuthPinnedConnection
  readonly use: (
    credentials: ReadonlyArray<GatewayProviderAuthCredential>,
  ) => Effect.Effect<A, E>
}) => Effect.Effect<A, HostCredentialAuthorityError | E>

export type HostCredentialAuthorityApi = {
  readonly withSpentGrants: CredentialGrantUse
  readonly withHeldGrants: CredentialGrantUse
}

export class HostCredentialAuthority extends Context.Service<
  HostCredentialAuthority,
  HostCredentialAuthorityApi
>()("@outer/distro/HostCredentialAuthority") {}

const HELD_GRANT_SWEEP_SIZE = 256

function isCanonicalTimestamp(value: string) {
  const milliseconds = Date.parse(value)
  return (
    !Number.isNaN(milliseconds) &&
    new Date(milliseconds).toISOString() === value
  )
}

function authorityError(
  code: HostCredentialAuthorityError["code"],
  message: string,
) {
  return new HostCredentialAuthorityError({ code, message })
}

export function hostCredentialAuthorityLayer() {
  return Layer.effect(
    HostCredentialAuthority,
    Effect.gen(function* () {
      const users = yield* OuterUsersRepository
      const crypto = yield* Crypto.Crypto
      const providerCredential = (input: {
        readonly personId: string
        readonly providerId: string
        readonly pinned: ProviderAuthPinnedConnection | undefined
      }) =>
        users
          .listProviderAuthCredentials({
            personId: input.personId,
            providerIds: new Set([input.providerId]),
            ...(input.pinned?.providerId === input.providerId
              ? { pinned: input.pinned }
              : {}),
          })
          .pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError(() =>
              authorityError(
                "credential_missing",
                "Host credential material is unavailable.",
              ),
            ),
            Effect.map((records) =>
              records.find(
                (candidate) => candidate.providerId === input.providerId,
              ),
            ),
          )
      const currentCredential = (
        grant: SpendExecutionCredentialGrantInput,
        record: Effect.Success<ReturnType<typeof providerCredential>>,
      ) => {
        if (!record?.credential)
          return Effect.fail(
            authorityError(
              "credential_missing",
              "Host credential material is unavailable.",
            ),
          )
        const current = executionProviderAuthProfile(record).credentialRef
        return current?.credentialRefId ===
          grant.credentialRef.credentialRefId &&
          current.credentialVersionId ===
            grant.credentialRef.credentialVersionId
          ? Effect.succeed(record.credential)
          : Effect.fail(
              authorityError(
                "credential_version_mismatch",
                "Host credential version no longer matches the grant.",
              ),
            )
      }
      const held = new Map<string, number>()
      const currentCredentials = (
        spent: ReadonlyArray<SpendExecutionCredentialGrantInput>,
        pinned: ProviderAuthPinnedConnection | undefined,
      ) => {
        const records = new Map<
          string,
          Effect.Success<ReturnType<typeof providerCredential>>
        >()
        return Effect.forEach(spent, (grant) =>
          Effect.gen(function* () {
            if (isRemoteRoomCredentialRef(grant.credentialRef)) {
              const placeholder = remoteRoomPlaceholderCredential(
                grant.credentialRef,
              )
              if (placeholder === null) {
                return yield* Effect.fail(
                  authorityError(
                    "credential_missing",
                    "The contributor's Outer is offline, so their model account cannot be reached.",
                  ),
                )
              }
              return placeholder
            }
            const key = `${grant.personId}\u0000${grant.credentialRef.providerId}`
            const record = records.has(key)
              ? records.get(key)
              : yield* providerCredential({
                  personId: grant.personId,
                  providerId: grant.credentialRef.providerId,
                  pinned,
                })
            records.set(key, record)
            return yield* currentCredential(grant, record)
          }),
        )
      }
      const hold = (spent: ReadonlyArray<SpendExecutionCredentialGrantInput>) =>
        Effect.sync(() => {
          const now = Date.now()
          if (held.size >= HELD_GRANT_SWEEP_SIZE)
            for (const [grantId, expiresAt] of held)
              if (expiresAt <= now) held.delete(grantId)
          for (const grant of spent)
            held.set(grant.grantId, Date.parse(grant.expiresAt))
        })
      const spend = (
        spent: ReadonlyArray<SpendExecutionCredentialGrantInput>,
      ) =>
        Effect.suspend(() => {
          const now = Date.now()
          for (const grant of spent) {
            if (Date.parse(grant.expiresAt) <= now)
              return Effect.fail(
                authorityError(
                  "grant_refused",
                  "Host credential grant was refused: expired.",
                ),
              )
            if (
              !isCanonicalTimestamp(grant.issuedAt) ||
              !isCanonicalTimestamp(grant.expiresAt) ||
              Date.parse(grant.expiresAt) <= Date.parse(grant.issuedAt)
            )
              return Effect.fail(
                authorityError(
                  "grant_refused",
                  "Host credential grant was refused: invalid_grant.",
                ),
              )
          }
          const spending = new Set<string>()
          for (const grant of spent) {
            if (held.has(grant.grantId) || spending.has(grant.grantId))
              return Effect.fail(
                authorityError(
                  "replay_refused",
                  "A credential grant that was already spent cannot reveal its credential again.",
                ),
              )
            spending.add(grant.grantId)
          }
          return Effect.void
        })
      const stillHeld = (
        spent: ReadonlyArray<SpendExecutionCredentialGrantInput>,
      ) =>
        Effect.suspend(() => {
          const now = Date.now()
          return spent.length > 0 &&
            spent.every((grant) => (held.get(grant.grantId) ?? 0) > now)
            ? Effect.void
            : Effect.fail(
                authorityError(
                  "grant_refused",
                  "A credential grant that was never spent, or has expired, cannot reveal its credential.",
                ),
              )
        })
      return HostCredentialAuthority.of({
        withSpentGrants: (input) =>
          Effect.gen(function* () {
            const credentials = yield* currentCredentials(
              input.grants,
              input.pinned,
            )
            yield* spend(input.grants)
            yield* hold(input.grants)
            return yield* input.use(credentials)
          }),
        withHeldGrants: (input) =>
          Effect.gen(function* () {
            yield* stillHeld(input.grants)
            const credentials = yield* currentCredentials(
              input.grants,
              input.pinned,
            )
            return yield* input.use(credentials)
          }),
      })
    }),
  )
}
