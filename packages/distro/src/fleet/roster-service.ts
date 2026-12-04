import { createHash } from "node:crypto"
import type {
  ContextIdentity,
  ContextIdentityRef,
  IdentityLocationBinding,
  ComputerIdentity,
} from "@outer/gate"
import type { GatewayPointerDocument } from "@outer/gate/host"
import type { FleetFactFrontier } from "@outer/gate/contracts/fleet-fact"
import {
  FleetEd25519Verifier,
  type FleetEd25519VerifierRuntime,
} from "@outer/gate/contracts/fleet-fact"
import {
  FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  FLEET_COMPUTER_DESCRIPTOR_SCHEMA_VERSION,
  FLEET_ROSTER_MAXIMUM_LIFETIME_MS,
  FLEET_ROSTER_PAYLOAD_SCHEMA_VERSION,
  FLEET_ROSTER_REFRESH_LEAD_MS,
  SIGNED_FLEET_ROSTER_SCHEMA_VERSION,
  type FleetRevocationRecord,
  type FleetComputerDescriptor,
  type SignedFleetRoster,
  decodeFleetRosterPayload,
  decodeSignedFleetRoster,
  fleetRosterPayloadDigest,
  fleetRevocationSubjectKey,
  fleetRosterSigningBytes,
} from "@outer/gate/contracts/fleet-roster"
import { FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-computer-author-law-binding"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  CertifiedComputerAuthorLifecycle,
  type CertifiedComputerAuthorLifecycleApi,
} from "#outer/fleet/certified-computer-author-lifecycle"
import { Data, Effect, Context as EffectContext, Layer } from "effect"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { announceFleetChange } from "#outer/fleet/fleet-changes"
import {
  OuterAppsRepository,
  type OuterAppsRepositoryApi,
  type FleetDevicePairingRecord,
} from "#outer/apps/repository"
import {
  ContextIdentityPersistenceRepository,
  type ContextIdentityPersistenceRepositoryApi,
} from "#outer/database/context-identity-repository"
import {
  FleetFactRepository,
  type FleetFactRepositoryApi,
} from "#outer/fleet/fact-repository"
import {
  FleetRosterRepository,
  type FleetRosterRepositoryApi,
  type VerifiedFleetRosterCacheRecord,
} from "#outer/fleet/roster-repository"
import {
  OuterComputerPairingRepository,
  type OuterComputerPairingRepositoryApi,
} from "#outer/computers/pairing-repository"
import { PersonMembers } from "#outer/fleet/person-members"
import {
  ComputerKeyService,
  type ComputerKeyApi,
} from "#outer/computers/computer-key"
import {
  type ComputerAddressEntry,
  ComputerAddresses,
  computerAddressEntries,
} from "#outer/computers/computer-addresses"
import type { SignedComputerAddresses } from "@outer/gate/contracts/computer-addresses"
import {
  FleetRosterCrypto,
  type FleetRosterCryptoError,
} from "#outer/fleet/roster-crypto"
import {
  OuterSpacesRepository,
  type OuterSpacesRepositoryApi,
} from "#outer/spaces/repository"
import { Journal, type JournalApi } from "#outer/journal/journal-service"
import {
  FLEET_ROSTER_SUBJECT,
  fleetRosterIssuedKind,
} from "#outer/fleet/roster-journal"

function canonicalDigest(value: Parameters<typeof canonicalJson>[0]) {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`
}

export type FleetRosterReconciliationResult =
  | {
      readonly kind: "issued"
      readonly roster: SignedFleetRoster
      readonly sourceFingerprint: string
    }
  | {
      readonly kind: "current"
      readonly roster: SignedFleetRoster
      readonly sourceFingerprint: string
    }
  | { readonly kind: "signed_elsewhere" }

export class FleetRosterServiceError extends Data.TaggedError(
  "FleetRosterServiceError",
)<{
  readonly code:
    | "authority_inputs_unavailable"
    | "fact_author_ineligible"
    | "member_origin_shared"
    | "membership_frontier_incomplete"
    | "roster_empty"
    | "roster_schema_invalid"
    | "roster_signature_refused"
  readonly message: string
  readonly contextIdentityId: string
  readonly cause?: unknown
}> {}

export type FleetRosterServiceApi = {
  readonly reconcile: (input: {
    readonly context: ContextIdentityRef
    readonly lawFrontierDigest: FleetFactFrontier["lawFrontierDigest"]
    readonly membershipFrontierId: string
    readonly now: string
    readonly localComputer: ComputerIdentity
    readonly localPointer: GatewayPointerDocument
  }) => Effect.Effect<FleetRosterReconciliationResult, FleetRosterServiceError>
  readonly serializeContext: <A, E, R>(
    context: ContextIdentityRef,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
}

export class FleetRosterService extends EffectContext.Service<
  FleetRosterService,
  FleetRosterServiceApi
>()("@outer/distro/FleetRosterService") {}

type RosterDependencies = {
  readonly apps: Pick<
    OuterAppsRepositoryApi,
    "listFleetDevicePairingsForContext"
  >
  readonly identities: Pick<
    ContextIdentityPersistenceRepositoryApi,
    "getIdentity" | "listLocationBindings"
  >
  readonly members: Pick<PersonMembers["Service"], "self">
  readonly computerKey: Pick<ComputerKeyApi, "signingKeyPair">
  readonly sign: (input: {
    readonly payload: Uint8Array
    readonly privateKeyPkcs8Base64Url: string
  }) => Effect.Effect<string, FleetRosterCryptoError>
  readonly pairings: Pick<
    OuterComputerPairingRepositoryApi,
    "listActivePairedComputers" | "listPairedComputers"
  >
  readonly spaces: Pick<
    OuterSpacesRepositoryApi,
    "listUserSpaces" | "listDeletedSpaceIds"
  >
  readonly repository: FleetRosterRepositoryApi
  readonly journal: Pick<JournalApi, "commit">
  readonly facts: Pick<
    FleetFactRepositoryApi,
    | "resolveFrontier"
    | "resolveCurrentCertifiedComputerAuthor"
    | "resolveCertifiedComputerAuthor"
    | "mergeAdmittedFrontiers"
  >
  readonly authors: Pick<
    CertifiedComputerAuthorLifecycleApi,
    "resolveLocalAuthor"
  >
  readonly crypto: FleetEd25519VerifierRuntime
  readonly announceIssued: Effect.Effect<void>
}

function resolveFleetRosterAuthorFacts(input: {
  readonly context: ContextIdentityRef
  readonly lawFrontierDigest: string
  readonly membershipFrontierId: string
  readonly computerIds: ReadonlyArray<string>
  readonly issuedAt: string
  readonly expiresAt: string
  readonly facts: RosterDependencies["facts"]
}) {
  return Effect.gen(function* () {
    const view = yield* input.facts.resolveFrontier({
      frontierId: input.membershipFrontierId,
    })
    if (
      view.frontier.frontierId !== input.membershipFrontierId ||
      canonicalJson(view.frontier.scope) !==
        canonicalJson({ kind: "context", context: input.context }) ||
      view.frontier.lawFrontierDigest !== input.lawFrontierDigest ||
      view.gaps.length > 0 ||
      view.frontier.gaps.length > 0
    )
      return yield* Effect.fail(
        new Error(
          "The named roster membership frontier is foreign or incomplete.",
        ),
      )
    const members = yield* Effect.forEach(input.computerIds, (computerId) =>
      Effect.gen(function* () {
        const request = {
          context: input.context,
          computer: { computerId },
          lawFrontierDigest: input.lawFrontierDigest,
        }
        const current =
          yield* input.facts.resolveCurrentCertifiedComputerAuthor(request)
        const identity = yield* input.facts.resolveCertifiedComputerAuthor({
          ...request,
          atFrontierId: current.frontierId,
        })
        const certifying =
          current.frontierId === input.membershipFrontierId
            ? view
            : yield* input.facts.resolveFrontier({
                frontierId: current.frontierId,
              })
        if (
          certifying.gaps.length > 0 ||
          certifying.frontier.gaps.length > 0 ||
          canonicalJson(identity) !== canonicalJson(current.identity) ||
          canonicalJson(identity.author.owner) !==
            canonicalJson(input.context) ||
          identity.author.computer.computerId !== computerId ||
          current.lawFrontierDigest !== input.lawFrontierDigest ||
          identity.revokedAt !== null ||
          identity.signingKey.status !== "active" ||
          identity.issuedAt > input.issuedAt ||
          identity.expiresAt <= input.issuedAt ||
          identity.signingKey.validFrom > input.issuedAt ||
          (identity.signingKey.validUntil !== null &&
            identity.signingKey.validUntil < input.expiresAt) ||
          identity.expiresAt < input.expiresAt
        )
          return yield* Effect.fail(
            new Error(
              "The named roster member is not the current eligible certified author for the complete roster interval.",
            ),
          )
        const records = certifying.facts.filter(({ envelope }) => {
          if (
            envelope.payload.authorPolicy.lawFrontierDigest !==
              input.lawFrontierDigest ||
            envelope.payload.recordFamily !== "fleet_trust" ||
            envelope.payload.payload.kind !== "inline"
          )
            return false
          const value = envelope.payload.payload.value
          return envelope.payload.recordSchemaVersion ===
            FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION
            ? canonicalJson(value) === canonicalJson(identity)
            : envelope.payload.recordSchemaVersion ===
                FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION &&
                typeof value === "object" &&
                value !== null &&
                "identity" in value &&
                canonicalJson(value.identity) === canonicalJson(identity)
        })
        if (records.length !== 1 || records[0] === undefined)
          return yield* Effect.fail(
            new Error(
              "The named frontier does not contain one exact certified membership fact.",
            ),
          )
        return [
          computerId,
          {
            identity,
            membershipFactId: records[0].factId,
            membershipFactDigest: records[0].envelope.payloadDigest,
          },
        ] as const
      }),
    )
    return { frontier: view.frontier, members: new Map(members) }
  }).pipe(
    Effect.mapError((cause) =>
      failure({
        code: "fact_author_ineligible",
        message:
          "The exact admitted roster frontier did not establish every certified member.",
        context: input.context,
        cause,
      }),
    ),
  )
}

function failure(input: {
  readonly code: FleetRosterServiceError["code"]
  readonly message: string
  readonly context: ContextIdentityRef
  readonly cause?: unknown
}) {
  return new FleetRosterServiceError({
    code: input.code,
    message: input.message,
    contextIdentityId: input.context.contextIdentityId,
    cause: input.cause,
  })
}

function localDevelopmentOrigin(origin: string) {
  const hostname = new URL(origin).hostname
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname.endsWith(".local") ||
    hostname.startsWith("10.") ||
    hostname.startsWith("192.168.") ||
    hostname.startsWith("172.") ||
    hostname.startsWith("169.254.") ||
    hostname.startsWith("fc") ||
    hostname.startsWith("fd") ||
    hostname.startsWith("fe80:")
  )
}

function fleetOrigin(url: string): FleetComputerDescriptor["gatewayOrigin"] {
  const origin = new URL(url).origin
  return {
    origin,
    security:
      new URL(origin).protocol === "http:" && localDevelopmentOrigin(origin)
        ? "local_development_http"
        : "https",
  }
}

function rosterOriginCandidates(input: {
  readonly listed: ReadonlyArray<Pick<ComputerAddressEntry, "url" | "trust">>
  readonly pointerUrl: string | undefined
}) {
  const origin = (url: string) => new URL(url).origin
  return [
    ...input.listed
      .filter((entry) => entry.trust === "public-certificate")
      .map((entry) => origin(entry.url)),
    ...(input.pointerUrl === undefined ? [] : [origin(input.pointerUrl)]),
    ...input.listed
      .filter(
        (entry) =>
          entry.trust === "none" &&
          fleetOrigin(entry.url).security === "local_development_http",
      )
      .map((entry) => origin(entry.url)),
    ...input.listed
      .filter((entry) => entry.trust === "pinned-certificate")
      .map((entry) => origin(entry.url)),
  ]
}

function rosterOrigins(input: {
  readonly computerIds: ReadonlyArray<string>
  readonly localComputerId: string
  readonly local: ReadonlyArray<ComputerAddressEntry>
  readonly localPointerUrl: string
  readonly peers: ReadonlyMap<
    string,
    {
      readonly peerAddresses?: SignedComputerAddresses | null | undefined
      readonly peerPointer?: { readonly url: string } | null | undefined
    }
  >
}) {
  const origins = new Map<string, string>()
  const taken = new Set<string>()
  for (const computerId of input.computerIds.toSorted()) {
    const isLocal = computerId === input.localComputerId
    const peer = input.peers.get(computerId)
    const chosen = rosterOriginCandidates({
      listed: isLocal
        ? input.local
        : (peer?.peerAddresses?.payload.addresses ?? []),
      pointerUrl: isLocal ? input.localPointerUrl : peer?.peerPointer?.url,
    }).find((origin) => !taken.has(origin))
    if (chosen === undefined) continue
    taken.add(chosen)
    origins.set(computerId, chosen)
  }
  return origins
}

type RosterOwnedComputer = {
  readonly attachmentId: string
  readonly generation: number
  readonly computer: { readonly computerId: string }
  readonly role: "owned_device"
  readonly status: "active"
}

const OWNED_DEVICE_GENERATION = 1

function locationGenerationByComputer(input: {
  readonly fleet: { readonly ownedDevices: ReadonlyArray<RosterOwnedComputer> }
  readonly locations: ReadonlyArray<IdentityLocationBinding>
  readonly localComputerId: string
}) {
  const generations = new Map<string, number>()
  for (const binding of input.locations) {
    if (binding.location.kind !== "local") continue
    generations.set(
      binding.location.homeComputer.computerId,
      Math.max(
        generations.get(binding.location.homeComputer.computerId) ?? 0,
        binding.generation,
      ),
    )
  }
  for (const device of input.fleet.ownedDevices) {
    generations.set(
      device.computer.computerId,
      Math.max(
        generations.get(device.computer.computerId) ?? 0,
        device.generation,
      ),
    )
  }
  if (!generations.has(input.localComputerId))
    generations.set(input.localComputerId, OWNED_DEVICE_GENERATION)
  return generations
}

function sourceFingerprint(input: {
  readonly identity: ContextIdentity
  readonly fleet: {
    readonly context: ContextIdentityRef
    readonly ownedDevices: ReadonlyArray<RosterOwnedComputer>
    readonly revision: number
  }
  readonly computers: ReadonlyArray<FleetComputerDescriptor>
  readonly spaces: ReadonlyArray<{
    readonly kind: "space"
    readonly spaceId: string
  }>
  readonly revokedPairings: ReadonlyArray<{
    readonly grantId: string
    readonly appId: string
    readonly deviceId: string
    readonly grantGeneration: number
    readonly revokedAt: string
  }>
  readonly membershipFrontier: FleetFactFrontier
}) {
  return canonicalDigest({
    schemaVersion: "fleet-roster-source-projection.v4",
    identity: input.identity,
    fleet: input.fleet,
    computers: input.computers,
    spaces: input.spaces,
    revokedPairings: input.revokedPairings,
    membershipFrontier: input.membershipFrontier,
  })
}

function revokedPairingSources(
  pairings: ReadonlyArray<FleetDevicePairingRecord>,
) {
  return pairings.flatMap((pairing) => {
    if (
      pairing.status !== "revoked" ||
      !pairing.signedGrant ||
      !pairing.revokedAt
    ) {
      return []
    }
    return [
      {
        grantId: pairing.signedGrant.payload.grantId,
        appId: pairing.appId,
        deviceId: pairing.devicePublicKey.deviceId,
        grantGeneration: pairing.grantGeneration,
        revokedAt: pairing.revokedAt,
      },
    ]
  })
}

function revocationSourceKey(record: FleetRevocationRecord) {
  return `${fleetRevocationSubjectKey(record.subject)}:${record.sourceGeneration}:${record.revokedAt}`
}

function buildRevocations(input: {
  readonly current: VerifiedFleetRosterCacheRecord | null
  readonly computers: ReadonlyArray<FleetComputerDescriptor>
  readonly spaces: ReadonlyArray<{
    readonly kind: "space"
    readonly spaceId: string
  }>
  readonly deletedSpaceIds: ReadonlyArray<string>
  readonly revokedPairings: ReturnType<typeof revokedPairingSources>
  readonly pairedComputerIds: ReadonlySet<string>
  readonly nextRosterRevision: number
  readonly now: string
}) {
  const records = new Map(
    (input.current?.roster.payload.revocations ?? []).map((record) => [
      fleetRevocationSubjectKey(record.subject),
      record,
    ]),
  )
  const activeComputers = new Map(
    input.computers.map((descriptor) => [
      descriptor.computer.computerId,
      descriptor,
    ]),
  )
  for (const descriptor of input.computers) {
    const key = fleetRevocationSubjectKey({
      kind: "computer",
      computerId: descriptor.computer.computerId,
    })
    const revoked = records.get(key)
    if (
      revoked &&
      Math.max(descriptor.pointerGeneration, descriptor.locationGeneration) >
        revoked.sourceGeneration
    ) {
      records.delete(key)
    }
  }
  for (const space of input.spaces) {
    records.delete(
      fleetRevocationSubjectKey({ kind: "space", spaceId: space.spaceId }),
    )
  }
  const deletedSpaceIds = new Set(input.deletedSpaceIds)
  for (const space of input.current?.roster.payload.spaces ?? []) {
    if (!deletedSpaceIds.has(space.spaceId)) continue
    const subject = { kind: "space" as const, spaceId: space.spaceId }
    records.set(fleetRevocationSubjectKey(subject), {
      subject,
      revision: input.nextRosterRevision,
      sourceGeneration: 0,
      revokedAt: input.now,
    })
  }
  for (const descriptor of input.current?.roster.payload.computers ?? []) {
    if (
      activeComputers.has(descriptor.computer.computerId) ||
      !input.pairedComputerIds.has(descriptor.computer.computerId)
    )
      continue
    const subject = {
      kind: "computer" as const,
      computerId: descriptor.computer.computerId,
    }
    records.set(fleetRevocationSubjectKey(subject), {
      subject,
      revision: input.nextRosterRevision,
      sourceGeneration: Math.max(
        descriptor.pointerGeneration,
        descriptor.locationGeneration,
      ),
      revokedAt: input.now,
    })
  }
  for (const source of input.revokedPairings) {
    for (const subject of [
      { kind: "grant" as const, grantId: source.grantId },
      {
        kind: "device" as const,
        appId: source.appId,
        deviceId: source.deviceId,
      },
    ]) {
      const key = fleetRevocationSubjectKey(subject)
      const current = records.get(key)
      if (current && current.sourceGeneration >= source.grantGeneration) {
        continue
      }
      records.set(key, {
        subject,
        revision: input.nextRosterRevision,
        sourceGeneration: source.grantGeneration,
        revokedAt: source.revokedAt,
      })
    }
  }
  return [...records.values()].sort((left, right) =>
    fleetRevocationSubjectKey(left.subject).localeCompare(
      fleetRevocationSubjectKey(right.subject),
    ),
  )
}

function currentIsFresh(input: {
  readonly current: VerifiedFleetRosterCacheRecord | null
  readonly fingerprint: string
  readonly now: string
}) {
  return (
    input.current?.sourceFingerprint === input.fingerprint &&
    Date.parse(input.current.roster.payload.expiresAt) - Date.parse(input.now) >
      FLEET_ROSTER_REFRESH_LEAD_MS
  )
}

function currentCoversThisComputer(input: {
  readonly current: VerifiedFleetRosterCacheRecord
  readonly identity: ContextIdentity
  readonly computers: ReadonlyArray<FleetComputerDescriptor>
  readonly revokedPairings: ReturnType<typeof revokedPairingSources>
  readonly pairedComputerIds: ReadonlySet<string>
  readonly spaces: ReadonlyArray<{ readonly spaceId: string }>
  readonly deletedSpaceIds: ReadonlyArray<string>
  readonly now: string
}) {
  const payload = input.current.roster.payload
  return (
    Date.parse(payload.expiresAt) - Date.parse(input.now) >
      FLEET_ROSTER_REFRESH_LEAD_MS &&
    canonicalJson(payload.context) === canonicalJson(input.identity) &&
    input.computers.every(({ computer }) =>
      payload.computers.some(
        (named) => named.computer.computerId === computer.computerId,
      ),
    ) &&
    payload.computers.every(
      (named) =>
        !input.pairedComputerIds.has(named.computer.computerId) ||
        input.computers.some(
          ({ computer }) => computer.computerId === named.computer.computerId,
        ),
    ) &&
    input.spaces.every(({ spaceId }) =>
      payload.spaces.some((named) => named.spaceId === spaceId),
    ) &&
    !payload.spaces.some(({ spaceId }) =>
      input.deletedSpaceIds.includes(spaceId),
    ) &&
    input.revokedPairings.every((source) =>
      payload.revocations.some(
        (record) =>
          record.subject.kind === "grant" &&
          record.subject.grantId === source.grantId &&
          record.sourceGeneration >= source.grantGeneration,
      ),
    )
  )
}

function makeFleetRosterService(
  dependencies: RosterDependencies,
): FleetRosterServiceApi {
  const permits = makeKeyedPermits()
  const service: FleetRosterServiceApi = FleetRosterService.of({
    serializeContext: (context, effect) =>
      permits.withPermit(context.contextIdentityId, effect),
    reconcile: (input) =>
      Effect.gen(function* () {
        const { context, lawFrontierDigest, now, localComputer, localPointer } =
          input
        const self = yield* dependencies.members.self(context).pipe(
          Effect.mapError((cause) =>
            failure({
              code: "authority_inputs_unavailable",
              message:
                "This computer could not read whether it is one of the person's members.",
              context,
              cause,
            }),
          ),
        )
        if (self === undefined) return { kind: "signed_elsewhere" as const }
        const [
          identity,
          locations,
          pairings,
          spaces,
          deletedSpaceIds,
          devicePairings,
          current,
        ] = yield* Effect.all(
          [
            dependencies.identities.getIdentity(context),
            dependencies.identities.listLocationBindings(context),
            dependencies.pairings.listActivePairedComputers(),
            dependencies.spaces.listUserSpaces(context),
            dependencies.spaces.listDeletedSpaceIds(context),
            dependencies.apps.listFleetDevicePairingsForContext(
              context.contextIdentityId,
            ),
            dependencies.repository.get(context),
          ] as const,
          { concurrency: "unbounded" },
        ).pipe(
          Effect.mapError((cause) =>
            failure({
              code: "authority_inputs_unavailable",
              message: "Fleet-roster authority inputs could not be read.",
              context,
              cause,
            }),
          ),
        )
        if (!identity) {
          return yield* Effect.fail(
            failure({
              code: "authority_inputs_unavailable",
              message: "The Context identity does not exist locally.",
              context,
            }),
          )
        }
        const sameOwnerPairings = yield* Effect.filter(
          pairings,
          (pairing) =>
            Effect.succeed(pairing.personId === context.contextIdentityId),
          { concurrency: 8 },
        ).pipe(
          Effect.mapError((cause) =>
            failure({
              code: "authority_inputs_unavailable",
              message:
                "Active paired-computer owner bindings could not be joined to the Context.",
              context,
              cause,
            }),
          ),
        )
        const activeOwnedDevices: ReadonlyArray<RosterOwnedComputer> =
          sameOwnerPairings.map((pairing) => ({
            attachmentId: pairing.pairId,
            generation: OWNED_DEVICE_GENERATION,
            computer: { computerId: pairing.peer.computerId },
            role: "owned_device",
            status: "active",
          }))
        const fleet = { context, ownedDevices: activeOwnedDevices, revision: 1 }
        const memberComputerIds = new Set([
          localComputer.computerId,
          ...activeOwnedDevices.map(({ computer }) => computer.computerId),
        ])
        const generations = locationGenerationByComputer({
          fleet,
          locations,
          localComputerId: localComputer.computerId,
        })
        const pairedByComputer = new Map(
          sameOwnerPairings
            .filter(({ peer }) => memberComputerIds.has(peer.computerId))
            .map((pairing) => [pairing.peer.computerId, pairing] as const),
        )
        const issuedAt = now
        const priorMembership = yield* dependencies.facts
          .resolveFrontier({
            frontierId: input.membershipFrontierId,
          })
          .pipe(
            Effect.mapError((cause) =>
              failure({
                code: "membership_frontier_incomplete",
                message:
                  "The named Context membership frontier could not be read.",
                context,
                cause,
              }),
            ),
          )
        const membershipFrontierId = memberComputerIds.has(
          priorMembership.frontier.sourceComputer.computerId,
        )
          ? input.membershipFrontierId
          : (yield* dependencies.facts
              .mergeAdmittedFrontiers({
                context,
                sourceComputer: { computerId: localComputer.computerId },
                frontierIds: [input.membershipFrontierId],
                observedAt: now,
              })
              .pipe(
                Effect.mapError((cause) =>
                  failure({
                    code: "membership_frontier_incomplete",
                    message:
                      "The remaining roster issuer could not retain the exact admitted membership facts.",
                    context,
                    cause,
                  }),
                ),
              )).frontierId
        const certified = yield* resolveFleetRosterAuthorFacts({
          context,
          lawFrontierDigest,
          membershipFrontierId,
          computerIds: [...memberComputerIds],
          issuedAt,
          expiresAt: issuedAt,
          facts: dependencies.facts,
        })
        const expiresAt = new Date(
          Math.min(
            Date.parse(now) + FLEET_ROSTER_MAXIMUM_LIFETIME_MS,
            ...[...certified.members.values()]
              .flatMap(({ identity }) => [
                identity.expiresAt,
                identity.signingKey.validUntil,
              ])
              .flatMap((until) => (until === null ? [] : [Date.parse(until)])),
          ),
        ).toISOString()
        if (expiresAt <= issuedAt)
          return yield* Effect.fail(
            failure({
              code: "fact_author_ineligible",
              message:
                "The certified roster authorities do not retain a live common publication interval.",
              context,
            }),
          )
        const localAuthor = yield* dependencies.authors
          .resolveLocalAuthor({
            computer: { computerId: localComputer.computerId },
            lawFrontierDigest,
            signatureDomain: "outer.fleet-roster-author-eligibility.v1",
            issuedAt,
            expiresAt,
          })
          .pipe(
            Effect.mapError((cause) =>
              failure({
                code: "fact_author_ineligible",
                message:
                  "Roster publication requires the exact acknowledged local author custody.",
                context,
                cause,
              }),
            ),
          )
        if (
          canonicalJson(localAuthor.identity) !==
          canonicalJson(
            certified.members.get(localComputer.computerId)?.identity,
          )
        )
          return yield* Effect.fail(
            failure({
              code: "fact_author_ineligible",
              message:
                "The local signer custody differs from the named roster frontier.",
              context,
            }),
          )
        const origins = rosterOrigins({
          computerIds: [...memberComputerIds],
          localComputerId: localComputer.computerId,
          local: computerAddressEntries(
            yield* (yield* ComputerAddresses).current,
          ),
          localPointerUrl: localPointer.url,
          peers: pairedByComputer,
        })
        const described = new Map(
          (current?.roster.payload.computers ?? []).map(
            (descriptor) =>
              [descriptor.computer.computerId, descriptor] as const,
          ),
        )
        const descriptors = [...memberComputerIds]
          .flatMap((computerId): ReadonlyArray<FleetComputerDescriptor> => {
            const isLocal = computerId === localComputer.computerId
            const pairing = pairedByComputer.get(computerId)
            const computer = isLocal ? localComputer : pairing?.peer
            const pointer = isLocal ? localPointer : pairing?.peerPointer
            const locationGeneration = generations.get(computerId)
            const certifiedMember = certified.members.get(computerId)
            if (certifiedMember === undefined) return []
            const { membershipFactId, membershipFactDigest } = certifiedMember
            if (
              (!isLocal && !pairing) ||
              !computer ||
              !pointer ||
              pointer.computerId !== computerId ||
              locationGeneration === undefined ||
              !computer.capabilities.includes("gateway")
            ) {
              const prior = described.get(computerId)
              return !isLocal &&
                prior !== undefined &&
                prior.membershipFactId === membershipFactId &&
                prior.membershipFactDigest === membershipFactDigest
                ? [prior]
                : []
            }
            return [
              {
                schemaVersion: FLEET_COMPUTER_DESCRIPTOR_SCHEMA_VERSION,
                computer: { computerId },
                displayName: computer.displayName,
                platform: computer.platform,
                capabilities: [...new Set(computer.capabilities)].sort(),
                gatewayOrigin: fleetOrigin(
                  origins.get(computerId) ?? pointer.url,
                ),
                pointerGeneration: pointer.epoch,
                locationGeneration,
                membershipFactId,
                membershipFactDigest,
                factAuthorEligible: true,
              },
            ]
          })
          .sort((left, right) =>
            left.computer.computerId.localeCompare(right.computer.computerId),
          )
        if (descriptors.length === 0) {
          return yield* Effect.fail(
            failure({
              code: "roster_empty",
              message:
                "No current same-owner gateway pointer is eligible for the fleet roster.",
              context,
            }),
          )
        }
        if (descriptors.length !== memberComputerIds.size) {
          return yield* Effect.fail(
            failure({
              code: "membership_frontier_incomplete",
              message:
                "An admitted Context membership fact lacks one exact descriptor, pointer, or same-owner pairing input.",
              context,
            }),
          )
        }
        const sharedOrigin = descriptors.find((descriptor, index) =>
          descriptors
            .slice(0, index)
            .some(
              ({ gatewayOrigin }) =>
                gatewayOrigin.origin === descriptor.gatewayOrigin.origin,
            ),
        )
        if (sharedOrigin !== undefined) {
          const sharing = descriptors
            .filter(
              ({ gatewayOrigin }) =>
                gatewayOrigin.origin === sharedOrigin.gatewayOrigin.origin,
            )
            .map(
              ({ displayName, computer }) =>
                `${displayName} (${computer.computerId})`,
            )
          return yield* Effect.fail(
            failure({
              code: "member_origin_shared",
              message: `${sharing.join(" and ")} name the same Gateway address ${sharedOrigin.gatewayOrigin.origin}; the roster waits until each computer publishes an address the others can reach.`,
              context,
            }),
          )
        }
        if (
          !descriptors.some(
            ({ computer }) => computer.computerId === localComputer.computerId,
          )
        ) {
          return yield* Effect.fail(
            failure({
              code: "fact_author_ineligible",
              message:
                "The local computer is not an eligible admitted Context fact author.",
              context,
            }),
          )
        }
        const revokedSpaceIds = new Set([
          ...deletedSpaceIds,
          ...(current?.roster.payload.revocations ?? []).flatMap(
            ({ subject }) =>
              subject.kind === "space" ? [subject.spaceId] : [],
          ),
        ])
        const fleetSpaces = [
          ...new Set([
            ...spaces.map(({ id }) => id),
            ...(current?.roster.payload.spaces ?? []).map(
              ({ spaceId }) => spaceId,
            ),
          ]),
        ]
          .filter((spaceId) => !revokedSpaceIds.has(spaceId))
          .map((spaceId) => ({ kind: "space" as const, spaceId }))
          .sort((left, right) => left.spaceId.localeCompare(right.spaceId))
        const revokedPairings = revokedPairingSources(devicePairings)
        const membershipFrontier = certified.frontier
        if (
          !descriptors.some(
            ({ computer }) =>
              computer.computerId ===
              membershipFrontier.sourceComputer.computerId,
          )
        )
          return yield* Effect.fail(
            failure({
              code: "membership_frontier_incomplete",
              message:
                "The named membership frontier source is not an admitted roster member.",
              context,
            }),
          )
        const fingerprint = sourceFingerprint({
          identity,
          fleet,
          computers: descriptors,
          spaces: fleetSpaces,
          revokedPairings,
          membershipFrontier,
        })
        const everPaired = yield* dependencies.pairings
          .listPairedComputers({ personId: context.contextIdentityId })
          .pipe(
            Effect.mapError((cause) =>
              failure({
                code: "authority_inputs_unavailable",
                message: "This computer's pairing records could not be read.",
                context,
                cause,
              }),
            ),
          )
        const pairedComputerIds = new Set([
          localComputer.computerId,
          ...everPaired.map(({ peer }) => peer.computerId),
        ])
        if (
          current !== null &&
          (currentIsFresh({ current, fingerprint, now }) ||
            currentCoversThisComputer({
              current,
              identity,
              computers: descriptors,
              revokedPairings,
              pairedComputerIds,
              spaces: fleetSpaces,
              deletedSpaceIds,
              now,
            }))
        ) {
          return {
            kind: "current",
            roster: current.roster,
            sourceFingerprint: fingerprint,
          }
        }
        const revision = (current?.acceptanceState.rosterRevision ?? 0) + 1
        const revocations = buildRevocations({
          current,
          computers: descriptors,
          spaces: fleetSpaces,
          deletedSpaceIds,
          revokedPairings,
          pairedComputerIds,
          nextRosterRevision: revision,
          now,
        })
        const currentRevocationSources = new Set(
          (current?.roster.payload.revocations ?? []).map(revocationSourceKey),
        )
        const nextRevocationSources = new Set(
          revocations.map(revocationSourceKey),
        )
        const revocationsChanged =
          currentRevocationSources.size !== nextRevocationSources.size ||
          [...nextRevocationSources].some(
            (source) => !currentRevocationSources.has(source),
          )
        const revocationRevision = revocationsChanged
          ? revision
          : (current?.acceptanceState.revocationRevision ?? 0)
        const payload = yield* decodeFleetRosterPayload({
          schemaVersion: FLEET_ROSTER_PAYLOAD_SCHEMA_VERSION,
          context: identity,
          revision,
          revocationRevision: Math.min(revocationRevision, revision),
          issuedAt,
          expiresAt,
          computers: descriptors,
          spaces: fleetSpaces,
          revocations,
          membershipFrontier,
        }).pipe(
          Effect.mapError((cause) =>
            failure({
              code: "roster_schema_invalid",
              message:
                "The derived fleet roster does not match its exact contract.",
              context,
              cause,
            }),
          ),
        )
        const payloadDigest = yield* fleetRosterPayloadDigest(payload).pipe(
          Effect.provideService(FleetEd25519Verifier, dependencies.crypto),
          Effect.mapError((cause) =>
            failure({
              code: "roster_signature_refused",
              message: "The fleet roster digest could not be computed.",
              context,
              cause,
            }),
          ),
        )
        const detached = yield* dependencies.computerKey.signingKeyPair().pipe(
          Effect.flatMap((pair) =>
            dependencies.sign({
              payload: fleetRosterSigningBytes(payload),
              privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
            }),
          ),
          Effect.map((signatureMultibase) => ({
            keyId: self.key.keyId,
            signatureMultibase,
          })),
          Effect.mapError((cause) =>
            failure({
              code: "roster_signature_refused",
              message: "The derived fleet roster could not be signed.",
              context,
              cause,
            }),
          ),
        )
        const roster = yield* decodeSignedFleetRoster({
          schemaVersion: SIGNED_FLEET_ROSTER_SCHEMA_VERSION,
          payload,
          payloadDigest,
          signature: {
            algorithm: "Ed25519",
            keyId: detached.keyId,
            signedPayloadSha256: payloadDigest,
            signatureMultibase: detached.signatureMultibase,
          },
        }).pipe(
          Effect.mapError((cause) =>
            failure({
              code: "roster_schema_invalid",
              message: "The signed fleet roster is not an exact contract.",
              context,
              cause,
            }),
          ),
        )
        const issued = yield* fleetRosterIssuedKind
          .encode({ roster, sourceFingerprint: fingerprint })
          .pipe(
            Effect.flatMap((value) =>
              dependencies.journal.commit({
                owner: context,
                kind: fleetRosterIssuedKind.kind,
                subject: FLEET_ROSTER_SUBJECT,
                idempotencyKey: `fleet-roster:${roster.payloadDigest}`,
                input: value,
                author: { kind: "runtime", for: context },
                decide: Effect.succeed([
                  {
                    kind: fleetRosterIssuedKind,
                    value,
                    changes: [],
                    causes: [],
                    content: [],
                  },
                ]),
              }),
            ),
            Effect.mapError((cause) =>
              failure({
                code: "roster_signature_refused",
                message:
                  "The newly signed fleet roster could not be recorded on the person's Context stream.",
                context,
                cause,
              }),
            ),
          )
        if (issued.entries.length !== 1)
          return yield* Effect.fail(
            failure({
              code: "roster_signature_refused",
              message: "The issued fleet roster recorded no single entry.",
              context,
            }),
          )
        yield* dependencies.announceIssued
        return { kind: "issued", roster, sourceFingerprint: fingerprint }
      }),
  })
  return service
}

export const fleetRosterServiceLayer = Layer.effect(
  FleetRosterService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return makeFleetRosterService({
      apps: yield* OuterAppsRepository,
      identities: yield* ContextIdentityPersistenceRepository,
      pairings: yield* OuterComputerPairingRepository,
      spaces: yield* OuterSpacesRepository,
      members: yield* PersonMembers,
      computerKey: yield* ComputerKeyService,
      sign: (yield* FleetRosterCrypto).signEd25519,
      repository: yield* FleetRosterRepository,
      journal: yield* Journal,
      facts: yield* FleetFactRepository,
      authors: yield* CertifiedComputerAuthorLifecycle,
      crypto: yield* FleetEd25519Verifier,
      announceIssued: announceFleetChange(database, "certified"),
    })
  }),
)
