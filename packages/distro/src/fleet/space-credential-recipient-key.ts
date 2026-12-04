import type { FleetSpaceCredentialEnvelopeV2 } from "@outer/gate/contracts/fleet-space-credential"
import { createPrivateKey } from "node:crypto"
import {
  FLEET_CREDENTIAL_RECIPIENT_VERSION,
  FleetCredentialRecipientSchema,
  type FleetCredentialRecipientRef,
} from "@outer/gate/contracts/fleet-space-credential-custody"
import {
  fleetOwnerFactScope,
  FleetEd25519Verifier,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Context, Effect, Layer, Schema, Semaphore } from "effect"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import {
  recipientKeyFingerprint,
  openRecipientEnvelope,
} from "#outer/crypto/recipient-sealed-envelope"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { latestPeerTime } from "#outer/fleet/peer-clock"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import {
  credentialRecipientRecordRef,
  publishFleetCredentialFact,
  refuseFleetCredential,
  FleetCredentialCustodyError,
  credentialStage,
  readCredentialObjectFacts,
} from "#outer/fleet/space-credential-fact-admission"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import * as Crypto from "@outer/utils/crypto"

const makeFleetSpaceCredentialRecipientKey = Effect.gen(function* () {
  const facts = yield* FleetFactRepository
  const database = yield* SqliteGatewayDatabase
  const local = yield* LocalComputerIdentity
  const computerKey = yield* ComputerKeyService
  const entropy = yield* Crypto.Crypto
  const verifier = yield* FleetEd25519Verifier
  const authors = yield* CertifiedComputerAuthorLifecycle
  const owners = yield* FleetOwnerPublicAuthority
  const publish = (input: Parameters<typeof publishFleetCredentialFact>[0]) =>
    publishFleetCredentialFact(input).pipe(
      Effect.provideService(FleetFactRepository, facts),
      Effect.provideService(LocalComputerIdentity, local),
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.provideService(CertifiedComputerAuthorLifecycle, authors),
      Effect.provideService(FleetOwnerPublicAuthority, owners),
      Effect.provideService(Crypto.Crypto, entropy),
    )
  const turn = yield* Semaphore.make(1)
  const recipientMaterial = computerKey.recipientKeyPair().pipe(
    Effect.flatMap((pair) =>
      Effect.try(() =>
        createPrivateKey({
          key: Buffer.from(pair.privateKeyPkcs8Base64Url, "base64url"),
          format: "der",
          type: "pkcs8",
        }),
      ).pipe(
        Effect.flatMap(recipientKeyFingerprint),
        Effect.map((fingerprint) => ({ ...pair, fingerprint })),
      ),
    ),
    Effect.mapError(
      () =>
        new FleetCredentialCustodyError({
          message: "This computer's recipient key is unavailable.",
        }),
    ),
  )
  const current = (owner: FleetOwnerRef, computerId: string) =>
    Effect.gen(function* () {
      const admitted = yield* readCredentialObjectFacts({
        database,
        facts,
        scope: fleetOwnerFactScope(owner),
        recordFamily: "fleet_trust",
        recordRef: credentialRecipientRecordRef(computerId),
      })
      const records = yield* Effect.forEach(
        admitted.filter(
          (fact) =>
            fact.recordSchemaVersion === FLEET_CREDENTIAL_RECIPIENT_VERSION,
        ),
        (fact) =>
          Schema.decodeUnknownEffect(FleetCredentialRecipientSchema, {
            onExcessProperty: "error",
          })(
            fact.envelope.payload.payload.kind === "inline"
              ? fact.envelope.payload.payload.value
              : null,
          ).pipe(Effect.map((record) => ({ factId: fact.factId, record }))),
      )
      records.sort(
        (left, right) => left.record.generation - right.record.generation,
      )
      for (let index = 0; index < records.length; index += 1) {
        const entry = records[index]!
        if (
          entry.record.generation !== index + 1 ||
          entry.record.previousFactId !==
            (index === 0 ? null : records[index - 1]!.factId) ||
          canonicalJson(entry.record.owner) !== canonicalJson(owner) ||
          entry.record.computer.computerId !== computerId
        )
          return yield* refuseFleetCredential()
      }
      return records.at(-1) ?? null
    })
  const resolve = (
    owner: FleetOwnerRef,
    recipient: FleetCredentialRecipientRef,
    allowRevoked = false,
  ) =>
    Effect.gen(function* () {
      const entry = yield* current(owner, recipient.computer.computerId)
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const certified = yield* facts.resolveCurrentCertifiedComputerAuthor({
        context: owner,
        computer: recipient.computer,
      })
      if (
        entry === null ||
        (!allowRevoked && entry.record.status !== "active") ||
        entry.record.issuedAt > latestPeerTime(at) ||
        entry.record.expiresAt <= at ||
        entry.factId !== recipient.keyFactId ||
        entry.record.generation !== recipient.keyGeneration ||
        entry.record.fingerprint !== recipient.keyFingerprint ||
        entry.record.certificateFrontierId !==
          recipient.certificateFrontierId ||
        entry.record.certificateFingerprint !==
          recipient.certificateFingerprint ||
        entry.record.certificateGeneration !==
          recipient.certificateGeneration ||
        certified.identity.signingKeyFingerprint !==
          recipient.certificateFingerprint ||
        certified.identity.generation !== recipient.certificateGeneration ||
        certified.identity.revokedAt !== null ||
        certified.identity.issuedAt > latestPeerTime(at) ||
        certified.identity.expiresAt <= at
      )
        return yield* refuseFleetCredential()
      const bound = yield* facts.resolveFrontier({
        frontierId: recipient.certificateFrontierId,
      })
      if (bound.gaps.length !== 0) return yield* refuseFleetCredential()
      const boundIdentity = yield* facts.resolveCertifiedComputerAuthor({
        context: owner,
        computer: recipient.computer,
        lawFrontierDigest: bound.frontier.lawFrontierDigest,
        atFrontierId: recipient.certificateFrontierId,
      })
      if (
        boundIdentity.signingKeyFingerprint !==
          recipient.certificateFingerprint ||
        boundIdentity.generation !== recipient.certificateGeneration ||
        boundIdentity.revokedAt !== null
      )
        return yield* refuseFleetCredential()
      return entry.record
    })
  const refFor = (
    entry: NonNullable<Effect.Success<ReturnType<typeof current>>>,
  ): FleetCredentialRecipientRef => ({
    computer: entry.record.computer,
    keyFactId: entry.factId,
    keyFingerprint: entry.record.fingerprint,
    keyGeneration: entry.record.generation,
    certificateFrontierId: entry.record.certificateFrontierId,
    certificateFingerprint: entry.record.certificateFingerprint,
    certificateGeneration: entry.record.certificateGeneration,
  })
  return {
    current,
    resolve: (owner: FleetOwnerRef, recipient: FleetCredentialRecipientRef) =>
      resolve(owner, recipient),
    inspect: (owner: FleetOwnerRef, recipient: FleetCredentialRecipientRef) =>
      resolve(owner, recipient, true),
    prepare: (input: {
      readonly owner: FleetOwnerRef
      readonly spaceId?: string
      readonly expectedGeneration: number
      readonly expiresAt: string
      readonly status?: "active" | "revoked"
    }) =>
      turn
        .withPermits(1)(
          Effect.gen(function* () {
            const computer = yield* local.current()
            const prior = yield* current(input.owner, computer.computerId).pipe(
              credentialStage("recipient_current_generation"),
            )
            if (
              prior !== null &&
              prior.record.generation === input.expectedGeneration + 1 &&
              prior.record.expiresAt === input.expiresAt &&
              prior.record.status === (input.status ?? "active")
            ) {
              if (prior.record.status === "active") {
                yield* resolve(input.owner, refFor(prior))
                const material = yield* recipientMaterial
                if (material.fingerprint !== prior.record.fingerprint)
                  return yield* refuseFleetCredential()
              }
              return refFor(prior)
            }
            if ((prior?.record.generation ?? 0) !== input.expectedGeneration)
              return yield* refuseFleetCredential()
            const certified = yield* facts
              .resolveCurrentCertifiedComputerAuthor({
                context: input.owner,
                computer,
              })
              .pipe(credentialStage("recipient_current_certificate"))
            const at = new Date(yield* Clock.currentTimeMillis).toISOString()
            if (
              input.expiresAt > certified.identity.expiresAt ||
              input.expiresAt <= at ||
              certified.identity.revokedAt !== null
            )
              return yield* refuseFleetCredential()
            const generation = input.expectedGeneration + 1
            const material = yield* recipientMaterial.pipe(
              credentialStage("recipient_key_material"),
            )
            const record = yield* Schema.decodeUnknownEffect(
              FleetCredentialRecipientSchema,
            )({
              schemaVersion: FLEET_CREDENTIAL_RECIPIENT_VERSION,
              owner: input.owner,
              computer,
              generation,
              previousFactId: prior?.factId ?? null,
              status: input.status ?? "active",
              fingerprint: material.fingerprint,
              publicKeySpkiBase64Url: material.publicKeySpkiBase64Url,
              certificateFrontierId: certified.frontierId,
              certificateFingerprint: certified.identity.signingKeyFingerprint,
              certificateGeneration: certified.identity.generation,
              issuedAt: at,
              expiresAt: input.expiresAt,
            }).pipe(credentialStage("recipient_record_schema"))
            const published = yield* publish({
              owner: input.owner,
              spaceId: input.spaceId,
              scope: fleetOwnerFactScope(input.owner),
              family: "fleet_trust",
              version: FLEET_CREDENTIAL_RECIPIENT_VERSION,
              recordRef: credentialRecipientRecordRef(computer.computerId),
              record,
              parents: prior === null ? [] : [prior.factId],
            })
            return refFor({ factId: published.envelope.factId, record })
          }),
        )
        .pipe(credentialStage("recipient_prepare")),
    open: (input: {
      readonly envelope: FleetSpaceCredentialEnvelopeV2
      readonly keyDerivationInfo: Uint8Array
      readonly authenticatedData: Uint8Array
    }) =>
      Effect.gen(function* () {
        const header = input.envelope.header
        const computer = yield* local.current()
        if (computer.computerId !== header.recipient.computer.computerId)
          return yield* refuseFleetCredential()
        yield* resolve(header.owner, header.recipient)
        const material = yield* recipientMaterial
        const key = yield* Effect.try(() =>
          createPrivateKey({
            key: Buffer.from(material.privateKeyPkcs8Base64Url, "base64url"),
            format: "der",
            type: "pkcs8",
          }),
        )
        if (
          (yield* recipientKeyFingerprint(key)) !==
          header.recipient.keyFingerprint
        )
          return yield* refuseFleetCredential()
        return yield* openRecipientEnvelope({
          destinationPrivateKey: key,
          parameters: input.envelope.parameters,
          ciphertext: input.envelope.ciphertext,
          keyDerivationInfo: input.keyDerivationInfo,
          authenticatedData: input.authenticatedData,
        })
      }).pipe(
        Effect.mapError(
          () =>
            new FleetCredentialCustodyError({
              message: "The exact recipient envelope could not be opened.",
            }),
        ),
      ),
  }
})
export class FleetSpaceCredentialRecipientKey extends Context.Service<
  FleetSpaceCredentialRecipientKey,
  Effect.Success<typeof makeFleetSpaceCredentialRecipientKey>
>()("@outer/distro/FleetSpaceCredentialRecipientKey") {}
export const fleetSpaceCredentialRecipientKeyLayer = Layer.effect(
  FleetSpaceCredentialRecipientKey,
  makeFleetSpaceCredentialRecipientKey,
)
