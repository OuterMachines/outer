import type { OfflineStatement } from "#outer/lead/offline-access"
import type { FleetInstancePresence } from "@outer/gate/contracts/fleet-fact-sync"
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
import { asReadOnlySqliteWork } from "#outer/database/sqlite-transaction"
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
import {
  generateRecipientKeyPair,
  type RecipientKeyPair,
} from "#outer/crypto/recipient-sealed-envelope"
import { RecipientPublicKeySchema } from "@outer/gate/contracts/recipient-envelope"

const COMPUTER_KEY_SCHEMA_VERSION = "computer-key.v2" as const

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
  recipientPublicKey: RecipientPublicKeySchema,
  recipientPrivateKey: Schema.String,
})
type ComputerKeyCustody = Schema.Schema.Type<typeof ComputerKeyCustodySchema>

const SigningKeyCustodySchema = Schema.Struct({
  schemaVersion: Schema.Literal("computer-key.v1"),
  computerId: Schema.String,
  keyId: Schema.String,
  publicKeyMultibase: Schema.String,
  privateKeyPkcs8Base64Url: Schema.String,
})

const encodeCustody = Schema.encodeEffect(
  Schema.fromJsonString(ComputerKeyCustodySchema),
)
const decodeCustody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ComputerKeyCustodySchema),
  { onExcessProperty: "error" },
)
const decodeSigningKey = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SigningKeyCustodySchema),
  { onExcessProperty: "error" },
)
const decodeKeyFileVersion = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ schemaVersion: Schema.String })),
)

const COMPUTER_PROOF_ISSUE_SKEW_MS = 60_000

export type InstanceProof = {
  readonly domain: "outer.instance.ask.v1" | "outer.instance.answer.v1"
  readonly pairId: string
  readonly author: string
  readonly nonce: string
  readonly challenge: string
  readonly presence: FleetInstancePresence
}

export type ComputerSignedStatement =
  | OfflineStatement
  | InstanceProof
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
    RecipientKeyPair,
    ComputerKeyError
  >
  readonly signingKeyPair: () => Effect.Effect<
    {
      readonly publicKeyMultibase: string
      readonly privateKeyPkcs8Base64Url: string
    },
    ComputerKeyError
  >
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
        const recipient = generateRecipientKeyPair.pipe(
          Effect.mapError(
            failure("This computer's recipient key could not be made."),
          ),
        )
        const write = (custody: ComputerKeyCustody) =>
          Effect.gen(function* () {
            const partial = `${custodyFile}.${custody.publicKeyMultibase.slice(-12)}.partial`
            const encoded = new TextEncoder().encode(
              yield* encodeCustody(custody),
            )
            yield* Effect.scoped(
              Effect.gen(function* () {
                const file = yield* fs.open(partial, { flag: "w", mode: 0o600 })
                yield* file.writeAll(encoded)
                yield* file.sync
              }),
            )
            yield* fs.rename(partial, custodyFile)
            yield* Effect.scoped(
              fs
                .open(path.dirname(custodyFile), { flag: "r" })
                .pipe(Effect.flatMap((folder) => folder.sync)),
            )
            return custody
          })
        const custody =
          stored === null
            ? yield* Effect.gen(function* () {
                const pair = yield* crypto.generateEd25519KeyPair()
                const made = yield* recipient
                return yield* write({
                  schemaVersion: COMPUTER_KEY_SCHEMA_VERSION,
                  computerId: computer.computerId,
                  keyId: yield* computerKeyIdFor(
                    crypto,
                    pair.publicKeyMultibase,
                  ),
                  publicKeyMultibase: pair.publicKeyMultibase,
                  privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
                  recipientPublicKey: made.publicKey,
                  recipientPrivateKey: made.privateKey,
                })
              })
            : yield* decodeCustody(stored).pipe(
                Effect.catch((unread) =>
                  Effect.gen(function* () {
                    const version = decodeKeyFileVersion(stored)
                    if (
                      Option.isNone(version) ||
                      version.value.schemaVersion !== "computer-key.v1"
                    )
                      return yield* new ComputerKeyError({
                        message:
                          "This computer's key file is not one this build reads, so it was left as it is and this computer has no key.",
                        cause: unread,
                      })
                    const signing = yield* decodeSigningKey(stored)
                    const made = yield* recipient
                    return yield* write({
                      schemaVersion: COMPUTER_KEY_SCHEMA_VERSION,
                      computerId: signing.computerId,
                      keyId: signing.keyId,
                      publicKeyMultibase: signing.publicKeyMultibase,
                      privateKeyPkcs8Base64Url:
                        signing.privateKeyPkcs8Base64Url,
                      recipientPublicKey: made.publicKey,
                      recipientPrivateKey: made.privateKey,
                    })
                  }),
                ),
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
          recipientKey: custody.recipientPublicKey,
        })),
      ),
    sign,
    recipientKeyPair: () =>
      load.pipe(
        Effect.map((custody) => ({
          publicKey: custody.recipientPublicKey,
          privateKey: custody.recipientPrivateKey,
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

function verifiedComputerProof(token: string) {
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
    if (pair.status === "active")
      keepVerifiedCompactProof(remembered, claimed.expiresAtMs, now)
    return { claimed, pair }
  })
}

function verifiedActiveComputerProof(token: string) {
  return Effect.gen(function* () {
    const verified = yield* verifiedComputerProof(token)
    if (verified === null) return null
    if (verified.pair.status !== "active") {
      const contact = yield* Effect.serviceOption(RevokedPeerContact)
      if (Option.isSome(contact)) yield* contact.value.heard(verified.pair)
      return null
    }
    return verified
  })
}

export function revokedComputerProof(token: string) {
  return verifiedComputerProof(token).pipe(
    Effect.map((verified) =>
      verified === null || verified.pair.status === "active"
        ? null
        : verified.pair,
    ),
    Effect.orElseSucceed(() => null),
  )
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
  }).pipe(asReadOnlySqliteWork)
}

export function refusedPersonOfComputerProof(token: string) {
  return Effect.gen(function* () {
    const verified = yield* verifiedActiveComputerProof(token)
    if (verified === null) return null
    return yield* refusedPerson(verified.pair.personId)
  }).pipe(
    asReadOnlySqliteWork,
    Effect.orElseSucceed(() => null),
  )
}

function refusedPerson(personId: string) {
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
