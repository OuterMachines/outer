import { ComputerAway } from "#outer/lead/computer-away"
import { readComputerReport } from "#outer/fleet/computer-reports"
import { managedPairingDenial } from "@outer/gate/contracts/managed-policy"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import {
  localComputerSyncCatchingUp,
  localComputerSyncFaults,
  localSyncFaultTaskPage,
  resyncComputerTasks,
} from "#outer/lead/task-sync-faults"
import { refreshStatusForOwner } from "#outer/lead/computer-status-object"
import { intakeBehind } from "#outer/lead/lead-intake-signals"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { GatewayEventBus, GatewayRequestAuth } from "@outer/gate"
import {
  type ContextIdentityRef,
  type ContextMemberRecord,
  type ContextMemberView,
  currentComputerMember,
  currentContextMembers,
  LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
  personRef,
} from "@outer/gate/contracts/context-identity"
import {
  contextMemberView,
  ContextMembersError,
  mergeContextIdentities,
} from "@outer/gate/contracts/context-members"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import type { ComputerIdentity } from "@outer/gate/contracts/computer-identity"
import {
  COMPUTER_PAIR_APPROVAL_STATEMENT_VERSION,
  COMPUTER_PAIR_HANDOVER_ANSWER_VERSION,
  COMPUTER_PAIR_HANDOVER_DELIVERY_LIFETIME_MS,
  COMPUTER_PAIR_HANDOVER_STATEMENT_VERSION,
  type ComputerPairHandoverAnswer,
  type ComputerPairHandoverInput,
  type ComputerPairHandoverRefusalReason,
  type ComputerPairHandoverResult,
  COMPUTER_PAIR_REQUEST_STATEMENT_VERSION,
  COMPUTER_PAIR_STATUS_STATEMENT_VERSION,
  COMPUTER_PAIR_REQUEST_LIFETIME_MS,
  type ComputerRemoveResult,
  ComputerRemoveResultSchema,
  type ComputerJoinStatus,
  type ComputerKey,
  type ComputerMemberVoucher,
  type ComputerPairApproval,
  type ComputerPairingInfo,
  ComputerPairingInfoSchema,
  type ComputerPairingOverview,
  ComputerPairingService,
  ComputerPairAcceptedSchema,
  ComputerPairRequestCreatedSchema,
  type ComputerPairRequestStatement,
  type ComputerPairRequestInput,
  ComputerPairStatusSchema,
  type ComputerPeer,
  type PairedComputer,
  type PairedComputerApproval,
  PEER_PROTOCOL_RANGE_HEADER,
  type SignedComputerPairApproval,
} from "@outer/gate/contracts/computer-pairing"
import { outerComputerNames } from "@outer/gate/contracts/private-network"
import {
  loadOrCreateLocalComputerIdentity,
  ProvisionedComputerPlace,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import {
  PEER_PROTOCOL_ANSWERED_RANGE,
  pairedComputerUpdate,
  whenPeerHeardNewer,
} from "#outer/fleet/peer-protocol"
import { olderComputerUpdateState } from "#outer/fleet/older-computer-updates"
import { OwnOuterUpdater } from "#outer/fleet/own-outer-updater"
import { ComputerServiceCalls } from "#outer/fleet/computer-services"
import { gatewayUpdateProbation } from "#outer/gateway/update-probation"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  Cause,
  Clock,
  Config,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  FileSystem,
  Layer,
  type Types,
  Option,
  Path,
  PubSub,
  Schema,
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import {
  PairingCodeRefused,
  pairingCodePerson,
  pairingCodeRequired,
  redeemedWhile,
  redeemPairingCode,
} from "#outer/pairing/device-pairings"
import { PairingCodeRefusalCodeSchema } from "@outer/gate/contracts/device-pairing"
import { appComputerVoucherRefusal } from "#outer/apps/app-computer-voucher"
import { OuterAppsRepository } from "#outer/apps/repository"
import {
  ContextIdentityPersistenceError,
  ContextIdentityPersistenceRepository,
} from "#outer/database/context-identity-repository"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import type {
  GatewayComputerPairRequestRecord,
  GatewayPairedComputer,
} from "#outer/gateway/http/types"
import { Journal } from "#outer/journal/journal"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import {
  COMPUTERS_SUBJECT,
  type ComputerRemovedReason,
  CARRIED_MEMBERS_MAX,
  computerAddedKind,
  computerRemovedFromPerson,
  computerRemovedHere,
  computerRemovedKind,
  fleetPairId,
} from "#outer/computers/computer-journal"
import { RemovedByLead } from "#outer/computers/removed-by-lead"
import { RevokedPeerContact } from "#outer/computers/revoked-peer-contact"
import { RestoredHandoverWakes } from "#outer/computers/restored-computer-rejoin"
import { machineIdHashFor, readMachineId } from "#outer/computers/machine-id"
import {
  advertisedAddress,
  ComputerAddresses,
  phoneRoutes,
} from "#outer/computers/computer-addresses"
import {
  ComputerKeyService,
  computerStatementBytes,
  verifyComputerStatement,
} from "#outer/computers/computer-key"
import {
  firstContactCandidates,
  type FirstContactTarget,
  resolveFirstContact,
} from "#outer/computers/first-contact"
import {
  firstContactComputerAddresses,
  holdPeerComputerAddresses,
  localComputerAddresses,
  unrecognizedByPair,
  verifyPeerComputerAddresses,
} from "#outer/computers/computer-address-exchange"
import {
  PersonMembers,
  signContextMemberPossession,
} from "#outer/fleet/person-members"
import {
  PeerDial,
  type PeerConnectOptions,
  type PeerTls,
} from "#outer/fleet/peer-dial"
import { memberRecordedEntry } from "#outer/fleet/member-records"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import { computerReadiness } from "#outer/fleet/computer-readiness"
import { signedLocalLocationBinding } from "#outer/users/services/local-context-provisioning"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { createRuntimeEvent } from "#outer/runtime/events"
import { statusViewsOf } from "#outer/lead/computer-status-object"
import { LeadFeedMembers } from "#outer/lead/lead-feed-members"
import { followJoinedLead, LeadConnections } from "#outer/lead/lead-connections"
import { LeadRecordSender } from "#outer/lead/lead-record-sender"
import { canonicalJson } from "@outer/utils/canonical-json"
import { OuterUsersRepository } from "#outer/users/repository"
import * as Crypto from "@outer/utils/crypto"

export class ComputerPairingError extends Data.TaggedError(
  "ComputerPairingError",
)<{
  readonly code:
    | "not_authorized"
    | "refused"
    | "unreachable"
    | "already_owned"
    | "voucher_refused"
    | "not_found"
  readonly message: string
  readonly peerAnswer?: string
  readonly answeredStatus?: number
  readonly cause?: unknown
}> {}

export const isComputerPairingError = (
  cause: unknown,
): cause is ComputerPairingError => cause instanceof ComputerPairingError

export class ComputerPairHandoverUnauthenticated extends Data.TaggedError(
  "ComputerPairHandoverUnauthenticated",
)<{}> {}

export class ComputerPairHandoverUnavailable extends Data.TaggedError(
  "ComputerPairHandoverUnavailable",
)<{ readonly reason: string }> {}

const REFUSED_MEMBER_RECORDS: ReadonlySet<string> = new Set([
  "context_identity_members_invalid",
  "context_identity_record_mismatch",
  "schema_refused",
])

const HANDOVER_ISSUE_SKEW_MS = 60_000

const refuse = (code: ComputerPairingError["code"], message: string) =>
  Effect.fail(new ComputerPairingError({ code, message }))

const STATEMENT_FRESHNESS_MS = COMPUTER_PAIR_REQUEST_LIFETIME_MS
const PEER_ANSWER_WITHIN = "10 seconds"
const REMOVED_COMPUTER_RETOLD_AFTER_MS = 60_000
const UPDATE_SPOOL_FOLDER = "update-spool"
const UPDATE_NOW_REQUEST = "update-now.request"
const UPDATE_NOW_ANSWER = "update-now.answer"
const UPDATE_SPOOL_LOOKS_EVERY = "1 second"

const peerResponseSchema = <A, I>(data: Schema.Codec<A, I>) =>
  Schema.Struct({ ok: Schema.Literal(true), data })

const PeerPairingCodeRefusalSchema = Schema.Struct({
  code: PairingCodeRefusalCodeSchema,
  message: Schema.String,
})

const PeerVoucherRefusalSchema = Schema.Struct({
  code: Schema.Literal("voucher_refused"),
  message: Schema.String,
})

const PEER_ANSWER_MOST_CHARACTERS = 300

const CODE_LOOKUP_ABSENT_STATUSES: ReadonlySet<number> = new Set([
  401, 404, 405,
])

const PEER_ANSWER_QUOTES: ReadonlySet<string> = new Set([
  '"',
  "\u00ab",
  "\u00bb",
  "\u201c",
  "\u201d",
  "\u201e",
  "\u201f",
  "\u2033",
  "\u275d",
  "\u275e",
  "\u301d",
  "\u301e",
  "\uff02",
])

const unprintedInAnswer = (codePoint: number) =>
  codePoint < 0x20 ||
  (codePoint >= 0x7f && codePoint <= 0x9f) ||
  (codePoint >= 0x200b && codePoint <= 0x200f) ||
  (codePoint >= 0x2028 && codePoint <= 0x202e) ||
  (codePoint >= 0x2060 && codePoint <= 0x206f) ||
  codePoint === 0xfeff

const peerAnswerShown = (message: string) => {
  const flat = Array.from(message, (character) =>
    unprintedInAnswer(character.codePointAt(0) ?? 0)
      ? " "
      : PEER_ANSWER_QUOTES.has(character)
        ? "'"
        : character,
  )
    .join("")
    .replace(/\s+/g, " ")
    .trim()
  const characters = Array.from(flat)
  return characters.length <= PEER_ANSWER_MOST_CHARACTERS
    ? flat
    : `${characters
        .slice(0, PEER_ANSWER_MOST_CHARACTERS - 1)
        .join("")
        .trimEnd()}\u2026`
}

const PeerRefusalSchema = Schema.Struct({
  code: Schema.Literal("refused"),
  message: Schema.String,
})

function peerOf(pair: GatewayPairedComputer): ComputerPeer {
  return {
    identity: pair.peer,
    computerKey: pair.peerKey,
    recipientKey: pair.peerRecipientKey,
    gatewayUrl: pair.peerGatewayUrl,
  }
}

function pairedComputer(pair: GatewayPairedComputer): PairedComputer {
  const addresses = pair.peerAddresses ?? null
  return {
    pairId: pair.pairId,
    computer: peerOf(pair),
    approval: pair.approval,
    status: pair.status === "active" ? "active" : "removed",
    pairedAt: pair.createdAt,
    removedAt: pair.revokedAt,
    ...(addresses === null ? {} : { addresses }),
  }
}

function reachedAt(pair: GatewayPairedComputer) {
  const addresses = pair.peerAddresses?.payload.addresses ?? []
  return (
    addresses.find((address) => address.trust !== "none")?.url ??
    addresses[0]?.url ??
    pair.peerGatewayUrl
  )
}

function pinnedConnection(tls: PeerTls): PeerConnectOptions {
  return { tls }
}

function addressUrl(address: string) {
  const trimmed = address.trim()
  return /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`
}

function hostOf(url: string | null) {
  if (url === null || !URL.canParse(url)) return null
  return new URL(url).host
}

type Person = {
  readonly personId: string
  readonly owner: ContextIdentityRef
  readonly forwardedBy: string | null
}

type ComputerRef = Pick<GatewayPairedComputer, "pairId" | "peer" | "peerKey">

const REMOVED_HERE_STOPS_WITHIN = Duration.seconds(30)

const makeComputerPairingService = Effect.gen(function* () {
  const repository = yield* OuterComputerPairingRepository
  const users = yield* OuterUsersRepository
  const apps = yield* OuterAppsRepository
  const identities = yield* ContextIdentityPersistenceRepository
  const keys = yield* ComputerKeyService
  const leadConnections = yield* LeadConnections
  const leadRecords = yield* LeadRecordSender
  const rosterCrypto = yield* FleetRosterCrypto
  const verifier = yield* FleetEd25519Verifier
  const journal = yield* Journal
  const database = yield* SqliteGatewayDatabase
  const lease = yield* SubstrateLeaseService
  const crypto = yield* Crypto.Crypto
  const http = yield* HttpClient.HttpClient
  const peerDial = yield* PeerDial
  const members = yield* PersonMembers
  const feedMembers = yield* LeadFeedMembers
  const computerAddresses = yield* ComputerAddresses
  const telling = yield* Effect.scope
  const onUpdateProbation = yield* gatewayUpdateProbation
  const namedApprover = (yield* Config.String(
    ProvisionedComputerPlace.approverKey,
  ).pipe(Config.option)).pipe(
    Option.map((key) => key.trim()),
    Option.filter((key) => key !== ""),
  )
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis).toISOString()),
  )

  const localIdentity = loadOrCreateLocalComputerIdentity({
    substrateRoot: lease.hold.substrateRoot,
    identityRoot: lease.hold.identityRoot,
  }).pipe(Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)))

  const localPeer = Effect.gen(function* () {
    const computer: ComputerIdentity = yield* localIdentity
    const current = yield* keys.current()
    if (current.computer.computerId !== computer.computerId)
      return yield* refuse(
        "refused",
        "This computer's key belongs to a different computer identity.",
      )
    const firstContact = (yield* computerAddresses.current).find(
      (address) => address.advertised && address.trust !== "pinned-certificate",
    )
    return {
      identity: computer,
      computerKey: current.computerKey,
      recipientKey: current.recipientKey,
      gatewayUrl: firstContact?.url ?? null,
    } satisfies ComputerPeer
  })

  const away = yield* ComputerAway
  const ownUpdater = yield* OwnOuterUpdater
  const ownRelease = ownUpdater.release
  const updateThisComputer = ownUpdater.update.pipe(
    Effect.mapError(
      (refused) =>
        new ComputerPairingError({ code: "refused", message: refused.message }),
    ),
    Effect.as({ requested: true as const }),
  )
  const checkThisComputer = ownUpdater.check.pipe(
    Effect.mapError(
      (refused) =>
        new ComputerPairingError({ code: "refused", message: refused.message }),
    ),
    Effect.as({ requested: true as const }),
  )

  const updateSpoolSetting = yield* Config.String("OUTER_UPDATE_SPOOL").pipe(
    Config.option,
  )

  const answerUpdateSpool = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = Option.getOrElse(
      Option.filter(
        Option.map(updateSpoolSetting, (value) => value.trim()),
        (value) => value !== "",
      ),
      () => path.join(lease.hold.substrateRoot, UPDATE_SPOOL_FOLDER),
    )
    const asked = path.join(folder, UPDATE_NOW_REQUEST)
    const answer = path.join(folder, UPDATE_NOW_ANSWER)
    yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 })
    for (;;) {
      yield* Effect.sleep(UPDATE_SPOOL_LOOKS_EVERY)
      if (!(yield* fs.exists(asked).pipe(Effect.orElseSucceed(() => false))))
        continue
      yield* fs.remove(asked).pipe(Effect.ignore)
      const computer = yield* localIdentity
      const answered = yield* updateThisComputer.pipe(
        Effect.map(() => ({ requested: true })),
        Effect.catch((refusal) =>
          Effect.succeed({ requested: false, message: refusal.message }),
        ),
      )
      yield* fs.writeFileString(
        `${answer}.partial`,
        `${JSON.stringify({
          ...answered,
          computerId: computer.computerId,
          name: computer.displayName,
        })}\n`,
        { mode: 0o600 },
      )
      yield* fs.rename(`${answer}.partial`, answer)
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "This computer stopped taking update requests from outer update.",
            cause,
          ),
    ),
    Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
  )

  yield* answerUpdateSpool.pipe(afterGatewayStarted, Effect.forkIn(telling))

  const requestAuth = Effect.serviceOption(GatewayRequestAuth).pipe(
    Effect.map((auth) => (Option.isSome(auth) ? auth.value.auth : null)),
  )

  const localPersonId = Effect.gen(function* () {
    const active = (yield* users.listUsers())
      .filter((user) => user.status === "active")
      .sort(
        (left, right) =>
          Number(right.role === "admin") - Number(left.role === "admin"),
      )
    for (const user of active) {
      const personId = yield* users.personOfLogin(user.id)
      if (personId !== null) return personId
    }
    return null
  })

  const person = Effect.gen(function* () {
    const auth = yield* requestAuth
    const personId = auth?.personId ?? (yield* localPersonId)
    if (personId === null)
      return yield* refuse(
        "not_authorized",
        "Adding a computer requires a person with an account on this computer.",
      )
    const user = yield* users.loginOfPerson(personId)
    if (user?.status !== "active")
      return yield* refuse(
        "not_authorized",
        "Adding a computer requires an active person with an account on this computer.",
      )
    return {
      personId,
      owner: personRef(personId),
      forwardedBy:
        auth?.authPrincipal === "computer_token"
          ? (auth.computerId ?? null)
          : null,
    } satisfies Person
  })

  const managedPolicies = yield* Effect.serviceOption(ManagedPolicy)
  const refuseManagedPairing = (personId: string | null) =>
    Effect.gen(function* () {
      if (Option.isNone(managedPolicies)) return yield* Effect.void
      const { policy } = yield* managedPolicies.value.forGateway
      if (policy === null) return yield* Effect.void
      const denied = managedPairingDenial(
        policy,
        personId !== null &&
          (yield* managedPolicies.value.isOrganizationMember(personId)),
      )
      return denied === undefined
        ? yield* Effect.void
        : yield* refuse("refused", denied)
    })

  const mayJoin = (
    counterpart: ComputerKey | null,
    options?: {
      readonly mode?: "accept" | "join"
      readonly approvalOwnerPersonId?: string
    },
  ) =>
    Effect.gen(function* () {
      yield* refuseManagedPairing(yield* localPersonId)
      const auth = yield* requestAuth
      if (
        (auth?.authPrincipal === "user_access_token" ||
          auth?.authPrincipal === "admin_env") &&
        auth.apiGrant === undefined
      ) {
        if (
          options?.mode === "accept" &&
          options.approvalOwnerPersonId !== undefined &&
          auth.personId !== options.approvalOwnerPersonId
        )
          return yield* refuse(
            "not_authorized",
            "An approval may only be accepted for the signed-in person.",
          )
        return yield* Effect.void
      }
      const alreadySetUp =
        (yield* users.getServerSettings(null)).setupCompletedAt !== null ||
        (yield* users.listUsers()).length > 0
      if (alreadySetUp)
        return yield* refuse(
          "not_authorized",
          "Joining a fleet needs you signed in on this computer, or a computer nobody has set up yet.",
        )
      if (options?.mode === "accept" && Option.isNone(namedApprover))
        return yield* refuse(
          "not_authorized",
          "Accepting a pushed approval before setup is only allowed for a computer provisioned with an approver key.",
        )
      if (
        Option.isSome(namedApprover) &&
        namedApprover.value !== counterpart?.publicKeyMultibase
      )
        return yield* refuse(
          "not_authorized",
          "This computer was provisioned to join only the computer that set it up, which approves it directly.",
        )
      return yield* Effect.void
    })

  const notify = (input: {
    readonly personId: string
    readonly type: "fleet.computer_added" | "fleet.computer_removed"
    readonly pair: Pick<GatewayPairedComputer, "pairId" | "peer">
  }) =>
    Effect.gen(function* () {
      const bus = yield* Effect.serviceOption(GatewayEventBus)
      if (Option.isNone(bus)) return
      yield* bus.value.publish(
        createRuntimeEvent({
          type: input.type,
          source: "computer-pairing",
          personId: input.personId,
          properties: {
            schemaVersion: `${input.type}.v1`,
            notificationKind: "needs_attention",
            notificationType:
              input.type === "fleet.computer_added"
                ? "computer_added"
                : "computer_removed",
            personId: input.personId,
            pairId: input.pair.pairId,
            computerId: input.pair.peer.computerId,
            displayName: input.pair.peer.displayName,
            removePath: "/gateway/v1/computers/pair/remove",
          },
        }),
      )
    }).pipe(Effect.ignore)

  const removedEntry = (
    pair: ComputerRef,
    reason: ComputerRemovedReason,
    signedMembers: ReadonlyArray<ContextMemberRecord>,
  ) =>
    computerRemovedKind
      .encode({
        pairId: pair.pairId,
        computer: pair.peer,
        keyId: pair.peerKey.keyId,
        reason,
        members: signedMembers,
      })
      .pipe(
        Effect.map((value) => ({
          kind: computerRemovedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        })),
      )

  const revokeRow = (pair: GatewayPairedComputer, at: string) =>
    repository.upsertPairedComputer({
      ...pair,
      status: "revoked",
      updatedAt: at,
      revokedAt: at,
    })

  const signersNotFed = (
    owner: ContextIdentityRef,
    signedMembers: ReadonlyArray<ContextMemberRecord>,
  ) =>
    Effect.gen(function* () {
      const chain = yield* members.signers(owner, signedMembers)
      if (chain.length === 0) return []
      const fed = new Set(
        (yield* feedMembers.now(owner)).records.map(
          (record) => record.signature,
        ),
      )
      return yield* Effect.forEach(
        chain.filter((record) => !fed.has(record.signature)),
        (record) => memberRecordedEntry(record, record.name),
      )
    })

  const recordAdmission = (input: {
    readonly owner: ContextIdentityRef
    readonly personId: string
    readonly pairId: string
    readonly computer: ComputerPeer
    readonly approver: ComputerPeer
    readonly approval: PairedComputerApproval
    readonly replaced: ReadonlyArray<ComputerRef>
    readonly signedMembers: ReadonlyArray<ContextMemberRecord>
  }) =>
    (input.signedMembers.length > CARRIED_MEMBERS_MAX
      ? Effect.fail(
          new ComputerPairingError({
            code: "refused",
            message: `${input.computer.identity.displayName} would take the place of ${input.signedMembers.length - 1} earlier keys of the same machine in your computers, more than one record of your computers holds. Remove its earlier installs from your computers, then join again.`,
          }),
        )
      : Effect.void
    ).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const signers = yield* signersNotFed(input.owner, input.signedMembers)
          const added = yield* computerAddedKind.encode({
            pairId: input.pairId,
            computer: input.computer,
            approver: input.approver,
            approval: input.approval,
            replaces: input.replaced[0]?.peer.computerId ?? null,
            members: input.signedMembers,
          })
          const removals = yield* Effect.forEach(
            input.replaced.filter((old) =>
              input.signedMembers.some(
                (record) =>
                  record.kind === "exclusion" &&
                  record.keyId === old.peerKey.keyId,
              ),
            ),
            (old) => removedEntry(old, "replaced", input.signedMembers),
          )
          yield* journal.commit({
            owner: input.owner,
            kind: computerAddedKind.kind,
            subject: COMPUTERS_SUBJECT,
            idempotencyKey: `computer-added:${input.pairId}`,
            input: added,
            author: { kind: "person", personId: input.personId },
            decide: Effect.succeed([
              ...signers,
              ...removals,
              {
                kind: computerAddedKind,
                value: added,
                changes: [],
                causes: [],
                content: [],
              },
            ]),
          })
        }),
      ),
    )

  const recordRemoval = (input: {
    readonly owner: ContextIdentityRef
    readonly personId: string
    readonly pair: ComputerRef
    readonly reason: ComputerRemovedReason
    readonly author: "person" | "runtime"
    readonly signedMembers: ReadonlyArray<ContextMemberRecord>
  }) =>
    Effect.gen(function* () {
      const entry = yield* removedEntry(
        input.pair,
        input.reason,
        input.signedMembers,
      )
      const self = yield* localPeer
      yield* journal
        .commit({
          owner: input.owner,
          kind: computerRemovedKind.kind,
          subject: COMPUTERS_SUBJECT,
          idempotencyKey: `computer-removed:${input.pair.pairId}:${self.identity.computerId}`,
          input: entry.value,
          author: { kind: input.author, personId: input.personId },
          decide: Effect.succeed([entry]),
        })
        .pipe(
          Effect.catchIf(
            (cause) =>
              cause._tag === "JournalCommitError" &&
              (cause.code === "author_unavailable" ||
                cause.code === "context_unavailable"),
            () => Effect.void,
          ),
        )
    })

  const admitComputerNow = (input: {
    readonly pairId: string
    readonly personId: string
    readonly owner: ContextIdentityRef
    readonly computer: ComputerPeer
    readonly machineIdHash: string | null
    readonly approval: PairedComputerApproval
    readonly request: GatewayComputerPairRequestRecord | null
    readonly recordedBy: "this_computer" | "forwarding_device"
    readonly possession: string | undefined
    readonly offeredVoucher?: ContextMemberRecord | undefined
  }) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        if (input.offeredVoucher !== undefined)
          yield* members.admit(input.owner, [input.offeredVoucher]).pipe(
            Effect.mapError(
              (cause) =>
                new ComputerPairingError({
                  code: "voucher_refused",
                  message:
                    "The voucher was not signed by one of your current computers or phones.",
                  cause,
                }),
            ),
          )
        const existing = yield* repository.getPairedComputerByPairId(
          input.pairId,
        )
        const none: ReadonlyArray<GatewayPairedComputer> = []
        if (existing !== null)
          return { pair: existing, added: false, replaced: none }
        const at = yield* now
        const replaced = (yield* repository.listActivePairedComputers({
          personId: input.personId,
        })).filter(
          (pair) =>
            pair.peer.computerId === input.computer.identity.computerId ||
            (input.machineIdHash !== null &&
              pair.machineIdHash === input.machineIdHash),
        )
        const signedMembers =
          input.recordedBy === "this_computer"
            ? yield* members
                .admission(input.owner, {
                  member: {
                    kind: "computer",
                    computerId: input.computer.identity.computerId,
                  },
                  key: {
                    keyId: input.computer.computerKey.keyId,
                    algorithm: "Ed25519",
                    publicKeyMultibase:
                      input.computer.computerKey.publicKeyMultibase,
                  },
                  name: input.computer.identity.displayName,
                  replacing: replaced.map((pair) => pair.peerKey.keyId),
                  possession: input.possession,
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new ComputerPairingError({
                        code: "refused",
                        message: cause.message,
                        cause,
                      }),
                  ),
                )
            : null
        for (const pair of replaced) {
          yield* revokeRow(pair, at)
          yield* Effect.logWarning(
            "A computer that joined took the place of a key the person's members held for it, and that key was removed.",
            {
              code: "computer_join_replaced_key",
              computerId: pair.peer.computerId,
              removedKeyId: pair.peerKey.keyId,
              joinedKeyId: input.computer.computerKey.keyId,
              sameMachine:
                pair.machineIdHash !== null &&
                pair.machineIdHash === input.machineIdHash,
            },
          )
        }
        const pair = yield* repository.upsertPairedComputer({
          pairId: input.pairId,
          personId: input.personId,
          peer: input.computer.identity,
          peerKey: input.computer.computerKey,
          peerRecipientKey: input.computer.recipientKey,
          peerGatewayUrl: input.computer.gatewayUrl,
          peerPointer: null,
          machineIdHash: input.machineIdHash,
          approval: input.approval,
          status: "active",
          createdAt: at,
          updatedAt: at,
          revokedAt: null,
        })
        if (input.request !== null)
          yield* repository.upsertPairRequest({
            ...input.request,
            status: "approved",
            approvedPairId: pair.pairId,
            updatedAt: at,
            resolvedAt: at,
          })
        if (signedMembers !== null)
          yield* recordAdmission({
            owner: input.owner,
            personId: input.personId,
            pairId: pair.pairId,
            computer: peerOf(pair),
            approver: yield* localPeer,
            approval: input.approval,
            replaced,
            signedMembers,
          })
        return { pair, added: true, replaced }
      }),
      database,
    ).pipe(
      Effect.tap(({ pair, added }) =>
        added
          ? notify({
              personId: input.personId,
              type: "fleet.computer_added",
              pair,
            })
          : Effect.void,
      ),
    )

  const admitComputer = (input: Parameters<typeof admitComputerNow>[0]) =>
    refuseManagedPairing(input.personId).pipe(
      Effect.andThen(admitComputerNow(input)),
    )

  const refuseAppVoucherWithoutGrant = (vouched: ComputerMemberVoucher) =>
    Effect.gen(function* () {
      const signer = (yield* members.view(vouched.context)).standings.find(
        (standing) =>
          standing.member.kind === "device" &&
          standing.key.keyId === vouched.voucher.signerKeyId,
      )
      if (signer === undefined) return yield* Effect.void
      const refusal = yield* appComputerVoucherRefusal({
        personId: vouched.context.contextIdentityId,
        deviceKey: signer.key,
      }).pipe(
        Effect.provideService(OuterAppsRepository, apps),
        Effect.provideService(OuterUsersRepository, users),
      )
      return refusal === undefined
        ? yield* Effect.void
        : yield* refuse("voucher_refused", refusal)
    }).pipe(
      Effect.catchTag("PersonMembersError", (cause) =>
        Effect.fail(
          new ComputerPairingError({
            code: "voucher_refused",
            message:
              "This computer could not read your member list, so it could not check who signed the voucher.",
            cause,
          }),
        ),
      ),
    )

  const currentRequest = (record: GatewayComputerPairRequestRecord) =>
    Effect.gen(function* () {
      const at = yield* now
      if (record.status !== "pending" || record.expiresAt > at) return record
      return yield* repository.upsertPairRequest({
        ...record,
        status: "expired",
        updatedAt: at,
        resolvedAt: at,
      })
    })

  const pruneRequests = Effect.gen(function* () {
    const at = Date.parse(yield* now)
    yield* repository.deletePairRequestsExpiredBefore(
      new Date(at - COMPUTER_PAIR_REQUEST_LIFETIME_MS).toISOString(),
    )
  })

  const fresh = (issuedAt: string, at: string) => {
    const issued = Date.parse(issuedAt)
    return (
      Number.isFinite(issued) &&
      Math.abs(Date.parse(at) - issued) <= STATEMENT_FRESHNESS_MS
    )
  }

  const peerCall = <A, I>(input: {
    readonly to:
      | {
          readonly url: string
          readonly optionId?: string | undefined
          readonly tls?: PeerTls | undefined
        }
      | {
          readonly pair: GatewayPairedComputer
          readonly firstContact?: true | undefined
        }
    readonly path: string
    readonly method: "GET" | "POST"
    readonly body?: unknown
    readonly authorization?: string
    readonly schema: Schema.Codec<A, I>
  }) =>
    Effect.gen(function* () {
      const typed = "url" in input.to ? input.to.url : null
      if (typed !== null && !URL.canParse(input.path, typed))
        return yield* refuse(
          "unreachable",
          "The computer's address is invalid.",
        )
      const endpoint =
        typed === null ? input.path : new URL(input.path, typed).toString()
      if (
        typed !== null &&
        (!["http:", "https:"].includes(new URL(endpoint).protocol) ||
          new URL(endpoint).username !== "" ||
          new URL(endpoint).password !== "")
      )
        return yield* refuse(
          "unreachable",
          "A computer's address is an HTTP address without credentials.",
        )
      const headers = {
        "content-type": "application/json",
        [PEER_PROTOCOL_RANGE_HEADER]: PEER_PROTOCOL_ANSWERED_RANGE,
        ...(input.authorization === undefined
          ? {}
          : { authorization: input.authorization }),
      }
      const request =
        input.method === "GET"
          ? HttpClientRequest.get(endpoint, { headers })
          : yield* HttpClientRequest.bodyJson(input.body ?? {})(
              HttpClientRequest.post(endpoint, { headers }),
            )
      const tls = "url" in input.to ? input.to.tls : undefined
      const addressed =
        "url" in input.to
          ? peerDial.executeAddress(
              http,
              { url: input.to.url, optionId: input.to.optionId ?? null },
              request,
            )
          : input.to.firstContact === true
            ? peerDial.executeFirstContact(http, input.to.pair, request)
            : peerDial.execute(http, input.to.pair, request)
      const response = yield* tls === undefined
        ? addressed
        : addressed.pipe(
            Effect.provideService(FetchHttpClient.RequestInit, {
              redirect: "manual",
              ...pinnedConnection(tls),
            }),
          )
      const text = yield* response.text
      if (response.status < 200 || response.status >= 300) {
        const answered = Option.getOrUndefined(
          Schema.decodeUnknownOption(
            Schema.fromJsonString(PeerPairingCodeRefusalSchema),
          )(text),
        )
        if (answered !== undefined)
          return yield* new PairingCodeRefused(answered)
        const voucherRefused = Option.getOrUndefined(
          Schema.decodeUnknownOption(
            Schema.fromJsonString(PeerVoucherRefusalSchema),
          )(text),
        )
        if (voucherRefused !== undefined)
          return yield* refuse("voucher_refused", voucherRefused.message)
        const peerRefused = Option.getOrUndefined(
          Schema.decodeUnknownOption(Schema.fromJsonString(PeerRefusalSchema))(
            text,
          ),
        )
        return yield* Effect.fail(
          new ComputerPairingError({
            code: response.status === 404 ? "not_found" : "refused",
            message: `The other computer answered ${response.status}: ${text.slice(0, 512)}`,
            peerAnswer:
              peerRefused === undefined
                ? undefined
                : peerAnswerShown(peerRefused.message),
            answeredStatus: response.status,
          }),
        )
      }
      return (yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(peerResponseSchema(input.schema)),
      )(text)).data
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof ComputerPairingError ||
        cause instanceof PairingCodeRefused
          ? cause
          : new ComputerPairingError({
              code: "unreachable",
              message: "The other computer could not be reached.",
              cause,
            }),
      ),
    )

  const reachFirstContact = (address: string) =>
    Effect.gen(function* () {
      const tried: Array<string> = []
      for (const candidate of firstContactCandidates(address, addressUrl)) {
        const resolved = yield* resolveFirstContact(
          candidate,
          peerDial.firstContactRoutes(candidate.url),
        )
        if (resolved.kind === "unreachable") {
          tried.push(`${candidate.url} ${resolved.reason}`)
          continue
        }
        const info = yield* peerCall({
          to: resolved.target,
          path: "/gateway/v1/computers/pair/info",
          method: "GET",
          schema: ComputerPairingInfoSchema,
        }).pipe(
          Effect.map(Option.some),
          Effect.catchIf(
            (cause) =>
              cause instanceof ComputerPairingError &&
              cause.code === "unreachable",
            () => Effect.succeed(Option.none<ComputerPairingInfo>()),
          ),
        )
        if (Option.isSome(info))
          return { target: resolved.target, info: info.value }
        tried.push(
          `${candidate.url} ${resolved.target.tls === undefined && candidate.kind === "pinned" ? "showed a certificate other than the one in the link" : "did not answer"}`,
        )
      }
      return yield* refuse(
        "unreachable",
        tried.length === 0
          ? "The link names no encrypted address for the other computer."
          : `The other computer could not be reached: ${tried.join("; ")}.`,
      )
    })

  const askPeers = <A, I>(input: {
    readonly who: Person
    readonly path: string
    readonly body: unknown
    readonly schema: Schema.Codec<A, I>
    readonly answered: (answer: A) => boolean
  }) =>
    Effect.gen(function* () {
      if (input.who.forwardedBy !== null) return null
      for (const peer of yield* repository.listActivePairedComputers({
        personId: input.who.personId,
      })) {
        if (!peerDial.known(peer)) continue
        const answer = yield* peerCall({
          to: { pair: peer },
          path: input.path,
          method: "POST",
          body: input.body,
          authorization: yield* keys.authorization(peer),
          schema: input.schema,
        }).pipe(Effect.timeout(PEER_ANSWER_WITHIN), Effect.option)
        if (Option.isSome(answer) && input.answered(answer.value))
          return { answer: answer.value, pair: peer }
      }
      return null
    })

  const askOtherComputer = (
    who: Person,
    computerId: string,
    action: "update" | "check",
  ) =>
    Effect.gen(function* () {
      if (who.forwardedBy !== null)
        return yield* refuse(
          "not_found",
          action === "update"
            ? "That computer is not this one, so this computer cannot update it."
            : "That computer is not this one, so this computer cannot ask it to check for updates.",
        )
      const pair = (yield* repository.listActivePairedComputers({
        personId: who.personId,
      })).find((held) => held.peer.computerId === computerId)
      if (pair === undefined)
        return yield* refuse(
          "not_found",
          "That computer is not one of your computers.",
        )
      const name = pair.peer.displayName
      const calls = yield* Effect.serviceOption(ComputerServiceCalls)
      if (Option.isNone(calls))
        return yield* refuse(
          "unreachable",
          `This computer cannot reach ${name} through your lead now.`,
        )
      const reply = yield* calls.value
        .ask({
          personId: who.personId,
          computerId,
          computerName: name,
          service: "update",
          name: "computer-update.request",
          value: { action, person: personRef(who.personId) },
          within: Duration.seconds(10),
          what: action === "update" ? "Updating Outer" : "Checking for updates",
          cannot:
            action === "update"
              ? "be updated from another computer"
              : "be asked to check for updates from another computer",
          changes: true,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ComputerPairingError({
                code: cause.reached === "no" ? "unreachable" : "refused",
                message:
                  (
                    pairedComputerUpdate({ database, peer: pair.peer }) ??
                    ownUpdater.leadUpdate(pair.peer)
                  )?.message ?? cause.message,
              }),
          ),
        )
      if (reply.kind === "refused")
        return yield* refuse(
          "refused",
          action === "update"
            ? `${name} could not start an update. It answered: \u201c${reply.message}\u201d Open Outer on ${name} and update it there, or install the newer Outer on it.`
            : `${name} could not check for updates. It answered: \u201c${reply.message}\u201d Open Outer on ${name} and check for updates there.`,
        )
      return { requested: true as const }
    })

  const resyncOtherComputer = (who: Person, computerId: string) =>
    Effect.gen(function* () {
      if (who.forwardedBy !== null)
        return yield* refuse(
          "not_found",
          "That computer is not this one, so this computer cannot ask it to resync.",
        )
      const pair = (yield* repository.listActivePairedComputers({
        personId: who.personId,
      })).find((held) => held.peer.computerId === computerId)
      if (pair === undefined)
        return yield* refuse(
          "not_found",
          "That computer is not one of your computers.",
        )
      const name = pair.peer.displayName
      const calls = yield* Effect.serviceOption(ComputerServiceCalls)
      if (Option.isNone(calls))
        return yield* refuse(
          "unreachable",
          `This computer cannot reach ${name} through your lead now.`,
        )
      const reply = yield* calls.value
        .ask({
          personId: who.personId,
          computerId,
          computerName: name,
          service: "resync",
          name: "computer-resync.request",
          value: { person: personRef(who.personId) },
          within: Duration.seconds(15),
          what: "Resyncing",
          cannot: "be asked to resync from another computer",
          changes: true,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ComputerPairingError({
                code: cause.reached === "no" ? "unreachable" : "refused",
                message:
                  (
                    pairedComputerUpdate({ database, peer: pair.peer }) ??
                    ownUpdater.leadUpdate(pair.peer)
                  )?.message ?? cause.message,
              }),
          ),
        )
      if (reply.kind === "refused")
        return yield* refuse(
          "refused",
          `${name} could not resync. It answered: \u201c${reply.message}\u201d`,
        )
      return { requested: true as const }
    })

  if (!onUpdateProbation)
    whenPeerHeardNewer(database, (computerId, range) =>
      ownUpdater
        .heardNewer({
          kind: "protocol",
          key: `peer:${computerId}:${range.oldest}-${range.newest}`,
          why: `Computer ${computerId} speaks peer protocol ${range.oldest} or newer, which this computer does not.`,
        })
        .pipe(afterGatewayStarted, Effect.forkIn(telling), Effect.asVoid),
    )

  const info = Effect.gen(function* () {
    const computer = yield* localPeer
    return {
      computer,
      contextIdentityId: yield* localPersonId,
    } satisfies ComputerPairingInfo
  })

  const infoForCode = (input: { readonly code: string }) =>
    Effect.gen(function* () {
      const computer = yield* localPeer
      const contextIdentityId = yield* pairingCodePerson({
        kind: "computer",
        code: input.code,
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(FleetEd25519Verifier, verifier),
      )
      return { computer, contextIdentityId } satisfies ComputerPairingInfo
    })

  const codePerson = (input: {
    readonly reached: FirstContactTarget
    readonly pinned: ComputerPairingInfo
    readonly code: string
  }) =>
    Effect.gen(function* () {
      const answered = yield* peerCall({
        to: input.reached,
        path: "/gateway/v1/computers/pair/info",
        method: "POST",
        body: { code: input.code },
        schema: ComputerPairingInfoSchema,
      }).pipe(
        Effect.map(Option.some),
        Effect.catchIf(
          (cause) =>
            cause instanceof ComputerPairingError &&
            cause.answeredStatus !== undefined &&
            CODE_LOOKUP_ABSENT_STATUSES.has(cause.answeredStatus),
          () => Effect.succeed(Option.none<ComputerPairingInfo>()),
        ),
      )
      if (Option.isNone(answered)) {
        yield* Effect.logInfo(
          `${input.pinned.computer.identity.displayName} answers no code lookup, so this computer signs for its own key as that computer's first person, as it did before.`,
        )
        return input.pinned.contextIdentityId
      }
      if (
        answered.value.computer.identity.computerId !==
          input.pinned.computer.identity.computerId ||
        answered.value.computer.computerKey.keyId !==
          input.pinned.computer.computerKey.keyId
      )
        return yield* refuse(
          "refused",
          "The computer at that address changed while this computer asked to join it.",
        )
      return answered.value.contextIdentityId
    })

  const approvalFor = (
    pair: Pick<GatewayPairedComputer, "pairId" | "personId">,
  ) =>
    Effect.gen(function* () {
      const account = yield* users.loginOfPerson(pair.personId)
      if (account === null || account.status !== "active") return null
      const identity = yield* identities.getIdentity(personRef(pair.personId))
      if (identity === null) return null
      return {
        pairId: pair.pairId,
        approver: yield* localPeer,
        owner: identity,
        localAuthUserId: account.id,
      } satisfies ComputerPairApproval
    })

  const signedApproval = (
    pair: Pick<GatewayPairedComputer, "pairId" | "personId">,
    joiner: { readonly computerId: string; readonly keyId: string },
  ) =>
    Effect.gen(function* () {
      const approval = yield* approvalFor(pair)
      if (approval === null) return null
      const statement = {
        schemaVersion: COMPUTER_PAIR_APPROVAL_STATEMENT_VERSION,
        approval,
        joiner: {
          computerId: joiner.computerId,
          computerKey: { keyId: joiner.keyId },
        },
        issuedAt: yield* now,
      } as const
      return {
        statement,
        signature: yield* keys.sign(statement),
      } satisfies SignedComputerPairApproval
    })

  const removeLocally = (input: {
    readonly pair: GatewayPairedComputer
    readonly owner: ContextIdentityRef | null
    readonly reason: ComputerRemovedReason
    readonly author: "person" | "runtime"
    readonly signedMembers: ReadonlyArray<ContextMemberRecord>
  }) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const revoked = yield* revokeRow(input.pair, yield* now)
        if (input.owner !== null)
          yield* recordRemoval({
            owner: input.owner,
            personId: input.pair.personId,
            pair: input.pair,
            reason: input.reason,
            author: input.author,
            signedMembers: input.signedMembers,
          })
        return revoked
      }),
      database,
    ).pipe(
      Effect.tap(() =>
        notify({
          personId: input.pair.personId,
          type: "fleet.computer_removed",
          pair: input.pair,
        }),
      ),
    )

  const tellRemoved = (pair: GatewayPairedComputer) =>
    Effect.gen(function* () {
      if (!peerDial.known(pair)) return false
      yield* peerCall({
        to: { pair },
        path: "/gateway/v1/computers/pair/removed",
        method: "POST",
        authorization: yield* keys.authorization(pair),
        schema: ComputerRemoveResultSchema,
      })
      return true
    }).pipe(
      Effect.timeoutOrElse({
        duration: PEER_ANSWER_WITHIN,
        orElse: () => Effect.succeed(false),
      }),
      Effect.orElseSucceed(() => false),
    )

  const tellPeers = (who: Person, removedComputerId: string) =>
    who.forwardedBy !== null
      ? Effect.void
      : Effect.gen(function* () {
          const peers = (yield* repository.listActivePairedComputers({
            personId: who.personId,
          })).filter((peer) => peer.peer.computerId !== removedComputerId)
          yield* Effect.forEach(
            peers,
            (peer) =>
              Effect.gen(function* () {
                if (!peerDial.known(peer)) return
                yield* peerCall({
                  to: { pair: peer },
                  path: "/gateway/v1/computers/pair/remove",
                  method: "POST",
                  body: { computerId: removedComputerId },
                  authorization: yield* keys.authorization(peer),
                  schema: ComputerRemoveResultSchema,
                })
              }).pipe(Effect.timeout(PEER_ANSWER_WITHIN), Effect.ignore),
            { concurrency: "unbounded", discard: true },
          )
        })

  const retellAfter = new Map<string, number>()
  const handoverHeard = yield* PubSub.unbounded<string>()
  const heardFromRevoked = (pair: GatewayPairedComputer) =>
    Effect.gen(function* () {
      yield* PubSub.publish(handoverHeard, pair.pairId)
      const at = yield* Clock.currentTimeMillis
      if ((retellAfter.get(pair.pairId) ?? 0) > at) return
      retellAfter.set(pair.pairId, at + REMOVED_COMPUTER_RETOLD_AFTER_MS)
      yield* Effect.gen(function* () {
        const self = yield* localPeer
        if (
          !(yield* computerRemovedFromPerson(database, {
            personId: pair.personId,
            self: self.identity.computerId,
            computerId: pair.peer.computerId,
            keyId: pair.peerKey.keyId,
          }))
        )
          return
        const told = yield* tellRemoved(pair)
        yield* told
          ? Effect.logInfo(
              "A removed computer reached this computer, so it was told it was removed.",
              { computer: pair.peer.computerId },
            )
          : Effect.logInfo(
              "A removed computer reached this computer and did not answer being told it was removed; it is told again when it next reaches this computer.",
              { computer: pair.peer.computerId },
            )
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A removed computer reached this computer, and this computer could not tell it that it was removed.",
            { computer: pair.peer.computerId, cause: Cause.pretty(cause) },
          ),
        ),
        Effect.forkIn(telling),
      )
    })

  const removedByPerson = yield* PubSub.unbounded<ComputerRemoved>()
  const removedHere = yield* PubSub.unbounded<ComputerRemovedHere>()
  const announcedRemovedHere = new Map<string, Deferred.Deferred<void>>()
  const announceRemovedHere = (personId: string) =>
    Effect.gen(function* () {
      const self = yield* localPeer
      const announced = canonicalJson([personId, self.computerKey.keyId])
      const held = announcedRemovedHere.get(announced)
      if (held !== undefined && Deferred.isDoneUnsafe(held)) return held
      const stopped = held ?? (yield* Deferred.make<void>())
      announcedRemovedHere.set(announced, stopped)
      yield* PubSub.publish(removedHere, {
        personId,
        computerId: self.identity.computerId,
        stopped,
      })
      return stopped
    })
  const stoppedHere = (personId: string) =>
    announceRemovedHere(personId).pipe(
      Effect.flatMap((stopped) =>
        Deferred.await(stopped).pipe(
          Effect.timeoutOption(REMOVED_HERE_STOPS_WITHIN),
        ),
      ),
      Effect.map(Option.isSome),
      Effect.tap((stopped) =>
        stopped
          ? Effect.void
          : Effect.logWarning(
              "This computer was removed from a person's computers and did not finish stopping its work for them in time; it goes on as if it had.",
              {
                code: "computer_removed_stop_late",
                personId,
                withinMs: Duration.toMillis(REMOVED_HERE_STOPS_WITHIN),
              },
            ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "This computer was removed from a person's computers and could not stop its work for them yet; it tries again at its next check.",
          { personId, cause: Cause.pretty(cause) },
        ).pipe(Effect.as(false)),
      ),
    )
  const foundRemovedHere = (personId: string) =>
    announceRemovedHere(personId).pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "This computer's member list says it was removed, and this computer could not stop its work for that person yet; it tries again at its next check.",
          { personId, cause: Cause.pretty(cause) },
        ),
      ),
    )
  const removedHereBy = (pair: GatewayPairedComputer) =>
    Effect.gen(function* () {
      yield* stoppedHere(pair.personId)
      const self = yield* localPeer
      const signedMembers = yield* members
        .remove(personRef(pair.personId), self.computerKey.keyId)
        .pipe(
          Effect.catch((cause) =>
            cause.code === "not_a_member"
              ? Effect.succeed<ReadonlyArray<ContextMemberRecord>>([])
              : Effect.logWarning(
                  "This computer was told it was removed and could not sign its own removal into the person's member list; it records the removal without it.",
                  { personId: pair.personId, cause: cause.message },
                ).pipe(Effect.as<ReadonlyArray<ContextMemberRecord>>([])),
          ),
        )
      const revoked = yield* withSqliteTransaction(
        Effect.gen(function* () {
          const at = yield* now
          const told = yield* revokeRow(pair, at)
          for (const held of yield* repository.listActivePairedComputers({
            personId: pair.personId,
          }))
            yield* revokeRow(held, at)
          yield* recordRemoval({
            owner: personRef(pair.personId),
            personId: pair.personId,
            pair: {
              pairId: pair.pairId,
              peer: self.identity,
              peerKey: self.computerKey,
            },
            reason: "removed_by_computer",
            author: "runtime",
            signedMembers,
          })
          return told
        }),
        database,
      ).pipe(
        Effect.tap(() =>
          notify({
            personId: pair.personId,
            type: "fleet.computer_removed",
            pair,
          }),
        ),
      )
      yield* announceRemovedHere(pair.personId)
      return {
        removed: true,
        computer: pairedComputer(revoked),
      } satisfies ComputerRemoveResult
    })

  const remove = (input: { readonly computerId: string }) =>
    Effect.gen(function* () {
      const who = yield* person
      const pair = yield* repository.getPairedComputerByPeer({
        personId: who.personId,
        peerComputerId: input.computerId,
      })
      if (pair !== null) {
        const vouchedFor = yield* members.view(who.owner).pipe(
          Effect.map((view) =>
            currentContextMembers(view).flatMap((standing) =>
              standing.member.kind === "computer" &&
              standing.vouchedBy === pair.peerKey.keyId &&
              standing.key.keyId !== pair.peerKey.keyId
                ? [
                    {
                      computerId: standing.member.computerId,
                      name: standing.name,
                    },
                  ]
                : [],
            ),
          ),
          Effect.orElseSucceed(() => []),
        )
        const signedMembers = yield* members
          .remove(who.owner, pair.peerKey.keyId)
          .pipe(
            Effect.mapError(
              (cause) =>
                new ComputerPairingError({
                  code: "refused",
                  message:
                    "This computer could not sign the removal into your member list, so nothing was removed.",
                  cause,
                }),
            ),
          )
        const revoked = yield* removeLocally({
          pair,
          owner: signedMembers.length > 0 ? who.owner : null,
          reason: "removed",
          author: "person",
          signedMembers,
        })
        yield* Effect.all(
          [tellRemoved(pair), tellPeers(who, input.computerId)],
          {
            concurrency: "unbounded",
            discard: true,
          },
        ).pipe(Effect.forkIn(telling))
        yield* PubSub.publish(removedByPerson, {
          personId: who.personId,
          computerId: input.computerId,
        })
        return {
          removed: true,
          computer: pairedComputer(revoked),
          vouchedFor,
        } satisfies ComputerRemoveResult
      }
      if (who.forwardedBy !== null)
        return {
          removed: false,
          computer: null,
        } satisfies ComputerRemoveResult
      const asked = yield* askPeers({
        who,
        path: "/gateway/v1/computers/pair/remove",
        body: input,
        schema: ComputerRemoveResultSchema,
        answered: (answer) => answer.removed && answer.computer !== null,
      })
      const forwarded = asked?.answer ?? null
      if (forwarded === null || forwarded.computer === null)
        return {
          removed: false,
          computer: null,
        } satisfies ComputerRemoveResult
      yield* notify({
        personId: who.personId,
        type: "fleet.computer_removed",
        pair: {
          pairId: forwarded.computer.pairId,
          peer: forwarded.computer.computer.identity,
        },
      })
      return forwarded
    })

  const locateJoinedPerson = (input: {
    readonly owner: ContextIdentityRef
    readonly at: string
  }) =>
    Effect.gen(function* () {
      const binding = yield* identities.getActiveLocalAuthBindingForContext(
        input.owner,
      )
      if (binding === null) return
      const located = (yield* identities.listLocationBindings(
        input.owner,
      )).some(
        ({ status, location }) =>
          status === "authoritative" && location.kind === "local",
      )
      if (located) return
      const computer = yield* localIdentity
      const location = yield* signedLocalLocationBinding({
        identity: input.owner,
        homeComputerId: computer.computerId,
        localAuthBindingRef: binding.localAuthBindingRef,
        now: input.at,
      }).pipe(
        Effect.provideService(ComputerKeyService, keys),
        Effect.provideService(FleetRosterCrypto, rosterCrypto),
        Effect.mapError(
          (cause) =>
            new ComputerPairingError({
              code: "refused",
              message:
                "This computer's key could not sign where the person lives on it.",
              cause,
            }),
        ),
      )
      yield* identities.appendLocationBinding({ binding: location })
    })

  const bindJoinedPerson = (input: {
    readonly owner: ContextIdentityRef
    readonly approval: ComputerPairApproval
    readonly at: string
  }) =>
    Effect.gen(function* () {
      const bound = yield* identities.getActiveLocalAuthBindingForContext(
        input.owner,
      )
      if (bound !== null) return input.owner.contextIdentityId
      const localAuthBindingRef = `joined-local-auth-context:${input.approval.pairId}`
      const user = yield* users.getUser(input.approval.localAuthUserId)
      if (user === null) {
        yield* identities.admitExistingContextLocalPrincipal({
          identity: input.owner,
          localAuthUserId: input.approval.localAuthUserId,
          localAuthBindingRef,
          boundAt: input.at,
        })
        return input.owner.contextIdentityId
      }
      if (
        (yield* identities.getActiveLocalAuthContextBinding(user.id)) !== null
      )
        return yield* refuse(
          "already_owned",
          "This computer already belongs to another account, so it cannot join this fleet.",
        )
      yield* identities.appendLocalAuthContextBinding({
        schemaVersion: LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
        localAuthBindingRef,
        localAuthUserId: user.id,
        identity: input.owner,
        generation: 1,
        status: "active",
        previousLocalAuthBindingRef: null,
        boundAt: input.at,
        endedAt: null,
      })
      return input.owner.contextIdentityId
    })

  const completeJoin = (input: {
    readonly address: string | null
    readonly approval: ComputerPairApproval
  }) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const { approval } = input
        const existing = yield* repository.getPairedComputerByPairId(
          approval.pairId,
        )
        if (existing !== null) return existing
        const owner: ContextIdentityRef = {
          kind: "context_identity",
          contextIdentityId: approval.owner.contextIdentityId,
        }
        yield* identities.registerIdentity({ identity: approval.owner })
        const at = yield* now
        const settings = yield* users.getServerSettings(null)
        const firstOwner =
          settings.setupCompletedAt === null &&
          (yield* users.listUsers()).length === 0
        const personId = yield* bindJoinedPerson({ owner, approval, at })
        yield* locateJoinedPerson({ owner, at })
        if (settings.setupCompletedAt === null) {
          if (firstOwner)
            yield* users.createUser({
              userId: approval.localAuthUserId,
              role: "admin",
            })
          yield* users.markServerSetupComplete(personId)
        }
        return yield* repository.upsertPairedComputer({
          pairId: approval.pairId,
          personId,
          peer: approval.approver.identity,
          peerKey: approval.approver.computerKey,
          peerRecipientKey: approval.approver.recipientKey,
          peerGatewayUrl:
            input.address === null
              ? approval.approver.gatewayUrl
              : addressUrl(input.address),
          peerPointer: null,
          peerAddresses: null,
          machineIdHash: null,
          approval: "joined",
          status: "active",
          createdAt: at,
          updatedAt: at,
          revokedAt: null,
        })
      }),
      database,
    )

  const heldJoin = (pairId: string) =>
    repository
      .getPairedComputerByPairId(pairId)
      .pipe(
        Effect.map((pair) =>
          pair !== null &&
          pair.status === "active" &&
          pair.approval === "joined"
            ? pair
            : null,
        ),
      )

  const joinStatusAt = (input: {
    readonly pairId: string
    readonly reached: FirstContactTarget
    readonly target: ComputerPairingInfo
  }) =>
    Effect.gen(function* () {
      const { target } = input
      const to = input.reached
      const self = yield* localPeer
      const statement = {
        schemaVersion: COMPUTER_PAIR_STATUS_STATEMENT_VERSION,
        pairId: input.pairId,
        requester: { computerId: self.identity.computerId },
        target: { computerId: target.computer.identity.computerId },
        issuedAt: yield* now,
      } as const
      const status = yield* peerCall({
        to,
        path: "/gateway/v1/computers/pair/status",
        method: "POST",
        body: { statement, signature: yield* keys.sign(statement) },
        schema: Schema.NullOr(ComputerPairStatusSchema),
      })
      if (status === null)
        return yield* refuse(
          "not_found",
          "The other computer has no request from this computer.",
        )
      if (status.status !== "approved" || status.approval === null)
        return {
          pairId: input.pairId,
          status: status.status,
          computer: null,
        } satisfies ComputerJoinStatus
      const signed = status.approval
      const { approval } = signed.statement
      if (
        signed.statement.joiner.computerId !== self.identity.computerId ||
        signed.statement.joiner.computerKey.keyId !== self.computerKey.keyId ||
        approval.approver.identity.computerId !==
          target.computer.identity.computerId ||
        approval.approver.computerKey.keyId !==
          target.computer.computerKey.keyId ||
        approval.approver.computerKey.publicKeyMultibase !==
          target.computer.computerKey.publicKeyMultibase ||
        !fresh(signed.statement.issuedAt, yield* now) ||
        !(yield* verifyComputerStatement({
          verifier,
          computerKey: target.computer.computerKey,
          value: signed.statement,
          signature: signed.signature,
        }))
      )
        return yield* refuse(
          "refused",
          "The approval was not signed by the computer this computer asked.",
        )
      const tls = to.tls
      const pair = yield* completeJoin({
        address: to.url,
        approval,
      })
      if (tls !== undefined)
        yield* localComputerAddresses.pipe(
          Effect.flatMap((document) =>
            firstContactComputerAddresses(pair, document, tls),
          ),
          Effect.flatMap((addresses) =>
            holdPeerComputerAddresses(pair, addresses),
          ),
          Effect.provideService(ComputerKeyService, keys),
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.provideService(FleetEd25519Verifier, verifier),
          Effect.provideService(PeerDial, peerDial),
          Effect.provideService(OuterComputerPairingRepository, repository),
          Effect.provideService(ComputerAddresses, computerAddresses),
          Effect.catchCause((cause) =>
            Effect.logInfo(
              `${approval.approver.identity.displayName} did not take this computer's addresses at its first encrypted contact: ${String(cause).slice(0, 400)}`,
            ),
          ),
          Effect.ensuring(
            publishRecordsChanges(database, [{ scope: "computers" }]),
          ),
        )
      yield* followJoinedLead(
        personRef(pair.personId),
        approval.approver.identity.computerId,
      )
      return {
        pairId: input.pairId,
        status: "approved",
        computer: pairedComputer(pair),
      } satisfies ComputerJoinStatus
    })

  const joinStatus = (input: {
    readonly pairId: string
    readonly address: string
  }) =>
    Effect.gen(function* () {
      const held = yield* heldJoin(input.pairId)
      if (held !== null)
        return {
          pairId: input.pairId,
          status: "approved",
          computer: pairedComputer(held),
        } satisfies ComputerJoinStatus
      yield* mayJoin(null)
      const reached = yield* reachFirstContact(input.address)
      return yield* joinStatusAt({
        pairId: input.pairId,
        reached: reached.target,
        target: reached.info,
      })
    })

  const ownPossession = (contextIdentityId: string, signerKeyId: string) =>
    Effect.gen(function* () {
      const self = yield* localPeer
      const pair = yield* keys.signingKeyPair()
      return yield* signContextMemberPossession({
        contextIdentityId,
        computerId: self.identity.computerId,
        key: {
          keyId: self.computerKey.keyId,
          algorithm: "Ed25519",
          publicKeyMultibase: self.computerKey.publicKeyMultibase,
        },
        signerKeyId,
        privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
      })
    }).pipe(Effect.provideService(FleetRosterCrypto, rosterCrypto))

  const accept = (input: SignedComputerPairApproval) =>
    Effect.gen(function* () {
      const { statement } = input
      const { approval } = statement
      const self = yield* localPeer
      if (
        statement.schemaVersion !== COMPUTER_PAIR_APPROVAL_STATEMENT_VERSION ||
        statement.joiner.computerId !== self.identity.computerId ||
        statement.joiner.computerKey.keyId !== self.computerKey.keyId ||
        approval.approver.identity.computerId === self.identity.computerId ||
        !fresh(statement.issuedAt, yield* now) ||
        !(yield* verifyComputerStatement({
          verifier,
          computerKey: approval.approver.computerKey,
          value: statement,
          signature: input.signature,
        }))
      )
        return yield* refuse(
          "refused",
          "An approval must be signed by the approving computer's key for this computer, and be recent.",
        )
      const held = yield* heldJoin(approval.pairId)
      if (held === null)
        yield* mayJoin(approval.approver.computerKey, {
          mode: "accept",
          approvalOwnerPersonId: approval.owner.contextIdentityId,
        })
      else if (
        held.peer.computerId !== approval.approver.identity.computerId ||
        held.peerKey.keyId !== approval.approver.computerKey.keyId
      )
        return yield* refuse(
          "refused",
          "This computer already joined through a different computer.",
        )
      else if (held.personId !== approval.owner.contextIdentityId)
        return yield* refuse(
          "refused",
          "This computer already joined another person's computers, so it signs for its own key only for that person.",
        )
      const possession = yield* ownPossession(
        approval.owner.contextIdentityId,
        approval.approver.computerKey.keyId,
      )
      return {
        ...pairedComputer(yield* completeJoin({ address: null, approval })),
        possession,
      }
    })

  const deliverApproval = (input: {
    readonly pairId: string
    readonly personId: string
    readonly computer: ComputerIdentity
    readonly keyId: string
    readonly to:
      | { readonly url: string; readonly optionId?: string | undefined }
      | { readonly pair: GatewayPairedComputer }
      | null
  }) =>
    Effect.gen(function* () {
      const to = input.to
      if (to === null)
        return yield* refuse(
          "refused",
          "The provisioned computer has no address to deliver its approval to.",
        )
      const signed = yield* signedApproval(input, {
        computerId: input.computer.computerId,
        keyId: input.keyId,
      })
      if (signed === null)
        return yield* refuse(
          "not_authorized",
          "Approving a computer requires a person with an account on this computer.",
        )
      const accepted = yield* peerCall({
        to,
        path: "/gateway/v1/computers/pair/accept",
        method: "POST",
        body: signed,
        schema: ComputerPairAcceptedSchema,
      })
      return accepted.possession
    })

  const provisionedPairId = (input: {
    readonly personId: string
    readonly computer: ComputerPeer
  }) =>
    Effect.gen(function* () {
      const approver = yield* localPeer
      const digest = yield* verifier.sha256(
        new TextEncoder().encode(
          canonicalJson({
            schemaVersion: "outer.computer-provisioned-pair.v1",
            approver: approver.identity.computerId,
            personId: input.personId,
            computer: input.computer.identity.computerId,
            keyId: input.computer.computerKey.keyId,
          }),
        ),
      )
      return `computer-pair:${digest.slice("sha256:".length)}`
    })

  const provisionedComputer = (
    input: Parameters<ComputerPairingService["Service"]["provision"]>[0],
  ) =>
    "computer" in input
      ? Effect.succeed(input.computer)
      : peerCall({
          to: { url: addressUrl(input.address), optionId: input.optionId },
          path: "/gateway/v1/computers/pair/info",
          method: "GET",
          schema: ComputerPairingInfoSchema,
        }).pipe(
          Effect.flatMap((answer) =>
            answer.computer.identity.computerId === input.computerId
              ? Effect.succeed({
                  ...answer.computer,
                  gatewayUrl:
                    answer.computer.gatewayUrl ?? addressUrl(input.address),
                })
              : refuse(
                  "refused",
                  "The computer at that address is not the one that was provisioned.",
                ),
          ),
        )

  const removeEveryComputer = ({ personId }: { readonly personId: string }) =>
    Effect.gen(function* () {
      const pairs = yield* repository.listActivePairedComputers({ personId })
      const owner = personRef(personId)
      const removed: Array<PairedComputer> = []
      for (const pair of pairs) {
        const signedMembers = yield* members
          .remove(owner, pair.peerKey.keyId)
          .pipe(
            Effect.catch((cause) =>
              cause.code === "not_a_member"
                ? Effect.succeed<ReadonlyArray<ContextMemberRecord>>([])
                : Effect.fail(
                    new ComputerPairingError({
                      code: "refused",
                      message:
                        "This computer could not sign the removal into your member list, so nothing was removed.",
                      cause,
                    }),
                  ),
            ),
          )
        const revoked = yield* removeLocally({
          pair,
          owner: signedMembers.length > 0 ? owner : null,
          reason: "removed",
          author: "person",
          signedMembers,
        })
        removed.push(pairedComputer(revoked))
      }
      yield* Effect.forEach(pairs, tellRemoved, {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.forkIn(telling))
      return removed
    })

  const pairing = ComputerPairingService.of({
    info: () => info,
    infoForCode,
    whoAsks: person,
    overview: ({ requestOrigin, syncFaultTasksAfter }) =>
      Effect.gen(function* () {
        const who = yield* person
        const computer = yield* localPeer
        const everyPair = yield* repository.listPairedComputers({
          personId: who.personId,
        })
        const pairs = everyPair.filter(
          (pair) =>
            pair.status === "active" ||
            !everyPair.some(
              (other) =>
                other.status === "active" &&
                other.peer.computerId === pair.peer.computerId,
            ),
        )
        const owner = personRef(who.personId)
        const statuses = yield* statusViewsOf(owner).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
        )
        const computers = yield* Effect.forEach(pairs, (pair) =>
          Effect.gen(function* () {
            const update =
              pair.status === "active"
                ? (pairedComputerUpdate({ database, peer: pair.peer }) ??
                  ownUpdater.leadUpdate(pair.peer))
                : undefined
            const id = pair.peer.computerId
            const report =
              pair.status === "active"
                ? (yield* readComputerReport(who.personId, id, "release").pipe(
                    Effect.provideService(SqliteGatewayDatabase, database),
                  ))?.report
                : undefined
            const release =
              pair.status === "active"
                ? report?.kind === "release"
                  ? (report.release ?? undefined)
                  : (statuses.get(id)?.release ?? undefined)
                : undefined
            const refused = yield* unrecognizedByPair(pair.pairId)
            const readiness =
              Option.isNone(refused) && pair.status === "active"
                ? yield* computerReadiness({
                    personId: who.personId,
                    computerId: id,
                    name: pair.peer.displayName,
                  }).pipe(Effect.provideService(ComputerAway, away))
                : Option.none()
            const listed: Types.Mutable<PairedComputer> = pairedComputer(pair)
            if (update?.computer === "paired")
              listed.update = {
                ...update,
                state: olderComputerUpdateState({
                  release,
                  answering: Option.isNone(readiness) && Option.isNone(refused),
                }),
              }
            else if (update !== undefined) listed.update = update
            if (Option.isSome(refused) && pair.status === "active")
              listed.refused = {
                message: refused.value.message,
                since: new Date(refused.value.since).toISOString(),
                retryAt: new Date(refused.value.retryAt).toISOString(),
              }
            if (Option.isSome(readiness)) {
              listed.readiness = readiness.value
              if (readiness.value.state === "unreachable")
                listed.unreachable = {
                  message: readiness.value.message,
                  since: readiness.value.since,
                }
            }
            if (release !== undefined) listed.release = release
            return listed
          }),
        )
        const hosted = pairs.find(
          (pair) =>
            pair.status === "active" && pair.approval === "provisioning",
        )
        const release = yield* ownRelease
        const addresses = yield* computerAddresses.current
        const signed = yield* localComputerAddresses.pipe(
          Effect.provideService(ComputerKeyService, keys),
          Effect.option,
        )
        const named = outerComputerNames([
          {
            computerId: computer.identity.computerId,
            name: computer.identity.displayName,
          },
          ...(yield* repository.listActivePairedComputers()).map((pair) => ({
            computerId: pair.peer.computerId,
            name: pair.peer.displayName,
          })),
        ])
        const overview: Types.Mutable<ComputerPairingOverview> = {
          computer,
          outerNames: Object.fromEntries(named),
          address: Option.match(advertisedAddress(addresses), {
            onNone: () => hostOf(requestOrigin),
            onSome: ({ label }) => label,
          }),
          defaultAddress:
            hosted === undefined ? null : hostOf(reachedAt(hosted)),
          phoneRoutes: phoneRoutes(addresses, requestOrigin),
          computers,
        }
        if (release !== undefined) overview.release = release
        if (Option.isSome(signed)) overview.addresses = signed.value
        if (syncFaultTasksAfter != null)
          overview.syncFaultTasks = localSyncFaultTaskPage(
            database,
            leadOwnerId(owner),
            syncFaultTasksAfter,
          )
        const status = statuses.get(computer.identity.computerId)
        if (status !== undefined) overview.status = status
        for (const listed of computers) {
          const held = statuses.get(listed.computer.identity.computerId)
          if (held !== undefined) listed.leadStatus = held
        }
        const connection = yield* leadConnections.view(owner)
        const syncFaults = localComputerSyncFaults(database, leadOwnerId(owner))
        const syncCatchingUp = localComputerSyncCatchingUp(
          database,
          leadOwnerId(owner),
        )
        const view: Types.Mutable<typeof connection> = { ...connection }
        if (syncFaults !== undefined) view.syncFaults = syncFaults
        if (syncCatchingUp !== undefined) view.syncCatchingUp = syncCatchingUp
        const waiting = yield* leadRecords.waiting(owner)
        const blocked = yield* leadRecords.blocked(owner)
        const behind = yield* intakeBehind(database, leadOwnerId(owner))
        const withWaiting =
          waiting === 0 ? view : { ...view, waitingRecords: waiting }
        const counted =
          behind === undefined ? withWaiting : { ...withWaiting, behind }
        overview.leadConnection =
          blocked === undefined ? counted : { ...counted, blocked }
        return overview
      }),
    createPairRequest: (input: ComputerPairRequestInput) =>
      Effect.gen(function* () {
        const { statement } = input
        const at = yield* now
        const approver = yield* localPeer
        if (
          statement.schemaVersion !== COMPUTER_PAIR_REQUEST_STATEMENT_VERSION ||
          statement.target.computerId !== approver.identity.computerId ||
          statement.requester.identity.computerId ===
            approver.identity.computerId ||
          !fresh(statement.issuedAt, at) ||
          !(yield* verifyComputerStatement({
            verifier,
            computerKey: statement.requester.computerKey,
            value: statement,
            signature: input.signature,
          }))
        )
          return yield* refuse(
            "refused",
            "The request must be signed by the asking computer's own key for this computer, and be recent.",
          )
        yield* pruneRequests
        const id = `computer-pair:${yield* crypto.randomUUIDv4}`
        const expiresAt = new Date(
          Date.parse(at) + COMPUTER_PAIR_REQUEST_LIFETIME_MS,
        ).toISOString()
        const activeForTarget = (targetPersonId: string) =>
          repository
            .listActivePairedComputers({ personId: targetPersonId })
            .pipe(
              Effect.map((pairs) => {
                const matching = pairs.filter(
                  (pair) =>
                    pair.peer.computerId ===
                      statement.requester.identity.computerId &&
                    pair.peerKey.keyId ===
                      statement.requester.computerKey.keyId,
                )
                return matching.length === 1 ? matching[0] : undefined
              }),
            )
        const created = yield* Schema.decodeUnknownEffect(
          ComputerPairRequestCreatedSchema,
        )({
          pairId: id,
          status: "approved",
          expiresAt,
          approver,
        })
        const vouched = statement.voucher
        if (vouched !== null) {
          const voucher = vouched.voucher
          const vouchedAccount = yield* users.loginOfPerson(
            vouched.context.contextIdentityId,
          )
          if (
            vouchedAccount === null ||
            vouchedAccount.status !== "active" ||
            voucher.member.kind !== "computer" ||
            voucher.member.computerId !==
              statement.requester.identity.computerId ||
            voucher.key.keyId !== statement.requester.computerKey.keyId ||
            voucher.key.publicKeyMultibase !==
              statement.requester.computerKey.publicKeyMultibase
          )
            return yield* refuse(
              "voucher_refused",
              "The voucher does not name this person or the computer that asked to join.",
            )
          yield* refuseAppVoucherWithoutGrant(vouched)
          const offered =
            statement.possession === undefined
              ? voucher
              : { ...voucher, possession: statement.possession }
          const refusal = yield* members
            .voucherRefusal(vouched.context, offered)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ComputerPairingError({
                    code: "voucher_refused",
                    message: cause.message,
                    cause,
                  }),
              ),
            )
          if (refusal !== undefined)
            return yield* refuse("voucher_refused", refusal)
          yield* refuseManagedPairing(vouched.context.contextIdentityId)
          const known = yield* activeForTarget(
            vouched.context.contextIdentityId,
          )
          if (known !== undefined) {
            yield* members.admit(vouched.context, [offered]).pipe(
              Effect.mapError(
                (cause) =>
                  new ComputerPairingError({
                    code: "voucher_refused",
                    message:
                      "The voucher was not signed by one of your current computers or phones.",
                    cause,
                  }),
              ),
            )
            yield* repository.upsertPairRequest({
              id,
              requester: statement.requester,
              machineIdHash: statement.machineIdHash,
              status: "approved",
              approvedPairId: known.pairId,
              createdAt: at,
              updatedAt: at,
              expiresAt,
              resolvedAt: at,
            })
            return created
          }
          const request = yield* repository.upsertPairRequest({
            id,
            requester: statement.requester,
            machineIdHash: statement.machineIdHash,
            status: "pending",
            approvedPairId: null,
            createdAt: at,
            updatedAt: at,
            expiresAt,
            resolvedAt: null,
          })
          yield* admitComputer({
            pairId: id,
            personId: vouched.context.contextIdentityId,
            owner: vouched.context,
            computer: statement.requester,
            machineIdHash: statement.machineIdHash,
            approval: "voucher",
            request,
            recordedBy: "this_computer",
            possession: statement.possession,
            offeredVoucher: offered,
          })
          return created
        }
        if (statement.code === null) return yield* pairingCodeRequired()
        const redeemed = yield* redeemPairingCode({
          kind: "computer",
          code: statement.code,
          added: {
            kind: "computer",
            id: statement.requester.identity.computerId,
            name: statement.requester.identity.displayName,
          },
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.provideService(FleetEd25519Verifier, verifier),
        )
        const redeemedAccount = yield* users.loginOfPerson(redeemed.personId)
        if (redeemedAccount === null || redeemedAccount.status !== "active")
          return yield* refuse(
            "not_authorized",
            "Adding a computer requires an active person with an account on this computer.",
          )
        const known = yield* activeForTarget(redeemed.personId)
        if (known !== undefined) {
          yield* repository.upsertPairRequest({
            id,
            requester: statement.requester,
            machineIdHash: statement.machineIdHash,
            status: "approved",
            approvedPairId: known.pairId,
            createdAt: at,
            updatedAt: at,
            expiresAt,
            resolvedAt: at,
          })
          return created
        }
        const request = yield* repository.upsertPairRequest({
          id,
          requester: statement.requester,
          machineIdHash: statement.machineIdHash,
          status: "pending",
          approvedPairId: null,
          createdAt: at,
          updatedAt: at,
          expiresAt,
          resolvedAt: null,
        })
        yield* redeemedWhile(
          redeemed,
          admitComputer({
            pairId: id,
            personId: redeemed.personId,
            owner: personRef(redeemed.personId),
            computer: statement.requester,
            machineIdHash: statement.machineIdHash,
            approval: "code",
            request,
            recordedBy: "this_computer",
            possession: statement.possession,
          }),
        ).pipe(Effect.provideService(SqliteGatewayDatabase, database))
        return created
      }),
    pairRequestStatus: (input) =>
      Effect.gen(function* () {
        const { statement } = input
        const found = yield* repository.getPairRequest(statement.pairId)
        const at = yield* now
        if (
          found === null ||
          found.requester.identity.computerId !==
            statement.requester.computerId ||
          statement.target.computerId !==
            (yield* keys.current()).computer.computerId ||
          !fresh(statement.issuedAt, at) ||
          !(yield* verifyComputerStatement({
            verifier,
            computerKey: found.requester.computerKey,
            value: statement,
            signature: input.signature,
          }))
        )
          return null
        const request = yield* currentRequest(found)
        const pair =
          request.status === "approved" && request.approvedPairId !== null
            ? yield* repository.getPairedComputerByPairId(
                request.approvedPairId,
              )
            : null
        const approval =
          pair !== null && pair.status === "active"
            ? yield* signedApproval(pair, {
                computerId: found.requester.identity.computerId,
                keyId: found.requester.computerKey.keyId,
              })
            : null
        return {
          pairId: request.id,
          status:
            request.status === "approved" && approval === null
              ? "denied"
              : request.status,
          expiresAt: request.expiresAt,
          approval,
        }
      }),
    remove,
    reportRelease: ownUpdater.report,
    checkOuter: ({ computerId }) =>
      Effect.gen(function* () {
        const who = yield* person
        const computer = yield* localPeer
        if (computerId === computer.identity.computerId)
          return yield* checkThisComputer
        return yield* askOtherComputer(who, computerId, "check")
      }),
    updateOuter: ({ computerId }) =>
      Effect.gen(function* () {
        const who = yield* person
        const computer = yield* localPeer
        if (computerId === computer.identity.computerId)
          return yield* updateThisComputer
        return yield* askOtherComputer(who, computerId, "update")
      }),
    resync: ({ computerId }) =>
      Effect.gen(function* () {
        const who = yield* person
        const computer = yield* localPeer
        if (computerId === computer.identity.computerId) {
          const owner = personRef(who.personId)
          yield* resyncComputerTasks(database, leadOwnerId(owner))
          yield* Effect.forkDetach(refreshStatusForOwner(owner))
          return { requested: true as const }
        }
        return yield* resyncOtherComputer(who, computerId)
      }),
    takeHandover: (input: ComputerPairHandoverInput) =>
      Effect.gen(function* () {
        const { delivery } = input
        const { handover, owner } = delivery
        const { statement } = handover
        const { replaced, successor } = statement
        const at = yield* now
        const self = yield* localPeer
        const atMillis = Date.parse(at)
        const issuedMillis = Date.parse(delivery.issuedAt)
        if (
          delivery.audience.computerId !== self.identity.computerId ||
          delivery.audience.keyId !== self.computerKey.keyId ||
          !Number.isFinite(issuedMillis) ||
          Math.abs(atMillis - issuedMillis) >
            COMPUTER_PAIR_HANDOVER_DELIVERY_LIFETIME_MS ||
          !(yield* verifyComputerStatement({
            verifier,
            computerKey: successor.computerKey,
            value: delivery,
            signature: input.signature,
          }))
        )
          return yield* new ComputerPairHandoverUnauthenticated()
        const digest = yield* verifier.sha256(computerStatementBytes(delivery))
        const answer = (
          outcome: ComputerPairHandoverAnswer["outcome"],
          pairId: string | null,
          reason: ComputerPairHandoverRefusalReason | null,
        ) =>
          Effect.gen(function* () {
            const answered: ComputerPairHandoverAnswer = {
              schemaVersion: COMPUTER_PAIR_HANDOVER_ANSWER_VERSION,
              delivery: digest,
              computer: {
                computerId: self.identity.computerId,
                keyId: self.computerKey.keyId,
              },
              outcome,
              pairId,
              reason,
              issuedAt: yield* now,
            }
            return {
              answer: answered,
              signature: yield* keys.sign(answered),
            } satisfies ComputerPairHandoverResult
          })
        const refused = (reason: ComputerPairHandoverRefusalReason) =>
          answer("refused", null, reason).pipe(
            Effect.tap(() =>
              Effect.logInfo(
                "This computer refused a restored computer's handover of a pairing.",
              ).pipe(
                Effect.annotateLogs({
                  event: "computers.pair_handover_refused_here",
                  reason,
                  replacedPairId: statement.pairId,
                }),
              ),
            ),
          )
        if (
          statement.schemaVersion !==
            COMPUTER_PAIR_HANDOVER_STATEMENT_VERSION ||
          statement.peer.computerId !== self.identity.computerId ||
          statement.peer.keyId !== self.computerKey.keyId ||
          successor.identity.computerId === replaced.computerId ||
          owner.contextIdentityId !== statement.personId ||
          !(yield* verifyComputerStatement({
            verifier,
            computerKey: successor.computerKey,
            value: statement,
            signature: handover.successorSignature,
          }))
        )
          return yield* refused("refused")
        const pair = yield* repository.getPairedComputerByPairId(
          statement.pairId,
        )
        const handoverAccount = yield* users.loginOfPerson(statement.personId)
        if (
          pair === null ||
          pair.personId !== statement.personId ||
          pair.peer.computerId !== replaced.computerId ||
          pair.peerKey.keyId !== replaced.keyId ||
          handoverAccount === null ||
          handoverAccount.status !== "active" ||
          !(yield* verifyComputerStatement({
            verifier,
            computerKey: pair.peerKey,
            value: statement,
            signature: handover.replacedSignature,
          }))
        )
          return yield* refused("refused")
        const personOwner = personRef(statement.personId)
        const held = yield* identities.getIdentity(personOwner)
        if (held === null) return yield* refused("refused")
        const heldRecords = new Set(
          held.members.map((record) => record.signature),
        )
        const heard = {
          ...held,
          members: [
            ...held.members,
            ...owner.members.filter(
              (record) => !heldRecords.has(record.signature),
            ),
          ],
        }
        const view = (identity: Parameters<typeof contextMemberView>[0]) =>
          contextMemberView(identity).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
          )
        const unavailable = (reason: string) =>
          new ComputerPairHandoverUnavailable({ reason })
        const takeMembers = members.follow(heard).pipe(
          Effect.map(() => true),
          Effect.catch((cause) =>
            cause instanceof ContextIdentityPersistenceError &&
            REFUSED_MEMBER_RECORDS.has(cause.code)
              ? Effect.succeed(false)
              : Effect.fail(
                  unavailable(
                    "This computer could not store the person's member records just now.",
                  ),
                ),
          ),
        )
        const already = (yield* repository.listActivePairedComputers({
          personId: statement.personId,
        })).find(
          (active) =>
            active.peer.computerId === successor.identity.computerId &&
            active.peerKey.keyId === successor.computerKey.keyId,
        )
        if (already !== undefined) {
          yield* takeMembers
          return yield* answer("already", already.pairId, null)
        }
        if (pair.status !== "active") return yield* refused("removed")
        const derived = yield* fleetPairId({
          personId: statement.personId,
          self: {
            computerId: self.identity.computerId,
            keyId: self.computerKey.keyId,
          },
          peer: successor,
        })
        if (derived !== statement.successorPairId)
          return yield* refused("invalid")
        const signedMillis = Date.parse(statement.issuedAt)
        if (
          !Number.isFinite(signedMillis) ||
          signedMillis < Date.parse(pair.createdAt) - HANDOVER_ISSUE_SKEW_MS
        )
          return yield* refused("stale")
        if (signedMillis > atMillis + HANDOVER_ISSUE_SKEW_MS)
          return yield* unavailable(
            "The handover is dated ahead of this computer's clock; it is taken once this computer's clock reaches it.",
          )
        const before = yield* view(held).pipe(
          Effect.mapError(() =>
            unavailable("This computer could not read the person's members."),
          ),
        )
        if (
          before.standings.some(
            (standing) =>
              standing.key.keyId === successor.computerKey.keyId &&
              standing.until !== null,
          ) &&
          currentComputerMember(before, successor.identity.computerId) ===
            undefined
        )
          return yield* refused("removed")
        const after = yield* mergeContextIdentities(held, heard).pipe(
          Effect.provideService(FleetEd25519Verifier, verifier),
          Effect.flatMap(view),
          Effect.map(Option.some),
          Effect.catch((cause) =>
            cause instanceof ContextMembersError
              ? Effect.succeed(Option.none<ContextMemberView>())
              : Effect.fail(
                  unavailable(
                    "This computer could not check the person's member records just now.",
                  ),
                ),
          ),
        )
        if (
          Option.isNone(after) ||
          currentComputerMember(after.value, successor.identity.computerId)?.key
            .keyId !== successor.computerKey.keyId ||
          currentComputerMember(after.value, replaced.computerId)?.key.keyId ===
            replaced.keyId
        )
          return yield* refused("members")
        const addresses =
          delivery.addresses !== null &&
          (yield* verifyPeerComputerAddresses(
            { peer: successor.identity, peerKey: successor.computerKey },
            delivery.addresses,
          ).pipe(Effect.provideService(FleetEd25519Verifier, verifier)))
            ? delivery.addresses
            : null
        const carried = after.value.applied.filter(
          (record) =>
            (record.kind === "voucher" &&
              record.member.kind === "computer" &&
              record.member.computerId === successor.identity.computerId &&
              record.key.keyId === successor.computerKey.keyId) ||
            (record.kind === "exclusion" && record.keyId === replaced.keyId),
        )
        const moved = yield* withSqliteTransaction(
          Effect.gen(function* () {
            const alreadyInTx = (yield* repository.listActivePairedComputers({
              personId: statement.personId,
            })).find(
              (active) =>
                active.peer.computerId === successor.identity.computerId &&
                active.peerKey.keyId === successor.computerKey.keyId,
            )
            if (alreadyInTx !== undefined) {
              yield* takeMembers
              return { kind: "already" as const, pairId: alreadyInTx.pairId }
            }
            const current = yield* repository.getPairedComputerByPairId(
              pair.pairId,
            )
            if (
              current === null ||
              current.status !== "active" ||
              current.peerKey.keyId !== replaced.keyId
            )
              return { kind: "removed" as const }
            if (!(yield* takeMembers)) return { kind: "members" as const }
            yield* revokeRow(current, at)
            const taken = yield* repository.upsertPairedComputer({
              pairId: statement.successorPairId,
              personId: statement.personId,
              peer: successor.identity,
              peerKey: successor.computerKey,
              peerRecipientKey: successor.recipientKey,
              peerGatewayUrl: successor.gatewayUrl,
              peerPointer: null,
              peerAddresses: addresses,
              machineIdHash: statement.machineIdHash,
              approval: current.approval,
              status: "active",
              createdAt: at,
              updatedAt: at,
              revokedAt: null,
            })
            yield* recordAdmission({
              owner: personOwner,
              personId: statement.personId,
              pairId: taken.pairId,
              computer: successor,
              approver: peerOf(current),
              approval: current.approval,
              replaced: [current],
              signedMembers: carried,
            })
            return { kind: "taken" as const, pair: taken }
          }),
          database,
        )
        if (moved.kind === "already")
          return yield* answer("already", moved.pairId, null)
        if (moved.kind === "members") return yield* refused("members")
        if (moved.kind === "removed") return yield* refused("removed")
        const movedPair = moved.pair
        yield* tellRemoved(pair).pipe(
          Effect.flatMap((told) =>
            Effect.logInfo(
              told
                ? "The computer a restored computer took the place of was told it was removed."
                : "The computer a restored computer took the place of did not answer being told it was removed; it is told when it next reaches this computer.",
              {
                code: "replaced_computer_told",
                told,
                replaced: replaced.computerId,
              },
            ),
          ),
          Effect.forkIn(telling),
        )
        yield* Effect.logInfo(
          "This computer moved a pairing to the computer restored from its paired computer's backup, and no longer accepts the replaced computer's key.",
        ).pipe(
          Effect.annotateLogs({
            event: "computers.pair_handover_taken",
            pairId: movedPair.pairId,
            replacedPairId: pair.pairId,
            replaced: replaced.computerId,
            successor: successor.identity.computerId,
          }),
        )
        return yield* answer("taken", movedPair.pairId, null)
      }),
    removedByPeer: () =>
      Effect.gen(function* () {
        const none = {
          removed: false,
          computer: null,
        } satisfies ComputerRemoveResult
        const auth = yield* requestAuth
        if (
          auth?.authPrincipal !== "computer_token" ||
          auth.computerPairId === undefined
        )
          return none
        const pair = yield* repository.getPairedComputerByPairId(
          auth.computerPairId,
        )
        if (pair === null || pair.status !== "active") return none
        return yield* removedHereBy(pair)
      }),
    provision: (input) =>
      Effect.gen(function* () {
        const who = yield* person
        const computer = yield* provisionedComputer(input)
        const known = (yield* repository.listActivePairedComputers({
          personId: who.personId,
        })).find(
          (pair) =>
            pair.peer.computerId === computer.identity.computerId &&
            pair.peerKey.keyId === computer.computerKey.keyId,
        )
        if (known !== undefined) {
          yield* deliverApproval({
            pairId: known.pairId,
            personId: known.personId,
            computer: known.peer,
            keyId: known.peerKey.keyId,
            to: peerDial.known(known)
              ? { pair: known }
              : known.peerGatewayUrl === null
                ? null
                : { url: known.peerGatewayUrl },
          })
          return pairedComputer(known)
        }
        const waiting = (yield* Effect.forEach(
          yield* repository.listPendingPairRequests(),
          currentRequest,
        )).find(
          (request) =>
            request.status === "pending" &&
            request.requester.identity.computerId ===
              computer.identity.computerId &&
            request.requester.computerKey.keyId ===
              computer.computerKey.keyId &&
            request.requester.computerKey.publicKeyMultibase ===
              computer.computerKey.publicKeyMultibase,
        )
        const joining =
          waiting === undefined
            ? computer
            : {
                ...waiting.requester,
                gatewayUrl: waiting.requester.gatewayUrl ?? computer.gatewayUrl,
              }
        const pairId =
          waiting?.id ??
          (yield* provisionedPairId({
            personId: who.personId,
            computer: joining,
          }))
        const possession = yield* deliverApproval({
          pairId,
          personId: who.personId,
          computer: joining.identity,
          keyId: joining.computerKey.keyId,
          to:
            joining.gatewayUrl === null
              ? null
              : {
                  url: joining.gatewayUrl,
                  optionId: "address" in input ? input.optionId : undefined,
                },
        })
        if (possession === undefined)
          return yield* refuse(
            "refused",
            `${joining.identity.displayName} (${joining.identity.computerId}) did not sign for its own key, so this computer cannot vouch for it. It may already belong to a person.`,
          )
        const admitted = yield* admitComputer({
          pairId,
          personId: who.personId,
          owner: who.owner,
          computer: joining,
          machineIdHash: waiting?.machineIdHash ?? null,
          approval: "provisioning",
          request: waiting ?? null,
          recordedBy: "this_computer",
          possession,
        })
        return pairedComputer(admitted.pair)
      }),
    accept,
    join: (input) =>
      Effect.gen(function* () {
        const { address } = input
        yield* mayJoin(null)
        const reached = yield* reachFirstContact(address)
        const target = reached.info
        const joiningAs =
          "code" in input
            ? yield* codePerson({
                reached: reached.target,
                pinned: target,
                code: input.code,
              })
            : target.contextIdentityId
        const self = yield* localPeer
        const machineId = yield* readMachineId
        const machineIdHash =
          joiningAs !== null && Option.isSome(machineId)
            ? yield* machineIdHashFor({
                sha256: verifier.sha256,
                contextIdentityId: joiningAs,
                machineId: machineId.value,
              })
            : null
        const voucher = "voucher" in input ? input.voucher : null
        const possession =
          voucher !== null
            ? voucher.voucher.member.kind === "computer" &&
              voucher.voucher.signerKeyId !== self.computerKey.keyId
              ? yield* ownPossession(
                  voucher.context.contextIdentityId,
                  voucher.voucher.signerKeyId,
                )
              : undefined
            : joiningAs !== null
              ? yield* ownPossession(
                  joiningAs,
                  target.computer.computerKey.keyId,
                )
              : undefined
        const statement: ComputerPairRequestStatement = {
          schemaVersion: COMPUTER_PAIR_REQUEST_STATEMENT_VERSION,
          requester: self,
          machineIdHash,
          target: { computerId: target.computer.identity.computerId },
          code: "code" in input ? input.code : null,
          voucher,
          ...(possession === undefined ? {} : { possession }),
          issuedAt: yield* now,
        }
        const created = yield* peerCall({
          to: reached.target,
          path: "/gateway/v1/computers/pair/requests",
          method: "POST",
          body: { statement, signature: yield* keys.sign(statement) },
          schema: ComputerPairRequestCreatedSchema,
        })
        if (
          created.approver.identity.computerId !==
            target.computer.identity.computerId ||
          created.approver.computerKey.keyId !==
            target.computer.computerKey.keyId
        )
          return yield* refuse(
            "refused",
            "The computer at that address changed while this computer asked to join it.",
          )
        if (created.status === "approved")
          yield* joinStatusAt({
            pairId: created.pairId,
            reached: reached.target,
            target,
          })
        return { ...created, address }
      }),
    joinStatus,
  })
  const removedByLead = (lead: GatewayPairedComputer) =>
    Effect.gen(function* () {
      yield* stoppedHere(lead.personId)
      if (
        yield* computerRemovedHere(database, {
          personId: lead.personId,
          self: (yield* localPeer).identity.computerId,
        })
      )
        return true
      yield* removedHereBy(lead)
      yield* Effect.logWarning(
        "This computer's lead said the person's members removed this computer, so it recorded its removal.",
        { code: "removed_by_lead", lead: lead.peer.computerId },
      )
      return true
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "This computer's lead said this computer was removed, and this computer could not record it; it is told again at its next dial.",
          { lead: lead.peer.computerId, cause: Cause.pretty(cause) },
        ).pipe(Effect.as(false)),
      ),
    )
  return {
    pairing,
    removeEveryComputer,
    removed: removedByPerson,
    removedHere,
    heardFromRevoked,
    handoverHeard,
    removedByLead,
    foundRemovedHere,
    stoppedHere,
  }
})

type ComputerRemoved = {
  readonly personId: string
  readonly computerId: string
}

type ComputerRemovedHere = ComputerRemoved & {
  readonly stopped: Deferred.Deferred<void>
}

export class ComputerRemovals extends Context.Service<
  ComputerRemovals,
  Pick<
    Effect.Success<typeof makeComputerPairingService>,
    "removeEveryComputer" | "removed" | "removedHere" | "foundRemovedHere"
  >
>()("@outer/distro/ComputerRemovals") {}

export const outerComputerPairingServiceLayer = Layer.effectContext(
  makeComputerPairingService.pipe(
    Effect.map(
      ({
        pairing,
        removeEveryComputer,
        removed,
        removedHere,
        heardFromRevoked,
        handoverHeard,
        removedByLead,
        foundRemovedHere,
        stoppedHere,
      }) =>
        Context.make(ComputerPairingService, pairing).pipe(
          Context.add(RemovedByLead, {
            told: removedByLead,
            found: foundRemovedHere,
            stopped: stoppedHere,
          }),
          Context.add(ComputerRemovals, {
            removeEveryComputer,
            removed,
            removedHere,
            foundRemovedHere,
          }),
          Context.add(RevokedPeerContact, { heard: heardFromRevoked }),
          Context.add(RestoredHandoverWakes, { heard: handoverHeard }),
        ),
    ),
  ),
).pipe(Layer.provide(FetchHttpClient.layer))
