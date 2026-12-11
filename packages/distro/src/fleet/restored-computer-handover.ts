import {
  currentComputerMember,
  type ContextIdentityRef,
  personRef,
} from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  COMPUTER_PAIR_HANDOVER_STATEMENT_VERSION,
  type ComputerPairHandoverStatement,
  type ComputerPeer,
} from "@outer/gate/contracts/computer-pairing"
import {
  loadOrCreateLocalComputerIdentity,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Clock, Effect, FileSystem, Layer, Option, Path } from "effect"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { outerContextIdentities } from "#outer/database/context-identity-schema"
import {
  readRestoredSourceKey,
  readRestoreHandovers,
  readSubstrateRestorePending,
  type RestoreHandover,
  type RestoredSourceKeySchema,
  type SubstrateRestorePending,
  SUBSTRATE_RESTORE_PENDING_FILENAME,
  SUBSTRATE_RESTORE_SOURCE_KEY_FILENAME,
  writeReplacedComputer,
  writeRestoredFrom,
  writeRestoreHandovers,
} from "#outer/database/substrate-restore-admission"
import {
  PersonMembers,
  signContextMemberPossession,
  signContextMemberRecord,
} from "#outer/fleet/person-members"
import { Journal } from "#outer/journal/journal"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import {
  COMPUTERS_SUBJECT,
  computerRemovedKind,
  fleetPairId,
} from "#outer/computers/computer-journal"
import { ComputerAddresses } from "#outer/computers/computer-addresses"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { machineIdHashFor, readMachineId } from "#outer/computers/machine-id"
import {
  ComputerKeyService,
  computerStatementBytes,
} from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { signedLocalLocationBinding } from "#outer/users/services/local-context-provisioning"
import * as Crypto from "@outer/utils/crypto"

type RestoredFrom = typeof RestoredSourceKeySchema.Type

const pendingRestore = (substrateRoot: string) =>
  readSubstrateRestorePending(substrateRoot).pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      (cause) => cause.code === "substrate_restore_recovery_required",
      () => Effect.succeed(Option.none<SubstrateRestorePending>()),
    ),
  )

const takeThePersonsPlace = (input: {
  readonly owner: ContextIdentityRef
  readonly restoredFrom: RestoredFrom | undefined
  readonly at: string
}) =>
  Effect.gen(function* () {
    const members = yield* PersonMembers
    const keys = yield* ComputerKeyService
    const random = yield* Crypto.Crypto
    const current = yield* keys.current()
    const computer = yield* (yield* LocalComputerIdentity).named()
    const view = yield* members.view(input.owner)
    const sourceStanding =
      input.restoredFrom === undefined
        ? undefined
        : view.standings.find(
            (standing) =>
              standing.member.kind === "computer" &&
              standing.member.computerId === input.restoredFrom!.computerId &&
              standing.key.keyId === input.restoredFrom!.keyId,
          )
    const source =
      input.restoredFrom === undefined
        ? undefined
        : currentComputerMember(view, input.restoredFrom.computerId)
    if (
      currentComputerMember(view, current.computer.computerId) === undefined
    ) {
      if (
        input.restoredFrom === undefined ||
        source === undefined ||
        source.key.keyId !== input.restoredFrom.keyId
      )
        return "not_vouched" as const
      const key = {
        keyId: current.computerKey.keyId,
        algorithm: "Ed25519",
        publicKeyMultibase: current.computerKey.publicKeyMultibase,
      } as const
      const signed = yield* signContextMemberRecord({
        contextIdentityId: input.owner.contextIdentityId,
        record: {
          kind: "voucher",
          voucherId: `voucher:${yield* random.randomUUIDv4}`,
          member: { kind: "computer", computerId: current.computer.computerId },
          key,
          name: computer.name,
          signedAt: input.at,
          signerKeyId: input.restoredFrom.keyId,
        } as const,
        privateKeyPkcs8Base64Url: input.restoredFrom.privateKeyPkcs8Base64Url,
      })
      const possession = yield* signContextMemberPossession({
        contextIdentityId: input.owner.contextIdentityId,
        computerId: current.computer.computerId,
        key,
        signerKeyId: input.restoredFrom.keyId,
        privateKeyPkcs8Base64Url: (yield* keys.signingKeyPair())
          .privateKeyPkcs8Base64Url,
      })
      yield* members.admit(input.owner, [{ ...signed, possession }])
    }
    const replacedSource = source ?? sourceStanding
    if (replacedSource !== undefined) {
      const updatedView = yield* members.view(input.owner)
      const exclusions =
        source !== undefined
          ? yield* members.remove(input.owner, source.key.keyId)
          : updatedView.applied.filter(
              (record) =>
                record.kind === "exclusion" &&
                record.keyId === replacedSource.key.keyId,
            )
      const signedMembers = [
        ...updatedView.applied.filter(
          (record) =>
            record.kind === "voucher" &&
            record.member.kind === "computer" &&
            record.member.computerId === current.computer.computerId &&
            record.key.keyId === current.computerKey.keyId,
        ),
        ...exclusions,
      ]
      const successor = yield* restoredPeer
      const pairId = `computer-restored:${replacedSource.member.kind === "computer" ? replacedSource.member.computerId : ""}`
      const value = yield* computerRemovedKind.encode({
        pairId,
        computer: {
          ...successor.identity,
          computerId:
            replacedSource.member.kind === "computer"
              ? replacedSource.member.computerId
              : successor.identity.computerId,
          displayName: replacedSource.name,
          createdAt: replacedSource.since,
          updatedAt: input.at,
        },
        keyId: replacedSource.key.keyId,
        reason: "replaced",
        members: signedMembers,
      })
      yield* (yield* Journal).commit({
        owner: input.owner,
        kind: computerRemovedKind.kind,
        subject: COMPUTERS_SUBJECT,
        idempotencyKey: `computer-removed:${pairId}:${current.computer.computerId}`,
        input: value,
        author: { kind: "runtime", personId: input.owner.contextIdentityId },
        decide: Effect.succeed([
          {
            kind: computerRemovedKind,
            value,
            changes: [],
            causes: [],
            content: [],
          },
        ]),
      })
    }
    return "vouched" as const
  })

const liveHere = (input: {
  readonly owner: ContextIdentityRef
  readonly sourceComputerId: string
  readonly at: string
}) =>
  Effect.gen(function* () {
    const identities = yield* ContextIdentityPersistenceRepository
    const keys = yield* ComputerKeyService
    const current = yield* keys.current()
    const home = (yield* identities.listLocationBindings(input.owner)).find(
      (binding) =>
        binding.status === "authoritative" &&
        binding.location.kind === "local" &&
        binding.location.homeComputer.computerId === input.sourceComputerId,
    )
    if (home === undefined || home.location.kind !== "local") return
    const successor = yield* signedLocalLocationBinding({
      identity: input.owner,
      homeComputerId: current.computer.computerId,
      localAuthBindingRef: home.location.localAuthBindingRef,
      now: input.at,
      succeeds: home,
    })
    yield* identities.appendLocationBinding({ binding: successor })
    yield* identities.activateLocationBinding({
      bindingId: successor.bindingId,
      activatedAt: input.at,
    })
  })

const restoredPeer = Effect.gen(function* () {
  const lease = yield* SubstrateLeaseService
  const keys = yield* ComputerKeyService
  const current = yield* keys.current()
  const computer = yield* loadOrCreateLocalComputerIdentity({
    substrateRoot: lease.hold.substrateRoot,
    identityRoot: lease.hold.identityRoot,
  }).pipe(Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)))
  const addresses = yield* Effect.serviceOption(ComputerAddresses)
  const firstContact = Option.isSome(addresses)
    ? (yield* addresses.value.current).find(
        (address) =>
          address.advertised && address.trust !== "pinned-certificate",
      )
    : undefined
  return {
    identity: computer,
    computerKey: current.computerKey,
    recipientKey: current.recipientKey,
    gatewayUrl: firstContact?.url ?? null,
  } satisfies ComputerPeer
})

const signHandovers = (input: {
  readonly restoredFrom: RestoredFrom
  readonly pairs: ReadonlyArray<GatewayPairedComputer>
  readonly restoredAt: string
  readonly at: string
}) =>
  Effect.gen(function* () {
    const lease = yield* SubstrateLeaseService
    const keys = yield* ComputerKeyService
    const crypto = yield* FleetRosterCrypto
    const verifier = yield* FleetEd25519Verifier
    const successor = yield* restoredPeer
    const kept = Option.getOrElse(
      yield* readRestoreHandovers(lease.hold.substrateRoot).pipe(
        Effect.orElseSucceed(() =>
          Option.none<ReadonlyArray<RestoreHandover>>(),
        ),
      ),
      (): ReadonlyArray<RestoreHandover> => [],
    ).filter(
      (handover) =>
        handover.statement.successor.identity.computerId ===
        successor.identity.computerId,
    )
    if (kept.length > 0) return kept.length
    const machineId = yield* readMachineId
    const handovers: Array<RestoreHandover> = []
    for (const pair of input.pairs) {
      const statement: ComputerPairHandoverStatement = {
        schemaVersion: COMPUTER_PAIR_HANDOVER_STATEMENT_VERSION,
        pairId: pair.pairId,
        successorPairId: yield* fleetPairId({
          personId: pair.personId,
          self: { computerId: pair.peer.computerId, keyId: pair.peerKey.keyId },
          peer: successor,
        }),
        personId: pair.personId,
        replaced: {
          computerId: input.restoredFrom.computerId,
          keyId: input.restoredFrom.keyId,
        },
        successor,
        machineIdHash: Option.isSome(machineId)
          ? yield* machineIdHashFor({
              sha256: verifier.sha256,
              contextIdentityId: pair.personId,
              machineId: machineId.value,
            })
          : null,
        peer: { computerId: pair.peer.computerId, keyId: pair.peerKey.keyId },
        restoredAt: input.restoredAt,
        issuedAt: input.at,
      }
      handovers.push({
        statement,
        replacedSignature: yield* crypto.signEd25519({
          payload: computerStatementBytes(statement),
          privateKeyPkcs8Base64Url: input.restoredFrom.privateKeyPkcs8Base64Url,
        }),
        successorSignature: yield* keys.sign(statement),
      })
    }
    yield* writeRestoreHandovers({
      substrateRoot: lease.hold.substrateRoot,
      handovers,
    })
    return handovers.length
  })

export const handOverRestoredComputer = Effect.gen(function* () {
  const lease = yield* SubstrateLeaseService
  const pending = yield* pendingRestore(lease.hold.substrateRoot)
  if (Option.isNone(pending)) return Option.none()
  const fileSystem = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const database = yield* SqliteGatewayDatabase
  const pairings = yield* OuterComputerPairingRepository
  const at = new Date(yield* Clock.currentTimeMillis).toISOString()
  const restoredFrom = Option.getOrUndefined(
    yield* readRestoredSourceKey(lease.hold.substrateRoot),
  )
  const sourceComputerId =
    pending.value.sourceComputerId ?? restoredFrom?.computerId
  const people = yield* database.db
    .select({ contextIdentityId: outerContextIdentities.contextIdentityId })
    .from(outerContextIdentities)
    .all()
  const notVouched: Array<string> = []
  for (const { contextIdentityId } of people) {
    const owner = personRef(contextIdentityId)
    const placed = yield* takeThePersonsPlace({ owner, restoredFrom, at })
    if (placed === "not_vouched") notVouched.push(contextIdentityId)
    else if (sourceComputerId !== undefined)
      yield* liveHere({ owner, sourceComputerId, at })
  }
  const pairs = yield* pairings.listActivePairedComputers()
  const handedOver =
    restoredFrom === undefined
      ? 0
      : yield* signHandovers({
          restoredFrom,
          pairs: pairs.filter((pair) => !notVouched.includes(pair.personId)),
          restoredAt: pending.value.restoredAt,
          at,
        })
  for (const pair of pairs)
    yield* pairings.upsertPairedComputer({
      ...pair,
      status: "revoked",
      updatedAt: at,
      revokedAt: at,
    })
  if (sourceComputerId !== undefined)
    yield* writeReplacedComputer({
      substrateRoot: lease.hold.substrateRoot,
      computerId: sourceComputerId,
    })
  yield* writeRestoredFrom({
    substrateRoot: lease.hold.substrateRoot,
    computerId: sourceComputerId,
    backupTakenAt: pending.value.backupTakenAt,
  })
  yield* fileSystem.remove(
    path.join(lease.hold.substrateRoot, SUBSTRATE_RESTORE_SOURCE_KEY_FILENAME),
    { force: true },
  )
  yield* fileSystem.remove(
    path.join(lease.hold.substrateRoot, SUBSTRATE_RESTORE_PENDING_FILENAME),
  )
  return Option.some({
    restoredFrom: sourceComputerId ?? null,
    computerId: lease.hold.computerId,
    people: people.length,
    notVouched,
    pairingsEnded: pairs.map((pair) => pair.peer.computerId),
    handovers: handedOver,
  })
})
