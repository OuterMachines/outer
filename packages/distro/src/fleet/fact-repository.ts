import {
  journalScopeChanged,
  makeJournalReadCache,
  journalKindChannel,
  journalSeatChannel,
} from "#outer/journal/journal-read-cache"
import { journalEnvelopeWeight } from "#outer/journal/journal-read-weights"
import {
  lastWrittenAt,
  pendingWritesReach,
  tableReadFamily,
} from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import { refuseOwnStreamHeldAhead } from "#outer/fleet/own-stream-gate"
import { decodeJournalEntryHeader } from "#outer/journal/entry"
import {
  announceFleetChange,
  isSeatRenewalEnvelope,
  noteAdmittedHere,
  noteSeatRenewedHere,
  FleetPulledAs,
  announcePulledAdmission,
  renewalChanges,
} from "#outer/fleet/fleet-changes"
import { exportJournalContent } from "#outer/journal/content"
import { noteAccountCustodyFact } from "#outer/plugins/account-changes"
import { seatSchemaVersions } from "#outer/journal/seated-stream"
import { rememberStoredEnvelope } from "#outer/journal/stored-envelope"
import { withoutTraceSpans } from "#outer/database/untraced-work"
import type { FleetReplicaBootstrapFact } from "@outer/gate/contracts/fleet-replica-bootstrap"
import {
  type FleetOwnerHeldWindow,
  fleetOwnerWindowHolds,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  type FleetHeldStream,
  type FleetHeldStreamRef,
  type FleetOwnerRef,
  FleetHeldStreamsSchema,
  fleetHeldStreamKey,
  fleetOwnerRefId,
  fleetOwnerFactScope,
  fleetFactScopeOwner,
  fleetWireJsonBytes,
} from "@outer/gate/contracts/fleet-fact"
import {
  FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION,
  FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION,
  fleetCertifiedComputerAuthorTransitionOwner,
} from "@outer/gate/contracts/fleet-roster"
import {
  FLEET_FACT_FRONTIER_SCHEMA_VERSION,
  FLEET_FACT_SYNC_MAX_BATCH_FACTS,
  FLEET_FACT_SYNC_MAX_BATCH_BYTES,
  FleetEd25519Verifier,
  type FleetEd25519VerifierRuntime,
  type FleetFactAuthorPolicyRef,
  type FleetFactEntitlementRef,
  type FleetFactEnvelope,
  type FleetFactJsonValue,
  type FleetFullComputerFactAuthor,
  type FleetFactFrontier,
  type FleetFactRecordFamily,
  type FleetFactRetentionPolicyRef,
  type FleetFactScope,
  canonicalFleetFactPayloadBytes,
  canonicalFleetFactFrontierIdentityBytes,
  canonicalFleetFactJsonBytes,
  decodeFleetFactEnvelope,
  storedFleetFactEnvelopeJson,
  decodeFleetFactFrontier,
  verifyFleetFactEnvelopeIntegrity,
} from "@outer/gate/contracts/fleet-fact"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type { JournalContentObject } from "@outer/gate/contracts/journal"
import {
  type FleetCertifiedComputerAuthorIdentity,
  type FleetCertifiedComputerAuthorTransition,
  decodeFleetCertifiedComputerAuthorIdentity,
  decodeFleetCertifiedComputerAuthorTransition,
} from "@outer/gate/contracts/fleet-roster"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  max,
  min,
  ne,
  or,
  notInArray,
  sql,
  type SQL,
} from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import {
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"
import {
  outerFleetMergedFrontiers,
  outerFleetCertifiedComputerAuthorProjections,
  outerFleetCertifiedComputerAuthorTransitions,
  outerFleetFactAuthorSequences,
  outerFleetFactCausalEdges,
  outerFleetFactEntitlements,
  outerFleetFactFrontierMembers,
  outerFleetFactFrontiers,
  outerFleetFactStreams,
  outerFleetFacts,
  outerFleetFactEquivocations,
} from "#outer/database/fleet-fact-schema"
import {
  extendFleetSeatWalk,
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  FleetSeatedObjectRefSchema,
  fleetSeatWalk,
  type FleetSeatWalk,
} from "@outer/gate/contracts/fleet-seat"
import { readContextIdentity } from "#outer/database/context-identity-repository"
import {
  seatBirthsForked,
  seatWalkInputs,
  standingSeatBirthLaw,
} from "#outer/fleet/seat-births"
import type { ContextPublicKey } from "@outer/gate/contracts/context-identity"
import { computerCertifyingKey } from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import {
  afterSqliteTransactionCommit,
  afterSqliteTransactionRollback,
  SqliteTransactionContext,
  type SqliteTransactionState,
  withSqliteTransaction,
  withSqliteReadSnapshot,
} from "#outer/database/sqlite-transaction"
import {
  type CertificateHistoryLedger,
  certificateHistoryLedger,
} from "#outer/fleet/certificate-history-memo"
import type { FleetComputerAuthorLawBinding } from "@outer/gate/contracts/fleet-computer-author-law-binding"
import {
  FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
  certifiedTrustRecordPayloads,
  decodeFleetComputerAuthorLawBinding,
  FleetFactAdmissionRegistry,
  fleetTransitionReplacesPrior,
  isCertifiedTrustRecord,
  type FleetCitedFactRow,
  type FleetFactAdmissionRegistryApi,
  type FleetFactAdmissionRegistryError,
} from "#outer/fleet/fact-admission-registry"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { outerPairedComputers } from "#outer/database/identity-auth-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  decodeRetainedFleetEquivocation,
  FLEET_VALIDATED_EQUIVOCATION_SCHEMA_VERSION,
} from "#outer/fleet/fact-equivocation-evidence"
import {
  admittedFactClosure,
  type ClosureVector,
  closureHolds,
  closureSize,
  closureWeight,
  composedFactClosure,
  type FactClosure,
  type FactPosition,
  mergeClosures,
  readStoredFactClosure,
  type StoredFactClosure,
  writeStoredFactClosure,
} from "#outer/fleet/fact-closure"

type FleetFactRepositoryErrorCode =
  | "admission_refused"
  | "author_sequence_conflict"
  | "own_stream_behind"
  | "copy_stood_down"
  | "causal_gap"
  | "stream_quarantined"
  | "identity_divergence"
  | "persistence_failure"
  | "projection_ambiguous"
  | "projection_missing"

export class FleetFactRepositoryError extends Data.TaggedError(
  "FleetFactRepositoryError",
)<{
  readonly code: FleetFactRepositoryErrorCode
  readonly message: string
  readonly factId?: string
  readonly cause?: unknown
}> {}

export type FleetFactCommitReads = {
  readonly quarantines: Map<
    string,
    {
      readonly value:
        | typeof outerFleetFactEquivocations.$inferSelect
        | undefined
    }
  >
  readonly admittedAt: Map<string, string>
  readonly retiredAt: Map<string, { readonly value: string | null }>
  readonly certifiers: Map<
    string,
    { readonly value: { readonly certifyingKey?: ContextPublicKey } }
  >
}

type FleetFactBatchReads = FleetFactCommitReads & {
  readonly stored: Map<string, { readonly value: string | undefined }>
  readonly positions: Map<string, { readonly value: string | undefined }>
  readonly values: Map<
    string,
    { readonly value: JournalContentObject | undefined }
  >
  readonly cited: Map<string, FleetCitedFactRow | null>
}

export function fleetFactCommitReads(): FleetFactCommitReads {
  return {
    quarantines: new Map(),
    admittedAt: new Map(),
    retiredAt: new Map(),
    certifiers: new Map(),
  }
}

function fleetFactBatchReads(): FleetFactBatchReads {
  return {
    ...fleetFactCommitReads(),
    stored: new Map(),
    positions: new Map(),
    values: new Map(),
    cited: new Map(),
  }
}

export type FleetFactAdmissionInput = Omit<
  Parameters<FleetFactAdmissionRegistryApi["admit"]>[0],
  "certifiedAuthorRetiredAt" | "journalValue"
> & { readonly reads?: FleetFactCommitReads }

export type FleetFactLocalAdmissionInput = Omit<
  Parameters<FleetFactAdmissionRegistryApi["admitLocal"]>[0],
  "certifiedAuthorRetiredAt"
> & { readonly reads?: FleetFactCommitReads }

export type FleetFactLocalAppend = {
  readonly envelope: FleetFactEnvelope
  readonly envelopeJson?: string
  readonly frontier: FleetFactFrontier
  readonly context: FleetOwnerRef
  readonly identity: FleetCertifiedComputerAuthorIdentity
  readonly admittedAt: string
  readonly journalValue?: FleetFactJsonValue
}

export type FleetFactAdmissionReceipt = {
  readonly status: "admitted" | "replayed"
  readonly factId: string
  readonly frontierId: string
  readonly identity: FleetCertifiedComputerAuthorIdentity
  readonly transition: FleetCertifiedComputerAuthorTransition | null
}

export type FleetFactProjectionInput = {
  readonly factId: string
  readonly recordFamily: FleetFactRecordFamily
  readonly recordSchemaVersion: string
  readonly recordRef: string
  readonly envelope: FleetFactEnvelope
}

export type FleetFactFrontierView = {
  readonly frontier: FleetFactFrontier
  readonly facts: ReadonlyArray<FleetFactProjectionInput>
  readonly gaps: FleetFactFrontier["gaps"]
}

export type FleetFactCurrentObjectProjection = Omit<
  FleetFactFrontierView,
  "facts"
> & {
  readonly objectFacts: ReadonlyArray<FleetFactProjectionInput>
}

const FLEET_FACT_EXPORT_CHUNK = 32
const FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE = FLEET_FACT_SYNC_MAX_BATCH_FACTS

export type FleetAdmittedLawFrontierProjection = {
  readonly context: FleetOwnerRef
  readonly frontier: FleetFactFrontier
  readonly lawFrontierDigest: FleetFactFrontier["lawFrontierDigest"]
  readonly authorPolicy: FleetFactAuthorPolicyRef
  readonly entitlement: FleetFactEntitlementRef
  readonly retention: FleetFactRetentionPolicyRef
  readonly entitlementFrontierDigest: FleetFactFrontier["entitlementFrontierDigest"]
}

export type FleetFactAuthorRange = {
  readonly facts: ReadonlyArray<FleetFactEnvelope>
  readonly frontiers: ReadonlyArray<FleetFactFrontier>
  readonly nextAfterSequence: number | null
  readonly canonicalBytes: number
}

export type FleetClosurePage = {
  readonly facts: ReadonlyArray<FleetReplicaBootstrapFact>
  readonly complete: boolean
  readonly needs: ReadonlyArray<FleetHeldStream>
}

export type FleetOwnerStreamsHeld = {
  readonly held: ReadonlyArray<FleetHeldStream>
  readonly mark: number
}

export type FleetOwnerHeldThrough = {
  readonly position: number
  readonly asker: string
}

export const pageFleetClosure = <A, E, R, EH, RH, ES>(input: {
  readonly held: (
    streams: ReadonlyArray<FleetHeldStreamRef>,
  ) => Effect.Effect<ReadonlyArray<FleetHeldStream>, EH, RH>
  readonly page: (held: ReadonlyArray<FleetHeldStream>) => Effect.Effect<
    {
      readonly value: A
      readonly complete: boolean
      readonly needs: ReadonlyArray<FleetHeldStream>
    },
    E,
    R
  >
  readonly stalled: Effect.Effect<never, ES>
  readonly expected?: ReadonlyArray<FleetHeldStreamRef>
}) =>
  Effect.gen(function* () {
    const named = new Map<string, FleetHeldStreamRef>(
      (input.expected ?? []).map((stream) => [
        fleetHeldStreamKey(stream),
        stream,
      ]),
    )
    for (;;) {
      const before = yield* input.held([...named.values()])
      const page = yield* input.page(before)
      for (const need of page.needs)
        named.set(fleetHeldStreamKey(need), {
          authorComputerId: need.authorComputerId,
          streamId: need.streamId,
        })
      const after = yield* input.held([...named.values()])
      const positions = new Map(
        after.map((stream) => [fleetHeldStreamKey(stream), stream.sequence]),
      )
      if (
        page.complete &&
        page.needs.every(
          (need) =>
            (positions.get(fleetHeldStreamKey(need)) ?? 0) >= need.sequence,
        )
      )
        return page.value
      if (canonicalJson(after) === canonicalJson(before))
        return yield* input.stalled
    }
  })

export type FleetQuarantinedStream = {
  readonly ownerId: string
  readonly authorComputerId: string
  readonly streamId: string
  readonly evidenceId: string
  readonly fromSequence: number
}

export type FleetPeerBatchAdmission =
  | {
      readonly status: "admitted"
      readonly receipts: ReadonlyArray<FleetFactAdmissionReceipt>
    }
  | {
      readonly status: "quarantined"
      readonly streams: ReadonlyArray<FleetQuarantinedStream>
    }

export type FleetFactAuthorStreamListing = {
  readonly streams: ReadonlyArray<{
    readonly streamId: string
    readonly contiguousSequence: number
    readonly contiguousFactId: string
    readonly recordSchemaVersion: string
  }>
  readonly nextAfterStreamId: string | null
}

export type FleetHeldRecordSelector = {
  readonly scope: FleetFactScope
  readonly recordFamily: FleetFactRecordFamily
  readonly recordRef: string
}

export type FleetFactRepositoryApi = {
  readonly exportAdmissionClosure: (input: {
    readonly frontierId: string
  }) => Effect.Effect<
    ReadonlyArray<FleetReplicaBootstrapFact>,
    FleetFactRepositoryError
  >

  readonly exportClosurePage: (input: {
    readonly frontierIds: ReadonlyArray<string>
    readonly factIds?: ReadonlyArray<string>
    readonly held: ReadonlyArray<FleetHeldStream>
    readonly budgetBytes: number
  }) => Effect.Effect<FleetClosurePage, FleetFactRepositoryError>
  readonly exportTrustClosure: (input: {
    readonly owner: FleetOwnerRef
    readonly frontierIds: ReadonlyArray<string>
    readonly factIds: ReadonlyArray<string>
    readonly held: ReadonlyArray<FleetHeldStream>
    readonly unnamedStreams: "needed" | "unheld"
    readonly budgetBytes: number
  }) => Effect.Effect<FleetClosurePage, FleetFactRepositoryError>
  readonly exportAdmittedFacts: (
    envelopes: ReadonlyArray<FleetFactEnvelope>,
  ) => Effect.Effect<
    ReadonlyArray<FleetReplicaBootstrapFact>,
    FleetFactRepositoryError
  >
  readonly readOwnerStreams: (input: {
    readonly owner: FleetOwnerRef
    readonly movedAfter?: number
    readonly window?: FleetOwnerHeldWindow
  }) => Effect.Effect<FleetOwnerStreamsHeld, FleetFactRepositoryError>
  readonly exportOwnerStreams: (input: {
    readonly owner: FleetOwnerRef
    readonly held: ReadonlyArray<FleetHeldStream>
    readonly budgetBytes: number
    readonly since?: FleetOwnerHeldThrough | undefined
    readonly window?: FleetOwnerHeldWindow | undefined
  }) => Effect.Effect<
    FleetClosurePage & { readonly mark: number },
    FleetFactRepositoryError
  >
  readonly readHeldStreams: (input: {
    readonly owner: FleetOwnerRef
    readonly spaceFolders?: string
    readonly records?: ReadonlyArray<FleetHeldRecordSelector>
    readonly streams?: ReadonlyArray<FleetHeldStreamRef>
  }) => Effect.Effect<ReadonlyArray<FleetHeldStream>, FleetFactRepositoryError>
  readonly admitPeerBatch: (
    inputs: ReadonlyArray<FleetFactAdmissionInput>,
  ) => Effect.Effect<FleetPeerBatchAdmission, FleetFactRepositoryError>
  readonly readAuthorStreamFrontier: (input: {
    readonly scope: FleetFactScope
    readonly author: FleetFullComputerFactAuthor
    readonly streamId: string
  }) => Effect.Effect<FleetFactFrontier | null, FleetFactRepositoryError>
  readonly listAuthoredSeatedObjects: (input: {
    readonly owner: FleetOwnerRef
    readonly authorComputer: ComputerIdentityRef
  }) => Effect.Effect<
    ReadonlyArray<{
      readonly family: "folder"
      readonly spaceId: string
      readonly objectId: string
    }>,
    FleetFactRepositoryError
  >
  readonly listCertifiedOwners: (input: {
    readonly computer: ComputerIdentityRef
  }) => Effect.Effect<ReadonlyArray<string>, FleetFactRepositoryError>
  readonly listAuthorStreams: (input: {
    readonly scope: FleetFactScope
    readonly author: FleetFullComputerFactAuthor
    readonly recordFamily: FleetFactRecordFamily
    readonly recordSchemaVersions: ReadonlyArray<string>
    readonly afterStreamId: string | null
    readonly recordRefs?: ReadonlyArray<string>
    readonly limit: number
  }) => Effect.Effect<FleetFactAuthorStreamListing, FleetFactRepositoryError>
  readonly readAuthorRange: (input: {
    readonly scope: FleetFactScope
    readonly author: FleetFullComputerFactAuthor
    readonly streamId: string
    readonly throughFrontierId: string
    readonly recordFamily: FleetFactRecordFamily
    readonly recordSchemaVersion: string
    readonly additionalRecordSchemaVersions?: ReadonlyArray<string>
    readonly afterSequence: number
    readonly throughSequence: number
    readonly maximumFacts: number
    readonly maximumBytes: number
    readonly allowEmpty?: boolean
  }) => Effect.Effect<FleetFactAuthorRange, FleetFactRepositoryError>
  readonly readAuthorStreamHead: (input: {
    readonly scope: FleetFactScope
    readonly author: FleetFullComputerFactAuthor
    readonly streamId: string
    readonly reads?: FleetFactCommitReads
  }) => Effect.Effect<FleetFactEnvelope | null, FleetFactRepositoryError>
  readonly admit: (
    input: FleetFactAdmissionInput,
  ) => Effect.Effect<FleetFactAdmissionReceipt, FleetFactRepositoryError>
  readonly appendLocal: (
    input: FleetFactLocalAppend,
  ) => Effect.Effect<void, FleetFactRepositoryError>
  readonly admitLocal: (
    input: FleetFactLocalAdmissionInput,
  ) => Effect.Effect<FleetFactAdmissionReceipt, FleetFactRepositoryError>
  readonly admitBatch: (
    inputs: ReadonlyArray<FleetFactAdmissionInput>,
  ) => Effect.Effect<
    ReadonlyArray<FleetFactAdmissionReceipt>,
    FleetFactRepositoryError
  >
  readonly resolveCurrentCertifiedComputerAuthor: (input: {
    readonly context: FleetOwnerRef
    readonly computer: ComputerIdentityRef
    readonly lawFrontierDigest?: string
    readonly requireUniqueLawFrontier?: boolean
  }) => Effect.Effect<
    {
      readonly identity: FleetCertifiedComputerAuthorIdentity
      readonly lawFrontierDigest: string
      readonly frontierId: string
    },
    FleetFactRepositoryError
  >
  readonly resolveAdmittedCertifiedComputerAuthor: (input: {
    readonly author: FleetFullComputerFactAuthor
  }) => Effect.Effect<
    FleetCertifiedComputerAuthorIdentity,
    FleetFactRepositoryError
  >
  readonly resolveCertifiedComputerAuthor: (input: {
    readonly context: FleetOwnerRef
    readonly computer: ComputerIdentityRef
    readonly lawFrontierDigest: string
    readonly atFrontierId?: string
  }) => Effect.Effect<
    FleetCertifiedComputerAuthorIdentity,
    FleetFactRepositoryError
  >
  readonly resolveAdmittedLawFrontier: (input: {
    readonly lawFrontierDigest: FleetFactFrontier["lawFrontierDigest"]
    readonly computer: ComputerIdentityRef
  }) => Effect.Effect<
    FleetAdmittedLawFrontierProjection,
    FleetFactRepositoryError
  >
  readonly resolveCurrentObjectProjection: (input: {
    readonly scope: FleetFactScope
    readonly lawFrontierDigest?: FleetFactFrontier["lawFrontierDigest"]
    readonly recordFamily: FleetFactRecordFamily
    readonly recordRef: string
  }) => Effect.Effect<
    FleetFactCurrentObjectProjection,
    FleetFactRepositoryError
  >
  readonly resolveCurrentObjectFrontier: (input: {
    readonly scope: FleetFactScope
    readonly lawFrontierDigest: FleetFactFrontier["lawFrontierDigest"]
    readonly recordFamily: FleetFactRecordFamily
    readonly recordRef: string
    readonly factId: string
  }) => Effect.Effect<
    {
      readonly frontier: FleetFactFrontier
      readonly gaps: FleetFactFrontier["gaps"]
      readonly fact: FleetFactProjectionInput | null
      readonly chainHead: string | null
    },
    FleetFactRepositoryError
  >
  readonly readSeatFactsFrom: (input: {
    readonly scope: FleetFactScope
    readonly recordRef: string
    readonly fromFactId: string
  }) => Effect.Effect<
    {
      readonly facts: ReadonlyArray<
        FleetFactProjectionInput & { readonly lawFrontierDigest: string }
      >
      readonly quarantined: boolean
      readonly foreign: boolean
    },
    FleetFactRepositoryError
  >
  readonly resolveFrontier: (input: {
    readonly frontierId: string
  }) => Effect.Effect<FleetFactFrontierView, FleetFactRepositoryError>
  readonly frontierHeadsHeld: (input: {
    readonly frontierId: string
  }) => Effect.Effect<boolean, FleetFactRepositoryError>
  readonly mergeAdmittedFrontiers: (input: {
    readonly context: FleetOwnerRef
    readonly sourceComputer: ComputerIdentityRef
    readonly frontierIds: ReadonlyArray<string>
    readonly observedAt: string
  }) => Effect.Effect<FleetFactFrontier, FleetFactRepositoryError>
}

export class FleetFactRepository extends EffectContext.Service<
  FleetFactRepository,
  FleetFactRepositoryApi
>()("@outer/distro/FleetFactRepository") {}

function failure(
  code: FleetFactRepositoryErrorCode,
  message: string,
  input: { readonly factId?: string; readonly cause?: unknown } = {},
) {
  return new FleetFactRepositoryError({ code, message, ...input })
}

function isRepositoryError(value: unknown): value is FleetFactRepositoryError {
  return (
    Predicate.isObject(value) &&
    "_tag" in value &&
    value._tag === "FleetFactRepositoryError"
  )
}

const canonicalKeys = new WeakMap<
  FleetOwnerRef | FleetCertifiedComputerAuthorIdentity | ContextPublicKey,
  string
>()

function canonicalKeyOf(
  value:
    | FleetOwnerRef
    | FleetCertifiedComputerAuthorIdentity
    | ContextPublicKey,
) {
  const known = canonicalKeys.get(value)
  if (known !== undefined) return known
  const key = canonicalJson(value)
  canonicalKeys.set(value, key)
  return key
}

function repositoryBoundary<A, E>(
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, FleetFactRepositoryError> {
  return effect.pipe(
    Effect.catch((cause) =>
      isRepositoryError(cause)
        ? Effect.fail(cause)
        : Effect.fail(
            failure("persistence_failure", "Fleet fact persistence failed.", {
              cause,
            }),
          ),
    ),
  )
}

function admissionFailure(cause: FleetFactAdmissionRegistryError) {
  return failure("admission_refused", cause.message, { cause })
}

function sameCertifiedIdentity(
  left: FleetCertifiedComputerAuthorIdentity,
  right: FleetCertifiedComputerAuthorIdentity,
) {
  return canonicalJson(left) === canonicalJson(right)
}

const decodeCommandIdentity = Schema.decodeUnknownOption(
  Schema.Struct({ command: Schema.Struct({ commandId: Schema.String }) }),
)

function commandIdOf(envelope: FleetFactEnvelope) {
  const payload = envelope.payload.payload
  return payload.kind === "inline"
    ? (Option.getOrUndefined(decodeCommandIdentity(payload.value))?.command
        .commandId ?? null)
    : null
}

const decodeSeatLineage = Schema.decodeUnknownOption(
  Schema.Struct({
    seat: Schema.Struct({
      recoveryGeneration: Schema.Number,
      epoch: Schema.Number,
    }),
  }),
)

function seatLineageOf(envelope: FleetFactEnvelope) {
  const payload = envelope.payload.payload
  const seat =
    payload.kind === "inline"
      ? Option.getOrUndefined(decodeSeatLineage(payload.value))?.seat
      : undefined
  return {
    seatRecoveryGeneration: seat?.recoveryGeneration ?? null,
    seatEpoch: seat?.epoch ?? null,
  }
}

const decodeTaskIdentity = Schema.decodeUnknownOption(
  Schema.Struct({ value: Schema.Struct({ rootId: Schema.String }) }),
)

const decodeValueRef = Schema.decodeUnknownOption(
  Schema.Struct({ valueRef: Schema.String }),
)

function valueRefOf(envelope: FleetFactEnvelope) {
  const payload = envelope.payload.payload
  return payload.kind === "inline"
    ? (Option.getOrUndefined(decodeValueRef(payload.value))?.valueRef ?? null)
    : null
}

function rootIdOf(
  envelope: FleetFactEnvelope,
  journalValue?: FleetFactJsonValue,
) {
  const payload = envelope.payload.payload
  return payload.kind === "inline"
    ? (Option.getOrUndefined(
        decodeTaskIdentity(
          journalValue === undefined ? payload.value : { value: journalValue },
        ),
      )?.value.rootId ?? null)
    : null
}

function scopeColumns(scope: FleetFactScope) {
  const owner = fleetFactScopeOwner(scope)
  return owner !== null
    ? { scopeKind: scope.kind, scopeIdentityId: fleetOwnerRefId(owner) }
    : {
        scopeKind: scope.kind,
        scopeIdentityId: scope.kind === "space" ? scope.space.spaceId : "",
      }
}

function storedFrontierJson(frontier: FleetFactFrontier) {
  return canonicalJson({
    gaps: frontier.gaps,
    scope: frontier.scope,
    sourceComputer: frontier.sourceComputer,
    streams: frontier.streams,
  })
}

function frontierColumnFields(
  row: Pick<
    typeof outerFleetFactFrontiers.$inferSelect,
    | "frontierId"
    | "lawFrontierDigest"
    | "entitlementFrontierDigest"
    | "admittedSetDigest"
    | "observedAt"
  >,
) {
  return {
    schemaVersion: FLEET_FACT_FRONTIER_SCHEMA_VERSION,
    frontierId: row.frontierId,
    lawFrontierDigest: row.lawFrontierDigest,
    entitlementFrontierDigest: row.entitlementFrontierDigest,
    admittedSetDigest: row.admittedSetDigest,
    observedAt: row.observedAt,
  }
}

function entitlementKey(row: {
  readonly contextIdentityId: string
  readonly entitlementId: string
  readonly entitlementRevision: number
  readonly entitlementDigest: string
}) {
  return canonicalJson([
    row.contextIdentityId,
    row.entitlementId,
    row.entitlementRevision,
    row.entitlementDigest,
  ])
}

function distinct<A>(values: Iterable<A>) {
  return [...new Set(values)]
}

const keptRetirements = tableReadFamily<string | null>(1024)
const keptCertifiedOwners = tableReadFamily<ReadonlyArray<string>>(256)
const keptEntitlements = tableReadFamily<Pick<
  typeof outerFleetFactEntitlements.$inferSelect,
  | "scopeKind"
  | "scopeIdentityId"
  | "lawFrontierDigest"
  | "revocationFrontierDigest"
> | null>(1024)
const PEER_BATCH_STORED_READ = 4096

const PEER_BATCH_FACT_ROWS = FLEET_FACT_SYNC_MAX_BATCH_FACTS
const PEER_BATCH_ROWS = 512
const PREPARED_EDGE_ROWS = 8
const FACT_CLOSURES_KEPT = 4096
const FACT_CLOSURE_ENTRIES_KEPT = 262_144
const FACT_STREAMS_KEPT = 4096
const OBJECT_FRONTIERS_KEPT = 256
const ENTITLEMENTS_REMEMBERED = 4096
const FACT_FRONTIER_TABLES = [
  "outer_fleet_facts",
  "outer_fleet_fact_frontiers",
  "outer_fleet_fact_frontier_members",
  "outer_fleet_fact_causal_edges",
  "outer_fleet_fact_equivocations",
  "outer_fleet_merged_frontiers",
]

type ObjectCandidate = {
  readonly row: typeof outerFleetFactFrontiers.$inferSelect
  readonly frontier: FleetFactFrontier
  readonly members: ReadonlyArray<FactPosition>
  readonly vector: ClosureVector
  readonly size: number
  readonly counts: ReadonlyMap<number, number>
  readonly objectSize: number
}

type ObjectFrontierSubject = Omit<
  Parameters<FleetFactRepositoryApi["resolveCurrentObjectFrontier"]>[0],
  "factId"
>

type ObjectFrontierState = {
  readonly generation: number
  readonly frontierMark: number
  readonly objectMark: number
  readonly owners: ReadonlyArray<string>
  readonly equivocations: number
  readonly merged: number
  readonly walk: FleetSeatWalk | null
  readonly superseded: ReadonlySet<string>
  readonly objectFacts: ReadonlyMap<string, FactPosition>
  readonly excluded: ReadonlyArray<FactPosition>
  readonly terminal: ObjectCandidate
}

type LawOwnerFrontiers = {
  readonly scopeKind: string
  readonly contextIdentityId: string
  readonly frontiers: number
}

type LawOwnersState = {
  readonly frontierMark: number
  readonly mergedMark: number
  readonly owners: ReadonlyMap<string, LawOwnerFrontiers>
}

const LAW_OWNERS_KEPT = 256
const LAW_OWNER_TABLES = [
  "outer_fleet_fact_frontiers",
  "outer_fleet_merged_frontiers",
]

const factsAdmitted = new WeakMap<object, Map<string, number>>()

function admittedKey(scopeIdentityId: string, recordFamily: string) {
  return `${scopeIdentityId}\n${recordFamily}`
}

function noteFactAdmitted(
  database: SqliteGatewayDatabaseService,
  scopeIdentityId: string,
  recordFamily: string,
) {
  const counts = factsAdmitted.get(database.db) ?? new Map<string, number>()
  const key = admittedKey(scopeIdentityId, recordFamily)
  counts.set(key, (counts.get(key) ?? 0) + 1)
  factsAdmitted.set(database.db, counts)
}

function scopeMatches(left: FleetFactScope, right: FleetFactScope) {
  return canonicalJson(left) === canonicalJson(right)
}

function authorComputerId(envelope: FleetFactEnvelope) {
  return envelope.payload.author.computer.computerId
}

function collectProjectionPages<A, E>(
  readPage: (after: A | undefined) => Effect.Effect<ReadonlyArray<A>, E>,
  identity: (row: A) => string,
) {
  return Effect.gen(function* () {
    const rows: Array<A> = []
    let after: A | undefined
    while (true) {
      const page = yield* readPage(after)
      if (page.length > FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE) {
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "A fleet projection page exceeds its declared bound.",
          ),
        )
      }
      for (const row of page) {
        if (after !== undefined && identity(row) <= identity(after)) {
          return yield* Effect.fail(
            failure(
              "identity_divergence",
              "A fleet projection page repeats or regresses its cursor.",
            ),
          )
        }
        rows.push(row)
        after = row
      }
      if (page.length < FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE) return rows
    }
  })
}

type CertifiedAuthorTerminal = {
  readonly frontier: FleetFactFrontier
  readonly closure: ReadonlySet<string>
}

type RetainableTerminal = CertifiedAuthorTerminal & {
  readonly owner: string | null
}

type CertifiedAuthorHistory = {
  readonly identity: FleetCertifiedComputerAuthorIdentity
  readonly frontier: FleetFactFrontier
}

type CurrentCertifiedAuthor = Effect.Success<
  ReturnType<FleetFactRepositoryApi["resolveCurrentCertifiedComputerAuthor"]>
>

type ValidatedRecordValue =
  | string
  | number
  | null
  | undefined
  | FleetFactEnvelope

function identitiesBesideTheirCauses(
  ordered: ReadonlyArray<FleetFactProjectionInput>,
) {
  const present = new Set(ordered.map(({ factId }) => factId))
  const identities = new Map<string, FleetFactProjectionInput>()
  const remaining = new Map<string, number>()
  const awaiting = new Map<string, Array<string>>()
  for (const entry of ordered) {
    if (
      entry.envelope.payload.recordSchemaVersion !==
      FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION
    )
      continue
    const previous = entry.envelope.payload.stream.previousFact
    const causes = new Set(
      [
        ...entry.envelope.payload.causalParents.map(({ factId }) => factId),
        ...(previous === null ? [] : [previous.factId]),
      ].filter((factId) => present.has(factId)),
    )
    if (causes.size === 0) continue
    identities.set(entry.factId, entry)
    remaining.set(entry.factId, causes.size)
    for (const cause of causes)
      awaiting.set(cause, [...(awaiting.get(cause) ?? []), entry.factId])
  }
  const arranged: Array<FleetFactProjectionInput> = []
  const place = (entry: FleetFactProjectionInput) => {
    const pending = [entry]
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      arranged.push(next)
      for (const factId of (awaiting.get(next.factId) ?? []).toReversed()) {
        const left = (remaining.get(factId) ?? 0) - 1
        remaining.set(factId, left)
        const identity = identities.get(factId)
        if (left === 0 && identity !== undefined) pending.push(identity)
      }
    }
  }
  for (const entry of ordered) if (!identities.has(entry.factId)) place(entry)
  return arranged.length === ordered.length ? arranged : null
}

const certifiedAuthorRecordVersions = certifiedTrustRecordPayloads
  .map(({ recordSchemaVersion }) => recordSchemaVersion)
  .filter(
    (version) => version !== FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
  )

function collectProjectionChunks<A, E>(
  factIds: ReadonlyArray<string>,
  readChunk: (ids: Array<string>) => Effect.Effect<ReadonlyArray<A>, E>,
) {
  return Effect.gen(function* () {
    const rows: Array<A> = []
    for (
      let start = 0;
      start < factIds.length;
      start += FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE
    ) {
      rows.push(
        ...(yield* readChunk(
          factIds.slice(start, start + FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
        )),
      )
    }
    return rows
  })
}

const SeatedObjectOfRecord = Schema.Struct({
  object: FleetSeatedObjectRefSchema,
})

const judgementFamilies: ReadonlySet<string> = new Set([
  "fleet_trust",
  "configuration",
])

function changesLaterJudgements(envelope: FleetFactEnvelope) {
  return judgementFamilies.has(envelope.payload.recordFamily)
}

const EQUIVOCATION_TABLES = ["outer_fleet_fact_equivocations"]
const HELD_STREAM_TABLES = ["outer_fleet_facts"]

const SEAT_FACT_READS_KEPT = 256
const SEAT_FACT_READ_BYTES = 2 * 1024 * 1024

const cachedSeatFacts = makeJournalReadCache<{
  readonly read: Effect.Success<
    ReturnType<FleetFactRepositoryApi["readSeatFactsFrom"]>
  >
  readonly later: ReadonlyMap<string, number>
}>({
  entries: SEAT_FACT_READS_KEPT,
  bytes: SEAT_FACT_READ_BYTES,
  weigh: (held) =>
    held.read.facts.reduce(
      (total, fact) => total + journalEnvelopeWeight(fact.envelope),
      0,
    ),
})

const laterFacts = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Map<string, Map<string, number>>
>()

function noteLaterFact(
  database: SqliteGatewayDatabaseService,
  scope: { readonly scopeKind: string; readonly scopeIdentityId: string },
  lawFrontierDigest: string,
) {
  const later = laterFactsOf(database, scope.scopeKind, scope.scopeIdentityId)
  const bump = Effect.sync(() => {
    later.set(lawFrontierDigest, (later.get(lawFrontierDigest) ?? 0) + 1)
  })
  return Effect.gen(function* () {
    yield* bump
    const active = yield* SqliteTransactionContext
    if (
      Option.isNone(active) ||
      active.value.database !== database.db ||
      active.value.readOnly === true
    )
      return
    const hook = `fleet-later-facts:${scope.scopeKind}:${scope.scopeIdentityId}:${lawFrontierDigest}`
    yield* afterSqliteTransactionCommit(bump, database, hook)
    yield* afterSqliteTransactionRollback(bump, database, hook)
  })
}

function laterFactsOf(
  database: SqliteGatewayDatabaseService,
  scopeKind: string,
  scopeIdentityId: string,
) {
  const scopes =
    laterFacts.get(database.db) ?? new Map<string, Map<string, number>>()
  laterFacts.set(database.db, scopes)
  const key = `${scopeKind}\u0000${scopeIdentityId}`
  const known = scopes.get(key)
  if (known !== undefined) return known
  const made = new Map<string, number>()
  scopes.set(key, made)
  return made
}

function makeFleetFactRepository(
  database: SqliteGatewayDatabaseService,
  registry: FleetFactAdmissionRegistryApi,
  crypto: FleetEd25519VerifierRuntime,
  certificateHistory: CertificateHistoryLedger,
  localComputerId: string | null,
): FleetFactRepositoryApi {
  const projectionBoundary = <A, E>(effect: Effect.Effect<A, E>) =>
    repositoryBoundary(withSqliteReadSnapshot(effect, database))
  const certifiedTerminals = certificateHistory.table<CertifiedAuthorTerminal>()
  const certifiedHistories = certificateHistory.table<CertifiedAuthorHistory>()
  const currentAuthors = certificateHistory.table<CurrentCertifiedAuthor>()
  const admittedLaws =
    certificateHistory.table<FleetAdmittedLawFrontierProjection>()
  const lawOwners = certificateHistory.table<string>()
  const terminalViews = certificateHistory.table<FleetFactFrontierView>()
  const heldTrustStreams =
    certificateHistory.table<ReadonlyArray<FleetHeldStream>>()
  const settleLawOwner = (lawFrontierDigest: string, owner: string) =>
    lawOwners
      .recall(lawFrontierDigest)
      .pipe(
        Effect.flatMap((known) =>
          Option.isSome(known) && known.value !== owner
            ? certificateHistory.forgetEverything
            : Effect.void,
        ),
      )

  const loadFrontierRows = (predicate: SQL | undefined) =>
    collectProjectionPages(
      (after: typeof outerFleetFactFrontiers.$inferSelect | undefined) =>
        database.db
          .select()
          .from(outerFleetFactFrontiers)
          .where(
            and(
              predicate,
              notInArray(
                outerFleetFactFrontiers.frontierId,
                database.db
                  .select({ frontierId: outerFleetMergedFrontiers.frontierId })
                  .from(outerFleetMergedFrontiers),
              ),
              after === undefined
                ? undefined
                : gt(outerFleetFactFrontiers.frontierId, after.frontierId),
            ),
          )
          .orderBy(asc(outerFleetFactFrontiers.frontierId))
          .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
      (row) => row.frontierId,
    )

  const decodeStoredFrontier = (
    row: typeof outerFleetFactFrontiers.$inferSelect,
  ) =>
    Effect.gen(function* () {
      const frontier = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Unknown),
      )(row.frontierJson).pipe(
        Effect.map((stored) =>
          typeof stored === "object" && stored !== null
            ? { ...stored, ...frontierColumnFields(row) }
            : stored,
        ),
        Effect.flatMap(decodeFleetFactFrontier),
        Effect.mapError((cause) =>
          failure(
            "identity_divergence",
            "The stored fleet fact frontier is not an exact current contract.",
            { cause },
          ),
        ),
      )
      const scope = scopeColumns(frontier.scope)
      if (
        scope.scopeKind !== row.scopeKind ||
        scope.scopeIdentityId !== row.scopeIdentityId ||
        frontier.frontierId !== row.frontierId ||
        frontier.sourceComputer.computerId !== row.sourceComputerId ||
        frontier.lawFrontierDigest !== row.lawFrontierDigest ||
        frontier.entitlementFrontierDigest !== row.entitlementFrontierDigest ||
        frontier.admittedSetDigest !== row.admittedSetDigest ||
        frontier.observedAt !== row.observedAt ||
        storedFrontierJson(frontier) !== row.frontierJson
      ) {
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "The stored fleet fact frontier columns diverge from its canonical identity.",
          ),
        )
      }
      return frontier
    })

  const quarantineFor = (
    author: FleetFactEnvelope["payload"]["author"],
    streamId: string,
    sequence?: number,
  ) =>
    database.db
      .select()
      .from(outerFleetFactEquivocations)
      .where(
        and(
          eq(
            outerFleetFactEquivocations.contextIdentityId,
            author.owner.kind === "context_identity"
              ? author.owner.contextIdentityId
              : author.owner.collectiveContextId,
          ),
          eq(outerFleetFactEquivocations.authorPrincipalId, author.principalId),
          eq(
            outerFleetFactEquivocations.authorComputerId,
            author.computer.computerId,
          ),
          eq(outerFleetFactEquivocations.streamId, streamId),
          sequence === undefined
            ? undefined
            : eq(outerFleetFactEquivocations.fromSequence, sequence),
        ),
      )
      .orderBy(asc(outerFleetFactEquivocations.fromSequence))
      .limit(1)
      .get()

  const rememberedIn = <A, E, R>(
    memo: Map<string, { readonly value: A }> | undefined,
    key: () => string,
    read: Effect.Effect<A, E, R>,
  ) => {
    if (memo === undefined) return read
    const memoKey = key()
    const known = memo.get(memoKey)
    return known !== undefined
      ? Effect.succeed(known.value)
      : read.pipe(
          Effect.tap((value) =>
            Effect.sync(() => memo.set(memoKey, { value })),
          ),
        )
  }

  const streamQuarantine = (
    author: FleetFactEnvelope["payload"]["author"],
    streamId: string,
    reads: FleetFactCommitReads | undefined,
  ) =>
    rememberedIn(
      reads?.quarantines,
      () =>
        canonicalJson([
          fleetOwnerRefId(author.owner),
          author.principalId,
          author.computer.computerId,
          streamId,
        ]),
      quarantineFor(author, streamId),
    )

  const assertUnquarantined = (
    envelope: FleetFactEnvelope,
    reads: FleetFactCommitReads | undefined,
  ) =>
    Effect.gen(function* () {
      const quarantine = yield* streamQuarantine(
        envelope.payload.author,
        envelope.payload.stream.streamId,
        reads,
      )
      if (
        quarantine !== undefined &&
        envelope.payload.stream.sequence >= quarantine.fromSequence
      )
        return yield* Effect.fail(
          failure(
            "stream_quarantined",
            "The exact author stream is quarantined at its first independently validated fork; no claim at or beyond that position is authoritative.",
            { factId: envelope.factId },
          ),
        )
      return yield* Effect.void
    })

  const decodeStoredEnvelopeIdentity = (
    row: typeof outerFleetFacts.$inferSelect,
  ) =>
    Effect.gen(function* () {
      const envelope = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Unknown),
      )(row.envelopeJson).pipe(
        Effect.flatMap(decodeFleetFactEnvelope),
        Effect.mapError((cause) =>
          failure(
            "identity_divergence",
            "A stored fleet fact envelope is not an exact current contract.",
            { factId: row.factId, cause },
          ),
        ),
      )
      const payload = envelope.payload
      const inlinePayload = payload.payload
      const inlineBytes =
        inlinePayload.kind === "inline"
          ? yield* canonicalFleetFactJsonBytes(inlinePayload.value).pipe(
              Effect.mapError((cause) =>
                failure(
                  "identity_divergence",
                  "The stored inline Fleet fact is not canonical JSON.",
                  { factId: row.factId, cause },
                ),
              ),
            )
          : null
      const scope = scopeColumns(payload.scope)
      const expectedPayloadDigest = yield* crypto
        .sha256(yield* canonicalFleetFactPayloadBytes(payload))
        .pipe(
          Effect.mapError((cause) =>
            failure(
              "identity_divergence",
              "The stored fleet fact payload digest could not be recomputed.",
              { factId: row.factId, cause },
            ),
          ),
        )
      const expectedInlineDigest =
        inlineBytes === null
          ? null
          : yield* crypto
              .sha256(inlineBytes)
              .pipe(
                Effect.mapError((cause) =>
                  failure(
                    "identity_divergence",
                    "The stored inline fleet fact digest could not be recomputed.",
                    { factId: row.factId, cause },
                  ),
                ),
              )
      if (
        scope.scopeKind !== row.scopeKind ||
        scope.scopeIdentityId !== row.scopeIdentityId ||
        envelope.factId !== row.factId ||
        envelope.payloadDigest !== row.payloadDigest ||
        payload.recordFamily !== row.recordFamily ||
        payload.recordSchemaVersion !== row.recordSchemaVersion ||
        payload.recordRef !== row.recordRef ||
        payload.author.principalId !== row.authorPrincipalId ||
        authorComputerId(envelope) !== row.authorComputerId ||
        payload.stream.streamId !== row.streamId ||
        payload.stream.sequence !== row.streamSequence ||
        (payload.stream.previousFact?.factId ?? null) !== row.previousFactId ||
        payload.authorPolicy.lawFrontierDigest !== row.lawFrontierDigest ||
        payload.entitlement.lawFrontierDigest !== row.lawFrontierDigest ||
        payload.entitlement.entitlementId !== row.entitlementId ||
        payload.entitlement.revision !== row.entitlementRevision ||
        payload.entitlement.entitlementDigest !== row.entitlementDigest ||
        payload.entitlement.revocationFrontierDigest !==
          row.revocationFrontierDigest ||
        payload.retention.class !== row.retentionClass ||
        payload.retention.policyId !== row.retentionPolicyId ||
        payload.retention.revision !== row.retentionRevision ||
        payload.retention.policyDigest !== row.retentionPolicyDigest ||
        payload.retention.requiredDurableCopies !== row.requiredDurableCopies ||
        envelope.payloadDigest !== expectedPayloadDigest ||
        (inlinePayload.kind === "inline" &&
          (inlineBytes === null ||
            inlinePayload.canonicalBytes !== inlineBytes.byteLength ||
            inlinePayload.contentDigest !== expectedInlineDigest)) ||
        storedFleetFactEnvelopeJson(envelope) !== row.envelopeJson
      ) {
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "The stored fleet fact columns diverge from its canonical identity.",
            { factId: row.factId },
          ),
        )
      }
      return envelope
    })

  const trustEnvelopes = certificateHistory.validations<
    ValidatedRecordValue,
    FleetFactEnvelope
  >()
  const historyIdentities = certificateHistory.validations<
    ValidatedRecordValue,
    {
      readonly identity: FleetCertifiedComputerAuthorIdentity
      readonly key: string
      readonly binding: FleetComputerAuthorLawBinding | null
    }
  >()
  const historyTransitions = certificateHistory.validations<
    ValidatedRecordValue,
    {
      readonly transition: FleetCertifiedComputerAuthorTransition
      readonly key: string
      readonly prior: string
      readonly next: string | null
    }
  >()
  const trustFrontiers = certificateHistory.validations<
    ValidatedRecordValue,
    FleetFactFrontier
  >()
  const decodeTrustFrontier = (
    row: typeof outerFleetFactFrontiers.$inferSelect,
  ) =>
    row.scopeKind === "context" || row.scopeKind === "collective"
      ? trustFrontiers.remember(
          row.contextIdentityId,
          row.frontierId,
          Object.values(row),
          decodeStoredFrontier(row),
        )
      : decodeStoredFrontier(row)
  const recentEnvelopes = certificateHistory.validations<
    ValidatedRecordValue,
    FleetFactEnvelope
  >()
  const decodeValidatedEnvelope = (row: typeof outerFleetFacts.$inferSelect) =>
    row.recordFamily === "fleet_trust"
      ? trustEnvelopes.remember(
          row.contextIdentityId,
          row.factId,
          Object.values(row),
          decodeStoredEnvelopeIdentity(row),
        )
      : recentEnvelopes.remember(
          row.contextIdentityId,
          row.factId,
          Object.values(row),
          decodeStoredEnvelopeIdentity(row),
        )
  const decodeStoredEnvelope = (
    row: typeof outerFleetFacts.$inferSelect,
    reads?: FleetFactCommitReads,
  ) =>
    decodeValidatedEnvelope(row).pipe(
      Effect.tap((envelope) => assertUnquarantined(envelope, reads)),
    )
  const streamPosition = (envelope: FleetFactEnvelope) =>
    canonicalJson([
      fleetOwnerRefId(envelope.payload.author.owner),
      envelope.payload.author.principalId,
      authorComputerId(envelope),
      envelope.payload.stream.streamId,
    ])
  const assertAllUnquarantined = (
    envelopes: ReadonlyArray<FleetFactEnvelope>,
  ) =>
    Effect.gen(function* () {
      const contexts = [
        ...new Set(
          envelopes.map((envelope) =>
            fleetOwnerRefId(envelope.payload.author.owner),
          ),
        ),
      ]
      const quarantined = new Map<string, number>()
      for (const row of yield* collectProjectionChunks(contexts, (ids) =>
        database.db
          .select()
          .from(outerFleetFactEquivocations)
          .where(inArray(outerFleetFactEquivocations.contextIdentityId, ids)),
      )) {
        const key = canonicalJson([
          row.contextIdentityId,
          row.authorPrincipalId,
          row.authorComputerId,
          row.streamId,
        ])
        quarantined.set(
          key,
          Math.min(quarantined.get(key) ?? row.fromSequence, row.fromSequence),
        )
      }
      for (const envelope of envelopes) {
        const fromSequence = quarantined.get(streamPosition(envelope))
        if (
          fromSequence !== undefined &&
          envelope.payload.stream.sequence >= fromSequence
        )
          return yield* Effect.fail(
            failure(
              "stream_quarantined",
              "The exact author stream is quarantined at its first independently validated fork; no claim at or beyond that position is authoritative.",
              { factId: envelope.factId },
            ),
          )
      }
      return yield* Effect.void
    })

  const resolveFrontierAuthority = (input: {
    readonly context: FleetOwnerRef
    readonly frontier: FleetFactFrontier
    readonly closure: ReadonlySet<string>
  }) =>
    Effect.gen(function* () {
      const factIds = [...input.closure]
      if (factIds.length === 0) {
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "The exact admitted law frontier contains no authority fact.",
          ),
        )
      }
      const rows = yield* collectProjectionChunks(factIds, (ids) =>
        database.db
          .select()
          .from(outerFleetFacts)
          .where(inArray(outerFleetFacts.factId, ids)),
      )
      const matchingRows = rows.filter(
        ({ lawFrontierDigest }) =>
          lawFrontierDigest === input.frontier.lawFrontierDigest,
      )
      if (matchingRows.length === 0) {
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "The exact admitted law frontier has no fact carrying its authority tuple.",
          ),
        )
      }
      if (
        matchingRows.some(
          ({ contextIdentityId }) =>
            contextIdentityId !== fleetOwnerRefId(input.context),
        )
      ) {
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "A fleet fact authority tuple is foreign to the exact admitted Context frontier.",
          ),
        )
      }
      const envelopes = yield* Effect.forEach(
        matchingRows,
        decodeValidatedEnvelope,
      )
      yield* assertAllUnquarantined(envelopes)
      const tuples = envelopes.map((envelope: FleetFactEnvelope) => {
        const payload = envelope.payload
        return {
          lawFrontierDigest: input.frontier.lawFrontierDigest,
          authorPolicy: payload.authorPolicy,
          entitlement: payload.entitlement,
          retention: payload.retention,
          entitlementFrontierDigest: input.frontier.entitlementFrontierDigest,
        }
      })
      const distinct = new Map(
        tuples.map((tuple) => [canonicalJson(tuple), tuple] as const),
      )
      if (distinct.size !== 1) {
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "The exact admitted law frontier contains divergent authority tuples.",
          ),
        )
      }
      const tuple = tuples[0]
      return tuple === undefined
        ? yield* Effect.fail(
            failure(
              "projection_missing",
              "The exact admitted law frontier contains no authority tuple.",
            ),
          )
        : tuple
    })

  const loadParentEdges = (factIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const edges = yield* collectProjectionChunks(factIds, (ids) =>
        collectProjectionPages(
          (after: typeof outerFleetFactCausalEdges.$inferSelect | undefined) =>
            database.db
              .select()
              .from(outerFleetFactCausalEdges)
              .where(
                and(
                  inArray(outerFleetFactCausalEdges.factId, ids),
                  after === undefined
                    ? undefined
                    : or(
                        gt(outerFleetFactCausalEdges.factId, after.factId),
                        and(
                          eq(outerFleetFactCausalEdges.factId, after.factId),
                          gt(
                            outerFleetFactCausalEdges.parentFactId,
                            after.parentFactId,
                          ),
                        ),
                      ),
                ),
              )
              .orderBy(
                asc(outerFleetFactCausalEdges.factId),
                asc(outerFleetFactCausalEdges.parentFactId),
              )
              .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
          (row) => `${row.factId}:${row.parentFactId}`,
        ),
      )
      const loaded = new Map<string, Array<string>>(
        factIds.map((factId) => [factId, []]),
      )
      for (const edge of edges) loaded.get(edge.factId)?.push(edge.parentFactId)
      return loaded
    })

  const streamLineage = (factIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const positions = yield* collectProjectionChunks(factIds, (ids) =>
        database.db
          .select({
            contextIdentityId: outerFleetFacts.contextIdentityId,
            authorPrincipalId: outerFleetFacts.authorPrincipalId,
            authorComputerId: outerFleetFacts.authorComputerId,
            streamId: outerFleetFacts.streamId,
            streamSequence: outerFleetFacts.streamSequence,
          })
          .from(outerFleetFacts)
          .where(inArray(outerFleetFacts.factId, ids)),
      )
      const streams = new Map<string, (typeof positions)[number]>()
      for (const position of positions) {
        const key = canonicalJson({ ...position, streamSequence: 0 })
        const known = streams.get(key)
        if (
          known === undefined ||
          known.streamSequence < position.streamSequence
        )
          streams.set(key, position)
      }
      const lineage = new Set(factIds)
      for (const stream of streams.values())
        for (const row of yield* collectProjectionPages(
          (
            after:
              | { readonly factId: string; readonly streamSequence: number }
              | undefined,
          ) =>
            database.db
              .select({
                factId: outerFleetFacts.factId,
                streamSequence: outerFleetFacts.streamSequence,
              })
              .from(outerFleetFacts)
              .where(
                and(
                  eq(
                    outerFleetFacts.contextIdentityId,
                    stream.contextIdentityId,
                  ),
                  eq(
                    outerFleetFacts.authorPrincipalId,
                    stream.authorPrincipalId,
                  ),
                  eq(outerFleetFacts.authorComputerId, stream.authorComputerId),
                  eq(outerFleetFacts.streamId, stream.streamId),
                  lte(outerFleetFacts.streamSequence, stream.streamSequence),
                  after === undefined
                    ? undefined
                    : gt(outerFleetFacts.streamSequence, after.streamSequence),
                ),
              )
              .orderBy(asc(outerFleetFacts.streamSequence))
              .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
          (row) => row.streamSequence.toString().padStart(16, "0"),
        ))
          lineage.add(row.factId)
      return [...lineage]
    })

  const loadCausalClosure = (
    members: ReadonlyArray<{ readonly factId: string }>,
    parentsByFactId: Map<string, ReadonlyArray<string>>,
  ) =>
    Effect.gen(function* () {
      const closure = new Set(members.map(({ factId }) => factId))
      let pending = [...closure]
      while (pending.length > 0) {
        const missing = pending.filter((factId) => !parentsByFactId.has(factId))
        if (missing.length > 0)
          for (const [factId, parents] of yield* loadParentEdges(
            (yield* streamLineage(missing)).filter(
              (factId) => !parentsByFactId.has(factId),
            ),
          ))
            parentsByFactId.set(factId, parents)
        const next: Array<string> = []
        for (const factId of pending) {
          for (const parentFactId of parentsByFactId.get(factId) ?? []) {
            if (!closure.has(parentFactId)) {
              closure.add(parentFactId)
              next.push(parentFactId)
            }
          }
        }
        pending = next
      }
      return closure
    })

  const loadFrontierMembers = (frontierId: string) =>
    collectProjectionPages(
      (
        after:
          | Pick<typeof outerFleetFactFrontierMembers.$inferSelect, "factId">
          | undefined,
      ) =>
        database.db
          .select({ factId: outerFleetFactFrontierMembers.factId })
          .from(outerFleetFactFrontierMembers)
          .where(
            and(
              eq(outerFleetFactFrontierMembers.frontierId, frontierId),
              after === undefined
                ? undefined
                : gt(outerFleetFactFrontierMembers.factId, after.factId),
            ),
          )
          .orderBy(asc(outerFleetFactFrontierMembers.factId))
          .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
      (row) => row.factId,
    )

  const loadFrontierCausalClosure = (
    frontierId: string,
    parentsByFactId = new Map<string, ReadonlyArray<string>>(),
  ) =>
    loadFrontierMembers(frontierId).pipe(
      Effect.flatMap((members) => loadCausalClosure(members, parentsByFactId)),
    )

  type StreamColumns = Pick<
    typeof outerFleetFacts.$inferSelect,
    "contextIdentityId" | "authorPrincipalId" | "authorComputerId" | "streamId"
  >
  const streamNumbers = new Map<string, number>()
  const factClosures = new Map<
    string,
    { readonly closure: FactClosure; readonly weight: number }
  >()
  let factClosureEntries = 0
  let closureCommits = 0
  const keepOnceCommitted = (keep: () => void) =>
    afterSqliteTransactionCommit(
      Effect.sync(keep),
      database,
      `fleet-fact-closures:${(closureCommits += 1)}`,
    )
  const forgetClosure = (factId: string) => {
    const known = factClosures.get(factId)
    if (known === undefined) return
    factClosures.delete(factId)
    factClosureEntries -= known.weight
  }
  const keepClosure = (factId: string, closure: FactClosure) =>
    keepOnceCommitted(() => {
      forgetClosure(factId)
      const weight = closureWeight(closure.vector, closure.owned)
      factClosures.set(factId, { closure, weight })
      factClosureEntries += weight
      for (const oldest of factClosures.keys()) {
        if (
          factClosures.size <= FACT_CLOSURES_KEPT &&
          factClosureEntries <= FACT_CLOSURE_ENTRIES_KEPT
        )
          break
        forgetClosure(oldest)
      }
    })
  const recallClosure = (factId: string) => {
    const known = factClosures.get(factId)
    if (known !== undefined) {
      factClosures.delete(factId)
      factClosures.set(factId, known)
    }
    return known?.closure
  }
  const streamKey = (columns: StreamColumns) =>
    JSON.stringify([
      columns.contextIdentityId,
      columns.authorPrincipalId,
      columns.authorComputerId,
      columns.streamId,
    ])
  const streamNumberOf = (columns: StreamColumns) =>
    Effect.gen(function* () {
      const key = streamKey(columns)
      const known = streamNumbers.get(key)
      if (known !== undefined) return known
      const stored = yield* database.db
        .select({ streamNumber: outerFleetFactStreams.streamNumber })
        .from(outerFleetFactStreams)
        .where(
          and(
            eq(
              outerFleetFactStreams.contextIdentityId,
              columns.contextIdentityId,
            ),
            eq(
              outerFleetFactStreams.authorPrincipalId,
              columns.authorPrincipalId,
            ),
            eq(
              outerFleetFactStreams.authorComputerId,
              columns.authorComputerId,
            ),
            eq(outerFleetFactStreams.streamId, columns.streamId),
          ),
        )
        .get()
      const streamNumber =
        stored?.streamNumber ??
        (yield* database.db
          .insert(outerFleetFactStreams)
          .values({
            contextIdentityId: columns.contextIdentityId,
            authorPrincipalId: columns.authorPrincipalId,
            authorComputerId: columns.authorComputerId,
            streamId: columns.streamId,
          })
          .returning({ streamNumber: outerFleetFactStreams.streamNumber })
          .all())[0]?.streamNumber
      if (streamNumber === undefined)
        return yield* Effect.fail(
          failure(
            "persistence_failure",
            "A fleet fact stream could not be numbered.",
          ),
        )
      yield* keepOnceCommitted(() => {
        if (streamNumbers.size >= FACT_STREAMS_KEPT) streamNumbers.clear()
        streamNumbers.set(key, streamNumber)
      })
      return streamNumber
    })
  const walkedFactClosure = (factId: string) =>
    Effect.gen(function* () {
      const parentsByFactId = new Map<string, ReadonlyArray<string>>()
      const closure = yield* loadCausalClosure([{ factId }], parentsByFactId)
      const rows = yield* collectProjectionChunks([...closure], (ids) =>
        database.db
          .select({
            factId: outerFleetFacts.factId,
            contextIdentityId: outerFleetFacts.contextIdentityId,
            authorPrincipalId: outerFleetFacts.authorPrincipalId,
            authorComputerId: outerFleetFacts.authorComputerId,
            streamId: outerFleetFacts.streamId,
            streamSequence: outerFleetFacts.streamSequence,
          })
          .from(outerFleetFacts)
          .where(inArray(outerFleetFacts.factId, ids)),
      )
      if (rows.length !== closure.size)
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "The exact fleet fact closure contains a missing fact.",
            { factId },
          ),
        )
      const positions = new Map<string, FactPosition>()
      for (const row of rows)
        positions.set(row.factId, {
          stream: yield* streamNumberOf(row),
          sequence: row.streamSequence,
        })
      const heights = new Map<string, number>()
      const heightOf = (start: string) => {
        const pending = [start]
        while (pending.length > 0) {
          const next = pending[pending.length - 1]!
          if (heights.has(next)) {
            pending.pop()
            continue
          }
          const parents = parentsByFactId.get(next) ?? []
          const unknown = parents.filter((parent) => !heights.has(parent))
          if (unknown.length > 0) {
            pending.push(...unknown)
            continue
          }
          heights.set(
            next,
            parents.reduce(
              (height, parent) => Math.max(height, heights.get(parent) ?? 0),
              0,
            ) + 1,
          )
          pending.pop()
        }
        return heights.get(start) ?? 1
      }
      const at = positions.get(factId)
      if (at === undefined)
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "The exact fleet fact closure contains a missing fact.",
            { factId },
          ),
        )
      return {
        at,
        height: heightOf(factId),
        depth: 0,
        vector: mergeClosures([], positions.values()),
        owned: positions.size,
        lineage: null,
      } satisfies FactClosure
    })
  const factClosuresOf = (factIds: Iterable<string>) =>
    Effect.gen(function* () {
      const closures = new Map<string, FactClosure>()
      const stored = new Map<string, StoredFactClosure>()
      const requested = [...new Set(factIds)]
      let wanted = requested
      while (wanted.length > 0) {
        const unknown: Array<string> = []
        for (const factId of wanted) {
          if (closures.has(factId) || stored.has(factId)) continue
          const known = recallClosure(factId)
          if (known === undefined) unknown.push(factId)
          else closures.set(factId, known)
        }
        if (unknown.length === 0) break
        const rows = yield* collectProjectionChunks(unknown, (ids) =>
          database.db
            .select({
              factId: outerFleetFactFrontierMembers.factId,
              closure: outerFleetFactFrontierMembers.closure,
            })
            .from(outerFleetFactFrontierMembers)
            .where(inArray(outerFleetFactFrontierMembers.factId, ids)),
        )
        const bases: Array<string> = []
        for (const row of rows) {
          if (row.closure === null || stored.has(row.factId)) continue
          const closure = yield* readStoredFactClosure(row.closure).pipe(
            Effect.mapError((cause) =>
              failure(
                "identity_divergence",
                "A stored fleet fact closure is not an exact current contract.",
                { factId: row.factId, cause },
              ),
            ),
          )
          stored.set(row.factId, closure)
          if (closure.base !== null) bases.push(closure.base)
        }
        for (const factId of unknown)
          if (!stored.has(factId))
            closures.set(factId, yield* walkedFactClosure(factId))
        wanted = bases
      }
      const compose = (factId: string): FactClosure | undefined => {
        const known = closures.get(factId)
        if (known !== undefined) return known
        const top = stored.get(factId)
        if (top === undefined) return undefined
        const chain: [StoredFactClosure, ...Array<StoredFactClosure>] = [top]
        let base: FactClosure | null = null
        for (let at = top.base; at !== null; ) {
          const reached = closures.get(at)
          if (reached !== undefined) {
            base = reached
            break
          }
          const closure = stored.get(at)
          if (closure === undefined) return undefined
          chain.push(closure)
          at = closure.base
        }
        const composed = composedFactClosure(chain, base)
        closures.set(factId, composed)
        return composed
      }
      for (const factId of requested) {
        if (!stored.has(factId)) continue
        const composed = compose(factId)
        if (composed === undefined)
          return yield* Effect.fail(
            failure(
              "projection_missing",
              "A stored fleet fact closure names a base that is not held.",
              { factId },
            ),
          )
        yield* keepClosure(factId, composed)
      }
      return closures
    })
  const closureOfAdmission = (
    envelope: FleetFactEnvelope,
    columns: StreamColumns,
  ) =>
    Effect.gen(function* () {
      const parentIds = causalParentIds(envelope)
      const closures = yield* factClosuresOf(parentIds)
      const parents = new Map(
        parentIds.flatMap((factId) => {
          const closure = closures.get(factId)
          return closure === undefined ? [] : [[factId, closure] as const]
        }),
      )
      const admitted = admittedFactClosure(
        {
          stream: yield* streamNumberOf(columns),
          sequence: envelope.payload.stream.sequence,
        },
        parents,
      )
      yield* keepClosure(envelope.factId, admitted.closure)
      return admitted.stored
    })

  const loadNamedCausalClosure = (input: {
    readonly members: ReadonlyArray<string>
    readonly named: ReadonlyMap<string, number>
    readonly unnamedStreams: "needed" | "unheld"
    readonly heldThrough?: FleetOwnerHeldThrough
    readonly keep: (position: {
      readonly recordFamily: string
      readonly scopeKind: string
      readonly scopeIdentityId: string
    }) => boolean
  }) =>
    Effect.gen(function* () {
      const closure = new Set<string>()
      const unnamed = new Set<string>()
      const needs = new Map<string, FleetHeldStream>()
      const parentsOf = new Map<string, ReadonlyArray<string>>()
      const seen = new Set<string>()
      let pending = [...new Set(input.members)]
      while (pending.length > 0) {
        for (const factId of pending) seen.add(factId)
        const positions = new Map(
          (yield* collectProjectionChunks(pending, (ids) =>
            database.db
              .select({
                factId: outerFleetFacts.factId,
                authorComputerId: outerFleetFacts.authorComputerId,
                streamId: outerFleetFacts.streamId,
                streamSequence: outerFleetFacts.streamSequence,
                recordFamily: outerFleetFacts.recordFamily,
                scopeKind: outerFleetFacts.scopeKind,
                scopeIdentityId: outerFleetFacts.scopeIdentityId,
                admission: sql<number>`${outerFleetFacts}.rowid`,
              })
              .from(outerFleetFacts)
              .where(inArray(outerFleetFacts.factId, ids)),
          )).map((position) => [position.factId, position] as const),
        )
        const unheld: Array<string> = []
        const through = input.heldThrough
        for (const factId of pending) {
          const position = positions.get(factId)
          if (position !== undefined) {
            if (!input.keep(position)) continue
            const key = fleetHeldStreamKey(position)
            const held = input.named.get(key)
            if (
              held === undefined &&
              through !== undefined &&
              (position.admission <= through.position ||
                position.authorComputerId === through.asker)
            )
              continue
            if (held === undefined && input.unnamedStreams === "needed") {
              unnamed.add(factId)
              needs.set(key, {
                authorComputerId: position.authorComputerId,
                streamId: position.streamId,
                sequence: Math.max(
                  needs.get(key)?.sequence ?? 0,
                  position.streamSequence,
                ),
              })
              continue
            }
            if ((held ?? 0) >= position.streamSequence) continue
          }
          closure.add(factId)
          unheld.push(factId)
        }
        const parents = yield* loadParentEdges(unheld)
        for (const factId of unheld)
          parentsOf.set(factId, parents.get(factId) ?? [])
        pending = [
          ...new Set(
            [...parents.values()].flat().filter((id) => !seen.has(id)),
          ),
        ]
      }
      return {
        closure,
        unnamed,
        parentsOf,
        needs: [...needs.values()].toSorted((left, right) =>
          fleetHeldStreamKey(left) < fleetHeldStreamKey(right) ? -1 : 1,
        ),
      }
    })

  type TerminalCandidate = {
    readonly row: typeof outerFleetFactFrontiers.$inferSelect
    readonly frontier: FleetFactFrontier
    readonly members: ReadonlyArray<{ readonly factId: string }>
    readonly positions: ReadonlyArray<FactPosition>
    readonly vector: ClosureVector
    readonly size: number
    readonly objectClosure: ReadonlySet<string>
  }

  const resolveTerminalFrontier = (
    rows: ReadonlyArray<typeof outerFleetFactFrontiers.$inferSelect>,
    requiredObjectFacts?: ReadonlySet<string>,
    excludedFacts?: ReadonlySet<string>,
  ) =>
    Effect.gen(function* () {
      if (
        new Set(rows.map(({ lawFrontierDigest }) => lawFrontierDigest)).size > 1
      ) {
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "Terminal-frontier selection cannot cross law revisions.",
          ),
        )
      }
      const members = yield* collectProjectionChunks(
        rows.map((row) => row.frontierId),
        (ids) =>
          collectProjectionPages(
            (
              after:
                | typeof outerFleetFactFrontierMembers.$inferSelect
                | undefined,
            ) =>
              database.db
                .select()
                .from(outerFleetFactFrontierMembers)
                .where(
                  and(
                    inArray(outerFleetFactFrontierMembers.frontierId, ids),
                    after === undefined
                      ? undefined
                      : or(
                          gt(
                            outerFleetFactFrontierMembers.frontierId,
                            after.frontierId,
                          ),
                          and(
                            eq(
                              outerFleetFactFrontierMembers.frontierId,
                              after.frontierId,
                            ),
                            gt(
                              outerFleetFactFrontierMembers.factId,
                              after.factId,
                            ),
                          ),
                        ),
                  ),
                )
                .orderBy(
                  asc(outerFleetFactFrontierMembers.frontierId),
                  asc(outerFleetFactFrontierMembers.factId),
                )
                .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
            (row) => `${row.frontierId}:${row.factId}`,
          ),
      )
      const membersByFrontierId = new Map<
        string,
        Array<{ readonly factId: string }>
      >()
      for (const member of members) {
        const group = membersByFrontierId.get(member.frontierId) ?? []
        group.push(member)
        membersByFrontierId.set(member.frontierId, group)
      }
      const closures = yield* factClosuresOf([
        ...members.map(({ factId }) => factId),
        ...(requiredObjectFacts ?? []),
        ...(excludedFacts ?? []),
      ])
      const closureOf = (factId: string) => {
        const closure = closures.get(factId)
        return closure === undefined
          ? Effect.fail(
              failure(
                "projection_missing",
                "The exact fleet fact closure contains a missing fact.",
                { factId },
              ),
            )
          : Effect.succeed(closure)
      }
      const strictAncestors = new Set<string>()
      if (
        requiredObjectFacts === undefined &&
        excludedFacts === undefined &&
        new Set(rows.map(({ contextIdentityId }) => contextIdentityId)).size ===
          1
      ) {
        const distinct = new Map<string, FactClosure>()
        for (const { factId } of members)
          distinct.set(factId, yield* closureOf(factId))
        const highest = new Map<
          number,
          {
            first: { readonly factId: string; readonly sequence: number }
            second: number
          }
        >()
        for (const [factId, closure] of distinct)
          for (const [stream, sequence] of closure.vector) {
            const known = highest.get(stream)
            if (known === undefined)
              highest.set(stream, {
                first: { factId, sequence },
                second: 0,
              })
            else if (sequence > known.first.sequence)
              highest.set(stream, {
                first: { factId, sequence },
                second: known.first.sequence,
              })
            else if (sequence > known.second) known.second = sequence
          }
        for (const [factId, closure] of distinct) {
          const known = highest.get(closure.at.stream)
          if (known === undefined) continue
          const heldElsewhere =
            known.first.factId === factId ? known.second : known.first.sequence
          if (heldElsewhere >= closure.at.sequence) strictAncestors.add(factId)
        }
      }
      const required = new Map<string, FactPosition>()
      for (const factId of requiredObjectFacts ?? [])
        required.set(factId, (yield* closureOf(factId)).at)
      const excluded: Array<FactPosition> = []
      for (const factId of excludedFacts ?? [])
        excluded.push((yield* closureOf(factId)).at)
      const closureWithin = (
        candidate: TerminalCandidate,
        successor: TerminalCandidate,
      ) =>
        candidate.positions.every((position) =>
          closureHolds(successor.vector, position),
        )
      const strictlyPrecedes = (
        candidate: TerminalCandidate,
        successor: TerminalCandidate,
      ) => {
        if (successor.row.contextIdentityId !== candidate.row.contextIdentityId)
          return false
        if (
          candidate.size < successor.size &&
          closureWithin(candidate, successor)
        )
          return true
        if (requiredObjectFacts === undefined) {
          if (!closureWithin(candidate, successor)) return false
          return candidate.size < successor.size
        }
        if (
          ![...candidate.objectClosure].every((factId) =>
            successor.objectClosure.has(factId),
          )
        )
          return false
        if (candidate.objectClosure.size < successor.objectClosure.size)
          return true
        if (
          candidate.frontier.entitlementFrontierDigest !==
          successor.frontier.entitlementFrontierDigest
        )
          return false
        if (
          candidate.size === successor.size &&
          closureWithin(candidate, successor) &&
          (candidate.frontier.admittedSetDigest !==
            successor.frontier.admittedSetDigest ||
            canonicalJson(candidate.frontier.streams) !==
              canonicalJson(successor.frontier.streams))
        )
          return false
        if (candidate.size !== successor.size)
          return successor.size > candidate.size
        if (candidate.frontier.observedAt !== successor.frontier.observedAt)
          return successor.frontier.observedAt < candidate.frontier.observedAt
        return successor.frontier.frontierId < candidate.frontier.frontierId
      }
      let terminals: Array<TerminalCandidate> = []
      for (const row of rows) {
        const rowMembers = membersByFrontierId.get(row.frontierId) ?? []
        const only = rowMembers.length === 1 ? rowMembers[0] : undefined
        if (only !== undefined && strictAncestors.has(only.factId)) continue
        const memberClosures: Array<FactClosure> = []
        for (const { factId } of rowMembers)
          memberClosures.push(yield* closureOf(factId))
        const vector = mergeClosures(
          memberClosures.map((closure) => closure.vector),
        )
        const frontier = yield* decodeTrustFrontier(row)
        if (excluded.some((position) => closureHolds(vector, position)))
          continue
        const objectClosure = new Set(
          [...required].flatMap(([factId, position]) =>
            closureHolds(vector, position) ? [factId] : [],
          ),
        )
        if (requiredObjectFacts !== undefined && objectClosure.size === 0)
          continue
        const candidate: TerminalCandidate = {
          row,
          frontier,
          members: rowMembers,
          positions: memberClosures.map((closure) => closure.at),
          vector,
          size: closureSize(vector),
          objectClosure,
        }
        if (
          terminals.some((successor) => strictlyPrecedes(candidate, successor))
        )
          continue
        terminals = terminals.filter(
          (prior) => !strictlyPrecedes(prior, candidate),
        )
        terminals.push(candidate)
      }
      if (terminals.length !== 1) {
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "Multiple incomparable admitted fleet fact frontiers match the exact law frontier digest.",
          ),
        )
      }
      const terminal = terminals[0]
      return terminal === undefined
        ? yield* Effect.fail(
            failure(
              "projection_missing",
              "No admitted fleet fact frontier matches the exact law frontier digest.",
            ),
          )
        : terminal
    })

  const terminalWithClosure = (terminal: TerminalCandidate) =>
    loadCausalClosure(terminal.members, new Map()).pipe(
      Effect.map((closure) => ({ ...terminal, closure })),
    )

  const projectionInputsForClosure = (
    closure: ReadonlySet<string>,
    outsideHeld = false,
  ) =>
    Effect.gen(function* () {
      const factIds = [...closure]
      if (factIds.length === 0) return []
      const rows = yield* collectProjectionChunks(factIds, (ids) =>
        database.db
          .select()
          .from(outerFleetFacts)
          .where(inArray(outerFleetFacts.factId, ids)),
      )
      const inputs = yield* Effect.forEach(rows, (row) =>
        decodeValidatedEnvelope(row).pipe(
          Effect.map((envelope) => ({
            factId: row.factId,
            recordFamily: envelope.payload.recordFamily,
            recordSchemaVersion: envelope.payload.recordSchemaVersion,
            recordRef: envelope.payload.recordRef,
            envelope,
          })),
        ),
      )
      yield* assertAllUnquarantined(inputs.map(({ envelope }) => envelope))
      if (inputs.length !== closure.size) {
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "The exact frontier causal closure contains a missing fact.",
          ),
        )
      }
      const order = new Map(inputs.map((entry, index) => [entry.factId, index]))
      const waiting = new Map<string, number>()
      const blocked = new Set<string>()
      const dependents = new Map<string, Array<FleetFactProjectionInput>>()
      for (const entry of inputs) {
        const previous = entry.envelope.payload.stream.previousFact
        const dependencies = new Set([
          ...entry.envelope.payload.causalParents.map(({ factId }) => factId),
          ...(previous === null ? [] : [previous.factId]),
        ])
        let count = 0
        for (const factId of dependencies) {
          if (order.has(factId)) {
            count += 1
            const group = dependents.get(factId) ?? []
            group.push(entry)
            dependents.set(factId, group)
          } else if (!outsideHeld) blocked.add(entry.factId)
        }
        waiting.set(entry.factId, count)
      }
      const ordered: Array<FleetFactProjectionInput> = []
      const compareReady = (
        left: FleetFactProjectionInput,
        right: FleetFactProjectionInput,
      ) =>
        left.envelope.payload.stream.streamId.localeCompare(
          right.envelope.payload.stream.streamId,
        ) ||
        left.envelope.payload.stream.sequence -
          right.envelope.payload.stream.sequence ||
        (order.get(left.factId) ?? 0) - (order.get(right.factId) ?? 0)
      let ready = inputs.filter(
        (entry) =>
          waiting.get(entry.factId) === 0 && !blocked.has(entry.factId),
      )
      while (ordered.length < inputs.length) {
        const readyPositions = new Set<string>()
        for (const entry of ready) {
          const author = entry.envelope.payload.author
          const position = canonicalJson([
            fleetOwnerRefId(author.owner),
            author.principalId,
            author.computer.computerId,
            entry.envelope.payload.stream.streamId,
            entry.envelope.payload.stream.sequence,
          ])
          if (readyPositions.has(position)) {
            return yield* Effect.fail(
              failure(
                "projection_ambiguous",
                "Multiple causally ready facts claim the same stream position.",
              ),
            )
          }
          readyPositions.add(position)
        }
        if (ready.length === 0) {
          return yield* Effect.fail(
            failure(
              "projection_ambiguous",
              "The exact fleet fact closure is cyclic or causally incomparable.",
            ),
          )
        }
        const next: Array<FleetFactProjectionInput> = []
        for (const entry of ready.toSorted(compareReady)) {
          ordered.push(entry)
          for (const dependent of dependents.get(entry.factId) ?? []) {
            const count = (waiting.get(dependent.factId) ?? 0) - 1
            waiting.set(dependent.factId, count)
            if (count === 0 && !blocked.has(dependent.factId))
              next.push(dependent)
          }
        }
        ready = next
      }
      return ordered
    })

  const resolveFrontier: FleetFactRepositoryApi["resolveFrontier"] = (input) =>
    projectionBoundary(
      Effect.gen(function* () {
        const remembered = yield* terminalViews.recall(input.frontierId)
        if (Option.isSome(remembered)) return remembered.value
        const row = yield* database.db
          .select()
          .from(outerFleetFactFrontiers)
          .where(eq(outerFleetFactFrontiers.frontierId, input.frontierId))
          .limit(1)
          .get()
        if (row === undefined) {
          return yield* Effect.fail(
            failure(
              "projection_missing",
              "The exact fleet fact frontier is not admitted.",
            ),
          )
        }
        const frontier = yield* decodeStoredFrontier(row)
        const closure = yield* loadFrontierCausalClosure(input.frontierId)
        const facts = yield* projectionInputsForClosure(closure)
        return { frontier, facts, gaps: frontier.gaps }
      }),
    )

  const frontierHeadsHeld: FleetFactRepositoryApi["frontierHeadsHeld"] = (
    input,
  ) =>
    repositoryBoundary(
      Effect.gen(function* () {
        const row = yield* database.db
          .select()
          .from(outerFleetFactFrontiers)
          .where(eq(outerFleetFactFrontiers.frontierId, input.frontierId))
          .limit(1)
          .get()
        if (row === undefined)
          return yield* Effect.fail(
            failure(
              "projection_missing",
              "The exact fleet fact frontier is not admitted.",
            ),
          )
        const frontier = yield* decodeStoredFrontier(row)
        if (frontier.gaps.length !== 0) return false
        const heads = frontier.streams.flatMap((stream) =>
          stream.contiguousFact === null
            ? []
            : [{ stream, fact: stream.contiguousFact }],
        )
        const held = new Map(
          (yield* collectProjectionChunks(
            heads.map(({ fact }) => fact.factId),
            (ids) =>
              database.db
                .select({
                  factId: outerFleetFacts.factId,
                  payloadDigest: outerFleetFacts.payloadDigest,
                  streamId: outerFleetFacts.streamId,
                  streamSequence: outerFleetFacts.streamSequence,
                })
                .from(outerFleetFacts)
                .where(inArray(outerFleetFacts.factId, ids)),
          )).map((position) => [position.factId, position] as const),
        )
        return heads.every(({ stream, fact }) => {
          const position = held.get(fact.factId)
          return (
            position !== undefined &&
            position.payloadDigest === fact.payloadDigest &&
            position.streamId === stream.streamId &&
            position.streamSequence === stream.contiguousSequence
          )
        })
      }),
    )

  const readAuthorStreamHead: FleetFactRepositoryApi["readAuthorStreamHead"] = (
    input,
  ) =>
    projectionBoundary(
      Effect.gen(function* () {
        const quarantine = yield* streamQuarantine(
          input.author,
          input.streamId,
          input.reads,
        )
        const row = yield* database.db
          .select()
          .from(outerFleetFacts)
          .where(
            and(
              eq(outerFleetFacts.scopeKind, input.scope.kind),
              eq(
                outerFleetFacts.scopeIdentityId,
                scopeColumns(input.scope).scopeIdentityId,
              ),
              eq(
                outerFleetFacts.contextIdentityId,
                input.author.owner.kind === "context_identity"
                  ? input.author.owner.contextIdentityId
                  : input.author.owner.collectiveContextId,
              ),
              eq(outerFleetFacts.authorPrincipalId, input.author.principalId),
              eq(
                outerFleetFacts.authorComputerId,
                input.author.computer.computerId,
              ),
              eq(outerFleetFacts.streamId, input.streamId),
              quarantine === undefined
                ? undefined
                : lte(
                    outerFleetFacts.streamSequence,
                    quarantine.fromSequence - 1,
                  ),
            ),
          )
          .orderBy(desc(outerFleetFacts.streamSequence))
          .limit(1)
          .get()
        if (row === undefined) return null
        input.reads?.admittedAt.set(row.factId, row.admittedAt)
        return yield* decodeStoredEnvelope(row, input.reads)
      }),
    )

  const originalAuthorFrontierRows = (
    envelopes: ReadonlyArray<FleetFactEnvelope>,
  ) =>
    memberFrontierRows(
      envelopes.map((envelope) => envelope.factId),
      envelopes.map(authorComputerId),
    )

  const memberFrontierRows = (
    factIds: ReadonlyArray<string>,
    sourceComputerIds: ReadonlyArray<string>,
  ) =>
    Effect.gen(function* () {
      const rows = yield* collectProjectionChunks(distinct(factIds), (ids) =>
        database.db
          .select({
            factId: outerFleetFactFrontierMembers.factId,
            frontier: outerFleetFactFrontiers,
          })
          .from(outerFleetFactFrontierMembers)
          .innerJoin(
            outerFleetFactFrontiers,
            eq(
              outerFleetFactFrontierMembers.frontierId,
              outerFleetFactFrontiers.frontierId,
            ),
          )
          .where(
            and(
              inArray(outerFleetFactFrontierMembers.factId, ids),
              notInArray(
                outerFleetFactFrontiers.frontierId,
                database.db
                  .select({
                    frontierId: outerFleetMergedFrontiers.frontierId,
                  })
                  .from(outerFleetMergedFrontiers),
              ),
              inArray(
                outerFleetFactFrontiers.sourceComputerId,
                distinct(sourceComputerIds),
              ),
            ),
          ),
      )
      const byFact = new Map<
        string,
        Array<typeof outerFleetFactFrontiers.$inferSelect>
      >()
      for (const row of rows)
        byFact.set(row.factId, [
          ...(byFact.get(row.factId) ?? []),
          row.frontier,
        ])
      return byFact
    })

  const originalAuthorFrontierOf = (
    envelope: FleetFactEnvelope,
    rows: ReadonlyMap<
      string,
      ReadonlyArray<typeof outerFleetFactFrontiers.$inferSelect>
    >,
  ) =>
    Effect.gen(function* () {
      const candidates = (rows.get(envelope.factId) ?? []).filter(
        (row) =>
          row.sourceComputerId === authorComputerId(envelope) &&
          row.scopeKind === envelope.payload.scope.kind &&
          row.scopeIdentityId ===
            scopeColumns(envelope.payload.scope).scopeIdentityId,
      )
      const only = candidates.length === 1 ? candidates[0] : undefined
      if (only === undefined)
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "Transfer requires one exact retained original author frontier; an inferred or current frontier cannot replace it.",
          ),
        )
      const frontier = yield* decodeStoredFrontier(only)
      const stream = frontier.streams.find(
        (entry) => entry.streamId === envelope.payload.stream.streamId,
      )
      if (
        stream?.contiguousSequence !== envelope.payload.stream.sequence ||
        stream.contiguousFact?.factId !== envelope.factId ||
        stream.contiguousFact.payloadDigest !== envelope.payloadDigest
      )
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "The retained admission frontier does not bind the exact author position and payload.",
          ),
        )
      return frontier
    })

  const readOriginalAuthorFrontier = (envelope: FleetFactEnvelope) =>
    originalAuthorFrontierRows([envelope]).pipe(
      Effect.flatMap((rows) => originalAuthorFrontierOf(envelope, rows)),
    )

  const listAuthoredSeatedObjects: FleetFactRepositoryApi["listAuthoredSeatedObjects"] =
    (input) =>
      projectionBoundary(
        Effect.gen(function* () {
          const authored = and(
            eq(
              outerFleetFacts.contextIdentityId,
              input.owner.kind === "context_identity"
                ? input.owner.contextIdentityId
                : input.owner.collectiveContextId,
            ),
            eq(outerFleetFacts.recordFamily, "seat"),
            eq(outerFleetFacts.scopeKind, "space"),
            eq(
              outerFleetFacts.authorComputerId,
              input.authorComputer.computerId,
            ),
          )
          const heads = yield* database.db
            .select({ factId: min(outerFleetFacts.factId) })
            .from(outerFleetFacts)
            .where(authored)
            .groupBy(outerFleetFacts.scopeIdentityId, outerFleetFacts.recordRef)
          const listed: Array<{
            readonly family: "folder"
            readonly spaceId: string
            readonly objectId: string
          }> = []
          for (const { factId } of heads) {
            if (factId === null) continue
            const row = yield* database.db
              .select()
              .from(outerFleetFacts)
              .where(eq(outerFleetFacts.factId, factId))
              .get()
            if (row === undefined) continue
            const payload = (yield* decodeValidatedEnvelope(row)).payload
            if (payload.payload.kind !== "inline") continue
            const { object } = yield* Schema.decodeUnknownEffect(
              SeatedObjectOfRecord,
            )(payload.payload.value)
            if (object.family === "folder")
              listed.push({
                family: object.family,
                spaceId: row.scopeIdentityId,
                objectId: object.objectId,
              })
          }
          return listed
        }),
      )
  const listCertifiedOwners: FleetFactRepositoryApi["listCertifiedOwners"] = (
    input,
  ) =>
    repositoryBoundary(
      keptCertifiedOwners(database).read(
        input.computer.computerId,
        "",
        database.db
          .selectDistinct({
            ownerId:
              outerFleetCertifiedComputerAuthorProjections.contextIdentityId,
          })
          .from(outerFleetCertifiedComputerAuthorProjections)
          .where(
            eq(
              outerFleetCertifiedComputerAuthorProjections.computerId,
              input.computer.computerId,
            ),
          )
          .pipe(Effect.map((rows) => rows.map(({ ownerId }) => ownerId))),
      ),
    )
  const listAuthorStreams: FleetFactRepositoryApi["listAuthorStreams"] = (
    input,
  ) =>
    projectionBoundary(
      Effect.gen(function* () {
        const scope = scopeColumns(input.scope)
        const limit = Math.max(1, Math.min(input.limit, 64))
        const rows = yield* database.db
          .select({ streamId: outerFleetFactAuthorSequences.streamId })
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
                input.author.owner.kind === "context_identity"
                  ? input.author.owner.contextIdentityId
                  : input.author.owner.collectiveContextId,
              ),
              eq(
                outerFleetFactAuthorSequences.authorPrincipalId,
                input.author.principalId,
              ),
              eq(
                outerFleetFactAuthorSequences.authorComputerId,
                input.author.computer.computerId,
              ),
              eq(outerFleetFacts.scopeKind, scope.scopeKind),
              eq(outerFleetFacts.scopeIdentityId, scope.scopeIdentityId),
              eq(outerFleetFacts.recordFamily, input.recordFamily),
              inArray(outerFleetFacts.recordSchemaVersion, [
                ...input.recordSchemaVersions,
              ]),
              input.recordRefs === undefined
                ? undefined
                : inArray(outerFleetFacts.recordRef, [...input.recordRefs]),
              input.afterStreamId === null
                ? undefined
                : gt(
                    outerFleetFactAuthorSequences.streamId,
                    input.afterStreamId,
                  ),
            ),
          )
          .orderBy(asc(outerFleetFactAuthorSequences.streamId))
          .limit(limit + 1)
        const page = rows.slice(0, limit)
        const streamIds = page.map(({ streamId }) => streamId)
        const authorColumns = and(
          eq(
            outerFleetFacts.contextIdentityId,
            fleetOwnerRefId(input.author.owner),
          ),
          eq(outerFleetFacts.authorPrincipalId, input.author.principalId),
          eq(
            outerFleetFacts.authorComputerId,
            input.author.computer.computerId,
          ),
        )
        const quarantined = new Set(
          streamIds.length === 0
            ? []
            : (yield* database.db
                .selectDistinct({
                  streamId: outerFleetFactEquivocations.streamId,
                })
                .from(outerFleetFactEquivocations)
                .where(
                  and(
                    eq(
                      outerFleetFactEquivocations.contextIdentityId,
                      fleetOwnerRefId(input.author.owner),
                    ),
                    eq(
                      outerFleetFactEquivocations.authorPrincipalId,
                      input.author.principalId,
                    ),
                    eq(
                      outerFleetFactEquivocations.authorComputerId,
                      input.author.computer.computerId,
                    ),
                    inArray(outerFleetFactEquivocations.streamId, streamIds),
                  ),
                )).map((row) => row.streamId),
        )
        const clear = streamIds.filter((streamId) => !quarantined.has(streamId))
        const latest = new Map(
          (clear.length === 0
            ? []
            : yield* database.db
                .select({
                  streamId: outerFleetFacts.streamId,
                  sequence: max(outerFleetFacts.streamSequence),
                  factId: outerFleetFacts.factId,
                  recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
                })
                .from(outerFleetFacts)
                .where(
                  and(
                    eq(outerFleetFacts.scopeKind, input.scope.kind),
                    eq(outerFleetFacts.scopeIdentityId, scope.scopeIdentityId),
                    authorColumns,
                    inArray(outerFleetFacts.streamId, clear),
                  ),
                )
                .groupBy(outerFleetFacts.streamId)
          ).map((row) => [row.streamId, row] as const),
        )
        const heads = yield* Effect.forEach(page, ({ streamId }) => {
          const head = latest.get(streamId)
          if (head !== undefined)
            return Effect.succeed(
              head.sequence === null
                ? null
                : {
                    streamId,
                    contiguousSequence: head.sequence,
                    contiguousFactId: head.factId,
                    recordSchemaVersion: head.recordSchemaVersion,
                  },
            )
          if (!quarantined.has(streamId)) return Effect.succeed(null)
          return readAuthorStreamHead({
            scope: input.scope,
            author: input.author,
            streamId,
          }).pipe(
            Effect.map((stored) =>
              stored === null
                ? null
                : {
                    streamId,
                    contiguousSequence: stored.payload.stream.sequence,
                    contiguousFactId: stored.factId,
                    recordSchemaVersion: stored.payload.recordSchemaVersion,
                  },
            ),
          )
        })
        return {
          streams: heads.filter((head) => head !== null),
          nextAfterStreamId:
            rows.length > limit ? (page.at(-1)?.streamId ?? null) : null,
        }
      }),
    )

  const readAuthorStreamFrontier: FleetFactRepositoryApi["readAuthorStreamFrontier"] =
    (input) =>
      projectionBoundary(
        Effect.gen(function* () {
          const head = yield* readAuthorStreamHead(input)
          return head === null ? null : yield* readOriginalAuthorFrontier(head)
        }),
      )

  const readAuthorRange: FleetFactRepositoryApi["readAuthorRange"] = (input) =>
    projectionBoundary(
      Effect.gen(function* () {
        if (
          !Number.isSafeInteger(input.afterSequence) ||
          input.afterSequence < 0 ||
          !Number.isSafeInteger(input.throughSequence) ||
          input.throughSequence <= input.afterSequence ||
          !Number.isSafeInteger(input.maximumFacts) ||
          input.maximumFacts < 1 ||
          input.maximumFacts > FLEET_FACT_SYNC_MAX_BATCH_FACTS ||
          !Number.isSafeInteger(input.maximumBytes) ||
          input.maximumBytes < 1 ||
          input.maximumBytes > FLEET_FACT_SYNC_MAX_BATCH_BYTES
        )
          return yield* Effect.fail(
            failure(
              "admission_refused",
              "A fact range requires bounded integer positions, fact count and canonical byte budget.",
            ),
          )
        const row = yield* database.db
          .select()
          .from(outerFleetFactFrontiers)
          .where(
            eq(outerFleetFactFrontiers.frontierId, input.throughFrontierId),
          )
          .get()
        if (row === undefined)
          return yield* Effect.fail(
            failure(
              "projection_missing",
              "The exact requested transfer frontier is not admitted.",
            ),
          )
        const frontier = yield* decodeStoredFrontier(row)
        const stream = frontier.streams.find(
          (entry) => entry.streamId === input.streamId,
        )
        if (
          !scopeMatches(frontier.scope, input.scope) ||
          stream === undefined ||
          stream.contiguousFact === null ||
          stream.contiguousSequence < input.throughSequence
        )
          return yield* Effect.fail(
            failure(
              "projection_missing",
              "The exact frontier does not cover the requested contiguous author range.",
            ),
          )
        const authorOwnerId =
          input.author.owner.kind === "context_identity"
            ? input.author.owner.contextIdentityId
            : input.author.owner.collectiveContextId
        const authorPredicate = and(
          eq(outerFleetFacts.scopeKind, input.scope.kind),
          eq(
            outerFleetFacts.scopeIdentityId,
            scopeColumns(input.scope).scopeIdentityId,
          ),
          eq(outerFleetFacts.contextIdentityId, authorOwnerId),
          eq(outerFleetFacts.authorPrincipalId, input.author.principalId),
          eq(
            outerFleetFacts.authorComputerId,
            input.author.computer.computerId,
          ),
          eq(outerFleetFacts.streamId, input.streamId),
        )
        const head = yield* database.db
          .select()
          .from(outerFleetFacts)
          .where(
            and(
              authorPredicate,
              eq(outerFleetFacts.factId, stream.contiguousFact.factId),
              eq(outerFleetFacts.streamSequence, stream.contiguousSequence),
            ),
          )
          .get()
        if (head === undefined)
          return yield* Effect.fail(
            failure(
              "identity_divergence",
              "The frontier head does not belong to the exact requested author and stream.",
            ),
          )
        yield* decodeStoredEnvelope(head)
        const rows = yield* database.db
          .select()
          .from(outerFleetFacts)
          .where(
            and(
              authorPredicate,
              gt(outerFleetFacts.streamSequence, input.afterSequence),
              lte(outerFleetFacts.streamSequence, input.throughSequence),
            ),
          )
          .orderBy(asc(outerFleetFacts.streamSequence))
          .limit(input.maximumFacts + 1)
        const originals = yield* memberFrontierRows(
          rows.slice(0, input.maximumFacts).map((factRow) => factRow.factId),
          [input.author.computer.computerId],
        )
        const facts: Array<FleetFactEnvelope> = []
        const frontiers: Array<FleetFactFrontier> = []
        let canonicalBytes = 2
        let position = input.afterSequence
        for (const factRow of rows) {
          if (facts.length === input.maximumFacts) break
          if (factRow.streamSequence !== position + 1)
            return yield* Effect.fail(
              failure(
                "causal_gap",
                "The admitted contiguous transfer prefix is missing a retained predecessor.",
              ),
            )
          const envelope = yield* decodeStoredEnvelope(factRow)
          if (
            envelope.payload.recordFamily !== input.recordFamily ||
            (envelope.payload.recordSchemaVersion !==
              input.recordSchemaVersion &&
              !(input.additionalRecordSchemaVersions ?? []).includes(
                envelope.payload.recordSchemaVersion,
              ))
          )
            return yield* Effect.fail(
              failure(
                "admission_refused",
                "A transfer cannot conceal an unentitled family inside the requested author stream.",
              ),
            )
          const originalFrontier = yield* originalAuthorFrontierOf(
            envelope,
            authorComputerId(envelope) === input.author.computer.computerId
              ? originals
              : yield* originalAuthorFrontierRows([envelope]),
          )
          const bytes = yield* canonicalFleetFactJsonBytes({
            envelope,
            frontier: originalFrontier,
          }).pipe(
            Effect.mapError((cause) =>
              failure(
                "identity_divergence",
                "The retained transfer fact is not canonical JSON.",
                { cause },
              ),
            ),
          )
          const additionalBytes =
            bytes.byteLength + (facts.length === 0 ? 0 : 1)
          if (canonicalBytes + additionalBytes > input.maximumBytes) {
            if (facts.length === 0 && input.allowEmpty !== true)
              return yield* Effect.fail(
                failure(
                  "admission_refused",
                  "The transfer byte budget cannot contain the next exact fact; no cursor was advanced.",
                ),
              )
            break
          }
          facts.push(envelope)
          frontiers.push(originalFrontier)
          canonicalBytes += additionalBytes
          position = envelope.payload.stream.sequence
        }
        if (
          position < input.throughSequence &&
          rows.length < input.maximumFacts + 1 &&
          facts.length === rows.length
        )
          return yield* Effect.fail(
            failure(
              "causal_gap",
              "The admitted transfer frontier claims an unavailable contiguous suffix.",
            ),
          )
        return {
          facts,
          canonicalBytes,
          frontiers,
          nextAfterSequence: position < input.throughSequence ? position : null,
        }
      }),
    )

  const objectLawFrontierOf = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCurrentObjectProjection"]
    >[0],
  ) => {
    const scopeIdentityId = scopeColumns(input.scope).scopeIdentityId
    return input.lawFrontierDigest === undefined
      ? database.db
          .selectDistinct({
            lawFrontierDigest: outerFleetFacts.lawFrontierDigest,
          })
          .from(outerFleetFacts)
          .where(
            and(
              eq(outerFleetFacts.scopeKind, input.scope.kind),
              eq(outerFleetFacts.scopeIdentityId, scopeIdentityId),
              eq(outerFleetFacts.recordFamily, input.recordFamily),
              eq(outerFleetFacts.recordRef, input.recordRef),
            ),
          )
          .pipe(
            Effect.flatMap((rows) => {
              if (rows.length === 0) {
                return Effect.fail(
                  failure(
                    "projection_missing",
                    "No admitted fleet fact identifies the exact object and scope.",
                  ),
                )
              }
              if (rows.length !== 1) {
                const ambiguous = failure(
                  "projection_ambiguous",
                  "The exact object and scope span multiple law revisions.",
                )
                return input.recordFamily === "seat"
                  ? standingSeatBirthLaw(database, {
                      scopeKind: input.scope.kind,
                      scopeIdentityId,
                      recordRef: input.recordRef,
                    }).pipe(
                      Effect.flatMap(
                        Option.match({
                          onNone: () => Effect.fail(ambiguous),
                          onSome: (digest) => Effect.succeed(digest),
                        }),
                      ),
                    )
                  : Effect.fail(ambiguous)
              }
              const row = rows[0]
              return row === undefined
                ? Effect.fail(
                    failure(
                      "projection_missing",
                      "No admitted fleet fact identifies the exact object and scope.",
                    ),
                  )
                : Effect.succeed(row.lawFrontierDigest)
            }),
          )
      : Effect.succeed(input.lawFrontierDigest)
  }

  const seatReadFrom = (input: {
    readonly scope: FleetFactScope
    readonly recordFamily: FleetFactRecordFamily
    readonly recordRef: string
  }) =>
    Effect.gen(function* () {
      if (input.recordFamily !== "seat") return undefined
      const scopeIdentityId = scopeColumns(input.scope).scopeIdentityId
      const object = and(
        eq(outerFleetFacts.scopeKind, input.scope.kind),
        eq(outerFleetFacts.scopeIdentityId, scopeIdentityId),
        eq(outerFleetFacts.recordFamily, "seat"),
        eq(outerFleetFacts.recordRef, input.recordRef),
      )
      const newest = yield* database.db
        .select({
          position: sql<number>`${outerFleetFacts}.rowid`,
          previous: sql<
            string | null
          >`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.previousCheckpoint.factId')`,
        })
        .from(outerFleetFacts)
        .where(
          and(
            object,
            eq(
              outerFleetFacts.recordSchemaVersion,
              FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
            ),
          ),
        )
        .orderBy(
          desc(
            sql`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.sequence')`,
          ),
          asc(outerFleetFacts.factId),
        )
        .limit(1)
        .get()
      if (newest === undefined || newest.previous === null) return undefined
      const start = yield* database.db
        .select({ position: sql<number>`${outerFleetFacts}.rowid` })
        .from(outerFleetFacts)
        .where(and(object, eq(outerFleetFacts.factId, newest.previous)))
        .get()
      const from = start?.position ?? newest.position
      return or(
        gte(sql<number>`${outerFleetFacts}.rowid`, from),
        eq(
          outerFleetFacts.recordSchemaVersion,
          FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
        ),
      )
    })

  const computeObjectProjection = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCurrentObjectProjection"]
    >[0],
  ) =>
    Effect.gen(function* () {
      const scopeIdentityId = scopeColumns(input.scope).scopeIdentityId
      const lawFrontierDigest = yield* objectLawFrontierOf(input)
      const frontierRows = yield* loadFrontierRows(
        and(
          eq(outerFleetFactFrontiers.scopeKind, input.scope.kind),
          eq(outerFleetFactFrontiers.scopeIdentityId, scopeIdentityId),
          eq(outerFleetFactFrontiers.lawFrontierDigest, lawFrontierDigest),
        ),
      )
      if (frontierRows.length === 0) {
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "No admitted fleet fact frontier matches the exact object scope and law revision.",
          ),
        )
      }
      const readFrom = yield* seatReadFrom(input)
      const objectRows = yield* collectProjectionPages(
        (after: { readonly factId: string } | undefined) =>
          database.db
            .select()
            .from(outerFleetFacts)
            .where(
              and(
                eq(outerFleetFacts.scopeKind, input.scope.kind),
                eq(outerFleetFacts.scopeIdentityId, scopeIdentityId),
                eq(outerFleetFacts.recordFamily, input.recordFamily),
                eq(outerFleetFacts.recordRef, input.recordRef),
                eq(outerFleetFacts.lawFrontierDigest, lawFrontierDigest),
                readFrom,
                after === undefined
                  ? undefined
                  : gt(outerFleetFacts.factId, after.factId),
              ),
            )
            .orderBy(asc(outerFleetFacts.factId))
            .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
        (row) => row.factId,
      )
      if (objectRows.length === 0)
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "No admitted fact matches the exact requested object and law revision.",
          ),
        )
      const quarantines = yield* collectProjectionChunks(
        [...new Set(objectRows.map((row) => row.contextIdentityId))],
        (ownerIds) =>
          collectProjectionPages(
            (after: { readonly evidenceId: string } | undefined) =>
              database.db
                .select()
                .from(outerFleetFactEquivocations)
                .where(
                  and(
                    inArray(
                      outerFleetFactEquivocations.contextIdentityId,
                      ownerIds,
                    ),
                    after === undefined
                      ? undefined
                      : gt(
                          outerFleetFactEquivocations.evidenceId,
                          after.evidenceId,
                        ),
                  ),
                )
                .orderBy(asc(outerFleetFactEquivocations.evidenceId))
                .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
            (row) => row.evidenceId,
          ),
      )
      const excludedFacts = new Set<string>()
      const objectEvidence = []
      for (const quarantine of quarantines) {
        const checked = yield* decodeRetainedFleetEquivocation(quarantine).pipe(
          Effect.provideService(FleetEd25519Verifier, crypto),
          Effect.mapError((cause) =>
            failure(
              "identity_divergence",
              "Current projections require exact retained quarantine evidence.",
              { cause },
            ),
          ),
        )
        const blocked = yield* collectProjectionPages(
          (after: { readonly factId: string } | undefined) =>
            database.db
              .select({ factId: outerFleetFacts.factId })
              .from(outerFleetFacts)
              .where(
                and(
                  eq(
                    outerFleetFacts.contextIdentityId,
                    quarantine.contextIdentityId,
                  ),
                  eq(
                    outerFleetFacts.authorPrincipalId,
                    quarantine.authorPrincipalId,
                  ),
                  eq(
                    outerFleetFacts.authorComputerId,
                    quarantine.authorComputerId,
                  ),
                  eq(outerFleetFacts.streamId, quarantine.streamId),
                  gt(
                    outerFleetFacts.streamSequence,
                    quarantine.fromSequence - 1,
                  ),
                  after === undefined
                    ? undefined
                    : gt(outerFleetFacts.factId, after.factId),
                ),
              )
              .orderBy(asc(outerFleetFacts.factId))
              .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
          (row) => row.factId,
        )
        for (const row of blocked) excludedFacts.add(row.factId)
        if (
          checked.claims.some(
            ({ payload }) =>
              payload.recordFamily === input.recordFamily &&
              payload.recordRef === input.recordRef &&
              scopeMatches(payload.scope, input.scope),
          ) ||
          blocked.some((row) =>
            objectRows.some((object) => object.factId === row.factId),
          )
        )
          objectEvidence.push(checked)
      }
      if (objectEvidence.length > 0)
        yield* registry
          .validateQuarantineCoverage({
            scope: input.scope,
            recordFamily: input.recordFamily,
            recordRef: input.recordRef,
            objectFacts: yield* Effect.forEach(
              objectRows.filter((row) => !excludedFacts.has(row.factId)),
              decodeStoredEnvelopeIdentity,
            ),
            evidence: objectEvidence,
          })
          .pipe(
            Effect.provideService(FleetEd25519Verifier, crypto),
            Effect.mapError((cause) =>
              failure(
                "stream_quarantined",
                "The exact object remains quarantined until its owning authority accounts for every retained conflicting claim.",
                { cause },
              ),
            ),
          )
      const seatFacts =
        input.recordFamily === "seat"
          ? yield* Effect.forEach(
              objectRows.filter((row) => !excludedFacts.has(row.factId)),
              (row) =>
                Schema.decodeUnknownEffect(
                  Schema.fromJsonString(Schema.Unknown),
                )(row.envelopeJson).pipe(
                  Effect.flatMap(decodeFleetFactEnvelope),
                  Effect.mapError((cause) =>
                    failure(
                      "identity_divergence",
                      "A stored fleet seat fact is not an exact current contract.",
                      { factId: row.factId, cause },
                    ),
                  ),
                ),
            )
          : null
      const walk =
        seatFacts === null
          ? null
          : yield* seatWalkInputs(database, seatFacts).pipe(
              Effect.map(({ pairingOrder, standingBirth }) =>
                fleetSeatWalk(seatFacts, pairingOrder, standingBirth),
              ),
            )
      const superseded = walk?.superseded ?? new Set<string>()
      const requiredFacts = new Set(
        objectRows
          .filter(
            (row) =>
              !excludedFacts.has(row.factId) && !superseded.has(row.factId),
          )
          .map((row) => row.factId),
      )
      const terminal = yield* resolveTerminalFrontier(
        frontierRows,
        requiredFacts,
        excludedFacts,
      )
      if (
        quarantines.length > 0 &&
        [...requiredFacts].some((factId) => !terminal.objectClosure.has(factId))
      )
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "The surviving frontier must cover every non-quarantined fact for the exact object.",
          ),
        )
      return {
        scopeIdentityId,
        lawFrontierDigest,
        frontierRows,
        objectRows,
        quarantines,
        excludedFacts,
        superseded,
        walk,
        requiredFacts,
        terminal,
      }
    })

  const assertClosureUnquarantined = (terminal: TerminalCandidate) =>
    Effect.gen(function* () {
      const quarantined = yield* database.db
        .select({ evidenceId: outerFleetFactEquivocations.evidenceId })
        .from(outerFleetFactEquivocations)
        .limit(1)
        .get()
      if (quarantined === undefined) return
      yield* projectionInputsForClosure(
        yield* loadCausalClosure(terminal.members, new Map()),
      )
    })

  const coldObjectProjection = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCurrentObjectProjection"]
    >[0],
  ) =>
    Effect.gen(function* () {
      const { terminal, superseded } = yield* computeObjectProjection(input)
      yield* assertClosureUnquarantined(terminal)
      return yield* projectedObjectFacts(input, terminal, superseded)
    })

  const objectProjectionHere = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCurrentObjectProjection"]
    >[0],
  ) =>
    Effect.gen(function* () {
      const transaction = yield* SqliteTransactionContext
      const snapshotAt =
        Option.isSome(transaction) && transaction.value.readOnly === true
          ? (transaction.value.openedAt ?? null)
          : undefined
      if (
        Option.isNone(transaction) ||
        transaction.value.database !== database.db ||
        snapshotAt === null
      )
        return yield* coldObjectProjection(input)
      const quarantined = yield* database.db
        .select({ evidenceId: outerFleetFactEquivocations.evidenceId })
        .from(outerFleetFactEquivocations)
        .limit(1)
        .get()
      if (quarantined !== undefined) return yield* coldObjectProjection(input)
      const state = yield* objectFrontierState(
        {
          scope: input.scope,
          lawFrontierDigest: yield* objectLawFrontierOf(input),
          recordFamily: input.recordFamily,
          recordRef: input.recordRef,
        },
        snapshotAt,
      )
      return yield* projectedObjectFacts(
        input,
        state.terminal,
        state.superseded,
      )
    })

  const resolveCurrentObjectProjection: FleetFactRepositoryApi["resolveCurrentObjectProjection"] =
    (input) =>
      projectionBoundary(
        SqliteTransactionContext.pipe(
          Effect.flatMap((transaction) =>
            Option.isNone(transaction)
              ? withSqliteReadSnapshot(objectProjectionHere(input), database)
              : objectProjectionHere(input),
          ),
        ),
      )

  const projectedObjectFacts = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCurrentObjectProjection"]
    >[0],
    terminal: {
      readonly frontier: FleetFactFrontier
      readonly vector: ClosureVector
    },
    superseded: ReadonlySet<string>,
  ) =>
    Effect.gen(function* () {
      const scope = scopeColumns(input.scope)
      const readFrom = yield* seatReadFrom(input)
      const subjectRows = yield* collectProjectionPages(
        (after: typeof outerFleetFacts.$inferSelect | undefined) =>
          database.db
            .select()
            .from(outerFleetFacts)
            .where(
              and(
                eq(outerFleetFacts.scopeKind, scope.scopeKind),
                eq(outerFleetFacts.scopeIdentityId, scope.scopeIdentityId),
                eq(outerFleetFacts.recordFamily, input.recordFamily),
                eq(outerFleetFacts.recordRef, input.recordRef),
                readFrom,
                after === undefined
                  ? undefined
                  : gt(outerFleetFacts.factId, after.factId),
              ),
            )
            .orderBy(asc(outerFleetFacts.factId))
            .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
        (row) => row.factId,
      )
      const closures = yield* factClosuresOf(
        subjectRows.map((row) => row.factId),
      )
      const held: Array<{
        readonly fact: FleetFactProjectionInput
        readonly closure: FactClosure
      }> = []
      for (const row of subjectRows) {
        const closure = closures.get(row.factId)
        if (
          closure === undefined ||
          superseded.has(row.factId) ||
          !closureHolds(terminal.vector, closure.at)
        )
          continue
        const envelope = yield* decodeValidatedEnvelope(row)
        held.push({
          fact: {
            factId: row.factId,
            recordFamily: envelope.payload.recordFamily,
            recordSchemaVersion: envelope.payload.recordSchemaVersion,
            recordRef: envelope.payload.recordRef,
            envelope,
          },
          closure,
        })
      }
      const objectFacts = held
        .toSorted(
          (left, right) =>
            left.closure.height - right.closure.height ||
            left.fact.envelope.payload.stream.streamId.localeCompare(
              right.fact.envelope.payload.stream.streamId,
            ) ||
            left.fact.envelope.payload.stream.sequence -
              right.fact.envelope.payload.stream.sequence ||
            (left.fact.factId < right.fact.factId ? -1 : 1),
        )
        .map(({ fact }) => fact)
      if (objectFacts.length === 0) {
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "The current exact frontier contains no matching object facts.",
          ),
        )
      }
      return {
        frontier: terminal.frontier,
        gaps: terminal.frontier.gaps,
        objectFacts,
      }
    })

  const objectFrontiers = new Map<string, ObjectFrontierState>()
  const keptRecently = <V>(
    kept: Map<string, V>,
    key: string,
    value: V,
    size: number,
  ) => {
    kept.delete(key)
    kept.set(key, value)
    if (kept.size > size) {
      const oldest = kept.keys().next()
      if (oldest.done !== true) kept.delete(oldest.value)
    }
  }
  const recalledRecently = <V>(kept: Map<string, V>, key: string) => {
    const value = kept.get(key)
    if (value !== undefined) keptRecently(kept, key, value, kept.size)
    return value
  }
  const missingFact = () =>
    failure(
      "projection_missing",
      "The exact fleet fact closure contains a missing fact.",
    )
  const positionsOf = (factIds: Iterable<string>) =>
    factClosuresOf(factIds).pipe(
      Effect.map(
        (closures) =>
          new Map(
            [...closures].map(
              ([factId, closure]) => [factId, closure.at] as const,
            ),
          ),
      ),
    )
  const heldThrough = (sequences: ReadonlyArray<number>, through: number) => {
    let low = 0
    let high = sequences.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if ((sequences[middle] ?? 0) <= through) low = middle + 1
      else high = middle
    }
    return low
  }
  const objectCandidate = (
    row: typeof outerFleetFactFrontiers.$inferSelect,
    frontier: FleetFactFrontier,
    members: ReadonlyArray<FactPosition>,
    vector: ClosureVector,
    required: ReadonlyMap<number, ReadonlyArray<number>>,
  ): ObjectCandidate => {
    const counts = new Map<number, number>()
    let objectSize = 0
    for (const [stream, sequences] of required) {
      const held = heldThrough(sequences, vector.get(stream) ?? 0)
      counts.set(stream, held)
      objectSize += held
    }
    return {
      row,
      frontier,
      members,
      vector,
      size: closureSize(vector),
      counts,
      objectSize,
    }
  }
  const objectPrecedes = (
    candidate: ObjectCandidate,
    successor: ObjectCandidate,
  ) => {
    if (successor.row.contextIdentityId !== candidate.row.contextIdentityId)
      return false
    const within = candidate.members.every((position) =>
      closureHolds(successor.vector, position),
    )
    if (candidate.size < successor.size && within) return true
    for (const [stream, held] of candidate.counts)
      if (held > (successor.counts.get(stream) ?? 0)) return false
    if (candidate.objectSize < successor.objectSize) return true
    if (
      candidate.frontier.entitlementFrontierDigest !==
      successor.frontier.entitlementFrontierDigest
    )
      return false
    if (
      candidate.size === successor.size &&
      within &&
      (candidate.frontier.admittedSetDigest !==
        successor.frontier.admittedSetDigest ||
        canonicalJson(candidate.frontier.streams) !==
          canonicalJson(successor.frontier.streams))
    )
      return false
    if (candidate.size !== successor.size)
      return successor.size > candidate.size
    if (candidate.frontier.observedAt !== successor.frontier.observedAt)
      return successor.frontier.observedAt < candidate.frontier.observedAt
    return successor.frontier.frontierId < candidate.frontier.frontierId
  }
  const requiredOf = (
    objectFacts: ReadonlyMap<string, FactPosition>,
    superseded: ReadonlySet<string>,
  ) => {
    const required = new Map<number, Array<number>>()
    for (const [factId, position] of objectFacts) {
      if (superseded.has(factId)) continue
      required.set(position.stream, [
        ...(required.get(position.stream) ?? []),
        position.sequence,
      ])
    }
    for (const sequences of required.values())
      sequences.sort((left, right) => left - right)
    return required
  }
  const objectFrontierKey = (input: ObjectFrontierSubject) =>
    JSON.stringify([
      input.scope.kind,
      scopeColumns(input.scope).scopeIdentityId,
      input.lawFrontierDigest,
      input.recordFamily,
      input.recordRef,
    ])
  const frontierMarkOf = (lawFrontierDigest: string) =>
    database.db
      .select({
        mark: sql<number | null>`max(${outerFleetFactFrontiers}.rowid)`,
      })
      .from(outerFleetFactFrontiers)
      .where(eq(outerFleetFactFrontiers.lawFrontierDigest, lawFrontierDigest))
      .get()
      .pipe(Effect.map((row) => row?.mark ?? 0))
  const objectRowsFilter = (input: ObjectFrontierSubject) =>
    and(
      eq(outerFleetFacts.scopeKind, input.scope.kind),
      eq(
        outerFleetFacts.scopeIdentityId,
        scopeColumns(input.scope).scopeIdentityId,
      ),
      eq(outerFleetFacts.recordFamily, input.recordFamily),
      eq(outerFleetFacts.recordRef, input.recordRef),
    )
  const objectMarkOf = (input: ObjectFrontierSubject) =>
    database.db
      .select({
        mark: sql<number | null>`max(${outerFleetFacts}.rowid)`,
      })
      .from(outerFleetFacts)
      .where(objectRowsFilter(input))
      .get()
      .pipe(Effect.map((row) => row?.mark ?? 0))
  const fenceCounts = (owners: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const equivocations =
        owners.length === 0
          ? 0
          : ((yield* database.db
              .select({ held: count() })
              .from(outerFleetFactEquivocations)
              .where(
                inArray(outerFleetFactEquivocations.contextIdentityId, [
                  ...owners,
                ]),
              )
              .get())?.held ?? 0)
      const merged =
        (yield* database.db
          .select({ held: count() })
          .from(outerFleetMergedFrontiers)
          .get())?.held ?? 0
      return { equivocations, merged }
    })
  const coldObjectFrontier = (input: ObjectFrontierSubject) =>
    Effect.gen(function* () {
      const generation = writeClockOf(database).generation
      const frontierMark = yield* frontierMarkOf(input.lawFrontierDigest)
      const objectMark = yield* objectMarkOf(input)
      const computed = yield* computeObjectProjection(input)
      const owners = [
        ...new Set(computed.objectRows.map((row) => row.contextIdentityId)),
      ].sort()
      const fences = yield* fenceCounts(owners)
      const positions = yield* positionsOf([
        ...computed.objectRows.map((row) => row.factId),
        ...computed.excludedFacts,
      ])
      const excluded: Array<FactPosition> = []
      for (const factId of computed.excludedFacts) {
        const position = positions.get(factId)
        if (position === undefined) return yield* Effect.fail(missingFact())
        excluded.push(position)
      }
      const objectFacts = new Map<string, FactPosition>()
      for (const row of computed.objectRows) {
        if (computed.excludedFacts.has(row.factId)) continue
        const position = positions.get(row.factId)
        if (position === undefined) return yield* Effect.fail(missingFact())
        objectFacts.set(row.factId, position)
      }
      const state: ObjectFrontierState = {
        generation,
        frontierMark,
        objectMark,
        owners,
        ...fences,
        walk: computed.walk,
        superseded: computed.superseded,
        objectFacts,
        excluded,
        terminal: objectCandidate(
          computed.terminal.row,
          computed.terminal.frontier,
          computed.terminal.positions,
          computed.terminal.vector,
          requiredOf(objectFacts, computed.superseded),
        ),
      }
      return state
    })
  const warmObjectFrontier = (
    input: ObjectFrontierSubject,
    kept: ObjectFrontierState,
  ) =>
    Effect.gen(function* () {
      const fences = yield* fenceCounts(kept.owners)
      if (
        kept.equivocations !== 0 ||
        fences.equivocations !== kept.equivocations ||
        fences.merged !== kept.merged
      )
        return Option.none<ObjectFrontierState>()
      const added = yield* database.db
        .select({
          fact: outerFleetFacts,
          position: sql<number>`${outerFleetFacts}.rowid`,
        })
        .from(outerFleetFacts)
        .where(
          and(
            objectRowsFilter(input),
            gt(sql<number>`${outerFleetFacts}.rowid`, kept.objectMark),
          ),
        )
        .orderBy(sql`${outerFleetFacts}.rowid`)
      if (
        added.some(
          ({ fact }) =>
            fact.lawFrontierDigest !== input.lawFrontierDigest ||
            !kept.owners.includes(fact.contextIdentityId),
        )
      )
        return Option.none<ObjectFrontierState>()
      if (input.recordFamily === "seat" && seatBirthsForked(input.recordRef))
        return Option.none<ObjectFrontierState>()
      let walk = kept.walk
      if (input.recordFamily === "seat" && added.length > 0) {
        if (walk === null) return Option.none<ObjectFrontierState>()
        const envelopes = yield* Effect.forEach(added, ({ fact }) =>
          decodeStoredEnvelopeIdentity(fact),
        )
        for (const envelope of envelopes) {
          if (walk === null) break
          walk = extendFleetSeatWalk(walk, [envelope])
        }
        if (walk === null) return Option.none<ObjectFrontierState>()
      }
      const superseded = walk?.superseded ?? kept.superseded
      if (
        [...superseded].some(
          (factId) =>
            kept.objectFacts.has(factId) && !kept.superseded.has(factId),
        )
      )
        return Option.none<ObjectFrontierState>()
      const objectFacts = new Map(kept.objectFacts)
      const addedPositions = yield* positionsOf(
        added.map(({ fact }) => fact.factId),
      )
      for (const { fact } of added) {
        const position = addedPositions.get(fact.factId)
        if (position === undefined) return yield* Effect.fail(missingFact())
        objectFacts.set(fact.factId, position)
      }
      const required = requiredOf(objectFacts, superseded)
      const rows = yield* database.db
        .select({
          row: outerFleetFactFrontiers,
          position: sql<number>`${outerFleetFactFrontiers}.rowid`,
        })
        .from(outerFleetFactFrontiers)
        .where(
          and(
            eq(
              outerFleetFactFrontiers.lawFrontierDigest,
              input.lawFrontierDigest,
            ),
            gt(
              sql<number>`${outerFleetFactFrontiers}.rowid`,
              kept.frontierMark,
            ),
            eq(outerFleetFactFrontiers.scopeKind, input.scope.kind),
            eq(
              outerFleetFactFrontiers.scopeIdentityId,
              scopeColumns(input.scope).scopeIdentityId,
            ),
            notInArray(
              outerFleetFactFrontiers.frontierId,
              database.db
                .select({ frontierId: outerFleetMergedFrontiers.frontierId })
                .from(outerFleetMergedFrontiers),
            ),
          ),
        )
      const fresh = rows.filter(
        ({ row }) => row.frontierId !== kept.terminal.row.frontierId,
      )
      const membership =
        fresh.length === 0
          ? []
          : yield* collectProjectionChunks(
              fresh.map(({ row }) => row.frontierId),
              (ids) =>
                database.db
                  .select()
                  .from(outerFleetFactFrontierMembers)
                  .where(
                    inArray(outerFleetFactFrontierMembers.frontierId, ids),
                  ),
            )
      const memberClosures = yield* factClosuresOf(
        membership.map(({ factId }) => factId),
      )
      const freshCandidates = yield* Effect.forEach(fresh, ({ row }) =>
        Effect.gen(function* () {
          const closures = membership
            .filter((member) => member.frontierId === row.frontierId)
            .map(({ factId }) => memberClosures.get(factId))
          const placed = closures.flatMap((closure) =>
            closure === undefined ? [] : [closure],
          )
          if (placed.length !== closures.length)
            return yield* Effect.fail(missingFact())
          return objectCandidate(
            row,
            yield* decodeTrustFrontier(row),
            placed.map((closure) => closure.at),
            mergeClosures(placed.map((closure) => closure.vector)),
            required,
          )
        }),
      )
      const candidates = [
        objectCandidate(
          kept.terminal.row,
          kept.terminal.frontier,
          kept.terminal.members,
          kept.terminal.vector,
          required,
        ),
        ...freshCandidates,
      ].toSorted((left, right) =>
        left.frontier.frontierId < right.frontier.frontierId ? -1 : 1,
      )
      let terminals: Array<ObjectCandidate> = []
      for (const candidate of candidates) {
        if (
          candidate.objectSize === 0 ||
          kept.excluded.some((position) =>
            closureHolds(candidate.vector, position),
          )
        )
          continue
        if (terminals.some((successor) => objectPrecedes(candidate, successor)))
          continue
        terminals = terminals.filter(
          (prior) => !objectPrecedes(prior, candidate),
        )
        terminals.push(candidate)
      }
      const terminal = terminals[0]
      if (terminals.length !== 1 || terminal === undefined)
        return Option.none<ObjectFrontierState>()
      return Option.some<ObjectFrontierState>({
        generation: writeClockOf(database).generation,
        frontierMark: Math.max(
          kept.frontierMark,
          ...rows.map(({ position }) => position),
        ),
        objectMark: Math.max(
          kept.objectMark,
          ...added.map(({ position }) => position),
        ),
        owners: kept.owners,
        ...fences,
        walk,
        superseded,
        objectFacts,
        excluded: kept.excluded,
        terminal,
      })
    })
  const snapshotHolds = (state: ObjectFrontierState) =>
    database.db
      .select({
        facts: sql<number | null>`max(${outerFleetFacts}.rowid)`,
        frontiers: sql<
          number | null
        >`(select max(rowid) from ${outerFleetFactFrontiers})`,
      })
      .from(outerFleetFacts)
      .get()
      .pipe(
        Effect.map(
          (row) =>
            state.objectMark <= (row?.facts ?? 0) &&
            state.frontierMark <= (row?.frontiers ?? 0),
        ),
      )
  const objectFrontierState = (
    input: ObjectFrontierSubject,
    snapshotAt: number | undefined,
  ) =>
    Effect.gen(function* () {
      const key = objectFrontierKey(input)
      const generation = writeClockOf(database).generation
      const recalled = recalledRecently(objectFrontiers, key)
      const kept =
        recalled === undefined ||
        snapshotAt === undefined ||
        recalled.generation <= snapshotAt ||
        (yield* snapshotHolds(recalled))
          ? recalled
          : undefined
      const warm =
        kept === undefined
          ? Option.none<ObjectFrontierState>()
          : yield* warmObjectFrontier(input, kept)
      const state = Option.isSome(warm)
        ? warm.value
        : yield* coldObjectFrontier(input)
      if (
        (snapshotAt !== undefined ||
          !pendingWritesReach(database, FACT_FRONTIER_TABLES)) &&
        (recalled === undefined ||
          (state.frontierMark >= recalled.frontierMark &&
            state.objectMark >= recalled.objectMark))
      )
        keptRecently(
          objectFrontiers,
          key,
          {
            ...state,
            generation:
              snapshotAt === undefined
                ? generation
                : writeClockOf(database).generation + 1,
          },
          OBJECT_FRONTIERS_KEPT,
        )
      return state
    })
  const objectFrontierHere = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCurrentObjectFrontier"]
    >[0],
  ) =>
    Effect.gen(function* () {
      const transaction = yield* SqliteTransactionContext
      const snapshotAt =
        Option.isSome(transaction) && transaction.value.readOnly === true
          ? (transaction.value.openedAt ?? null)
          : undefined
      if (
        Option.isNone(transaction) ||
        transaction.value.database !== database.db ||
        snapshotAt === null
      ) {
        const projection = yield* resolveCurrentObjectProjection(input)
        return {
          frontier: projection.frontier,
          gaps: projection.gaps,
          fact:
            projection.objectFacts.find(
              ({ factId }) => factId === input.factId,
            ) ?? null,
          chainHead: null,
        }
      }
      const state = yield* objectFrontierState(input, snapshotAt)
      const frontier = state.terminal.frontier
      const required = [
        ...requiredOf(state.objectFacts, state.superseded).values(),
      ].reduce((total, sequences) => total + sequences.length, 0)
      const chainHead =
        state.walk !== null &&
        state.walk.waiting.length === 0 &&
        state.terminal.objectSize === required
          ? state.walk.current
          : null
      const position = state.objectFacts.get(input.factId)
      if (
        position === undefined ||
        state.superseded.has(input.factId) ||
        !closureHolds(state.terminal.vector, position)
      )
        return { frontier, gaps: frontier.gaps, fact: null, chainHead }
      const row = yield* database.db
        .select()
        .from(outerFleetFacts)
        .where(eq(outerFleetFacts.factId, input.factId))
        .get()
      if (row === undefined) return yield* Effect.fail(missingFact())
      const envelope = yield* decodeValidatedEnvelope(row)
      return {
        frontier,
        gaps: frontier.gaps,
        fact: {
          factId: row.factId,
          recordFamily: envelope.payload.recordFamily,
          recordSchemaVersion: envelope.payload.recordSchemaVersion,
          recordRef: envelope.payload.recordRef,
          envelope,
        },
        chainHead,
      }
    })
  const resolveCurrentObjectFrontier: FleetFactRepositoryApi["resolveCurrentObjectFrontier"] =
    (input) =>
      projectionBoundary(
        SqliteTransactionContext.pipe(
          Effect.flatMap((transaction) =>
            Option.isNone(transaction)
              ? withSqliteReadSnapshot(objectFrontierHere(input), database)
              : objectFrontierHere(input),
          ),
        ),
      )

  const readSeatFactsFrom: FleetFactRepositoryApi["readSeatFactsFrom"] = (
    input,
  ) => {
    const scopeIdentityId = scopeColumns(input.scope).scopeIdentityId
    const key = JSON.stringify([
      input.scope.kind,
      scopeIdentityId,
      input.recordRef,
      input.fromFactId,
      localComputerId,
      lastWrittenAt(writeClockOf(database), EQUIVOCATION_TABLES),
    ])
    const laterIn = laterFactsOf(database, input.scope.kind, scopeIdentityId)
    return cachedSeatFacts({
      database,
      scopeKind: input.scope.kind,
      scopeIdentityId,
      subject: journalSeatChannel(input.recordRef),
      key,
      appendsOnly: true,
      reuse: (held) =>
        held.read.foreign ||
        [...held.later].every(
          ([lawFrontierDigest, count]) =>
            (laterIn.get(lawFrontierDigest) ?? 0) === count,
        ),
      read: Effect.suspend(() => {
        const before = new Map(laterIn)
        return readSeatFactsFromNow(input).pipe(
          Effect.map((read) => ({
            read,
            later: new Map(
              read.facts.map(({ lawFrontierDigest }) => [
                lawFrontierDigest,
                before.get(lawFrontierDigest) ?? 0,
              ]),
            ),
          })),
        )
      }),
    }).pipe(Effect.map(({ read }) => read))
  }

  const readSeatFactsFromNow = (
    input: Parameters<FleetFactRepositoryApi["readSeatFactsFrom"]>[0],
  ) =>
    repositoryBoundary(
      Effect.gen(function* () {
        const later = alias(outerFleetFacts, "seat_later_facts")
        const stored = yield* database.db
          .select({
            fact: outerFleetFacts,
            quarantined: sql<number>`exists ${database.db
              .select({ evidenceId: outerFleetFactEquivocations.evidenceId })
              .from(outerFleetFactEquivocations)
              .where(
                eq(
                  outerFleetFactEquivocations.contextIdentityId,
                  outerFleetFacts.contextIdentityId,
                ),
              )}`,
            foreign:
              localComputerId === null
                ? sql<number>`1`
                : sql<number>`exists ${database.db
                    .select({ factId: later.factId })
                    .from(later)
                    .where(
                      and(
                        eq(
                          later.contextIdentityId,
                          outerFleetFacts.contextIdentityId,
                        ),
                        eq(
                          later.lawFrontierDigest,
                          outerFleetFacts.lawFrontierDigest,
                        ),
                        gt(sql`${later}.rowid`, sql`${outerFleetFacts}.rowid`),
                        eq(later.scopeKind, outerFleetFacts.scopeKind),
                        eq(
                          later.scopeIdentityId,
                          outerFleetFacts.scopeIdentityId,
                        ),
                        or(
                          ne(later.authorComputerId, localComputerId),
                          ne(later.recordFamily, "seat"),
                        ),
                      ),
                    )}`,
          })
          .from(outerFleetFacts)
          .where(
            and(
              eq(outerFleetFacts.scopeKind, input.scope.kind),
              eq(
                outerFleetFacts.scopeIdentityId,
                scopeColumns(input.scope).scopeIdentityId,
              ),
              eq(outerFleetFacts.recordFamily, "seat"),
              eq(outerFleetFacts.recordRef, input.recordRef),
              gte(
                sql<number>`rowid`,
                database.db
                  .select({ position: sql<number>`rowid` })
                  .from(outerFleetFacts)
                  .where(eq(outerFleetFacts.factId, input.fromFactId)),
              ),
            ),
          )
          .orderBy(sql`rowid`)
        const rows = stored.filter(({ fact }) =>
          seatSchemaVersions.includes(fact.recordSchemaVersion),
        )
        const facts = yield* Effect.forEach(rows, ({ fact }) =>
          decodeStoredEnvelopeIdentity(fact).pipe(
            Effect.map((envelope) => ({
              factId: fact.factId,
              recordFamily: envelope.payload.recordFamily,
              recordSchemaVersion: envelope.payload.recordSchemaVersion,
              recordRef: envelope.payload.recordRef,
              envelope,
              lawFrontierDigest: fact.lawFrontierDigest,
            })),
          ),
        )
        return {
          facts,
          quarantined: rows.some(({ quarantined }) => quarantined !== 0),
          foreign: rows.some(({ foreign }) => foreign !== 0),
        }
      }),
    )

  const lawOwnerStates = new Map<string, LawOwnersState>()
  const storedFrontierMarks = () =>
    database.db
      .select({
        frontiers: sql<number | null>`max(${outerFleetFactFrontiers}.rowid)`,
        merged: sql<
          number | null
        >`(select max(rowid) from ${outerFleetMergedFrontiers})`,
      })
      .from(outerFleetFactFrontiers)
      .get()
      .pipe(
        Effect.map((row) => ({
          frontiers: row?.frontiers ?? 0,
          merged: row?.merged ?? 0,
        })),
      )
  const lawOwnersHere = (lawFrontierDigest: string) =>
    Effect.gen(function* () {
      const marks = yield* storedFrontierMarks()
      const recalled = recalledRecently(lawOwnerStates, lawFrontierDigest)
      const kept =
        recalled !== undefined &&
        recalled.frontierMark <= marks.frontiers &&
        recalled.mergedMark <= marks.merged
          ? recalled
          : undefined
      const keptMark = kept?.frontierMark ?? 0
      const added = yield* database.db
        .select({
          scopeKind: outerFleetFactFrontiers.scopeKind,
          contextIdentityId: outerFleetFactFrontiers.contextIdentityId,
          live: sql<number>`sum(${notInArray(
            outerFleetFactFrontiers.frontierId,
            database.db
              .select({ frontierId: outerFleetMergedFrontiers.frontierId })
              .from(outerFleetMergedFrontiers),
          )})`,
          mark: sql<number>`max(${outerFleetFactFrontiers}.rowid)`,
        })
        .from(outerFleetFactFrontiers)
        .where(
          and(
            eq(outerFleetFactFrontiers.lawFrontierDigest, lawFrontierDigest),
            gt(sql<number>`${outerFleetFactFrontiers}.rowid`, keptMark),
          ),
        )
        .groupBy(
          outerFleetFactFrontiers.scopeKind,
          outerFleetFactFrontiers.contextIdentityId,
        )
      const merged =
        kept === undefined || keptMark === 0 || marks.merged <= kept.mergedMark
          ? []
          : yield* database.db
              .select({
                scopeKind: outerFleetFactFrontiers.scopeKind,
                contextIdentityId: outerFleetFactFrontiers.contextIdentityId,
                frontiers: count(),
              })
              .from(outerFleetMergedFrontiers)
              .innerJoin(
                outerFleetFactFrontiers,
                eq(
                  outerFleetFactFrontiers.frontierId,
                  outerFleetMergedFrontiers.frontierId,
                ),
              )
              .where(
                and(
                  gt(
                    sql<number>`${outerFleetMergedFrontiers}.rowid`,
                    kept.mergedMark,
                  ),
                  eq(
                    outerFleetFactFrontiers.lawFrontierDigest,
                    lawFrontierDigest,
                  ),
                  lte(sql<number>`${outerFleetFactFrontiers}.rowid`, keptMark),
                ),
              )
              .groupBy(
                outerFleetFactFrontiers.scopeKind,
                outerFleetFactFrontiers.contextIdentityId,
              )
      const owners = new Map(kept?.owners ?? [])
      const tally = (
        row: { readonly scopeKind: string; readonly contextIdentityId: string },
        frontiers: number,
      ) => {
        const key = `${row.scopeKind}:${row.contextIdentityId}`
        owners.set(key, {
          scopeKind: row.scopeKind,
          contextIdentityId: row.contextIdentityId,
          frontiers: (owners.get(key)?.frontiers ?? 0) + frontiers,
        })
      }
      for (const row of added) tally(row, row.live)
      for (const row of merged) tally(row, -row.frontiers)
      const state: LawOwnersState = {
        frontierMark: Math.max(keptMark, ...added.map((row) => row.mark)),
        mergedMark: marks.merged,
        owners,
      }
      if (
        !pendingWritesReach(database, LAW_OWNER_TABLES) &&
        (recalled === undefined ||
          (state.frontierMark >= recalled.frontierMark &&
            state.mergedMark >= recalled.mergedMark))
      )
        keptRecently(lawOwnerStates, lawFrontierDigest, state, LAW_OWNERS_KEPT)
      return state
    })

  const resolveUnrememberedAdmittedLawFrontier = (
    input: Parameters<FleetFactRepositoryApi["resolveAdmittedLawFrontier"]>[0],
  ) =>
    Effect.gen(function* () {
      const held = yield* lawOwnersHere(input.lawFrontierDigest)
      const owners = [...held.owners.values()].filter(
        (owner) =>
          (owner.scopeKind === "context" || owner.scopeKind === "collective") &&
          owner.frontiers > 0,
      )
      const ownerRow = owners[0]
      if (ownerRow === undefined) {
        if (held.frontierMark > 0) {
          return yield* Effect.fail(
            failure(
              "identity_divergence",
              "The exact admitted law frontier is not Context-scoped authority.",
            ),
          )
        }
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "No admitted fleet fact frontier matches the exact law frontier digest.",
          ),
        )
      }
      if (owners.length !== 1)
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "The admitted law digest cannot select among distinct owners.",
          ),
        )
      const selectedOwner: FleetOwnerRef =
        ownerRow.scopeKind === "collective"
          ? {
              kind: "collective",
              collectiveContextId: ownerRow.contextIdentityId,
            }
          : {
              kind: "context_identity",
              contextIdentityId: ownerRow.contextIdentityId,
            }
      const terminal = yield* certifiedAuthorTerminal({
        context: selectedOwner,
        computer: input.computer,
        lawFrontierDigest: input.lawFrontierDigest,
      })
      if (terminal === null)
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "No admitted certified-author history matches the requested computer and exact law.",
          ),
        )
      const { frontier, closure } = terminal
      const owner = fleetFactScopeOwner(frontier.scope)
      if (owner === null) {
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "The exact admitted law frontier is not Context-scoped authority.",
          ),
        )
      }
      const authority = yield* resolveFrontierAuthority({
        context: owner,
        frontier,
        closure,
      })
      return {
        context: owner,
        frontier,
        ...authority,
      }
    })

  const resolveAdmittedLawFrontier: FleetFactRepositoryApi["resolveAdmittedLawFrontier"] =
    (input) =>
      projectionBoundary(
        admittedLaws.remember(
          canonicalJson([input.lawFrontierDigest, input.computer.computerId]),
          ({ context }) => fleetOwnerRefId(context),
          resolveUnrememberedAdmittedLawFrontier(input).pipe(
            Effect.tap(({ context }) =>
              lawOwners.retain(
                input.lawFrontierDigest,
                fleetOwnerRefId(context),
                fleetOwnerRefId(context),
              ),
            ),
          ),
        ),
      )

  const loadCertifiedAuthorFrontiers = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCertifiedComputerAuthor"]
    >[0],
  ) =>
    Effect.gen(function* () {
      const identities = yield* collectProjectionPages(
        (after: { factId: string; frontierId: string } | undefined) =>
          database.db
            .select({
              factId: outerFleetCertifiedComputerAuthorProjections.factId,
              frontierId:
                outerFleetCertifiedComputerAuthorProjections.frontierId,
            })
            .from(outerFleetCertifiedComputerAuthorProjections)
            .where(
              and(
                eq(
                  outerFleetCertifiedComputerAuthorProjections.contextIdentityId,
                  fleetOwnerRefId(input.context),
                ),
                eq(
                  outerFleetCertifiedComputerAuthorProjections.computerId,
                  input.computer.computerId,
                ),
                eq(
                  outerFleetCertifiedComputerAuthorProjections.lawFrontierDigest,
                  input.lawFrontierDigest,
                ),
                after === undefined
                  ? undefined
                  : gt(
                      outerFleetCertifiedComputerAuthorProjections.factId,
                      after.factId,
                    ),
              ),
            )
            .orderBy(asc(outerFleetCertifiedComputerAuthorProjections.factId))
            .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
        (row) => row.factId,
      )
      const transitions = yield* collectProjectionPages(
        (after: { factId: string; frontierId: string } | undefined) =>
          database.db
            .select({
              factId: outerFleetCertifiedComputerAuthorTransitions.factId,
              frontierId:
                outerFleetCertifiedComputerAuthorTransitions.frontierId,
            })
            .from(outerFleetCertifiedComputerAuthorTransitions)
            .where(
              and(
                eq(
                  outerFleetCertifiedComputerAuthorTransitions.contextIdentityId,
                  fleetOwnerRefId(input.context),
                ),
                eq(
                  outerFleetCertifiedComputerAuthorTransitions.computerId,
                  input.computer.computerId,
                ),
                eq(
                  outerFleetCertifiedComputerAuthorTransitions.lawFrontierDigest,
                  input.lawFrontierDigest,
                ),
                after === undefined
                  ? undefined
                  : gt(
                      outerFleetCertifiedComputerAuthorTransitions.factId,
                      after.factId,
                    ),
              ),
            )
            .orderBy(asc(outerFleetCertifiedComputerAuthorTransitions.factId))
            .limit(FLEET_FACT_CURRENT_PROJECTION_PAGE_SIZE),
        (row) => row.factId,
      )
      const frontierIds = [
        ...new Set(
          [...identities, ...transitions].map((row) => row.frontierId),
        ),
      ]
      return yield* collectProjectionChunks(frontierIds, (ids) =>
        loadFrontierRows(
          and(
            eq(
              outerFleetFactFrontiers.contextIdentityId,
              fleetOwnerRefId(input.context),
            ),
            eq(
              outerFleetFactFrontiers.scopeKind,
              fleetOwnerFactScope(input.context).kind,
            ),
            eq(
              outerFleetFactFrontiers.scopeIdentityId,
              fleetOwnerRefId(input.context),
            ),
            eq(
              outerFleetFactFrontiers.lawFrontierDigest,
              input.lawFrontierDigest,
            ),
            inArray(outerFleetFactFrontiers.frontierId, ids),
          ),
        ),
      )
    })

  const certifiedAuthorTerminal = (input: {
    readonly context: FleetOwnerRef
    readonly computer: ComputerIdentityRef
    readonly lawFrontierDigest: string
  }) =>
    Effect.gen(function* () {
      const owner = fleetOwnerRefId(input.context)
      const key = canonicalJson([
        owner,
        input.computer.computerId,
        input.lawFrontierDigest,
      ])
      const remembered = yield* certifiedTerminals.recall(key)
      if (Option.isSome(remembered)) return { ...remembered.value, owner }
      const rows = yield* loadCertifiedAuthorFrontiers(input)
      if (rows.length === 0) return null
      const { frontier, closure } = yield* resolveTerminalFrontier(rows).pipe(
        Effect.flatMap(terminalWithClosure),
      )
      yield* certifiedTerminals.retain(key, owner, { frontier, closure })
      return { frontier, closure, owner }
    })

  const exactCertifiedAuthorTerminal = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCertifiedComputerAuthor"]
    >[0],
    atFrontierId: string,
  ) =>
    Effect.gen(function* () {
      const rows = yield* database.db
        .select()
        .from(outerFleetFactFrontiers)
        .where(
          and(
            eq(outerFleetFactFrontiers.frontierId, atFrontierId),
            eq(
              outerFleetFactFrontiers.contextIdentityId,
              fleetOwnerRefId(input.context),
            ),
            eq(
              outerFleetFactFrontiers.scopeKind,
              fleetOwnerFactScope(input.context).kind,
            ),
            eq(
              outerFleetFactFrontiers.scopeIdentityId,
              fleetOwnerRefId(input.context),
            ),
            eq(
              outerFleetFactFrontiers.lawFrontierDigest,
              input.lawFrontierDigest,
            ),
          ),
        )
      if (rows.length === 0) return null
      const { frontier, closure } = yield* resolveTerminalFrontier(rows).pipe(
        Effect.flatMap(terminalWithClosure),
      )
      return { frontier, closure, owner: null }
    })

  const retainCertificateTerminal = (input: {
    readonly terminal: RetainableTerminal
    readonly facts: ReadonlyArray<FleetFactProjectionInput>
  }) =>
    Effect.gen(function* () {
      const { owner, frontier } = input.terminal
      if (owner === null) return
      yield* terminalViews.retain(frontier.frontierId, owner, {
        frontier,
        facts: input.facts,
        gaps: frontier.gaps,
      })
    })

  const resolveUnrememberedCertifiedComputerAuthorHistory = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCertifiedComputerAuthor"]
    >[0],
  ) =>
    Effect.gen(function* () {
      const terminal = yield* input.atFrontierId === undefined
        ? certifiedAuthorTerminal(input)
        : exactCertifiedAuthorTerminal(input, input.atFrontierId)
      if (terminal === null) {
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "No admitted certified computer-author projection matches the exact Context, computer, and law frontier.",
          ),
        )
      }
      const selectedFactIds = [...terminal.closure]
      const rows = yield* collectProjectionChunks(selectedFactIds, (ids) =>
        database.db
          .select()
          .from(outerFleetCertifiedComputerAuthorProjections)
          .where(
            and(
              eq(
                outerFleetCertifiedComputerAuthorProjections.contextIdentityId,
                fleetOwnerRefId(input.context),
              ),
              eq(
                outerFleetCertifiedComputerAuthorProjections.computerId,
                input.computer.computerId,
              ),
              inArray(outerFleetCertifiedComputerAuthorProjections.factId, ids),
            ),
          ),
      )
      const transitionRows = yield* collectProjectionChunks(
        selectedFactIds,
        (ids) =>
          database.db
            .select()
            .from(outerFleetCertifiedComputerAuthorTransitions)
            .where(
              and(
                eq(
                  outerFleetCertifiedComputerAuthorTransitions.contextIdentityId,
                  fleetOwnerRefId(input.context),
                ),
                eq(
                  outerFleetCertifiedComputerAuthorTransitions.computerId,
                  input.computer.computerId,
                ),
                inArray(
                  outerFleetCertifiedComputerAuthorTransitions.factId,
                  ids,
                ),
              ),
            ),
      )
      if (rows.length === 0) {
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "No admitted certified computer-author projection matches the exact Context, computer, and law frontier.",
          ),
        )
      }
      const history = yield* projectionInputsForClosure(terminal.closure)
      const historyByFact = new Map(
        history.map((fact) => [fact.factId, fact.envelope]),
      )
      const targetRows = rows.filter(
        (row) => row.lawFrontierDigest === input.lawFrontierDigest,
      )
      if (targetRows.length === 0)
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "The selected law requires its own certified identity or explicit ROOT-signed law binding.",
          ),
        )
      const identities = yield* Effect.forEach(rows, (row) => {
        const envelope = historyByFact.get(row.factId)
        const validate = Effect.gen(function* () {
          const identity = yield* Effect.try(() =>
            JSON.parse(row.identityJson),
          ).pipe(Effect.flatMap(decodeFleetCertifiedComputerAuthorIdentity))
          const binding =
            envelope?.payload.recordSchemaVersion ===
            FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION
              ? yield* decodeFleetComputerAuthorLawBinding(
                  envelope.payload.payload.kind === "inline"
                    ? envelope.payload.payload.value
                    : null,
                  { onExcessProperty: "error" },
                )
              : null
          if (
            identity.author.computer.computerId !== row.computerId ||
            identity.author.certificateRef !== row.certificateRef ||
            identity.author.certificateDigest !== row.certificateDigest ||
            identity.generation !== row.generation ||
            canonicalJson(identity) !== row.identityJson ||
            envelope?.payload.payload.kind !== "inline" ||
            canonicalJson(
              binding === null
                ? envelope.payload.payload.value
                : binding.identity,
            ) !== row.identityJson
          ) {
            return yield* Effect.fail(
              new Error("identity projection columns diverge"),
            )
          }
          if (
            (yield* verifyFleetFactEnvelopeIntegrity({
              envelope,
              signingKey: {
                keyId: identity.signingKey.keyId,
                publicKeyMultibase: identity.signingKey.publicKeyMultibase,
              },
            }).pipe(Effect.provideService(FleetEd25519Verifier, crypto)))
              .status !== "valid"
          )
            return yield* Effect.fail(
              new Error("identity history signature diverges"),
            )
          return { identity, key: row.identityJson, binding }
        }).pipe(
          Effect.mapError((cause) =>
            failure(
              "identity_divergence",
              "The stored certified computer-author projection is not an exact current contract.",
              { factId: row.factId, cause },
            ),
          ),
        )
        return historyIdentities.remember(
          row.contextIdentityId,
          row.factId,
          [...Object.values(row), envelope],
          validate,
        )
      })
      const rowsByFact = new Map(rows.map((row) => [row.factId, row]))
      const bindings = rows.flatMap((row, index) => {
        const binding = identities[index]?.binding ?? null
        const envelope = historyByFact.get(row.factId)
        return binding === null ||
          envelope === undefined ||
          row.lawFrontierDigest !== input.lawFrontierDigest
          ? []
          : [{ row, envelope, binding }]
      })
      const sources = new Map<string, FleetFactFrontier>()
      for (const row of yield* collectProjectionChunks(
        [...new Set(bindings.map(({ binding }) => binding.sourceFrontierId))],
        (ids) =>
          database.db
            .select()
            .from(outerFleetFactFrontiers)
            .where(inArray(outerFleetFactFrontiers.frontierId, ids)),
      ))
        sources.set(row.frontierId, yield* decodeTrustFrontier(row))
      const ownerScope = canonicalJson(fleetOwnerFactScope(input.context))
      const sourceHeads: Array<string> = []
      for (const { row, envelope, binding } of bindings) {
        const source = sources.get(binding.sourceFrontierId)
        const sourceIdentity = historyByFact.get(binding.sourceIdentityFactId)
        const sourceRow = rowsByFact.get(binding.sourceIdentityFactId)
        const parents = new Set(
          envelope.payload.causalParents.map((parent) => parent.factId),
        )
        const heads =
          source?.streams.flatMap((stream) =>
            stream.contiguousFact === null
              ? []
              : [stream.contiguousFact.factId],
          ) ?? []
        if (
          binding.lawFrontierDigest !== input.lawFrontierDigest ||
          binding.sourceLawFrontierDigest === input.lawFrontierDigest ||
          source === undefined ||
          source.lawFrontierDigest !== binding.sourceLawFrontierDigest ||
          canonicalJson(source.scope) !== ownerScope ||
          sourceRow === undefined ||
          sourceRow.lawFrontierDigest !== binding.sourceLawFrontierDigest ||
          sourceRow.identityJson !== row.identityJson ||
          sourceIdentity === undefined ||
          sourceIdentity.payload.authorPolicy.lawFrontierDigest !==
            binding.sourceLawFrontierDigest ||
          !source.streams.some(
            (stream) =>
              stream.streamId === sourceIdentity.payload.stream.streamId &&
              stream.contiguousFact?.factId === binding.sourceIdentityFactId,
          ) ||
          !parents.has(binding.sourceIdentityFactId) ||
          heads.some((head) => !parents.has(head) || !historyByFact.has(head))
        ) {
          return yield* Effect.fail(
            failure(
              "identity_divergence",
              "The explicit computer-author law binding diverges from its exact admitted source identity and frontier.",
            ),
          )
        }
        sourceHeads.push(...heads)
      }
      const bound = new Set<string>()
      let pending = sourceHeads
      while (pending.length > 0) {
        const next: Array<string> = []
        for (const factId of pending) {
          if (bound.has(factId)) continue
          const envelope = historyByFact.get(factId)
          if (envelope === undefined)
            return yield* Effect.fail(
              failure(
                "identity_divergence",
                "The explicit computer-author law binding's source history lies outside the resolved certificate history.",
              ),
            )
          bound.add(factId)
          next.push(
            ...envelope.payload.causalParents.map((parent) => parent.factId),
            ...(envelope.payload.stream.previousFact === null
              ? []
              : [envelope.payload.stream.previousFact.factId]),
          )
        }
        pending = next
      }
      for (const row of [...rows, ...transitionRows]) {
        if (
          row.lawFrontierDigest !== input.lawFrontierDigest &&
          !bound.has(row.factId)
        )
          return yield* Effect.fail(
            failure(
              "identity_divergence",
              "Foreign-law certified history requires an explicit ROOT-signed binding to its admitted source frontier.",
            ),
          )
      }
      const transitions = yield* Effect.forEach(transitionRows, (row) =>
        historyTransitions.remember(
          row.contextIdentityId,
          row.factId,
          [...Object.values(row), historyByFact.get(row.factId)],
          Effect.gen(function* () {
            const transition = yield* Effect.try(() =>
              JSON.parse(row.transitionJson),
            ).pipe(Effect.flatMap(decodeFleetCertifiedComputerAuthorTransition))
            if (
              fleetOwnerRefId(
                fleetCertifiedComputerAuthorTransitionOwner(transition),
              ) !== row.contextIdentityId ||
              transition.computer.computerId !== row.computerId ||
              transition.lawFrontierDigest !== row.lawFrontierDigest ||
              transition.transitionDigest !== row.transitionDigest ||
              transition.kind !== row.transitionKind ||
              transition.prior.author.certificateRef !==
                row.priorCertificateRef ||
              transition.prior.author.certificateDigest !==
                row.priorCertificateDigest ||
              transition.prior.generation !== row.priorGeneration ||
              (transition.next?.author.certificateRef ?? null) !==
                row.nextCertificateRef ||
              (transition.next?.author.certificateDigest ?? null) !==
                row.nextCertificateDigest ||
              (transition.next?.generation ?? null) !== row.nextGeneration ||
              transition.effectiveAt !== row.effectiveAt ||
              canonicalJson(transition) !== row.transitionJson ||
              (() => {
                const envelope = historyByFact.get(row.factId)
                return (
                  envelope?.payload.payload.kind !== "inline" ||
                  canonicalJson(envelope.payload.payload.value) !==
                    row.transitionJson
                )
              })()
            ) {
              return yield* Effect.fail(
                new Error("transition projection columns diverge"),
              )
            }
            const envelope = historyByFact.get(row.factId)
            const signer =
              fleetTransitionReplacesPrior(transition) &&
              transition.next !== null
                ? transition.next
                : transition.prior
            if (
              envelope === undefined ||
              (yield* verifyFleetFactEnvelopeIntegrity({
                envelope,
                signingKey: {
                  keyId: signer.signingKey.keyId,
                  publicKeyMultibase: signer.signingKey.publicKeyMultibase,
                },
              }).pipe(Effect.provideService(FleetEd25519Verifier, crypto)))
                .status !== "valid"
            )
              return yield* Effect.fail(
                new Error("transition history signature diverges"),
              )
            return {
              transition,
              key: row.transitionJson,
              prior: canonicalJson(transition.prior),
              next:
                transition.next === null
                  ? null
                  : canonicalJson(transition.next),
            }
          }).pipe(
            Effect.mapError((cause) =>
              failure(
                "identity_divergence",
                "The stored certified computer-author transition is not an exact current contract.",
                { factId: row.factId, cause },
              ),
            ),
          ),
        ),
      )
      const orderedIdentities = [
        ...new Map(
          identities.map((validated) => [validated.key, validated]),
        ).values(),
      ].sort(
        (left, right) => left.identity.generation - right.identity.generation,
      )
      if (orderedIdentities[0]?.identity.generation !== 1) {
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "Certified computer-author history must begin at generation one.",
          ),
        )
      }
      let active = orderedIdentities[0]
      const unusedTransitions = new Set(
        new Map(transitions.map((entry) => [entry.key, entry])).values(),
      )
      const transitionsFrom = new Map<
        string,
        Array<(typeof transitions)[number]>
      >()
      for (const entry of unusedTransitions) {
        const group = transitionsFrom.get(entry.prior)
        if (group === undefined) transitionsFrom.set(entry.prior, [entry])
        else group.push(entry)
      }
      for (const next of orderedIdentities.slice(1)) {
        if (next.identity.generation !== active.identity.generation + 1) {
          return yield* Effect.fail(
            failure(
              "projection_ambiguous",
              "Certified computer-author generations must be contiguous.",
            ),
          )
        }
        const matches = (transitionsFrom.get(active.key) ?? []).filter(
          (entry) =>
            unusedTransitions.has(entry) &&
            entry.transition.kind !== "revoke" &&
            entry.next === next.key,
        )
        const match = matches.length === 1 ? matches[0] : undefined
        if (match === undefined) {
          return yield* Effect.fail(
            failure(
              "projection_ambiguous",
              "Every later certified computer-author generation requires one exact transition.",
            ),
          )
        }
        unusedTransitions.delete(match)
        active = next
      }
      const revokeMatches = (transitionsFrom.get(active.key) ?? []).filter(
        (entry) =>
          unusedTransitions.has(entry) && entry.transition.kind === "revoke",
      )
      if (
        revokeMatches.length > 1 ||
        unusedTransitions.size !== revokeMatches.length
      ) {
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "Certified computer-author transitions diverge from the contiguous active history.",
          ),
        )
      }
      if (revokeMatches.length === 1) {
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "The exact certified computer-author history is explicitly revoked.",
          ),
        )
      }
      yield* retainCertificateTerminal({ terminal, facts: history })
      return { identity: active.identity, frontier: terminal.frontier }
    })

  const resolveCertifiedComputerAuthorHistory = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCertifiedComputerAuthor"]
    >[0],
  ) =>
    projectionBoundary(
      certifiedHistories.remember(
        canonicalJson([
          fleetOwnerRefId(input.context),
          input.computer.computerId,
          input.lawFrontierDigest,
          input.atFrontierId ?? null,
        ]),
        () => fleetOwnerRefId(input.context),
        resolveUnrememberedCertifiedComputerAuthorHistory(input),
      ),
    )

  const resolveCertifiedComputerAuthor: FleetFactRepositoryApi["resolveCertifiedComputerAuthor"] =
    (input) =>
      resolveCertifiedComputerAuthorHistory(input).pipe(
        Effect.map(({ identity }) => identity),
      )

  const authorRowsOf = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCurrentCertifiedComputerAuthor"]
    >[0],
    factIds: ReadonlyArray<string>,
  ) =>
    collectProjectionChunks([...new Set(factIds)].sort(), (ids) =>
      database.db
        .select({
          factId: outerFleetCertifiedComputerAuthorProjections.factId,
          contextIdentityId:
            outerFleetCertifiedComputerAuthorProjections.contextIdentityId,
          computerId: outerFleetCertifiedComputerAuthorProjections.computerId,
          lawFrontierDigest:
            outerFleetCertifiedComputerAuthorProjections.lawFrontierDigest,
          generation: outerFleetCertifiedComputerAuthorProjections.generation,
          identityJson:
            outerFleetCertifiedComputerAuthorProjections.identityJson,
        })
        .from(outerFleetCertifiedComputerAuthorProjections)
        .where(
          inArray(outerFleetCertifiedComputerAuthorProjections.factId, ids),
        ),
    ).pipe(
      Effect.map((rows) =>
        rows
          .filter(
            (row) =>
              row.contextIdentityId === fleetOwnerRefId(input.context) &&
              row.computerId === input.computer.computerId,
          )
          .toSorted((left, right) =>
            left.factId < right.factId
              ? -1
              : left.factId > right.factId
                ? 1
                : 0,
          ),
      ),
    )

  const resolveUnrememberedCurrentCertifiedComputerAuthor = (
    input: Parameters<
      FleetFactRepositoryApi["resolveCurrentCertifiedComputerAuthor"]
    >[0],
  ) =>
    Effect.gen(function* () {
      const authorRows = and(
        eq(
          outerFleetCertifiedComputerAuthorProjections.contextIdentityId,
          fleetOwnerRefId(input.context),
        ),
        eq(
          outerFleetCertifiedComputerAuthorProjections.computerId,
          input.computer.computerId,
        ),
      )
      const certificateFacts = yield* database.db
        .select({ factId: outerFleetFacts.factId })
        .from(outerFleetFacts)
        .where(
          and(
            isNull(outerFleetFacts.rootId),
            inArray(
              outerFleetFacts.recordSchemaVersion,
              certifiedAuthorRecordVersions,
            ),
          ),
        )
      const certifiedLaws = yield* authorRowsOf(
        input,
        certificateFacts.map(({ factId }) => factId),
      )
      const requestedLaw =
        input.lawFrontierDigest === undefined
          ? []
          : yield* database.db
              .select({
                lawFrontierDigest:
                  outerFleetCertifiedComputerAuthorProjections.lawFrontierDigest,
              })
              .from(outerFleetCertifiedComputerAuthorProjections)
              .where(
                and(
                  authorRows,
                  eq(
                    outerFleetCertifiedComputerAuthorProjections.lawFrontierDigest,
                    input.lawFrontierDigest,
                  ),
                ),
              )
              .limit(1)
      const laws = [
        ...new Set(
          [...certifiedLaws, ...requestedLaw].map(
            ({ lawFrontierDigest }) => lawFrontierDigest,
          ),
        ),
      ].sort()
      if (laws.length === 0)
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "No globally admitted certified author exists for the exact Context and computer.",
          ),
        )
      const candidates = yield* Effect.forEach(laws, (lawFrontierDigest) =>
        resolveCertifiedComputerAuthorHistory({
          ...input,
          lawFrontierDigest,
        }).pipe(
          Effect.map(({ identity, frontier }) => ({
            identity,
            lawFrontierDigest,
            frontierId: frontier.frontierId,
          })),
        ),
      )
      if (input.requireUniqueLawFrontier && candidates.length !== 1)
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "The retained certified author does not identify one unique admitted law frontier.",
          ),
        )
      const selected = candidates.toSorted(
        (left, right) => right.identity.generation - left.identity.generation,
      )[0]
      if (selected === undefined)
        return yield* Effect.fail(
          failure(
            "projection_missing",
            "No current certified author history is available.",
          ),
        )
      const history = yield* resolveFrontier({
        frontierId: selected.frontierId,
      })
      const historyRows = yield* authorRowsOf(
        input,
        history.facts.map((fact) => fact.factId),
      )
      const canonicalGenerations = new Map(
        historyRows.map((row) => [row.generation, row.identityJson]),
      )
      const storedIdentities = yield* database.db
        .selectDistinct({
          generation: outerFleetCertifiedComputerAuthorProjections.generation,
          identityJson:
            outerFleetCertifiedComputerAuthorProjections.identityJson,
        })
        .from(outerFleetCertifiedComputerAuthorProjections)
        .where(authorRows)
      if (
        candidates.some(
          (candidate) =>
            canonicalGenerations.get(candidate.identity.generation) !==
            canonicalJson(candidate.identity),
        ) ||
        storedIdentities.some(
          (row) =>
            canonicalGenerations.get(row.generation) !== row.identityJson,
        )
      )
        return yield* Effect.fail(
          failure(
            "identity_divergence",
            "Context-wide computer-author laws contain divergent certificate generations or unrelated histories.",
          ),
        )
      if (input.lawFrontierDigest !== undefined) {
        const bound = candidates.find(
          (candidate) =>
            candidate.lawFrontierDigest === input.lawFrontierDigest,
        )
        if (!bound || !sameCertifiedIdentity(bound.identity, selected.identity))
          return yield* Effect.fail(
            failure(
              "projection_missing",
              "The exact requested law has no admitted binding to the globally current certified author.",
            ),
          )
        return bound
      }
      return selected
    })

  const resolveCurrentCertifiedComputerAuthor: FleetFactRepositoryApi["resolveCurrentCertifiedComputerAuthor"] =
    (input) =>
      projectionBoundary(
        currentAuthors.remember(
          canonicalJson([
            fleetOwnerRefId(input.context),
            input.computer.computerId,
            input.lawFrontierDigest ?? null,
            input.requireUniqueLawFrontier === true,
          ]),
          () => fleetOwnerRefId(input.context),
          resolveUnrememberedCurrentCertifiedComputerAuthor(input),
        ),
      )

  const resolveAdmittedCertifiedComputerAuthor: FleetFactRepositoryApi["resolveAdmittedCertifiedComputerAuthor"] =
    (input) =>
      projectionBoundary(
        Effect.gen(function* () {
          const certificateFacts = yield* database.db
            .select({ factId: outerFleetFacts.factId })
            .from(outerFleetFacts)
            .where(
              and(
                isNull(outerFleetFacts.rootId),
                inArray(
                  outerFleetFacts.recordSchemaVersion,
                  certifiedAuthorRecordVersions,
                ),
              ),
            )
          const certificateRows = yield* collectProjectionChunks(
            certificateFacts.map(({ factId }) => factId).sort(),
            (ids) =>
              database.db
                .selectDistinct({
                  identityJson:
                    outerFleetCertifiedComputerAuthorProjections.identityJson,
                })
                .from(outerFleetCertifiedComputerAuthorProjections)
                .where(
                  and(
                    inArray(
                      outerFleetCertifiedComputerAuthorProjections.factId,
                      ids,
                    ),
                    eq(
                      outerFleetCertifiedComputerAuthorProjections.certificateDigest,
                      input.author.certificateDigest,
                    ),
                    eq(
                      outerFleetCertifiedComputerAuthorProjections.certificateRef,
                      input.author.certificateRef,
                    ),
                    eq(
                      outerFleetCertifiedComputerAuthorProjections.computerId,
                      input.author.computer.computerId,
                    ),
                  ),
                ),
          )
          const identities = yield* Effect.forEach(
            new Set(certificateRows.map(({ identityJson }) => identityJson)),
            (identityJson) =>
              Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
                identityJson,
              ).pipe(
                Effect.flatMap(decodeFleetCertifiedComputerAuthorIdentity),
              ),
          )
          const certifiedAuthor = identities[0]
          if (certifiedAuthor === undefined)
            return yield* Effect.fail(
              failure(
                "projection_missing",
                "No admitted fleet_trust history holds the fact author's certificate.",
              ),
            )
          if (
            identities.some(
              (candidate) =>
                canonicalJson(candidate) !== canonicalJson(certifiedAuthor),
            ) ||
            canonicalJson(certifiedAuthor.author) !==
              canonicalJson(input.author)
          )
            return yield* Effect.fail(
              failure(
                "projection_ambiguous",
                "The admitted fleet_trust history holds divergent identities for the fact author's certificate.",
              ),
            )
          return certifiedAuthor
        }),
      )

  const retirementsInWrite = new WeakMap<
    SqliteTransactionState,
    Map<string, string | null>
  >()
  const writingTransaction = SqliteTransactionContext.pipe(
    Effect.map((active) =>
      Option.isSome(active) &&
      active.value.database === database.db &&
      active.value.readOnly !== true
        ? active.value
        : undefined,
    ),
  )
  const forgetRetirementsInWrite = writingTransaction.pipe(
    Effect.map((writing) => {
      if (writing !== undefined) retirementsInWrite.delete(writing)
    }),
  )
  const retiredAtInWrite = (identity: FleetCertifiedComputerAuthorIdentity) =>
    Effect.gen(function* () {
      const writing = yield* writingTransaction
      if (writing === undefined) return yield* certificateRetiredAt(identity)
      const key = canonicalJson([
        identity.author,
        identity.signingKey.publicKeyMultibase,
        identity.generation,
      ])
      const held =
        retirementsInWrite.get(writing) ?? new Map<string, string | null>()
      retirementsInWrite.set(writing, held)
      const known = held.get(key)
      if (known !== undefined) return known
      const read = yield* certificateRetiredAt(identity)
      held.set(key, read)
      return read
    })

  const certificateRetiredAt = (
    identity: FleetCertifiedComputerAuthorIdentity,
  ) =>
    keptRetirements(database).read(
      canonicalJson([
        identity.author,
        identity.signingKey.publicKeyMultibase,
        identity.generation,
      ]),
      "",
      readCertificateRetiredAt(identity),
    )

  const readCertificateRetiredAt = (
    identity: FleetCertifiedComputerAuthorIdentity,
  ) =>
    Effect.gen(function* () {
      const retirement = yield* database.db
        .select({
          effectiveAt: outerFleetCertifiedComputerAuthorTransitions.effectiveAt,
        })
        .from(outerFleetCertifiedComputerAuthorTransitions)
        .where(
          and(
            eq(
              outerFleetCertifiedComputerAuthorTransitions.priorCertificateDigest,
              identity.author.certificateDigest,
            ),
            eq(
              outerFleetCertifiedComputerAuthorTransitions.priorCertificateRef,
              identity.author.certificateRef,
            ),
            eq(
              outerFleetCertifiedComputerAuthorTransitions.computerId,
              identity.author.computer.computerId,
            ),
          ),
        )
        .orderBy(asc(outerFleetCertifiedComputerAuthorTransitions.effectiveAt))
        .limit(1)
        .get()
      const successor = yield* database.db
        .select({
          issuedAt: outerFleetCertifiedComputerAuthorProjections.issuedAt,
        })
        .from(outerFleetCertifiedComputerAuthorProjections)
        .where(
          and(
            eq(
              outerFleetCertifiedComputerAuthorProjections.contextIdentityId,
              fleetOwnerRefId(identity.author.owner),
            ),
            eq(
              outerFleetCertifiedComputerAuthorProjections.computerId,
              identity.author.computer.computerId,
            ),
            gt(
              outerFleetCertifiedComputerAuthorProjections.generation,
              identity.generation,
            ),
          ),
        )
        .orderBy(asc(outerFleetCertifiedComputerAuthorProjections.issuedAt))
        .limit(1)
        .get()
      const pairings = yield* database.db
        .select({
          status: outerPairedComputers.status,
          revokedAt: outerPairedComputers.revokedAt,
        })
        .from(outerPairedComputers)
        .where(
          and(
            eq(
              outerPairedComputers.peerComputerId,
              identity.author.computer.computerId,
            ),
            eq(
              outerPairedComputers.peerPublicKey,
              identity.signingKey.publicKeyMultibase,
            ),
            ...(identity.author.owner.kind === "context_identity"
              ? [
                  eq(
                    outerPairedComputers.personId,
                    identity.author.owner.contextIdentityId,
                  ),
                ]
              : []),
          ),
        )
      const removedAt = pairings.some((pair) => pair.status === "active")
        ? undefined
        : pairings
            .flatMap((pair) =>
              pair.revokedAt === null ? [] : [pair.revokedAt],
            )
            .toSorted((left, right) => Date.parse(left) - Date.parse(right))[0]
      return (
        [retirement?.effectiveAt, successor?.issuedAt, removedAt]
          .filter((instant) => instant !== undefined)
          .toSorted((left, right) => Date.parse(left) - Date.parse(right))[0] ??
        null
      )
    })

  const exportedFacts = (envelopes: ReadonlyArray<FleetFactEnvelope>) =>
    Effect.gen(function* () {
      const frontiers = yield* originalAuthorFrontierRows(envelopes)
      const admitted = new Map(
        (yield* collectProjectionChunks(
          [...new Set(envelopes.map((envelope) => envelope.factId))],
          (ids) =>
            database.db
              .select({
                factId: outerFleetFacts.factId,
                admittedAt: outerFleetFacts.admittedAt,
              })
              .from(outerFleetFacts)
              .where(inArray(outerFleetFacts.factId, ids)),
        )).map((row) => [row.factId, row.admittedAt] as const),
      )
      const authors = new Map<
        string,
        FleetCertifiedComputerAuthorIdentity | null
      >()
      return envelopes.map((envelope) =>
        Effect.gen(function* () {
          const author = envelope.payload.author
          const frontier = yield* originalAuthorFrontierOf(envelope, frontiers)
          const authorKey = canonicalJson(author)
          const known = authors.get(authorKey)
          const certifiedAuthor =
            known === undefined
              ? yield* resolveAdmittedCertifiedComputerAuthor({ author }).pipe(
                  Effect.catchTag("FleetFactRepositoryError", (cause) =>
                    cause.code === "projection_missing"
                      ? Effect.succeed(null)
                      : Effect.fail(cause),
                  ),
                )
              : known
          authors.set(authorKey, certifiedAuthor)
          if (certifiedAuthor === null)
            return yield* Effect.fail(
              failure(
                "projection_ambiguous",
                "Bootstrap export requires one exact historically admitted author certificate for every fact.",
              ),
            )
          const stored = admitted.get(envelope.factId)
          if (stored === undefined)
            return yield* Effect.fail(
              failure(
                "projection_missing",
                "Bootstrap fact disappeared before its original admission interval could be exported.",
              ),
            )
          return {
            envelope,
            frontier,
            certifiedAuthor,
            admittedAt: stored,
          } satisfies FleetReplicaBootstrapFact
        }),
      )
    })

  const exportedInOrder = (envelopes: ReadonlyArray<FleetFactEnvelope>) =>
    exportedFacts(envelopes).pipe(
      Effect.flatMap((each) => Effect.forEach(each, (fact) => fact)),
    )

  const exportAdmittedFacts: FleetFactRepositoryApi["exportAdmittedFacts"] = (
    envelopes,
  ) => projectionBoundary(exportedInOrder(envelopes))

  const exportAdmissionClosure: FleetFactRepositoryApi["exportAdmissionClosure"] =
    (input) =>
      projectionBoundary(
        Effect.gen(function* () {
          const view = yield* resolveFrontier(input)
          if (view.gaps.length !== 0)
            return yield* Effect.fail(
              failure(
                "projection_ambiguous",
                "Bootstrap requires one complete fact closure.",
              ),
            )
          return yield* exportedInOrder(
            view.facts.map(({ envelope }) => envelope),
          )
        }),
      )

  const closurePage = (input: {
    readonly frontierIds: ReadonlyArray<string>
    readonly factIds?: ReadonlyArray<string>
    readonly held: ReadonlyArray<FleetHeldStream>
    readonly unnamedStreams: "needed" | "unheld"
    readonly heldThrough?: FleetOwnerHeldThrough
    readonly budgetBytes: number
    readonly keep: (position: {
      readonly recordFamily: string
      readonly scopeKind: string
      readonly scopeIdentityId: string
    }) => boolean
  }) =>
    Effect.gen(function* () {
      const members: Array<string> = [...(input.factIds ?? [])]
      for (const frontierId of new Set(input.frontierIds)) {
        const row = yield* database.db
          .select()
          .from(outerFleetFactFrontiers)
          .where(eq(outerFleetFactFrontiers.frontierId, frontierId))
          .get()
        if (row === undefined)
          return yield* Effect.fail(
            failure(
              "projection_missing",
              "The exact fleet fact frontier is not admitted.",
            ),
          )
        if ((yield* decodeStoredFrontier(row)).gaps.length !== 0)
          return yield* Effect.fail(
            failure(
              "projection_ambiguous",
              "Bootstrap requires one complete fact closure.",
            ),
          )
        for (const member of yield* loadFrontierMembers(frontierId))
          members.push(member.factId)
      }
      const walked = yield* loadNamedCausalClosure({
        members,
        named: new Map(
          input.held.map((stream) => [
            fleetHeldStreamKey(stream),
            stream.sequence,
          ]),
        ),
        unnamedStreams: input.unnamedStreams,
        ...(input.heldThrough === undefined
          ? {}
          : { heldThrough: input.heldThrough }),
        keep: input.keep,
      })
      const causal = identitiesBesideTheirCauses(
        yield* projectionInputsForClosure(walked.closure, true),
      )
      if (causal === null)
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "The exact fleet fact closure could not be ordered for transfer.",
          ),
        )
      const introducedBy = new Map<string, Array<string>>()
      for (const { envelope } of causal)
        if (
          envelope.payload.recordSchemaVersion ===
          FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION
        )
          for (const parent of envelope.payload.causalParents)
            introducedBy.set(parent.factId, [
              ...(introducedBy.get(parent.factId) ?? []),
              envelope.factId,
            ])
      const blocked = new Set<string>()
      for (let changed = true; changed; ) {
        changed = false
        for (const { envelope } of causal) {
          if (blocked.has(envelope.factId)) continue
          if (
            (walked.parentsOf.get(envelope.factId) ?? []).some(
              (parent) => walked.unnamed.has(parent) || blocked.has(parent),
            ) ||
            (introducedBy.get(envelope.factId) ?? []).some((identity) =>
              blocked.has(identity),
            )
          ) {
            blocked.add(envelope.factId)
            changed = true
          }
        }
      }
      const ordered = causal.filter(
        ({ envelope }) => !blocked.has(envelope.factId),
      )
      const introducedAt = new Map<string, number>()
      ordered.forEach(({ envelope }, index) => {
        if (
          envelope.payload.recordSchemaVersion ===
          FLEET_CERTIFIED_COMPUTER_AUTHOR_IDENTITY_SCHEMA_VERSION
        )
          for (const parent of envelope.payload.causalParents)
            introducedAt.set(parent.factId, index)
      })
      const firstSplit = (end: number) =>
        ordered
          .slice(0, end)
          .findIndex(
            ({ envelope }) =>
              envelope.payload.recordSchemaVersion ===
                FLEET_CERTIFIED_COMPUTER_AUTHOR_TRANSITION_SCHEMA_VERSION &&
              (introducedAt.get(envelope.factId) ?? -1) >= end,
          )
      const exported: Array<FleetReplicaBootstrapFact> = []
      let pageBytes = 0
      let filled = false
      for (
        let start = 0;
        !filled &&
        start < ordered.length &&
        exported.length < FLEET_FACT_SYNC_MAX_BATCH_FACTS;
        start += FLEET_FACT_EXPORT_CHUNK
      )
        for (const each of yield* exportedFacts(
          ordered
            .slice(
              start,
              Math.min(
                start + FLEET_FACT_EXPORT_CHUNK,
                FLEET_FACT_SYNC_MAX_BATCH_FACTS,
              ),
            )
            .map(({ envelope }) => envelope),
        )) {
          const fact = yield* each
          const bytes = fleetWireJsonBytes(fact) + 1
          if (exported.length > 0 && pageBytes + bytes > input.budgetBytes) {
            filled = true
            break
          }
          exported.push(fact)
          pageBytes += bytes
        }
      let count = exported.length
      for (let split = firstSplit(count); split !== -1; ) {
        const introduced = introducedAt.get(
          ordered[split]?.envelope.factId ?? "",
        )
        count = split > 0 ? split : (introduced ?? 0) + 1
        split = split > 0 ? firstSplit(count) : -1
      }
      const facts = [
        ...exported.slice(0, count),
        ...(yield* exportedInOrder(
          ordered.slice(exported.length, count).map(({ envelope }) => envelope),
        )),
      ]
      if (facts.length > FLEET_FACT_SYNC_MAX_BATCH_FACTS)
        return yield* Effect.fail(
          failure(
            "projection_ambiguous",
            "A certificate transition and the certificate it introduces do not fit one transfer page together.",
          ),
        )
      return {
        facts,
        complete: count === ordered.length && blocked.size === 0,
        needs: walked.needs,
      }
    })

  const exportClosurePage: FleetFactRepositoryApi["exportClosurePage"] = (
    input,
  ) =>
    projectionBoundary(
      closurePage({ ...input, unnamedStreams: "needed", keep: () => true }),
    )

  const exportTrustClosure: FleetFactRepositoryApi["exportTrustClosure"] = (
    input,
  ) =>
    projectionBoundary(
      Effect.gen(function* () {
        const trustScope = scopeColumns(fleetOwnerFactScope(input.owner))
        const held = new Map(
          input.held.map((stream) => [
            fleetHeldStreamKey(stream),
            stream.sequence,
          ]),
        )
        const cited =
          input.factIds.length === 0
            ? []
            : yield* collectProjectionChunks(
                [...new Set(input.factIds)],
                (ids) =>
                  database.db
                    .select()
                    .from(outerFleetFacts)
                    .where(
                      and(
                        inArray(outerFleetFacts.factId, ids),
                        eq(outerFleetFacts.recordFamily, "fleet_trust"),
                        eq(outerFleetFacts.scopeKind, trustScope.scopeKind),
                        eq(
                          outerFleetFacts.scopeIdentityId,
                          trustScope.scopeIdentityId,
                        ),
                      ),
                    ),
              )
        const unnamed = cited.filter(
          (row) =>
            input.unnamedStreams === "needed" &&
            !held.has(fleetHeldStreamKey(row)),
        )
        const citedFrontierIds = yield* Effect.forEach(
          cited.filter(
            (row) =>
              !unnamed.includes(row) &&
              (held.get(fleetHeldStreamKey(row)) ?? 0) < row.streamSequence,
          ),
          (row) =>
            decodeStoredEnvelope(row).pipe(
              Effect.flatMap(readOriginalAuthorFrontier),
              Effect.map((frontier) => frontier.frontierId),
            ),
        )
        return yield* closurePage({
          frontierIds: [...input.frontierIds, ...citedFrontierIds],
          factIds: unnamed.map((row) => row.factId),
          held: input.held,
          unnamedStreams: input.unnamedStreams,
          budgetBytes: input.budgetBytes,
          keep: (position) =>
            position.recordFamily === "fleet_trust" &&
            position.scopeKind === trustScope.scopeKind &&
            position.scopeIdentityId === trustScope.scopeIdentityId,
        })
      }),
    )

  const factsMark = () =>
    database.db
      .select({ mark: sql<number | null>`max(${outerFleetFacts}.rowid)` })
      .from(outerFleetFacts)
      .get()
      .pipe(Effect.map((row) => row?.mark ?? 0))

  const ownerFactsAdmittedAfter = (owner: FleetOwnerRef, position: number) => {
    const scope = scopeColumns(fleetOwnerFactScope(owner))
    return and(
      gt(sql<number>`${outerFleetFacts}.rowid`, position),
      sql`+${outerFleetFacts.contextIdentityId} = ${fleetOwnerRefId(owner)}`,
      sql`+${outerFleetFacts.scopeKind} = ${scope.scopeKind}`,
      sql`+${outerFleetFacts.scopeIdentityId} = ${scope.scopeIdentityId}`,
    )
  }

  const ownerStreamHeads = (owner: FleetOwnerRef, movedAfter?: number) =>
    Effect.gen(function* () {
      const scope = scopeColumns(fleetOwnerFactScope(owner))
      return yield* database.db
        .select({
          authorComputerId: outerFleetFacts.authorComputerId,
          streamId: outerFleetFacts.streamId,
          sequence: max(outerFleetFacts.streamSequence),
        })
        .from(outerFleetFacts)
        .where(
          movedAfter === undefined
            ? and(
                eq(outerFleetFacts.contextIdentityId, fleetOwnerRefId(owner)),
                eq(outerFleetFacts.scopeKind, scope.scopeKind),
                eq(outerFleetFacts.scopeIdentityId, scope.scopeIdentityId),
              )
            : ownerFactsAdmittedAfter(owner, movedAfter),
        )
        .groupBy(outerFleetFacts.authorComputerId, outerFleetFacts.streamId)
        .orderBy(
          asc(outerFleetFacts.authorComputerId),
          asc(outerFleetFacts.streamId),
        )
    }).pipe(
      Effect.map((rows) =>
        rows.flatMap((row) =>
          row.sequence === null
            ? []
            : [
                {
                  authorComputerId: row.authorComputerId,
                  streamId: row.streamId,
                  sequence: row.sequence,
                },
              ],
        ),
      ),
    )

  const readOwnerStreams: FleetFactRepositoryApi["readOwnerStreams"] = (
    input,
  ) =>
    projectionBoundary(
      Effect.gen(function* () {
        const mark = yield* factsMark()
        const heads = yield* ownerStreamHeads(input.owner, input.movedAfter)
        return {
          mark,
          held: heads
            .filter((head) => fleetOwnerWindowHolds(input.window, head))
            .toSorted((left, right) =>
              fleetHeldStreamKey(left) < fleetHeldStreamKey(right) ? -1 : 1,
            ),
        }
      }),
    )

  const ownerHeadsSince = (input: {
    readonly owner: FleetOwnerRef
    readonly held: ReadonlyMap<string, number>
    readonly since: FleetOwnerHeldThrough
  }) =>
    Effect.gen(function* () {
      const moved = yield* database.db
        .select({
          factId: outerFleetFacts.factId,
          authorComputerId: outerFleetFacts.authorComputerId,
          streamId: outerFleetFacts.streamId,
          streamSequence: outerFleetFacts.streamSequence,
        })
        .from(outerFleetFacts)
        .where(ownerFactsAdmittedAfter(input.owner, input.since.position))
      const newest = new Map<string, (typeof moved)[number]>()
      for (const row of moved) {
        const key = fleetHeldStreamKey(row)
        if (
          row.authorComputerId === input.since.asker ||
          (input.held.get(key) ?? 0) >= row.streamSequence ||
          (newest.get(key)?.streamSequence ?? 0) >= row.streamSequence
        )
          continue
        newest.set(key, row)
      }
      return [...newest.values()].map((row) => row.factId)
    })

  const exportOwnerStreams: FleetFactRepositoryApi["exportOwnerStreams"] = (
    input,
  ) =>
    projectionBoundary(
      Effect.gen(function* () {
        const scope = scopeColumns(fleetOwnerFactScope(input.owner))
        const held = new Map(
          input.held.map((stream) => [
            fleetHeldStreamKey(stream),
            stream.sequence,
          ]),
        )
        const mark = yield* factsMark()
        const since = input.since
        const unheld =
          since === undefined
            ? (yield* ownerStreamHeads(input.owner)).filter(
                (head) =>
                  fleetOwnerWindowHolds(input.window, head) &&
                  (held.get(fleetHeldStreamKey(head)) ?? 0) < head.sequence,
              )
            : []
        const moved =
          since === undefined
            ? []
            : yield* ownerHeadsSince({ owner: input.owner, held, since })
        const heads = yield* Effect.forEach(unheld, (head) =>
          database.db
            .select({ factId: outerFleetFacts.factId })
            .from(outerFleetFacts)
            .where(
              and(
                eq(
                  outerFleetFacts.contextIdentityId,
                  fleetOwnerRefId(input.owner),
                ),
                eq(outerFleetFacts.scopeKind, scope.scopeKind),
                eq(outerFleetFacts.scopeIdentityId, scope.scopeIdentityId),
                eq(outerFleetFacts.authorComputerId, head.authorComputerId),
                eq(outerFleetFacts.streamId, head.streamId),
                eq(outerFleetFacts.streamSequence, head.sequence),
              ),
            )
            .get(),
        )
        const page = yield* closurePage({
          frontierIds: [],
          factIds: [
            ...heads.flatMap((row) => (row === undefined ? [] : [row.factId])),
            ...moved,
          ],
          held: input.held,
          unnamedStreams: "unheld",
          ...(since === undefined ? {} : { heldThrough: since }),
          budgetBytes: input.budgetBytes,
          keep: (position) =>
            position.scopeKind === scope.scopeKind &&
            position.scopeIdentityId === scope.scopeIdentityId,
        })
        return { ...page, mark }
      }),
    )

  const heldStreamsNow = (
    input: Parameters<FleetFactRepositoryApi["readHeldStreams"]>[0],
  ) =>
    projectionBoundary(
      Effect.gen(function* () {
        const trustScope = scopeColumns(fleetOwnerFactScope(input.owner))
        const context = eq(
          outerFleetFacts.contextIdentityId,
          fleetOwnerRefId(input.owner),
        )
        const certified = yield* database.db
          .selectDistinct({
            authorComputerId: outerFleetFacts.authorComputerId,
            streamId: outerFleetFacts.streamId,
          })
          .from(outerFleetFacts)
          .where(
            and(
              context,
              eq(outerFleetFacts.scopeKind, trustScope.scopeKind),
              eq(outerFleetFacts.scopeIdentityId, trustScope.scopeIdentityId),
              eq(outerFleetFacts.recordFamily, "fleet_trust"),
              ne(
                outerFleetFacts.recordSchemaVersion,
                FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
              ),
            ),
          )
        const named = new Map<string, FleetHeldStream>()
        for (const stream of [...certified, ...(input.streams ?? [])])
          named.set(fleetHeldStreamKey(stream), {
            authorComputerId: stream.authorComputerId,
            streamId: stream.streamId,
            sequence: 0,
          })
        const recordSelectors = [
          ...(input.spaceFolders === undefined
            ? []
            : [
                and(
                  eq(outerFleetFacts.scopeKind, "space"),
                  eq(outerFleetFacts.scopeIdentityId, input.spaceFolders),
                  eq(outerFleetFacts.recordFamily, "folder"),
                ),
              ]),
          ...(input.records ?? []).map((record) =>
            and(
              eq(outerFleetFacts.scopeKind, record.scope.kind),
              eq(
                outerFleetFacts.scopeIdentityId,
                scopeColumns(record.scope).scopeIdentityId,
              ),
              eq(outerFleetFacts.recordFamily, record.recordFamily),
              eq(outerFleetFacts.recordRef, record.recordRef),
            ),
          ),
        ]
        const recorded =
          recordSelectors.length === 0
            ? []
            : yield* database.db
                .select({
                  authorComputerId: outerFleetFacts.authorComputerId,
                  streamId: outerFleetFacts.streamId,
                  sequence: max(outerFleetFacts.streamSequence),
                })
                .from(outerFleetFacts)
                .where(and(context, or(...recordSelectors)))
                .groupBy(
                  outerFleetFacts.authorComputerId,
                  outerFleetFacts.streamId,
                )
        const positioned = yield* collectProjectionChunks(
          [...new Set([...named.values()].map(({ streamId }) => streamId))],
          (ids) =>
            database.db
              .select({
                authorComputerId: outerFleetFacts.authorComputerId,
                streamId: outerFleetFacts.streamId,
                sequence: max(outerFleetFacts.streamSequence),
              })
              .from(outerFleetFacts)
              .where(and(context, inArray(outerFleetFacts.streamId, ids)))
              .groupBy(
                outerFleetFacts.authorComputerId,
                outerFleetFacts.streamId,
              ),
        )
        const held = new Map(named)
        for (const row of [
          ...positioned.filter((row) => named.has(fleetHeldStreamKey(row))),
          ...recorded,
        ])
          if (row.sequence !== null)
            held.set(fleetHeldStreamKey(row), {
              authorComputerId: row.authorComputerId,
              streamId: row.streamId,
              sequence: Math.max(
                held.get(fleetHeldStreamKey(row))?.sequence ?? 0,
                row.sequence,
              ),
            })
        return yield* Schema.decodeUnknownEffect(FleetHeldStreamsSchema)(
          [...held.values()].toSorted((left, right) =>
            fleetHeldStreamKey(left) < fleetHeldStreamKey(right) ? -1 : 1,
          ),
        ).pipe(
          Effect.mapError((cause) =>
            failure(
              "identity_divergence",
              "Held fleet streams do not form an exact ordered set.",
              { cause },
            ),
          ),
        )
      }),
    )
  const readHeldStreams: FleetFactRepositoryApi["readHeldStreams"] = (input) =>
    input.spaceFolders !== undefined || (input.records ?? []).length > 0
      ? heldStreamsNow(input)
      : Effect.gen(function* () {
          const owner = fleetOwnerRefId(input.owner)
          const key = canonicalJson([owner, input.streams ?? []])
          const kept = yield* heldTrustStreams.recall(key)
          if (Option.isSome(kept)) return kept.value
          const clock = writeClockOf(database)
          const startedAt = clock.generation
          const held = yield* heldStreamsNow(input)
          if (
            lastWrittenAt(clock, HELD_STREAM_TABLES) <= startedAt &&
            !pendingWritesReach(database, HELD_STREAM_TABLES)
          )
            yield* heldTrustStreams.retain(key, owner, held)
          return held
        })

  const mergeAdmittedFrontiers: FleetFactRepositoryApi["mergeAdmittedFrontiers"] =
    (input) =>
      repositoryBoundary(
        withSqliteTransaction(
          Effect.gen(function* () {
            const ids = [...new Set(input.frontierIds)].sort()
            if (ids.length < 1 || ids.length > 256)
              return yield* Effect.fail(
                failure(
                  "admission_refused",
                  "A merged receive frontier requires one bounded set of exact admitted source frontiers.",
                ),
              )
            const views = yield* Effect.forEach(ids, (frontierId) =>
              resolveFrontier({ frontierId }),
            )
            const first = views[0]
            if (first === undefined)
              return yield* Effect.fail(
                failure(
                  "projection_missing",
                  "Merged receive frontiers require an admitted source.",
                ),
              )
            const envelopes = new Map(
              views.flatMap((view) =>
                view.facts.map(
                  (fact) => [fact.envelope.factId, fact.envelope] as const,
                ),
              ),
            )
            const streams = new Map<
              string,
              FleetFactFrontier["streams"][number]
            >()
            const streamAuthors = new Map<string, string>()
            for (const view of views) {
              if (
                view.gaps.length > 0 ||
                !scopeMatches(view.frontier.scope, first.frontier.scope) ||
                view.frontier.lawFrontierDigest !==
                  first.frontier.lawFrontierDigest ||
                view.frontier.entitlementFrontierDigest !==
                  first.frontier.entitlementFrontierDigest ||
                view.frontier.observedAt > input.observedAt
              )
                return yield* Effect.fail(
                  failure(
                    "identity_divergence",
                    "A receive frontier can only merge complete prefixes under the exact same scope and law authority.",
                  ),
                )
              for (const fact of view.facts)
                if (
                  canonicalJson(fact.envelope.payload.author.owner) !==
                  canonicalJson(input.context)
                )
                  return yield* Effect.fail(
                    failure(
                      "identity_divergence",
                      "A receive frontier cannot merge foreign owner facts.",
                    ),
                  )
              for (const stream of view.frontier.streams) {
                if (stream.contiguousFact === null) continue
                const head = envelopes.get(stream.contiguousFact.factId)
                if (
                  head === undefined ||
                  head.payloadDigest !== stream.contiguousFact.payloadDigest ||
                  head.payload.stream.sequence !== stream.contiguousSequence ||
                  head.payload.stream.streamId !== stream.streamId
                )
                  return yield* Effect.fail(
                    failure(
                      "causal_gap",
                      "A receive frontier cannot claim an unavailable exact contiguous head.",
                    ),
                  )
                const streamAuthor = canonicalJson([
                  head.payload.author.principalId,
                  authorComputerId(head),
                ])
                const heldBy = streamAuthors.get(stream.streamId)
                if (heldBy !== undefined && heldBy !== streamAuthor)
                  return yield* Effect.fail(
                    failure(
                      "identity_divergence",
                      "A merged receive frontier holds one author per stream, so each author's receive frontier is merged separately.",
                    ),
                  )
                streamAuthors.set(stream.streamId, streamAuthor)
                const prior = streams.get(stream.streamId)
                if (
                  prior !== undefined &&
                  prior.contiguousFact !== null &&
                  prior.contiguousFact.factId !== stream.contiguousFact.factId
                ) {
                  const later =
                    prior.contiguousSequence > stream.contiguousSequence
                      ? prior
                      : stream
                  const earlier = later === prior ? stream : prior
                  const closure = yield* loadCausalClosure(
                    [{ factId: later.contiguousFact!.factId }],
                    new Map(),
                  )
                  if (!closure.has(earlier.contiguousFact!.factId))
                    return yield* Effect.fail(
                      failure(
                        "author_sequence_conflict",
                        "A merged receive frontier cannot hide incomparable or forked author prefixes.",
                      ),
                    )
                }
                if (
                  prior === undefined ||
                  stream.contiguousSequence > prior.contiguousSequence
                )
                  streams.set(stream.streamId, stream)
              }
            }
            const ordered = [...streams.values()].sort((left, right) =>
              left.streamId.localeCompare(right.streamId),
            )
            const admittedSetDigest = yield* crypto.sha256(
              new TextEncoder().encode(
                canonicalJson(
                  ordered.map(({ streamId, contiguousFact }) => ({
                    streamId,
                    factId: contiguousFact?.factId ?? null,
                  })),
                ),
              ),
            )
            const body = yield* decodeFleetFactFrontier({
              ...first.frontier,
              sourceComputer: input.sourceComputer,
              streams: ordered,
              gaps: [],
              admittedSetDigest,
              observedAt: input.observedAt,
              frontierId: `sha256:${"0".repeat(64)}`,
            })
            const frontierId = yield* crypto.sha256(
              yield* canonicalFleetFactFrontierIdentityBytes(body),
            )
            const frontier = { ...body, frontierId }
            const frontierJson = storedFrontierJson(frontier)
            const existing = yield* database.db
              .select()
              .from(outerFleetFactFrontiers)
              .where(eq(outerFleetFactFrontiers.frontierId, frontierId))
              .get()
            if (existing !== undefined) {
              if (existing.frontierJson !== frontierJson)
                return yield* Effect.fail(
                  failure(
                    "identity_divergence",
                    "A merged receive frontier cannot change content-addressed bytes.",
                  ),
                )
              return frontier
            }
            if (
              frontier.scope.kind === "context" ||
              frontier.scope.kind === "collective"
            )
              yield* settleLawOwner(
                frontier.lawFrontierDigest,
                fleetOwnerRefId(input.context),
              )
            yield* database.db
              .insert(outerFleetFactFrontiers)
              .values({
                frontierId,
                contextIdentityId:
                  input.context.kind === "context_identity"
                    ? input.context.contextIdentityId
                    : input.context.collectiveContextId,
                ...scopeColumns(frontier.scope),
                sourceComputerId: input.sourceComputer.computerId,
                lawFrontierDigest: frontier.lawFrontierDigest,
                entitlementFrontierDigest: frontier.entitlementFrontierDigest,
                admittedSetDigest,
                frontierJson,
                observedAt: input.observedAt,
              })
              .run()
            yield* database.db
              .insert(outerFleetMergedFrontiers)
              .values({ frontierId, sourceFrontierIdsJson: canonicalJson(ids) })
              .run()
            const memberIds = ordered.flatMap((stream) =>
              stream.contiguousFact === null
                ? []
                : [stream.contiguousFact.factId],
            )
            const closures = yield* factClosuresOf(memberIds)
            const members = memberIds.flatMap((factId) => {
              const closure = closures.get(factId)
              return closure === undefined
                ? []
                : [
                    {
                      frontierId,
                      factId,
                      closure: writeStoredFactClosure({
                        at: closure.at,
                        height: closure.height,
                        depth: 0,
                        base: null,
                        added: closure.vector,
                      }),
                    },
                  ]
            })
            if (members.length !== memberIds.length)
              return yield* Effect.fail(
                failure(
                  "projection_missing",
                  "A merged receive frontier names a fact without a stored closure.",
                ),
              )
            if (members.length > 0)
              yield* database.db
                .insert(outerFleetFactFrontierMembers)
                .values(members)
                .run()
            return frontier
          }),
          database,
        ),
      )

  const causalParentIds = (envelope: FleetFactEnvelope) =>
    [
      ...envelope.payload.causalParents.map(({ factId }) => factId),
      ...(envelope.payload.stream.previousFact
        ? [envelope.payload.stream.previousFact.factId]
        : []),
    ].filter((factId, index, values) => values.indexOf(factId) === index)

  const frontierRow = (input: {
    readonly frontier: FleetFactFrontier
    readonly context: FleetOwnerRef
    readonly lawFrontierDigest: string
  }) =>
    ({
      frontierId: input.frontier.frontierId,
      contextIdentityId: fleetOwnerRefId(input.context),
      ...scopeColumns(input.frontier.scope),
      sourceComputerId: input.frontier.sourceComputer.computerId,
      lawFrontierDigest: input.lawFrontierDigest,
      entitlementFrontierDigest: input.frontier.entitlementFrontierDigest,
      admittedSetDigest: input.frontier.admittedSetDigest,
      frontierJson: storedFrontierJson(input.frontier),
      observedAt: input.frontier.observedAt,
    }) satisfies typeof outerFleetFactFrontiers.$inferSelect

  const insertFrontier = (input: {
    readonly frontier: FleetFactFrontier
    readonly context: FleetOwnerRef
    readonly lawFrontierDigest: string
  }) =>
    database.db.insert(outerFleetFactFrontiers).values(frontierRow(input)).run()

  const entitlementsRecorded = new Set<string>()
  const entitlementOf = (input: {
    readonly envelope: FleetFactEnvelope
    readonly context: FleetOwnerRef
    readonly lawFrontierDigest: string
  }) => {
    const entitlement = input.envelope.payload.entitlement
    const contextIdentityId = fleetOwnerRefId(input.context)
    return {
      key: entitlementKey({
        contextIdentityId,
        entitlementId: entitlement.entitlementId,
        entitlementRevision: entitlement.revision,
        entitlementDigest: entitlement.entitlementDigest,
      }),
      row: {
        contextIdentityId,
        entitlementId: entitlement.entitlementId,
        entitlementRevision: entitlement.revision,
        entitlementDigest: entitlement.entitlementDigest,
        ...scopeColumns(input.envelope.payload.scope),
        lawFrontierDigest: input.lawFrontierDigest,
        revocationFrontierDigest: entitlement.revocationFrontierDigest,
      } satisfies typeof outerFleetFactEntitlements.$inferInsert,
    }
  }
  const entitlementRemembered = (key: string) =>
    afterSqliteTransactionCommit(
      Effect.sync(() => {
        if (entitlementsRecorded.size >= ENTITLEMENTS_REMEMBERED)
          entitlementsRecorded.clear()
        entitlementsRecorded.add(key)
      }),
      database,
      `fleet-fact-entitlement:${key}`,
    )
  const recordEntitlement = (input: {
    readonly envelope: FleetFactEnvelope
    readonly context: FleetOwnerRef
    readonly lawFrontierDigest: string
  }) => {
    const { key, row } = entitlementOf(input)
    if (entitlementsRecorded.has(key)) return Effect.void
    return database.db
      .insert(outerFleetFactEntitlements)
      .values(row)
      .onConflictDoNothing()
      .run()
      .pipe(Effect.andThen(entitlementRemembered(key)))
  }

  type FactRowInput = {
    readonly envelope: FleetFactEnvelope
    readonly envelopeJson?: string
    readonly frontier: FleetFactFrontier
    readonly context: FleetOwnerRef
    readonly identity: FleetCertifiedComputerAuthorIdentity
    readonly lawFrontierDigest: string
    readonly admittedAt: string
    readonly journalValue?: FleetFactJsonValue
  }

  const factNotes = (input: FactRowInput) => {
    const { envelope } = input
    const { scopeKind, scopeIdentityId } = scopeColumns(envelope.payload.scope)
    const channel = journalKindChannel(envelope.payload.recordRef, [
      envelope.payload.recordSchemaVersion,
    ])
    return Effect.sync(() =>
      noteFactAdmitted(
        database,
        scopeIdentityId,
        envelope.payload.recordFamily,
      ),
    ).pipe(
      Effect.andThen(noteAccountCustodyFact(database, envelope)),
      Effect.andThen(
        channel === undefined
          ? Effect.void
          : journalScopeChanged(
              database,
              scopeKind,
              scopeIdentityId,
              channel,
              envelope.payload.recordFamily,
            ),
      ),
      Effect.andThen(
        envelope.payload.recordFamily === "seat" &&
          input.identity.author.computer.computerId === localComputerId
          ? Effect.void
          : noteLaterFact(
              database,
              { scopeKind, scopeIdentityId },
              input.lawFrontierDigest,
            ),
      ),
    )
  }

  const insertFact = (input: FactRowInput) =>
    database.db
      .insert(outerFleetFacts)
      .values(factRow(input))
      .run()
      .pipe(
        Effect.tap(() => recordEntitlement(input)),
        Effect.tap(() => factNotes(input)),
      )

  const factRow = (input: FactRowInput) => {
    const { envelope } = input
    return {
      factId: envelope.factId,
      payloadDigest: envelope.payloadDigest,
      contextIdentityId: fleetOwnerRefId(input.context),
      ...scopeColumns(envelope.payload.scope),
      recordFamily: envelope.payload.recordFamily,
      recordSchemaVersion: envelope.payload.recordSchemaVersion,
      recordRef: envelope.payload.recordRef,
      authorPrincipalId: input.identity.author.principalId,
      authorComputerId: input.identity.author.computer.computerId,
      streamId: envelope.payload.stream.streamId,
      streamSequence: envelope.payload.stream.sequence,
      previousFactId: envelope.payload.stream.previousFact?.factId ?? null,
      ...seatLineageOf(envelope),
      lawFrontierDigest: input.lawFrontierDigest,
      entitlementId: envelope.payload.entitlement.entitlementId,
      entitlementRevision: envelope.payload.entitlement.revision,
      entitlementDigest: envelope.payload.entitlement.entitlementDigest,
      entitlementFrontierDigest: input.frontier.entitlementFrontierDigest,
      revocationFrontierDigest:
        envelope.payload.entitlement.revocationFrontierDigest,
      retentionClass: envelope.payload.retention.class,
      retentionPolicyId: envelope.payload.retention.policyId,
      retentionRevision: envelope.payload.retention.revision,
      retentionPolicyDigest: envelope.payload.retention.policyDigest,
      requiredDurableCopies: envelope.payload.retention.requiredDurableCopies,
      envelopeJson: input.envelopeJson ?? storedFleetFactEnvelopeJson(envelope),
      commandId: commandIdOf(envelope),
      rootId: rootIdOf(envelope, input.journalValue),
      valueRef: valueRefOf(envelope),
      admittedAt: input.admittedAt,
    } satisfies typeof outerFleetFacts.$inferInsert
  }

  const preparedFactInsert = database.db
    .insert(outerFleetFacts)
    .values({
      factId: sql.placeholder("factId"),
      payloadDigest: sql.placeholder("payloadDigest"),
      contextIdentityId: sql.placeholder("contextIdentityId"),
      scopeKind: sql.placeholder("scopeKind"),
      scopeIdentityId: sql.placeholder("scopeIdentityId"),
      recordFamily: sql.placeholder("recordFamily"),
      recordSchemaVersion: sql.placeholder("recordSchemaVersion"),
      recordRef: sql.placeholder("recordRef"),
      authorPrincipalId: sql.placeholder("authorPrincipalId"),
      authorComputerId: sql.placeholder("authorComputerId"),
      streamId: sql.placeholder("streamId"),
      streamSequence: sql.placeholder("streamSequence"),
      previousFactId: sql.placeholder("previousFactId"),
      seatRecoveryGeneration: sql.placeholder("seatRecoveryGeneration"),
      seatEpoch: sql.placeholder("seatEpoch"),
      lawFrontierDigest: sql.placeholder("lawFrontierDigest"),
      entitlementId: sql.placeholder("entitlementId"),
      entitlementRevision: sql.placeholder("entitlementRevision"),
      entitlementDigest: sql.placeholder("entitlementDigest"),
      entitlementFrontierDigest: sql.placeholder("entitlementFrontierDigest"),
      revocationFrontierDigest: sql.placeholder("revocationFrontierDigest"),
      retentionClass: sql.placeholder("retentionClass"),
      retentionPolicyId: sql.placeholder("retentionPolicyId"),
      retentionRevision: sql.placeholder("retentionRevision"),
      retentionPolicyDigest: sql.placeholder("retentionPolicyDigest"),
      requiredDurableCopies: sql.placeholder("requiredDurableCopies"),
      envelopeJson: sql.placeholder("envelopeJson"),
      commandId: sql.placeholder("commandId"),
      rootId: sql.placeholder("rootId"),
      valueRef: sql.placeholder("valueRef"),
      admittedAt: sql.placeholder("admittedAt"),
    })
    .prepare()

  const preparedEdgeInserts = Array.from(
    { length: PREPARED_EDGE_ROWS },
    (_, index) =>
      database.db
        .insert(outerFleetFactCausalEdges)
        .values(
          Array.from({ length: index + 1 }, (_, row) => ({
            factId: sql.placeholder(`factId${row}`),
            parentFactId: sql.placeholder(`parentFactId${row}`),
          })),
        )
        .prepare(),
  )
  const preparedEdgeInsert = (rows: number) => preparedEdgeInserts[rows - 1]

  const authorSequenceRow = (input: {
    readonly envelope: FleetFactEnvelope
    readonly context: FleetOwnerRef
    readonly admittedAt: string
  }) => {
    const { envelope } = input
    return {
      contextIdentityId: fleetOwnerRefId(input.context),
      authorPrincipalId: envelope.payload.author.principalId,
      authorComputerId: authorComputerId(envelope),
      streamId: envelope.payload.stream.streamId,
      contiguousSequence: envelope.payload.stream.sequence,
      contiguousFactId: envelope.factId,
      updatedAt: input.admittedAt,
    } satisfies typeof outerFleetFactAuthorSequences.$inferSelect
  }

  const authorSequenceTarget = [
    outerFleetFactAuthorSequences.contextIdentityId,
    outerFleetFactAuthorSequences.authorPrincipalId,
    outerFleetFactAuthorSequences.authorComputerId,
    outerFleetFactAuthorSequences.streamId,
  ]

  const advanceAuthorSequence = (input: {
    readonly envelope: FleetFactEnvelope
    readonly context: FleetOwnerRef
    readonly admittedAt: string
  }) => {
    const row = authorSequenceRow(input)
    return database.db
      .insert(outerFleetFactAuthorSequences)
      .values(row)
      .onConflictDoUpdate({
        target: authorSequenceTarget,
        set: {
          contiguousSequence: row.contiguousSequence,
          contiguousFactId: row.contiguousFactId,
          updatedAt: row.updatedAt,
        },
      })
      .run()
  }

  const insertCausalEdges = (envelope: FleetFactEnvelope) => {
    const parents = causalParentIds(envelope)
    return parents.length === 0
      ? Effect.void
      : database.db
          .insert(outerFleetFactCausalEdges)
          .values(
            parents.map((parentFactId) => ({
              factId: envelope.factId,
              parentFactId,
            })),
          )
          .run()
          .pipe(Effect.asVoid)
  }

  const insertFrontierMember = (input: {
    readonly frontierId: string
    readonly factId: string
    readonly closure: StoredFactClosure
  }) =>
    database.db
      .insert(outerFleetFactFrontierMembers)
      .values({
        frontierId: input.frontierId,
        factId: input.factId,
        closure: writeStoredFactClosure(input.closure),
      })
      .run()

  const factStreamColumns = (input: {
    readonly envelope: FleetFactEnvelope
    readonly context: FleetOwnerRef
    readonly identity: FleetCertifiedComputerAuthorIdentity
  }): StreamColumns => ({
    contextIdentityId: fleetOwnerRefId(input.context),
    authorPrincipalId: input.identity.author.principalId,
    authorComputerId: input.identity.author.computer.computerId,
    streamId: input.envelope.payload.stream.streamId,
  })

  const ownStreamHeldHere = (envelope: FleetFactEnvelope) =>
    refuseOwnStreamHeldAhead(database, {
      contextIdentityId: fleetOwnerRefId(envelope.payload.author.owner),
      streamId: envelope.payload.stream.streamId,
      sequence: envelope.payload.stream.sequence,
    }).pipe(
      Effect.mapError((cause) =>
        cause._tag === "OwnSigningStoodDown"
          ? failure("copy_stood_down", cause.message, { cause })
          : failure("own_stream_behind", cause.message, { cause }),
      ),
    )

  const appendLocal: FleetFactRepositoryApi["appendLocal"] = (input) =>
    repositoryBoundary(
      withSqliteTransaction(
        Effect.gen(function* () {
          yield* ownStreamHeldHere(input.envelope)
          const { envelope, frontier } = input
          const lawFrontierDigest = frontier.lawFrontierDigest
          const factScope = scopeColumns(envelope.payload.scope)
          if (
            frontier.scope.kind === "context" ||
            frontier.scope.kind === "collective"
          )
            yield* settleLawOwner(
              lawFrontierDigest,
              fleetOwnerRefId(input.context),
            )
          yield* insertFrontier({
            frontier,
            context: input.context,
            lawFrontierDigest,
          })
          yield* insertFact({ ...input, lawFrontierDigest })
          yield* journalScopeChanged(
            database,
            factScope.scopeKind,
            factScope.scopeIdentityId,
            envelope.payload.recordRef,
            envelope.payload.recordFamily,
          )
          yield* advanceAuthorSequence(input)
          yield* insertCausalEdges(envelope)
          yield* insertFrontierMember({
            frontierId: frontier.frontierId,
            factId: envelope.factId,
            closure: yield* closureOfAdmission(
              envelope,
              factStreamColumns(input),
            ),
          })
          yield* noteAdmittedHere(database, envelope)
          yield* announceFleetChange(database, "local")
        }),
        database,
      ),
    )

  const storedAdmittedAt = (factId: string, batch?: FleetFactBatchReads) =>
    rememberedIn(
      batch?.stored,
      () => factId,
      database.db
        .select({ admittedAt: outerFleetFacts.admittedAt })
        .from(outerFleetFacts)
        .where(eq(outerFleetFacts.factId, factId))
        .limit(1)
        .get()
        .pipe(Effect.map((row) => row?.admittedAt)),
    )

  const positionKey = (envelope: FleetFactEnvelope) =>
    canonicalJson([
      fleetOwnerRefId(envelope.payload.author.owner),
      envelope.payload.author.principalId,
      authorComputerId(envelope),
      envelope.payload.stream.streamId,
      envelope.payload.stream.sequence,
    ])

  const factAtPosition = (
    envelope: FleetFactEnvelope,
    batch: FleetFactBatchReads | undefined,
  ) =>
    rememberedIn(
      batch?.positions,
      () => positionKey(envelope),
      database.db
        .select({ factId: outerFleetFacts.factId })
        .from(outerFleetFacts)
        .where(
          and(
            eq(
              outerFleetFacts.contextIdentityId,
              fleetOwnerRefId(envelope.payload.author.owner),
            ),
            eq(
              outerFleetFacts.authorPrincipalId,
              envelope.payload.author.principalId,
            ),
            eq(outerFleetFacts.authorComputerId, authorComputerId(envelope)),
            eq(outerFleetFacts.streamId, envelope.payload.stream.streamId),
            eq(
              outerFleetFacts.streamSequence,
              envelope.payload.stream.sequence,
            ),
          ),
        )
        .limit(1)
        .get()
        .pipe(Effect.map((row) => row?.factId)),
    )

  type AuthorSequenceRow = typeof outerFleetFactAuthorSequences.$inferSelect
  type FrontierHeld = Pick<
    typeof outerFleetFactFrontiers.$inferSelect,
    "contextIdentityId" | "frontierJson"
  >
  type EntitlementHeld = Pick<
    typeof outerFleetFactEntitlements.$inferSelect,
    | "scopeKind"
    | "scopeIdentityId"
    | "lawFrontierDigest"
    | "revocationFrontierDigest"
  >
  type MemberInput = {
    readonly frontierId: string
    readonly factId: string
    readonly closure: StoredFactClosure
  }
  type AdmissionLedger = {
    readonly storedAt: (
      factId: string,
    ) => Effect.Effect<string | undefined, FleetFactRepositoryError>
    readonly firstFrontierOf: (
      factId: string,
    ) => Effect.Effect<string | undefined, FleetFactRepositoryError>
    readonly factAt: (
      envelope: FleetFactEnvelope,
    ) => Effect.Effect<string | undefined, FleetFactRepositoryError>
    readonly parentsHeld: (
      factIds: ReadonlyArray<string>,
    ) => Effect.Effect<number, FleetFactRepositoryError>
    readonly streamHead: (
      columns: StreamColumns,
    ) => Effect.Effect<AuthorSequenceRow | undefined, FleetFactRepositoryError>
    readonly frontier: (
      frontierId: string,
    ) => Effect.Effect<FrontierHeld | undefined, FleetFactRepositoryError>
    readonly entitlement: (
      key: Parameters<typeof entitlementKey>[0],
    ) => Effect.Effect<EntitlementHeld | undefined, FleetFactRepositoryError>
    readonly closureOf: (
      envelope: FleetFactEnvelope,
      columns: StreamColumns,
    ) => Effect.Effect<StoredFactClosure, FleetFactRepositoryError>
    readonly addFrontier: (
      input: Parameters<typeof frontierRow>[0],
    ) => Effect.Effect<void, FleetFactRepositoryError>
    readonly addFact: (
      input: FactRowInput,
      noted: Effect.Effect<void, FleetFactRepositoryError>,
    ) => Effect.Effect<void, FleetFactRepositoryError>
    readonly advance: (
      input: Parameters<typeof authorSequenceRow>[0],
    ) => Effect.Effect<void, FleetFactRepositoryError>
    readonly addEdges: (
      envelope: FleetFactEnvelope,
    ) => Effect.Effect<void, FleetFactRepositoryError>
    readonly addMember: (
      input: MemberInput,
    ) => Effect.Effect<void, FleetFactRepositoryError>
    readonly settle: () => Effect.Effect<void, FleetFactRepositoryError>
    readonly settleFacts: () => Effect.Effect<void, FleetFactRepositoryError>
  }

  const readFirstFrontier = (factId: string) =>
    database.db
      .select({ frontierId: outerFleetFactFrontierMembers.frontierId })
      .from(outerFleetFactFrontierMembers)
      .where(eq(outerFleetFactFrontierMembers.factId, factId))
      .orderBy(asc(outerFleetFactFrontierMembers.frontierId))
      .limit(1)
      .get()
      .pipe(Effect.map((row) => row?.frontierId))
  const readParentsHeld = (factIds: ReadonlyArray<string>) =>
    database.db
      .select({ factId: outerFleetFacts.factId })
      .from(outerFleetFacts)
      .where(inArray(outerFleetFacts.factId, [...factIds]))
      .all()
      .pipe(Effect.map((rows) => rows.length))
  const readStreamHead = (columns: StreamColumns) =>
    database.db
      .select()
      .from(outerFleetFactAuthorSequences)
      .where(
        and(
          eq(
            outerFleetFactAuthorSequences.contextIdentityId,
            columns.contextIdentityId,
          ),
          eq(
            outerFleetFactAuthorSequences.authorPrincipalId,
            columns.authorPrincipalId,
          ),
          eq(
            outerFleetFactAuthorSequences.authorComputerId,
            columns.authorComputerId,
          ),
          eq(outerFleetFactAuthorSequences.streamId, columns.streamId),
        ),
      )
      .limit(1)
      .get()
  const readFrontierHeld = (frontierId: string) =>
    database.db
      .select()
      .from(outerFleetFactFrontiers)
      .where(eq(outerFleetFactFrontiers.frontierId, frontierId))
      .limit(1)
      .get()
  const entitlementHeldColumns = {
    scopeKind: outerFleetFactEntitlements.scopeKind,
    scopeIdentityId: outerFleetFactEntitlements.scopeIdentityId,
    lawFrontierDigest: outerFleetFactEntitlements.lawFrontierDigest,
    revocationFrontierDigest:
      outerFleetFactEntitlements.revocationFrontierDigest,
  }
  const readEntitlementHeld = (key: Parameters<typeof entitlementKey>[0]) =>
    database.db
      .select(entitlementHeldColumns)
      .from(outerFleetFactEntitlements)
      .where(
        and(
          eq(
            outerFleetFactEntitlements.contextIdentityId,
            key.contextIdentityId,
          ),
          eq(outerFleetFactEntitlements.entitlementId, key.entitlementId),
          eq(
            outerFleetFactEntitlements.entitlementRevision,
            key.entitlementRevision,
          ),
          eq(
            outerFleetFactEntitlements.entitlementDigest,
            key.entitlementDigest,
          ),
        ),
      )
      .get()

  const storeLedger = (
    batch: FleetFactBatchReads | undefined,
  ): AdmissionLedger => ({
    storedAt: (factId) => repositoryBoundary(storedAdmittedAt(factId, batch)),
    firstFrontierOf: (factId) => repositoryBoundary(readFirstFrontier(factId)),
    factAt: (envelope) => repositoryBoundary(factAtPosition(envelope, batch)),
    parentsHeld: (factIds) => repositoryBoundary(readParentsHeld(factIds)),
    streamHead: (columns) => repositoryBoundary(readStreamHead(columns)),
    frontier: (frontierId) => repositoryBoundary(readFrontierHeld(frontierId)),
    entitlement: (key) => repositoryBoundary(readEntitlementHeld(key)),
    closureOf: (envelope, columns) =>
      repositoryBoundary(closureOfAdmission(envelope, columns)),
    addFrontier: (input) => repositoryBoundary(insertFrontier(input)),
    addFact: (input, noted) =>
      repositoryBoundary(insertFact(input).pipe(Effect.andThen(noted))),
    advance: (input) => repositoryBoundary(advanceAuthorSequence(input)),
    addEdges: (envelope) => repositoryBoundary(insertCausalEdges(envelope)),
    addMember: (input) => repositoryBoundary(insertFrontierMember(input)),
    settle: () => Effect.void,
    settleFacts: () => Effect.void,
  })

  const inChunksOf = <A, B, E>(
    rows: ReadonlyArray<A>,
    size: number,
    write: (chunk: Array<A>) => Effect.Effect<B, E>,
  ) =>
    Effect.gen(function* () {
      for (let start = 0; start < rows.length; start += size)
        yield* write(rows.slice(start, start + size))
    })

  const streamColumnsKey = (columns: StreamColumns) =>
    canonicalJson([
      columns.contextIdentityId,
      columns.authorPrincipalId,
      columns.authorComputerId,
      columns.streamId,
    ])

  const streamColumnsWhere = (
    table:
      | typeof outerFleetFacts
      | typeof outerFleetFactAuthorSequences
      | typeof outerFleetFactStreams
      | typeof outerFleetFactEquivocations,
    streams: ReadonlyArray<StreamColumns>,
  ) => {
    const rows = [
      ...new Map(
        streams.map((stream) => [streamColumnsKey(stream), stream] as const),
      ).values(),
    ]
    return rows.length === 0
      ? sql`0`
      : sql`(${table.contextIdentityId}, ${table.authorPrincipalId}, ${table.authorComputerId}, ${table.streamId}) in (values ${sql.join(
          rows.map(
            (stream) =>
              sql`(${stream.contextIdentityId}, ${stream.authorPrincipalId}, ${stream.authorComputerId}, ${stream.streamId})`,
          ),
          sql`, `,
        )})`
  }

  const streamPositionsWhere = (
    positions: ReadonlyArray<
      StreamColumns & { readonly streamSequence: number }
    >,
  ) => {
    const rows = [
      ...new Map(
        positions.map((position) => [positionOf(position), position] as const),
      ).values(),
    ]
    return rows.length === 0
      ? sql`0`
      : sql`(${outerFleetFacts.contextIdentityId}, ${outerFleetFacts.authorPrincipalId}, ${outerFleetFacts.authorComputerId}, ${outerFleetFacts.streamId}, ${outerFleetFacts.streamSequence}) in (values ${sql.join(
          rows.map(
            (position) =>
              sql`(${position.contextIdentityId}, ${position.authorPrincipalId}, ${position.authorComputerId}, ${position.streamId}, ${position.streamSequence})`,
          ),
          sql`, `,
        )})`
  }

  const envelopeStream = (envelope: FleetFactEnvelope): StreamColumns => ({
    contextIdentityId: fleetOwnerRefId(envelope.payload.author.owner),
    authorPrincipalId: envelope.payload.author.principalId,
    authorComputerId: authorComputerId(envelope),
    streamId: envelope.payload.stream.streamId,
  })

  const admissionHead = (
    envelope: FleetFactEnvelope,
    context: FleetOwnerRef,
  ): StreamColumns => ({
    ...envelopeStream(envelope),
    contextIdentityId: fleetOwnerRefId(context),
  })

  const rememberStored = (
    factIds: ReadonlyArray<string>,
    batch: FleetFactBatchReads,
  ) =>
    Effect.gen(function* () {
      const unknown = distinct(factIds).filter(
        (factId) => !batch.stored.has(factId),
      )
      if (unknown.length === 0) return
      const rows = yield* collectProjectionChunks(unknown, (ids) =>
        database.db
          .select({
            factId: outerFleetFacts.factId,
            admittedAt: outerFleetFacts.admittedAt,
          })
          .from(outerFleetFacts)
          .where(inArray(outerFleetFacts.factId, ids))
          .all(),
      )
      const found = new Map(rows.map((row) => [row.factId, row.admittedAt]))
      for (const factId of unknown)
        batch.stored.set(factId, { value: found.get(factId) })
    })

  const prefetchJudgements = (
    inputs: ReadonlyArray<FleetFactAdmissionInput>,
    batch: FleetFactBatchReads,
  ) =>
    Effect.gen(function* () {
      const envelopes: Array<FleetFactEnvelope> = []
      for (const input of inputs) {
        const decoded = yield* decodeFleetFactEnvelope(input.envelope).pipe(
          Effect.option,
        )
        if (decoded._tag === "Some") envelopes.push(decoded.value)
      }
      const positions = yield* rememberStoredAndPositions(envelopes, batch)
      const valueRefs: Array<string> = []
      for (const envelope of envelopes) {
        const entry = yield* decodeJournalEntryHeader(envelope).pipe(
          Effect.option,
        )
        if (entry._tag === "Some" && entry.value.valueRef !== undefined)
          valueRefs.push(entry.value.valueRef)
      }
      const unread = distinct(valueRefs).filter(
        (valueRef) => !batch.values.has(valueRef),
      )
      if (unread.length > 0) {
        const objects = new Map(
          (yield* exportJournalContent({ database, digests: unread })).map(
            (object) => [object.digest, object] as const,
          ),
        )
        for (const valueRef of unread)
          batch.values.set(valueRef, { value: objects.get(valueRef) })
      }
      return positions
    })

  const positionOf = (
    row: StreamColumns & { readonly streamSequence: number },
  ) =>
    canonicalJson([
      row.contextIdentityId,
      row.authorPrincipalId,
      row.authorComputerId,
      row.streamId,
      row.streamSequence,
    ])

  const rememberStoredAndPositions = (
    envelopes: ReadonlyArray<FleetFactEnvelope>,
    batch: FleetFactBatchReads,
  ) =>
    Effect.gen(function* () {
      const unknown = distinct(
        envelopes.flatMap((envelope) => [
          envelope.factId,
          ...causalParentIds(envelope),
        ]),
      ).filter((factId) => !batch.stored.has(factId))
      const wanted = new Set(
        envelopes.map((envelope) =>
          positionOf({
            ...envelopeStream(envelope),
            streamSequence: envelope.payload.stream.sequence,
          }),
        ),
      )
      const atPositions =
        envelopes.length === 0
          ? undefined
          : streamPositionsWhere(
              envelopes.map((envelope) => ({
                ...envelopeStream(envelope),
                streamSequence: envelope.payload.stream.sequence,
              })),
            )
      const chunks: Array<Array<string>> = []
      for (
        let start = 0;
        start < unknown.length;
        start += PEER_BATCH_STORED_READ
      )
        chunks.push(unknown.slice(start, start + PEER_BATCH_STORED_READ))
      if (chunks.length === 0) chunks.push([])
      const found = new Map<string, string>()
      const hits: Array<string> = []
      for (const [index, ids] of chunks.entries()) {
        const where = or(
          ids.length === 0 ? undefined : inArray(outerFleetFacts.factId, ids),
          index === 0 ? atPositions : undefined,
        )
        if (where === undefined) continue
        for (const row of yield* database.db
          .select({
            factId: outerFleetFacts.factId,
            admittedAt: outerFleetFacts.admittedAt,
            contextIdentityId: outerFleetFacts.contextIdentityId,
            authorPrincipalId: outerFleetFacts.authorPrincipalId,
            authorComputerId: outerFleetFacts.authorComputerId,
            streamId: outerFleetFacts.streamId,
            streamSequence: outerFleetFacts.streamSequence,
          })
          .from(outerFleetFacts)
          .where(where)
          .all()) {
          found.set(row.factId, row.admittedAt)
          if (wanted.has(positionOf(row))) hits.push(row.factId)
        }
      }
      for (const factId of unknown)
        batch.stored.set(factId, { value: found.get(factId) })
      const positions = new Map<string, typeof outerFleetFacts.$inferSelect>()
      if (hits.length > 0)
        for (const row of yield* collectProjectionChunks(hits, (ids) =>
          database.db
            .select()
            .from(outerFleetFacts)
            .where(inArray(outerFleetFacts.factId, ids))
            .all(),
        ))
          positions.set(positionOf(row), row)
      return positions
    })

  const prefetchQuarantines = (
    envelopes: ReadonlyArray<FleetFactEnvelope>,
    batch: FleetFactBatchReads,
  ) =>
    Effect.gen(function* () {
      const unknown = new Map<string, StreamColumns>()
      for (const envelope of envelopes) {
        const stream = envelopeStream(envelope)
        const key = streamColumnsKey(stream)
        if (!batch.quarantines.has(key)) unknown.set(key, stream)
      }
      if (unknown.size === 0) return
      const first = new Map<
        string,
        typeof outerFleetFactEquivocations.$inferSelect
      >()
      for (const row of yield* database.db
        .select()
        .from(outerFleetFactEquivocations)
        .where(
          streamColumnsWhere(outerFleetFactEquivocations, [
            ...unknown.values(),
          ]),
        )
        .orderBy(
          asc(outerFleetFactEquivocations.fromSequence),
          asc(outerFleetFactEquivocations.evidenceId),
        )
        .all()) {
        const key = streamColumnsKey(row)
        if (!first.has(key)) first.set(key, row)
      }
      for (const key of unknown.keys())
        batch.quarantines.set(key, { value: first.get(key) })
    })

  type PeerBatchHeld = {
    readonly heads: Map<string, AuthorSequenceRow | undefined>
    readonly frontiers: Map<string, FrontierHeld | undefined>
    readonly entitlements: Map<string, EntitlementHeld | undefined>
    readonly firstFrontiers: Map<string, string | undefined>
    readonly closures: Map<string, FactClosure>
    readonly streamNumbers: Map<string, number>
  }

  const prefetchRecords = (
    admissions: ReadonlyArray<
      Pick<
        Effect.Success<ReturnType<typeof validatedAdmission>>,
        "envelope" | "frontier" | "context" | "identity"
      >
    >,
    batch: FleetFactBatchReads,
  ) =>
    Effect.gen(function* () {
      const held: PeerBatchHeld = {
        heads: new Map(),
        frontiers: new Map(),
        entitlements: new Map(),
        firstFrontiers: new Map(),
        closures: new Map(),
        streamNumbers: new Map(),
      }
      if (admissions.length === 0) return held
      const isStored = (factId: string) =>
        batch.stored.get(factId)?.value !== undefined
      const fresh = admissions.filter(
        (admission) => !isStored(admission.envelope.factId),
      )
      const replayed = distinct(
        admissions
          .filter((admission) => isStored(admission.envelope.factId))
          .map((admission) => admission.envelope.factId),
      )
      const heads = admissions.map((admission) =>
        admissionHead(admission.envelope, admission.context),
      )
      for (const key of heads.map(streamColumnsKey))
        held.heads.set(key, undefined)
      for (const row of yield* database.db
        .select()
        .from(outerFleetFactAuthorSequences)
        .where(streamColumnsWhere(outerFleetFactAuthorSequences, heads))
        .all()) {
        const key = streamColumnsKey(row)
        if (held.heads.has(key)) held.heads.set(key, row)
      }
      const frontierIds = distinct(
        admissions.map((admission) => admission.frontier.frontierId),
      )
      for (const frontierId of frontierIds)
        held.frontiers.set(frontierId, undefined)
      for (const row of yield* collectProjectionChunks(frontierIds, (ids) =>
        database.db
          .select({
            frontierId: outerFleetFactFrontiers.frontierId,
            contextIdentityId: outerFleetFactFrontiers.contextIdentityId,
            frontierJson: outerFleetFactFrontiers.frontierJson,
          })
          .from(outerFleetFactFrontiers)
          .where(inArray(outerFleetFactFrontiers.frontierId, ids))
          .all(),
      ))
        held.frontiers.set(row.frontierId, row)
      const entitlements = admissions.map((admission) => ({
        contextIdentityId: fleetOwnerRefId(admission.context),
        entitlementId: admission.envelope.payload.entitlement.entitlementId,
        entitlementRevision: admission.envelope.payload.entitlement.revision,
        entitlementDigest:
          admission.envelope.payload.entitlement.entitlementDigest,
      }))
      for (const key of entitlements) {
        const id = entitlementKey(key)
        if (held.entitlements.has(id)) continue
        const row = yield* keptEntitlements(database).read(
          id,
          "",
          readEntitlementHeld(key).pipe(Effect.map((found) => found ?? null)),
        )
        held.entitlements.set(id, row ?? undefined)
      }
      if (replayed.length > 0) {
        for (const factId of replayed)
          held.firstFrontiers.set(factId, undefined)
        for (const row of yield* collectProjectionChunks(replayed, (ids) =>
          database.db
            .select({
              factId: outerFleetFactFrontierMembers.factId,
              frontierId: outerFleetFactFrontierMembers.frontierId,
            })
            .from(outerFleetFactFrontierMembers)
            .where(inArray(outerFleetFactFrontierMembers.factId, ids))
            .orderBy(asc(outerFleetFactFrontierMembers.frontierId))
            .all(),
        )) {
          const first = held.firstFrontiers.get(row.factId)
          if (first === undefined || row.frontierId < first)
            held.firstFrontiers.set(row.factId, row.frontierId)
        }
      }
      if (fresh.length === 0) return held
      const streams = new Map(
        fresh.map((admission) => {
          const columns = factStreamColumns(admission)
          return [streamKey(columns), columns] as const
        }),
      )
      const unnumbered = new Map<string, StreamColumns>()
      for (const [key, columns] of streams) {
        const known = streamNumbers.get(key)
        if (known === undefined) unnumbered.set(key, columns)
        else held.streamNumbers.set(key, known)
      }
      if (unnumbered.size > 0) {
        for (const row of yield* database.db
          .select()
          .from(outerFleetFactStreams)
          .where(
            streamColumnsWhere(outerFleetFactStreams, [...unnumbered.values()]),
          )
          .all()) {
          const key = streamKey(row)
          if (unnumbered.delete(key))
            held.streamNumbers.set(key, row.streamNumber)
        }
        if (unnumbered.size > 0)
          for (const row of yield* database.db
            .insert(outerFleetFactStreams)
            .values(
              [...unnumbered.values()].map((columns) => ({
                contextIdentityId: columns.contextIdentityId,
                authorPrincipalId: columns.authorPrincipalId,
                authorComputerId: columns.authorComputerId,
                streamId: columns.streamId,
              })),
            )
            .returning()
            .all())
            held.streamNumbers.set(streamKey(row), row.streamNumber)
        const numbered = new Map(held.streamNumbers)
        yield* keepOnceCommitted(() => {
          for (const [key, streamNumber] of numbered) {
            if (streamNumbers.size >= FACT_STREAMS_KEPT) streamNumbers.clear()
            streamNumbers.set(key, streamNumber)
          }
        })
      }
      const parents = distinct(
        fresh.flatMap((admission) => causalParentIds(admission.envelope)),
      ).filter(isStored)
      if (parents.length > 0)
        for (const [factId, closure] of yield* factClosuresOf(parents))
          held.closures.set(factId, closure)
      return held
    })

  const peerBatchLedger = (
    batch: FleetFactBatchReads,
    held: PeerBatchHeld,
  ): AdmissionLedger => {
    const frontiers: Array<typeof outerFleetFactFrontiers.$inferSelect> = []
    const facts: Array<{
      readonly row: ReturnType<typeof factRow>
      readonly noted: Effect.Effect<void, FleetFactRepositoryError>
    }> = []
    const entitlements = new Map<
      string,
      typeof outerFleetFactEntitlements.$inferInsert
    >()
    const heads = new Map<string, AuthorSequenceRow>()
    const edges: Array<typeof outerFleetFactCausalEdges.$inferInsert> = []
    const members: Array<typeof outerFleetFactFrontierMembers.$inferInsert> = []
    const known = <A, E>(
      memo: Map<string, A | undefined>,
      key: string,
      read: Effect.Effect<A | undefined, E>,
    ) =>
      memo.has(key)
        ? Effect.succeed(memo.get(key))
        : repositoryBoundary(
            read.pipe(
              Effect.tap((value) => Effect.sync(() => memo.set(key, value))),
            ),
          )
    const settleFacts = Effect.gen(function* () {
      if (facts.length === 0) return
      const settling = facts.splice(0, facts.length)
      const only = settling.length === 1 ? settling[0] : undefined
      if (only !== undefined) yield* preparedFactInsert.run(only.row)
      else
        yield* inChunksOf(settling, PEER_BATCH_FACT_ROWS, (chunk) =>
          database.db
            .insert(outerFleetFacts)
            .values(chunk.map(({ row }) => row))
            .run(),
        )
      for (const { noted } of settling) yield* noted
    })
    const settleEdges = Effect.gen(function* () {
      if (edges.length === 0) return
      const settling = edges.splice(0, edges.length)
      const prepared = preparedEdgeInsert(settling.length)
      if (prepared !== undefined)
        yield* prepared.run(
          Object.fromEntries(
            settling.flatMap((edge, index) => [
              [`factId${index}`, edge.factId],
              [`parentFactId${index}`, edge.parentFactId],
            ]),
          ),
        )
      else
        yield* inChunksOf(settling, PEER_BATCH_ROWS, (chunk) =>
          database.db.insert(outerFleetFactCausalEdges).values(chunk).run(),
        )
    })
    const settleAll = Effect.gen(function* () {
      if (frontiers.length > 0)
        yield* inChunksOf(
          frontiers.splice(0, frontiers.length),
          PEER_BATCH_ROWS,
          (chunk) =>
            database.db.insert(outerFleetFactFrontiers).values(chunk).run(),
        )
      yield* settleFacts
      yield* settleEdges
      if (entitlements.size > 0) {
        const recorded = [...entitlements]
        entitlements.clear()
        yield* inChunksOf(recorded, PEER_BATCH_ROWS, (chunk) =>
          database.db
            .insert(outerFleetFactEntitlements)
            .values(chunk.map(([, row]) => row))
            .onConflictDoNothing()
            .run(),
        )
        for (const [key] of recorded) yield* entitlementRemembered(key)
      }
      if (heads.size > 0) {
        const advanced = [...heads.values()]
        heads.clear()
        yield* inChunksOf(advanced, PEER_BATCH_ROWS, (chunk) =>
          database.db
            .insert(outerFleetFactAuthorSequences)
            .values(chunk)
            .onConflictDoUpdate({
              target: authorSequenceTarget,
              set: {
                contiguousSequence: sql`excluded.contiguous_sequence`,
                contiguousFactId: sql`excluded.contiguous_fact_id`,
                updatedAt: sql`excluded.updated_at`,
              },
            })
            .run(),
        )
      }
      if (members.length > 0)
        yield* inChunksOf(
          members.splice(0, members.length),
          PEER_BATCH_ROWS,
          (chunk) =>
            database.db
              .insert(outerFleetFactFrontierMembers)
              .values(chunk)
              .run(),
        )
    })
    return {
      storedAt: (factId) => repositoryBoundary(storedAdmittedAt(factId, batch)),
      firstFrontierOf: (factId) =>
        known(held.firstFrontiers, factId, readFirstFrontier(factId)),
      factAt: (envelope) => repositoryBoundary(factAtPosition(envelope, batch)),
      parentsHeld: (factIds) =>
        repositoryBoundary(
          rememberStored(factIds, batch).pipe(
            Effect.map(
              () =>
                factIds.filter(
                  (factId) => batch.stored.get(factId)?.value !== undefined,
                ).length,
            ),
          ),
        ),
      streamHead: (columns) =>
        known(held.heads, streamColumnsKey(columns), readStreamHead(columns)),
      frontier: (frontierId) =>
        known(held.frontiers, frontierId, readFrontierHeld(frontierId)),
      entitlement: (key) =>
        known(held.entitlements, entitlementKey(key), readEntitlementHeld(key)),
      closureOf: (envelope, columns) =>
        repositoryBoundary(
          Effect.gen(function* () {
            const parentIds = causalParentIds(envelope)
            const unknown = parentIds.filter(
              (factId) => !held.closures.has(factId),
            )
            if (unknown.length > 0)
              for (const [factId, closure] of yield* factClosuresOf(unknown))
                held.closures.set(factId, closure)
            const parents = new Map(
              parentIds.flatMap((factId) => {
                const closure = held.closures.get(factId)
                return closure === undefined ? [] : [[factId, closure] as const]
              }),
            )
            const key = streamKey(columns)
            const numbered = held.streamNumbers.get(key)
            const stream =
              numbered === undefined ? yield* streamNumberOf(columns) : numbered
            held.streamNumbers.set(key, stream)
            const admitted = admittedFactClosure(
              { stream, sequence: envelope.payload.stream.sequence },
              parents,
            )
            held.closures.set(envelope.factId, admitted.closure)
            yield* keepClosure(envelope.factId, admitted.closure)
            return admitted.stored
          }),
        ),
      addFrontier: (input) =>
        Effect.sync(() => {
          const row = frontierRow(input)
          frontiers.push(row)
          held.frontiers.set(row.frontierId, row)
        }),
      addFact: (input, noted) =>
        Effect.gen(function* () {
          const entitlement = entitlementOf(input)
          const existing = yield* known(
            held.entitlements,
            entitlement.key,
            readEntitlementHeld(entitlement.row),
          )
          if (
            existing === undefined &&
            !entitlementsRecorded.has(entitlement.key)
          ) {
            entitlements.set(entitlement.key, entitlement.row)
            held.entitlements.set(entitlement.key, entitlement.row)
          }
          const row = factRow(input)
          rememberStoredEnvelope(row.envelopeJson, input.envelope)
          facts.push({
            row,
            noted: repositoryBoundary(factNotes(input)).pipe(
              Effect.andThen(noted),
            ),
          })
          batch.cited.set(row.factId, {
            factId: row.factId,
            envelopeJson: row.envelopeJson,
            recordFamily: row.recordFamily,
            recordSchemaVersion: row.recordSchemaVersion,
          })
        }),
      advance: (input) =>
        Effect.sync(() => {
          const row = authorSequenceRow(input)
          const key = streamColumnsKey(row)
          held.heads.set(key, row)
          heads.delete(key)
          heads.set(key, row)
        }),
      addEdges: (envelope) =>
        Effect.sync(() => {
          for (const parentFactId of causalParentIds(envelope))
            edges.push({ factId: envelope.factId, parentFactId })
        }),
      addMember: (input) =>
        Effect.sync(() => {
          members.push({
            frontierId: input.frontierId,
            factId: input.factId,
            closure: writeStoredFactClosure(input.closure),
          })
          const first = held.firstFrontiers.get(input.factId)
          if (first === undefined || input.frontierId < first)
            held.firstFrontiers.set(input.factId, input.frontierId)
        }),
      settle: () => repositoryBoundary(settleAll),
      settleFacts: () =>
        repositoryBoundary(settleFacts.pipe(Effect.andThen(settleEdges))),
    }
  }

  const certifierAtAdmission = (input: {
    readonly owner: FleetOwnerRef
    readonly certificate: FleetCertifiedComputerAuthorIdentity
    readonly certifyingKey: ContextPublicKey
  }) =>
    Effect.gen(function* () {
      if (
        input.owner.kind !== "context_identity" ||
        input.certificate.certifyingKeyId === input.certifyingKey.keyId
      )
        return {}
      const identity = yield* readContextIdentity(
        database,
        input.owner.contextIdentityId,
      )
      if (identity === null) return {}
      const view = yield* contextMemberView(identity).pipe(
        Effect.provideService(FleetEd25519Verifier, crypto),
        Effect.option,
      )
      if (view._tag === "None") return {}
      const key = computerCertifyingKey(view.value, {
        keyId: input.certificate.certifyingKeyId,
        computerId: input.certificate.author.computer.computerId,
      })
      return key === undefined ? {} : { certifyingKey: key }
    })

  const ownerMembersOf = (owner: FleetOwnerRef) =>
    Effect.gen(function* () {
      if (owner.kind !== "context_identity") return undefined
      const identity = yield* readContextIdentity(
        database,
        owner.contextIdentityId,
      )
      if (identity === null) return undefined
      return yield* contextMemberView(identity).pipe(
        Effect.provideService(FleetEd25519Verifier, crypto),
      )
    }).pipe(Effect.orElseSucceed(() => undefined))

  const judgedAdmission = (
    input: FleetFactAdmissionInput,
    pending: ReadonlyMap<string, string> = new Map(),
    reads?: FleetFactCommitReads,
    batch?: FleetFactBatchReads,
    local = false,
  ) =>
    Effect.gen(function* () {
      const decoded = yield* decodeFleetFactEnvelope(input.envelope).pipe(
        Effect.option,
      )
      if (decoded._tag === "None")
        return { ...input, certifiedAuthorRetiredAt: null }
      const envelope = decoded.value
      const entry = yield* decodeJournalEntryHeader(envelope).pipe(
        Effect.option,
      )
      const valueRef = entry._tag === "Some" ? entry.value.valueRef : undefined
      const journalValue =
        valueRef === undefined
          ? undefined
          : yield* rememberedIn(
              batch?.values,
              () => valueRef,
              exportJournalContent({ database, digests: [valueRef] }).pipe(
                Effect.map((objects) => objects[0]),
              ),
            )
      const original = local
        ? undefined
        : yield* storedAdmittedAt(envelope.factId, batch)
      const previousFactId = envelope.payload.stream.previousFact?.factId
      const predecessorAt =
        previousFactId === undefined
          ? undefined
          : (pending.get(previousFactId) ??
            (yield* storedAdmittedAt(previousFactId, batch)))
      const admittedAt =
        original ??
        (predecessorAt !== undefined &&
        Date.parse(predecessorAt) > Date.parse(input.admittedAt)
          ? predecessorAt
          : input.admittedAt)
      const certified =
        input.certifiedAuthor === undefined ||
        isCertifiedTrustRecord(envelope.payload)
          ? null
          : input.certifiedAuthor
      const judged = {
        ...input,
        admittedAt,
        journalValue,
        ownerMembers: ownerMembersOf(input.expectedContext),
        certifiedAuthorRetiredAt:
          certified === null
            ? null
            : yield* rememberedIn(
                reads?.retiredAt,
                () => canonicalKeyOf(certified),
                certificateRetiredAt(certified),
              ),
      }
      if (certified === null) return judged
      return {
        ...judged,
        ...(yield* rememberedIn(
          reads?.certifiers,
          () =>
            [
              canonicalKeyOf(input.expectedContext),
              canonicalKeyOf(certified),
              canonicalKeyOf(input.certifyingKey),
            ].join("\u0000"),
          certifierAtAdmission({
            owner: input.expectedContext,
            certificate: certified,
            certifyingKey: input.certifyingKey,
          }),
        )),
      }
    })

  const validatedAdmission = (
    input: FleetFactAdmissionInput,
    reads: FleetFactCommitReads | undefined,
    batch?: FleetFactBatchReads,
    local = false,
  ) =>
    repositoryBoundary(
      judgedAdmission(input, reads?.admittedAt, reads, batch, local),
    ).pipe(
      Effect.flatMap((judged) =>
        registry
          .admit(judged)
          .pipe(
            Effect.provideService(FleetEd25519Verifier, crypto),
            Effect.mapError(admissionFailure),
          ),
      ),
    )

  const admitFact: FleetFactRepositoryApi["admit"] = ({ reads, ...input }) =>
    validatedAdmission(input, reads).pipe(
      Effect.flatMap((admission) =>
        recordAdmission(admission, reads, storeLedger(undefined)),
      ),
    )

  const recordAdmission = (
    admission: Effect.Success<ReturnType<typeof validatedAdmission>>,
    reads: FleetFactCommitReads | undefined,
    ledger: AdmissionLedger,
    batch?: FleetFactBatchReads,
    local = false,
  ) =>
    Effect.suspend(() => {
      const envelope = admission.envelope
      const frontier = admission.frontier
      const identity = admission.identity
      const transition = admission.transition
      const identityProjection = () => ({
        factId: envelope.factId,
        frontierId: frontier.frontierId,
        contextIdentityId: fleetOwnerRefId(admission.context),
        computerId: admission.computer.computerId,
        lawFrontierDigest: admission.lawFrontierDigest,
        certificateRef: identity.author.certificateRef,
        certificateDigest: identity.author.certificateDigest,
        identityJson: canonicalJson(identity),
      })
      const transitionProjection =
        transition === null
          ? null
          : {
              factId: envelope.factId,
              frontierId: frontier.frontierId,
              contextIdentityId: fleetOwnerRefId(admission.context),
              computerId: admission.computer.computerId,
              lawFrontierDigest: admission.lawFrontierDigest,
              transitionDigest: transition.transitionDigest,
              transitionKind: transition.kind,
              priorCertificateRef: transition.prior.author.certificateRef,
              priorCertificateDigest: transition.prior.author.certificateDigest,
              priorGeneration: transition.prior.generation,
              nextCertificateRef:
                transition.next?.author.certificateRef ?? null,
              nextCertificateDigest:
                transition.next?.author.certificateDigest ?? null,
              nextGeneration: transition.next?.generation ?? null,
              effectiveAt: transition.effectiveAt,
              transitionJson: canonicalJson(transition),
            }
      return repositoryBoundary(
        withSqliteTransaction(
          Effect.gen(function* () {
            yield* assertUnquarantined(envelope, reads)
            const existingFact = local
              ? undefined
              : yield* ledger.storedAt(envelope.factId)
            if (existingFact !== undefined) {
              const originalFrontier = yield* ledger.firstFrontierOf(
                envelope.factId,
              )
              if (originalFrontier === undefined) {
                return yield* Effect.fail(
                  failure(
                    "identity_divergence",
                    "A stored fleet fact has no admission frontier.",
                    { factId: envelope.factId },
                  ),
                )
              }
              return {
                status: "replayed" as const,
                factId: envelope.factId,
                frontierId: originalFrontier,
                identity,
                transition,
              }
            }

            if (
              !local &&
              envelope.payload.recordSchemaVersion ===
                FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION
            ) {
              const binding = yield* decodeFleetComputerAuthorLawBinding(
                envelope.payload.payload.kind === "inline"
                  ? envelope.payload.payload.value
                  : null,
                { onExcessProperty: "error" },
              ).pipe(
                Effect.mapError((cause) =>
                  failure(
                    "admission_refused",
                    "The author law binding has invalid canonical bytes.",
                    { cause },
                  ),
                ),
              )
              const source = yield* resolveFrontier({
                frontierId: binding.sourceFrontierId,
              })
              const bound = yield* resolveAdmittedCertifiedComputerAuthor({
                author: binding.identity.author,
              })
              const boundRetiredAt = yield* certificateRetiredAt(bound)
              const sourceFact = source.facts.find(
                (fact) => fact.factId === binding.sourceIdentityFactId,
              )?.envelope
              const sourceValue =
                sourceFact?.payload.payload.kind === "inline"
                  ? sourceFact.payload.payload.value
                  : null
              const sourceIdentity =
                sourceFact?.payload.recordSchemaVersion ===
                  FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION &&
                Predicate.hasProperty(sourceValue, "identity")
                  ? sourceValue.identity
                  : sourceValue
              const parents = new Set(
                envelope.payload.causalParents.map((parent) => parent.factId),
              )
              if (
                !sameCertifiedIdentity(bound, binding.identity) ||
                (boundRetiredAt !== null &&
                  Date.parse(binding.boundAt) >= Date.parse(boundRetiredAt)) ||
                source.frontier.lawFrontierDigest !==
                  binding.sourceLawFrontierDigest ||
                canonicalJson(source.frontier.scope) !==
                  canonicalJson(fleetOwnerFactScope(admission.context)) ||
                sourceFact === undefined ||
                sourceFact.payload.authorPolicy.lawFrontierDigest !==
                  binding.sourceLawFrontierDigest ||
                canonicalJson(sourceIdentity) !==
                  canonicalJson(binding.identity) ||
                !source.frontier.streams.some(
                  (stream) =>
                    stream.streamId === sourceFact.payload.stream.streamId &&
                    stream.contiguousFact?.factId ===
                      binding.sourceIdentityFactId,
                ) ||
                source.frontier.streams.some(
                  (stream) =>
                    stream.contiguousFact !== null &&
                    !parents.has(stream.contiguousFact.factId),
                )
              )
                return yield* Effect.fail(
                  failure(
                    "admission_refused",
                    "The ROOT-signed law binding must name an admitted certificate that was not yet retired when it was bound, and causally include every exact source frontier head.",
                  ),
                )
            }

            const authorSequence = local
              ? undefined
              : yield* ledger.factAt(envelope)
            if (authorSequence !== undefined) {
              return yield* Effect.fail(
                failure(
                  "author_sequence_conflict",
                  "The exact author stream sequence already names a different fleet fact.",
                  { factId: envelope.factId },
                ),
              )
            }

            const parents = causalParentIds(envelope)
            const refuseUnadmittedPredecessors = Effect.gen(function* () {
              if (parents.length === 0) return
              if ((yield* ledger.parentsHeld(parents)) !== parents.length) {
                yield* Effect.fail(
                  failure(
                    "causal_gap",
                    "A fleet fact cannot be admitted before every causal and stream predecessor.",
                    { factId: envelope.factId },
                  ),
                )
              }
            })
            const refuseNonContiguousStreamHead = Effect.gen(function* () {
              const currentAuthorSequence = yield* ledger.streamHead(
                admissionHead(envelope, admission.context),
              )
              const previousFactId =
                envelope.payload.stream.previousFact?.factId ?? null
              if (
                (envelope.payload.stream.sequence === 1 &&
                  currentAuthorSequence !== undefined) ||
                (envelope.payload.stream.sequence > 1 &&
                  (currentAuthorSequence === undefined ||
                    currentAuthorSequence.contiguousSequence !==
                      envelope.payload.stream.sequence - 1 ||
                    currentAuthorSequence.contiguousFactId !== previousFactId))
              ) {
                yield* Effect.fail(
                  failure(
                    "author_sequence_conflict",
                    "The fact does not extend the exact persisted author-stream head.",
                    { factId: envelope.factId },
                  ),
                )
              }
            })
            if (local) yield* refuseNonContiguousStreamHead
            else if (admission.recordKind === "opaque") {
              yield* refuseNonContiguousStreamHead
              yield* refuseUnadmittedPredecessors
            } else {
              yield* refuseUnadmittedPredecessors
              yield* refuseNonContiguousStreamHead
            }

            const existingFrontier = local
              ? undefined
              : yield* ledger.frontier(frontier.frontierId)
            if (
              envelope.payload.recordFamily === "fleet_trust" &&
              !(
                local &&
                envelope.payload.recordSchemaVersion ===
                  FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION &&
                envelope.payload.stream.sequence === 1
              )
            ) {
              yield* certificateHistory.forget(
                fleetOwnerRefId(admission.context),
              )
              yield* forgetRetirementsInWrite
            }
            if (existingFrontier !== undefined)
              yield* certificateHistory.forget(
                existingFrontier.contextIdentityId,
              )
            else if (
              frontier.scope.kind === "context" ||
              frontier.scope.kind === "collective"
            )
              yield* settleLawOwner(
                admission.lawFrontierDigest,
                fleetOwnerRefId(admission.context),
              )
            if (existingFrontier?.frontierJson !== undefined) {
              if (
                existingFrontier.frontierJson !== storedFrontierJson(frontier)
              ) {
                return yield* Effect.fail(
                  failure(
                    "identity_divergence",
                    "A frontier identity was replayed with different bytes.",
                    { factId: envelope.factId },
                  ),
                )
              }
            } else {
              yield* ledger.addFrontier({
                frontier,
                context: admission.context,
                lawFrontierDigest: admission.lawFrontierDigest,
              })
            }

            const factScope = scopeColumns(envelope.payload.scope)
            const entitled = local
              ? undefined
              : yield* ledger.entitlement({
                  contextIdentityId: fleetOwnerRefId(admission.context),
                  entitlementId: envelope.payload.entitlement.entitlementId,
                  entitlementRevision: envelope.payload.entitlement.revision,
                  entitlementDigest:
                    envelope.payload.entitlement.entitlementDigest,
                })
            if (
              entitled !== undefined &&
              (entitled.scopeKind !== factScope.scopeKind ||
                entitled.scopeIdentityId !== factScope.scopeIdentityId ||
                entitled.lawFrontierDigest !== admission.lawFrontierDigest ||
                entitled.revocationFrontierDigest !==
                  envelope.payload.entitlement.revocationFrontierDigest)
            ) {
              return yield* Effect.fail(
                failure(
                  "identity_divergence",
                  "An entitlement identity and revision were replayed with different authority bytes.",
                  { factId: envelope.factId },
                ),
              )
            }
            yield* ledger.addFact(
              {
                envelope,
                frontier,
                context: admission.context,
                identity,
                lawFrontierDigest: admission.lawFrontierDigest,
                admittedAt: admission.admittedAt,
                ...(admission.journalValue === undefined
                  ? {}
                  : { journalValue: admission.journalValue.value }),
              },
              journalScopeChanged(
                database,
                factScope.scopeKind,
                factScope.scopeIdentityId,
                envelope.payload.recordRef,
                envelope.payload.recordFamily,
              ).pipe(
                Effect.andThen(
                  envelope.payload.recordFamily === "seat"
                    ? journalScopeChanged(
                        database,
                        factScope.scopeKind,
                        factScope.scopeIdentityId,
                        journalSeatChannel(envelope.payload.recordRef),
                      )
                    : Effect.void,
                ),
              ),
            )
            yield* ledger.advance({
              envelope,
              context: admission.context,
              admittedAt: admission.admittedAt,
            })
            yield* ledger.addEdges(envelope)
            yield* ledger.addMember({
              frontierId: frontier.frontierId,
              factId: envelope.factId,
              closure: yield* ledger.closureOf(
                envelope,
                factStreamColumns({
                  envelope,
                  context: admission.context,
                  identity,
                }),
              ),
            })
            if (admission.recordKind !== "opaque") yield* ledger.settle()
            if (admission.recordKind === "identity") {
              yield* database.db
                .insert(outerFleetCertifiedComputerAuthorProjections)
                .values({
                  ...identityProjection(),
                  generation: identity.generation,
                  issuedAt: identity.issuedAt,
                  expiresAt: identity.expiresAt,
                  revokedAt: identity.revokedAt,
                })
                .run()
            } else if (admission.recordKind === "transition") {
              if (transitionProjection === null) {
                return yield* Effect.fail(
                  failure(
                    "identity_divergence",
                    "A transition admission is missing its exact transition projection.",
                    { factId: envelope.factId },
                  ),
                )
              }
              yield* database.db
                .insert(outerFleetCertifiedComputerAuthorTransitions)
                .values(transitionProjection)
                .run()
            }
            if (admission.interpret !== null) {
              yield* ledger.settleFacts()
              yield* admission
                .interpret({
                  envelope,
                  frontier,
                  context: admission.context,
                  admittedAt: admission.admittedAt,
                  database,
                  localComputerId,
                  cited: batch?.cited,
                  journalValue: admission.journalValue,
                })
                .pipe(Effect.mapError(admissionFailure))
            }
            reads?.admittedAt.set(envelope.factId, admission.admittedAt)
            batch?.stored.set(envelope.factId, {
              value: admission.admittedAt,
            })
            batch?.positions.set(positionKey(envelope), {
              value: envelope.factId,
            })
            return {
              status: "admitted" as const,
              factId: envelope.factId,
              frontierId: frontier.frontierId,
              identity,
              transition,
            }
          }),
          database,
        ),
      )
    })

  const renewalIn = (envelope: FleetFactAdmissionInput["envelope"]) =>
    isSeatRenewalEnvelope(envelope) ? envelope : null
  const announceAdmitted = (
    receipt: FleetFactAdmissionReceipt,
    envelope: FleetFactAdmissionInput["envelope"],
    origin: "local" | "pulled",
  ) => {
    if (receipt.status !== "admitted") return Effect.void
    const renewal = renewalIn(envelope)
    if (renewal === null)
      return origin === "local"
        ? noteAdmittedHere(database, envelope).pipe(
            Effect.andThen(announceFleetChange(database, "local")),
          )
        : FleetPulledAs.pipe(
            Effect.flatMap((change) =>
              announcePulledAdmission(database, change, envelope),
            ),
          )
    return announceFleetChange(database, renewalChanges[origin]).pipe(
      Effect.andThen(
        origin === "local"
          ? noteSeatRenewedHere(
              database,
              renewal.payload.scope,
              renewal.payload.recordRef,
            )
          : Effect.void,
      ),
    )
  }

  const admitLocal: FleetFactRepositoryApi["admitLocal"] = ({
    reads,
    ...input
  }) =>
    Effect.gen(function* () {
      if (localComputerId === null)
        return yield* admitFact({ ...input, ...(reads ? { reads } : {}) })
      if (
        input.expectedComputer.computerId !== localComputerId ||
        input.envelope.payload.author.computer.computerId !== localComputerId
      )
        return yield* Effect.fail(
          failure(
            "admission_refused",
            "Only a fact this computer authors is recorded without the checks a fact from another computer takes.",
          ),
        )
      yield* ownStreamHeldHere(input.envelope)
      const previousFactId = input.envelope.payload.stream.previousFact?.factId
      const predecessorAt =
        previousFactId === undefined
          ? undefined
          : yield* storedAdmittedAt(previousFactId)
      const certifier =
        input.certifiedAuthor.certifyingKeyId === input.certifyingKey.keyId
          ? {}
          : yield* certifierAtAdmission({
              owner: input.expectedContext,
              certificate: input.certifiedAuthor,
              certifyingKey: input.certifyingKey,
            })
      const admission = yield* registry
        .admitLocal({
          ...input,
          ...certifier,
          ownerMembers: ownerMembersOf(input.expectedContext),
          admittedAt:
            predecessorAt !== undefined &&
            Date.parse(predecessorAt) > Date.parse(input.admittedAt)
              ? predecessorAt
              : input.admittedAt,
          certifiedAuthorRetiredAt: yield* retiredAtInWrite(
            input.certifiedAuthor,
          ),
        })
        .pipe(
          Effect.provideService(FleetEd25519Verifier, crypto),
          Effect.mapError(admissionFailure),
        )
      return yield* recordAdmission(
        admission,
        reads,
        storeLedger(undefined),
        undefined,
        true,
      )
    }).pipe(
      repositoryBoundary,
      Effect.tap((receipt) =>
        announceAdmitted(receipt, input.envelope, "local"),
      ),
    )

  const admit: FleetFactRepositoryApi["admit"] = (input) =>
    admitFact(input).pipe(
      Effect.tap((receipt) =>
        announceAdmitted(receipt, input.envelope, "local"),
      ),
    )

  const admitEach = (
    inputs: Parameters<FleetFactRepositoryApi["admitBatch"]>[0],
    one: FleetFactRepositoryApi["admit"],
  ) =>
    repositoryBoundary(
      Effect.gen(function* () {
        if (
          inputs.length === 0 ||
          inputs.length > FLEET_FACT_SYNC_MAX_BATCH_FACTS
        ) {
          return yield* Effect.fail(
            failure(
              "admission_refused",
              "A fleet fact admission batch must contain between one and 256 facts.",
            ),
          )
        }
        return yield* withSqliteTransaction(
          Effect.forEach(inputs, one, { concurrency: 1 }),
          database,
        )
      }),
    )

  const admitBatch: FleetFactRepositoryApi["admitBatch"] = (inputs) =>
    admitEach(inputs, admit)

  const prefetchCited = (
    admissions: ReadonlyArray<{
      readonly envelope: FleetFactEnvelope
      readonly interpret: unknown
    }>,
    batch: FleetFactBatchReads,
  ) =>
    Effect.gen(function* () {
      const wanted = [
        ...new Set(
          admissions.flatMap(({ envelope, interpret }) =>
            interpret === null
              ? []
              : envelope.payload.causalParents.map((parent) => parent.factId),
          ),
        ),
      ].filter((factId) => !batch.cited.has(factId))
      if (wanted.length === 0) return
      const found = yield* collectProjectionChunks(wanted, (chunk) =>
        database.db
          .select({
            factId: outerFleetFacts.factId,
            envelopeJson: outerFleetFacts.envelopeJson,
            recordFamily: outerFleetFacts.recordFamily,
            recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
          })
          .from(outerFleetFacts)
          .where(inArray(outerFleetFacts.factId, chunk))
          .all(),
      )
      for (const factId of wanted) batch.cited.set(factId, null)
      for (const row of found) batch.cited.set(row.factId, row)
    })

  const admitPeerBatch: FleetFactRepositoryApi["admitPeerBatch"] = (inputs) =>
    repositoryBoundary(
      withSqliteTransaction(
        withoutTraceSpans(
          Effect.gen(function* () {
            if (
              inputs.length < 1 ||
              inputs.length > FLEET_FACT_SYNC_MAX_BATCH_FACTS
            )
              return yield* Effect.fail(
                failure(
                  "admission_refused",
                  "Peer admission requires one bounded nonempty batch.",
                ),
              )
            const batch = fleetFactBatchReads()
            const positionRows = yield* prefetchJudgements(inputs, batch)
            const validated = yield* Effect.forEach(
              inputs,
              (input) =>
                judgedAdmission(input, batch.admittedAt, batch, batch).pipe(
                  Effect.flatMap((judged) =>
                    registry.admit(judged).pipe(
                      Effect.provideService(FleetEd25519Verifier, crypto),
                      Effect.mapError(admissionFailure),
                      Effect.tap((admission) =>
                        Effect.sync(() =>
                          batch.admittedAt.set(
                            admission.envelope.factId,
                            judged.admittedAt,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              { concurrency: 1 },
            )
            yield* prefetchQuarantines(
              validated.map((admission) => admission.envelope),
              batch,
            )
            const positions = new Map<string, FleetFactEnvelope>()
            const quarantined = new Map<string, FleetQuarantinedStream>()
            const quarantine = (
              envelope: FleetFactEnvelope,
              evidenceId: string,
              fromSequence: number,
            ) => {
              const stream: FleetQuarantinedStream = {
                ownerId: fleetOwnerRefId(envelope.payload.author.owner),
                authorComputerId: authorComputerId(envelope),
                streamId: envelope.payload.stream.streamId,
                evidenceId,
                fromSequence,
              }
              const key = canonicalJson([
                stream.ownerId,
                stream.authorComputerId,
                stream.streamId,
              ])
              if (!quarantined.has(key)) quarantined.set(key, stream)
            }
            for (const admission of validated) {
              const envelope = admission.envelope
              const author = envelope.payload.author
              const stream = envelope.payload.stream
              const existingQuarantine = yield* streamQuarantine(
                author,
                stream.streamId,
                batch,
              )
              if (
                existingQuarantine !== undefined &&
                stream.sequence >= existingQuarantine.fromSequence
              ) {
                quarantine(
                  envelope,
                  existingQuarantine.evidenceId,
                  existingQuarantine.fromSequence,
                )
                const retained = yield* database.db
                  .select({
                    evidenceId: outerFleetFactEquivocations.evidenceId,
                  })
                  .from(outerFleetFactEquivocations)
                  .where(
                    or(
                      eq(
                        outerFleetFactEquivocations.firstFactId,
                        envelope.factId,
                      ),
                      eq(
                        outerFleetFactEquivocations.secondFactId,
                        envelope.factId,
                      ),
                    ),
                  )
                  .limit(1)
                  .get()
                if (retained !== undefined) continue
              }
              const ownerId =
                author.owner.kind === "context_identity"
                  ? author.owner.contextIdentityId
                  : author.owner.collectiveContextId
              const key = canonicalJson([
                ownerId,
                author.principalId,
                authorComputerId(envelope),
                stream.streamId,
                stream.sequence,
              ])
              const row = positionRows.get(key)
              batch.positions.set(positionKey(envelope), { value: row?.factId })
              let earlier =
                row === undefined
                  ? positions.get(key)
                  : yield* decodeStoredEnvelopeIdentity(row)
              if (earlier === undefined && existingQuarantine !== undefined) {
                const witness =
                  existingQuarantine.fromSequence === stream.sequence
                    ? existingQuarantine
                    : yield* quarantineFor(
                        author,
                        stream.streamId,
                        stream.sequence,
                      )
                if (witness !== undefined) {
                  const checked = yield* decodeRetainedFleetEquivocation(
                    witness,
                  ).pipe(
                    Effect.provideService(FleetEd25519Verifier, crypto),
                    Effect.mapError((cause) =>
                      failure(
                        "identity_divergence",
                        "Stored equivocation claims must retain their exact author position.",
                        { cause },
                      ),
                    ),
                  )
                  earlier = checked.claims[0]
                }
              }
              if (earlier !== undefined) positions.set(key, earlier)
              if (earlier !== undefined && earlier.factId !== envelope.factId) {
                const claims = [earlier, envelope].sort((left, right) =>
                  left.factId.localeCompare(right.factId),
                )
                const first = claims[0]
                const second = claims[1]
                if (first === undefined || second === undefined)
                  return yield* Effect.fail(
                    failure(
                      "identity_divergence",
                      "Equivocation preservation requires both exact validated claims.",
                    ),
                  )
                const evidenceId = yield* crypto.sha256(
                  yield* canonicalFleetFactJsonBytes({
                    schemaVersion: FLEET_VALIDATED_EQUIVOCATION_SCHEMA_VERSION,
                    claims,
                  }).pipe(
                    Effect.mapError((cause) =>
                      failure(
                        "identity_divergence",
                        "The two validated claims could not be canonically retained.",
                        { cause },
                      ),
                    ),
                  ),
                )
                yield* certificateHistory.forgetEverything
                yield* database.db
                  .insert(outerFleetFactEquivocations)
                  .values({
                    evidenceId,
                    contextIdentityId: ownerId,
                    authorPrincipalId: author.principalId,
                    authorComputerId: authorComputerId(envelope),
                    streamId: stream.streamId,
                    fromSequence: stream.sequence,
                    firstFactId: first.factId,
                    secondFactId: second.factId,
                    firstEnvelopeJson: storedFleetFactEnvelopeJson(first),
                    secondEnvelopeJson: storedFleetFactEnvelopeJson(second),
                    detectedAt: new Date(
                      yield* Clock.currentTimeMillis,
                    ).toISOString(),
                  })
                  .onConflictDoNothing()
                  .run()
                quarantine(envelope, evidenceId, stream.sequence)
                continue
              }
              if (earlier === undefined) positions.set(key, envelope)
            }
            if (quarantined.size > 0)
              return {
                status: "quarantined",
                streams: [...quarantined.values()],
              } satisfies FleetPeerBatchAdmission
            yield* prefetchCited(validated, batch)
            const ledger = peerBatchLedger(
              batch,
              yield* prefetchRecords(validated, batch),
            )
            const receipts: Array<FleetFactAdmissionReceipt> = []
            let judgedBeforeChange = true
            for (const [index, admission] of validated.entries()) {
              const input = inputs[index]
              if (input === undefined)
                return yield* Effect.fail(
                  failure(
                    "identity_divergence",
                    "A validated peer fact lost its admission request.",
                  ),
                )
              const current = judgedBeforeChange
                ? admission
                : yield* validatedAdmission(input, undefined, batch)
              const judging = changesLaterJudgements(current.envelope)
              if (judging) yield* ledger.settle()
              const receipt = yield* recordAdmission(
                current,
                batch,
                ledger,
                batch,
              )
              yield* announceAdmitted(receipt, current.envelope, "pulled")
              receipts.push(receipt)
              if (judging) {
                yield* ledger.settle()
                judgedBeforeChange = false
                batch.retiredAt.clear()
                batch.certifiers.clear()
              }
            }
            yield* ledger.settle()
            return { status: "admitted", receipts }
          }),
        ),
        database,
      ),
    )

  return FleetFactRepository.of({
    admit,
    appendLocal,
    admitLocal,
    admitBatch,
    admitPeerBatch,
    exportTrustClosure,
    exportAdmittedFacts,
    exportClosurePage,
    readOwnerStreams,
    exportOwnerStreams,
    readHeldStreams,
    resolveCurrentObjectProjection,
    resolveCurrentObjectFrontier,
    readSeatFactsFrom,
    resolveAdmittedLawFrontier,
    resolveAdmittedCertifiedComputerAuthor,
    resolveCertifiedComputerAuthor,
    resolveCurrentCertifiedComputerAuthor,
    resolveFrontier,
    frontierHeadsHeld,
    readAuthorStreamHead,
    readAuthorStreamFrontier,
    listAuthorStreams,
    listAuthoredSeatedObjects,
    listCertifiedOwners,
    readAuthorRange,
    mergeAdmittedFrontiers,
    exportAdmissionClosure,
  })
}

export const fleetFactRepositoryLayer = Layer.effect(
  FleetFactRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const registry = yield* FleetFactAdmissionRegistry
    const crypto = yield* FleetEd25519Verifier
    const certificateHistory = yield* Effect.acquireRelease(
      Effect.sync(() => certificateHistoryLedger(database)),
      (ledger) => ledger.release,
    )
    const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
    const localComputerId = Option.isNone(localComputer)
      ? null
      : yield* localComputer.value.current().pipe(
          Effect.map(({ computerId }) => computerId),
          Effect.orElseSucceed(() => null),
        )
    return makeFleetFactRepository(
      database,
      registry,
      crypto,
      certificateHistory,
      localComputerId,
    )
  }),
)
