import { personRef } from "@outer/gate/contracts/context-identity"
import {
  AppScopeSchema,
  FLEET_APP_GRANT_MAXIMUM_LIFETIME_MS,
  FLEET_APP_GRANT_PAYLOAD_SCHEMA_VERSION,
  FLEET_PAIRING_DELIVERY_SCHEMA_VERSION,
  FLEET_PAIRING_TRUST_PRESENTATION_SCHEMA_VERSION,
  SIGNED_FLEET_APP_GRANT_SCHEMA_VERSION,
  decodeFleetAppGrantPayload,
  decodeFleetPairingDelivery,
  decodeFleetPairingTrustPresentation,
  decodeSignedFleetAppGrant,
  fleetAppGrantSigningBytes,
  FleetEd25519Verifier,
  type FleetDevicePublicKey,
  type FleetPairingDelivery,
  type FleetPairingTrustPresentation,
} from "@outer/gate"
import {
  SubstrateLeaseService,
  loadOrCreateLocalComputerIdentity,
} from "@outer/gate/substrate"
import { Data, Effect, Option } from "effect"
import type { OuterAppsRepositoryApi } from "#outer/apps/repository"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import {
  currentOrReconciledLocalFleetRoster,
  signRosterForChangedMembers,
} from "#outer/fleet/local-fleet-roster"
import { recordMember } from "#outer/fleet/member-records"
import { PersonMembers } from "#outer/fleet/person-members"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import type {
  GatewayAppConnectionWrite,
  GatewayAppPairRequestRecord,
  GatewayAppPairRequestWrite,
} from "#outer/gateway/http/types"
import * as Crypto from "@outer/utils/crypto"

const FLEET_PAIRING_DELIVERY_LIFETIME_MS = 5 * 60 * 1_000

function sha256(
  value:
    | Omit<FleetPairingTrustPresentation, "fingerprint">
    | Omit<FleetPairingDelivery, "deliveryDigest">,
) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      crypto.sha256(new TextEncoder().encode(canonicalJson(value))),
    ),
  )
}

function localComputerIdentity() {
  return Effect.gen(function* () {
    const lease = yield* SubstrateLeaseService
    return yield* loadOrCreateLocalComputerIdentity({
      substrateRoot: lease.hold.substrateRoot,
      identityRoot: lease.hold.identityRoot,
    })
  })
}

export class DevicePairingRefused extends Data.TaggedError(
  "DevicePairingRefused",
)<{
  readonly code:
    | "request_unavailable"
    | "device_key_revoked"
    | "roster_unavailable"
  readonly message: string
}> {}

export function refuseRevokedDeviceKey(input: {
  readonly apps: OuterAppsRepositoryApi
  readonly devicePublicKey: FleetDevicePublicKey
}) {
  return input.apps
    .fleetDeviceKeyRevoked(input.devicePublicKey.publicKeyMultibase)
    .pipe(
      Effect.flatMap((revoked) =>
        revoked
          ? Effect.fail(
              new DevicePairingRefused({
                code: "device_key_revoked",
                message:
                  "This device key belongs to a revoked app connection and cannot pair again.",
              }),
            )
          : Effect.void,
      ),
    )
}

function fleetPairingTrustPresentation(input: {
  readonly personId: string
  readonly now: string
}) {
  return Effect.gen(function* () {
    const identities = yield* ContextIdentityPersistenceRepository
    const owner = personRef(input.personId)
    const identity = yield* identities.getIdentity(owner)
    if (!identity) {
      return yield* Effect.die(
        new Error("App pairing Context identity is unavailable."),
      )
    }
    const cached = yield* currentOrReconciledLocalFleetRoster({
      context: owner,
      now: input.now,
    })
    if (!cached || cached.roster.payload.expiresAt <= input.now) {
      return yield* new DevicePairingRefused({
        code: "roster_unavailable",
        message:
          "This computer is still getting your account ready to connect devices. Try again in a moment.",
      })
    }
    const localComputer = yield* localComputerIdentity()
    const descriptor = cached.roster.payload.computers.find(
      ({ computer }) => computer.computerId === localComputer.computerId,
    )
    const self = yield* (yield* PersonMembers).self(owner)
    if (!descriptor || self === undefined) {
      return yield* new DevicePairingRefused({
        code: "roster_unavailable",
        message:
          "This computer is still joining your account, so it cannot connect devices yet. Try again in a moment.",
      })
    }
    const unsigned = {
      schemaVersion: FLEET_PAIRING_TRUST_PRESENTATION_SCHEMA_VERSION,
      context: owner,
      contextDisplayName: identity.display.displayName,
      issuerComputer: { computerId: localComputer.computerId },
      issuerSigningKeyId: self.key.keyId,
      issuerComputerDisplayName: descriptor.displayName,
      rosterRevision: cached.roster.payload.revision,
      rosterDigest: cached.roster.payloadDigest,
    }
    const fingerprint = yield* sha256(unsigned)
    const trust = yield* Effect.sync(() =>
      decodeFleetPairingTrustPresentation({
        ...unsigned,
        fingerprint,
      }),
    )
    return { trust, identity, roster: cached.roster, localComputer }
  })
}

const EVERY_APP_SCOPE = [...AppScopeSchema.literals].sort()

function signFleetAppGrant(bytes: Uint8Array) {
  return Effect.gen(function* () {
    const keys = yield* ComputerKeyService
    const current = yield* keys.current()
    const pair = yield* keys.signingKeyPair()
    return {
      keyId: current.computerKey.keyId,
      signatureMultibase: yield* (yield* FleetRosterCrypto).signEd25519({
        payload: bytes,
        privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
      }),
    }
  })
}

export function approveFleetDevicePairing(input: {
  readonly apps: OuterAppsRepositoryApi
  readonly request: GatewayAppPairRequestRecord
  readonly personId: string
  readonly now: string
}) {
  return Effect.gen(function* () {
    const pairing = yield* input.apps.getFleetDevicePairing(input.request.id)
    if (!pairing || pairing.status !== "requested") {
      return yield* new DevicePairingRefused({
        code: "request_unavailable",
        message: "Fleet device pairing request is unavailable.",
      })
    }
    yield* refuseRevokedDeviceKey({
      apps: input.apps,
      devicePublicKey: pairing.devicePublicKey,
    })
    const authority = yield* fleetPairingTrustPresentation({
      personId: input.personId,
      now: input.now,
    })
    const scopes = EVERY_APP_SCOPE
    const grantGeneration = yield* input.apps.nextFleetGrantGeneration({
      contextIdentityId: authority.trust.context.contextIdentityId,
      appId: input.request.appId,
      deviceId: pairing.devicePublicKey.deviceId,
    })
    const crypto = yield* Crypto.Crypto
    const connectionId = `connection:${yield* crypto.randomUUIDv4.pipe(Effect.orDie)}`
    const localComputerToken = `app_${(yield* crypto.randomUUIDv4.pipe(Effect.orDie)).replaceAll("-", "")}`
    const grantExpiresAt = new Date(
      Date.parse(input.now) + FLEET_APP_GRANT_MAXIMUM_LIFETIME_MS,
    ).toISOString()
    const grantId = `fleet-app-grant:${yield* crypto.randomUUIDv4.pipe(Effect.orDie)}`
    const grantPayload = yield* decodeFleetAppGrantPayload({
      schemaVersion: FLEET_APP_GRANT_PAYLOAD_SCHEMA_VERSION,
      grantId,
      context: authority.trust.context,
      appId: input.request.appId,
      appConnectionId: connectionId,
      devicePublicKey: pairing.devicePublicKey,
      scopes,
      approvedSpaces: [],
      everySpace: true,
      grantGeneration,
      revocationRevision: authority.roster.payload.revocationRevision,
      issuerSigningKeyId: authority.trust.issuerSigningKeyId,
      credentialLocation: {
        kind: "fleet_app_grant",
        storage: "device_public_certificate_store",
        portability: "fleet_certificate",
      },
      issuedAt: input.now,
      expiresAt: grantExpiresAt,
    })
    const grantBytes = yield* Effect.sync(() =>
      fleetAppGrantSigningBytes(grantPayload),
    )
    const grantDigest = yield* (yield* FleetEd25519Verifier).sha256(grantBytes)
    const detached = yield* signFleetAppGrant(grantBytes)
    const deviceName = input.request.deviceName ?? input.request.appName
    const vouched = yield* (yield* PersonMembers).vouch(
      authority.trust.context,
      {
        member: {
          kind: "device",
          appId: input.request.appId,
          deviceId: pairing.devicePublicKey.deviceId,
        },
        key: {
          keyId: pairing.devicePublicKey.keyId,
          algorithm: "Ed25519",
          publicKeyMultibase: pairing.devicePublicKey.publicKeyMultibase,
        },
        name: deviceName,
      },
    )
    if (Option.isSome(vouched))
      yield* recordMember({
        owner: authority.trust.context,
        record: vouched.value,
        name: deviceName,
      })
    const signedGrant = yield* decodeSignedFleetAppGrant({
      schemaVersion: SIGNED_FLEET_APP_GRANT_SCHEMA_VERSION,
      payload: grantPayload,
      payloadDigest: grantDigest,
      signature: {
        algorithm: "Ed25519",
        keyId: detached.keyId,
        signedPayloadSha256: grantDigest,
        signatureMultibase: detached.signatureMultibase,
      },
    })
    const deliveryId = `fleet-pairing-delivery:${yield* crypto.randomUUIDv4.pipe(Effect.orDie)}`
    const deliveryExpiresAt = new Date(
      Math.min(
        Date.parse(input.request.expiresAt),
        Date.parse(input.now) + FLEET_PAIRING_DELIVERY_LIFETIME_MS,
      ),
    ).toISOString()
    const unsignedDelivery = {
      schemaVersion: FLEET_PAIRING_DELIVERY_SCHEMA_VERSION,
      deliveryId,
      pairingId: input.request.id,
      localComputerToken,
      trust: authority.trust,
      grant: signedGrant,
      roster: authority.roster,
      issuedAt: input.now,
      expiresAt: deliveryExpiresAt,
    }
    const deliveryDigest = yield* sha256(unsignedDelivery)
    const delivery = yield* Effect.sync(() =>
      decodeFleetPairingDelivery({ ...unsignedDelivery, deliveryDigest }),
    )
    const connection: GatewayAppConnectionWrite = {
      id: connectionId,
      personId: input.personId,
      tenantId: null,
      appId: input.request.appId,
      name: input.request.appName,
      appVersion: input.request.appVersion,
      deviceName: input.request.deviceName,
      scopes,
      spaceIds: [],
      spacesToMake: [],
      status: "active",
      createdAt: input.now,
      updatedAt: input.now,
      revokedAt: null,
      lastUsedAt: null,
      token: localComputerToken,
      pairedDevice: true,
    }
    const approvedRequest: GatewayAppPairRequestWrite = {
      ...input.request,
      status: "approved",
      personId: input.personId,
      tenantId: null,
      approvedScopes: scopes,
      approvedSpaceIds: [],
      approvedSpacesToMake: [],
      connectionId,
      resolvedAt: input.now,
      updatedAt: input.now,
    }
    const approved = yield* input.apps.approveFleetDevicePairing({
      request: approvedRequest,
      connection,
      trustPresentation: authority.trust,
      signedGrant,
      signedRoster: authority.roster,
      deliveryId,
      deliveryDigest,
      issuedAt: input.now,
      expiresAt: deliveryExpiresAt,
    })
    yield* signRosterForChangedMembers(authority.trust.context)
    return { ...approved, delivery }
  })
}
