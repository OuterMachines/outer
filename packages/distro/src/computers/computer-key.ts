import {
  FleetEd25519Verifier,
  type FleetEd25519VerifierRuntime,
} from "@outer/gate/contracts/fleet-fact"
import {
  COMPUTER_PROOF_COMPACT_REUSE_MS,
  COMPUTER_PROOF_COMPACT_TOKEN_PREFIX,
  COMPUTER_PROOF_COMPACT_VERSION,
  COMPUTER_PROOF_MAXIMUM_LIFETIME_MS,
  type ComputerKey,
  type ComputerPairApprovalStatement,
  type ComputerPairHandoverAnswer,
  type ComputerPairHandoverDelivery,
  type ComputerPairHandoverStatement,
  type ComputerPairRequestStatement,
  type ComputerPairStatusStatement,
  type ComputerProofCompactPayload,
  ComputerProofCompactTokenSchema,
} from "@outer/gate/contracts/computer-pairing"
import type { ComputerAddressesPayload } from "@outer/gate/contracts/computer-addresses"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  COMPUTER_IDENTITY_DIRECTORY,
  COMPUTER_KEY_FILENAME,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Clock,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schema,
  Semaphore,
} from "effect"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { RevokedPeerContact } from "#outer/computers/revoked-peer-contact"
import { OuterUsersRepository } from "#outer/users/repository"
import { accountEnded } from "#outer/users/account-end"
import * as Base64Url from "effect/encoding/Base64Url"

const COMPUTER_KEY_SCHEMA_VERSION = "computer-key.v1" as const

export class ComputerKeyError extends Data.TaggedError("ComputerKeyError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const ComputerKeyCustodySchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_KEY_SCHEMA_VERSION),
  computerId: Schema.String,
  keyId: Schema.String,
  publicKeyMultibase: Schema.String,
  privateKeyPkcs8Base64Url: Schema.String,
  recipientPublicKeySpkiBase64Url: Schema.String,
  recipientPrivateKeyPkcs8Base64Url: Schema.String,
})
type ComputerKeyCustody = Schema.Schema.Type<typeof ComputerKeyCustodySchema>

const encodeCustody = Schema.encodeEffect(
  Schema.fromJsonString(ComputerKeyCustodySchema),
)
const decodeCustody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ComputerKeyCustodySchema),
  { onExcessProperty: "error" },
)

const COMPUTER_PROOF_ISSUE_SKEW_MS = 60_000
const COMPUTER_PAIR_SECRET_INFO = "outer.computer-pair-secret.v1"

export type ComputerSignedStatement =
  | ComputerProofCompactPayload
  | ComputerPairRequestStatement
  | ComputerPairStatusStatement
  | ComputerPairApprovalStatement
  | ComputerPairHandoverStatement
  | ComputerPairHandoverDelivery
  | ComputerPairHandoverAnswer
  | ComputerAddressesPayload

export function computerStatementBytes(value: ComputerSignedStatement) {
  return new TextEncoder().encode(canonicalJson(value))
}

function computerKeyIdFor(
  verifier: Pick<FleetEd25519VerifierRuntime, "sha256">,
  publicKeyMultibase: string,
) {
  return verifier
    .sha256(
      new TextEncoder().encode(
        canonicalJson({
          schemaVersion: "outer.computer-key-id.v1",
          publicKeyMultibase,
        }),
      ),
    )
    .pipe(Effect.map((digest) => `computer-key:${digest.slice(7, 39)}`))
}

function compactComputerProofPayload(input: {
  readonly pairId: string
  readonly computer: ComputerIdentityRef
  readonly keyId: string
  readonly audience: ComputerIdentityRef
  readonly issuedAtMs: number
}): ComputerProofCompactPayload {
  return {
    schemaVersion: COMPUTER_PROOF_COMPACT_VERSION,
    pairId: input.pairId,
    computer: { computerId: input.computer.computerId },
    keyId: input.keyId,
    audience: { computerId: input.audience.computerId },
    issuedAt: new Date(input.issuedAtMs).toISOString(),
    expiresAt: new Date(
      input.issuedAtMs + COMPUTER_PROOF_MAXIMUM_LIFETIME_MS,
    ).toISOString(),
  }
}

export function verifyComputerStatement(input: {
  readonly verifier: FleetEd25519VerifierRuntime
  readonly computerKey: ComputerKey
  readonly value: ComputerSignedStatement
  readonly signature: string
}) {
  return Effect.gen(function* () {
    const keyId = yield* computerKeyIdFor(
      input.verifier,
      input.computerKey.publicKeyMultibase,
    )
    if (keyId !== input.computerKey.keyId) return false
    return yield* input.verifier.verifyEd25519({
      payload: computerStatementBytes(input.value),
      publicKeyMultibase: input.computerKey.publicKeyMultibase,
      signature: input.signature,
    })
  }).pipe(Effect.orElseSucceed(() => false))
}

export type ComputerProofPair = {
  readonly pairId: string
  readonly peer: ComputerIdentityRef
}

export type ComputerKeyApi = {
  readonly current: () => Effect.Effect<
    {
      readonly computer: ComputerIdentityRef
      readonly computerKey: ComputerKey
      readonly recipientKey: string
    },
    ComputerKeyError
  >
  readonly sign: (
    value: ComputerSignedStatement,
  ) => Effect.Effect<string, ComputerKeyError>
  readonly authorization: (
    pair: ComputerProofPair,
  ) => Effect.Effect<string, ComputerKeyError>
  readonly recipientKeyPair: () => Effect.Effect<
    {
      readonly publicKeySpkiBase64Url: string
      readonly privateKeyPkcs8Base64Url: string
    },
    ComputerKeyError
  >
  readonly signingKeyPair: () => Effect.Effect<
    {
      readonly publicKeyMultibase: string
      readonly privateKeyPkcs8Base64Url: string
    },
    ComputerKeyError
  >
  readonly pairSecret: (pair: {
    readonly pairId: string
    readonly peerRecipientKey: string
  }) => Effect.Effect<string, ComputerKeyError>
}

export class ComputerKeyService extends Context.Service<
  ComputerKeyService,
  ComputerKeyApi
>()("@outer/distro/ComputerKey") {}

const makeComputerKey = Effect.gen(function* () {
  const local = yield* LocalComputerIdentity
  const crypto = yield* FleetRosterCrypto
  const lease = yield* SubstrateLeaseService
  const fs = yield* FileSystem.FileSystem.pipe(
    Effect.provide(BunFileSystem.layer),
  )
  const path = yield* Path.Path.pipe(Effect.provide(BunPath.layer))
  const custodyFile = path.join(
    lease.hold.identityRoot ??
      path.join(lease.hold.substrateRoot, COMPUTER_IDENTITY_DIRECTORY),
    COMPUTER_KEY_FILENAME,
  )
  const cached = yield* Ref.make(Option.none<ComputerKeyCustody>())
  const creation = yield* Semaphore.make(1)
  const failure = (message: string) => (cause: unknown) =>
    new ComputerKeyError({ message, cause })
  const load = Effect.gen(function* () {
    const held = yield* Ref.get(cached)
    if (Option.isSome(held)) return held.value
    return yield* creation.withPermits(1)(
      Effect.gen(function* () {
        const again = yield* Ref.get(cached)
        if (Option.isSome(again)) return again.value
        const computer = yield* local.current()
        const stored = (yield* fs.exists(custodyFile))
          ? yield* fs.readFileString(custodyFile)
          : null
        const custody =
          stored === null
            ? yield* Effect.gen(function* () {
                const pair = yield* crypto.generateEd25519KeyPair()
                const recipient = yield* crypto.generateX25519KeyPair()
                const created: ComputerKeyCustody = {
                  schemaVersion: COMPUTER_KEY_SCHEMA_VERSION,
                  computerId: computer.computerId,
                  keyId: yield* computerKeyIdFor(
                    crypto,
                    pair.publicKeyMultibase,
                  ),
                  publicKeyMultibase: pair.publicKeyMultibase,
                  privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
                  recipientPublicKeySpkiBase64Url:
                    recipient.publicKeySpkiBase64Url,
                  recipientPrivateKeyPkcs8Base64Url:
                    recipient.privateKeyPkcs8Base64Url,
                }
                const partial = `${custodyFile}.${pair.publicKeyMultibase.slice(-12)}.partial`
                yield* fs.writeFileString(
                  partial,
                  yield* encodeCustody(created),
                  { mode: 0o600 },
                )
                yield* fs.rename(partial, custodyFile)
                return created
              })
            : yield* decodeCustody(stored).pipe(
                Effect.flatMap((held) =>
                  computerKeyIdFor(crypto, held.publicKeyMultibase).pipe(
                    Effect.map((keyId) => ({ ...held, keyId })),
                  ),
                ),
              )
        if (custody.computerId !== computer.computerId)
          return yield* Effect.fail(
            new ComputerKeyError({
              message:
                "The stored computer key belongs to a different computer.",
            }),
          )
        yield* Ref.set(cached, Option.some(custody))
        return custody
      }),
    )
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof ComputerKeyError
        ? cause
        : new ComputerKeyError({
            message: "This computer's key is unavailable.",
            cause,
          }),
    ),
  )
  const sign = (value: ComputerSignedStatement) =>
    Effect.gen(function* () {
      const custody = yield* load
      return yield* crypto
        .signEd25519({
          payload: computerStatementBytes(value),
          privateKeyPkcs8Base64Url: custody.privateKeyPkcs8Base64Url,
        })
        .pipe(Effect.mapError(failure("The computer key could not sign.")))
    })
  const compactProofs = new Map<
    string,
    { readonly token: string; readonly issuedAtMs: number }
  >()
  const compactProof = (pair: ComputerProofPair) =>
    Effect.gen(function* () {
      const custody = yield* load
      const now = yield* Clock.currentTimeMillis
      const key = `${pair.pairId}|${pair.peer.computerId}|${custody.keyId}`
      const held = compactProofs.get(key)
      if (
        held !== undefined &&
        held.issuedAtMs <= now &&
        now - held.issuedAtMs < COMPUTER_PROOF_COMPACT_REUSE_MS
      )
        return held.token
      const signature = yield* sign(
        compactComputerProofPayload({
          pairId: pair.pairId,
          computer: { computerId: custody.computerId },
          keyId: custody.keyId,
          audience: pair.peer,
          issuedAtMs: now,
        }),
      )
      const token = `${COMPUTER_PROOF_COMPACT_TOKEN_PREFIX}${pair.pairId}.${now}.${signature}`
      compactProofs.set(key, { token, issuedAtMs: now })
      return token
    })
  return ComputerKeyService.of({
    current: () =>
      load.pipe(
        Effect.map((custody) => ({
          computer: { computerId: custody.computerId },
          computerKey: {
            keyId: custody.keyId,
            publicKeyMultibase: custody.publicKeyMultibase,
          },
          recipientKey: custody.recipientPublicKeySpkiBase64Url,
        })),
      ),
    sign,
    recipientKeyPair: () =>
      load.pipe(
        Effect.map((custody) => ({
          publicKeySpkiBase64Url: custody.recipientPublicKeySpkiBase64Url,
          privateKeyPkcs8Base64Url: custody.recipientPrivateKeyPkcs8Base64Url,
        })),
      ),
    signingKeyPair: () =>
      load.pipe(
        Effect.map((custody) => ({
          publicKeyMultibase: custody.publicKeyMultibase,
          privateKeyPkcs8Base64Url: custody.privateKeyPkcs8Base64Url,
        })),
      ),
    authorization: (pair) =>
      compactProof(pair).pipe(Effect.map((token) => `Bearer ${token}`)),
    pairSecret: (pair) =>
      Effect.gen(function* () {
        const custody = yield* load
        const secret = yield* crypto
          .deriveX25519Secret({
            privateKeyPkcs8Base64Url: custody.recipientPrivateKeyPkcs8Base64Url,
            publicKeySpkiBase64Url: pair.peerRecipientKey,
            salt: new TextEncoder().encode(pair.pairId),
            info: new TextEncoder().encode(COMPUTER_PAIR_SECRET_INFO),
          })
          .pipe(
            Effect.mapError(
              failure(
                "The pair secret could not be derived from the two computers' keys.",
              ),
            ),
          )
        return Base64Url.encode(secret)
      }),
  })
})

export const computerKeyLayer = Layer.effect(
  ComputerKeyService,
  makeComputerKey,
)

const VERIFIED_COMPACT_PROOFS_HELD = 1024
const verifiedCompactProofs = new Map<string, number>()

function keepVerifiedCompactProof(
  key: string,
  expiresAtMs: number,
  now: number,
) {
  if (verifiedCompactProofs.size >= VERIFIED_COMPACT_PROOFS_HELD)
    for (const [held, until] of verifiedCompactProofs)
      if (until <= now) verifiedCompactProofs.delete(held)
  if (verifiedCompactProofs.size < VERIFIED_COMPACT_PROOFS_HELD)
    verifiedCompactProofs.set(key, expiresAtMs)
}

type ClaimedComputerProof = {
  readonly pairId: string
  readonly signature: string
  readonly issuedAtMs: number
  readonly expiresAtMs: number
}

function claimedComputerProof(token: string): ClaimedComputerProof | null {
  if (
    !token.startsWith(COMPUTER_PROOF_COMPACT_TOKEN_PREFIX) ||
    Option.isNone(
      Schema.decodeUnknownOption(ComputerProofCompactTokenSchema)(token),
    )
  )
    return null
  const parts = token
    .slice(COMPUTER_PROOF_COMPACT_TOKEN_PREFIX.length)
    .split(".")
  const signature = parts.pop()
  const issuedAtMs = Number(parts.pop())
  if (signature === undefined || !Number.isSafeInteger(issuedAtMs)) return null
  return {
    pairId: parts.join("."),
    signature,
    issuedAtMs,
    expiresAtMs: issuedAtMs + COMPUTER_PROOF_MAXIMUM_LIFETIME_MS,
  }
}

function verifiedActiveComputerProof(token: string) {
  return Effect.gen(function* () {
    const claimed = claimedComputerProof(token)
    if (claimed === null) return null
    const now = yield* Clock.currentTimeMillis
    if (
      !Number.isFinite(claimed.issuedAtMs) ||
      !Number.isFinite(claimed.expiresAtMs) ||
      claimed.issuedAtMs > now + COMPUTER_PROOF_ISSUE_SKEW_MS ||
      claimed.expiresAtMs <= now ||
      claimed.expiresAtMs - claimed.issuedAtMs >
        COMPUTER_PROOF_MAXIMUM_LIFETIME_MS
    )
      return null
    const local = yield* (yield* LocalComputerIdentity).current()
    const pair =
      yield* (yield* OuterComputerPairingRepository).getPairedComputerByPairId(
        claimed.pairId,
      )
    if (pair === null) return null
    const verify = verifyComputerStatement({
      verifier: yield* FleetEd25519Verifier,
      computerKey: pair.peerKey,
      value: compactComputerProofPayload({
        pairId: pair.pairId,
        computer: pair.peer,
        keyId: pair.peerKey.keyId,
        audience: local,
        issuedAtMs: claimed.issuedAtMs,
      }),
      signature: claimed.signature,
    })
    const remembered = canonicalJson([
      local.computerId,
      pair.pairId,
      pair.peer.computerId,
      pair.peerKey,
      token,
    ])
    const verified =
      (verifiedCompactProofs.get(remembered) ?? 0) > now ? true : yield* verify
    if (!verified) return null
    if (pair.status !== "active") {
      const contact = yield* Effect.serviceOption(RevokedPeerContact)
      if (Option.isSome(contact)) yield* contact.value.heard(pair)
      return null
    }
    keepVerifiedCompactProof(remembered, claimed.expiresAtMs, now)
    return { claimed, pair }
  })
}

export function resolveComputerProof(token: string) {
  return checkedComputerProof(token).pipe(Effect.orElseSucceed(() => null))
}

export function checkedComputerProof(token: string) {
  return Effect.gen(function* () {
    const verified = yield* verifiedActiveComputerProof(token)
    if (verified === null) return null
    const { claimed, pair } = verified
    const user = yield* (yield* OuterUsersRepository).loginOfPerson(
      pair.personId,
    )
    if (user?.status !== "active") return null
    return {
      personId: pair.personId,
      tokenId: null,
      authPrincipal: "computer_token",
      tokenPrefix: "computer_proof",
      expiresAt: new Date(claimed.expiresAtMs).toISOString(),
      computerPairId: pair.pairId,
      computerId: pair.peer.computerId,
    } satisfies GatewayAuthContext
  })
}

export function refusedPersonOfComputerProof(token: string) {
  return Effect.gen(function* () {
    const verified = yield* verifiedActiveComputerProof(token)
    if (verified === null) return null
    return yield* refusedPerson(verified.pair.personId)
  }).pipe(Effect.orElseSucceed(() => null))
}

export function refusedPerson(personId: string) {
  return Effect.gen(function* () {
    const user = yield* (yield* OuterUsersRepository).loginOfPerson(personId)
    if (user !== null)
      return user.status !== "active"
        ? { personId, state: "paused" as const }
        : null
    return (yield* accountEnded(
      yield* SqliteGatewayDatabase,
      personRef(personId),
    ))
      ? { personId, state: "ended" as const }
      : null
  }).pipe(Effect.orElseSucceed(() => null))
}
