import type { FleetSpaceCredentialEnvelopeV2 } from "@outer/gate/contracts/fleet-space-credential"
import {
  type ContextMemberView,
  currentContextMembers,
  personRef,
} from "@outer/gate/contracts/context-identity"
import {
  FLEET_CREDENTIAL_RECIPIENT_VERSION,
  type FleetCredentialRecipient,
  FleetCredentialRecipientSchema,
  type FleetCredentialRecipientRef,
} from "@outer/gate/contracts/fleet-space-credential-custody"
import {
  fleetOwnerFactScope,
  FleetEd25519Verifier,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import {
  openForRecipient,
  recipientKeyFingerprint,
} from "#outer/crypto/recipient-sealed-envelope"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { PersonMembers } from "#outer/fleet/person-members"
import { Journal } from "#outer/journal/journal-service"
import { readJournalEntries } from "#outer/journal/record-reads"
import {
  commitCredentialRecord,
  credentialRecipientKindOf,
  credentialRecipientRecordRef,
  credentialSigningKey,
  credentialStage,
  custodyExpiresAt,
  FleetCredentialCustodyError,
  refuseFleetCredential,
} from "#outer/fleet/space-credential-fact-admission"

type HeldKey = {
  readonly factId: string
  readonly record: FleetCredentialRecipient
}

const decodeRecipient = Schema.decodeUnknownEffect(
  FleetCredentialRecipientSchema,
  { onExcessProperty: "error" },
)

const midpoint = (issuedAt: string, expiresAt: string) =>
  new Date((Date.parse(issuedAt) + Date.parse(expiresAt)) / 2).toISOString()

type ChainLink = {
  readonly factId: string
  readonly record: {
    readonly previousFactId: string | null
    readonly status: string
    readonly issuedAt: string
  }
}

export const credentialChain = <A extends ChainLink>(input: {
  readonly entries: ReadonlyArray<A>
  readonly generationOf: (entry: A) => number
  readonly follows: (entry: A, previous: A) => boolean
  readonly eligible?: (entry: A) => boolean
}): ReadonlyArray<A> => {
  const byFactId = new Map(input.entries.map((entry) => [entry.factId, entry]))
  const previousOf = (entry: A) =>
    entry.record.previousFactId === null
      ? undefined
      : byFactId.get(entry.record.previousFactId)
  const rooted = new Map<string, boolean>()
  const rootedAt = (tip: A) => {
    const path: Array<A> = []
    let step = tip
    let result = rooted.get(step.factId)
    while (result === undefined) {
      path.push(step)
      const previous = previousOf(step)
      if (step.record.previousFactId === null)
        result = input.generationOf(step) === 1
      else if (
        previous === undefined ||
        input.generationOf(step) !== input.generationOf(previous) + 1 ||
        !input.follows(step, previous)
      )
        result = false
      else {
        step = previous
        result = rooted.get(step.factId)
      }
    }
    for (const visited of path) rooted.set(visited.factId, result)
    return result
  }
  const preferred = (left: A, right: A) =>
    input.generationOf(right) - input.generationOf(left) ||
    Number(right.record.status === "revoked") -
      Number(left.record.status === "revoked") ||
    compareCanonicalText(right.record.issuedAt, left.record.issuedAt) ||
    compareCanonicalText(left.factId, right.factId)
  let head: A | undefined
  for (const entry of input.entries)
    if (
      rootedAt(entry) &&
      (input.eligible === undefined || input.eligible(entry)) &&
      (head === undefined || preferred(entry, head) < 0)
    )
      head = entry
  const chain: Array<A> = []
  while (head !== undefined) {
    chain.push(head)
    head = previousOf(head)
  }
  return chain.toReversed()
}

const computersIn = (view: ContextMemberView) =>
  currentContextMembers(view).flatMap((standing) =>
    standing.member.kind === "computer"
      ? [
          {
            computerId: standing.member.computerId,
            publicKeyMultibase: standing.key.publicKeyMultibase,
          },
        ]
      : [],
  )

export const recipientRefOf = (
  entry: HeldKey,
): FleetCredentialRecipientRef => ({
  computer: entry.record.computer,
  keyFactId: entry.factId,
  keyFingerprint: entry.record.fingerprint,
  keyGeneration: entry.record.generation,
  certificateFrontierId: entry.record.certificateFrontierId,
  certificateFingerprint: entry.record.certificateFingerprint,
  certificateGeneration: entry.record.certificateGeneration,
})

const makeFleetSpaceCredentialRecipientKey = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const local = yield* LocalComputerIdentity
  const computerKey = yield* ComputerKeyService
  const verifier = yield* FleetEd25519Verifier
  const journal = yield* Journal
  const members = yield* PersonMembers
  const turn = yield* Semaphore.make(1)
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((at) => new Date(at).toISOString()),
  )
  const recipientMaterial = computerKey.recipientKeyPair().pipe(
    Effect.flatMap((pair) =>
      recipientKeyFingerprint(pair.publicKey).pipe(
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

  const heldKeys = (owner: FleetOwnerRef, computerId?: string) =>
    Effect.gen(function* () {
      const entries = yield* readJournalEntries({
        database,
        scope: fleetOwnerFactScope(owner),
        groups: ["fleet_trust"],
        recordSchemaVersions: [
          credentialRecipientKindOf(owner).recordSchemaVersion,
        ],
        ...(computerId === undefined
          ? {}
          : { subject: credentialRecipientRecordRef(computerId) }),
      })
      const byComputer = new Map<string, Array<HeldKey>>()
      for (const entry of entries) {
        const record = yield* decodeRecipient(entry.value)
        const held = byComputer.get(record.computer.computerId) ?? []
        held.push({ factId: entry.entryId, record })
        byComputer.set(record.computer.computerId, held)
      }
      return byComputer
    }).pipe(credentialStage("recipient_key_records"))

  const chainOf = (held: ReadonlyArray<HeldKey>) =>
    credentialChain({
      entries: held,
      generationOf: (key) => key.record.generation,
      follows: () => true,
    })

  const chains = (owner: FleetOwnerRef, computerId?: string) =>
    heldKeys(owner, computerId).pipe(
      Effect.map(
        (byComputer) =>
          new Map(
            [...byComputer].map(([computer, held]) => [
              computer,
              chainOf(held),
            ]),
          ),
      ),
    )

  const current = (owner: FleetOwnerRef, computerId: string) =>
    chains(owner, computerId).pipe(
      Effect.map((byComputer) => byComputer.get(computerId)?.at(-1) ?? null),
    )

  const usable = (entry: HeldKey, at: string) =>
    entry.record.status === "active" && entry.record.expiresAt > at

  const liveKeys = (owner: FleetOwnerRef) =>
    Effect.gen(function* () {
      const live = new Map<string, string>()
      const take = (view: ContextMemberView) =>
        Effect.forEach(
          computersIn(view),
          (member) =>
            verifier
              .sha256(new TextEncoder().encode(member.publicKeyMultibase))
              .pipe(
                Effect.map((fingerprint) => {
                  live.set(member.computerId, fingerprint)
                }),
              ),
          { discard: true },
        )
      if (owner.kind === "context_identity") {
        yield* take(yield* members.view(owner))
        return live
      }
      for (const member of yield* currentCollectiveMembers(
        database,
        owner.collectiveContextId,
      )) {
        const view = yield* members
          .view(personRef(member.contextIdentityId))
          .pipe(Effect.option)
        if (Option.isSome(view)) yield* take(view.value)
      }
      return live
    }).pipe(credentialStage("recipient_owner_computers"))

  const currentComputers = (owner: FleetOwnerRef) =>
    liveKeys(owner).pipe(Effect.map((live) => new Set(live.keys())))

  const ofLiveKey = (entry: HeldKey, live: ReadonlyMap<string, string>) =>
    live.get(entry.record.computer.computerId) ===
    entry.record.certificateFingerprint

  const liveHead = (
    held: ReadonlyArray<HeldKey>,
    live: ReadonlyMap<string, string>,
    at: string,
  ) => {
    const head = credentialChain({
      entries: held,
      generationOf: (key) => key.record.generation,
      follows: () => true,
      eligible: (entry) => ofLiveKey(entry, live),
    }).at(-1)
    return head !== undefined && usable(head, at) ? head : undefined
  }

  const recipients = (owner: FleetOwnerRef) =>
    Effect.gen(function* () {
      const at = yield* now
      const live = yield* liveKeys(owner)
      return [...(yield* heldKeys(owner)).values()]
        .flatMap((held) => {
          const head = liveHead(held, live, at)
          return head === undefined ? [] : [recipientRefOf(head)]
        })
        .toSorted((left, right) =>
          compareCanonicalText(
            left.computer.computerId,
            right.computer.computerId,
          ),
        )
    })

  const names = (entry: HeldKey, recipient: FleetCredentialRecipientRef) =>
    canonicalJson(recipientRefOf(entry)) === canonicalJson(recipient)

  const resolve = (
    owner: FleetOwnerRef,
    recipient: FleetCredentialRecipientRef,
  ) =>
    Effect.gen(function* () {
      const entry = liveHead(
        (yield* heldKeys(owner, recipient.computer.computerId)).get(
          recipient.computer.computerId,
        ) ?? [],
        yield* liveKeys(owner),
        yield* now,
      )
      if (entry === undefined || !names(entry, recipient))
        return yield* refuseFleetCredential()
      return entry.record
    })

  const sealedTo = (
    owner: FleetOwnerRef,
    recipient: FleetCredentialRecipientRef,
  ) =>
    Effect.gen(function* () {
      const chain =
        (yield* chains(owner, recipient.computer.computerId)).get(
          recipient.computer.computerId,
        ) ?? []
      const entry = chain.find((held) => held.factId === recipient.keyFactId)
      if (
        entry === undefined ||
        entry.record.status !== "active" ||
        !names(entry, recipient)
      )
        return yield* refuseFleetCredential()
      return entry.record
    })

  return {
    current,
    computers: currentComputers,
    recipients,
    resolve,
    ensure: (owner: FleetOwnerRef) =>
      turn
        .withPermits(1)(
          Effect.gen(function* () {
            const computer = yield* local.current()
            const at = yield* now
            const material = yield* recipientMaterial.pipe(
              credentialStage("recipient_key_material"),
            )
            const prior = yield* current(owner, computer.computerId)
            const signing = yield* credentialSigningKey.pipe(
              Effect.provideService(ComputerKeyService, computerKey),
              Effect.provideService(FleetEd25519Verifier, verifier),
              credentialStage("recipient_signing_key"),
            )
            if (
              prior !== null &&
              usable(prior, at) &&
              prior.record.fingerprint === material.fingerprint &&
              prior.record.certificateFingerprint === signing.fingerprint &&
              prior.record.certificateFrontierId === signing.keyId &&
              at < midpoint(prior.record.issuedAt, prior.record.expiresAt)
            )
              return recipientRefOf(prior)
            const record = yield* Schema.decodeUnknownEffect(
              FleetCredentialRecipientSchema,
            )({
              schemaVersion: FLEET_CREDENTIAL_RECIPIENT_VERSION,
              owner,
              computer,
              generation: (prior?.record.generation ?? 0) + 1,
              previousFactId: prior?.factId ?? null,
              status: "active",
              fingerprint: material.fingerprint,
              publicKey: material.publicKey,
              certificateFrontierId: signing.keyId,
              certificateFingerprint: signing.fingerprint,
              certificateGeneration: signing.generation,
              issuedAt: at,
              expiresAt: custodyExpiresAt(at),
            }).pipe(credentialStage("recipient_record_schema"))
            const factId = yield* commitCredentialRecord({
              kind: credentialRecipientKindOf(owner),
              owner,
              subject: credentialRecipientRecordRef(computer.computerId),
              value: record,
              causes: prior === null ? [] : [prior.factId],
            }).pipe(
              Effect.provideService(Journal, journal),
              Effect.provideService(FleetEd25519Verifier, verifier),
            )
            return recipientRefOf({ factId, record })
          }),
        )
        .pipe(credentialStage("recipient_ensure")),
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
        yield* sealedTo(header.owner, header.recipient)
        const material = yield* recipientMaterial
        if (material.fingerprint !== header.recipient.keyFingerprint)
          return yield* refuseFleetCredential()
        return yield* openForRecipient({
          privateKey: material.privateKey,
          parameters: input.envelope.parameters,
          ciphertext: input.envelope.ciphertext,
          keyDerivationInfo: input.keyDerivationInfo,
          authenticatedData: input.authenticatedData,
        })
      }).pipe(
        Effect.mapError(
          (cause) =>
            new FleetCredentialCustodyError({
              message: "The exact recipient envelope could not be opened.",
              cause,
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
