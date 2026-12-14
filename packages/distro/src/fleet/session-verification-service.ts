import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import { ContentObjects } from "#outer/content-objects/content-objects"
import {
  contextMemberAt,
  contextMemberPublicKey,
  FLEET_AUTHORITY_CLOCK_SKEW_MS,
  type ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import type { AttemptApiGrant } from "@outer/gate/contracts/attempt-api-grant"
import { currentAttemptApiGrant } from "#outer/task/invocation/attempt-api-current"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  isRuntimeHeartbeatStale,
  isRuntimeTransitionStale,
} from "#outer/runtime/services/user-runtime-health"
import {
  AppScopeSchema,
  type AppScope,
  type UserRuntimeStateSnapshot,
} from "@outer/gate"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  FLEET_COMPUTER_LOCAL_SESSION_MAXIMUM_LIFETIME_MS,
  FLEET_COMPUTER_LOCAL_SESSION_PAYLOAD_SCHEMA_VERSION,
  MANAGED_WORKLOAD_CREDENTIAL_MAXIMUM_LIFETIME_MS,
  MANAGED_WORKLOAD_CREDENTIAL_PAYLOAD_SCHEMA_VERSION,
  MANAGED_WORKLOAD_SESSION_MAXIMUM_LIFETIME_MS,
  MANAGED_WORKLOAD_SESSION_PAYLOAD_SCHEMA_VERSION,
  SIGNED_FLEET_COMPUTER_LOCAL_SESSION_SCHEMA_VERSION,
  SIGNED_MANAGED_WORKLOAD_CREDENTIAL_SCHEMA_VERSION,
  SIGNED_MANAGED_WORKLOAD_SESSION_SCHEMA_VERSION,
  decodeFleetComputerLocalSessionPayload,
  decodeManagedWorkloadCredentialPayload,
  decodeManagedWorkloadSessionPayload,
  decodeSignedFleetAppGrant,
  decodeSignedFleetDeviceRequestProof,
  decodeSignedFleetComputerLocalSession,
  decodeSignedManagedWorkloadCredential,
  decodeSignedManagedWorkloadSession,
  fleetAuthorityPayloadDigest,
  fleetComputerLocalSessionSigningBytes,
  fleetReachesSpace,
  managedWorkloadCredentialSigningBytes,
  managedWorkloadSessionSigningBytes,
  verifyFleetDeviceRequest,
  verifyManagedWorkloadCredential,
  FleetAuthorityVerificationErrorCodeSchema,
  type FleetAuthorityVerificationErrorCode,
  type SignedFleetAppGrant,
  type SignedFleetComputerLocalSession,
  type SignedManagedWorkloadCredential,
  type SignedManagedWorkloadSession,
} from "@outer/gate/contracts/fleet-authority"
import {
  FleetEd25519Verifier,
  type FleetFactFrontier,
} from "@outer/gate/contracts/fleet-fact"
import { TargetShareSpaceRefSchema } from "@outer/gate/contracts/target-share"
import {
  FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  FLEET_ROSTER_CLOCK_SKEW_MS,
  decodeFleetCertifiedComputerAuthorIdentity,
  findFleetAuthorityRevocation,
  fleetCertifiedComputerAuthorCertificateDigest,
  fleetCertifiedComputerAuthorCertificateSigningBytes,
  fleetCertifiedComputerAuthorSigningKeyFingerprint,
  fleetRevocationStateIsFresh,
  type FleetCertifiedComputerAuthorCertificateDeclaration,
  type FleetCertifiedComputerAuthorIdentity,
  type SignedFleetRoster,
} from "@outer/gate/contracts/fleet-roster"
import { RuntimeSecretStoreService } from "@outer/services/secret-store"
import {
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
} from "effect"
import { OuterAppsRepository } from "#outer/apps/repository"
import { OuterUsersRepository } from "#outer/users/repository"
import { OuterUserRuntimeRepository } from "#outer/runtime/user-runtime-repository"
import {
  FleetLocalSessionRepository,
  type FleetLocalSessionRecord,
  type FleetLocalSessionTransportClass,
} from "#outer/fleet/local-session-repository"
import { FleetRosterRepository } from "#outer/fleet/roster-repository"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"

type TargetShareSpaceRef = Schema.Schema.Type<typeof TargetShareSpaceRefSchema>

const LOCAL_AUTHOR_WINDOW_MS = 86_400_000
const LOCAL_AUTHOR_LIFETIME_MS = 2 * LOCAL_AUTHOR_WINDOW_MS
const LOCAL_AUTHOR_GENERATION = 1

type LocalComputerAuthor = {
  readonly identity: FleetCertifiedComputerAuthorIdentity
}

type HeldLocalAuthor = {
  readonly keyId: string
  readonly issuedAtMs: number
  readonly identity: FleetCertifiedComputerAuthorIdentity
  readonly canonical: string
}

export type FleetSessionRefusal = {
  readonly kind: "refused"
  readonly error: {
    readonly code: FleetAuthorityVerificationErrorCode
    readonly retryable: boolean
  }
}

type FleetSessionExchangeSuccess = {
  readonly kind: "authorized"
  readonly token: string
  readonly signedSession:
    | SignedFleetComputerLocalSession
    | SignedManagedWorkloadSession
}

type FleetSessionExchangeResult =
  | FleetSessionExchangeSuccess
  | FleetSessionRefusal

export type FleetSessionAuthorizationResult =
  | {
      readonly kind: "authorized"
      readonly principalKind: "fleet_device" | "managed_workload"
      readonly personId: string
      readonly appId: string
      readonly appConnectionId: string
      readonly scopes: ReadonlyArray<AppScope>
      readonly approvedSpaces: ReadonlyArray<TargetShareSpaceRef>
      readonly everySpace: boolean
      readonly signedSession:
        | SignedFleetComputerLocalSession
        | SignedManagedWorkloadSession
    }
  | FleetSessionRefusal

type FleetRuntimeSocketAuthorizationResult =
  | (Extract<
      FleetSessionAuthorizationResult,
      { readonly kind: "authorized" }
    > & { readonly runtimeInstanceId: string })
  | FleetSessionRefusal

const FleetPrincipalAdmissionRefusalSchema = Schema.Struct({
  kind: Schema.Literal("refused"),
  error: Schema.Struct({
    code: FleetAuthorityVerificationErrorCodeSchema,
    retryable: Schema.Boolean,
  }),
})

export const FLEET_RUNTIME_SOCKET_TICKET_PREFIX = "fleet_runtime_ticket_"
const FLEET_RUNTIME_SOCKET_TICKET_SCHEMA_VERSION =
  "fleet-runtime-socket-ticket.v1" as const
const RuntimeSocketTicketBindingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_RUNTIME_SOCKET_TICKET_SCHEMA_VERSION),
  runtimeInstanceId: Schema.NonEmptyString,
  nonce: Schema.NonEmptyString,
})

type FleetSocketTicketResult =
  | {
      readonly kind: "authorized"
      readonly ticket: string
      readonly expiresAt: string
    }
  | FleetSessionRefusal

type FleetDeviceSessionExchangeInput = {
  readonly grant: GatewayUnknownValue
  readonly proof: GatewayUnknownValue
  readonly method: string
  readonly operation: string
  readonly path: string
  readonly bodyDigest: string
  readonly ingressId: string | null
  readonly idempotencyKey: string | null
  readonly requiredScope: AppScope
  readonly targetSpace: TargetShareSpaceRef | null
  readonly transportClass: FleetLocalSessionTransportClass
  readonly now: string
}

type ManagedWorkloadCredentialIssueInput = {
  readonly apiGrant?: AttemptApiGrant
  readonly lawFrontierDigest: FleetFactFrontier["lawFrontierDigest"]
  readonly appConnectionId: string
  readonly runtimeInstanceId: string
  readonly runtimeGeneration: number
  readonly connectionGeneration: number
  readonly approvedSpaces: ReadonlyArray<TargetShareSpaceRef>
  readonly credentialGeneration?: number
  readonly rotationGeneration?: number
  readonly revocationRevision: number
  readonly now: string
}

type ManagedWorkloadSessionExchangeInput = {
  readonly credential: GatewayUnknownValue
  readonly requiredScope: AppScope
  readonly targetSpace: TargetShareSpaceRef | null
  readonly transportClass: FleetLocalSessionTransportClass
  readonly now: string
}

type FleetSessionVerificationServiceApi = {
  readonly authorizeManagedWorkload: (
    input: ManagedWorkloadSessionExchangeInput,
  ) => Effect.Effect<
    | {
        readonly kind: "authorized"
        readonly credential: SignedManagedWorkloadCredential
        readonly personId: string
      }
    | FleetSessionRefusal,
    GatewayUnknownValue
  >
  readonly issueManagedWorkloadCredential: (
    input: ManagedWorkloadCredentialIssueInput,
  ) => Effect.Effect<
    {
      readonly credential: SignedManagedWorkloadCredential
      readonly secretRef: string
    },
    GatewayUnknownValue
  >
  readonly exchangeDevice: (
    input: FleetDeviceSessionExchangeInput,
  ) => Effect.Effect<FleetSessionExchangeResult, GatewayUnknownValue>
  readonly exchangeManagedWorkload: (
    input: ManagedWorkloadSessionExchangeInput,
  ) => Effect.Effect<FleetSessionExchangeResult, GatewayUnknownValue>
  readonly authorizeSession: (input: {
    readonly token: string
    readonly transportClass: FleetLocalSessionTransportClass
    readonly requiredScope: AppScope | null
    readonly targetSpace: TargetShareSpaceRef | null
    readonly now: string
  }) => Effect.Effect<FleetSessionAuthorizationResult, GatewayUnknownValue>
  readonly authorizeSocketSession: (input: {
    readonly sessionId: string
    readonly tokenDigest: string
    readonly requiredScope: AppScope | null
    readonly targetSpace: TargetShareSpaceRef | null
    readonly now: string
  }) => Effect.Effect<FleetSessionAuthorizationResult, GatewayUnknownValue>
  readonly issueSocketTicket: (input: {
    readonly sessionToken: string
    readonly requiredScope: AppScope
    readonly targetSpace: TargetShareSpaceRef | null
    readonly now: string
  }) => Effect.Effect<FleetSocketTicketResult, GatewayUnknownValue>
  readonly consumeSocketTicket: (input: {
    readonly ticket: string
    readonly requiredScope: AppScope | null
    readonly targetSpace: TargetShareSpaceRef | null
    readonly now: string
  }) => Effect.Effect<FleetSessionAuthorizationResult, GatewayUnknownValue>
  readonly issueRuntimeSocketTicket: (input: {
    readonly sessionToken: string
    readonly runtimeInstanceId: string
    readonly now: string
  }) => Effect.Effect<FleetSocketTicketResult, GatewayUnknownValue>
  readonly consumeRuntimeSocketTicket: (input: {
    readonly ticket: string
    readonly now: string
  }) => Effect.Effect<
    FleetRuntimeSocketAuthorizationResult,
    GatewayUnknownValue
  >
  readonly disposeConnection: (input: {
    readonly appConnectionId: string
    readonly now: string
  }) => Effect.Effect<number, GatewayUnknownValue>
  readonly disposeManagedWorkloadCredential: (input: {
    readonly credential: SignedManagedWorkloadCredential
    readonly now: string
  }) => Effect.Effect<boolean, GatewayUnknownValue>
  readonly shutdown: (now: string) => Effect.Effect<number, GatewayUnknownValue>
}

export class FleetSessionVerificationService extends EffectContext.Service<
  FleetSessionVerificationService,
  FleetSessionVerificationServiceApi
>()("@outer/distro/FleetSessionVerificationService") {}

export class FleetSessionRuntimeState extends EffectContext.Service<
  FleetSessionRuntimeState,
  {
    readonly current: (
      personId: string,
    ) => Effect.Effect<UserRuntimeStateSnapshot | null>
  }
>()("@outer/distro/FleetSessionRuntimeState") {}

export const fleetSessionRuntimeStateLayer = Layer.effect(
  FleetSessionRuntimeState,
  Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const runtimes = yield* OuterUserRuntimeRepository
    return FleetSessionRuntimeState.of({
      current: (personId) =>
        Effect.gen(function* () {
          const user = yield* users.loginOfPerson(personId)
          if (user?.status !== "active") return null
          const record = yield* runtimes.getUserRuntime(personId)
          if (!record) return null
          const now = yield* Clock.currentTimeMillis
          return isRuntimeHeartbeatStale(record, now) ||
            isRuntimeTransitionStale(record, now)
            ? null
            : record
        }),
    })
  }),
)

function refusal(
  code: FleetAuthorityVerificationErrorCode,
  retryable = false,
): FleetSessionRefusal {
  return { kind: "refused", error: { code, retryable } }
}

function tokenDigest(token: string) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) => crypto.sha256(new TextEncoder().encode(token))),
  )
}

function canonicalScopes(scopes: ReadonlyArray<string>) {
  return Effect.forEach([...new Set(scopes)].sort(), (scope) =>
    Schema.decodeUnknownEffect(AppScopeSchema)(scope),
  )
}

export class FleetSessionVerificationServiceError extends Data.TaggedError(
  "FleetSessionVerificationServiceError",
)<{
  readonly code:
    | "connection_unavailable"
    | "credential_custody_invalid"
    | "credential_rotation_invalid"
    | "runtime_unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

function serviceError(
  code: FleetSessionVerificationServiceError["code"],
  message: string,
  cause?: unknown,
) {
  return new FleetSessionVerificationServiceError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function canonicalSpaces(spaces: ReadonlyArray<TargetShareSpaceRef>) {
  return [
    ...new Map(spaces.map((space) => [space.spaceId, space])).values(),
  ].sort((left, right) => compareCanonicalText(left.spaceId, right.spaceId))
}

function rosterIsFresh(roster: SignedFleetRoster, now: string) {
  return (
    Date.parse(roster.payload.expiresAt) >
    Date.parse(now) - FLEET_ROSTER_CLOCK_SKEW_MS
  )
}

function deviceAuthorityRevocation(input: {
  readonly roster: SignedFleetRoster
  readonly grant: SignedFleetAppGrant
  readonly computerId: string
  readonly targetSpace: TargetShareSpaceRef | null
}) {
  const targetSpaceId = input.targetSpace?.spaceId ?? null
  if (
    targetSpaceId !== null &&
    !input.roster.payload.spaces.some(
      ({ spaceId }) => spaceId === targetSpaceId,
    )
  ) {
    return true
  }
  return (
    findFleetAuthorityRevocation({
      records: input.roster.payload.revocations,
      computerId: input.computerId,
      targetSpaceId,
      appId: input.grant.payload.appId,
      deviceId: input.grant.payload.devicePublicKey.deviceId,
      grantId: input.grant.payload.grantId,
      grantGeneration: input.grant.payload.grantGeneration,
    }) !== null
  )
}

function sessionSlotKey(input: {
  readonly computerId: string
  readonly principalKind: "fleet_device" | "managed_workload"
  readonly appConnectionId: string
  readonly subjectId: string
  readonly transportClass: FleetLocalSessionTransportClass
}) {
  return [
    input.computerId,
    input.principalKind,
    input.appConnectionId,
    input.subjectId,
    input.transportClass,
  ].join(":")
}

function runtimeGeneration(snapshot: {
  readonly restartCount?: number
}): number {
  return Math.max(1, Math.trunc(snapshot.restartCount ?? 0) + 1)
}

function sessionTimeStatus(input: {
  readonly issuedAt: string
  readonly expiresAt: string
  readonly now: string
}) {
  const issuedAt = Date.parse(input.issuedAt)
  const expiresAt = Date.parse(input.expiresAt)
  const now = Date.parse(input.now)
  if (![issuedAt, expiresAt, now].every(Number.isFinite)) return "invalid"
  if (issuedAt > now + FLEET_AUTHORITY_CLOCK_SKEW_MS) return "not_yet_valid"
  if (expiresAt <= now - FLEET_AUTHORITY_CLOCK_SKEW_MS) return "expired"
  return "valid"
}

function signedSessionMatchesRecord(record: FleetLocalSessionRecord): boolean {
  const payload = record.signedSession.payload
  return (
    payload.sessionId === record.sessionId &&
    payload.tokenDigest === record.tokenDigest &&
    payload.principalKind === record.principalKind &&
    payload.transportClass === record.transportClass &&
    payload.issuerComputer.computerId === record.issuerComputerId &&
    payload.appId === record.appId &&
    payload.appConnectionId === record.appConnectionId &&
    payload.sessionGeneration === record.sessionGeneration &&
    payload.issuedAt === record.issuedAt &&
    payload.expiresAt === record.expiresAt
  )
}

export const fleetSessionVerificationServiceLayer = Layer.effect(
  FleetSessionVerificationService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const managedAuthorityContext = yield* Effect.context<
      SqliteGatewayDatabase | ContentObjects | Crypto.Crypto
    >()
    const sessions = yield* FleetLocalSessionRepository
    const rosters = yield* FleetRosterRepository
    const apps = yield* OuterAppsRepository
    const runtimes = yield* FleetSessionRuntimeState
    const secrets = yield* RuntimeSecretStoreService
    const keys = yield* ComputerKeyService
    const rosterCrypto = yield* FleetRosterCrypto
    const verifier = yield* FleetEd25519Verifier
    const effectCrypto = yield* Crypto.Crypto
    const withVerifier = <A, E>(
      effect: Effect.Effect<A, E, FleetEd25519Verifier>,
    ): Effect.Effect<A, E> =>
      effect.pipe(Effect.provideService(FleetEd25519Verifier, verifier))
    const managedCredentialSecretRef = (
      appConnectionId: string,
      runtimeInstanceId: string,
    ) =>
      withVerifier(
        fleetAuthorityPayloadDigest(
          new TextEncoder().encode(
            canonicalJson([appConnectionId, runtimeInstanceId]),
          ),
        ),
      ).pipe(Effect.map((digest) => `fleet-managed-workload/${digest}`))
    const localComputer = yield* LocalComputerIdentity
    const computer = yield* localComputer.current()
    const bootId = `fleet-session-boot:${yield* effectCrypto.randomUUIDv4}`
    const signWithComputerKey = (payload: Uint8Array) =>
      keys.signingKeyPair().pipe(
        Effect.flatMap((pair) =>
          rosterCrypto.signEd25519({
            payload,
            privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
          }),
        ),
      )
    const signPayloadSha256 = (digest: string) =>
      signWithComputerKey(new TextEncoder().encode(digest))
    const localAuthorAt = (
      owner: ContextIdentityRef,
      issuedAtMs: number,
      signingKey: {
        readonly keyId: string
        readonly publicKeyMultibase: string
      },
    ) =>
      Effect.gen(function* () {
        const issuedAt = new Date(issuedAtMs).toISOString()
        const expiresAt = new Date(
          issuedAtMs + LOCAL_AUTHOR_LIFETIME_MS,
        ).toISOString()
        const certificateRef = yield* withVerifier(
          fleetAuthorityPayloadDigest(
            new TextEncoder().encode(
              canonicalJson([
                owner.contextIdentityId,
                computer.computerId,
                signingKey.keyId,
              ]),
            ),
          ),
        )
        const declaration = {
          schemaVersion:
            FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
          author: {
            owner,
            principalId: `fleet-computer-author:${computer.computerId}`,
            computer: { computerId: computer.computerId },
            certificateRef: `fleet-computer-author:${certificateRef.slice(7)}`,
          },
          signingKey: {
            keyId: signingKey.keyId,
            algorithm: "Ed25519",
            publicKeyMultibase: signingKey.publicKeyMultibase,
            epoch: LOCAL_AUTHOR_GENERATION,
            validFrom: issuedAt,
            validUntil: expiresAt,
            status: "active",
          },
          signingKeyFingerprint: yield* withVerifier(
            fleetCertifiedComputerAuthorSigningKeyFingerprint(
              signingKey.publicKeyMultibase,
            ),
          ),
          generation: LOCAL_AUTHOR_GENERATION,
          issuedAt,
          expiresAt,
          revocationRevision: 0,
          revokedAt: null,
          certifyingKeyId: signingKey.keyId,
        } as const satisfies FleetCertifiedComputerAuthorCertificateDeclaration
        const certificateDigest = yield* withVerifier(
          fleetCertifiedComputerAuthorCertificateDigest(declaration),
        )
        const identity = yield* decodeFleetCertifiedComputerAuthorIdentity({
          ...declaration,
          author: { ...declaration.author, certificateDigest },
          certifierSignature: {
            algorithm: "Ed25519",
            keyId: signingKey.keyId,
            signedPayloadSha256: certificateDigest,
            signatureMultibase: yield* signWithComputerKey(
              fleetCertifiedComputerAuthorCertificateSigningBytes(declaration),
            ),
          },
        })
        return { identity } satisfies LocalComputerAuthor
      })
    const heldLocalAuthors = new Map<string, HeldLocalAuthor>()
    const localAuthorHeld = (
      owner: ContextIdentityRef,
      issuedAtMs: number,
      keep: (canonical: string) => boolean,
    ) =>
      Effect.gen(function* () {
        const { computerKey } = yield* keys.current()
        const key = canonicalJson([
          owner.contextIdentityId,
          issuedAtMs,
          computerKey.keyId,
        ])
        const held = heldLocalAuthors.get(key)
        if (held) return held
        const made = yield* localAuthorAt(owner, issuedAtMs, computerKey)
        const fresh: HeldLocalAuthor = {
          keyId: computerKey.keyId,
          issuedAtMs,
          identity: made.identity,
          canonical: canonicalJson(made.identity),
        }
        if (!keep(fresh.canonical)) return fresh
        const nowMs = yield* Clock.currentTimeMillis
        for (const [heldKey, kept] of heldLocalAuthors) {
          if (
            kept.keyId !== computerKey.keyId ||
            kept.issuedAtMs +
              LOCAL_AUTHOR_LIFETIME_MS +
              FLEET_AUTHORITY_CLOCK_SKEW_MS <=
              nowMs
          ) {
            heldLocalAuthors.delete(heldKey)
          }
        }
        heldLocalAuthors.set(key, fresh)
        return fresh
      })
    const localAuthorFor = (owner: ContextIdentityRef, at: string) =>
      localAuthorHeld(
        owner,
        Math.floor(Date.parse(at) / LOCAL_AUTHOR_WINDOW_MS) *
          LOCAL_AUTHOR_WINDOW_MS,
        () => true,
      ).pipe(
        Effect.map(
          (held) => ({ identity: held.identity }) satisfies LocalComputerAuthor,
        ),
      )
    const vouchedLocalAuthor = (
      identity: FleetCertifiedComputerAuthorIdentity,
    ) => {
      const owner = identity.author.owner
      if (
        owner.kind !== "context_identity" ||
        identity.author.computer.computerId !== computer.computerId
      ) {
        return Effect.succeed(false)
      }
      const offered = canonicalJson(identity)
      return localAuthorHeld(
        owner,
        Date.parse(identity.issuedAt),
        (canonical) => canonical === offered,
      ).pipe(
        Effect.map((held) => held.canonical === offered),
        Effect.orElseSucceed(() => false),
      )
    }
    const managedCredentialRefs = new Map<string, Set<string>>()
    const managedCredentialFence = yield* makePermitsInTurn(1)
    const startupAt = new Date().toISOString()
    yield* sessions.disposeOtherBoots({ bootId, disposedAt: startupAt })
    yield* sessions
      .pruneExpired({ now: startupAt, currentBootId: bootId })
      .pipe(Effect.ignore)
    yield* Effect.sleep("5 minutes").pipe(
      Effect.andThen(
        Effect.suspend(() =>
          sessions.pruneExpired({
            now: new Date().toISOString(),
            currentBootId: bootId,
          }),
        ),
      ),
      Effect.ignore,
      Effect.forever,
      Effect.forkScoped,
    )
    yield* secrets.listRefs({ prefix: "fleet-managed-workload/" }).pipe(
      Effect.flatMap((entries) =>
        Effect.forEach(
          entries,
          (entry) => secrets.remove({ ref: entry.ref }).pipe(Effect.ignore),
          { discard: true },
        ),
      ),
      Effect.ignore,
    )

    const attemptConnection = (
      grant: AttemptApiGrant,
      now: string,
      phase: "launch" | "request" = "request",
    ) =>
      currentAttemptApiGrant({ grant, now, phase }).pipe(
        Effect.provide(managedAuthorityContext),
        Effect.map(() => ({
          id: `attempt-api:${grant.attemptId}`,
          personId: grant.principal.contextIdentityId,
          appId: "gateway-attempt-api",
          status: "active" as const,
          credentialAuthorityGeneration: grant.place.generation,
          scopes: Schema.decodeUnknownSync(Schema.Array(AppScopeSchema))([
            "task.observe",
          ]),
        })),
      )
    const attemptRuntime = (grant: AttemptApiGrant) => ({
      lifecycleState: "ready" as const,
      ready: true,
      runtimeInstanceId: grant.place.placeId,
      restartCount: grant.place.generation - 1,
    })

    const managedAuthorityRefusal = (
      credential: SignedManagedWorkloadCredential,
      now: string,
    ) =>
      Effect.gen(function* () {
        const payload = credential.payload
        const owner = payload.certifiedAuthorFence.certifiedAuthor.author.owner
        if (owner.kind !== "context_identity") return refusal("wrong_context")
        const cached = yield* rosters.get(owner)
        if (!cached || !rosterIsFresh(cached.roster, now))
          return refusal("runtime_unavailable", true)
        const roster = cached.roster.payload
        if (roster.context.contextIdentityId !== owner.contextIdentityId)
          return refusal("wrong_context")
        if (!fleetRevocationStateIsFresh({ issuedAt: roster.issuedAt, now }))
          return refusal("revocation_state_stale", true)
        if (roster.revocationRevision < payload.revocationRevision)
          return refusal("runtime_unavailable", true)
        if (
          roster.membershipFrontier.lawFrontierDigest !==
            payload.certifiedAuthorFence.lawFrontierDigest ||
          !roster.computers.some(
            ({ computer: member }) => member.computerId === computer.computerId,
          ) ||
          payload.approvedSpaces.some(
            ({ spaceId }) =>
              !roster.spaces.some((space) => space.spaceId === spaceId),
          ) ||
          roster.revocations.some(({ subject }) => {
            switch (subject.kind) {
              case "computer":
                return subject.computerId === computer.computerId
              case "space":
                return payload.approvedSpaces.some(
                  ({ spaceId }) => subject.spaceId === spaceId,
                )
              case "device":
              case "grant":
                return false
            }
            return subject satisfies never
          })
        )
          return refusal("revoked")
        return null
      })

    const signFleetSession = (input: {
      readonly payload: Parameters<
        typeof fleetComputerLocalSessionSigningBytes
      >[0]
      readonly author: LocalComputerAuthor
    }) =>
      Effect.gen(function* () {
        const bytes = fleetComputerLocalSessionSigningBytes(input.payload)
        const digest = yield* withVerifier(fleetAuthorityPayloadDigest(bytes))
        return decodeSignedFleetComputerLocalSession({
          schemaVersion: SIGNED_FLEET_COMPUTER_LOCAL_SESSION_SCHEMA_VERSION,
          payload: input.payload,
          payloadDigest: digest,
          signature: {
            algorithm: "Ed25519",
            keyId: input.author.identity.signingKey.keyId,
            signedPayloadSha256: digest,
            signatureMultibase: yield* signPayloadSha256(digest),
          },
        })
      })

    const signManagedSession = (input: {
      readonly payload: Parameters<typeof managedWorkloadSessionSigningBytes>[0]
      readonly author: LocalComputerAuthor
    }) =>
      Effect.gen(function* () {
        const bytes = managedWorkloadSessionSigningBytes(input.payload)
        const digest = yield* withVerifier(fleetAuthorityPayloadDigest(bytes))
        return decodeSignedManagedWorkloadSession({
          schemaVersion: SIGNED_MANAGED_WORKLOAD_SESSION_SCHEMA_VERSION,
          payload: input.payload,
          payloadDigest: digest,
          signature: {
            algorithm: "Ed25519",
            keyId: input.author.identity.signingKey.keyId,
            signedPayloadSha256: digest,
            signatureMultibase: yield* signPayloadSha256(digest),
          },
        })
      })

    const persistSession = (input: {
      readonly token: string
      readonly slotKey: string
      readonly sourceGeneration: number
      readonly sessionGeneration: number
      readonly signedSession:
        | SignedFleetComputerLocalSession
        | SignedManagedWorkloadSession
      readonly now: string
    }) =>
      Effect.gen(function* () {
        const payload = input.signedSession.payload
        const digest = yield* withVerifier(tokenDigest(input.token))
        return yield* sessions.storeReservedSession({
          sessionId: payload.sessionId,
          slotKey: input.slotKey,
          tokenDigest: digest,
          principalKind: payload.principalKind,
          transportClass: payload.transportClass,
          issuerComputerId: payload.issuerComputer.computerId,
          appId: payload.appId,
          appConnectionId: payload.appConnectionId,
          sourceGeneration: input.sourceGeneration,
          sessionGeneration: input.sessionGeneration,
          signedSession: input.signedSession,
          bootId,
          status: "active",
          issuedAt: payload.issuedAt,
          expiresAt: payload.expiresAt,
          updatedAt: input.now,
          disposedAt: null,
        })
      })

    const connectionRevokedHere = (appConnectionId: string) =>
      apps
        .getConnectionForGateway(appConnectionId)
        .pipe(
          Effect.map(
            (connection) =>
              connection !== null && connection.status !== "active",
          ),
        )

    const authorizeRecord = (
      record: FleetLocalSessionRecord,
      input: {
        readonly transportClass: FleetLocalSessionTransportClass
        readonly requiredScope: AppScope | null
        readonly targetSpace: TargetShareSpaceRef | null
        readonly now: string
      },
    ): Effect.Effect<FleetSessionAuthorizationResult, GatewayUnknownValue> =>
      Effect.gen(function* () {
        if (record.status !== "active" || record.bootId !== bootId) {
          return refusal("session_unavailable")
        }
        if (
          record.issuerComputerId !== computer.computerId ||
          record.signedSession.payload.issuerComputer.computerId !==
            computer.computerId
        ) {
          return refusal("wrong_computer")
        }
        if (
          record.transportClass !== input.transportClass ||
          record.signedSession.payload.transportClass !== input.transportClass
        ) {
          return refusal("transport_denied")
        }
        const time = sessionTimeStatus({
          issuedAt: record.issuedAt,
          expiresAt: record.expiresAt,
          now: input.now,
        })
        if (time !== "valid") {
          if (time === "expired") {
            yield* sessions.disposeSession({
              sessionId: record.sessionId,
              disposedAt: input.now,
            })
          }
          return refusal(
            time === "not_yet_valid" ? "not_yet_valid" : "expired",
            true,
          )
        }
        if (!signedSessionMatchesRecord(record)) {
          return refusal("schema_invalid")
        }
        const signed = record.signedSession
        const certified = signed.payload.certifiedAuthorFence.certifiedAuthor
        if (!(yield* vouchedLocalAuthor(certified))) {
          return refusal("signature_invalid")
        }
        const bytes =
          signed.payload.principalKind === "fleet_device"
            ? fleetComputerLocalSessionSigningBytes(signed.payload)
            : managedWorkloadSessionSigningBytes(signed.payload)
        const expectedDigest = yield* withVerifier(
          fleetAuthorityPayloadDigest(bytes),
        )
        const signatureValid = yield* verifier.verifyEd25519({
          payload: new TextEncoder().encode(expectedDigest),
          publicKeyMultibase: certified.signingKey.publicKeyMultibase,
          signature: signed.signature.signatureMultibase,
        })
        if (
          signed.payloadDigest !== expectedDigest ||
          signed.signature.signedPayloadSha256 !== expectedDigest ||
          signed.signature.keyId !== certified.signingKey.keyId ||
          signed.payload.issuerComputerKeyId !== certified.signingKey.keyId ||
          !signatureValid
        ) {
          return refusal("signature_invalid")
        }
        if (
          (input.requiredScope !== null &&
            !signed.payload.scopes.includes(input.requiredScope)) ||
          !fleetReachesSpace(signed.payload, input.targetSpace)
        ) {
          return refusal(
            input.requiredScope !== null &&
              !signed.payload.scopes.includes(input.requiredScope)
              ? "scope_denied"
              : "space_denied",
          )
        }
        let personId: string
        if (signed.payload.principalKind === "managed_workload") {
          const authorityRefusal = yield* managedAuthorityRefusal(
            signed.payload.credential,
            input.now,
          )
          if (authorityRefusal) {
            yield* sessions.disposeSession({
              sessionId: record.sessionId,
              disposedAt: input.now,
            })
            return authorityRefusal
          }
          const apiGrant = signed.payload.credential.payload.apiGrant
          const connection = apiGrant
            ? yield* attemptConnection(apiGrant, input.now).pipe(
                Effect.catchTag("AttemptApiAuthorityError", () =>
                  Effect.succeed(null),
                ),
              )
            : yield* apps.getConnectionForGateway(
                signed.payload.appConnectionId,
              )
          const credential = yield* secrets.get({
            ref: yield* managedCredentialSecretRef(
              signed.payload.appConnectionId,
              signed.payload.runtimeInstanceId,
            ),
          })
          if (
            !connection ||
            connection.status !== "active" ||
            connection.appId !== signed.payload.appId ||
            connection.credentialAuthorityGeneration !==
              signed.payload.connectionGeneration ||
            !credential ||
            credential.value !== canonicalJson(signed.payload.credential) ||
            signed.payload.scopes.some(
              (scope) => !connection.scopes.includes(scope),
            )
          ) {
            yield* sessions.disposeSession({
              sessionId: record.sessionId,
              disposedAt: input.now,
            })
            return refusal("revoked")
          }
          personId = connection.personId
          const runtime = apiGrant
            ? attemptRuntime(apiGrant)
            : yield* runtimes.current(connection.personId)
          if (
            !runtime?.ready ||
            runtime.runtimeInstanceId !== signed.payload.runtimeInstanceId ||
            runtimeGeneration(runtime) !== signed.payload.runtimeGeneration
          ) {
            return refusal("runtime_unavailable", true)
          }
        } else {
          personId = signed.payload.context.contextIdentityId
          const cached = yield* rosters.get(signed.payload.context)
          if (!cached || !rosterIsFresh(cached.roster, input.now)) {
            return refusal("runtime_unavailable", true)
          }
          if (
            !fleetRevocationStateIsFresh({
              issuedAt: cached.roster.payload.issuedAt,
              now: input.now,
            })
          ) {
            yield* sessions.disposeSession({
              sessionId: record.sessionId,
              disposedAt: input.now,
            })
            return refusal("revocation_state_stale", true)
          }
          if (
            cached.roster.payload.revocationRevision <
            signed.payload.admissionRevocationRevision
          ) {
            return refusal("runtime_unavailable", true)
          }
          if (
            cached.roster.payload.membershipFrontier.lawFrontierDigest !==
            signed.payload.certifiedAuthorFence.lawFrontierDigest
          ) {
            yield* sessions.disposeSession({
              sessionId: record.sessionId,
              disposedAt: input.now,
            })
            return refusal("revoked")
          }
          const sessionGrant = signed.payload.grant
          if (
            (yield* connectionRevokedHere(signed.payload.appConnectionId)) ||
            !cached.roster.payload.computers.some(
              ({ computer: member }) =>
                member.computerId === computer.computerId,
            ) ||
            deviceAuthorityRevocation({
              roster: cached.roster,
              grant: sessionGrant,
              computerId: computer.computerId,
              targetSpace: input.targetSpace,
            }) ||
            signed.payload.approvedSpaces.some((targetSpace) =>
              deviceAuthorityRevocation({
                roster: cached.roster,
                grant: sessionGrant,
                computerId: computer.computerId,
                targetSpace,
              }),
            )
          ) {
            yield* sessions.disposeSession({
              sessionId: record.sessionId,
              disposedAt: input.now,
            })
            return refusal("revoked")
          }
        }
        return {
          kind: "authorized" as const,
          principalKind: signed.payload.principalKind,
          personId,
          appId: signed.payload.appId,
          appConnectionId: signed.payload.appConnectionId,
          scopes: signed.payload.scopes,
          approvedSpaces: signed.payload.approvedSpaces,
          everySpace: signed.payload.everySpace === true,
          signedSession: signed,
        }
      })

    const removeManagedCredentialRefs = (appConnectionId?: string) =>
      Effect.gen(function* () {
        const entries = appConnectionId
          ? ([
              [appConnectionId, managedCredentialRefs.get(appConnectionId)],
            ] as const)
          : [...managedCredentialRefs.entries()]
        let removed = 0
        for (const [connectionId, refs] of entries) {
          if (!refs) continue
          yield* Effect.forEach(refs, (ref) => secrets.remove({ ref }), {
            concurrency: 4,
            discard: true,
          })
          removed += refs.size
          managedCredentialRefs.delete(connectionId)
        }
        return removed
      })

    const issueSocketTicket = (
      input: Parameters<
        FleetSessionVerificationServiceApi["issueSocketTicket"]
      >[0],
      runtimeInstanceId: string | null,
    ) =>
      Effect.gen(function* () {
        const sessionTokenDigest = yield* withVerifier(
          tokenDigest(input.sessionToken),
        )
        const record = yield* sessions.getByTokenDigest(sessionTokenDigest)
        if (!record) return refusal("session_unavailable")
        const authorized = yield* authorizeRecord(record, {
          transportClass: "socket",
          requiredScope: input.requiredScope,
          targetSpace: input.targetSpace,
          now: input.now,
        })
        if (authorized.kind === "refused") return authorized
        if (runtimeInstanceId) {
          const runtime = yield* runtimes.current(authorized.personId)
          if (
            !runtime?.ready ||
            runtime.runtimeInstanceId !== runtimeInstanceId
          )
            return refusal("session_unavailable")
        }
        const ticketUuid = yield* effectCrypto.randomUUIDv4
        const ticket = runtimeInstanceId
          ? `${FLEET_RUNTIME_SOCKET_TICKET_PREFIX}${Base64Url.encode(new TextEncoder().encode(yield* Schema.encodeEffect(Schema.fromJsonString(RuntimeSocketTicketBindingSchema))({ schemaVersion: FLEET_RUNTIME_SOCKET_TICKET_SCHEMA_VERSION, runtimeInstanceId, nonce: ticketUuid })))}`
          : `fleet_socket_ticket_${ticketUuid.replaceAll("-", "")}`
        const ticketDigest = yield* withVerifier(tokenDigest(ticket))
        const expiresAt = new Date(
          Math.min(
            Date.parse(record.expiresAt),
            Date.parse(input.now) + 60_000,
          ),
        ).toISOString()
        if (
          !(yield* sessions.issueSocketTicket({
            ticketDigest,
            sessionId: record.sessionId,
            issuerComputerId: computer.computerId,
            bootId,
            issuedAt: input.now,
            expiresAt,
          }))
        ) {
          return refusal("concurrent_replacement", true)
        }
        return { kind: "authorized" as const, ticket, expiresAt }
      })
    const consumeSocketTicket = (
      input: Parameters<
        FleetSessionVerificationServiceApi["consumeSocketTicket"]
      >[0],
    ) =>
      Effect.gen(function* () {
        const ticketDigest = yield* withVerifier(tokenDigest(input.ticket))
        const record = yield* sessions.consumeSocketTicket({
          ticketDigest,
          issuerComputerId: computer.computerId,
          bootId,
          consumedAt: input.now,
        })
        return record
          ? yield* authorizeRecord(record, {
              transportClass: "socket",
              requiredScope: input.requiredScope,
              targetSpace: input.targetSpace,
              now: input.now,
            })
          : refusal("session_unavailable")
      })

    const runtimeAuthorization = (
      result: FleetSessionAuthorizationResult,
      runtimeInstanceId: string,
    ) =>
      Effect.gen(function* () {
        if (result.kind === "refused") return result
        const runtime = yield* runtimes.current(result.personId)
        return runtime?.ready && runtime.runtimeInstanceId === runtimeInstanceId
          ? { ...result, runtimeInstanceId }
          : refusal("session_unavailable")
      })

    const authorizeManagedWorkload = (
      input: ManagedWorkloadSessionExchangeInput,
    ) =>
      Effect.gen(function* () {
        const credentialOption = yield* decodeSignedManagedWorkloadCredential(
          input.credential,
        ).pipe(Effect.option)
        if (Option.isNone(credentialOption)) {
          return refusal("schema_invalid")
        }
        const credential = credentialOption.value
        const payload = credential.payload
        if (payload.issuerComputer.computerId !== computer.computerId) {
          return refusal("wrong_computer")
        }
        const stored = yield* secrets.get({
          ref: yield* managedCredentialSecretRef(
            payload.appConnectionId,
            payload.runtimeInstanceId,
          ),
        })
        if (!stored || stored.value !== canonicalJson(credential)) {
          return refusal("revoked")
        }
        const apiGrant = payload.apiGrant
        if (apiGrant && input.transportClass !== "http")
          return refusal("scope_denied")
        const connection = apiGrant
          ? yield* attemptConnection(apiGrant, input.now).pipe(
              Effect.catchTag("AttemptApiAuthorityError", () =>
                Effect.succeed(null),
              ),
            )
          : yield* apps.getConnectionForGateway(payload.appConnectionId)
        if (
          !connection ||
          connection.status !== "active" ||
          connection.appId !== payload.appId ||
          connection.credentialAuthorityGeneration !==
            payload.connectionGeneration
        ) {
          return refusal("revoked")
        }
        const runtime = apiGrant
          ? attemptRuntime(apiGrant)
          : yield* runtimes.current(connection.personId)
        if (
          !runtime?.ready ||
          runtime.runtimeInstanceId !== payload.runtimeInstanceId
        ) {
          return refusal("runtime_unavailable", true)
        }
        const certified = payload.certifiedAuthorFence.certifiedAuthor
        if (!(yield* vouchedLocalAuthor(certified))) {
          return refusal("signature_invalid")
        }
        const verified = yield* withVerifier(
          verifyManagedWorkloadCredential({
            credential,
            trustedIssuerComputerKey: {
              keyId: certified.signingKey.keyId,
              publicKeyMultibase: certified.signingKey.publicKeyMultibase,
            },
            expectedIssuerComputer: { computerId: computer.computerId },
            expectedAppId: connection.appId,
            expectedAppConnectionId: connection.id,
            expectedConnectionGeneration:
              connection.credentialAuthorityGeneration,
            expectedRuntimeInstanceId: runtime.runtimeInstanceId,
            expectedRuntimeGeneration: runtimeGeneration(runtime),
            requiredScope: input.requiredScope,
            targetSpace: input.targetSpace,
            minimumCredentialGeneration: payload.credentialGeneration,
            minimumRotationGeneration: payload.rotationGeneration,
            minimumRevocationRevision: payload.revocationRevision,
            now: input.now,
          }),
        )
        if (verified.kind === "refused") return verified
        const authorityRefusal = yield* managedAuthorityRefusal(
          credential,
          input.now,
        )
        if (authorityRefusal) return authorityRefusal
        return {
          kind: "authorized" as const,
          credential,
          personId: connection.personId,
        }
      })

    const service = FleetSessionVerificationService.of({
      authorizeManagedWorkload,
      issueManagedWorkloadCredential: (input) =>
        Effect.gen(function* () {
          const connection = input.apiGrant
            ? yield* attemptConnection(input.apiGrant, input.now, "launch")
            : yield* apps.getConnectionForGateway(input.appConnectionId)
          if (
            !connection ||
            connection.id !== input.appConnectionId ||
            connection.status !== "active" ||
            connection.credentialAuthorityGeneration !==
              input.connectionGeneration
          ) {
            return yield* Effect.fail(
              serviceError(
                "connection_unavailable",
                "Managed workload connection is unavailable.",
              ),
            )
          }
          const runtime = input.apiGrant
            ? attemptRuntime(input.apiGrant)
            : yield* runtimes.current(connection.personId)
          if (
            !runtime ||
            (runtime.lifecycleState !== "starting" &&
              runtime.lifecycleState !== "refreshing" &&
              runtime.lifecycleState !== "ready") ||
            runtime.runtimeInstanceId !== input.runtimeInstanceId ||
            runtimeGeneration(runtime) !== input.runtimeGeneration
          ) {
            return yield* Effect.fail(
              serviceError(
                "runtime_unavailable",
                "Managed workload runtime generation is unavailable.",
              ),
            )
          }
          const secretRef = yield* managedCredentialSecretRef(
            connection.id,
            input.runtimeInstanceId,
          )
          const existing = yield* secrets.get({ ref: secretRef })
          let previous: SignedManagedWorkloadCredential | null = null
          if (existing) {
            previous = yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(Schema.Unknown),
            )(existing.value).pipe(
              Effect.flatMap(decodeSignedManagedWorkloadCredential),
              Effect.mapError((cause) =>
                serviceError(
                  "credential_custody_invalid",
                  "Managed workload credential custody is invalid.",
                  cause,
                ),
              ),
            )
            if (input.apiGrant) {
              if (
                canonicalJson(previous.payload.apiGrant) !==
                  canonicalJson(input.apiGrant) ||
                previous.payload.expiresAt <= input.now
              )
                return yield* Effect.fail(
                  serviceError(
                    "credential_rotation_invalid",
                    "An Attempt cannot replace its admitted API grant.",
                  ),
                )
              const refs =
                managedCredentialRefs.get(previous.payload.appConnectionId) ??
                new Set<string>()
              refs.add(secretRef)
              managedCredentialRefs.set(previous.payload.appConnectionId, refs)
              return { credential: previous, secretRef }
            }
            if (
              (input.credentialGeneration ??
                previous.payload.credentialGeneration + 1) <
                previous.payload.credentialGeneration ||
              (input.rotationGeneration ??
                previous.payload.rotationGeneration + 1) <=
                previous.payload.rotationGeneration ||
              input.revocationRevision < previous.payload.revocationRevision
            ) {
              return yield* Effect.fail(
                serviceError(
                  "credential_rotation_invalid",
                  "Managed workload credential rotation must advance monotonically.",
                ),
              )
            }
          }
          const managedSlotKeys = (["http", "socket"] as const).map(
            (transportClass) =>
              sessionSlotKey({
                computerId: computer.computerId,
                principalKind: "managed_workload",
                appConnectionId: connection.id,
                subjectId: input.runtimeInstanceId,
                transportClass,
              }),
          )
          const retainedSourceGeneration = yield* sessions.maxSourceGeneration({
            slotKeys: managedSlotKeys,
          })
          const priorCredentialGeneration = Math.max(
            previous?.payload.credentialGeneration ?? 0,
            retainedSourceGeneration,
          )
          if (
            input.credentialGeneration !== undefined &&
            input.credentialGeneration < priorCredentialGeneration
          ) {
            return yield* Effect.fail(
              serviceError(
                "credential_rotation_invalid",
                "Managed workload credential rotation must advance monotonically.",
              ),
            )
          }
          const author = yield* localAuthorFor(
            {
              kind: "context_identity",
              contextIdentityId: connection.personId,
            },
            input.now,
          )
          const expiresAt = new Date(
            Math.min(
              Date.parse(input.now) +
                MANAGED_WORKLOAD_CREDENTIAL_MAXIMUM_LIFETIME_MS,
              input.apiGrant
                ? Date.parse(input.apiGrant.expiresAt)
                : Number.POSITIVE_INFINITY,
              Date.parse(author.identity.expiresAt),
              Date.parse(
                author.identity.signingKey.validUntil ??
                  author.identity.expiresAt,
              ),
            ),
          ).toISOString()
          if (
            previous !== null &&
            author.identity.generation <
              previous.payload.certifiedAuthorFence.certifiedAuthor.generation
          ) {
            return yield* Effect.fail(
              serviceError(
                "credential_rotation_invalid",
                "Managed workload credential rotation must not regress the certified author generation at its declared admitted frontier.",
              ),
            )
          }
          const credentialUuid = yield* effectCrypto.randomUUIDv4
          const payload = yield* decodeManagedWorkloadCredentialPayload({
            schemaVersion: MANAGED_WORKLOAD_CREDENTIAL_PAYLOAD_SCHEMA_VERSION,
            ...(input.apiGrant ? { apiGrant: input.apiGrant } : {}),
            credentialId: `managed-credential:${credentialUuid}`,
            issuerComputer: { computerId: computer.computerId },
            issuerComputerKeyId: author.identity.signingKey.keyId,
            certifiedAuthorFence: {
              lawFrontierDigest: input.lawFrontierDigest,
              certifiedAuthor: author.identity,
            },
            appId: connection.appId,
            appConnectionId: connection.id,
            connectionGeneration: input.connectionGeneration,
            runtimeInstanceId: input.runtimeInstanceId,
            runtimeGeneration: input.runtimeGeneration,
            scopes: yield* canonicalScopes(connection.scopes),
            approvedSpaces: canonicalSpaces(input.approvedSpaces),
            credentialGeneration:
              input.credentialGeneration ?? priorCredentialGeneration + 1,
            rotationGeneration:
              input.rotationGeneration ??
              (previous?.payload.rotationGeneration ?? 0) + 1,
            revocationRevision: input.revocationRevision,
            credentialLocation: {
              kind: "managed_workload_credential",
              storage: "issuer_computer_secret_store",
              portability: "issuer_computer_only",
              issuerComputer: { computerId: computer.computerId },
            },
            issuedAt: input.now,
            expiresAt,
          })
          const bytes = managedWorkloadCredentialSigningBytes(payload)
          const digest = yield* withVerifier(fleetAuthorityPayloadDigest(bytes))
          const credential = yield* decodeSignedManagedWorkloadCredential({
            schemaVersion: SIGNED_MANAGED_WORKLOAD_CREDENTIAL_SCHEMA_VERSION,
            payload,
            payloadDigest: digest,
            signature: {
              algorithm: "Ed25519",
              keyId: author.identity.signingKey.keyId,
              signedPayloadSha256: digest,
              signatureMultibase: yield* signPayloadSha256(digest),
            },
          })
          if (existing) {
            yield* sessions.disposeConnection({
              appConnectionId: connection.id,
              disposedAt: input.now,
            })
          }
          yield* secrets.set({
            ref: secretRef,
            value: canonicalJson(credential),
          })
          const refs = managedCredentialRefs.get(connection.id) ?? new Set()
          refs.add(secretRef)
          managedCredentialRefs.set(connection.id, refs)
          return { credential, secretRef }
        }).pipe(managedCredentialFence.withPermit),
      exchangeDevice: (input) =>
        Effect.gen(function* () {
          const grantOption = yield* decodeSignedFleetAppGrant(
            input.grant,
          ).pipe(Effect.option)
          const proofOption = yield* decodeSignedFleetDeviceRequestProof(
            input.proof,
          ).pipe(Effect.option)
          if (Option.isNone(grantOption) || Option.isNone(proofOption)) {
            return refusal("schema_invalid")
          }
          const grant = grantOption.value
          const proof = proofOption.value
          const cached = yield* rosters.get(grant.payload.context)
          if (!cached) return refusal("runtime_unavailable", true)
          if (!rosterIsFresh(cached.roster, input.now)) {
            return refusal("expired", true)
          }
          if (
            !fleetRevocationStateIsFresh({
              issuedAt: cached.roster.payload.issuedAt,
              now: input.now,
            })
          )
            return refusal("revocation_state_stale", true)
          if (
            grant.payload.revocationRevision >
            cached.roster.payload.revocationRevision
          ) {
            return refusal("runtime_unavailable", true)
          }
          if (
            !cached.roster.payload.computers.some(
              (descriptor) =>
                descriptor.computer.computerId === computer.computerId,
            )
          ) {
            return refusal("wrong_computer")
          }
          if (
            (yield* connectionRevokedHere(grant.payload.appConnectionId)) ||
            deviceAuthorityRevocation({
              roster: cached.roster,
              grant,
              computerId: computer.computerId,
              targetSpace: input.targetSpace,
            })
          ) {
            return refusal("revoked")
          }
          const issuer = yield* withVerifier(
            contextMemberView(cached.roster.payload.context),
          ).pipe(
            Effect.map((view) =>
              contextMemberAt(
                view,
                grant.payload.issuerSigningKeyId,
                grant.payload.issuedAt,
              ),
            ),
            Effect.orElseSucceed(() => undefined),
          )
          if (issuer === undefined || issuer.member.kind !== "computer")
            return refusal("signer_mismatch")
          const verified = yield* withVerifier(
            verifyFleetDeviceRequest({
              grant,
              proof,
              trustedGrantSigningKey: contextMemberPublicKey(issuer),
              expectedContext: grant.payload.context,
              expectedEntryComputer: { computerId: computer.computerId },
              expectedMethod: input.method,
              expectedOperation: input.operation,
              expectedPath: input.path,
              expectedBodyDigest: input.bodyDigest,
              expectedIngressId: input.ingressId,
              expectedIdempotencyKey: input.idempotencyKey,
              requiredScope: input.requiredScope,
              targetSpace: input.targetSpace,
              minimumGrantGeneration: grant.payload.grantGeneration,
              minimumGrantRevocationRevision: grant.payload.revocationRevision,
              nonceAlreadyUsed: false,
              now: input.now,
            }),
          )
          if (verified.kind === "refused") return verified
          const slotKey = sessionSlotKey({
            computerId: computer.computerId,
            principalKind: "fleet_device",
            appConnectionId: grant.payload.appConnectionId,
            subjectId: grant.payload.devicePublicKey.deviceId,
            transportClass: input.transportClass,
          })
          const nonceDigest = yield* withVerifier(
            tokenDigest(proof.payload.nonce),
          )
          const author = yield* localAuthorFor(grant.payload.context, input.now)
          const expiresAt = new Date(
            Math.min(
              Date.parse(grant.payload.expiresAt),
              Date.parse(author.identity.expiresAt),
              Date.parse(
                author.identity.signingKey.validUntil ??
                  author.identity.expiresAt,
              ),
              Date.parse(input.now) +
                FLEET_COMPUTER_LOCAL_SESSION_MAXIMUM_LIFETIME_MS,
            ),
          ).toISOString()
          if (expiresAt <= input.now) return refusal("expired", true)
          return yield* withSqliteTransaction(
            Effect.gen(function* () {
              if (yield* connectionRevokedHere(grant.payload.appConnectionId))
                return yield* Effect.fail(refusal("revoked"))
              const currentRoster = yield* rosters.get(grant.payload.context)
              if (
                !currentRoster ||
                currentRoster.roster.payloadDigest !==
                  cached.roster.payloadDigest ||
                !rosterIsFresh(currentRoster.roster, input.now)
              ) {
                return yield* Effect.fail(refusal("runtime_unavailable", true))
              }
              if (
                !fleetRevocationStateIsFresh({
                  issuedAt: currentRoster.roster.payload.issuedAt,
                  now: input.now,
                })
              )
                return yield* Effect.fail(
                  refusal("revocation_state_stale", true),
                )
              const reservation = yield* sessions.reserveDeviceAdmission({
                nonceDigest,
                contextIdentityId: proof.payload.context.contextIdentityId,
                grantId: proof.payload.grantId,
                grantGeneration: proof.payload.grantGeneration,
                deviceId: proof.payload.deviceId,
                deviceKeyId: proof.payload.deviceKeyId,
                entryComputerId: proof.payload.entryComputer.computerId,
                proofId: proof.payload.proofId,
                proofIssuedAt: proof.payload.issuedAt,
                proofExpiresAt: proof.payload.expiresAt,
                consumedAt: input.now,
                slotKey,
              })
              if (reservation.kind !== "reserved")
                return yield* Effect.fail(refusal(reservation.kind))
              const tokenUuid = yield* effectCrypto.randomUUIDv4
              const token = `fleet_session_${tokenUuid.replaceAll("-", "")}`
              const sessionUuid = yield* effectCrypto.randomUUIDv4
              const sessionTokenDigest = yield* withVerifier(tokenDigest(token))
              const payload = decodeFleetComputerLocalSessionPayload({
                schemaVersion:
                  FLEET_COMPUTER_LOCAL_SESSION_PAYLOAD_SCHEMA_VERSION,
                principalKind: "fleet_device",
                issuerComputer: { computerId: computer.computerId },
                issuerComputerKeyId: author.identity.signingKey.keyId,
                certifiedAuthorFence: {
                  lawFrontierDigest:
                    cached.roster.payload.membershipFrontier.lawFrontierDigest,
                  certifiedAuthor: author.identity,
                },
                transportClass: input.transportClass,
                sessionId: `fleet-session:${sessionUuid}`,
                tokenDigest: sessionTokenDigest,
                scopes: grant.payload.scopes,
                approvedSpaces: (grant.payload.everySpace === true
                  ? cached.roster.payload.spaces
                  : grant.payload.approvedSpaces
                ).filter(
                  (targetSpace) =>
                    !deviceAuthorityRevocation({
                      roster: cached.roster,
                      grant,
                      computerId: computer.computerId,
                      targetSpace,
                    }),
                ),
                ...(grant.payload.everySpace === true
                  ? { everySpace: true }
                  : {}),
                sessionGeneration: reservation.generation,
                issuedAt: input.now,
                expiresAt,
                context: grant.payload.context,
                appId: grant.payload.appId,
                appConnectionId: grant.payload.appConnectionId,
                grantId: grant.payload.grantId,
                grantGeneration: grant.payload.grantGeneration,
                deviceId: grant.payload.devicePublicKey.deviceId,
                deviceKeyId: grant.payload.devicePublicKey.keyId,
                grantPayloadDigest: grant.payloadDigest,
                admissionRevocationRevision:
                  cached.roster.payload.revocationRevision,
                grant,
                credentialLocation: {
                  kind: "computer_local_session",
                  storage: "issuer_computer_memory",
                  portability: "issuer_computer_only",
                  issuerComputer: { computerId: computer.computerId },
                },
              })
              const signedSession = yield* signFleetSession({ payload, author })
              if (
                !(yield* persistSession({
                  token,
                  slotKey,
                  sourceGeneration: grant.payload.grantGeneration,
                  sessionGeneration: reservation.generation,
                  signedSession,
                  now: input.now,
                }))
              ) {
                return yield* Effect.fail(
                  refusal("concurrent_replacement", true),
                )
              }
              return { kind: "authorized" as const, token, signedSession }
            }),
            database,
          ).pipe(
            Effect.catchIf(
              (cause): cause is FleetSessionRefusal =>
                Schema.is(FleetPrincipalAdmissionRefusalSchema)(cause),
              (cause) => Effect.succeed(cause),
            ),
          )
        }),
      exchangeManagedWorkload: (input) =>
        Effect.gen(function* () {
          const authorization = yield* authorizeManagedWorkload(input)
          if (authorization.kind === "refused") return authorization
          const credential = authorization.credential
          const payload = credential.payload
          const expiresAt = new Date(
            Math.min(
              Date.parse(payload.expiresAt),
              Date.parse(input.now) +
                MANAGED_WORKLOAD_SESSION_MAXIMUM_LIFETIME_MS,
            ),
          ).toISOString()
          if (expiresAt <= input.now) return refusal("expired", true)
          const author = {
            identity: payload.certifiedAuthorFence.certifiedAuthor,
          } satisfies LocalComputerAuthor
          if (author.identity.issuedAt > input.now)
            return refusal("not_yet_valid", true)
          const slotKey = sessionSlotKey({
            computerId: computer.computerId,
            principalKind: "managed_workload",
            appConnectionId: payload.appConnectionId,
            subjectId: payload.runtimeInstanceId,
            transportClass: input.transportClass,
          })
          const generation = yield* sessions.reserveManagedAdmission({
            slotKey,
            reservedAt: input.now,
            sourceGeneration: payload.credentialGeneration,
          })
          const tokenUuid = yield* effectCrypto.randomUUIDv4
          const token = `managed_session_${tokenUuid.replaceAll("-", "")}`
          const sessionUuid = yield* effectCrypto.randomUUIDv4
          const sessionTokenDigest = yield* withVerifier(tokenDigest(token))
          const sessionPayload = decodeManagedWorkloadSessionPayload({
            schemaVersion: MANAGED_WORKLOAD_SESSION_PAYLOAD_SCHEMA_VERSION,
            principalKind: "managed_workload",
            issuerComputer: { computerId: computer.computerId },
            issuerComputerKeyId: author.identity.signingKey.keyId,
            certifiedAuthorFence: {
              lawFrontierDigest: payload.certifiedAuthorFence.lawFrontierDigest,
              certifiedAuthor: author.identity,
            },
            transportClass: input.transportClass,
            sessionId: `managed-session:${sessionUuid}`,
            tokenDigest: sessionTokenDigest,
            scopes: payload.scopes,
            approvedSpaces: payload.approvedSpaces,
            sessionGeneration: generation,
            issuedAt: input.now,
            expiresAt,
            appId: payload.appId,
            appConnectionId: payload.appConnectionId,
            connectionGeneration: payload.connectionGeneration,
            runtimeInstanceId: payload.runtimeInstanceId,
            runtimeGeneration: payload.runtimeGeneration,
            credentialId: payload.credentialId,
            credentialGeneration: payload.credentialGeneration,
            credentialPayloadDigest: credential.payloadDigest,
            sourceRotationGeneration: payload.rotationGeneration,
            admissionRevocationRevision: payload.revocationRevision,
            credential,
            credentialLocation: {
              kind: "computer_local_session",
              storage: "issuer_computer_memory",
              portability: "issuer_computer_only",
              issuerComputer: { computerId: computer.computerId },
            },
          })
          const signedSession = yield* signManagedSession({
            payload: sessionPayload,
            author,
          })
          if (
            !(yield* persistSession({
              token,
              slotKey,
              sourceGeneration: payload.credentialGeneration,
              sessionGeneration: generation,
              signedSession,
              now: input.now,
            }))
          ) {
            return refusal("concurrent_replacement", true)
          }
          return { kind: "authorized" as const, token, signedSession }
        }).pipe(managedCredentialFence.withPermit),
      authorizeSession: (input) =>
        Effect.gen(function* () {
          const digest = yield* withVerifier(tokenDigest(input.token))
          const record = yield* sessions.getByTokenDigest(digest)
          return record
            ? yield* authorizeRecord(record, input)
            : refusal("session_unavailable")
        }),
      authorizeSocketSession: (input) =>
        Effect.gen(function* () {
          const record = yield* sessions.getByTokenDigest(input.tokenDigest)
          return record && record.sessionId === input.sessionId
            ? yield* authorizeRecord(record, {
                ...input,
                transportClass: "socket",
              })
            : refusal("session_unavailable")
        }),
      issueSocketTicket: (input) => issueSocketTicket(input, null),
      consumeSocketTicket: (input) =>
        input.ticket.startsWith("fleet_socket_ticket_")
          ? consumeSocketTicket(input)
          : Effect.succeed(refusal("session_unavailable")),
      issueRuntimeSocketTicket: (input) =>
        issueSocketTicket(
          { ...input, requiredScope: "runtime.lease", targetSpace: null },
          input.runtimeInstanceId,
        ),
      consumeRuntimeSocketTicket: (input) =>
        Effect.gen(function* () {
          if (!input.ticket.startsWith(FLEET_RUNTIME_SOCKET_TICKET_PREFIX))
            return refusal("session_unavailable")
          const bytes = yield* Effect.fromResult(
            Base64Url.decode(
              input.ticket.slice(FLEET_RUNTIME_SOCKET_TICKET_PREFIX.length),
            ),
          )
          const binding = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(RuntimeSocketTicketBindingSchema),
          )(new TextDecoder().decode(bytes), { onExcessProperty: "error" })
          const result = yield* consumeSocketTicket({
            ...input,
            requiredScope: "runtime.lease",
            targetSpace: null,
          })
          return yield* runtimeAuthorization(result, binding.runtimeInstanceId)
        }).pipe(
          Effect.catch(() => Effect.succeed(refusal("session_unavailable"))),
        ),
      disposeConnection: (input) =>
        Effect.gen(function* () {
          const disposed = yield* sessions.disposeConnection({
            appConnectionId: input.appConnectionId,
            disposedAt: input.now,
          })
          yield* removeManagedCredentialRefs(input.appConnectionId)
          return disposed
        }).pipe(managedCredentialFence.withPermit),
      disposeManagedWorkloadCredential: (input) =>
        Effect.gen(function* () {
          const payload = input.credential.payload
          const ref = yield* managedCredentialSecretRef(
            payload.appConnectionId,
            payload.runtimeInstanceId,
          )
          const current = yield* secrets.get({ ref })
          if (current?.value !== canonicalJson(input.credential)) return false
          yield* sessions.disposeConnection({
            appConnectionId: payload.appConnectionId,
            disposedAt: input.now,
          })
          yield* secrets.remove({ ref })
          const refs = managedCredentialRefs.get(payload.appConnectionId)
          if (refs !== undefined) {
            refs.delete(ref)
            if (refs.size === 0)
              managedCredentialRefs.delete(payload.appConnectionId)
          }
          return true
        }).pipe(managedCredentialFence.withPermit),
      shutdown: (now) =>
        Effect.gen(function* () {
          const disposed = yield* sessions.disposeBoot({
            bootId,
            disposedAt: now,
          })
          yield* removeManagedCredentialRefs()
          return disposed
        }).pipe(managedCredentialFence.withPermit),
    })

    yield* Effect.addFinalizer(() =>
      service.shutdown(new Date().toISOString()).pipe(
        Effect.catch(() => Effect.void),
        Effect.asVoid,
      ),
    )
    return service
  }),
)
