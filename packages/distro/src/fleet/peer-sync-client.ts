import {
  makePermitsInTurn,
  type PermitsInTurn,
} from "@outer/utils/permits-in-turn"
import { heardSpaceDeletedByOwner } from "#outer/spaces/space-gone"
import {
  heardFromPairedComputer,
  heardMemberRefused,
  keepStatementsAsReceived,
} from "#outer/spaces/member-refusal"
import { decodeJournalEntryHeader } from "#outer/journal/entry"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import {
  announceFleetChange,
  FleetPulledFrom,
  pulledByName,
  pulledOwnStreams,
} from "#outer/fleet/fleet-changes"
import {
  resolveJournalEntry,
  decodeJournalEntryValue,
} from "#outer/journal/content"
import { personRef } from "@outer/gate/contracts/context-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import {
  FLEET_FACT_SYNC_MAX_STREAMS,
  FleetFactSyncRangesRequestSchema,
  fleetFactSyncRangesStatementDigest,
  FleetFactSyncContentRequestSchema,
  type FleetFactSyncFeedEntry,
  FleetFactSyncOwnerRequestSchema,
  FleetFactSyncOwnerResponseSchema,
  type FleetFactSyncOwnResponse,
  type FleetOwnStreamHead,
  FLEET_OWNER_HELD_WINDOW_BYTES,
  FLEET_FACT_SYNC_ZSTD_ENCODING,
  type FleetOwnerCursor,
  type FleetOwnerHeldWindow,
  fleetOwnerWindowHolds,
  FLEET_PRESENCE_MAX_FOLDERS_NOT_ON_DISK,
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
  type FleetFactSyncRangeResponse,
  type FleetFactSyncRangesRequest,
  type FleetFactSyncRangesResponse,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  decodePeerAnswerText,
  decodePeerMessageText,
  type PeerWireMessage,
  peerWireForOlder,
} from "@outer/gate/contracts/peer-wire"
import {
  FleetEd25519Verifier,
  FleetFactEnvelopeSchema,
  FLEET_FACT_SYNC_MAX_BATCH_BYTES,
  FLEET_FACT_SYNC_MAX_BATCH_FACTS,
  fleetFactScopeOwner,
  fleetOwnerFactScope,
  fleetOwnerRefId,
  fleetWireJsonBytes,
  type FleetFactEnvelope,
  type FleetFactFrontier,
  type FleetFactScope,
  type FleetFullComputerFactAuthor,
  type FleetHeldStream,
  type FleetHeldStreamRef,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION,
  FleetOwnerPublicAuthorityError as FleetOwnerAdmissionRefused,
  fleetOwnerVerifiedAdmissionAuthority,
  verifyFleetOwnerPublicAuthorityExtension,
  type FleetOwnerPublicAuthority as FleetOwnerPublicAuthorityRecord,
  type FleetOwnerUnheardCertifier,
} from "@outer/gate/contracts/fleet-owner-public-authority"
import { mergeCollectivePeople } from "@outer/gate/contracts/collective-authority"
import type { CollectivePersonRecord } from "@outer/gate/contracts/collective-context"
import type { ContextIdentity } from "@outer/gate/contracts/context-identity"
import { mergeContextIdentities } from "@outer/gate/contracts/context-members"
import {
  FleetRosterIssuedSchema,
  fleetRosterIssuedKind,
} from "#outer/fleet/roster-journal"
import {
  COLLECTIVE_INVITE_ANSWERED,
  COLLECTIVE_INVITE_ISSUED,
  COLLECTIVE_PERSON_SET,
  CollectiveInviteAnsweredSchema,
  CollectiveInviteIssuedSchema,
  CollectivePersonSetSchema,
} from "#outer/collectives/collective-stream"
import type { FleetReplicaBootstrapFact } from "@outer/gate/contracts/fleet-replica-bootstrap"
import type { FleetCertifiedComputerAuthorIdentity } from "@outer/gate/contracts/fleet-roster"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, gt, inArray, lte, or } from "drizzle-orm"
import {
  outerFleetFactAuthorSequences,
  outerFleetFacts,
  outerJournalContent,
  outerJournalWithheldAsks,
} from "#outer/database/fleet-fact-schema"
import { type JournalEntry } from "#outer/journal/entry"
import {
  foldTaskStream,
  taskStreamKinds,
} from "#outer/task/persistence/task-stream"
import {
  foldRaiseStream,
  isRaiseEntryKind,
} from "#outer/task/persistence/raise-stream"
import { withoutTraceSpans } from "#outer/database/untraced-work"
import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
  type Scope,
  Stream,
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import {
  OuterComputerPairingRepository,
  pairingAuthority,
} from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  FleetFactRepository,
  pageFleetClosure,
  type FleetFactRepositoryApi,
  type FleetQuarantinedStream,
} from "#outer/fleet/fact-repository"
import type { SpaceLawRecord } from "@outer/gate/contracts/space-rules"
import { fleetComputerAuthorIdentityStreamId } from "#outer/fleet/certified-computer-author-lifecycle"
import { isStorageFailure } from "#outer/database/storage-failure"
import {
  FleetOwnerTrustHistoryError,
  makeFleetOwnerTrustHistory,
} from "#outer/fleet/owner-trust-history"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  discardUnadmittedJournalContent,
  journalEntryContentDigests,
  receiveJournalContent,
} from "#outer/journal/content"
import {
  journalDisclosureRestriction,
  type JournalContentObject,
} from "@outer/gate/contracts/journal"
import { JournalKinds } from "#outer/journal/registry"
import { readSpaceReaders } from "#outer/journal/read"
import {
  contentPartiesOf,
  computerPeople,
  holdsAskingTaskSeat,
  partiesExclude,
  requestParties,
} from "#outer/fleet/peer-disclosure"
import { taskReturnedKind } from "#outer/task/core/return-kinds"
import { conversationSearchKinds } from "#outer/conversation/conversation-kinds"
import {
  fleetPeerBackpressure,
  retryFleetPeerBackpressure,
} from "#outer/fleet/peer-backpressure"
import {
  atAgreedPeerProtocol,
  askPeerProtocol,
  heardPeerProtocol,
  peerProtocolHeaders,
} from "#outer/fleet/peer-protocol"
import {
  decodePeerBody,
  encodePeerBody,
  peerBodyEncodingOf,
  peerFetchInit,
} from "#outer/fleet/peer-body-encoding"
import { spaceLawDigestBody } from "#outer/spaces/space-fleet-rules"
import {
  FLEET_PEER_SYNC_BACKPRESSURE_WAIT_MILLIS,
  FLEET_PEER_SYNC_PULL_MILLIS,
} from "#outer/fleet/peer-sync-bounds"
import {
  makePeerAdmissionPace,
  PEER_FETCH_HOLD_MILLIS,
  type PeerAdmissionPace,
} from "#outer/fleet/peer-admission-pace"
import { PeerDial } from "#outer/fleet/peer-dial"
import {
  heardLeadReport,
  leadReportFor,
} from "#outer/fleet/computer-lead-state"
import {
  gatewayAwakeMillis,
  gatewayInstanceWatchOf,
  gatewayTwinsOf,
  heardGatewayInstance,
  ownGatewayInstance,
  toldGatewayTwins,
  watchedByPeer,
} from "#outer/fleet/gateway-instance"
import { latestPeerTime } from "#outer/fleet/peer-clock"
import * as Crypto from "@outer/utils/crypto"

const retryWithinOneAnswer = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
  retryFleetPeerBackpressure(operation, {
    budgetMillis: FLEET_PEER_SYNC_BACKPRESSURE_WAIT_MILLIS,
  })

const ownerKeys = new WeakMap<FleetOwnerRef, string>()
const ownerKeyOf = (owner: FleetOwnerRef) => {
  const known = ownerKeys.get(owner)
  if (known !== undefined) return known
  const key = canonicalJson(owner)
  ownerKeys.set(owner, key)
  return key
}

export class FleetPeerSyncClientError extends Data.TaggedError(
  "FleetPeerSyncClientError",
)<{
  readonly message: string
  readonly currentPolicyRevision?: number
  readonly requesterHeld?: ReadonlyArray<FleetHeldStream>
  readonly unavailable?: true
  readonly changedDuringTransfer?: true
  readonly proofRefused?: true
  readonly memberRefused?: true
  readonly cause?: unknown
}> {}
const refuse = (message: string) =>
  Effect.fail(new FleetPeerSyncClientError({ message }))
const FLEET_PEER_TRANSFER_TRIES_AFTER_CHANGE = 3
const OWN_HEADS_PAGES = 64
const peerSyncFailure = (message: string, cause: unknown) =>
  isStorageFailure(cause)
    ? new FleetPeerSyncClientError({
        message: `${message} This computer's storage was unavailable, so the check is retried.`,
        unavailable: true,
        cause,
      })
    : new FleetPeerSyncClientError({ message, cause })
type FleetCurrentAuthor = Effect.Success<
  ReturnType<FleetFactRepositoryApi["resolveCurrentCertifiedComputerAuthor"]>
>

type FleetSyncRoundReads = {
  readonly laws: Map<string, SpaceLawRecord>
  readonly owners: Map<string, ReadonlyArray<string>>
  readonly authors: Map<string, FleetCurrentAuthor>
  readonly trust: Map<string, ReadonlyArray<FleetHeldStream>>
}

const FleetSyncRound = Context.Reference<FleetSyncRoundReads | null>(
  "@outer/distro/FleetSyncRound",
  { defaultValue: () => null },
)

const forgetFleetSyncRound = Effect.gen(function* () {
  const round = yield* FleetSyncRound
  if (round === null) return
  round.laws.clear()
  round.owners.clear()
  round.authors.clear()
  round.trust.clear()
})

const rememberedInRound = <A, E, R>(
  slot: (round: FleetSyncRoundReads) => Map<string, A>,
  key: string,
  read: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const round = yield* FleetSyncRound
    if (round === null) return yield* read
    const held = slot(round).get(key)
    if (held !== undefined) return held
    const value = yield* read
    slot(round).set(key, value)
    return value
  })

const decodeAskIds = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)
type WithheldEntry = {
  readonly entry: JournalEntry
  readonly sequence: number
  readonly digests: ReadonlyArray<string>
  readonly gated: boolean
}
const SEGMENT_ORDER = { owner: 0, trust: 1, space: 2 } as const
const WITHHELD_RETRY_FIRST_MILLIS = 60_000
const WITHHELD_RETRY_LAST_MILLIS = 3_600_000
const AWAITED_STREAM_RETRY_FIRST_MILLIS = 30_000
const AWAITED_STREAM_RETRY_LAST_MILLIS = 600_000
const AWAITED_STREAMS_KEPT = 4096
type AwaitedStream = {
  readonly throughSequence: number
  readonly outcome: Extract<
    FleetPeerPullOutcome,
    { readonly status: "awaiting_predecessor" | "refused" | "quarantined" }
  >
  readonly retryAt: number
  readonly backoffMillis: number
}
type FleetOwnerPull =
  | {
      readonly status: "converged"
      readonly admitted: number
      readonly admittedFacts: ReadonlyArray<FleetFactEnvelope>
    }
  | {
      readonly status: "refused"
      readonly admitted: number
      readonly admittedFacts: ReadonlyArray<FleetFactEnvelope>
      readonly stream: FleetHeldStreamRef | null
      readonly reason: string
      readonly retryAt: number
    }
const OWNER_PULL_RETRY_FIRST_MILLIS = 30_000
const CERTIFIER_NOT_YET_A_MEMBER =
  "A transferred fact names a certificate whose certifying computer was not one of its owner's members at the fact's original admission time."
const OWNER_PULL_RETRY_LAST_MILLIS = 600_000
const REFUSED_OWNER_PULLS_KEPT = 1024
const OWNER_CURSORS_KEPT = 1024
type KeptOwnerCursor = {
  readonly since: FleetOwnerCursor
  readonly mark: number
}
const ownerHeldFits = (held: ReadonlyArray<FleetHeldStream>) =>
  fleetWireJsonBytes(held) <= FLEET_OWNER_HELD_WINDOW_BYTES
const ownerHeldWindows = (
  held: ReadonlyArray<FleetHeldStream>,
): ReadonlyArray<FleetOwnerHeldWindow | undefined> => {
  if (ownerHeldFits(held)) return [undefined]
  const windows: Array<FleetOwnerHeldWindow> = []
  let after: FleetOwnerHeldWindow["after"] = null
  let bytes = 2
  let last: FleetHeldStream | undefined
  for (const stream of held) {
    const streamBytes = fleetWireJsonBytes(stream) + 1
    if (
      last !== undefined &&
      bytes + streamBytes > FLEET_OWNER_HELD_WINDOW_BYTES
    ) {
      const through = {
        authorComputerId: last.authorComputerId,
        streamId: last.streamId,
      }
      windows.push({ after, through })
      after = through
      bytes = 2
    }
    bytes += streamBytes
    last = stream
  }
  windows.push({ after, through: null })
  return windows
}
type RefusedOwnerPull = {
  readonly stream: FleetHeldStreamRef | null
  readonly reason: string
  readonly unheardCertifier: FleetOwnerUnheardCertifier | null
  readonly heldSequence: number | null
  readonly pairings: string
  readonly retryAt: number
  readonly backoffMillis: number
}
const heldSequenceOf = (
  held: ReadonlyArray<FleetHeldStream>,
  stream: FleetHeldStreamRef | null,
) =>
  stream === null
    ? null
    : (held.find(
        (candidate) =>
          candidate.authorComputerId === stream.authorComputerId &&
          candidate.streamId === stream.streamId,
      )?.sequence ?? 0)
class FleetOwnerPageRefused extends Data.TaggedError("FleetOwnerPageRefused")<{
  readonly stream: FleetHeldStreamRef | null
  readonly reason: string
  readonly unheardCertifier: FleetOwnerUnheardCertifier | null
}> {}
const ownerEntryStream = (envelope: FleetFactEnvelope): FleetHeldStreamRef => ({
  authorComputerId: envelope.payload.author.computer.computerId,
  streamId: envelope.payload.stream.streamId,
})
const causeChain = (cause: unknown) => {
  const chain: Array<object> = []
  let current = cause
  while (Predicate.isObject(current) && !chain.includes(current)) {
    chain.push(current)
    current = Predicate.hasProperty(current, "cause")
      ? current.cause
      : undefined
  }
  return chain
}
const pullOutcomeReason = (outcome: FleetPeerPullOutcome) => {
  if (outcome.status === "awaiting_predecessor")
    return outcome.missing.length === 0
      ? "It waits for an earlier record of its stream that this computer does not hold."
      : `It waits for records this computer does not hold: ${outcome.missing.slice(0, 3).join(", ")}${outcome.missing.length > 3 ? ` and ${outcome.missing.length - 3} more` : ""}.`
  if (outcome.status === "refused")
    return `Its stream was refused: ${outcome.reason}`
  if (outcome.status === "quarantined")
    return `Its stream equivocates and is quarantined as ${outcome.evidenceId}.`
  if (outcome.status === "current")
    return "Its stream reads as current here, so it was not taken."
  return "Its stream was admitted only up to an earlier record."
}
const unheardCertifierOf = (cause: unknown) =>
  causeChain(cause).find(
    (
      link,
    ): link is FleetOwnerAdmissionRefused & {
      readonly unheardCertifier: FleetOwnerUnheardCertifier
    } =>
      link instanceof FleetOwnerAdmissionRefused &&
      link.unheardCertifier !== undefined,
  )?.unheardCertifier ?? null
const refusedEntryStream = (
  entries: ReadonlyArray<{ readonly envelope: FleetFactEnvelope }>,
  cause: unknown,
) => {
  const factIds = new Set(
    causeChain(cause).flatMap((link) =>
      Predicate.hasProperty(link, "factId") && Predicate.isString(link.factId)
        ? [link.factId]
        : [],
    ),
  )
  const entry = entries.find(({ envelope }) => factIds.has(envelope.factId))
  return entry === undefined ? null : ownerEntryStream(entry.envelope)
}
const ownerRefusalReason = (cause: unknown) =>
  causeChain(cause)
    .flatMap((link) =>
      Predicate.hasProperty(link, "message") && Predicate.isString(link.message)
        ? [
            Predicate.hasProperty(link, "code") && Predicate.isString(link.code)
              ? `${link.code}: ${link.message}`
              : link.message,
          ]
        : [],
    )
    .join(" ")
const authorPrincipal = ({
  owner,
  principalId,
  computer,
}: FleetFullComputerFactAuthor) => ({ owner, principalId, computer })
export type FedStreamOutcome = {
  readonly stream: string
  readonly outcome: FleetPeerPullOutcome
}

export type FleetPeerPullOutcome =
  | { readonly status: "current"; readonly admitted: 0 }
  | {
      readonly status: "awaiting_predecessor"
      readonly admitted: 0
      readonly missing: ReadonlyArray<string>
    }
  | {
      readonly status: "refused"
      readonly admitted: number
      readonly reason: string
    }
  | {
      readonly status: "quarantined"
      readonly admitted: 0
      readonly evidenceId: string
    }
  | {
      readonly status: "converged" | "continued"
      readonly admitted: number
      readonly frontierId: string
    }

const POOLED_AHEAD_ENTRIES = FLEET_FACT_SYNC_MAX_BATCH_FACTS * 2

const makeFleetPeerSyncClient = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const pairings = yield* OuterComputerPairingRepository
  const local = yield* LocalComputerIdentity
  const ownerAuthority = yield* FleetOwnerPublicAuthority
  const policies = yield* SpaceRepository
  const facts = yield* FleetFactRepository
  const computerKey = yield* ComputerKeyService
  const crypto = yield* Crypto.Crypto
  const verifier = yield* FleetEd25519Verifier
  const http = yield* HttpClient.HttpClient
  const peerDial = yield* PeerDial
  const turn = yield* makePermitsInTurn(1)
  const namedTurn = yield* makePermitsInTurn(1)
  const laneOf = (bulk: boolean | undefined) =>
    bulk === true ? turn : namedTurn
  const handTurnOn = Effect.ensuring(Effect.yieldNow)
  const awaited = new Map<string, AwaitedStream>()
  const admissionPace = makePeerAdmissionPace()
  const ownerAdmissionPace = makePeerAdmissionPace()
  const fetchPaces = new Map<string, PeerAdmissionPace>()
  const fetchPaceOf = (pairId: string) => {
    const kept = fetchPaces.get(pairId)
    if (kept !== undefined) return kept
    const made = makePeerAdmissionPace(PEER_FETCH_HOLD_MILLIS)
    fetchPaces.set(pairId, made)
    return made
  }
  const refusedOwnerPulls = new Map<string, RefusedOwnerPull>()
  const ownerCursors = new Map<string, KeptOwnerCursor>()
  const journalKinds = yield* JournalKinds
  const currentLaw = (spaceId: string) =>
    rememberedInRound(
      (round) => round.laws,
      spaceId,
      policies.loadCurrentLaw(spaceId),
    )
  const certifiedOwners = (computer: ComputerIdentityRef) =>
    rememberedInRound(
      (round) => round.owners,
      computer.computerId,
      facts.listCertifiedOwners({
        computer: { computerId: computer.computerId },
      }),
    )
  const certifiedAuthor = (
    context: FleetOwnerRef,
    computer: ComputerIdentityRef,
  ) =>
    rememberedInRound(
      (round) => round.authors,
      canonicalJson([fleetOwnerRefId(context), computer.computerId]),
      facts.resolveCurrentCertifiedComputerAuthor({ context, computer }),
    )
  const heldVersion = (recordFamily: string, recordSchemaVersion: string) =>
    journalKinds.groups.some((group) => group === recordFamily) &&
    journalKinds.find(recordFamily, recordSchemaVersion) === undefined
  const withheldStreamHeads = (input: {
    readonly owner: FleetOwnerRef
    readonly spaceId: string
    readonly authorComputerId: string
    readonly streamIds: ReadonlyArray<string>
  }) =>
    database.db
      .select({
        streamId: outerFleetFactAuthorSequences.streamId,
        authorPrincipalId: outerFleetFactAuthorSequences.authorPrincipalId,
        through: outerFleetFactAuthorSequences.contiguousSequence,
      })
      .from(outerFleetFactAuthorSequences)
      .innerJoin(
        outerFleetFacts,
        eq(
          outerFleetFacts.factId,
          outerFleetFactAuthorSequences.contiguousFactId,
        ),
      )
      .where(
        and(
          eq(
            outerFleetFactAuthorSequences.contextIdentityId,
            fleetOwnerRefId(input.owner),
          ),
          eq(
            outerFleetFactAuthorSequences.authorComputerId,
            input.authorComputerId,
          ),
          inArray(outerFleetFactAuthorSequences.streamId, [...input.streamIds]),
          eq(outerFleetFacts.scopeKind, "space"),
          eq(outerFleetFacts.scopeIdentityId, input.spaceId),
        ),
      )
  const entitlementInputs = (
    spaces: ReadonlyArray<string>,
    requests: ReadonlyArray<string>,
  ) =>
    Effect.gen(function* () {
      const owners = yield* certifiedOwners(yield* local.current())
      const readers: Array<readonly [string, ReadonlyArray<string>]> = []
      for (const spaceId of spaces)
        readers.push([
          spaceId,
          (yield* readSpaceReaders(database, spaceId))
            .map((reader) => reader.contextIdentityId)
            .sort(),
        ])
      const parties: Array<readonly [string, ReadonlyArray<string> | null]> = []
      for (const taskId of requests)
        parties.push([taskId, yield* requestParties(database, taskId)])
      return canonicalJson({
        owners: [...owners].sort(),
        readers,
        parties,
      })
    })
  const receiveWithheld = (
    entries: ReadonlyArray<JournalEntry>,
    received: ReadonlyMap<string, JournalContentObject>,
    spaceId: string,
  ) =>
    Effect.gen(function* () {
      const tasks = new Set<string>()
      const raisers = new Set<string>()
      for (const entry of entries) {
        const objects = journalEntryContentDigests(entry).flatMap((digest) => {
          const object = received.get(digest)
          return object === undefined ? [] : [object]
        })
        if (objects.length === 0) continue
        yield* receiveJournalContent({
          database,
          envelope: entry.envelope,
          content: objects,
        }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
        if (taskStreamKinds.some((kind) => kind.kind === entry.kind))
          tasks.add(entry.subject)
        if (isRaiseEntryKind(entry.kind)) raisers.add(entry.subject)
        if (entry.kind === taskReturnedKind.kind)
          yield* taskReturnedKind.fold({
            entry,
            causes: [],
            stream: [],
            database,
            localComputerId: (yield* local.current()).computerId,
          })
        const searched = conversationSearchKinds.find(
          (kind) => kind.kind === entry.kind,
        )
        if (searched !== undefined)
          yield* searched.extend({
            entry,
            causes: [],
            database,
            localComputerId: (yield* local.current()).computerId,
          })
      }
      for (const taskId of tasks) {
        yield* foldTaskStream({
          database,
          taskId,
          spaceId,
          fromAdmission: true,
        })
      }
      for (const taskId of raisers)
        yield* foldRaiseStream({ database, taskId, spaceId })
    }).pipe((effect) => withSqliteTransaction(effect, database))
  const certificateOf = (
    author: FleetFullComputerFactAuthor,
    current: FleetCertifiedComputerAuthorIdentity,
  ) =>
    canonicalJson(author) === canonicalJson(current.author)
      ? Effect.succeed(current)
      : facts.resolveAdmittedCertifiedComputerAuthor({ author }).pipe(
          Effect.mapError((cause) =>
            cause.code === "projection_missing"
              ? new FleetPeerSyncClientError({
                  message:
                    "A ranged fact names an author certificate this computer has not admitted from fleet_trust history.",
                  cause,
                })
              : cause.code === "projection_ambiguous"
                ? new FleetPeerSyncClientError({
                    message:
                      "The author certificate a ranged fact names is ambiguous in admitted fleet_trust history.",
                    cause,
                  })
                : peerSyncFailure(
                    "The author certificate a ranged fact names could not be read from admitted fleet_trust history.",
                    cause,
                  ),
          ),
        )
  const historicalAuthority = (input: {
    readonly authority: FleetOwnerPublicAuthorityRecord
    readonly certifiedAuthor: FleetCertifiedComputerAuthorIdentity
    readonly admittedAt: string
  }) =>
    fleetOwnerVerifiedAdmissionAuthority({
      authority: input.authority,
      certifyingKeyId: input.certifiedAuthor.certifyingKeyId,
      computer: input.certifiedAuthor.author.computer,
      admittedAt: input.admittedAt,
    }).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.mapError(
        (cause) =>
          new FleetPeerSyncClientError({
            message: CERTIFIER_NOT_YET_A_MEMBER,
            cause,
          }),
      ),
    )
  const personPageAuthority = (input: {
    readonly held: ContextIdentity
    readonly entries: ReadonlyArray<{
      readonly envelope: FleetFactEnvelope
      readonly content?: ReadonlyArray<JournalContentObject>
    }>
  }) =>
    Effect.gen(function* () {
      let identity = input.held
      for (const { envelope, content } of input.entries) {
        if (envelope.payload.recordFamily !== fleetRosterIssuedKind.group)
          continue
        const heard = yield* Effect.gen(function* () {
          const header = yield* decodeJournalEntryHeader(envelope)
          if (header.kind !== fleetRosterIssuedKind.kind) return identity
          const entry = yield* decodeJournalEntryValue(
            envelope,
            content?.find((object) => object.digest === header.valueRef),
          )
          const issued = yield* Schema.decodeUnknownEffect(
            FleetRosterIssuedSchema,
          )(entry.value)
          return yield* mergeContextIdentities(
            identity,
            issued.roster.payload.context,
          )
        }).pipe(Effect.option)
        if (heard._tag === "Some") identity = heard.value
      }
      return { identity }
    })
  const pageAuthority = (input: {
    readonly held: FleetOwnerPublicAuthorityRecord
    readonly entries: ReadonlyArray<{
      readonly envelope: FleetFactEnvelope
      readonly admittedAt: string
      readonly content?: ReadonlyArray<JournalContentObject>
    }>
  }) =>
    Effect.gen(function* () {
      const held = input.held.identity
      if (held.schemaVersion !== COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION)
        return yield* personPageAuthority({ held, entries: input.entries })
      const records: Array<CollectivePersonRecord> = []
      const persons = new Map<string, ContextIdentity>(
        held.persons.map((person) => [person.contextIdentityId, person]),
      )
      const hear = (person: ContextIdentity) => {
        const known = persons.get(person.contextIdentityId)
        if (known === undefined || person.updatedAt > known.updatedAt)
          persons.set(person.contextIdentityId, person)
      }
      for (const { envelope, content } of input.entries) {
        if (envelope.payload.recordFamily !== "configuration") continue
        const header = yield* decodeJournalEntryHeader(envelope).pipe(
          Effect.option,
        )
        if (
          header._tag === "None" ||
          ![
            COLLECTIVE_INVITE_ISSUED,
            COLLECTIVE_INVITE_ANSWERED,
            COLLECTIVE_PERSON_SET,
          ].includes(header.value.kind)
        )
          continue
        const valueContent = content?.find(
          (object) => object.digest === header.value.valueRef,
        )
        const entry = yield* decodeJournalEntryValue(envelope, valueContent)
        if (header.value.kind === COLLECTIVE_INVITE_ISSUED)
          hear(
            (yield* Schema.decodeUnknownEffect(CollectiveInviteIssuedSchema)(
              entry.value,
            )).signer,
          )
        else if (header.value.kind === COLLECTIVE_INVITE_ANSWERED) {
          const answered = yield* Schema.decodeUnknownEffect(
            CollectiveInviteAnsweredSchema,
          )(entry.value)
          hear(answered.invitee)
          if (answered.record !== null) records.push(answered.record)
        } else {
          const set = yield* Schema.decodeUnknownEffect(
            CollectivePersonSetSchema,
          )(entry.value)
          hear(set.signer)
          records.push(set.record)
        }
      }
      if (records.length === 0 && persons.size === held.persons.length)
        return input.held
      const extended = yield* verifyFleetOwnerPublicAuthorityExtension({
        previous: input.held,
        next: {
          identity: {
            ...held,
            people: mergeCollectivePeople(held, records).people,
            persons: [...persons.values()],
          },
        },
      })
      return extended
    }).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.mapError(
        (cause) =>
          new FleetPeerSyncClientError({
            message:
              "The collective's people in the owner stream do not extend the people this computer holds.",
            cause,
          }),
      ),
    )
  const trustHistory = yield* makeFleetOwnerTrustHistory
  const trustFailure = (cause: FleetOwnerTrustHistoryError) =>
    new FleetPeerSyncClientError({
      message: cause.unavailable
        ? `${cause.message} This computer's storage was unavailable, so the check is retried.`
        : cause.message,
      ...(cause.unavailable ? { unavailable: true as const } : {}),
      cause,
    })
  const admitTrust = (input: {
    readonly owner: FleetOwnerRef
    readonly spaceId: string
    readonly trust: ReadonlyArray<FleetReplicaBootstrapFact>
  }) =>
    trustHistory.admit(input).pipe(
      Effect.mapError(trustFailure),
      Effect.tap((admitted) =>
        admitted > 0 ? forgetFleetSyncRound : Effect.void,
      ),
    )
  const heldTrust = (
    owner: FleetOwnerRef,
    streams: ReadonlyArray<FleetHeldStreamRef>,
  ) =>
    rememberedInRound(
      (round) => round.trust,
      canonicalJson([fleetOwnerRefId(owner), streams]),
      trustHistory.held(owner, streams).pipe(Effect.mapError(trustFailure)),
    )
  const openTransport = (
    pair: NonNullable<
      Effect.Success<ReturnType<typeof pairings.getPairedComputerByPairId>>
    >,
  ) =>
    Effect.gen(function* () {
      if (!peerDial.known(pair))
        return yield* refuse(
          "The acknowledged peer has no current transport endpoint.",
        )
      const computer = yield* local.current()
      const post = <N extends PeerWireMessage>(
        route: string,
        request: PeerWireMessage,
        value: unknown,
        answer: N,
      ) =>
        atAgreedPeerProtocol(database, pair.peer.computerId, (agreed) =>
          Effect.gen(function* () {
            yield* askPeerProtocol({
              database,
              peerComputerId: pair.peer.computerId,
              localComputerId: computer.computerId,
            })
            const sent = yield* encodePeerBody(
              peerWireForOlder(request, agreed, value),
              true,
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new FleetPeerSyncClientError({
                    message: cause.message,
                    cause,
                  }),
              ),
            )
            const outgoing = HttpClientRequest.bodyUint8Array(
              HttpClientRequest.post(
                `/gateway/v1/computers/fact-sync/${route}`,
                {
                  headers: {
                    ...peerProtocolHeaders(agreed),
                    authorization: yield* computerKey.authorization(pair),
                    "accept-encoding": FLEET_FACT_SYNC_ZSTD_ENCODING,
                    ...(sent.encoding === "identity"
                      ? {}
                      : { "content-encoding": sent.encoding }),
                  },
                },
              ),
              sent.bytes,
              "application/json",
            )
            const response = yield* peerDial
              .execute(http, pair, outgoing)
              .pipe(
                Effect.provideService(
                  FetchHttpClient.RequestInit,
                  peerFetchInit,
                ),
              )
            yield* heardPeerProtocol({
              database,
              peerComputerId: pair.peer.computerId,
              status: response.status,
              headers: response.headers,
              body: response.text,
            })
            if (response.status === 429)
              return yield* fleetPeerBackpressure(
                response.headers["retry-after"],
              )
            if (response.status === 403) {
              const refusedText = yield* response.text
              const member = yield* decodePeerMessageText(
                "fact-sync.member-refusal",
              )(refusedText, agreed).pipe(Effect.option)
              if (Option.isSome(member)) {
                keepStatementsAsReceived(
                  member.value.statements ?? [],
                  refusedText,
                )
                yield* heardMemberRefused({
                  database,
                  answeringComputerId: pair.peer.computerId,
                  code: member.value.code,
                  statements: member.value.statements ?? [],
                })
                return yield* new FleetPeerSyncClientError({
                  message: `The authenticated peer refused the bounded fact exchange at ${route} (${member.value.code}): ${member.value.message.slice(0, 256)}`,
                  memberRefused: true,
                })
              }
            }
            if (
              response.status === 200 &&
              heardFromPairedComputer(database, pair.peer.computerId)
            ) {
              yield* announceFleetChange(database, "reachability")
              const availability =
                yield* Effect.serviceOption(ComputerAvailability)
              if (Option.isSome(availability))
                yield* availability.value.awayShownAgain(pair.peer.computerId)
            }
            if (response.status === 401)
              return yield* new FleetPeerSyncClientError({
                message:
                  "The paired computer refused this computer's proof, as it does once it has removed this computer.",
                proofRefused: true,
              })
            const encoding = response.headers["content-encoding"] ?? "identity"
            if (
              (response.status !== 200 && response.status !== 409) ||
              (encoding !== "identity" &&
                encoding !== FLEET_FACT_SYNC_ZSTD_ENCODING)
            )
              return yield* refuse(
                "The authenticated peer refused the bounded fact exchange.",
              )
            const allowance =
              response.status === 409
                ? 65536
                : FLEET_FACT_SYNC_MAX_BATCH_BYTES + 65536
            const received = yield* response.stream.pipe(
              Stream.runFoldEffect(
                () => new Uint8Array(0),
                (prior, chunk) => {
                  if (prior.byteLength + chunk.byteLength > allowance)
                    return refuse(
                      "The bounded fact response exceeded its transport byte allowance.",
                    )
                  const result = new Uint8Array(
                    prior.byteLength + chunk.byteLength,
                  )
                  result.set(prior)
                  result.set(chunk, prior.byteLength)
                  return Effect.succeed(result)
                },
              ),
            )
            const bytes = yield* decodePeerBody({
              bytes: received,
              encoding: peerBodyEncodingOf(encoding),
              maxBytes: allowance,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new FleetPeerSyncClientError({
                    message: cause.message,
                    cause,
                  }),
              ),
            )
            const text = yield* Effect.try(() =>
              new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            )
            if (response.status === 409) {
              const hint = yield* decodePeerMessageText(
                "fact-sync.streams.policy-revision-refusal",
              )(text, agreed).pipe(
                Effect.catch(() =>
                  decodePeerMessageText(
                    "fact-sync.streams.requester-trust-refusal",
                  )(text, agreed),
                ),
                Effect.result,
              )
              if (
                hint._tag === "Success" &&
                (route === "streams" ||
                  hint.success.code === "policy_revision_changed")
              )
                return yield* Effect.fail(
                  hint.success.code === "policy_revision_changed"
                    ? new FleetPeerSyncClientError({
                        message:
                          "The peer reports a different current policy revision.",
                        currentPolicyRevision:
                          hint.success.currentPolicyRevision,
                      })
                    : new FleetPeerSyncClientError({
                        message:
                          "The peer holds an older certificate history for this computer.",
                        requesterHeld: hint.success.held,
                      }),
                )
              const gone = yield* decodePeerMessageText(
                "fact-sync.streams.space-deleted-refusal",
              )(text, agreed).pipe(Effect.option)
              const asked = Schema.decodeUnknownOption(
                Schema.Struct({
                  space: Schema.Struct({ spaceId: Schema.String }),
                }),
              )(value)
              if (
                route === "streams" &&
                Option.isSome(gone) &&
                Option.isSome(asked)
              )
                yield* heardSpaceDeletedByOwner({
                  database,
                  spaceId: asked.value.space.spaceId,
                  answeringComputerId: pair.peer.computerId,
                }).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning(
                      "A Space its owner deleted could not be erased here yet; the next pull tries again.",
                      {
                        spaceId: asked.value.space.spaceId,
                        cause: Cause.pretty(cause),
                      },
                    ),
                  ),
                )
              const said = Schema.decodeUnknownOption(
                Schema.fromJsonString(
                  Schema.Struct({
                    code: Schema.String,
                    message: Schema.String,
                  }),
                ),
              )(text)
              return yield* refuse(
                Option.isSome(said)
                  ? `The authenticated peer refused the bounded fact exchange at ${route} (${said.value.code}): ${said.value.message.slice(0, 256)}`
                  : "The authenticated peer refused the bounded fact exchange.",
              )
            }
            return (yield* decodePeerAnswerText(answer)(text, agreed)).data
          }),
        )
      return post
    })
  const readPairLaw = (input: {
    readonly pairId: string
    readonly owner: FleetOwnerRef
    readonly spaceId: string
  }) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const pair = yield* pairings.getPairedComputerByPairId(input.pairId)
      if (
        pair === null ||
        pair.status !== "active" ||
        pair.revokedAt !== null ||
        pair.peer.computerId === computer.computerId
      )
        return yield* refuse(
          "Subscription requires one exact current acknowledged distinct paired computer.",
        )
      const policy = yield* currentLaw(input.spaceId)
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const { identity } = yield* ownerAuthority.resolve({
        owner: input.owner,
        spaceId: input.spaceId,
        at,
      })
      if (identity === null)
        return yield* refuse(
          "Subscription requires a previously verified owner identity.",
        )
      return { computer, pair, policy, at, owner: input.owner }
    })
  const readRule = (
    law: Effect.Success<ReturnType<typeof readPairLaw>>,
    ruleId: string,
  ) => {
    const { computer, pair, policy, at, owner } = law
    const rule = policy.replication.find((rule) => rule.ruleId === ruleId)
    return rule === undefined ||
      rule.subject.computer.computerId !== computer.computerId ||
      ownerKeyOf(rule.subject.owner) !== ownerKeyOf(owner) ||
      !rule.actions.includes("read") ||
      rule.expiresAt <= at ||
      !policy.replication.some(
        (peer) =>
          peer.subject.computer.computerId === pair.peer.computerId &&
          ownerKeyOf(peer.subject.owner) === ownerKeyOf(owner) &&
          peer.recordFamily === rule.recordFamily &&
          peer.recordSchemaVersion === rule.recordSchemaVersion &&
          peer.actions.includes("read") &&
          peer.expiresAt > at,
      )
      ? refuse(
          "Subscription requires both actual computers' current explicit family read law.",
        )
      : Effect.succeed(rule)
  }
  const readLaw = (input: {
    readonly pairId: string
    readonly owner: FleetOwnerRef
    readonly spaceId: string
    readonly ruleId: string
  }) =>
    Effect.gen(function* () {
      const law = yield* readPairLaw(input)
      return { ...law, rule: yield* readRule(law, input.ruleId) }
    })
  const requesterAuthor = (
    input: {
      readonly owner: FleetOwnerRef
      readonly personId: string
      readonly computer: ComputerIdentityRef
    },
    resolve: (
      context: FleetOwnerRef,
      computer: ComputerIdentityRef,
    ) => ReturnType<typeof certifiedAuthor> = certifiedAuthor,
  ) =>
    resolve(input.owner, input.computer).pipe(
      Effect.catchIf(
        (cause) => cause.code === "projection_missing",
        (missing) =>
          Effect.gen(function* () {
            const person = personRef(input.personId)
            if (ownerPrincipalRefsEqual(person, input.owner))
              return yield* Effect.fail(missing)
            return yield* resolve(person, input.computer)
          }),
      ),
    )
  const currentAuthor = (input: {
    readonly owner: FleetOwnerRef
    readonly authorComputerId: string
    readonly at: string
  }) =>
    Effect.gen(function* () {
      const author = yield* certifiedAuthor(input.owner, {
        computerId: input.authorComputerId,
      })
      if (
        author.identity.issuedAt > latestPeerTime(input.at) ||
        author.identity.expiresAt <= input.at
      )
        return yield* refuse(
          "Subscription requires an unexpired independently admitted original author.",
        )
      return author
    })
  type PullInput = {
    readonly pairId: string
    readonly owner: FleetOwnerRef
    readonly spaceId: string
    readonly ruleId: string
    readonly authorComputerId: string
    readonly maximumFacts?: number
    readonly maximumBytes?: number
    readonly additionalVersions?: ReadonlyArray<{
      readonly ruleId: string
      readonly recordSchemaVersion: string
    }>
  }
  type PullEntry = FleetFactSyncRangeResponse["entries"][number]
  type PulledStream = {
    readonly streamId: string
    readonly throughSequence: number
    readonly head: FleetFactFrontier
    readonly entries: ReadonlyArray<PullEntry>
    readonly ranged: ReadonlyArray<{
      readonly entry: PullEntry
      readonly author: FleetFullComputerFactAuthor
    }>
    readonly nextAfterSequence: number | null
  }
  const pullBounds = (input: PullInput) =>
    Effect.gen(function* () {
      const maximumFacts = yield* Schema.decodeUnknownEffect(
        Schema.Number.check(
          Schema.isInt(),
          Schema.isGreaterThanOrEqualTo(1),
          Schema.isLessThanOrEqualTo(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
        ),
      )(input.maximumFacts ?? FLEET_FACT_SYNC_MAX_BATCH_FACTS)
      const maximumBytes = yield* Schema.decodeUnknownEffect(
        Schema.Number.check(
          Schema.isInt(),
          Schema.isGreaterThanOrEqualTo(1),
          Schema.isLessThanOrEqualTo(FLEET_FACT_SYNC_MAX_BATCH_BYTES),
        ),
      )(input.maximumBytes ?? FLEET_FACT_SYNC_MAX_BATCH_BYTES)
      return { maximumFacts, maximumBytes }
    })
  const pullAuthority = (input: PullInput) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const pair = yield* pairings.getPairedComputerByPairId(input.pairId)
      if (
        pair === null ||
        pair.status !== "active" ||
        pair.revokedAt !== null ||
        pair.peer.computerId === computer.computerId
      )
        return yield* refuse(
          "Pull requires one exact current acknowledged distinct paired computer.",
        )
      const policy = yield* currentLaw(input.spaceId)
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const rule =
        policy.replication.length > 0
          ? policy.replication.find((rule) => rule.ruleId === input.ruleId)
          : undefined
      if (
        policy.replication.length === 0 ||
        rule === undefined ||
        rule.subject.computer.computerId !== computer.computerId ||
        ownerKeyOf(rule.subject.owner) !== ownerKeyOf(input.owner) ||
        !rule.actions.includes("read") ||
        rule.expiresAt <= at ||
        !policy.replication.some(
          (peer) =>
            peer.subject.computer.computerId === pair.peer.computerId &&
            ownerKeyOf(peer.subject.owner) === ownerKeyOf(input.owner) &&
            peer.recordFamily === rule.recordFamily &&
            peer.recordSchemaVersion === rule.recordSchemaVersion &&
            peer.actions.includes("read") &&
            peer.expiresAt > at,
        )
      )
        return yield* refuse(
          "Pull requires both actual computers' current explicit family read law.",
        )
      const versions = input.additionalVersions ?? []
      for (const version of versions) {
        const additional = policy.replication.find(
          (entry) => entry.ruleId === version.ruleId,
        )
        if (
          !additional ||
          additional.recordFamily !== rule.recordFamily ||
          additional.recordSchemaVersion !== version.recordSchemaVersion ||
          additional.subject.computer.computerId !== computer.computerId ||
          ownerKeyOf(additional.subject.owner) !== ownerKeyOf(input.owner) ||
          !additional.actions.includes("read") ||
          additional.expiresAt <= at ||
          !policy.replication.some(
            (entry) =>
              entry.recordFamily === rule.recordFamily &&
              entry.recordSchemaVersion === version.recordSchemaVersion &&
              entry.subject.computer.computerId === pair.peer.computerId &&
              ownerKeyOf(entry.subject.owner) === ownerKeyOf(input.owner) &&
              entry.actions.includes("read") &&
              entry.expiresAt > at,
          )
        )
          return yield* refuse(
            "Every additional stream version requires both actual computers' current exact family read rules.",
          )
      }
      const publicAuthority = yield* ownerAuthority.resolve({
        owner: input.owner,
        spaceId: input.spaceId,
        at,
      })
      const { identity } = publicAuthority
      if (identity === null)
        return yield* refuse(
          "Pull requires a previously verified owner identity.",
        )
      const peerAuthor = yield* certifiedAuthor(input.owner, pair.peer)
      const author = yield* certifiedAuthor(input.owner, {
        computerId: input.authorComputerId,
      })
      const self = yield* requesterAuthor({
        owner: input.owner,
        personId: pair.personId,
        computer,
      })
      const latestIssue = latestPeerTime(at)
      if (
        [peerAuthor, self].some(
          (value) =>
            value.identity.issuedAt > latestIssue ||
            value.identity.expiresAt <= at,
        ) ||
        author.identity.issuedAt > latestIssue
      )
        return yield* refuse(
          "Pull requires unexpired independently admitted source and target authors and an admitted original author.",
        )
      const formerAuthor = author.identity.expiresAt <= at
      const assertCurrent = (frontierExpiresAt?: string) =>
        Effect.gen(function* () {
          const currentPair = yield* pairings.getPairedComputerByPairId(
            input.pairId,
          )
          const currentPolicy = yield* policies.loadCurrentLaw(input.spaceId)
          const receivedAt = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          const currentPeer =
            yield* facts.resolveCurrentCertifiedComputerAuthor({
              context: input.owner,
              computer: pair.peer,
            })
          const currentAuthor =
            yield* facts.resolveCurrentCertifiedComputerAuthor({
              context: input.owner,
              computer: { computerId: input.authorComputerId },
            })
          const currentOwner = (yield* ownerAuthority.resolve({
            owner: input.owner,
            spaceId: input.spaceId,
            at: receivedAt,
          })).identity
          const currentSelf = yield* requesterAuthor(
            {
              owner: input.owner,
              personId: pair.personId,
              computer,
            },
            (context, computer) =>
              facts.resolveCurrentCertifiedComputerAuthor({
                context,
                computer,
              }),
          )
          if (
            canonicalJson(currentOwner) !== canonicalJson(identity) ||
            canonicalJson(currentSelf) !== canonicalJson(self) ||
            currentPair === null ||
            canonicalJson(pairingAuthority(currentPair)) !==
              canonicalJson(pairingAuthority(pair)) ||
            (currentPolicy !== policy &&
              canonicalJson(currentPolicy) !== canonicalJson(policy)) ||
            canonicalJson(currentPeer) !== canonicalJson(peerAuthor) ||
            canonicalJson(currentAuthor) !== canonicalJson(author) ||
            (frontierExpiresAt !== undefined &&
              receivedAt >= frontierExpiresAt) ||
            [currentPeer, currentSelf].some(
              ({ identity }) =>
                identity.issuedAt > latestPeerTime(receivedAt) ||
                identity.expiresAt <= receivedAt,
            ) ||
            currentAuthor.identity.issuedAt > latestPeerTime(receivedAt) ||
            [rule, ...versions].some(
              (version) =>
                !policy.replication.some(
                  (entry) =>
                    entry.subject.computer.computerId ===
                      pair.peer.computerId &&
                    ownerKeyOf(entry.subject.owner) ===
                      ownerKeyOf(input.owner) &&
                    entry.recordFamily === rule.recordFamily &&
                    entry.recordSchemaVersion === version.recordSchemaVersion &&
                    entry.actions.includes("read") &&
                    entry.expiresAt > receivedAt,
                ),
            ) ||
            policy.replication.some(
              (entry) =>
                (entry.ruleId === rule.ruleId ||
                  versions.some(
                    (version) => version.ruleId === entry.ruleId,
                  )) &&
                entry.expiresAt <= receivedAt,
            )
          )
            return yield* new FleetPeerSyncClientError({
              message:
                "Current pairing, signed law or author authority changed during peer transfer.",
              changedDuringTransfer: true,
            })
          return receivedAt
        })
      const spaceScope = {
        kind: "space" as const,
        space: { kind: "space" as const, spaceId: input.spaceId },
      }
      const readRetainedPrefix = (
        scope: Parameters<typeof facts.readAuthorStreamHead>[0]["scope"],
        streamId: string,
      ) =>
        Effect.gen(function* () {
          const currentHead = yield* facts.readAuthorStreamHead({
            scope,
            author: author.identity.author,
            streamId,
          })
          return {
            currentHead,
            retainedSequence: currentHead?.payload.stream.sequence ?? 0,
          }
        })
      const retainedThrough = (
        streams: ReadonlyArray<{
          readonly streamId: string
          readonly throughSequence: number
        }>,
      ) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const retained = new Map<
              string,
              { readonly sequence: number; readonly factId: string | undefined }
            >()
            const current = new Set<string>()
            for (const stream of streams) {
              const prefix = yield* readRetainedPrefix(
                spaceScope,
                stream.streamId,
              )
              retained.set(stream.streamId, {
                sequence: prefix.retainedSequence,
                factId: prefix.currentHead?.factId,
              })
              if (
                prefix.retainedSequence >= stream.throughSequence &&
                prefix.currentHead?.payload.recordFamily ===
                  rule.recordFamily &&
                [rule, ...versions].some(
                  (version) =>
                    version.recordSchemaVersion ===
                    prefix.currentHead?.payload.recordSchemaVersion,
                )
              )
                current.add(stream.streamId)
            }
            if (current.size > 0) yield* assertCurrent()
            return { retained, current }
          }),
          database,
        )
      const verifyRanged = (range: {
        readonly scope: FleetFactScope
        readonly entries: ReadonlyArray<PullEntry>
      }) =>
        Effect.gen(function* () {
          const ranged = range.entries.map((entry) => ({
            entry,
            author: entry.envelope.payload.author,
          }))
          if (
            ranged.length === 0 ||
            ranged.length !== range.entries.length ||
            ranged.some(
              ({ entry: { envelope, frontier }, author: entryAuthor }) =>
                canonicalJson(authorPrincipal(entryAuthor)) !==
                  canonicalJson(authorPrincipal(author.identity.author)) ||
                canonicalJson(envelope.payload.scope) !==
                  canonicalJson(range.scope) ||
                envelope.payload.recordFamily !== rule.recordFamily ||
                (envelope.payload.recordSchemaVersion !==
                  rule.recordSchemaVersion &&
                  !versions.some(
                    (version) =>
                      version.recordSchemaVersion ===
                      envelope.payload.recordSchemaVersion,
                  ) &&
                  !heldVersion(
                    rule.recordFamily,
                    envelope.payload.recordSchemaVersion,
                  )) ||
                frontier.sourceComputer.computerId !== input.authorComputerId,
            )
          )
            return yield* refuse(
              "The transferred batch diverges from its exact signed author stream and family range.",
            )
          return ranged
        })
      const trustStreams = (lawFrontierDigest: string) => [
        {
          authorComputerId: input.authorComputerId,
          streamId: fleetComputerAuthorIdentityStreamId(
            { computerId: input.authorComputerId },
            lawFrontierDigest,
          ),
        },
      ]
      return {
        computer,
        pair,
        policy,
        rule,
        versions,
        publicAuthority,
        peerAuthor,
        author,
        assertCurrent,
        formerAuthor,
        spaceScope,
        readRetainedPrefix,
        retainedThrough,
        verifyRanged,
        trustStreams,
      }
    })
  type PullAuthority = Effect.Success<ReturnType<typeof pullAuthority>>
  const signedHeadOf = (
    input: PullInput,
    stream: {
      readonly streamId: string
      readonly head: FleetFactFrontier
      readonly retainedSequence: number
      readonly retainedFactId: string | undefined
      readonly throughSequence: number
    },
  ) => {
    const head = stream.head.streams.find(
      (entry) => entry.streamId === stream.streamId,
    )
    if (
      head === undefined ||
      stream.head.sourceComputer.computerId !== input.authorComputerId ||
      stream.head.gaps.length !== 0
    )
      return refuse(
        "Pull requires the exact original author's gap-free frontier and selected stream.",
      )
    if (stream.throughSequence > head.contiguousSequence)
      return refuse(
        "The requested original prefix exceeds the independently signed advertised author head.",
      )
    if (
      stream.retainedSequence > head.contiguousSequence ||
      (stream.retainedSequence === head.contiguousSequence &&
        stream.retainedFactId !== head.contiguousFact?.factId)
    )
      return refuse(
        "The advertised peer prefix regressed or conflicts with the retained original stream.",
      )
    return Effect.void
  }
  const predecessorsOf = ({ envelope }: PullEntry) => [
    ...envelope.payload.causalParents.map((parent) => parent.factId),
    ...(envelope.payload.stream.previousFact === null
      ? []
      : [envelope.payload.stream.previousFact.factId]),
  ]
  const frontierHeadsOf = ({ frontier }: PullEntry) =>
    frontier.streams.flatMap((stream) =>
      stream.contiguousFact === null ? [] : [stream.contiguousFact.factId],
    )
  type PulledGroup = {
    readonly authority: PullAuthority
    readonly input: PullInput
    readonly scope: FleetFactScope
    readonly expiresAt: string
    readonly pulled: ReadonlyArray<PulledStream>
  }
  type PooledStream = {
    readonly group: PulledGroup
    readonly stream: PulledStream
  }
  const heldAmong = (factIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const held = new Set<string>()
      const unique = [...new Set(factIds)]
      for (let start = 0; start < unique.length; start += 500) {
        const rows = yield* database.db
          .select({ factId: outerFleetFacts.factId })
          .from(outerFleetFacts)
          .where(
            inArray(outerFleetFacts.factId, unique.slice(start, start + 500)),
          )
        for (const row of rows) held.add(row.factId)
      }
      return held
    })
  const pooledFrom = (pooled: PooledStream, from: number): PooledStream =>
    from <= 0
      ? pooled
      : {
          group: pooled.group,
          stream: {
            ...pooled.stream,
            entries: pooled.stream.entries.slice(from),
            ranged: pooled.stream.ranged.slice(from),
          },
        }
  const prunePool = (
    pool: Map<string, ReadonlyArray<PooledStream>>,
    receipted: ReadonlyMap<PooledStream, number>,
  ) =>
    Effect.gen(function* () {
      for (const [streamId, chunks] of pool)
        pool.set(
          streamId,
          chunks.map((pooled) =>
            pooledFrom(pooled, receipted.get(pooled) ?? 0),
          ),
        )
      const firstOf = (chunks: ReadonlyArray<PooledStream>) =>
        chunks.find(({ stream }) => stream.entries.length > 0)?.stream
          .entries[0]?.envelope.factId
      const firsts = [...pool.values()].flatMap((chunks) => {
        const first = firstOf(chunks)
        return first === undefined ? [] : [first]
      })
      if (firsts.length === 0) return
      const heldFirst = yield* heldAmong(firsts)
      const moved = [...pool].filter(([, chunks]) => {
        const first = firstOf(chunks)
        return first !== undefined && heldFirst.has(first)
      })
      if (moved.length === 0) return
      const held = yield* heldAmong(
        moved.flatMap(([, chunks]) =>
          chunks.flatMap(({ stream }) =>
            stream.entries.map((entry) => entry.envelope.factId),
          ),
        ),
      )
      for (const [streamId, chunks] of moved)
        pool.set(
          streamId,
          chunks.map((pooled) => {
            const kept = pooled.stream.entries.findIndex(
              (entry) => !held.has(entry.envelope.factId),
            )
            return pooledFrom(
              pooled,
              kept === -1 ? pooled.stream.entries.length : kept,
            )
          }),
        )
    })
  const missingOf = (pooled: ReadonlyArray<PooledStream>) =>
    Effect.gen(function* () {
      const firsts = pooled.flatMap(({ stream }) => {
        const first = stream.entries[0]
        return first === undefined
          ? []
          : [
              {
                streamId: stream.streamId,
                cited: [...predecessorsOf(first), ...frontierHeadsOf(first)],
              },
            ]
      })
      const held = yield* heldAmong(firsts.flatMap(({ cited }) => cited))
      return new Map(
        firsts.map(({ streamId, cited }) => [
          streamId,
          [...new Set(cited.filter((factId) => !held.has(factId)))].sort(),
        ]),
      )
    })
  const admitPulledGroups = (
    groups: ReadonlyArray<PulledGroup>,
    limit?: number,
  ) =>
    admitPulledTogether(groups, limit).pipe(
      Effect.catchIf(
        (cause): cause is FleetPeerSyncClientError =>
          cause instanceof FleetPeerSyncClientError &&
          cause.unavailable !== true &&
          cause.changedDuringTransfer !== true,
        (cause) =>
          groups.flatMap(({ pulled }) => pulled).length > 1
            ? Effect.logWarning(
                "Records from a paired computer could not be admitted together; this computer admits them one stream at a time.",
                {
                  streams: groups.flatMap(({ pulled }) => pulled).length,
                  reason: ownerRefusalReason(cause),
                },
              ).pipe(Effect.andThen(admitPulledOneByOne(groups, limit)))
            : Effect.succeed(
                groups.map(
                  ({ pulled }) =>
                    new Map<string, FleetPeerPullOutcome>(
                      pulled.map(({ streamId }) => [
                        streamId,
                        {
                          status: "refused",
                          admitted: 0,
                          reason: cause.message,
                        },
                      ]),
                    ),
                ),
              ),
      ),
    )
  const admitPulledOneByOne = (
    groups: ReadonlyArray<PulledGroup>,
    limit?: number,
  ) =>
    Effect.gen(function* () {
      const outcomes = groups.map(
        ({ pulled }) =>
          new Map<string, FleetPeerPullOutcome>(
            pulled.map(({ streamId }) => [
              streamId,
              { status: "awaiting_predecessor", admitted: 0, missing: [] },
            ]),
          ),
      )
      type Piece = {
        readonly group: PulledGroup
        readonly index: number
        readonly stream: PulledStream
        readonly taken: number
        readonly frontierId: string | null
      }
      const takenOutcome = (
        piece: Piece,
        outcome: FleetPeerPullOutcome,
      ): FleetPeerPullOutcome => {
        if (
          outcome.status === "converged" ||
          outcome.status === "continued" ||
          outcome.status === "refused"
        )
          return { ...outcome, admitted: piece.taken + outcome.admitted }
        return outcome.status === "awaiting_predecessor" &&
          piece.taken > 0 &&
          piece.frontierId !== null
          ? {
              status: "continued",
              admitted: piece.taken,
              frontierId: piece.frontierId,
            }
          : outcome
      }
      let pending: ReadonlyArray<Piece> = groups.flatMap((group, index) =>
        group.pulled.map((stream) => ({
          group,
          index,
          stream,
          taken: 0,
          frontierId: null,
        })),
      )
      let admittedInAll = 0
      let progressed = true
      while (progressed && pending.length > 0) {
        progressed = false
        const waiting: Array<Piece> = []
        for (const each of pending) {
          const alone = yield* Effect.result(
            admitPulledTogether(
              [{ ...each.group, pulled: [each.stream] }],
              limit,
            ),
          )
          if (Result.isFailure(alone)) {
            if (
              !(alone.failure instanceof FleetPeerSyncClientError) ||
              alone.failure.unavailable === true ||
              alone.failure.changedDuringTransfer === true
            )
              return yield* Effect.fail(alone.failure)
            outcomes[each.index]?.set(each.stream.streamId, {
              status: "refused",
              admitted: each.taken,
              reason: alone.failure.message,
            })
            continue
          }
          const outcome = alone.success[0]?.get(each.stream.streamId)
          if (outcome === undefined) continue
          outcomes[each.index]?.set(
            each.stream.streamId,
            takenOutcome(each, outcome),
          )
          admittedInAll += outcome.admitted
          if (outcome.admitted > 0) progressed = true
          if (outcome.status === "awaiting_predecessor") {
            waiting.push(each)
            continue
          }
          if (
            outcome.status !== "continued" ||
            outcome.admitted === 0 ||
            (limit !== undefined && admittedInAll >= limit)
          )
            continue
          const held = yield* heldAmong(
            each.stream.entries.map((entry) => entry.envelope.factId),
          )
          const rest = each.stream.entries.findIndex(
            (entry) => !held.has(entry.envelope.factId),
          )
          if (rest > 0)
            waiting.push({
              ...each,
              stream: {
                ...each.stream,
                entries: each.stream.entries.slice(rest),
                ranged: each.stream.ranged.slice(rest),
              },
              taken: each.taken + rest,
              frontierId: outcome.frontierId,
            })
        }
        pending = waiting
      }
      return outcomes
    })
  const admitPulledTogether = (
    groups: ReadonlyArray<PulledGroup>,
    limit?: number,
  ) =>
    Effect.gen(function* () {
      const cited = [
        ...new Set(
          groups.flatMap(({ pulled }) =>
            pulled.flatMap(({ entries }) =>
              entries.flatMap((entry) => [
                ...predecessorsOf(entry),
                ...frontierHeadsOf(entry),
              ]),
            ),
          ),
        ),
      ]
      const held = new Set(
        cited.length === 0
          ? []
          : (yield* database.db
              .select({ factId: outerFleetFacts.factId })
              .from(outerFleetFacts)
              .where(inArray(outerFleetFacts.factId, cited))).map(
              (row) => row.factId,
            ),
      )
      type Admissible = {
        readonly group: PulledGroup
        readonly stream: PulledStream
        readonly entry: PullEntry
        readonly certifiedAuthor: FleetCertifiedComputerAuthorIdentity
        readonly authority: Effect.Success<
          ReturnType<typeof historicalAuthority>
        >
      }
      const streams = groups.flatMap((group) =>
        group.pulled.map((stream) => ({ group, stream })),
      )
      let caps: ReadonlyMap<PulledStream, number> | undefined
      const admissibleWithout = (waiting: ReadonlySet<PulledStream>) =>
        Effect.gen(function* () {
          const present = new Set(held)
          const taken = new Map<PulledStream, Array<Admissible>>(
            streams.map(({ stream }) => [stream, []]),
          )
          const admissible: Array<Admissible> = []
          const cut = new Map<PulledStream, string>()
          let progressed = true
          while (progressed) {
            progressed = false
            for (const { group, stream } of streams) {
              if (waiting.has(stream) || cut.has(stream)) continue
              const streamAdmissible = taken.get(stream) ?? []
              for (const { entry, author: entryAuthor } of stream.ranged.slice(
                streamAdmissible.length,
                caps?.get(stream) ?? stream.ranged.length,
              )) {
                if (
                  !predecessorsOf(entry).every((factId) => present.has(factId))
                )
                  break
                const certifiedAuthor = yield* certificateOf(
                  entryAuthor,
                  group.authority.author.identity,
                )
                const verified = yield* historicalAuthority({
                  authority: group.authority.publicAuthority,
                  certifiedAuthor,
                  admittedAt: entry.envelope.payload.authoredAt,
                }).pipe(
                  Effect.map(Option.some),
                  Effect.catchIf(
                    () => group.authority.formerAuthor,
                    (cause) =>
                      Effect.sync(() => {
                        cut.set(stream, cause.message)
                        return Option.none()
                      }),
                  ),
                )
                if (Option.isNone(verified)) break
                present.add(entry.envelope.factId)
                const next = {
                  group,
                  stream,
                  entry,
                  certifiedAuthor,
                  authority: verified.value,
                }
                streamAdmissible.push(next)
                admissible.push(next)
                progressed = true
              }
              taken.set(stream, streamAdmissible)
            }
          }
          return { present, taken, admissible, cut }
        })
      const planWithout = (quarantined: ReadonlySet<PulledStream>) =>
        Effect.gen(function* () {
          const waiting = new Map<PulledStream, ReadonlyArray<string>>()
          let plan = yield* admissibleWithout(quarantined)
          for (;;) {
            const unheld = streams.flatMap(({ stream }) => {
              const terminal = plan.taken.get(stream)?.at(-1)?.entry
              const missing =
                terminal === undefined
                  ? []
                  : frontierHeadsOf(terminal).filter(
                      (factId) => !plan.present.has(factId),
                    )
              return missing.length === 0 ? [] : [{ stream, missing }]
            })
            if (unheld.length === 0) break
            for (const { stream, missing } of unheld)
              waiting.set(stream, missing)
            plan = yield* admissibleWithout(
              new Set([...quarantined, ...waiting.keys()]),
            )
          }
          return { ...plan, waiting }
        })
      type PullPlan = Effect.Success<ReturnType<typeof planWithout>>
      const cutOutcome = (
        plan: PullPlan,
        stream: PulledStream,
        admitted: number,
      ): FleetPeerPullOutcome | undefined => {
        const reason = plan.cut.get(stream)
        return reason === undefined
          ? undefined
          : { status: "refused", admitted, reason }
      }
      const outcomesOf = (
        plan: PullPlan,
        quarantined: ReadonlyMap<PulledStream, string>,
      ) => {
        const awaitedBy = (stream: PulledStream) => {
          const blocked =
            stream.ranged[(plan.taken.get(stream) ?? []).length]?.entry
          return [
            ...new Set(
              plan.waiting.get(stream) ??
                (blocked === undefined ? [] : predecessorsOf(blocked)).filter(
                  (factId) => !plan.present.has(factId),
                ),
            ),
          ].sort()
        }
        return groups.map(
          ({ pulled }) =>
            new Map<string, FleetPeerPullOutcome>(
              pulled.map((stream) => {
                const evidenceId = quarantined.get(stream)
                return [
                  stream.streamId,
                  evidenceId !== undefined
                    ? { status: "quarantined", admitted: 0, evidenceId }
                    : (cutOutcome(plan, stream, 0) ?? {
                        status: "awaiting_predecessor",
                        admitted: 0,
                        missing: awaitedBy(stream),
                      }),
                ]
              }),
            ),
        )
      }
      const quarantinedIn = (
        admitted: ReadonlyArray<FleetQuarantinedStream>,
        known: ReadonlyMap<PulledStream, string>,
      ) =>
        streams.flatMap(({ group, stream }) => {
          const quarantine = admitted.find(
            (each) =>
              each.streamId === stream.streamId &&
              each.authorComputerId === group.input.authorComputerId &&
              each.ownerId === fleetOwnerRefId(group.input.owner),
          )
          return quarantine === undefined || known.has(stream)
            ? []
            : [{ stream, evidenceId: quarantine.evidenceId }]
        })
      const uncapped = yield* planWithout(new Set())
      const firstPlan =
        limit === undefined || uncapped.admissible.length <= limit
          ? uncapped
          : yield* Effect.suspend(() => {
              const counted = new Map<PulledStream, number>()
              for (const { stream } of streams) counted.set(stream, 0)
              for (const { stream } of uncapped.admissible.slice(0, limit))
                counted.set(stream, (counted.get(stream) ?? 0) + 1)
              caps = counted
              return planWithout(new Set())
            })
      if (firstPlan.admissible.length === 0)
        return outcomesOf(firstPlan, new Map())
      const quarantined = new Map<PulledStream, string>()
      const attempt = (plan: PullPlan) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const { taken, admissible } = plan
            const outcomes = outcomesOf(plan, quarantined)
            if (admissible.length === 0) return Option.some(outcomes)
            for (const group of groups) {
              const receivedAt = yield* group.authority.assertCurrent(
                group.expiresAt,
              )
              if (
                admissible.some(
                  (admitted) =>
                    admitted.group === group &&
                    admitted.entry.envelope.payload.authoredAt >
                      latestPeerTime(receivedAt),
                )
              )
                return yield* refuse(
                  "A ranged fact claims an authoring time later than its receipt.",
                )
            }
            yield* Effect.forEach(
              admissible,
              ({ entry }) =>
                receiveJournalContent({
                  database,
                  envelope: entry.envelope,
                  content: entry.content ?? [],
                }).pipe(
                  Effect.provideService(FleetEd25519Verifier, verifier),
                  Effect.mapError(
                    (cause) =>
                      new FleetPeerSyncClientError({
                        message:
                          "The transferred Journal content does not match the entries it travels with, or could not be stored.",
                        cause,
                      }),
                  ),
                ),
              { discard: true },
            )
            const admitted = yield* facts
              .admitPeerBatch(
                admissible.map(
                  ({ group, entry, certifiedAuthor, authority: held }) => ({
                    envelope: entry.envelope,
                    frontier: entry.frontier,
                    expectedContext: group.input.owner,
                    expectedComputer: {
                      computerId: group.input.authorComputerId,
                    },
                    expectedScope: group.scope,
                    certifiedAuthor,
                    ...held,
                    admittedAt: entry.envelope.payload.authoredAt,
                  }),
                ),
              )
              .pipe(
                Effect.provideService(FleetPulledFrom, [
                  ...new Set(
                    groups.map((group) => group.authority.pair.peer.computerId),
                  ),
                ]),
                Effect.mapError((cause) =>
                  peerSyncFailure(cause.message, cause),
                ),
              )
            yield* discardUnadmittedJournalContent({
              database,
              deliveries: admissible.map(({ entry }) => ({
                envelope: entry.envelope,
                content: entry.content ?? [],
              })),
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new FleetPeerSyncClientError({
                    message:
                      "Journal content of entries this computer refused could not be removed.",
                    cause,
                  }),
              ),
            )
            if (admitted.status === "quarantined") {
              const named = quarantinedIn(admitted.streams, quarantined)
              if (named.length === 0) {
                const evidenceId = admitted.streams[0]?.evidenceId ?? ""
                for (const { stream } of streams)
                  quarantined.set(stream, evidenceId)
                return Option.some(outcomesOf(plan, quarantined))
              }
              for (const { stream, evidenceId } of named)
                quarantined.set(stream, evidenceId)
              return Option.none()
            }
            const receipted = new Set(
              admitted.receipts.map((receipt) => receipt.factId),
            )
            for (const [index, { pulled }] of groups.entries())
              for (const stream of pulled) {
                const streamAdmissible = taken.get(stream) ?? []
                const terminal = streamAdmissible.at(-1)?.entry
                if (terminal === undefined) continue
                if (
                  !(yield* facts.frontierHeadsHeld({
                    frontierId: terminal.frontier.frontierId,
                  }))
                )
                  return yield* refuse(
                    "A transferred prefix cannot advance before all original causal facts are present.",
                  )
                const complete =
                  stream.nextAfterSequence === null &&
                  streamAdmissible.length === stream.entries.length
                const head = stream.head.streams.find(
                  (entry) => entry.streamId === stream.streamId,
                )
                if (
                  complete &&
                  stream.throughSequence === head?.contiguousSequence &&
                  terminal.frontier.frontierId !== stream.head.frontierId
                )
                  return yield* refuse(
                    "A completed range must reach the exact signed advertised frontier.",
                  )
                const admittedHere = streamAdmissible.filter(({ entry }) =>
                  receipted.has(entry.envelope.factId),
                ).length
                outcomes[index]?.set(
                  stream.streamId,
                  cutOutcome(plan, stream, admittedHere) ?? {
                    status: complete ? "converged" : "continued",
                    admitted: admittedHere,
                    frontierId: terminal.frontier.frontierId,
                  },
                )
              }
            return Option.some(outcomes)
          }),
          database,
        )
      let plan = firstPlan
      for (;;) {
        const settled = yield* attempt(plan)
        if (Option.isSome(settled)) return settled.value
        plan = yield* planWithout(new Set(quarantined.keys()))
      }
    })
  const verifySigned = (
    authority: PullAuthority,
    signed: {
      readonly signer: FleetFullComputerFactAuthor
      readonly authorFrontierId: string
      readonly policyDigest: string
      readonly issuedAt: string
      readonly expiresAt: string
      readonly digest: string
      readonly keyId: string
      readonly signedPayloadSha256: string
      readonly signatureMultibase: string
    },
  ) =>
    Effect.gen(function* () {
      const expectedPolicyDigest = yield* verifier.sha256(
        new TextEncoder().encode(
          canonicalJson(spaceLawDigestBody(authority.policy)),
        ),
      )
      const now = new Date(yield* Clock.currentTimeMillis).toISOString()
      const peerAuthor = authority.peerAuthor
      return (
        canonicalJson(signed.signer) ===
          canonicalJson(peerAuthor.identity.author) &&
        signed.authorFrontierId === peerAuthor.frontierId &&
        signed.policyDigest === expectedPolicyDigest &&
        signed.issuedAt <= latestPeerTime(now) &&
        signed.expiresAt > now &&
        signed.expiresAt <= peerAuthor.identity.expiresAt &&
        signed.keyId === peerAuthor.identity.signingKey.keyId &&
        signed.signedPayloadSha256 === signed.digest &&
        (yield* verifier.verifyEd25519({
          payload: new TextEncoder().encode(signed.digest),
          publicKeyMultibase: peerAuthor.identity.signingKey.publicKeyMultibase,
          signature: signed.signatureMultibase,
        }))
      )
    })
  const inTurn = <A, E>(
    effect: Effect.Effect<A, E, Scope.Scope>,
    lane: PermitsInTurn = turn,
  ) =>
    lane
      .withPermits(1)(Effect.scoped(effect))
      .pipe(
        handTurnOn,
        Effect.retry({
          times: FLEET_PEER_TRANSFER_TRIES_AFTER_CHANGE,
          while: (cause) =>
            cause instanceof FleetPeerSyncClientError &&
            cause.changedDuringTransfer === true,
        }),
        retryWithinOneAnswer,
        Effect.timeout("30 seconds"),
        Effect.mapError((cause) =>
          cause instanceof FleetPeerSyncClientError
            ? cause
            : peerSyncFailure(
                "The bounded authenticated peer pull could not retain a verified prefix.",
                cause,
              ),
        ),
      )
  const verifyRangesResponse = (verified: {
    readonly authority: Effect.Success<ReturnType<typeof pullAuthority>>
    readonly input: PullInput
    readonly request: FleetFactSyncRangesRequest
    readonly wanted: ReadonlyArray<{
      readonly streamId: string
      readonly afterSequence: number
      readonly throughSequence: number
      readonly heldFactId: string | undefined
    }>
    readonly response: FleetFactSyncRangesResponse
  }) =>
    Effect.gen(function* () {
      const { authority, input, request, wanted, response } = verified
      const { computer, pair } = authority
      const scope = authority.spaceScope
      const statement = response.signed.statement
      const {
        kind: _kind,
        signer: _signer,
        authorFrontierId: _authorFrontierId,
        policyDigest: _policyDigest,
        heads: _heads,
        issuedAt: _issuedAt,
        expiresAt: _expiresAt,
        ...binding
      } = statement
      const {
        heldTrust: _heldTrust,
        streams: _streams,
        maximumFacts: _maximumFacts,
        maximumBytes: _maximumBytes,
        ...requested
      } = request
      const digest = yield* fleetFactSyncRangesStatementDigest(statement).pipe(
        Effect.provideService(FleetEd25519Verifier, verifier),
      )
      if (
        response.exchangeId !== request.exchangeId ||
        response.sourceComputer.computerId !== pair.peer.computerId ||
        response.targetComputer.computerId !== computer.computerId ||
        response.ranges.length === 0 ||
        canonicalJson(binding) !==
          canonicalJson({
            ...requested,
            sourceComputer: request.targetComputer,
            targetComputer: request.sourceComputer,
          }) ||
        !(yield* verifySigned(authority, {
          ...statement,
          digest,
          keyId: response.signed.signature.keyId,
          signedPayloadSha256: response.signed.signature.signedPayloadSha256,
          signatureMultibase: response.signed.signature.signatureMultibase,
        }))
      )
        return yield* refuse(
          "The signed peer ranges do not bind the exact current request, owner law, certificate, and verification interval.",
        )
      const pulled: Array<PulledStream> = []
      for (const [index, range] of response.ranges.entries()) {
        const asked = wanted[index]
        const head = statement.heads[index]
        if (
          asked === undefined ||
          head === undefined ||
          range.streamId !== asked.streamId ||
          head.streamId !== asked.streamId ||
          range.afterSequence !== asked.afterSequence ||
          range.throughSequence !== asked.throughSequence ||
          canonicalJson(head.frontier.scope) !== canonicalJson(scope)
        )
          return yield* refuse(
            "The transferred batch diverges from its exact signed author stream and family range.",
          )
        yield* signedHeadOf(input, {
          streamId: asked.streamId,
          head: head.frontier,
          retainedSequence: asked.afterSequence,
          retainedFactId: asked.heldFactId,
          throughSequence: asked.throughSequence,
        })
        pulled.push({
          streamId: asked.streamId,
          throughSequence: asked.throughSequence,
          head: head.frontier,
          entries: range.entries,
          ranged: yield* authority.verifyRanged({
            scope,
            entries: range.entries,
          }),
          nextAfterSequence: range.nextAfterSequence,
        })
      }
      return { response, pulled, expiresAt: statement.expiresAt }
    })
  type SliceInput = PullInput & {
    readonly streams: ReadonlyArray<{
      readonly streamId: string
      readonly throughSequence: number
    }>
    readonly window: number
    readonly bulk?: boolean
    readonly pooledThrough?: ReadonlyMap<
      string,
      { readonly sequence: number; readonly factId: string }
    >
  }
  type FetchedSlice = {
    readonly outcomes: ReadonlyMap<string, FleetPeerPullOutcome>
    readonly skipped: ReadonlySet<string>
    readonly group: PulledGroup | null
  }
  const fetchSlice = <E>(
    input: SliceInput,
    admitFetched: (
      fetched: FetchedSlice,
    ) => Effect.Effect<number, E, Scope.Scope>,
  ) =>
    inTurn(
      Effect.gen(function* () {
        const prepared = yield* prepareSlice(input)
        return yield* admitFetched({
          outcomes: prepared.outcomes,
          skipped: prepared.skipped,
          group: yield* prepared.transfer,
        })
      }),
      laneOf(input.bulk),
    )
  const prepareSlice = (input: SliceInput) =>
    Effect.gen(function* () {
      const { maximumFacts, maximumBytes } = yield* pullBounds(input)
      const authority = yield* pullAuthority(input)
      const { computer, pair, policy, rule, author } = authority
      const outcomes = new Map<string, FleetPeerPullOutcome>()
      const retained = yield* authority.retainedThrough(input.streams)
      const wanted = input.streams.flatMap((stream) => {
        if (retained.current.has(stream.streamId)) {
          outcomes.set(stream.streamId, { status: "current", admitted: 0 })
          return []
        }
        const stored = retained.retained.get(stream.streamId)
        const pooled = input.pooledThrough?.get(stream.streamId)
        const held =
          pooled !== undefined && pooled.sequence > (stored?.sequence ?? 0)
            ? pooled
            : stored
        const afterSequence = held?.sequence ?? 0
        if (afterSequence >= stream.throughSequence) {
          outcomes.set(stream.streamId, { status: "current", admitted: 0 })
          return []
        }
        return [
          {
            ...stream,
            throughSequence: Math.min(
              stream.throughSequence,
              afterSequence + Math.max(1, input.window),
            ),
            afterSequence,
            heldFactId: held?.factId,
          },
        ]
      })
      const now = yield* Clock.currentTimeMillis
      const awaitedKey = (streamId: string) =>
        canonicalJson([
          input.pairId,
          input.owner,
          input.spaceId,
          input.ruleId,
          input.authorComputerId,
          streamId,
        ])
      const stillAwaited = wanted.flatMap((stream) => {
        const kept = awaited.get(awaitedKey(stream.streamId))
        return kept !== undefined &&
          (kept.throughSequence === stream.throughSequence ||
            kept.outcome.status === "quarantined") &&
          kept.retryAt > now
          ? [{ streamId: stream.streamId, kept }]
          : []
      })
      const missingOf = (kept: AwaitedStream) =>
        kept.outcome.status === "awaiting_predecessor"
          ? kept.outcome.missing
          : []
      const awaitedIds = [
        ...new Set(stillAwaited.flatMap(({ kept }) => missingOf(kept))),
      ]
      const arrived = new Set(
        awaitedIds.length === 0
          ? []
          : (yield* database.db
              .select({ factId: outerFleetFacts.factId })
              .from(outerFleetFacts)
              .where(inArray(outerFleetFacts.factId, awaitedIds))).map(
              (row) => row.factId,
            ),
      )
      const skipped = new Set<string>()
      for (const { streamId, kept } of stillAwaited)
        if (!missingOf(kept).some((factId) => arrived.has(factId))) {
          skipped.add(streamId)
          outcomes.set(streamId, kept.outcome)
        }
      const asked = wanted.filter((stream) => !skipped.has(stream.streamId))
      if (asked.length === 0)
        return {
          outcomes,
          skipped,
          transfer: Effect.succeed<PulledGroup | null>(null),
        }
      const request = yield* Schema.decodeUnknownEffect(
        FleetFactSyncRangesRequestSchema,
      )({
        protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
        exchangeId: yield* crypto.randomUUIDv4,
        sourceComputer: computer,
        targetComputer: pair.peer,
        owner: input.owner,
        space: { spaceId: input.spaceId },
        ruleId: input.ruleId,
        expectedPolicyRevision: policy.revision,
        family: {
          recordFamily: rule.recordFamily,
          recordSchemaVersion: rule.recordSchemaVersion,
        },
        author: author.identity.author,
        ...(input.additionalVersions === undefined
          ? {}
          : { additionalVersions: input.additionalVersions }),
        heldTrust: [],
        streams: asked.map(({ streamId, afterSequence, throughSequence }) => ({
          streamId,
          afterSequence,
          throughSequence,
        })),
        maximumFacts,
        maximumBytes,
      })
      const scope = authority.spaceScope
      const transfer = Effect.gen(function* () {
        const post = yield* openTransport(pair)
        const postRanges = (held: ReadonlyArray<FleetHeldStream>) =>
          Effect.gen(function* () {
            const response = yield* post(
              "ranges",
              "fact-sync.ranges.request",
              { ...request, heldTrust: held },
              "fact-sync.ranges.response",
            )
            return yield* verifyRangesResponse({
              authority,
              input,
              request,
              wanted: asked,
              response,
            })
          })
        const taken = yield* pageFleetClosure({
          expected: authority.trustStreams(author.lawFrontierDigest),
          held: (streams) => heldTrust(input.owner, streams),
          page: (held) =>
            postRanges(held).pipe(
              Effect.tap(({ response }) =>
                admitTrust({
                  owner: input.owner,
                  spaceId: input.spaceId,
                  trust: response.trust,
                }),
              ),
              Effect.map((value) => ({
                value,
                complete: !value.response.moreTrust,
                needs: value.response.needs,
              })),
            ),
          stalled: refuse(
            "The peer's continued certificate history admitted nothing new.",
          ),
        })
        const group: PulledGroup | null = {
          authority,
          input,
          scope,
          expiresAt: taken.expiresAt,
          pulled: taken.pulled,
        }
        return group
      })
      return { outcomes, skipped, transfer }
    })
  const noteAwaited = (
    input: PullInput,
    asked: ReadonlyArray<{
      readonly streamId: string
      readonly throughSequence: number
    }>,
    outcomes: ReadonlyMap<string, FleetPeerPullOutcome>,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const awaitedKey = (streamId: string) =>
        canonicalJson([
          input.pairId,
          input.owner,
          input.spaceId,
          input.ruleId,
          input.authorComputerId,
          streamId,
        ])
      for (const stream of asked) {
        const key = awaitedKey(stream.streamId)
        const outcome = outcomes.get(stream.streamId)
        if (
          outcome === undefined ||
          (outcome.status !== "refused" &&
            outcome.status !== "quarantined" &&
            (outcome.status !== "awaiting_predecessor" ||
              outcome.missing.length === 0))
        ) {
          awaited.delete(key)
          continue
        }
        const prior = awaited.get(key)
        const again =
          prior !== undefined &&
          (prior.throughSequence === stream.throughSequence ||
            outcome.status === "quarantined") &&
          canonicalJson(prior.outcome) === canonicalJson(outcome)
        const backoffMillis = again
          ? Math.min(prior.backoffMillis * 2, AWAITED_STREAM_RETRY_LAST_MILLIS)
          : AWAITED_STREAM_RETRY_FIRST_MILLIS
        awaited.delete(key)
        awaited.set(key, {
          throughSequence: stream.throughSequence,
          outcome,
          retryAt: now + backoffMillis,
          backoffMillis,
        })
        for (const oldest of awaited.keys()) {
          if (awaited.size <= AWAITED_STREAMS_KEPT) break
          awaited.delete(oldest)
        }
        const details = {
          spaceId: input.spaceId,
          streamId: stream.streamId,
          throughSequence: stream.throughSequence,
          ...(outcome.status === "refused"
            ? { reason: outcome.reason }
            : outcome.status === "quarantined"
              ? { evidenceId: outcome.evidenceId }
              : { missing: outcome.missing }),
        }
        if (outcome.status === "quarantined") {
          if (!again)
            yield* Effect.logWarning(
              "A paired computer's stream is quarantined: its author signed two different entries at one position, so nothing from there on is admitted, while the other streams of its pull are admitted on their own. It is pulled again after a wait that doubles from 30 seconds to 10 minutes.",
              details,
            )
        } else if (outcome.status === "refused") {
          if (!again)
            yield* Effect.logInfo(
              "A paired computer's stream was refused while the others of its pull were admitted; it is pulled again when the stream moves, or after a wait that doubles from 30 seconds to 10 minutes.",
              details,
            )
        } else if (!again)
          yield* Effect.logDebug(
            "A paired computer's stream waits for facts this computer does not hold; it is pulled again when one of them arrives, when the stream moves, or after a wait that doubles from 30 seconds to 10 minutes.",
            details,
          )
        else if (prior.backoffMillis === AWAITED_STREAM_RETRY_FIRST_MILLIS)
          yield* Effect.logInfo(
            "A paired computer's stream still waits for facts this computer does not hold after it was pulled again; it is pulled again when one of them arrives, when the stream moves, or after a wait that doubles up to 10 minutes.",
            details,
          )
      }
    })
  const exchangeRanges = (
    input: PullInput & {
      readonly streams: ReadonlyArray<{
        readonly streamId: string
        readonly throughSequence: number
      }>
      readonly until?: number
      readonly bulk?: boolean
    },
  ) =>
    Effect.gen(function* () {
      const { maximumFacts } = yield* pullBounds(input).pipe(
        Effect.mapError((cause) =>
          peerSyncFailure(
            "The bounded authenticated peer pull could not retain a verified prefix.",
            cause,
          ),
        ),
      )
      const until =
        input.until ??
        (yield* Clock.currentTimeMillis) + FLEET_PEER_SYNC_PULL_MILLIS
      const wanted = new Map(
        input.streams.map((stream) => [stream.streamId, stream]),
      )
      const outcomes = new Map<string, FleetPeerPullOutcome>()
      const admittedHere = new Map<string, number>()
      const frontiers = new Map<string, string>()
      const pool = new Map<string, ReadonlyArray<PooledStream>>()
      const finished = new Set<string>()
      const noted = new Set<string>()
      const deferred = new Set<string>()
      let order = [...wanted.keys()]
      let fetchedOnce = false
      const finish = (streamId: string, outcome: FleetPeerPullOutcome) => {
        finished.add(streamId)
        pool.delete(streamId)
        outcomes.set(streamId, outcome)
      }
      const pooledStreams = () => [...pool.values()].flat()
      const lastPooled = (streamId: string) =>
        pool.get(streamId)?.at(-1)?.stream.entries.at(-1)?.envelope
      const take = (sliced: FetchedSlice, asked: ReadonlyArray<string>) => {
        for (const [streamId, outcome] of sliced.outcomes) {
          finish(streamId, outcome)
          if (sliced.skipped.has(streamId)) deferred.add(streamId)
        }
        for (const streamId of asked)
          if (!sliced.skipped.has(streamId)) noted.add(streamId)
        let pulled = 0
        for (const stream of sliced.group?.pulled ?? [])
          if (sliced.group !== null && stream.entries.length > 0) {
            pool.set(stream.streamId, [
              ...(pool.get(stream.streamId) ?? []),
              { group: sliced.group, stream },
            ])
            pulled += stream.entries.length
          }
        return pulled
      }
      const admitPool = (permitHeld: boolean) =>
        Effect.gen(function* () {
          let total = 0
          for (;;) {
            const byGroup = new Map<PulledGroup, Array<PooledStream>>()
            for (const pooled of pooledStreams())
              byGroup.set(pooled.group, [
                ...(byGroup.get(pooled.group) ?? []),
                pooled,
              ])
            const grouped = [...byGroup]
            const groups = grouped.map(([group, pooled]) => ({
              ...group,
              pulled: pooled.map(({ stream }) => stream),
            }))
            if (groups.length === 0) return total
            const startedAt = yield* Clock.currentTimeMillis
            const admitting = withoutTraceSpans(
              admitPulledGroups(groups, admissionPace.facts()),
            ).pipe(Effect.onInterrupt(() => Effect.sync(admissionPace.cut)))
            const settled = permitHeld
              ? yield* admitting
              : yield* laneOf(input.bulk)
                  .withPermits(1)(admitting)
                  .pipe(handTurnOn)
            let admitted = 0
            for (const group of settled)
              for (const outcome of group.values()) admitted += outcome.admitted
            admissionPace.admitted(
              admitted,
              (yield* Clock.currentTimeMillis) - startedAt,
            )
            const receipted = new Map<PooledStream, number>()
            for (const [index, group] of settled.entries()) {
              const pooledHere = grouped[index]?.[1] ?? []
              for (const [streamId, outcome] of group) {
                admittedHere.set(
                  streamId,
                  (admittedHere.get(streamId) ?? 0) + outcome.admitted,
                )
                const pooled = pooledHere.find(
                  ({ stream }) => stream.streamId === streamId,
                )
                if (pooled !== undefined && outcome.admitted > 0)
                  receipted.set(pooled, outcome.admitted)
                if (outcome.status === "refused")
                  finish(streamId, {
                    ...outcome,
                    admitted: admittedHere.get(streamId) ?? 0,
                  })
                else if (outcome.status === "quarantined")
                  finish(streamId, outcome)
                else if (
                  outcome.status === "converged" ||
                  outcome.status === "continued"
                )
                  frontiers.set(streamId, outcome.frontierId)
              }
            }
            yield* prunePool(pool, receipted)
            for (const [streamId, chunks] of pool)
              if (chunks.every(({ stream }) => stream.entries.length === 0)) {
                pool.delete(streamId)
                const asked = wanted.get(streamId)
                const frontierId = frontiers.get(streamId)
                const through = chunks.at(-1)?.stream.throughSequence ?? 0
                if (
                  asked !== undefined &&
                  frontierId !== undefined &&
                  through >= asked.throughSequence
                )
                  finish(streamId, {
                    status: "converged",
                    admitted: admittedHere.get(streamId) ?? 0,
                    frontierId,
                  })
              }
            total += admitted
            if (admitted === 0 || (yield* Clock.currentTimeMillis) >= until)
              return total
          }
        })
      const ahead = () =>
        order
          .filter((streamId) => {
            if (finished.has(streamId)) return false
            const chunks = pool.get(streamId)
            if (chunks === undefined) return true
            const last = lastPooled(streamId)
            const asked = wanted.get(streamId)
            return (
              chunks.length === 1 &&
              last !== undefined &&
              asked !== undefined &&
              last.payload.stream.sequence < asked.throughSequence
            )
          })
          .slice(0, FLEET_FACT_SYNC_MAX_STREAMS)
      const fetchPace =
        input.bulk === true ? fetchPaceOf(input.pairId) : admissionPace
      const fetchAhead = Effect.gen(function* () {
        let total = 0
        for (;;) {
          const pooledEntries = pooledStreams().reduce(
            (count, { stream }) => count + stream.entries.length,
            0,
          )
          const next =
            (yield* Clock.currentTimeMillis) < until &&
            pooledEntries <= POOLED_AHEAD_ENTRIES
              ? ahead()
              : []
          if (next.length === 0) return total + (yield* admitPool(true))
          const fetchFacts = Math.min(maximumFacts, fetchPace.facts())
          const prepared = yield* prepareSlice({
            ...input,
            maximumFacts: fetchFacts,
            streams: next.flatMap((streamId) => {
              const stream = wanted.get(streamId)
              return stream === undefined ? [] : [stream]
            }),
            window: Math.floor(fetchFacts / next.length),
            pooledThrough: new Map(
              next.flatMap((streamId) => {
                const last = lastPooled(streamId)
                return last === undefined
                  ? []
                  : [
                      [
                        streamId,
                        {
                          sequence: last.payload.stream.sequence,
                          factId: last.factId,
                        },
                      ] as const,
                    ]
              }),
            ),
          }).pipe(Effect.result)
          if (Result.isFailure(prepared))
            return total + (yield* admitPool(true))
          const transferring = yield* Effect.forkScoped(
            Effect.gen(function* () {
              const startedAt = yield* Clock.currentTimeMillis
              const group = yield* prepared.success.transfer
              return {
                group,
                millis: (yield* Clock.currentTimeMillis) - startedAt,
              }
            }),
          )
          total += yield* admitPool(true)
          const transferred = yield* Fiber.join(transferring).pipe(
            Effect.result,
          )
          if (Result.isFailure(transferred)) {
            fetchPace.cut()
            return total + (yield* admitPool(true))
          }
          const pulled = take(
            {
              outcomes: new Map(
                [...prepared.success.outcomes].filter(
                  ([streamId]) => !pool.has(streamId),
                ),
              ),
              skipped: prepared.success.skipped,
              group: transferred.success.group,
            },
            next,
          )
          fetchPace.admitted(
            transferred.success.millis <= PEER_FETCH_HOLD_MILLIS
              ? fetchFacts
              : pulled,
            transferred.success.millis,
          )
          if (pulled === 0) return total + (yield* admitPool(true))
        }
      })
      for (;;) {
        const open = order.filter(
          (streamId) => !finished.has(streamId) && !pool.has(streamId),
        )
        let fetched = false
        let fetchedAdmitted = 0
        let pulledFacts = 0
        let admittingMillis = 0
        if (
          open.length > 0 &&
          (!fetchedOnce || (yield* Clock.currentTimeMillis) < until)
        ) {
          const chunk = open.slice(0, FLEET_FACT_SYNC_MAX_STREAMS)
          order = [
            ...order.filter((streamId) => !chunk.includes(streamId)),
            ...chunk,
          ]
          const fetchFacts = Math.min(maximumFacts, fetchPace.facts())
          const fetchStartedAt = yield* Clock.currentTimeMillis
          const slice = yield* fetchSlice(
            {
              ...input,
              maximumFacts: fetchFacts,
              streams: chunk.flatMap((streamId) => {
                const stream = wanted.get(streamId)
                return stream === undefined ? [] : [stream]
              }),
              window:
                input.bulk === true
                  ? Math.floor(fetchFacts / chunk.length)
                  : fetchFacts,
            },
            (sliced) =>
              Effect.suspend(() => {
                pulledFacts = take(sliced, chunk)
                fetched = pulledFacts > 0
                return Effect.gen(function* () {
                  const admittingFrom = yield* Clock.currentTimeMillis
                  const admitted =
                    input.bulk === true
                      ? yield* fetchAhead
                      : yield* admitPool(true)
                  admittingMillis =
                    (yield* Clock.currentTimeMillis) - admittingFrom
                  return admitted
                })
              }),
          ).pipe(
            Effect.onInterrupt(() => Effect.sync(fetchPace.cut)),
            Effect.result,
          )
          if (Result.isFailure(slice)) {
            fetchPace.cut()
            if (!fetchedOnce) return yield* Effect.fail(slice.failure)
            break
          }
          if (input.bulk === true) {
            const fetchMillis =
              (yield* Clock.currentTimeMillis) -
              fetchStartedAt -
              admittingMillis
            fetchPace.admitted(
              fetchMillis <= PEER_FETCH_HOLD_MILLIS ? fetchFacts : pulledFacts,
              fetchMillis,
            )
          }
          fetchedOnce = true
          fetchedAdmitted = slice.success
        }
        const admitted = fetched
          ? Result.succeed(fetchedAdmitted)
          : yield* admitPool(false).pipe(Effect.result)
        if (Result.isFailure(admitted)) {
          if (outcomes.size === 0 && admittedHere.size === 0)
            return yield* Effect.fail(admitted.failure)
          break
        }
        if (admitted.success > 0)
          for (const streamId of deferred) {
            deferred.delete(streamId)
            finished.delete(streamId)
            outcomes.delete(streamId)
          }
        else if (!fetched) break
        if ((yield* Clock.currentTimeMillis) >= until) break
      }
      const waiting = yield* missingOf(
        [...pool.values()].flatMap((chunks) => {
          const first = chunks.find(({ stream }) => stream.entries.length > 0)
          return first === undefined ? [] : [first]
        }),
      )
      for (const streamId of wanted.keys()) {
        if (finished.has(streamId)) continue
        const admitted = admittedHere.get(streamId) ?? 0
        const frontierId = frontiers.get(streamId)
        const missing = waiting.get(streamId)
        if (admitted > 0 && frontierId !== undefined)
          outcomes.set(streamId, { status: "continued", admitted, frontierId })
        else if (missing !== undefined)
          outcomes.set(streamId, {
            status: "awaiting_predecessor",
            admitted: 0,
            missing,
          })
      }
      yield* noteAwaited(
        input,
        input.streams.filter((stream) => noted.has(stream.streamId)),
        outcomes,
      )
      return outcomes
    })
  const spokenSelection = (
    statement: FleetFactSyncRangesResponse["signed"]["statement"],
    authority: Pick<PullAuthority, "rule" | "versions">,
  ) => {
    const asked = [
      {
        ruleId: authority.rule.ruleId,
        recordSchemaVersion: authority.rule.recordSchemaVersion,
      },
      ...authority.versions,
    ]
    const signed = [
      {
        ruleId: statement.ruleId,
        recordSchemaVersion: statement.family.recordSchemaVersion,
      },
      ...(statement.additionalVersions ?? []),
    ]
    const askedHere = (version: (typeof signed)[number]) =>
      asked.some(
        (each) =>
          each.ruleId === version.ruleId &&
          each.recordSchemaVersion === version.recordSchemaVersion,
      )
    return (
      statement.family.recordFamily === authority.rule.recordFamily &&
      signed.some(askedHere) &&
      signed.every(
        (version) =>
          askedHere(version) ||
          heldVersion(authority.rule.recordFamily, version.recordSchemaVersion),
      )
    )
  }
  const carriedGroup = (
    input: PullInput & { readonly response: FleetFactSyncRangesResponse },
  ) =>
    Effect.gen(function* () {
      const { maximumFacts, maximumBytes } = yield* pullBounds(input)
      const authority = yield* pullAuthority(input)
      const { computer, pair, policy, author } = authority
      const { response } = input
      const statement = response.signed.statement
      if (!spokenSelection(statement, authority))
        return yield* refuse(
          "The signed peer ranges name a record version this computer reads but does not ask the other computer for.",
        )
      const retained = yield* authority.retainedThrough(
        response.ranges.map((range) => ({
          streamId: range.streamId,
          throughSequence: range.throughSequence,
        })),
      )
      const wanted: Array<{
        readonly streamId: string
        readonly afterSequence: number
        readonly throughSequence: number
        readonly heldFactId: string | undefined
      }> = []
      for (const range of response.ranges) {
        const held = retained.retained.get(range.streamId)
        const heldSequence = held?.sequence ?? 0
        if (
          retained.current.has(range.streamId) ||
          heldSequence < range.afterSequence ||
          heldSequence >= range.throughSequence
        )
          return null
        wanted.push({
          streamId: range.streamId,
          afterSequence: range.afterSequence,
          throughSequence: range.throughSequence,
          heldFactId:
            heldSequence === range.afterSequence
              ? held?.factId
              : range.entries[0]?.envelope.payload.stream.previousFact?.factId,
        })
      }
      if (wanted.length === 0) return null
      const request = yield* Schema.decodeUnknownEffect(
        FleetFactSyncRangesRequestSchema,
      )({
        protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
        exchangeId: response.exchangeId,
        sourceComputer: computer,
        targetComputer: pair.peer,
        owner: input.owner,
        space: { spaceId: input.spaceId },
        ruleId: statement.ruleId,
        expectedPolicyRevision: policy.revision,
        family: statement.family,
        author: author.identity.author,
        ...(statement.additionalVersions === undefined
          ? {}
          : { additionalVersions: statement.additionalVersions }),
        heldTrust: [],
        streams: wanted.map(({ streamId, afterSequence, throughSequence }) => ({
          streamId,
          afterSequence,
          throughSequence,
        })),
        maximumFacts,
        maximumBytes,
      })
      const { pulled, expiresAt } = yield* verifyRangesResponse({
        authority,
        input,
        request,
        wanted,
        response,
      })
      yield* admitTrust({
        owner: input.owner,
        spaceId: input.spaceId,
        trust: response.trust,
      })
      return {
        authority,
        input,
        scope: authority.spaceScope,
        expiresAt,
        pulled,
      } satisfies PulledGroup
    })
  const admitCarried = (
    carried: ReadonlyArray<
      PullInput & { readonly response: FleetFactSyncRangesResponse }
    >,
  ) =>
    turn
      .withPermits(1)(
        Effect.scoped(
          Effect.gen(function* () {
            const groups: Array<PulledGroup> = []
            for (const each of carried) {
              const group = yield* carriedGroup(each)
              if (group !== null) groups.push(group)
            }
            if (groups.length === 0) return null
            return yield* pulledByName(admitPulledGroups(groups))
          }),
        ),
      )
      .pipe(
        handTurnOn,
        Effect.timeout("10 seconds"),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logInfo(
                "A Task's records carried with its run request were not admitted; they are pulled instead.",
                {
                  spaceIds: [...new Set(carried.map((each) => each.spaceId))],
                  cause: Cause.pretty(cause),
                },
              ).pipe(Effect.as(null)),
        ),
      )
  const admitOwnerEntries = (input: {
    readonly owner: FleetOwnerRef
    readonly scope: FleetFactScope
    readonly entries: Schema.Schema.Type<
      typeof FleetFactSyncOwnerResponseSchema
    >["entries"]
  }) =>
    Effect.gen(function* () {
      const { entries, scope } = input
      const receivedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      const pageOwner = yield* pageAuthority({
        held: yield* ownerAuthority.resolveHeld({
          owner: input.owner,
          at: receivedAt,
        }),
        entries,
      })
      const checked = yield* Effect.forEach(entries, (entry) =>
        Effect.gen(function* () {
          const { envelope, certifiedAuthor, admittedAt } = entry
          if (
            canonicalJson(envelope.payload.scope) !== canonicalJson(scope) ||
            canonicalJson(envelope.payload.author.owner) !==
              canonicalJson(input.owner) ||
            admittedAt > latestPeerTime(receivedAt) ||
            admittedAt < envelope.payload.authoredAt
          )
            return yield* refuse(
              "A peer sends only the owner's own stream entries, each at its original admission time.",
            )
          return {
            envelope,
            frontier: entry.frontier,
            certifiedAuthor,
            admittedAt,
            ...(yield* historicalAuthority({
              authority: pageOwner,
              certifiedAuthor,
              admittedAt,
            })),
            expectedContext: input.owner,
            expectedComputer: certifiedAuthor.author.computer,
            expectedScope: scope,
          }
        }).pipe(
          Effect.mapError((cause) =>
            isStorageFailure(cause)
              ? cause
              : new FleetOwnerPageRefused({
                  stream: ownerEntryStream(entry.envelope),
                  reason: ownerRefusalReason(cause),
                  unheardCertifier: unheardCertifierOf(cause),
                }),
          ),
          Effect.result,
        ),
      )
      const refusals = checked.flatMap((result) =>
        Result.isFailure(result) ? [result.failure] : [],
      )
      const blocking = refusals.find(
        (refusal) =>
          !(refusal instanceof FleetOwnerPageRefused) ||
          refusal.unheardCertifier === null,
      )
      if (blocking !== undefined) return yield* Effect.fail(blocking)
      const unheard = refusals.flatMap((refusal) =>
        refusal instanceof FleetOwnerPageRefused ? [refusal] : [],
      )
      const heldBack = new Set(
        unheard.map((refusal) => canonicalJson(refusal.stream)),
      )
      const admitting = entries.flatMap((entry, index) => {
        const result = checked[index]
        return result === undefined ||
          Result.isFailure(result) ||
          heldBack.has(canonicalJson(ownerEntryStream(entry.envelope)))
          ? []
          : [{ entry, admission: result.success }]
      })
      const receipted = new Set<string>()
      const admittedIds = new Set<string>()
      for (let start = 0; start < admitting.length; ) {
        const size = ownerAdmissionPace.facts()
        const slice = admitting
          .slice(start, start + size)
          .map(({ entry }) => entry)
        const startedAt = yield* Clock.currentTimeMillis
        const batch = yield* withSqliteTransaction(
          Effect.gen(function* () {
            for (const entry of slice)
              yield* receiveJournalContent({
                database,
                envelope: entry.envelope,
                content: entry.content ?? [],
              }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
            const result = yield* pulledOwnStreams(
              facts.admitPeerBatch(
                admitting
                  .slice(start, start + slice.length)
                  .map(({ admission }) => admission),
              ),
            )
            yield* discardUnadmittedJournalContent({
              database,
              deliveries: slice.map((entry) => ({
                envelope: entry.envelope,
                content: entry.content ?? [],
              })),
            })
            return result
          }),
          database,
        ).pipe(Effect.onInterrupt(() => Effect.sync(ownerAdmissionPace.cut)))
        if (batch.status === "quarantined")
          return yield* refuse(
            "The peer's owner stream equivocates and is quarantined.",
          )
        for (const receipt of batch.receipts) {
          receipted.add(receipt.factId)
          if (receipt.status === "admitted") admittedIds.add(receipt.factId)
        }
        ownerAdmissionPace.admitted(
          batch.receipts.filter((receipt) => receipt.status === "admitted")
            .length,
          (yield* Clock.currentTimeMillis) - startedAt,
        )
        start += slice.length
      }
      return {
        admittedFacts: entries
          .filter((entry) => admittedIds.has(entry.envelope.factId))
          .map((entry) => entry.envelope),
        held: entries.filter((entry) => receipted.has(entry.envelope.factId))
          .length,
        unheard: unheard[0] ?? null,
      }
    })
  const takeOwnerPage = (input: {
    readonly owner: FleetOwnerRef
    readonly scope: FleetFactScope
    readonly request: Schema.Schema.Type<typeof FleetFactSyncOwnerRequestSchema>
    readonly page: Schema.Schema.Type<typeof FleetFactSyncOwnerResponseSchema>
    readonly peerComputerId: string
    readonly computerId: string
  }) =>
    Effect.gen(function* () {
      const { page, request } = input
      if (
        page.exchangeId !== request.exchangeId ||
        page.sourceComputer.computerId !== input.peerComputerId ||
        page.targetComputer.computerId !== input.computerId ||
        canonicalJson(page.owner) !== canonicalJson(input.owner)
      )
        return yield* refuse(
          "The owner stream page does not answer this exact request.",
        )
      if (page.entries.length === 0) {
        if (page.complete)
          return {
            complete: true,
            admittedFacts: Array<FleetFactEnvelope>(),
            unheard: null,
          }
        return yield* refuse(
          "The peer's continued owner stream page carried nothing.",
        )
      }
      const { admittedFacts, unheard } = yield* admitOwnerEntries({
        owner: input.owner,
        scope: input.scope,
        entries: page.entries,
      })
      if (unheard !== null) return { complete: false, admittedFacts, unheard }
      if (!page.complete && admittedFacts.length === 0)
        return yield* refuse(
          "The peer's continued owner stream page admitted nothing new.",
        )
      return { complete: page.complete, admittedFacts, unheard: null }
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof FleetOwnerPageRefused || isStorageFailure(cause)
          ? cause
          : new FleetOwnerPageRefused({
              stream: refusedEntryStream(input.page.entries, cause),
              reason: ownerRefusalReason(cause),
              unheardCertifier: unheardCertifierOf(cause),
            }),
      ),
    )
  const fedGroup = (input: {
    readonly pairId: string
    readonly owner: FleetOwnerRef
    readonly spaceId: string
    readonly ruleId: string
    readonly authorComputerId: string
    readonly entries: ReadonlyArray<FleetFactSyncFeedEntry>
    readonly expiresAt: string
  }) =>
    Effect.gen(function* () {
      const pullInput = {
        pairId: input.pairId,
        owner: input.owner,
        spaceId: input.spaceId,
        ruleId: input.ruleId,
        authorComputerId: input.authorComputerId,
      }
      const authority = yield* pullAuthority(pullInput)
      const streams = new Map<string, Array<PullEntry>>()
      for (const { envelope, frontier, content } of input.entries) {
        const streamId = envelope.payload.stream.streamId
        const held = streams.get(streamId) ?? []
        held.push(
          content === undefined
            ? { envelope, frontier }
            : { envelope, frontier, content },
        )
        streams.set(streamId, held)
      }
      const pulled: Array<PulledStream> = []
      for (const [streamId, entries] of streams) {
        const terminal = entries.at(-1)
        if (terminal === undefined) continue
        pulled.push({
          streamId,
          throughSequence: terminal.envelope.payload.stream.sequence,
          head: terminal.frontier,
          entries,
          ranged: yield* authority.verifyRanged({
            scope: authority.spaceScope,
            entries,
          }),
          nextAfterSequence: null,
        })
      }
      return {
        authority,
        input: pullInput,
        scope: authority.spaceScope,
        expiresAt: input.expiresAt,
        pulled,
      } satisfies PulledGroup
    })
  const heldOf = (factIds: ReadonlyArray<string>) =>
    factIds.length === 0
      ? Effect.succeed(new Set<string>())
      : database.db
          .select({ factId: outerFleetFacts.factId })
          .from(outerFleetFacts)
          .where(inArray(outerFleetFacts.factId, [...new Set(factIds)]))
          .pipe(Effect.map((rows) => new Set(rows.map((row) => row.factId))))
  type FedRule = {
    readonly ruleId: string
    readonly recordFamily: string
    readonly recordSchemaVersion: string
  }
  type FedSpace = {
    readonly owner: FleetOwnerRef
    readonly rules: ReadonlyArray<FedRule>
  }
  const admitFedSpaces = (input: {
    readonly pairId: string
    readonly spaces: ReadonlyMap<string, FedSpace>
    readonly entries: ReadonlyArray<FleetFactSyncFeedEntry>
    readonly why: Map<string, string>
  }) =>
    Effect.gen(function* () {
      const grouped = new Map<
        string,
        {
          readonly spaceId: string
          readonly owner: FleetOwnerRef
          readonly ruleId: string
          readonly authorComputerId: string
          readonly entries: Array<FleetFactSyncFeedEntry>
        }
      >()
      for (const entry of input.entries) {
        const { payload } = entry.envelope
        if (payload.scope.kind !== "space") {
          input.why.set(
            entry.envelope.factId,
            "The record is neither a Space's nor its owner's, so no followed scope admits it.",
          )
          continue
        }
        const spaceId = payload.scope.space.spaceId
        const space = input.spaces.get(spaceId)
        const rule = space?.rules.find(
          (candidate) =>
            candidate.recordFamily === payload.recordFamily &&
            candidate.recordSchemaVersion === payload.recordSchemaVersion,
        )
        if (space === undefined || rule === undefined) {
          input.why.set(
            entry.envelope.factId,
            space === undefined
              ? `This computer does not follow Space ${spaceId} on this feed.`
              : `The rules this computer holds for Space ${spaceId} name no rule for ${payload.recordFamily} ${payload.recordSchemaVersion}.`,
          )
          continue
        }
        const authorComputerId = payload.author.computer.computerId
        const key = JSON.stringify([spaceId, rule.ruleId, authorComputerId])
        const group = grouped.get(key) ?? {
          spaceId,
          owner: space.owner,
          ruleId: rule.ruleId,
          authorComputerId,
          entries: [],
        }
        group.entries.push(entry)
        grouped.set(key, group)
      }
      const expiresAt = new Date(
        (yield* Clock.currentTimeMillis) + 60_000,
      ).toISOString()
      const groups: Array<PulledGroup> = []
      const streamsOf: Array<string> = []
      for (const group of grouped.values()) {
        const built = yield* fedGroup({
          pairId: input.pairId,
          expiresAt,
          ...group,
        }).pipe(Effect.result)
        if (Result.isSuccess(built)) {
          groups.push(built.success)
          streamsOf.push(
            [group.spaceId, group.ruleId, group.authorComputerId].join(
              "\u0000",
            ),
          )
        } else
          for (const entry of group.entries)
            input.why.set(
              entry.envelope.factId,
              `Its Space's records could not be checked: ${ownerRefusalReason(built.failure) || String(built.failure)}`,
            )
      }
      if (groups.length === 0) return []
      const outcomes = yield* admitPulledGroups(groups)
      for (const [index, group] of groups.entries())
        for (const stream of group.pulled) {
          const outcome = outcomes[index]?.get(stream.streamId)
          if (outcome === undefined) continue
          const reason = pullOutcomeReason(outcome)
          for (const entry of stream.entries)
            input.why.set(entry.envelope.factId, reason)
        }
      return outcomes.flatMap((streams, index) =>
        [...streams].map(
          ([streamId, outcome]): FedStreamOutcome => ({
            stream: `${streamsOf[index] ?? ""}\u0000${streamId}`,
            outcome,
          }),
        ),
      )
    })
  const admitFedPage = (input: {
    readonly pairId: string
    readonly owners: ReadonlyArray<FleetOwnerRef>
    readonly spaces: ReadonlyMap<string, FedSpace>
    readonly entries: ReadonlyArray<FleetFactSyncFeedEntry>
  }) =>
    turn
      .withPermits(1)(
        Effect.scoped(
          Effect.gen(function* () {
            const ids = input.entries.map((entry) => entry.envelope.factId)
            const heldBefore = yield* heldOf(ids)
            const owned = new Map(
              input.owners.map((owner) => [fleetOwnerRefId(owner), owner]),
            )
            const trustSpace = new Map<string, string>()
            for (const [spaceId, space] of input.spaces)
              if (!trustSpace.has(fleetOwnerRefId(space.owner)))
                trustSpace.set(fleetOwnerRefId(space.owner), spaceId)
            type Segment = {
              readonly kind: "owner" | "trust" | "space"
              readonly owner: FleetOwnerRef | null
              readonly entries: Array<FleetFactSyncFeedEntry>
            }
            const segments: Array<Segment> = []
            for (const entry of input.entries) {
              if (heldBefore.has(entry.envelope.factId)) continue
              const scopeOwner = fleetFactScopeOwner(
                entry.envelope.payload.scope,
              )
              const ownerId =
                scopeOwner === null ? null : fleetOwnerRefId(scopeOwner)
              const kind =
                ownerId === null
                  ? "space"
                  : owned.has(ownerId)
                    ? "owner"
                    : trustSpace.has(ownerId)
                      ? "trust"
                      : null
              if (kind === null) continue
              const owner =
                ownerId === null
                  ? null
                  : (owned.get(ownerId) ?? scopeOwner ?? null)
              const same = segments.find(
                (segment) =>
                  segment.kind === kind &&
                  canonicalJson(segment.owner) === canonicalJson(owner),
              )
              if (same !== undefined) same.entries.push(entry)
              else segments.push({ kind, owner, entries: [entry] })
            }
            segments.sort(
              (left, right) =>
                SEGMENT_ORDER[left.kind] - SEGMENT_ORDER[right.kind],
            )
            const streams: Array<FedStreamOutcome> = []
            const why = new Map<string, string>()
            for (const entry of input.entries)
              if (!heldBefore.has(entry.envelope.factId)) {
                const scopeOwner = fleetFactScopeOwner(
                  entry.envelope.payload.scope,
                )
                if (
                  scopeOwner !== null &&
                  !owned.has(fleetOwnerRefId(scopeOwner)) &&
                  !trustSpace.has(fleetOwnerRefId(scopeOwner))
                )
                  why.set(
                    entry.envelope.factId,
                    "Its owner is not one this feed follows, nor the owner of a Space it follows.",
                  )
              }
            for (const segment of segments) {
              const owner = segment.owner
              const admitted: Effect.Effect<
                ReadonlyArray<FedStreamOutcome>,
                unknown
              > = segment.kind === "space"
                ? admitFedSpaces({
                    pairId: input.pairId,
                    spaces: input.spaces,
                    entries: segment.entries,
                    why,
                  })
                : owner === null
                  ? Effect.succeed([])
                  : segment.kind === "owner"
                    ? admitOwnerEntries({
                        owner,
                        scope: fleetOwnerFactScope(owner),
                        entries: segment.entries,
                      }).pipe(
                        Effect.tap(({ unheard }) =>
                          Effect.sync(() => {
                            if (unheard === null) return
                            for (const entry of segment.entries)
                              if (
                                canonicalJson(
                                  ownerEntryStream(entry.envelope),
                                ) === canonicalJson(unheard.stream)
                              )
                                why.set(
                                  entry.envelope.factId,
                                  `Its author's certificate names a certifier this computer has not heard: ${unheard.reason}`,
                                )
                          }),
                        ),
                        Effect.as([]),
                      )
                    : admitTrust({
                        owner,
                        spaceId: trustSpace.get(fleetOwnerRefId(owner)) ?? "",
                        trust: segment.entries,
                      }).pipe(Effect.as([]))
              streams.push(
                ...(yield* admitted.pipe(
                  Effect.catchCause((cause) =>
                    Cause.hasInterruptsOnly(cause)
                      ? Effect.failCause(cause)
                      : Effect.sync(() => {
                          const reason = ownerRefusalReason(Cause.squash(cause))
                          for (const entry of segment.entries)
                            why.set(
                              entry.envelope.factId,
                              reason.length > 0 ? reason : Cause.pretty(cause),
                            )
                          return []
                        }),
                  ),
                )),
              )
            }
            const held = yield* heldOf(ids)
            return {
              held,
              streams,
              admitted: input.entries.filter(
                (entry) =>
                  held.has(entry.envelope.factId) &&
                  !heldBefore.has(entry.envelope.factId),
              ),
              why: new Map(
                input.entries.flatMap((entry) =>
                  held.has(entry.envelope.factId)
                    ? []
                    : [
                        [
                          entry.envelope.factId,
                          why.get(entry.envelope.factId) ??
                            "Its admission left it out without a reason.",
                        ] as const,
                      ],
                ),
              ),
            }
          }),
        ),
      )
      .pipe(handTurnOn, Effect.timeout("60 seconds"))
  return {
    pullStreams: exchangeRanges,
    admitCarried,
    admitFedPage,
    admitCarriedOwnerEntries: (input: {
      readonly owner: FleetOwnerRef
      readonly entries: Schema.Schema.Type<
        typeof FleetFactSyncOwnerResponseSchema
      >["entries"]
    }) =>
      admitOwnerEntries({
        owner: input.owner,
        scope: fleetOwnerFactScope(input.owner),
        entries: input.entries,
      }).pipe(Effect.map(({ held }) => held === input.entries.length)),
    withholdsContent: (recordFamily: string) =>
      journalKinds.groups.some((group) => group === recordFamily),
    settledWithheld: (input: {
      readonly pairId: string
      readonly owner: FleetOwnerRef
      readonly spaceId: string
      readonly ruleId: string
      readonly authorComputerId: string
      readonly streamIds: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        if (input.streamIds.length === 0) return new Set<string>()
        const asks = yield* database.db
          .select({
            streamId: outerJournalWithheldAsks.streamId,
            throughSequence: outerJournalWithheldAsks.throughSequence,
            missingFromSequence: outerJournalWithheldAsks.missingFromSequence,
            spacesJson: outerJournalWithheldAsks.spacesJson,
            requestsJson: outerJournalWithheldAsks.requestsJson,
            entitlementInputs: outerJournalWithheldAsks.entitlementInputs,
          })
          .from(outerJournalWithheldAsks)
          .where(
            and(
              eq(outerJournalWithheldAsks.pairId, input.pairId),
              eq(outerJournalWithheldAsks.spaceId, input.spaceId),
              eq(outerJournalWithheldAsks.ruleId, input.ruleId),
              eq(
                outerJournalWithheldAsks.authorComputerId,
                input.authorComputerId,
              ),
              inArray(outerJournalWithheldAsks.streamId, [...input.streamIds]),
            ),
          )
        if (asks.length === 0) return new Set<string>()
        const heads = new Map<string, number>()
        for (const head of yield* withheldStreamHeads({
          ...input,
          streamIds: asks.map((ask) => ask.streamId),
        }))
          heads.set(
            head.streamId,
            Math.max(heads.get(head.streamId) ?? 0, head.through),
          )
        const nothingAsked = yield* entitlementInputs([], [])
        return new Set(
          asks
            .filter(
              (ask) =>
                ask.missingFromSequence === null &&
                ask.spacesJson === "[]" &&
                ask.requestsJson === "[]" &&
                ask.entitlementInputs === nothingAsked &&
                ask.throughSequence === (heads.get(ask.streamId) ?? 0),
            )
            .map((ask) => ask.streamId),
        )
      }).pipe(
        Effect.mapError((cause) =>
          peerSyncFailure(
            "The withheld content this computer already asked for could not be read.",
            cause,
          ),
        ),
      ),
    withheldContent: (input: {
      readonly pairId: string
      readonly owner: FleetOwnerRef
      readonly spaceId: string
      readonly ruleId: string
      readonly authorComputerId: string
      readonly streamId: string
      readonly additionalVersions?: ReadonlyArray<{
        readonly ruleId: string
        readonly recordSchemaVersion: string
      }>
    }) =>
      turn
        .withPermits(1)(
          Effect.scoped(
            Effect.gen(function* () {
              const askKey = and(
                eq(outerJournalWithheldAsks.pairId, input.pairId),
                eq(outerJournalWithheldAsks.spaceId, input.spaceId),
                eq(outerJournalWithheldAsks.ruleId, input.ruleId),
                eq(
                  outerJournalWithheldAsks.authorComputerId,
                  input.authorComputerId,
                ),
                eq(outerJournalWithheldAsks.streamId, input.streamId),
              )
              const streamHeads = yield* withheldStreamHeads({
                ...input,
                streamIds: [input.streamId],
              })
              const through = Math.max(
                0,
                ...streamHeads.map((head) => head.through),
              )
              const authorStream = and(
                eq(outerFleetFacts.scopeKind, "space"),
                eq(outerFleetFacts.scopeIdentityId, input.spaceId),
                eq(
                  outerFleetFacts.contextIdentityId,
                  fleetOwnerRefId(input.owner),
                ),
                eq(outerFleetFacts.authorComputerId, input.authorComputerId),
                eq(outerFleetFacts.streamId, input.streamId),
                or(
                  ...streamHeads.map((head) =>
                    and(
                      eq(
                        outerFleetFacts.authorPrincipalId,
                        head.authorPrincipalId,
                      ),
                    ),
                  ),
                ),
              )
              const now = yield* Clock.currentTimeMillis
              const stored = yield* database.db
                .select()
                .from(outerJournalWithheldAsks)
                .where(askKey)
                .get()
              const prior =
                stored === undefined
                  ? undefined
                  : {
                      through: stored.throughSequence,
                      missingFrom: stored.missingFromSequence,
                      spaces: yield* decodeAskIds(stored.spacesJson),
                      requests: yield* decodeAskIds(stored.requestsJson),
                      inputs: stored.entitlementInputs,
                      retryAt: stored.retryAtMillis,
                      backoff: stored.backoffMillis,
                    }
              const priorMissing =
                prior !== undefined && prior.missingFrom !== null
              const entitlementChanged =
                prior !== undefined &&
                (yield* entitlementInputs(prior.spaces, prior.requests)) !==
                  prior.inputs
              const due =
                entitlementChanged || (priorMissing && now >= prior.retryAt)
              if (prior !== undefined && prior.through === through && !due)
                return 0
              const scanAfter =
                prior === undefined || entitlementChanged
                  ? 0
                  : due && prior.missingFrom !== null
                    ? prior.missingFrom - 1
                    : prior.through
              const people = yield* computerPeople(
                database,
                yield* certifiedOwners(yield* local.current()),
              )
              const law = yield* readLaw(input)
              const { computer, pair, policy, rule } = law
              const versions = [
                rule.recordSchemaVersion,
                ...(input.additionalVersions ?? []).map(
                  (version) => version.recordSchemaVersion,
                ),
              ]
              const rows =
                streamHeads.length === 0
                  ? []
                  : yield* database.db
                      .select({ envelopeJson: outerFleetFacts.envelopeJson })
                      .from(outerFleetFacts)
                      .where(
                        and(
                          authorStream,
                          eq(outerFleetFacts.recordFamily, rule.recordFamily),
                          inArray(
                            outerFleetFacts.recordSchemaVersion,
                            versions,
                          ),
                          gt(outerFleetFacts.streamSequence, scanAfter),
                          lte(outerFleetFacts.streamSequence, through),
                        ),
                      )
                      .orderBy(asc(outerFleetFacts.streamSequence))
              const partiesOfEntry = contentPartiesOf(database)
              const candidates: Array<WithheldEntry> = []
              for (const row of rows) {
                const envelope = yield* Schema.decodeUnknownEffect(
                  Schema.fromJsonString(FleetFactEnvelopeSchema),
                )(row.envelopeJson)
                if (
                  journalKinds.find(
                    envelope.payload.recordFamily,
                    envelope.payload.recordSchemaVersion,
                  ) === undefined
                )
                  continue
                const entry = yield* resolveJournalEntry(envelope, database)
                const digests = journalEntryContentDigests(entry)
                if (digests.length === 0) continue
                const parties = yield* partiesOfEntry(entry)
                if (
                  parties !== null &&
                  partiesExclude(parties, people) &&
                  !(yield* holdsAskingTaskSeat({
                    database,
                    facts,
                    requestTaskId: entry.subject,
                    computerId: computer.computerId,
                  }))
                )
                  continue
                if (
                  journalDisclosureRestriction(entry.disclosure).length > 0 ||
                  parties !== null
                )
                  candidates.push({
                    entry,
                    sequence: envelope.payload.stream.sequence,
                    digests,
                    gated: parties !== null,
                  })
              }
              const heldOf = (digests: ReadonlyArray<string>) =>
                digests.length === 0
                  ? Effect.succeed(new Set<string>())
                  : database.db
                      .select({ digest: outerJournalContent.digest })
                      .from(outerJournalContent)
                      .where(inArray(outerJournalContent.digest, [...digests]))
                      .pipe(
                        Effect.map(
                          (found) => new Set(found.map((row) => row.digest)),
                        ),
                      )
              const scannedHeld = yield* heldOf([
                ...new Set(
                  candidates.flatMap((candidate) => candidate.digests),
                ),
              ])
              const missing = candidates.filter((candidate) =>
                candidate.digests.some((digest) => !scannedHeld.has(digest)),
              )
              let pending = [
                ...new Set(
                  missing.flatMap((candidate) =>
                    candidate.digests.filter(
                      (digest) => !scannedHeld.has(digest),
                    ),
                  ),
                ),
              ]
              let fetched = 0
              let foldFailed = false
              while (pending.length > 0) {
                const page = pending.slice(0, FLEET_FACT_SYNC_MAX_BATCH_FACTS)
                const author = yield* currentAuthor({ ...input, at: law.at })
                const request = yield* Schema.decodeUnknownEffect(
                  FleetFactSyncContentRequestSchema,
                )({
                  protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
                  exchangeId: yield* crypto.randomUUIDv4,
                  sourceComputer: computer,
                  targetComputer: pair.peer,
                  owner: input.owner,
                  space: { spaceId: input.spaceId },
                  ruleId: input.ruleId,
                  expectedPolicyRevision: policy.revision,
                  family: {
                    recordFamily: rule.recordFamily,
                    recordSchemaVersion: rule.recordSchemaVersion,
                  },
                  author: author.identity.author,
                  streamId: input.streamId,
                  digests: page,
                  ...(input.additionalVersions === undefined
                    ? {}
                    : { additionalVersions: input.additionalVersions }),
                })
                const post = yield* openTransport(pair)
                const response = yield* post(
                  "content",
                  "fact-sync.content.request",
                  request,
                  "fact-sync.content.response",
                )
                const { content, ...binding } = response
                const { digests: _asked, ...asked } = request
                if (
                  canonicalJson(binding) !==
                  canonicalJson({
                    ...asked,
                    sourceComputer: asked.targetComputer,
                    targetComputer: asked.sourceComputer,
                  })
                )
                  return yield* refuse(
                    "The content response does not bind the exact serving peer, original author and entitled family.",
                  )
                const asking = new Set(page)
                const received = new Map(
                  content
                    .filter((object) => asking.has(object.digest))
                    .map((object) => [object.digest, object]),
                )
                if (received.size === 0) {
                  pending = pending.slice(page.length)
                  continue
                }
                const folded = yield* receiveWithheld(
                  missing.map((candidate) => candidate.entry),
                  received,
                  input.spaceId,
                ).pipe(
                  Effect.as(true),
                  Effect.catch((cause) =>
                    foldFailed
                      ? Effect.succeed(false)
                      : Effect.logWarning(
                          "Withheld content arrived but its entries could not be folded; it is asked for again after the declined-ask backoff.",
                          cause,
                        ).pipe(Effect.as(false)),
                  ),
                )
                if (!folded) {
                  foldFailed = true
                  pending = pending.slice(page.length)
                  continue
                }
                fetched += received.size
                yield* forgetFleetSyncRound
                pending = pending.filter((digest) => !received.has(digest))
              }
              const nowHeld = yield* heldOf([
                ...new Set(missing.flatMap((candidate) => candidate.digests)),
              ])
              const stillMissing = missing.filter((candidate) =>
                candidate.digests.some((digest) => !nowHeld.has(digest)),
              )
              const carried =
                priorMissing && !due
                  ? {
                      from: prior.missingFrom,
                      spaces: prior.spaces,
                      requests: prior.requests,
                    }
                  : { from: null, spaces: [], requests: [] }
              const missingFrom = [
                ...(carried.from === null ? [] : [carried.from]),
                ...stillMissing.map((candidate) => candidate.sequence),
              ].reduce<number | null>(
                (lowest, sequence) =>
                  lowest === null || sequence < lowest ? sequence : lowest,
                null,
              )
              const spaces = [
                ...new Set([
                  ...carried.spaces,
                  ...stillMissing.flatMap((candidate) =>
                    journalDisclosureRestriction(candidate.entry.disclosure),
                  ),
                ]),
              ].sort()
              const requests = [
                ...new Set([
                  ...carried.requests,
                  ...stillMissing
                    .filter((candidate) => candidate.gated)
                    .map((candidate) => candidate.entry.subject),
                ]),
              ].sort()
              const backoff =
                missingFrom === null
                  ? WITHHELD_RETRY_FIRST_MILLIS
                  : priorMissing && !due
                    ? prior.backoff
                    : priorMissing && !entitlementChanged && fetched === 0
                      ? Math.min(prior.backoff * 2, WITHHELD_RETRY_LAST_MILLIS)
                      : WITHHELD_RETRY_FIRST_MILLIS
              const asked = missingFrom === null ? [] : spaces
              const askedRequests = missingFrom === null ? [] : requests
              const ask = {
                throughSequence: through,
                missingFromSequence: missingFrom,
                spacesJson: JSON.stringify(asked),
                requestsJson: JSON.stringify(askedRequests),
                entitlementInputs: yield* entitlementInputs(
                  asked,
                  askedRequests,
                ),
                retryAtMillis:
                  priorMissing && !due && missingFrom !== null
                    ? prior.retryAt
                    : now + backoff,
                backoffMillis: backoff,
              }
              yield* database.db
                .insert(outerJournalWithheldAsks)
                .values({
                  pairId: input.pairId,
                  spaceId: input.spaceId,
                  ruleId: input.ruleId,
                  authorComputerId: input.authorComputerId,
                  streamId: input.streamId,
                  ...ask,
                })
                .onConflictDoUpdate({
                  target: [
                    outerJournalWithheldAsks.pairId,
                    outerJournalWithheldAsks.spaceId,
                    outerJournalWithheldAsks.ruleId,
                    outerJournalWithheldAsks.authorComputerId,
                    outerJournalWithheldAsks.streamId,
                  ],
                  set: ask,
                })
              return fetched
            }),
          ),
        )
        .pipe(
          handTurnOn,
          retryWithinOneAnswer,
          Effect.timeout("30 seconds"),
          Effect.mapError((cause) =>
            cause instanceof FleetPeerSyncClientError
              ? cause
              : peerSyncFailure(
                  "The withheld content this computer may now read could not be fetched.",
                  cause,
                ),
          ),
        ),
    owner: (input: {
      readonly pairId: string
      readonly owner: FleetOwnerRef
    }) =>
      turn.withPermits(1)(
        Effect.gen(function* () {
          const computer = yield* local.current()
          const pair = yield* pairings.getPairedComputerByPairId(input.pairId)
          if (
            pair === null ||
            pair.status !== "active" ||
            pair.revokedAt !== null ||
            pair.peer.computerId === computer.computerId
          )
            return yield* refuse(
              "An owner pull requires one exact current acknowledged distinct paired computer.",
            )
          const post = yield* openTransport(pair)
          const scope = fleetOwnerFactScope(input.owner)
          const refusalKey = canonicalJson([input.pairId, input.owner])
          const kept = refusedOwnerPulls.get(refusalKey)
          const pairingsNow = canonicalJson(
            yield* pairings.listActivePairedComputers(),
          )
          let admitted = 0
          const admittedFacts: Array<FleetFactEnvelope> = []
          const ask = (request: {
            readonly held: ReadonlyArray<FleetHeldStream>
            readonly since?: FleetOwnerCursor
            readonly window?: FleetOwnerHeldWindow
          }) =>
            Effect.gen(function* () {
              const asked = yield* Schema.decodeUnknownEffect(
                FleetFactSyncOwnerRequestSchema,
              )({
                protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
                exchangeId: yield* crypto.randomUUIDv4,
                sourceComputer: { computerId: computer.computerId },
                targetComputer: { computerId: pair.peer.computerId },
                owner: input.owner,
                ...request,
              })
              const page = yield* post(
                "owner",
                "fact-sync.owner.request",
                asked,
                "fact-sync.owner.response",
              )
              if (page.sinceUnknown === true)
                return { kind: "since-unknown" as const }
              const taken = yield* takeOwnerPage({
                owner: input.owner,
                scope,
                request: asked,
                page,
                peerComputerId: pair.peer.computerId,
                computerId: computer.computerId,
              }).pipe(
                Effect.catchTag("FleetOwnerPageRefused", (refused) =>
                  Effect.succeed(refused),
                ),
              )
              if (taken instanceof FleetOwnerPageRefused)
                return { kind: "refused" as const, refused: taken }
              admitted += taken.admittedFacts.length
              admittedFacts.push(...taken.admittedFacts)
              if (taken.unheard !== null)
                return { kind: "refused" as const, refused: taken.unheard }
              return {
                kind: "taken" as const,
                complete: taken.complete,
                cursor: page.cursor,
              }
            })
          const certifierHeardSince = (refused: RefusedOwnerPull) => {
            const certifier = refused.unheardCertifier
            if (certifier === null) return Effect.succeed(false)
            return Effect.gen(function* () {
              const authority = yield* ownerAuthority.resolveHeld({
                owner: input.owner,
                at: new Date(yield* Clock.currentTimeMillis).toISOString(),
              })
              return yield* fleetOwnerVerifiedAdmissionAuthority({
                authority,
                certifyingKeyId: certifier.certifyingKeyId,
                computer: { computerId: certifier.computerId },
                admittedAt: certifier.admittedAt,
              }).pipe(
                Effect.provideService(FleetEd25519Verifier, verifier),
                Effect.as(true),
              )
            }).pipe(Effect.catch(() => Effect.succeed(false)))
          }
          const refusedPull = (taken: FleetOwnerPageRefused) =>
            Effect.gen(function* () {
              ownerCursors.delete(refusalKey)
              const now = yield* Clock.currentTimeMillis
              const heldSequence = heldSequenceOf(
                (yield* facts.readOwnerStreams({ owner: input.owner })).held,
                taken.stream,
              )
              const again =
                kept !== undefined &&
                kept.reason === taken.reason &&
                kept.pairings === pairingsNow &&
                kept.heldSequence === heldSequence &&
                canonicalJson(kept.stream) === canonicalJson(taken.stream) &&
                canonicalJson(kept.unheardCertifier) ===
                  canonicalJson(taken.unheardCertifier)
              const backoffMillis = again
                ? Math.min(kept.backoffMillis * 2, OWNER_PULL_RETRY_LAST_MILLIS)
                : OWNER_PULL_RETRY_FIRST_MILLIS
              const retryAt = now + backoffMillis
              refusedOwnerPulls.delete(refusalKey)
              refusedOwnerPulls.set(refusalKey, {
                stream: taken.stream,
                reason: taken.reason,
                unheardCertifier: taken.unheardCertifier,
                heldSequence,
                pairings: pairingsNow,
                retryAt,
                backoffMillis,
              })
              for (const oldest of refusedOwnerPulls.keys()) {
                if (refusedOwnerPulls.size <= REFUSED_OWNER_PULLS_KEPT) break
                refusedOwnerPulls.delete(oldest)
              }
              if (!again)
                yield* Effect.logWarning(
                  "A paired computer's owner stream was refused; it is pulled again when this computer's copy of that stream or its pairings change, when the computer it names joins its owner's computers here, or after a wait that doubles from 30 seconds to 10 minutes.",
                  {
                    pairId: input.pairId,
                    owner: input.owner,
                    authorComputerId: taken.stream?.authorComputerId ?? null,
                    streamId: taken.stream?.streamId ?? null,
                    unheardCertifier: taken.unheardCertifier,
                    heldSequence,
                    reason: taken.reason,
                  },
                )
              return {
                status: "refused",
                admitted,
                admittedFacts,
                stream: taken.stream,
                reason: taken.reason,
                retryAt,
              } satisfies FleetOwnerPull
            })
          const converged = (cursor: KeptOwnerCursor | undefined) => {
            refusedOwnerPulls.delete(refusalKey)
            ownerCursors.delete(refusalKey)
            if (cursor !== undefined) {
              ownerCursors.set(refusalKey, cursor)
              for (const oldest of ownerCursors.keys()) {
                if (ownerCursors.size <= OWNER_CURSORS_KEPT) break
                ownerCursors.delete(oldest)
              }
            }
            return {
              status: "converged",
              admitted,
              admittedFacts,
            } satisfies FleetOwnerPull
          }
          const known = ownerCursors.get(refusalKey)
          if (kept === undefined && known !== undefined)
            while (true) {
              const moved = yield* facts.readOwnerStreams({
                owner: input.owner,
                movedAfter: known.mark,
              })
              if (!ownerHeldFits(moved.held)) break
              const asked = yield* ask({
                held: moved.held,
                since: known.since,
              })
              if (asked.kind === "since-unknown") break
              if (asked.kind === "refused")
                return yield* refusedPull(asked.refused)
              if (asked.complete)
                return converged(
                  asked.cursor === undefined
                    ? undefined
                    : { since: asked.cursor, mark: moved.mark },
                )
            }
          ownerCursors.delete(refusalKey)
          const all = yield* facts.readOwnerStreams({ owner: input.owner })
          const now = yield* Clock.currentTimeMillis
          if (
            kept !== undefined &&
            kept.retryAt > now &&
            kept.pairings === pairingsNow &&
            heldSequenceOf(all.held, kept.stream) === kept.heldSequence &&
            !(yield* certifierHeardSince(kept))
          )
            return {
              status: "refused",
              admitted,
              admittedFacts,
              stream: kept.stream,
              reason: kept.reason,
              retryAt: kept.retryAt,
            } satisfies FleetOwnerPull
          let first: KeptOwnerCursor | undefined
          let current = all
          const windows = ownerHeldWindows(all.held)
          for (const [index, window] of windows.entries())
            while (true) {
              const asked = yield* ask(
                window === undefined
                  ? { held: current.held }
                  : {
                      held: current.held.filter((stream) =>
                        fleetOwnerWindowHolds(window, stream),
                      ),
                      window,
                    },
              )
              if (asked.kind === "since-unknown")
                return yield* refuse(
                  "The paired computer answered an owner pull that named no position as if it had named one.",
                )
              if (asked.kind === "refused")
                return yield* refusedPull(asked.refused)
              if (asked.complete && index === 0 && asked.cursor !== undefined)
                first = { since: asked.cursor, mark: current.mark }
              if (asked.complete && index === windows.length - 1) break
              const reading = asked.complete ? windows[index + 1] : window
              current = yield* facts.readOwnerStreams({
                owner: input.owner,
                ...(reading === undefined ? {} : { window: reading }),
              })
              if (asked.complete) break
            }
          return converged(first)
        }).pipe(
          retryWithinOneAnswer,
          Effect.timeout("30 seconds"),
          Effect.mapError((cause) =>
            cause instanceof FleetPeerSyncClientError
              ? cause
              : peerSyncFailure(
                  "The owner's own streams could not be taken from the paired computer.",
                  cause,
                ),
          ),
        ),
      ),
    presence: (
      pair: Parameters<typeof openTransport>[0],
      reachableMillis: number,
      foldersNotOnDisk: ReadonlyArray<string>,
    ) =>
      openTransport(pair).pipe(
        Effect.flatMap((post) => {
          const notice = {
            reachableMillis,
            foldersNotOnDisk: foldersNotOnDisk.slice(
              0,
              FLEET_PRESENCE_MAX_FOLDERS_NOT_ON_DISK,
            ),
          }
          return Effect.gen(function* () {
            const calledAt = yield* gatewayAwakeMillis
            const answer = yield* post(
              "instance",
              "fact-sync.instance.request",
              {
                ...notice,
                instance: yield* ownGatewayInstance,
                twins: yield* gatewayTwinsOf(pair.peer.computerId),
                watch: yield* gatewayInstanceWatchOf(pair.peer.computerId),
                ...(yield* leadReportFor(pair)),
              },
              "fact-sync.instance.response",
            )
            if (answer.lead !== undefined)
              yield* heardLeadReport(
                pair.personId,
                pair.peer.computerId,
                answer.lead,
              )
            yield* watchedByPeer(pair.peer.computerId, answer.watch)
            yield* heardGatewayInstance({
              computerId: pair.peer.computerId,
              name: pair.peer.displayName,
              instance: answer.instance,
              answeringCallFrom: calledAt,
            })
            yield* toldGatewayTwins(database, {
              pairId: pair.pairId,
              witness: pair.peer.displayName,
              twins: answer.twins,
            })
            return {
              reachableMillis: answer.reachableMillis,
              foldersNotOnDisk: answer.foldersNotOnDisk,
            }
          }).pipe(Effect.provideService(Crypto.Crypto, crypto))
        }),
        Effect.timeout("8 seconds"),
      ),
    ownHeads: (pairId: string, since: string) =>
      Effect.gen(function* () {
        const computer = yield* local.current()
        const pair = yield* pairings.getPairedComputerByPairId(pairId)
        if (
          pair === null ||
          pair.status !== "active" ||
          pair.revokedAt !== null ||
          pair.peer.computerId === computer.computerId
        )
          return yield* refuse(
            "Own stream heads are asked only of a current acknowledged distinct paired computer.",
          )
        const post = yield* openTransport(pair)
        const heads: Array<FleetOwnStreamHead> = []
        let afterStreamId: string | null = null
        for (let page = 0; page < OWN_HEADS_PAGES; page++) {
          const response: FleetFactSyncOwnResponse = yield* post(
            "own",
            "fact-sync.own.request",
            {
              protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
              exchangeId: yield* crypto.randomUUIDv4,
              sourceComputer: { computerId: computer.computerId },
              targetComputer: { computerId: pair.peer.computerId },
              since,
              afterStreamId,
            },
            "fact-sync.own.response",
          )
          if (
            response.sourceComputer.computerId !== pair.peer.computerId ||
            response.targetComputer.computerId !== computer.computerId
          )
            return yield* refuse(
              "The paired computer answered the heads of another computer's streams.",
            )
          heads.push(...response.heads)
          if (response.nextAfterStreamId === null) return heads
          afterStreamId = response.nextAfterStreamId
        }
        return heads
      }),
  }
})
export class FleetPeerSyncClient extends Context.Service<
  FleetPeerSyncClient,
  Effect.Success<typeof makeFleetPeerSyncClient>
>()("@outer/distro/FleetPeerSyncClient") {}
export const fleetPeerSyncClientLayer = Layer.effect(
  FleetPeerSyncClient,
  makeFleetPeerSyncClient,
).pipe(Layer.provide(FetchHttpClient.layer))
