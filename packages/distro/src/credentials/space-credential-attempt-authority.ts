import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  FleetSpaceCredentialAttemptBindingSchema,
  type FleetSpaceCredentialAttemptBinding,
  FLEET_SPACE_CREDENTIAL_ATTEMPT_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-space-credential"
import {
  RuntimeSecretStoreService,
  SecretStoreRefSchema,
} from "@outer/services/secret-store"
import {
  ByteSize,
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Redacted,
  Schema,
} from "effect"
import { HttpClient, HttpClientRequest, HttpIncomingMessage } from "effect/http"
import { FetchHttpClient } from "effect/http"
import { eq } from "drizzle-orm"
import { outerFleetSpaceCredentialAttemptTokens } from "#outer/database/fleet-credential-custody-schema"
import { FleetSpaceCredentialAuthority } from "#outer/fleet/space-credential-authority"
import {
  credentialStage,
  refuseFleetCredential,
} from "#outer/fleet/space-credential-fact-admission"
import {
  GatewayProviderAuthCredentialSchema,
  type GatewayProviderAuthCredential,
} from "#outer/gateway/http/types"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  type RepositoryRouteGrant,
  repositoryRouteUrl,
} from "#outer/egress/repository-route-grant"
import {
  type BoundCellAuthorization,
  classifyRepositoryRequest,
  outboundAuthorization,
  repositoryRouteMatchesOrigin,
} from "#outer/egress/git-http-authentication"
import { responseContainsCredential } from "@outermachines/visor/swap/response-scan"
import {
  HostHttpFetch,
  HostHttpFetchError,
  type HostHttpFetchRequest,
} from "#outer/egress/host-http-fetch"
import * as Crypto from "@outer/utils/crypto"

const ProtectedAttemptTokenSchema = Schema.Struct({
  bindingDigest: Schema.String,
  token: Schema.NonEmptyString,
  providerCredential: Schema.NullOr(GatewayProviderAuthCredentialSchema),
})
export class SpaceCredentialProviderError extends Data.TaggedError(
  "SpaceCredentialProviderError",
)<{ readonly message: string }> {}

type SpaceCredentialProviderDerivation = {
  readonly providerId: string
  readonly derive: (input: {
    readonly binding: FleetSpaceCredentialAttemptBinding
    readonly credential: Redacted.Redacted<GatewayProviderAuthCredential>
  }) => Effect.Effect<
    {
      readonly credential: Redacted.Redacted<GatewayProviderAuthCredential>
      readonly repositoryNarrowed: boolean
      readonly expiresAt: string
    },
    SpaceCredentialProviderError
  >
}
const placeholder = (tokenId: string) => `{{OUTER_CREDENTIAL_SLOT:${tokenId}}}`
const tokenValue = (credential: GatewayProviderAuthCredential) =>
  credential.type === "api_key" ? credential.key : credential.access
const secretValues = (credential: GatewayProviderAuthCredential) =>
  credential.type === "api_key"
    ? [credential.key]
    : [credential.access, ...(credential.refresh ? [credential.refresh] : [])]
const credentialExpired = (
  credential: GatewayProviderAuthCredential,
  now: number,
) =>
  credential.type === "oauth" &&
  credential.expires !== undefined &&
  credential.expires <= now

const makeSpaceCredentialAttemptAuthority = (
  adapters: ReadonlyArray<SpaceCredentialProviderDerivation> = [],
) =>
  Effect.gen(function* () {
    if (
      new Set(adapters.map((adapter) => adapter.providerId)).size !==
      adapters.length
    )
      return yield* refuseFleetCredential()
    const database = yield* SqliteGatewayDatabase
    const custody = yield* FleetSpaceCredentialAuthority
    const secrets = yield* RuntimeSecretStoreService
    const crypto = yield* Crypto.Crypto
    const verifier = yield* FleetEd25519Verifier
    const http = yield* HttpClient.HttpClient
    const turn = yield* makePermitsInTurn(1)
    const bindingDigest = (binding: FleetSpaceCredentialAttemptBinding) =>
      verifier.sha256(new TextEncoder().encode(canonicalJson(binding)))
    const validate = (raw: FleetSpaceCredentialAttemptBinding) =>
      Effect.gen(function* () {
        const binding = yield* Schema.decodeUnknownEffect(
          FleetSpaceCredentialAttemptBindingSchema,
          { onExcessProperty: "error" },
        )(raw)
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const current = yield* custody.current(binding)
        if (
          current.factId !== binding.grantFactId ||
          current.record.credentialVersion !== binding.credentialVersion ||
          current.record.revocationGeneration !==
            binding.revocationGeneration ||
          current.record.subject.kind === "password" ||
          current.record.subject.kind === "secret" ||
          !current.record.subject.repositories.includes(binding.repository) ||
          !current.record.subject.audiences.includes(binding.audience) ||
          binding.issuedAt > at ||
          binding.expiresAt <= at ||
          binding.expiresAt > current.record.expiresAt ||
          Date.parse(binding.expiresAt) - Date.parse(binding.issuedAt) >
            current.record.durability.maximumAttemptLifetimeMillis
        )
          return yield* refuseFleetCredential()
        return { binding, current }
      })
    const load = (
      tokenId: string,
      binding: FleetSpaceCredentialAttemptBinding,
    ) =>
      Effect.gen(function* () {
        yield* validate(binding)
        const row = yield* database.db
          .select()
          .from(outerFleetSpaceCredentialAttemptTokens)
          .where(eq(outerFleetSpaceCredentialAttemptTokens.tokenId, tokenId))
          .get()
        if (
          row === undefined ||
          row.revokedAt !== null ||
          row.bindingJson !== canonicalJson(binding)
        )
          return yield* refuseFleetCredential()
        const saved = yield* secrets.get({
          ref: yield* Schema.decodeUnknownEffect(SecretStoreRefSchema)(
            row.secretRef,
          ),
          readerContext: { principal: "space-credential-attempt-broker" },
        })
        if (saved === null) return yield* refuseFleetCredential()
        const value = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(ProtectedAttemptTokenSchema),
          { onExcessProperty: "error" },
        )(saved.value)
        if (
          value.bindingDigest !== (yield* bindingDigest(binding)) ||
          row.tokenDigest !==
            (yield* verifier.sha256(
              new TextEncoder().encode(canonicalJson(value)),
            ))
        )
          return yield* refuseFleetCredential()
        return { row, value }
      })
    const issue = (raw: FleetSpaceCredentialAttemptBinding) =>
      turn
        .withPermits(1)(
          Effect.gen(function* () {
            const { binding, current } = yield* validate(raw)
            const digest = yield* bindingDigest(binding)
            const tokenId = `space-credential-attempt:${digest.slice(7)}`
            const existing = yield* database.db
              .select()
              .from(outerFleetSpaceCredentialAttemptTokens)
              .where(
                eq(outerFleetSpaceCredentialAttemptTokens.tokenId, tokenId),
              )
              .get()
            if (existing !== undefined) {
              yield* load(tokenId, binding)
              return {
                tokenId,
                placeholder: placeholder(tokenId),
                providerNarrowing: existing.providerNarrowing,
                expiresAt: binding.expiresAt,
              }
            }
            const subject = current.record.subject
            const adapter =
              subject.kind === "password" || subject.kind === "secret"
                ? undefined
                : adapters.find(
                    (candidate) => candidate.providerId === subject.providerId,
                  )
            const derived =
              adapter === undefined
                ? null
                : yield* custody.withCredential({
                    ...binding,
                    use: (credential) =>
                      adapter.derive({ binding, credential }),
                  })
            if (derived !== null && derived.expiresAt < binding.expiresAt)
              return yield* refuseFleetCredential()
            const value = {
              bindingDigest: digest,
              token: yield* crypto.randomUUIDv4,
              providerCredential:
                derived === null ? null : Redacted.value(derived.credential),
            }
            const ref = yield* Schema.decodeUnknownEffect(SecretStoreRefSchema)(
              `space-credential-attempt/${digest.slice(7)}`,
            )
            yield* secrets.set({
              ref,
              value: yield* Schema.encodeEffect(
                Schema.fromJsonString(ProtectedAttemptTokenSchema),
              )(value),
            })
            yield* validate(binding)
            const providerNarrowing = derived?.repositoryNarrowed
              ? "narrowed"
              : "unsupported"
            yield* database.db
              .insert(outerFleetSpaceCredentialAttemptTokens)
              .values({
                tokenId,
                bindingJson: canonicalJson(binding),
                tokenDigest: yield* verifier.sha256(
                  new TextEncoder().encode(canonicalJson(value)),
                ),
                secretRef: ref,
                providerNarrowing,
                revokedAt: null,
              })
              .run()
            return {
              tokenId,
              placeholder: placeholder(tokenId),
              providerNarrowing,
              expiresAt: binding.expiresAt,
            }
          }),
        )
        .pipe(credentialStage("space_credential_attempt_issue"))
    return {
      issue,
      issueForRoute: (grant: RepositoryRouteGrant, audience: string) =>
        Effect.gen(function* () {
          const ref = grant.credential.ref
          if (
            ref.kind !== "space_credential_ref" ||
            ref.spaceId !== grant.spaceId
          )
            return yield* refuseFleetCredential()
          const current = yield* custody.current(ref)
          const issuedAt = Date.parse(grant.issuedAt)
          const binding = yield* Schema.decodeUnknownEffect(
            FleetSpaceCredentialAttemptBindingSchema,
          )({
            schemaVersion: FLEET_SPACE_CREDENTIAL_ATTEMPT_SCHEMA_VERSION,
            owner: ref.owner,
            spaceId: ref.spaceId,
            credentialId: ref.credentialId,
            credentialVersion: ref.credentialVersion,
            revocationGeneration: ref.revocationGeneration,
            grantFactId: ref.grantFactId,
            taskId: grant.taskId,
            attemptId: grant.attemptId,
            egressAttemptId: grant.egressAttemptId,
            cellId: grant.cellId,
            repository: repositoryRouteUrl(grant.repository),
            audience,
            issuedAt: new Date(issuedAt).toISOString(),
            expiresAt: new Date(
              Math.min(
                Date.parse(grant.expiresAt),
                Date.parse(current.record.expiresAt),
                issuedAt +
                  current.record.durability.maximumAttemptLifetimeMillis,
              ),
            ).toISOString(),
          })
          return { ...(yield* issue(binding)), binding }
        }).pipe(credentialStage("space_credential_route_issue")),
      executeBroker: (input: {
        readonly tokenId: string
        readonly binding: FleetSpaceCredentialAttemptBinding
        readonly grant: RepositoryRouteGrant
        readonly authorization: BoundCellAuthorization
        readonly request: Omit<
          HostHttpFetchRequest,
          | "credentialHeaders"
          | "credentialed"
          | "credentialSlotIds"
          | "credentialGrantIds"
        >
      }) =>
        Effect.gen(function* () {
          const { binding, grant, request } = input
          const ref = grant.credential.ref
          const target = yield* Effect.try(() => new URL(request.url))
          const classified = classifyRepositoryRequest({
            repository: grant.repository,
            target: {
              scheme: target.protocol.slice(0, -1),
              hostname: target.hostname,
              port: Number(
                target.port || (target.protocol === "https:" ? 443 : 80),
              ),
            },
            method: request.method,
            pathname: target.pathname,
            searchParams: target.searchParams,
          })
          if (
            ref.kind !== "space_credential_ref" ||
            canonicalJson(ref.owner) !== canonicalJson(binding.owner) ||
            ref.spaceId !== binding.spaceId ||
            grant.spaceId !== binding.spaceId ||
            ref.credentialId !== binding.credentialId ||
            ref.credentialVersion !== binding.credentialVersion ||
            ref.revocationGeneration !== binding.revocationGeneration ||
            ref.grantFactId !== binding.grantFactId ||
            grant.taskId !== binding.taskId ||
            request.taskId !== binding.taskId ||
            grant.attemptId !== binding.attemptId ||
            request.attemptId !== binding.attemptId ||
            grant.egressAttemptId !== binding.egressAttemptId ||
            grant.cellId !== binding.cellId ||
            request.cellId !== binding.cellId ||
            binding.repository !== repositoryRouteUrl(grant.repository) ||
            target.origin !== binding.audience ||
            target.username !== "" ||
            target.password !== "" ||
            target.hash !== "" ||
            !repositoryRouteMatchesOrigin(grant.repository, {
              scheme: target.protocol.slice(0, -1),
              hostname: target.hostname,
              port: Number(
                target.port || (target.protocol === "https:" ? 443 : 80),
              ),
            }) ||
            classified === null ||
            !grant.operations.includes(classified.operation) ||
            !grant.credential.schemes.includes(input.authorization.scheme) ||
            (input.authorization.scheme === "basic" &&
              input.authorization.username !== grant.credential.username)
          )
            return yield* refuseFleetCredential()
          const { value } = yield* load(input.tokenId, binding)
          const hostHttp = yield* HostHttpFetch
          return yield* custody
            .withCredential({
              ...binding,
              use: (root) =>
                Effect.gen(function* () {
                  const credential =
                    value.providerCredential ?? Redacted.value(root)
                  const now = yield* Clock.currentTimeMillis
                  if (credentialExpired(credential, now))
                    return yield* refuseFleetCredential()
                  const secret = tokenValue(credential)
                  if (secret.length === 0) return yield* refuseFleetCredential()
                  const header = yield* Effect.try(() =>
                    outboundAuthorization({
                      bound: input.authorization,
                      secret,
                    }),
                  )
                  yield* load(input.tokenId, binding)
                  const result = yield* hostHttp.fetch({
                    ...request,
                    credentialHeaders: { authorization: header },
                    credentialed: true,
                    credentialSlotIds: [input.tokenId],
                    credentialGrantIds: [input.tokenId],
                    limits: {
                      requestBytes: Math.min(
                        request.limits.requestBytes,
                        grant.limits.requestBytes,
                      ),
                      responseBytes: Math.min(
                        request.limits.responseBytes,
                        grant.limits.responseBytes,
                      ),
                      durationMilliseconds: Math.min(
                        request.limits.durationMilliseconds,
                        grant.limits.durationMilliseconds,
                        Date.parse(binding.expiresAt) - now,
                      ),
                    },
                  })
                  if (
                    responseContainsCredential({
                      body: result.body,
                      headers: result.headers,
                      credentials: [
                        ...secretValues(Redacted.value(root)),
                        ...secretValues(credential),
                        value.token,
                        header,
                      ],
                    })
                  )
                    return yield* Effect.fail(
                      new HostHttpFetchError({
                        code: "authority_failed",
                        message: "Upstream credential reflection was refused.",
                        receiptIds: result.receiptIds,
                      }),
                    )
                  yield* load(input.tokenId, binding).pipe(
                    Effect.mapError(
                      () =>
                        new HostHttpFetchError({
                          code: "authority_failed",
                          message:
                            "Space credential authority changed during the request.",
                          receiptIds: result.receiptIds,
                        }),
                    ),
                  )
                  return result
                }).pipe(Effect.result),
            })
            .pipe(Effect.flatMap(Effect.fromResult))
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof HostHttpFetchError
              ? cause
              : new HostHttpFetchError({
                  code: "authority_failed",
                  message: "Space credential broker authority was refused.",
                  receiptIds: [],
                }),
          ),
        ),
      revoke: (tokenId: string) =>
        Effect.gen(function* () {
          const revokedAt = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          yield* database.db
            .update(outerFleetSpaceCredentialAttemptTokens)
            .set({ revokedAt })
            .where(eq(outerFleetSpaceCredentialAttemptTokens.tokenId, tokenId))
            .run()
          return {
            tokenId,
            revokedAt,
            providerRevocation: "not_observed" as const,
          }
        }).pipe(credentialStage("space_credential_attempt_revoke")),
      execute: (input: {
        readonly tokenId: string
        readonly placeholder: string
        readonly binding: FleetSpaceCredentialAttemptBinding
        readonly url: string
        readonly method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE"
        readonly body?: string
      }) =>
        Effect.scoped(
          Effect.gen(function* () {
            if (input.placeholder !== placeholder(input.tokenId))
              return yield* refuseFleetCredential()
            const { value } = yield* load(input.tokenId, input.binding)
            const target = yield* Effect.try(() => new URL(input.url))
            const repository = yield* Effect.try(
              () => new URL(input.binding.repository),
            )
            if (
              target.origin !== input.binding.audience ||
              repository.origin !== target.origin ||
              target.username !== "" ||
              target.password !== "" ||
              target.hash !== "" ||
              repository.username !== "" ||
              repository.password !== "" ||
              repository.search !== "" ||
              repository.hash !== "" ||
              !["http:", "https:"].includes(target.protocol) ||
              (target.pathname !== repository.pathname &&
                !target.pathname.startsWith(
                  `${repository.pathname.replace(/\/$/u, "")}/`,
                ))
            )
              return yield* refuseFleetCredential()
            const send = (
              ownerCredential: Redacted.Redacted<GatewayProviderAuthCredential>,
            ) =>
              Effect.gen(function* () {
                const credential =
                  value.providerCredential ?? Redacted.value(ownerCredential)
                if (
                  credentialExpired(credential, yield* Clock.currentTimeMillis)
                )
                  return yield* refuseFleetCredential()
                const secret = tokenValue(credential)
                if (
                  secret.length === 0 ||
                  secret.includes("\r") ||
                  secret.includes("\n") ||
                  (input.body?.length ?? 0) > 65536
                )
                  return yield* refuseFleetCredential()
                const rawRequest = HttpClientRequest.make(input.method)(
                  target.toString(),
                  {
                    headers: {
                      authorization: `Bearer ${secret}`,
                      "accept-encoding": "identity",
                    },
                  },
                )
                const request =
                  input.body === undefined
                    ? rawRequest
                    : HttpClientRequest.bodyText(input.body)(rawRequest)
                yield* load(input.tokenId, input.binding)
                const response = yield* http.execute(request).pipe(
                  Effect.provideService(FetchHttpClient.RequestInit, {
                    redirect: "manual",
                    credentials: "omit",
                    cache: "no-store",
                  }),
                )
                const contentLength = response.headers["content-length"]
                if (
                  (response.status >= 300 && response.status < 400) ||
                  (contentLength !== undefined &&
                    Number(contentLength) > 1048576)
                )
                  return yield* refuseFleetCredential()
                const body = yield* response.text.pipe(
                  Effect.provideService(
                    HttpIncomingMessage.MaxBodySize,
                    ByteSize.bytes(1048576),
                  ),
                )
                const forbidden = [
                  ...secretValues(Redacted.value(ownerCredential)),
                  ...secretValues(credential),
                  value.token,
                ].filter((entry) => entry.length !== 0)
                if (
                  new TextEncoder().encode(body).byteLength > 1048576 ||
                  forbidden.some(
                    (entry) =>
                      body.includes(entry) ||
                      Object.values(response.headers).some((header) =>
                        header.includes(entry),
                      ),
                  )
                )
                  return yield* refuseFleetCredential()
                yield* load(input.tokenId, input.binding)
                return {
                  status: response.status,
                  body,
                  providerRevocation:
                    response.status === 401
                      ? ("credential_rejected" as const)
                      : ("not_observed" as const),
                }
              })
            return yield* custody.withCredential({
              ...input.binding,
              use: send,
            })
          }),
        ).pipe(
          Effect.timeout("15 seconds"),
          credentialStage("space_credential_attempt_execute"),
        ),
    }
  })
export class SpaceCredentialAttemptAuthority extends Context.Service<
  SpaceCredentialAttemptAuthority,
  Effect.Success<ReturnType<typeof makeSpaceCredentialAttemptAuthority>>
>()("@outer/distro/SpaceCredentialAttemptAuthority") {}
export const spaceCredentialAttemptAuthorityLayer = Layer.effect(
  SpaceCredentialAttemptAuthority,
  makeSpaceCredentialAttemptAuthority(),
)
