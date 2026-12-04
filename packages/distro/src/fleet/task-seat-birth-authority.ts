import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { resolveSpaceRulesSeat } from "#outer/spaces/space-law"
import {
  TaskSeatBirthAdmissionFields,
  COLLECTIVE_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION,
  CONTEXT_LAW_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION,
} from "#outer/roots/task-seat-birth-admission"
import { ContextTaskProvisionService } from "#outer/roots/context-task-provision"
import { CollectiveSeatAuthority } from "#outer/collectives/collective-seat-authority"
import { CollectiveTaskProvisionService } from "#outer/collectives/collective-task-provision"
import { collectiveDigest } from "@outer/gate/contracts/collective-authority"
import {
  FLEET_FACT_FRONTIER_SCHEMA_VERSION,
  FLEET_FACT_ENTITLEMENT_SCHEMA_VERSION,
  FLEET_FACT_AUTHOR_POLICY_SCHEMA_VERSION,
  fleetOwnerRefId,
  fleetOwnerFactScope,
} from "@outer/gate/contracts/fleet-fact"
import {
  FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
  FLEET_FACT_REGISTRY_VERSION,
  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
  FleetSeatEnvelopeSchema,
  type FleetSeatEnvelope,
  canonicalFleetFactJsonBytes,
  decodeFleetFactFrontier,
  fleetFactFrontierIdentityBytes,
  decodeFleetSeatEnvelope,
  type FleetFactAuthorPolicyRef,
  type FleetFactEntitlementRef,
  type FleetFactEnvelope,
  type FleetFactFrontier,
  type FleetFactJsonValue,
  type FleetFactRef,
  type FleetFactRetentionPolicyRef,
  type FleetFactScope,
} from "@outer/gate/contracts"
import {
  FleetEd25519Verifier,
  FleetFactScopeSchema,
  sealFleetFactPayload,
  sealFleetFactValue,
  signSealedFleetFact,
  type FleetFactPayloadFrame,
} from "@outer/gate/contracts/fleet-fact"
import { leaseRenewalDueAt } from "@outer/fencing/lease"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import {
  Cause,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Clock,
  Duration,
  Option,
  PubSub,
  Queue,
  Schema,
} from "effect"
import { PlatformError } from "effect/PlatformError"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  taskRows,
  type TaskRowStatus,
} from "#outer/execution-core/task-row-schema"
import { executionAttempts } from "#outer/execution-core/schema"
import {
  rememberSeatBirth,
  resolveCurrentTaskFleetSeatDecision,
  type CurrentSeatedObjectFleetDecision,
} from "#outer/fleet/task-seat-authority"
import { SeatLiveness } from "#outer/fleet/seat-liveness"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import type { SeatedObjectAuthorityError } from "#outer/fleet/seated-object-authority"
import { recordLateTaskDecisions } from "#outer/fleet/task-late-decisions"
import {
  HeldTaskSeats,
  heldTaskSeat,
  SEAT_RENEWAL,
  SEAT_RENEWAL_TOGETHER,
  seatsRenewedTogether,
  makeParkedReturnsDue,
  TaskSeatsOnDemand,
  type HeldTaskSeat,
  type TaskSeatHold,
} from "#outer/fleet/held-task-seats"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  CertifiedComputerAuthorLifecycle,
  type CertifiedComputerAuthorFactAuthority,
  type CertifiedComputerAuthorLifecycleError,
} from "#outer/fleet/certified-computer-author-lifecycle"
import {
  FleetFactAdmissionRegistryError,
  type FleetFactFamilyContribution,
} from "#outer/fleet/fact-admission-registry"
import {
  FleetFactRepository,
  type FleetFactAdmissionReceipt,
} from "#outer/fleet/fact-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { pairedComputersHeard } from "#outer/fleet/paired-computers-heard"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { survivingARound } from "#outer/effect/surviving-round"
import { NO_DUE_TIME, watchTableWrites } from "#outer/database/table-writes"
import {
  decodeTaskSeatBirthAdmission,
  TASK_SEAT_RECORD_SCHEMA_VERSION,
  TaskSeatBirthAdmissionSchema,
  taskSeatBirthHash,
  type TaskSeatBirthAdmission,
} from "#outer/roots/task-seat-birth-admission"
import * as Crypto from "@outer/utils/crypto"

const TASK_SEAT_BIRTH_RECEIPT_SCHEMA_VERSION =
  "task-seat-birth-receipt.v1" as const
const TASK_SEAT_BIRTH_SIGNATURE_DOMAIN =
  "outer.task-seat-birth.signature.v1" as const

const TASK_SEAT_LEASE_POLICY_DIGEST =
  "sha256:186cdf3a8d2d934e0ae223909a9ca650bb05a9863c062a39ffdce9b3d37481ba" as const

const TASK_SEAT_RETENTION_POLICY = {
  class: "authority_chain",
  policyId: "retention-policy:space-task-seat-birth",
  revision: 1,
  policyDigest:
    "sha256:1e305c54c8751247ca34a52a91354e1d01b11eaa6cc3fea1ab118ae9a58851a3",
  requiredDurableCopies: 1,
  retainUntil: null,
} as const satisfies FleetFactRetentionPolicyRef

const TaskSeatBirthReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_SEAT_BIRTH_RECEIPT_SCHEMA_VERSION),
  replayKey: TaskSeatBirthAdmissionFields.replayKey,
  taskId: TaskSeatBirthAdmissionFields.taskId,
  taskFact: Schema.Struct({
    status: Schema.Literals(["admitted", "replayed"]),
    factId: Schema.String,
    frontierId: Schema.String,
  }),
  seatFact: Schema.Struct({
    status: Schema.Literals(["admitted", "replayed"]),
    factId: Schema.String,
    frontierId: Schema.String,
  }),
  seat: FleetSeatEnvelopeSchema,
  admittedAt: TaskSeatBirthAdmissionFields.acceptedAt,
})

type TaskSeatBirthReceipt = Schema.Schema.Type<
  typeof TaskSeatBirthReceiptSchema
>

type TaskSeatBirthAuthorityApi = {
  readonly birth: (
    admission: TaskSeatBirthAdmission,
  ) => Effect.Effect<
    TaskSeatBirthReceipt,
    TaskSeatBirthAuthorityError | PlatformError,
    Crypto.Crypto
  >
}

export class TaskSeatBirthAuthority extends EffectContext.Service<
  TaskSeatBirthAuthority,
  TaskSeatBirthAuthorityApi
>()("@outer/distro/TaskSeatBirthAuthority") {}

export class TaskSeatBirthAuthorityError extends Data.TaggedError(
  "TaskSeatBirthAuthorityError",
)<{
  readonly code:
    | "admission_invalid"
    | "author_unavailable"
    | "fact_refused"
    | "held_elsewhere"
    | "holder_unavailable"
    | "root_unavailable"
  readonly message: string
  readonly cause?: unknown
  readonly possibleAt?: string
}> {}

function birthError(
  code: TaskSeatBirthAuthorityError["code"],
  message: string,
  cause?: unknown,
) {
  return new TaskSeatBirthAuthorityError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export function digestValue(value: FleetFactJsonValue) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      crypto.sha256(new TextEncoder().encode(canonicalJson(value))),
    ),
  )
}

export function canonicalId(
  namespace: string,
  ...parts: ReadonlyArray<string>
) {
  return taskSeatBirthHash(namespace, ...parts).pipe(
    Effect.map((digest) => `sha256:${digest}`),
  )
}

export function addMilliseconds(instant: string, durationMs: number) {
  return new Date(Date.parse(instant) + durationMs).toISOString()
}

export function factRef(factId: string): FleetFactRef {
  return { factId, payloadDigest: factId }
}

export function authorPolicy(input: {
  readonly family: "fleet_trust" | "task" | "seat"
  readonly scope: FleetFactScope
  readonly lawFrontierDigest: string
  readonly ownerContextId: string
  readonly activeFrom: string
  readonly authorityNamespace?: string
}) {
  const policy = {
    schemaVersion: FLEET_FACT_AUTHOR_POLICY_SCHEMA_VERSION,
    policyId: `fleet-author-policy:${input.authorityNamespace ?? "space-task-birth"}:${input.family}`,
    revision: 1,
    scope: input.scope,
    recordFamily: input.family,
    domainOwner: input.ownerContextId,
    requiredAssuranceKinds: ["domain_verified"],
    lawFrontierDigest: input.lawFrontierDigest,
    activeFrom: input.activeFrom,
    retiredAt: null,
  } as const
  return digestValue(policy).pipe(
    Effect.map(
      (policyDigest) =>
        ({
          policyId: policy.policyId,
          revision: policy.revision,
          policyDigest,
          lawFrontierDigest: input.lawFrontierDigest,
        }) satisfies FleetFactAuthorPolicyRef,
    ),
  )
}

export function entitlement(input: {
  readonly family: "fleet_trust" | "task" | "seat"
  readonly scope: FleetFactScope
  readonly lawFrontierDigest: string
  readonly revocationFrontierDigest: string
  readonly computerId: string
  readonly issuedAt: string
  readonly authorityNamespace?: string
}) {
  const record = {
    schemaVersion: FLEET_FACT_ENTITLEMENT_SCHEMA_VERSION,
    entitlementId: `fleet-entitlement:${input.authorityNamespace ?? "space-task-birth"}:${input.family}`,
    revision: 1,
    subjectComputer: { computerId: input.computerId },
    scope: input.scope,
    recordFamilies: [input.family],
    blobAccess: "none",
    lawFrontierDigest: input.lawFrontierDigest,
    revocationFrontierDigest: input.revocationFrontierDigest,
    issuedAt: input.issuedAt,
    expiresAt: addMilliseconds(input.issuedAt, 86_400_000),
  } as const
  return digestValue(record).pipe(
    Effect.map(
      (entitlementDigest) =>
        ({
          entitlementId: record.entitlementId,
          revision: record.revision,
          entitlementDigest,
          lawFrontierDigest: input.lawFrontierDigest,
          revocationFrontierDigest: input.revocationFrontierDigest,
        }) satisfies FleetFactEntitlementRef,
    ),
  )
}

export function makeFrontier(input: {
  readonly previous: FleetFactFrontier | null
  readonly scope: FleetFactScope
  readonly computer: { readonly computerId: string }
  readonly lawFrontierDigest: string
  readonly entitlementFrontierDigest: string
  readonly observedAt: string
  readonly streamId: string
  readonly sequence: number
  readonly factId: string
}) {
  return Effect.gen(function* () {
    const streams = new Map(
      (input.previous?.streams ?? []).map((stream) => [
        stream.streamId,
        stream,
      ]),
    )
    streams.set(input.streamId, {
      streamId: input.streamId,
      contiguousSequence: input.sequence,
      contiguousFact: factRef(input.factId),
    })
    const orderedStreams = [...streams.values()].sort((left, right) =>
      left.streamId.localeCompare(right.streamId),
    )
    const admittedSetDigest = yield* digestValue(
      orderedStreams.map(({ streamId, contiguousFact }) => ({
        streamId,
        factId: contiguousFact?.factId ?? null,
      })),
    )
    const body = {
      schemaVersion: FLEET_FACT_FRONTIER_SCHEMA_VERSION,
      frontierId: `sha256:${"0".repeat(64)}`,
      scope: input.scope,
      sourceComputer: input.computer,
      streams: orderedStreams,
      gaps: [],
      admittedSetDigest,
      lawFrontierDigest: input.lawFrontierDigest,
      entitlementFrontierDigest: input.entitlementFrontierDigest,
      observedAt: input.observedAt,
    }
    const crypto = yield* FleetEd25519Verifier
    const frontierId = yield* crypto.sha256(
      fleetFactFrontierIdentityBytes(body),
    )
    return yield* decodeFleetFactFrontier({
      ...body,
      frontierId,
    })
  })
}

type FleetFactPayloadInput = {
  readonly record: FleetFactJsonValue
  readonly recordSchemaVersion: string
  readonly family: "task" | "seat"
  readonly taskId: string
  readonly scope: FleetFactScope
  readonly author: FleetFactEnvelope["payload"]["author"]
  readonly authorPolicy: FleetFactAuthorPolicyRef
  readonly entitlement: FleetFactEntitlementRef
  readonly verifierComputer: { readonly computerId: string }
  readonly assuranceBasisRef: string
  readonly assuranceBasisDigest: string
  readonly causalParents: ReadonlyArray<FleetFactRef>
  readonly streamId: string
  readonly previousFact: FleetFactRef | null
  readonly acceptedAt: string
  readonly sequence?: number
  readonly retention?: FleetFactRetentionPolicyRef
}

function payloadFrame(input: FleetFactPayloadInput): FleetFactPayloadFrame {
  return {
    schemaVersion: FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
    registryVersion: FLEET_FACT_REGISTRY_VERSION,
    scope: input.scope,
    recordFamily: input.family,
    recordSchemaVersion: input.recordSchemaVersion,
    recordRef: input.taskId,
    author: input.author,
    authorPolicy: input.authorPolicy,
    entitlement: input.entitlement,
    assurance: {
      kind: "domain_verified",
      basisRef: input.assuranceBasisRef,
      basisDigest: input.assuranceBasisDigest,
      verifierComputer: input.verifierComputer,
      observedAt: input.acceptedAt,
    },
    retention: input.retention ?? TASK_SEAT_RETENTION_POLICY,
    causalParents: [...input.causalParents].sort((left, right) =>
      left.factId.localeCompare(right.factId),
    ),
    stream: {
      streamId: input.streamId,
      sequence: input.sequence ?? 1,
      previousFact: input.previousFact,
    },
    observedAt: input.acceptedAt,
    effectiveAt: input.acceptedAt,
    authoredAt: input.acceptedAt,
  }
}

export function makeEnvelope(
  input: FleetFactPayloadInput & {
    readonly signingKeyId: string
    readonly sign: (
      canonicalPayload: string,
    ) => Effect.Effect<string, CertifiedComputerAuthorLifecycleError>
  },
) {
  return Effect.gen(function* () {
    const sealed = yield* sealFleetFactPayload({
      frame: payloadFrame(input),
      value: yield* sealFleetFactValue(input.record),
    })
    const { envelope } = yield* signSealedFleetFact({
      sealed,
      keyId: input.signingKeyId,
      sign: input.sign,
    })
    return envelope
  })
}

function contributionFailure(message: string, cause?: unknown) {
  return new FleetFactAdmissionRegistryError({
    code: "identity_divergence",
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export const taskSeatBirthFactFamilyContributions: ReadonlyArray<FleetFactFamilyContribution> =
  [
    {
      recordFamily: "task",
      recordSchemaVersion: TASK_SEAT_RECORD_SCHEMA_VERSION,
      payloadSchema: TaskSeatBirthAdmissionSchema,
      validate: ({ envelope, frontier, certifiedAuthor, expectedContext }) =>
        Effect.gen(function* () {
          const payload = envelope.payload.payload
          if (payload.kind !== "inline") {
            return yield* Effect.fail(
              contributionFailure(
                "The Task-seat birth predecessor is not an exact current task-record.v1 fact.",
                new TypeError("Task-seat birth records must be inline."),
              ),
            )
          }
          const admission = yield* decodeTaskSeatBirthAdmission(
            payload.value,
          ).pipe(
            Effect.mapError((cause) =>
              contributionFailure(
                "The Task-seat birth predecessor is not an exact current task-record.v1 fact.",
                cause,
              ),
            ),
          )
          const bytes = yield* canonicalFleetFactJsonBytes(admission).pipe(
            Effect.mapError((cause) =>
              contributionFailure(
                "The Task birth inline record cannot be encoded under the Fleet canonical JSON contract.",
                cause,
              ),
            ),
          )
          const crypto = yield* FleetEd25519Verifier
          if (
            admission.schemaVersion ===
            CONTEXT_LAW_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION
          ) {
            const witness = admission.space.provisionWitness
            const declaration = witness.declaration
            const { witnessDigest, ...body } = witness
            const actualWitnessDigest = yield* crypto
              .sha256(new TextEncoder().encode(canonicalJson(body)))
              .pipe(
                Effect.mapError((cause) =>
                  contributionFailure(
                    "The Context Task provision witness digest could not be verified.",
                    cause,
                  ),
                ),
              )
            if (
              canonicalJson(declaration.owner) !==
                canonicalJson(expectedContext) ||
              canonicalJson(certifiedAuthor.author.owner) !==
                canonicalJson(expectedContext) ||
              declaration.issuedAt > envelope.payload.authoredAt ||
              declaration.expiresAt <= envelope.payload.authoredAt ||
              witnessDigest !== actualWitnessDigest
            )
              return yield* Effect.fail(
                contributionFailure(
                  "The Context Task provision must be born by a computer the owner certified, within its issue interval.",
                ),
              )
          }
          if (
            admission.schemaVersion ===
            COLLECTIVE_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION
          ) {
            const witness = admission.space.provisionWitness
            const { declaration, witnessDigest, ...body } = witness
            const actualWitnessDigest = yield* collectiveDigest({
              declaration,
              ...body,
            }).pipe(
              Effect.mapError((cause) =>
                contributionFailure(
                  "The collective Task provision witness digest could not be verified.",
                  cause,
                ),
              ),
            )
            if (
              canonicalJson(declaration.owner) !==
                canonicalJson(expectedContext) ||
              canonicalJson(certifiedAuthor.author.owner) !==
                canonicalJson(expectedContext) ||
              declaration.issuedAt > envelope.payload.authoredAt ||
              witnessDigest !== actualWitnessDigest
            )
              return yield* Effect.fail(
                contributionFailure(
                  "The collective Task provision must be born by a computer of one of the collective's people, after it was issued.",
                ),
              )
          }
          const contentDigest = yield* crypto
            .sha256(bytes)
            .pipe(
              Effect.mapError((cause) =>
                contributionFailure(
                  "The Task-seat birth predecessor digest could not be recomputed.",
                  cause,
                ),
              ),
            )
          if (
            payload.canonicalBytes !== bytes.byteLength ||
            payload.contentDigest !== contentDigest ||
            envelope.payload.recordRef !== admission.taskId ||
            canonicalJson(envelope.payload.scope) !==
              canonicalJson(admission.space.scope) ||
            frontier.lawFrontierDigest !==
              admission.space.lawFrontier.commitmentDigest
          ) {
            return yield* Effect.fail(
              contributionFailure(
                "The Task-seat birth predecessor is not an exact current task-record.v1 fact.",
                new TypeError(
                  "The Task fact must bind the exact neutral birth admission, identity, scope, and law frontier.",
                ),
              ),
            )
          }
          return undefined
        }),
    },
  ]

function receiptProjection(receipt: FleetFactAdmissionReceipt) {
  return {
    status: receipt.status,
    factId: receipt.factId,
    frontierId: receipt.frontierId,
  }
}

function certifiedAuthorFactAuthority(
  input: CertifiedComputerAuthorFactAuthority,
) {
  return {
    authorPolicy: input.authorPolicy,
    entitlement: input.entitlement,
    retention: input.retention,
    entitlementFrontierDigest: input.entitlementFrontierDigest,
  }
}

export const taskSeatBirthAuthorityLayer = Layer.effect(
  TaskSeatBirthAuthority,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const facts = yield* FleetFactRepository
    const authors = yield* CertifiedComputerAuthorLifecycle
    const identities = yield* ContextIdentityPersistenceRepository
    const collectiveOwners = yield* Effect.serviceOption(
      CollectiveSeatAuthority,
    )
    const collectiveProvisions = yield* Effect.serviceOption(
      CollectiveTaskProvisionService,
    )
    const contextProvisions = yield* Effect.serviceOption(
      ContextTaskProvisionService,
    )
    const localComputer = yield* LocalComputerIdentity
    const verifier = yield* FleetEd25519Verifier
    const held = yield* HeldTaskSeats
    const withVerifier = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.provideService(FleetEd25519Verifier, verifier))
    const holdOnceCommitted = (seat: FleetSeatEnvelope) =>
      afterSqliteTransactionCommit(
        Effect.sync(() => {
          held.set(seat.object.objectId, heldTaskSeat(seat.object.scope, seat))
        }),
        database,
        `task-seat-held:${seat.object.objectId}`,
      )

    return TaskSeatBirthAuthority.of({
      birth: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const admission = yield* decodeTaskSeatBirthAdmission(input).pipe(
              Effect.mapError((cause) =>
                birthError(
                  "admission_invalid",
                  "Task-seat birth requires one exact neutral admission snapshot.",
                  cause,
                ),
              ),
            )
            const previousTask = yield* facts
              .resolveCurrentObjectProjection({
                scope: admission.space.scope,
                recordFamily: "task",
                recordRef: admission.taskId,
              })
              .pipe(
                Effect.catch((cause) =>
                  cause.code === "projection_missing"
                    ? Effect.succeed(null)
                    : Effect.fail(cause),
                ),
              )
            if (previousTask !== null) {
              const taskBirths = previousTask.objectFacts.filter(
                (fact) =>
                  fact.recordSchemaVersion === TASK_SEAT_RECORD_SCHEMA_VERSION,
              )
              const taskFact = taskBirths[0]
              const here = (yield* localComputer.current()).computerId
              const bornElsewhere = taskBirths.find(
                (fact) =>
                  fact.envelope.payload.author.computer.computerId !== here,
              )
              if (
                bornElsewhere !== undefined &&
                !taskBirths.some(
                  (fact) =>
                    fact.envelope.payload.author.computer.computerId === here,
                )
              )
                return yield* Effect.fail(
                  birthError(
                    "held_elsewhere",
                    `Task ${admission.taskId} was admitted on computer ${bornElsewhere.envelope.payload.author.computer.computerId}, which holds its seat; this computer takes the Task from that computer's records once they arrive instead of admitting it again.`,
                  ),
                )
              if (
                taskBirths.length !== 1 ||
                taskFact?.envelope.payload.payload.kind !== "inline" ||
                canonicalJson(taskFact.envelope.payload.payload.value) !==
                  canonicalJson(admission)
              )
                return yield* Effect.fail(
                  birthError(
                    "admission_invalid",
                    "Task birth replay requires the exact immutable admitted intent and space snapshot.",
                  ),
                )
              const previousSeats = yield* facts.resolveCurrentObjectProjection(
                {
                  scope: admission.space.scope,
                  recordFamily: "seat",
                  recordRef: admission.taskId,
                  lawFrontierDigest:
                    admission.space.lawFrontier.commitmentDigest,
                },
              )
              const seatBirths = previousSeats.objectFacts.filter(
                (fact) =>
                  fact.recordSchemaVersion ===
                  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
              )
              const seatFact = seatBirths[0]
              if (
                seatBirths.length !== 1 ||
                seatFact?.envelope.payload.payload.kind !== "inline"
              )
                return yield* Effect.fail(
                  birthError(
                    "fact_refused",
                    "Task birth replay requires its complete admitted two-fact causal chain.",
                  ),
                )
              const seat = decodeFleetSeatEnvelope(
                seatFact.envelope.payload.payload.value,
              )
              if (
                seat.object.family !== "task" ||
                seat.object.objectId !== admission.taskId ||
                seat.predecessorFact?.factId !== taskFact.factId ||
                seatFact.envelope.payload.author.computer.computerId !==
                  seat.holderComputer.computerId ||
                !ownerPrincipalRefsEqual(
                  seatFact.envelope.payload.author.owner,
                  admission.ownerContext,
                )
              )
                return yield* Effect.fail(
                  birthError(
                    "fact_refused",
                    "Task birth replay requires the exact owner-certified holder and Task predecessor.",
                  ),
                )
              const seatFrontier = yield* withVerifier(
                makeFrontier({
                  previous: seat.lawFrontier,
                  scope: admission.space.scope,
                  computer: seat.holderComputer,
                  lawFrontierDigest: seat.lawFrontier.lawFrontierDigest,
                  entitlementFrontierDigest:
                    seat.entitlementFrontier.entitlementFrontierDigest,
                  observedAt: seatFact.envelope.payload.authoredAt,
                  streamId: seatFact.envelope.payload.stream.streamId,
                  sequence: seatFact.envelope.payload.stream.sequence,
                  factId: seatFact.factId,
                }),
              )
              yield* facts.resolveFrontier({
                frontierId: seat.lawFrontier.frontierId,
              })
              yield* facts.resolveFrontier({
                frontierId: seatFrontier.frontierId,
              })
              yield* holdOnceCommitted(seat)
              return yield* Schema.decodeUnknownEffect(
                TaskSeatBirthReceiptSchema,
              )({
                schemaVersion: TASK_SEAT_BIRTH_RECEIPT_SCHEMA_VERSION,
                replayKey: admission.replayKey,
                taskId: admission.taskId,
                taskFact: {
                  status: "replayed",
                  factId: taskFact.factId,
                  frontierId: seat.lawFrontier.frontierId,
                },
                seatFact: {
                  status: "replayed",
                  factId: seatFact.factId,
                  frontierId: seatFrontier.frontierId,
                },
                seat,
                admittedAt: seatFact.envelope.payload.authoredAt,
              })
            }
            const birthAt = new Date(
              yield* Clock.currentTimeMillis,
            ).toISOString()
            const collectiveOwner =
              admission.schemaVersion ===
              COLLECTIVE_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION
                ? yield* Effect.gen(function* () {
                    if (
                      collectiveOwners._tag === "None" ||
                      collectiveProvisions._tag === "None"
                    )
                      return yield* Effect.fail(
                        birthError(
                          "root_unavailable",
                          "Collective Task birth requires the real owner-policy and provision issuer services.",
                        ),
                      )
                    yield* collectiveProvisions.value.verify({
                      witness: admission.space.provisionWitness,
                      admissionFingerprint: admission.admissionFingerprint,
                      taskId: admission.taskId,
                      owner: admission.ownerPrincipal,
                      actor: admission.actingPrincipal,
                    })
                    const computer = yield* localComputer.current()
                    if (
                      !(yield* collectiveOwners.value.mayHold({
                        owner: admission.ownerPrincipal,
                        computerId: computer.computerId,
                        at: birthAt,
                      }))
                    )
                      return yield* Effect.fail(
                        birthError(
                          "root_unavailable",
                          "A Task in a collective's Space starts on a computer the collective owns, and this computer is not one of them.",
                        ),
                      )
                    return yield* collectiveOwners.value.resolve({
                      owner: admission.ownerPrincipal,
                      spaceId: admission.space.scope.space.spaceId,
                      at: birthAt,
                    })
                  })
                : null
            const identity =
              admission.ownerContext.kind === "context_identity"
                ? yield* identities.getIdentity(admission.ownerContext)
                : collectiveOwner?.identity
            if (
              admission.schemaVersion ===
              CONTEXT_LAW_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION
            ) {
              if (contextProvisions._tag === "None")
                return yield* Effect.fail(
                  birthError(
                    "root_unavailable",
                    "Context Task birth requires the actual original-owner root Task and space provision authority.",
                  ),
                )
              yield* contextProvisions.value.verify({
                witness: admission.space.provisionWitness,
                admissionFingerprint: admission.admissionFingerprint,
                taskId: admission.taskId,
                owner: admission.ownerPrincipal,
                actor: admission.actingPrincipal,
              })
            }
            if (!identity) {
              return yield* Effect.fail(
                birthError(
                  "root_unavailable",
                  "Task-seat birth requires the owner's identity on this computer.",
                ),
              )
            }
            const computer = yield* localComputer
              .current()
              .pipe(
                Effect.mapError((cause) =>
                  birthError(
                    "holder_unavailable",
                    "The space birth authority could not select the admitting local computer as holder.",
                    cause,
                  ),
                ),
              )
            const lawFrontierDigest =
              admission.space.lawFrontier.commitmentDigest
            const leasePolicy = {
              policyId: "seat-policy:space-task",
              revision: 1,
              policyDigest: TASK_SEAT_LEASE_POLICY_DIGEST,
              maximumLeaseMs: 300_000,
              clockUncertaintyMs: 30_000,
              safeRecoveryWaitMs: 360_000,
              maximumUnattendedRenewalMs: 0,
              everySinkImmediatelyFenceable: false,
            }
            const recoveryAuthority = {
              kind: "context_owner" as const,
              owner: admission.ownerPrincipal,
            }
            const leaseNotAfter = addMilliseconds(
              birthAt,
              leasePolicy.maximumLeaseMs,
            )
            const requestedMaxRenewableUntil = addMilliseconds(
              birthAt,
              86_400_000,
            )
            if (authors.ensureLocalAuthor === undefined) {
              return yield* Effect.fail(
                birthError(
                  "author_unavailable",
                  "The production certified-author lifecycle cannot establish the admitting computer under the Task space law.",
                ),
              )
            }
            const ensureLocalAuthor = authors.ensureLocalAuthor
            const trustScope = fleetOwnerFactScope(admission.ownerContext)
            const trustPolicy = yield* withVerifier(
              authorPolicy({
                family: "fleet_trust",
                scope: trustScope,
                lawFrontierDigest,
                ownerContextId: fleetOwnerRefId(admission.ownerContext),
                activeFrom: birthAt,
              }),
            )
            const trustEntitlement = yield* withVerifier(
              entitlement({
                family: "fleet_trust",
                scope: trustScope,
                lawFrontierDigest,
                revocationFrontierDigest:
                  admission.space.lawFrontier.revocationFrontierDigest,
                computerId: computer.computerId,
                issuedAt: birthAt,
              }),
            )
            const trustEntitlementFrontierDigest = yield* canonicalId(
              "outer.task-seat-birth.computer-author-entitlement-frontier.v1",
              canonicalJson(trustScope),
              lawFrontierDigest,
              admission.space.lawFrontier.revocationFrontierDigest,
              trustEntitlement.entitlementDigest,
            )
            const resolveExistingAuthor = () =>
              authors
                .resolveLocalAuthor({
                  computer,
                  lawFrontierDigest,
                  signatureDomain: TASK_SEAT_BIRTH_SIGNATURE_DOMAIN,
                  issuedAt: birthAt,
                  expiresAt: addMilliseconds(birthAt, 1),
                })
                .pipe(
                  Effect.flatMap((bound) =>
                    authors.adoptLocalAuthor({
                      identity,
                      computer,
                      sourceLawFrontierDigest: lawFrontierDigest,
                      lawFrontierDigest,
                      authority: certifiedAuthorFactAuthority(bound.authority),
                      signatureDomain: TASK_SEAT_BIRTH_SIGNATURE_DOMAIN,
                      issuedAt: birthAt,
                      expiresAt: addMilliseconds(birthAt, 1),
                      admittedAt: birthAt,
                    }),
                  ),
                )
            const ensureAuthor = (expiresAt: string) =>
              ensureLocalAuthor({
                identity,
                computer,
                lawFrontierDigest,
                authority: {
                  authorPolicy: trustPolicy,
                  entitlement: trustEntitlement,
                  retention: TASK_SEAT_RETENTION_POLICY,
                  entitlementFrontierDigest: trustEntitlementFrontierDigest,
                },
                signatureDomain: TASK_SEAT_BIRTH_SIGNATURE_DOMAIN,
                issuedAt: birthAt,
                expiresAt: addMilliseconds(leaseNotAfter, 390_000),
                enrollmentExpiresAt: expiresAt,
                generation: 1,
                admittedAt: birthAt,
              })
            const enrollAuthor = () =>
              Effect.gen(function* () {
                const spaceAuthority = yield* resolveSpaceRulesSeat({
                  database,
                  facts,
                  spaceId: admission.space.scope.space.spaceId,
                  at: birthAt,
                }).pipe(
                  Effect.catch((cause) =>
                    cause.code === "seat_absent"
                      ? Effect.succeed(null)
                      : Effect.fail(cause),
                  ),
                )
                if (spaceAuthority === null)
                  return yield* ensureAuthor(requestedMaxRenewableUntil)
                if (
                  canonicalJson(spaceAuthority.seat.recoveryAuthority) !==
                  canonicalJson(recoveryAuthority)
                ) {
                  if (
                    admission.schemaVersion !==
                    CONTEXT_LAW_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION
                  )
                    return yield* Effect.fail(
                      birthError(
                        "author_unavailable",
                        "Foreign Space Task birth requires the verified original-owner root Task provision.",
                      ),
                    )
                  return yield* ensureAuthor(requestedMaxRenewableUntil)
                }
                if (
                  spaceAuthority.seat.holderComputer.computerId !==
                    computer.computerId ||
                  spaceAuthority.seat.status !== "active"
                )
                  return yield* ensureAuthor(requestedMaxRenewableUntil)
                return yield* authors.adoptLocalAuthor({
                  identity,
                  computer,
                  sourceLawFrontierDigest:
                    spaceAuthority.seat.lawFrontier.lawFrontierDigest,
                  lawFrontierDigest,
                  authority: {
                    authorPolicy: trustPolicy,
                    entitlement: trustEntitlement,
                    retention: TASK_SEAT_RETENTION_POLICY,
                    entitlementFrontierDigest: trustEntitlementFrontierDigest,
                  },
                  signatureDomain: TASK_SEAT_BIRTH_SIGNATURE_DOMAIN,
                  issuedAt: birthAt,
                  expiresAt: leaseNotAfter,
                  admittedAt: birthAt,
                })
              })
            const author = yield* resolveExistingAuthor().pipe(
              Effect.catch((cause) =>
                cause.code === "projection_refused"
                  ? enrollAuthor()
                  : Effect.fail(cause),
              ),
              Effect.mapError((cause) =>
                birthError(
                  "author_unavailable",
                  "The exact Task-owner Context author for the admitting holder computer is unavailable.",
                  cause,
                ),
              ),
            )
            if (
              fleetOwnerRefId(author.authority.context) !==
                fleetOwnerRefId(admission.ownerContext) ||
              author.identity.author.computer.computerId !== computer.computerId
            ) {
              return yield* Effect.fail(
                birthError(
                  "author_unavailable",
                  "Birth holder, Task-fact author, and seat-fact author must be the same admitted computer under the Task-owner Context.",
                ),
              )
            }
            const scope = admission.space.scope
            const maxRenewableUntil = new Date(
              Math.min(
                Date.parse(requestedMaxRenewableUntil),
                Date.parse(author.identity.expiresAt) - 390_000,
              ),
            ).toISOString()
            if (maxRenewableUntil < leaseNotAfter)
              return yield* Effect.fail(
                birthError(
                  "author_unavailable",
                  "The admitted author cannot cover the initial Task lease and committed recovery margin.",
                ),
              )
            const taskPolicy = yield* withVerifier(
              authorPolicy({
                family: "task",
                scope,
                lawFrontierDigest,
                ownerContextId: fleetOwnerRefId(admission.ownerContext),
                activeFrom: birthAt,
              }),
            )
            const seatPolicy = yield* withVerifier(
              authorPolicy({
                family: "seat",
                scope,
                lawFrontierDigest,
                ownerContextId: fleetOwnerRefId(admission.ownerContext),
                activeFrom: birthAt,
              }),
            )
            const revocationFrontierDigest =
              admission.space.lawFrontier.revocationFrontierDigest
            const taskEntitlement = yield* withVerifier(
              entitlement({
                family: "task",
                scope,
                lawFrontierDigest,
                revocationFrontierDigest,
                computerId: computer.computerId,
                issuedAt: birthAt,
              }),
            )
            const seatEntitlement = yield* withVerifier(
              entitlement({
                family: "seat",
                scope,
                lawFrontierDigest,
                revocationFrontierDigest,
                computerId: computer.computerId,
                issuedAt: birthAt,
              }),
            )
            const entitlementFrontierDigest = yield* withVerifier(
              digestValue({
                namespace: "outer.task-seat-birth.entitlement-frontier.v1",
                scope,
                lawFrontierDigest,
                revocationFrontierDigest,
                taskEntitlementDigest: taskEntitlement.entitlementDigest,
                seatEntitlementDigest: seatEntitlement.entitlementDigest,
              }),
            )
            const taskStreamId = `fleet-stream:${yield* canonicalId(
              "outer.fleet-fact.stream.task.v1",
              canonicalJson(scope),
              admission.taskId,
              computer.computerId,
              lawFrontierDigest,
            )}`
            const taskEnvelope = yield* withVerifier(
              makeEnvelope({
                record: admission,
                recordSchemaVersion: TASK_SEAT_RECORD_SCHEMA_VERSION,
                family: "task",
                taskId: admission.taskId,
                scope,
                author: author.identity.author,
                signingKeyId: author.identity.signingKey.keyId,
                sign: author.signCanonicalFleetFactPayload,
                authorPolicy: taskPolicy,
                entitlement: taskEntitlement,
                verifierComputer: computer,
                assuranceBasisRef: author.identity.author.certificateRef,
                assuranceBasisDigest: author.identity.author.certificateDigest,
                causalParents: [],
                streamId: taskStreamId,
                previousFact: null,
                acceptedAt: birthAt,
              }),
            )
            const taskFrontier = yield* withVerifier(
              makeFrontier({
                previous: null,
                scope,
                computer,
                lawFrontierDigest,
                entitlementFrontierDigest,
                observedAt: birthAt,
                streamId: taskStreamId,
                sequence: 1,
                factId: taskEnvelope.factId,
              }),
            )
            const taskReceipt = yield* facts
              .admitLocal({
                envelope: taskEnvelope,
                frontier: taskFrontier,
                expectedContext: admission.ownerContext,
                expectedComputer: computer,
                expectedScope: scope,
                certifyingKey: yield* authors.certifyingKey({
                  identity,
                  computer,
                }),
                certifiedAuthor: author.identity,
                admittedAt: birthAt,
              })
              .pipe(
                Effect.mapError((cause) =>
                  birthError(
                    "fact_refused",
                    "The canonical Task birth fact was refused.",
                    cause,
                  ),
                ),
              )
            const taskFact = factRef(taskReceipt.factId)
            const seatId = `seat:task:${yield* canonicalId(
              "outer.fleet-seat.identity.v1",
              admission.taskId,
              canonicalJson(scope),
            )}`
            const leaseId = `lease:task:${yield* canonicalId(
              "outer.fleet-seat.lease.v1",
              seatId,
              "1",
              "1",
              leasePolicy.policyDigest,
              birthAt,
              leaseNotAfter,
              maxRenewableUntil,
            )}`
            const seatStreamId = `fleet-stream:${yield* canonicalId(
              "outer.fleet-fact.stream.seat.v1",
              canonicalJson(scope),
              admission.taskId,
              computer.computerId,
              lawFrontierDigest,
            )}`
            const transitionId = `fleet-seat-transition:${yield* canonicalId(
              "outer.fleet-seat.birth-active.v1",
              seatId,
              "1",
              "1",
              "0",
              admission.admissionFingerprint,
              birthAt,
            )}`
            const controlFrontierDigest = yield* canonicalId(
              "outer.task-seat-birth.control-frontier.v1",
              canonicalJson(scope),
              admission.taskId,
              admission.space.provisionWitness.witnessDigest,
              lawFrontierDigest,
              taskFrontier.frontierId,
              entitlementFrontierDigest,
              taskEntitlement.entitlementDigest,
              seatEntitlement.entitlementDigest,
              leasePolicy.policyDigest,
              computer.computerId,
            )
            const seat = decodeFleetSeatEnvelope({
              schemaVersion: FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
              seatId,
              object: {
                family: "task",
                objectId: admission.taskId,
                scope,
              },
              holderComputer: computer,
              recoveryGeneration: 1,
              epoch: 1,
              leaseId,
              leaseNotAfter,
              maxRenewableUntil,
              leasePolicy,
              recoveryAuthority,
              recoveryRevision: 1,
              predecessorFact: taskFact,
              lawFrontier: taskFrontier,
              entitlementFrontier: taskFrontier,
              controlFrontierDigest,
              status: "active",
              parkedFor: null,
              handoff: null,
              recovery: null,
              conflicts: [],
              lastTransitionId: transitionId,
              updatedAt: birthAt,
            })
            const seatEnvelope = yield* withVerifier(
              makeEnvelope({
                record: seat,
                recordSchemaVersion: FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
                family: "seat",
                taskId: admission.taskId,
                scope,
                author: author.identity.author,
                signingKeyId: author.identity.signingKey.keyId,
                sign: author.signCanonicalFleetFactPayload,
                authorPolicy: seatPolicy,
                entitlement: seatEntitlement,
                verifierComputer: computer,
                assuranceBasisRef: author.identity.author.certificateRef,
                assuranceBasisDigest: author.identity.author.certificateDigest,
                causalParents: [taskFact],
                streamId: seatStreamId,
                previousFact: null,
                acceptedAt: birthAt,
              }),
            )
            const seatFrontier = yield* withVerifier(
              makeFrontier({
                previous: taskFrontier,
                scope,
                computer,
                lawFrontierDigest,
                entitlementFrontierDigest,
                observedAt: birthAt,
                streamId: seatStreamId,
                sequence: 1,
                factId: seatEnvelope.factId,
              }),
            )
            const seatReceipt = yield* facts
              .admitLocal({
                envelope: seatEnvelope,
                frontier: seatFrontier,
                expectedContext: admission.ownerContext,
                expectedComputer: computer,
                expectedScope: scope,
                certifyingKey: yield* authors.certifyingKey({
                  identity,
                  computer,
                }),
                certifiedAuthor: author.identity,
                admittedAt: birthAt,
              })
              .pipe(
                Effect.mapError((cause) =>
                  birthError(
                    "fact_refused",
                    "The canonical initial Task-seat fact was refused.",
                    cause,
                  ),
                ),
              )
            yield* rememberSeatBirth(facts, {
              fact: {
                factId: seatEnvelope.factId,
                recordFamily: seatEnvelope.payload.recordFamily,
                recordSchemaVersion: seatEnvelope.payload.recordSchemaVersion,
                recordRef: seatEnvelope.payload.recordRef,
                envelope: seatEnvelope,
              },
              seat,
              frontier: seatFrontier,
            })
            yield* holdOnceCommitted(seat)
            return yield* Schema.decodeUnknownEffect(
              TaskSeatBirthReceiptSchema,
            )(
              {
                schemaVersion: TASK_SEAT_BIRTH_RECEIPT_SCHEMA_VERSION,
                replayKey: admission.replayKey,
                taskId: admission.taskId,
                taskFact: receiptProjection(taskReceipt),
                seatFact: receiptProjection(seatReceipt),
                seat,
                admittedAt: birthAt,
              },
              { onExcessProperty: "error" },
            ).pipe(
              Effect.mapError((cause) =>
                birthError(
                  "fact_refused",
                  "The Task-seat birth receipt failed strict schema validation.",
                  cause,
                ),
              ),
            )
          }),
          database,
        ).pipe(
          Effect.mapError((cause) =>
            cause instanceof TaskSeatBirthAuthorityError ||
            cause instanceof PlatformError
              ? cause
              : birthError(
                  "fact_refused",
                  "Task-seat birth could not atomically admit its exact two-fact authority chain.",
                  cause,
                ),
          ),
        ),
    })
  }),
)

export class TaskSeatDecisionAuthority extends EffectContext.Service<
  TaskSeatDecisionAuthority,
  {
    readonly maintain: (input: {
      readonly taskId: string
      readonly scope: FleetFactScope
      readonly renewal?: typeof SEAT_RENEWAL
    }) => Effect.Effect<
      CurrentSeatedObjectFleetDecision,
      TaskSeatBirthAuthorityError,
      Crypto.Crypto
    >
  }
>()("@outer/distro/TaskSeatDecisionAuthority") {}

const keptSeatCodes = {
  held_elsewhere: "held_elsewhere",
  catching_up: "holder_unavailable",
  recovery_not_safe: "holder_unavailable",
  input_invalid: "admission_invalid",
  owner_unavailable: "admission_invalid",
  root_unavailable: "root_unavailable",
  author_unavailable: "author_unavailable",
  seat_unavailable: "fact_refused",
  fact_refused: "fact_refused",
} as const satisfies Record<
  SeatedObjectAuthorityError["code"],
  TaskSeatBirthAuthorityError["code"]
>

export const taskSeatDecisionAuthorityLayer = Layer.effect(
  TaskSeatDecisionAuthority,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const seats = yield* TaskSeatHandoff
    const tenancyOf = (taskId: string) =>
      database.db
        .select({
          spaceId: taskRows.spaceId,
          settlement: taskRows.settlementJson,
          ownerKind: outerUserSpaces.ownerPrincipalKind,
          ownerId: outerUserSpaces.ownerPrincipalId,
        })
        .from(taskRows)
        .innerJoin(outerUserSpaces, eq(outerUserSpaces.id, taskRows.spaceId))
        .where(eq(taskRows.taskId, taskId))
        .get()
    const maintain = (input: {
      readonly taskId: string
      readonly scope: FleetFactScope
      readonly renewal?: typeof SEAT_RENEWAL
    }) =>
      Effect.gen(function* () {
        const tenancy = yield* tenancyOf(input.taskId)
        if (
          tenancy === undefined ||
          input.scope.kind !== "space" ||
          input.scope.space.spaceId !== tenancy.spaceId
        )
          return yield* Effect.fail(
            birthError(
              "admission_invalid",
              "The Task's seat, its Space and its retained row must name the same Task.",
            ),
          )
        const settlement = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.NullOr(Schema.Struct({ lifecycle: Schema.String })),
          ),
        )(tenancy.settlement ?? "null")
        if (settlement?.lifecycle === "terminal")
          return yield* Effect.fail(
            birthError(
              "admission_invalid",
              "Terminal Task cannot renew authority or reserve a new decision.",
            ),
          )
        return yield* seats
          .keep({
            taskId: input.taskId,
            spaceId: tenancy.spaceId,
            ownerPrincipal:
              tenancy.ownerKind === "collective"
                ? { kind: "collective", collectiveContextId: tenancy.ownerId }
                : {
                    kind: "context_identity",
                    contextIdentityId: tenancy.ownerId,
                  },
            ...(input.renewal === undefined ? {} : { renewal: input.renewal }),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new TaskSeatBirthAuthorityError({
                  code: keptSeatCodes[cause.code],
                  message: cause.message,
                  cause,
                  ...(cause.possibleAt === undefined
                    ? {}
                    : { possibleAt: cause.possibleAt }),
                }),
            ),
          )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TaskSeatBirthAuthorityError
            ? cause
            : birthError(
                "fact_refused",
                "The Task's seat could not be kept.",
                cause,
              ),
        ),
      )
    return TaskSeatDecisionAuthority.of({ maintain })
  }),
)

export class TaskSeatLifecycle extends EffectContext.Service<
  TaskSeatLifecycle,
  {
    readonly tick: (input: {
      readonly together: boolean
      readonly retryResting: boolean
    }) => Effect.Effect<
      ReadonlyArray<{
        readonly taskId: string
        readonly status: "maintained" | "refused" | "idle"
      }>,
      TaskSeatBirthAuthorityError
    >
    readonly nextDueAt: Effect.Effect<number | null>
    readonly returned: PubSub.PubSub<void>
    readonly used: Effect.Effect<void>
  }
>()("@outer/distro/TaskSeatLifecycle") {}

const SEAT_REST_MS = 60_000

const SEAT_TICK_MIN_MS = 1_000

const SEAT_FACT_TABLES = ["outer_fleet_facts"]

const SEAT_BACKLOG_SPREAD_MIN_MS = 10_000

const SEAT_BACKLOG_SPREAD_PER_SEAT_MS = 30

const SEAT_BACKLOG_LEASE_MARGIN_MS = 30_000

const SEAT_LAST_LOOK_MS = 30_000

const SEAT_HORIZON_LEAD_MS = 300_000

const SEAT_USED_RECENTLY_MS = 2 * 86_400_000

const SEAT_USES_READ_AT_ONCE = 500

const SEAT_IN_USE_STATUSES = [
  "running",
  "finishing",
] as const satisfies ReadonlyArray<TaskRowStatus>

const SEAT_ON_DEMAND_CATCH_UP_WAIT_MS = 20_000

const SEAT_TRANSITIONS_SETTING_LEASE: ReadonlyArray<string> = [
  "renew",
  "resume",
  "roll_over",
  "commit_handoff",
  "commit_recovery",
  "adjudicate",
]

const SEAT_TRANSITIONS_SETTING_HORIZON: ReadonlyArray<string> = [
  "roll_over",
  "commit_handoff",
  "commit_recovery",
  "adjudicate",
]

type TaskSeatUse = {
  readonly inUse: boolean
  readonly recent: boolean
  readonly settled: boolean
}

type TaskSeatTicked = {
  readonly taskId: string
  readonly status: "maintained" | "refused" | "idle"
}

type TaskSeatPlan =
  | { readonly kind: "maintain"; readonly refresh: boolean }
  | { readonly kind: "wait"; readonly until: number }
  | { readonly kind: "let_go" }

function taskSeatPlan(
  seat: HeldTaskSeat,
  use: TaskSeatUse | undefined,
  at: number,
  mayRest: boolean,
): TaskSeatPlan {
  if (use === undefined || use.inUse || (!mayRest && seat.leaseNotAfter >= at))
    return { kind: "maintain", refresh: false }
  if (use.settled) return { kind: "let_go" }
  if (!Number.isFinite(seat.leaseNotAfter))
    return { kind: "maintain", refresh: true }
  const lastLook = seat.leaseNotAfter - SEAT_LAST_LOOK_MS
  if (at < lastLook) return { kind: "wait", until: lastLook }
  if (!use.recent || !Number.isFinite(seat.horizon) || seat.horizon <= at)
    return { kind: "let_go" }
  const refreshAt = seat.horizon - SEAT_HORIZON_LEAD_MS
  return at < refreshAt
    ? { kind: "wait", until: refreshAt }
    : { kind: "maintain", refresh: true }
}

export const taskSeatLifecycleLayer = Layer.effect(
  TaskSeatLifecycle,
  Effect.gen(function* () {
    const authority = yield* TaskSeatDecisionAuthority
    const kernel = yield* TaskCommandService
    const database = yield* SqliteGatewayDatabase
    const held = yield* HeldTaskSeats
    const onDemand = yield* TaskSeatsOnDemand
    const pairings = yield* OuterComputerPairingRepository
    const availability = yield* ComputerAvailability
    const liveness = yield* SeatLiveness
    const facts = yield* FleetFactRepository
    const crypto = yield* Crypto.Crypto
    const lateContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof recordLateTaskDecisions>>
      >()
    const localComputer = yield* LocalComputerIdentity
    const returned = yield* PubSub.sliding<void>(1)
    let listed = false
    let seatFactsSeen: number | undefined
    const sweptOnce = new Set<string>()
    const liveAttempt = database.db
      .select({ attemptId: executionAttempts.attemptId })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, taskRows.taskId),
          isNull(executionAttempts.outcome),
        ),
      )
    const inUse = sql<number>`(${inArray(taskRows.status, [...SEAT_IN_USE_STATUSES])} or exists ${liveAttempt})`
    const newestFactRow = database.db
      .select({ rowid: sql<number | null>`max(rowid)` })
      .from(outerFleetFacts)
      .get()
      .pipe(Effect.map((row) => row?.rowid ?? 0))
    const listHeld = Effect.gen(function* () {
      if (seatFactsSeen === undefined) seatFactsSeen = yield* newestFactRow
      const computerId = (yield* localComputer.current()).computerId
      const at = yield* Clock.currentTimeMillis
      const usedSince = new Date(at - SEAT_USED_RECENTLY_MS).toISOString()
      const newestSeat = alias(outerFleetFacts, "newest_seat_fact")
      const seatCandidate = alias(outerFleetFacts, "newest_seat_candidate")
      const newestSetting = (
        name: string,
        kinds: ReadonlyArray<string>,
        fields: ReadonlyArray<string>,
      ) => {
        const fact = alias(outerFleetFacts, name)
        const value = (field: string) =>
          sql`json_extract(${fact.envelopeJson}, ${`$.payload.payload.value.${field}`})`
        return database.db
          .select({
            value: sql<
              string | null
            >`coalesce(${sql.join(fields.map(value), sql`, `)})`,
          })
          .from(fact)
          .where(
            and(
              eq(fact.scopeKind, outerFleetFacts.scopeKind),
              eq(fact.scopeIdentityId, outerFleetFacts.scopeIdentityId),
              eq(fact.recordFamily, "seat"),
              eq(fact.recordRef, outerFleetFacts.recordRef),
              or(
                eq(
                  fact.recordSchemaVersion,
                  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
                ),
                and(
                  eq(
                    fact.recordSchemaVersion,
                    FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
                  ),
                  inArray(value("kind"), [...kinds]),
                ),
              ),
            ),
          )
          .orderBy(sql`${sql.identifier(name)}.rowid desc`)
          .limit(1)
      }
      const births = yield* database.db
        .select({
          taskId: outerFleetFacts.recordRef,
          scopeJson: sql<string>`json_extract(${outerFleetFacts.envelopeJson}, '$.context.scope')`,
          seatAuthorComputerId: newestSeat.authorComputerId,
          taskStatus: taskRows.status,
          inUse,
          recent: sql<number>`${taskRows.updatedAt} >= ${usedSince}`,
          leaseNotAfter: sql<string | null>`${newestSetting(
            "seat_lease_fact",
            SEAT_TRANSITIONS_SETTING_LEASE,
            ["nextLeaseNotAfter", "targetLeaseNotAfter", "leaseNotAfter"],
          )}`,
          horizon: sql<
            string | null
          >`case when not ${inUse} and ${taskRows.updatedAt} >= ${usedSince} then ${newestSetting(
            "seat_horizon_fact",
            SEAT_TRANSITIONS_SETTING_HORIZON,
            ["targetMaxRenewableUntil", "maxRenewableUntil"],
          )} end`,
        })
        .from(outerFleetFacts)
        .leftJoin(taskRows, eq(taskRows.taskId, outerFleetFacts.recordRef))
        .leftJoin(
          newestSeat,
          eq(
            sql`${sql.identifier("newest_seat_fact")}.rowid`,
            database.db
              .select({
                rowid: sql<number>`max(${sql.identifier("newest_seat_candidate")}.rowid)`,
              })
              .from(seatCandidate)
              .where(
                and(
                  eq(seatCandidate.scopeKind, outerFleetFacts.scopeKind),
                  eq(
                    seatCandidate.scopeIdentityId,
                    outerFleetFacts.scopeIdentityId,
                  ),
                  eq(seatCandidate.recordFamily, "seat"),
                  eq(seatCandidate.recordRef, outerFleetFacts.recordRef),
                ),
              ),
          ),
        )
        .where(
          and(
            isNull(outerFleetFacts.rootId),
            eq(
              outerFleetFacts.recordSchemaVersion,
              TASK_SEAT_RECORD_SCHEMA_VERSION,
            ),
            eq(outerFleetFacts.recordFamily, "task"),
            isNull(taskRows.settlementJson),
          ),
        )
      const found: Array<{
        readonly taskId: string
        readonly scope: FleetFactScope
        readonly maintainAfter: number
        readonly leaseNotAfter: number
        readonly horizon: number
        readonly waiting: boolean
      }> = []
      for (const birth of births) {
        if (held.has(birth.taskId)) continue
        const scope = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(FleetFactScopeSchema),
        )(birth.scopeJson).pipe(Effect.option)
        if (Option.isNone(scope)) continue
        const mine = birth.seatAuthorComputerId === computerId
        const leaseNotAfter =
          mine && birth.leaseNotAfter !== null
            ? Date.parse(birth.leaseNotAfter)
            : Number.NaN
        const horizon =
          mine && birth.horizon !== null
            ? Date.parse(birth.horizon)
            : Number.NaN
        const maintainAfter =
          !mine ||
          birth.leaseNotAfter === null ||
          !Number.isFinite(leaseNotAfter)
            ? 0
            : birth.inUse === 1 || leaseNotAfter > at
              ? leaseRenewalDueAt(
                  { expiresAt: birth.leaseNotAfter },
                  SEAT_RENEWAL,
                )
              : birth.recent === 1 && Number.isFinite(horizon) && horizon > at
                ? horizon - SEAT_HORIZON_LEAD_MS
                : undefined
        if (maintainAfter === undefined) continue
        found.push({
          taskId: birth.taskId,
          scope: scope.value,
          maintainAfter,
          leaseNotAfter,
          horizon,
          waiting: birth.taskStatus === "waiting",
        })
      }
      const backlog = found
        .filter(
          (seat) =>
            seat.waiting &&
            seat.maintainAfter <= at &&
            seat.leaseNotAfter - SEAT_BACKLOG_LEASE_MARGIN_MS > at,
        )
        .toSorted((left, right) => left.maintainAfter - right.maintainAfter)
      const spreadMs = Math.max(
        SEAT_BACKLOG_SPREAD_MIN_MS,
        backlog.length * SEAT_BACKLOG_SPREAD_PER_SEAT_MS,
      )
      const spread = new Map(
        backlog.map(
          (seat, index) =>
            [
              seat.taskId,
              Math.min(
                at + (spreadMs * index) / backlog.length,
                seat.leaseNotAfter - SEAT_BACKLOG_LEASE_MARGIN_MS,
              ),
            ] as const,
        ),
      )
      for (const seat of found) sweptOnce.add(seat.taskId)
      for (const seat of found)
        held.set(seat.taskId, {
          scope: seat.scope,
          maintainAfter:
            spread.get(seat.taskId) ??
            (seat.maintainAfter <= at ? 0 : seat.maintainAfter),
          renews: true,
          leaseNotAfter: seat.leaseNotAfter,
          horizon: seat.horizon,
        })
      listed = true
    })
    const readUses = (taskIds: ReadonlyArray<string>, at: number) =>
      Effect.gen(function* () {
        const usedSince = new Date(at - SEAT_USED_RECENTLY_MS).toISOString()
        const uses = new Map<string, TaskSeatUse>()
        for (
          let from = 0;
          from < taskIds.length;
          from += SEAT_USES_READ_AT_ONCE
        ) {
          const rows = yield* database.db
            .select({
              taskId: taskRows.taskId,
              inUse,
              updatedAt: taskRows.updatedAt,
              settled: sql<number>`${taskRows.settlementJson} is not null`,
            })
            .from(taskRows)
            .where(
              inArray(
                taskRows.taskId,
                taskIds.slice(from, from + SEAT_USES_READ_AT_ONCE),
              ),
            )
          for (const row of rows)
            uses.set(row.taskId, {
              inUse: row.inUse === 1,
              recent: row.updatedAt >= usedSince,
              settled: row.settled === 1,
            })
        }
        return uses
      })
    const restingUntil = new Map<string, number>()
    const resting = (taskId: string, at: number) =>
      (restingUntil.get(taskId) ?? 0) > at
    const holdOnDemand = (taskId: string, scope: FleetFactScope) =>
      authority.maintain({ taskId, scope }).pipe(
        Effect.catchIf(
          (cause) =>
            cause.code === "holder_unavailable" &&
            cause.possibleAt === undefined,
          (cause) =>
            SqliteTransactionContext.pipe(
              Effect.flatMap((transaction) =>
                Option.isSome(transaction)
                  ? Effect.fail(cause)
                  : availability.untilCaughtUp.pipe(
                      Effect.timeout(
                        Duration.millis(SEAT_ON_DEMAND_CATCH_UP_WAIT_MS),
                      ),
                      Effect.option,
                      Effect.andThen(authority.maintain({ taskId, scope })),
                    ),
              ),
            ),
        ),
      )
    const seatsUsed = yield* Queue.sliding<void>(1)
    const used = (taskId: string) =>
      Effect.gen(function* () {
        const seat = held.get(taskId)
        if (seat === undefined) return
        const at = yield* Clock.currentTimeMillis
        const renewalDueAt = Number.isFinite(seat.leaseNotAfter)
          ? seat.leaseNotAfter - SEAT_RENEWAL.renewWithinMs
          : at
        if (seat.maintainAfter <= renewalDueAt) return
        held.set(taskId, { ...seat, maintainAfter: renewalDueAt })
        restingUntil.delete(taskId)
        yield* Queue.offer(seatsUsed, undefined)
      })
    const resume = ({
      taskId,
      scope,
    }: {
      readonly taskId: string
      readonly scope: FleetFactScope
    }) =>
      holdOnDemand(taskId, scope).pipe(
        Effect.tap((decision) =>
          Effect.sync(() => {
            held.set(taskId, heldTaskSeat(scope, decision.seat))
            restingUntil.delete(taskId)
          }),
        ),
        Effect.tap(() =>
          Effect.logInfo(
            "A Task's seat rested while nothing needed it; this computer held it again for the decision that needs it.",
            { code: "seat_held_on_demand", taskId },
          ),
        ),
        Effect.as<TaskSeatHold>({ kind: "held" }),
        Effect.catch((cause) =>
          Effect.logInfo("A Task's resting seat could not be held again yet.", {
            taskId,
            code: cause.code,
            cause: cause.message,
            ...(cause.possibleAt === undefined
              ? {}
              : { possibleAt: cause.possibleAt }),
          }).pipe(
            Effect.as<TaskSeatHold>(
              cause.code === "holder_unavailable" &&
                cause.possibleAt !== undefined
                ? { kind: "fenced", until: cause.possibleAt }
                : { kind: "refused" },
            ),
          ),
        ),
        Effect.withSpan("task-seats.on-demand", { attributes: { taskId } }),
        Effect.provideService(Crypto.Crypto, crypto),
      )
    yield* onDemand.serve({ resume, used })
    const lost = (taskId: string, scope: FleetFactScope) =>
      recordLateTaskDecisions({ taskId, scope }).pipe(
        Effect.provide(lateContext),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The decisions this computer made on a Task after it was taken over could not be recorded; the next start tries again.",
            { taskId, cause: Cause.pretty(cause) },
          ),
        ),
        Effect.andThen(makeParkedReturnsDue(database, taskId)),
      )
    const watchAgain = new Set<string>()
    let watchAgainAt: number | null = null
    const seatsChangedSince = Effect.gen(function* () {
      const newest = yield* newestFactRow
      const from = seatFactsSeen
      seatFactsSeen = newest
      if (from === undefined || newest <= from) return new Set<string>()
      return new Set(
        (yield* database.db
          .select({ recordRef: outerFleetFacts.recordRef })
          .from(outerFleetFacts)
          .where(
            and(
              sql`rowid > ${from}`,
              sql`rowid <= ${newest}`,
              eq(outerFleetFacts.recordFamily, "seat"),
            ),
          )).flatMap((row) => (held.has(row.recordRef) ? [row.recordRef] : [])),
      )
    })
    const watchHeld = (at: number) =>
      Effect.gen(function* () {
        yield* Effect.annotateCurrentSpan({ held: held.size })
        const paired = (yield* pairings.listActivePairedComputers()).some(
          (pair) => pair.status === "active" && pair.revokedAt === null,
        )
        if (!paired) return []
        const changed = new Set([...(yield* seatsChangedSince), ...watchAgain])
        watchAgain.clear()
        watchAgainAt = null
        const swept = new Set(
          [...sweptOnce].filter((taskId) => !changed.has(taskId)),
        )
        sweptOnce.clear()
        if (changed.size === 0 && swept.size === 0) return []
        const me = (yield* localComputer.current()).computerId
        const when = new Date(at).toISOString()
        return yield* Effect.forEach(
          [...changed, ...swept],
          (taskId): Effect.Effect<TaskSeatTicked, never, Crypto.Crypto> => {
            const seat = held.get(taskId)
            if (seat === undefined)
              return Effect.succeed({ taskId, status: "idle" as const })
            const sweeping = swept.has(taskId)
            return resolveCurrentTaskFleetSeatDecision(facts, {
              taskId,
              scope: seat.scope,
              at: when,
              inspectLifecycle: true,
            }).pipe(
              Effect.flatMap(
                (
                  decision,
                ): Effect.Effect<TaskSeatTicked, never, Crypto.Crypto> =>
                  sweeping && decision.seat.holderComputer.computerId === me
                    ? Effect.succeed({ taskId, status: "idle" as const })
                    : decision.seat.holderComputer.computerId === me &&
                        decision.seat.status !== "parked"
                      ? maintainSeat({
                          taskId,
                          seat,
                          refresh: false,
                          together: false,
                          at,
                        })
                      : Effect.sync(() => {
                          held.delete(taskId)
                          restingUntil.delete(taskId)
                        }).pipe(
                          Effect.andThen(
                            decision.seat.holderComputer.computerId === me
                              ? Effect.void
                              : lost(taskId, seat.scope),
                          ),
                          Effect.as({ taskId, status: "idle" as const }),
                        ),
              ),
              Effect.catch(() =>
                Effect.succeed({ taskId, status: "refused" as const }),
              ),
              Effect.tap((ticked) =>
                Effect.sync(() => {
                  if (ticked.status === "refused" && held.has(taskId)) {
                    ;(sweeping ? sweptOnce : watchAgain).add(taskId)
                    watchAgainAt ??= at + SEAT_REST_MS
                  }
                }),
              ),
            )
          },
        )
      })
    const maintainSeat = (input: {
      readonly taskId: string
      readonly seat: HeldTaskSeat
      readonly refresh: boolean
      readonly together: boolean
      readonly at: number
    }): Effect.Effect<TaskSeatTicked, never, Crypto.Crypto> => {
      const { taskId, seat, at } = input
      const scope = seat.scope
      return Effect.yieldNow.pipe(
        Effect.andThen(
          kernel.withTaskLease(
            taskId,
            authority.maintain({
              taskId,
              scope,
              renewal: input.together ? SEAT_RENEWAL_TOGETHER : SEAT_RENEWAL,
            }),
          ),
        ),
        Effect.withSpan("task-seats.maintain", {
          root: true,
          attributes: { taskId, refresh: input.refresh },
        }),
        Effect.result,
        Effect.tap((result) =>
          result._tag === "Failure" && result.failure.code === "held_elsewhere"
            ? lost(taskId, scope)
            : Effect.void,
        ),
        Effect.map((result) => {
          if (result._tag === "Success") {
            const kept = heldTaskSeat(scope, result.success.seat)
            if (
              input.refresh &&
              Number.isFinite(seat.horizon) &&
              !(kept.horizon > seat.horizon)
            ) {
              held.delete(taskId)
              restingUntil.delete(taskId)
            } else {
              held.set(taskId, kept)
              if (kept.maintainAfter <= at)
                restingUntil.set(taskId, at + SEAT_REST_MS)
              else restingUntil.delete(taskId)
            }
          } else if (
            result.failure.code === "admission_invalid" ||
            result.failure.code === "held_elsewhere"
          ) {
            restingUntil.delete(taskId)
            held.delete(taskId)
          } else restingUntil.set(taskId, at + SEAT_REST_MS)
          return {
            taskId,
            status:
              result._tag === "Success"
                ? ("maintained" as const)
                : ("refused" as const),
          }
        }),
      )
    }
    return TaskSeatLifecycle.of({
      returned,
      used: Queue.take(seatsUsed),
      nextDueAt: Effect.all([
        liveness.renewalsRead,
        Clock.currentTimeMillis,
      ]).pipe(
        Effect.map(([renewed, at]) => {
          if (!renewed) return listed ? watchAgainAt : at
          let next: number | null = null
          for (const [taskId, seat] of held) {
            const due = resting(taskId, at)
              ? (restingUntil.get(taskId) ?? at)
              : seat.maintainAfter
            if (next === null || due < next) next = due
          }
          return next
        }),
      ),
      tick: ({ together, retryResting }) =>
        Effect.gen(function* () {
          if (!listed) yield* listHeld
          const at = yield* Clock.currentTimeMillis
          if (!(yield* liveness.renewalsRead)) return yield* watchHeld(at)
          const due = seatsRenewedTogether(
            [...held].filter(
              ([taskId]) => retryResting || !resting(taskId, at),
            ),
            at,
            together,
          ).toSorted(
            ([, left], [, right]) => left.leaseNotAfter - right.leaseNotAfter,
          )
          const uses = yield* readUses(
            due.map(([taskId]) => taskId),
            at,
          )
          const mayRest =
            due.length === 0 ||
            (yield* pairedComputersHeard(pairings, database))
          yield* Effect.annotateCurrentSpan({
            held: held.size,
            due: due.length,
          })
          const maintained = yield* Effect.forEach(
            due,
            ([taskId, seat]): Effect.Effect<
              TaskSeatTicked,
              never,
              Crypto.Crypto
            > => {
              const plan = taskSeatPlan(seat, uses.get(taskId), at, mayRest)
              if (plan.kind === "maintain")
                return maintainSeat({
                  taskId,
                  seat,
                  refresh: plan.refresh,
                  together,
                  at,
                })
              return Effect.sync(() => {
                if (plan.kind === "wait")
                  held.set(taskId, { ...seat, maintainAfter: plan.until })
                else {
                  held.delete(taskId)
                  restingUntil.delete(taskId)
                }
                return { taskId, status: "idle" as const }
              })
            },
          )
          if (maintained.some((seat) => seat.status === "maintained"))
            yield* PubSub.publish(returned, undefined)
          return maintained
        }).pipe(
          Effect.withSpan("task-seats.tick"),
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError((cause) =>
            cause instanceof TaskSeatBirthAuthorityError
              ? cause
              : birthError(
                  "fact_refused",
                  "Current Task seat maintenance enumeration failed.",
                  cause,
                ),
          ),
        ),
    })
  }),
)

export const taskSeatLifecycleDriverLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const lifecycle = yield* TaskSeatLifecycle
    const availability = yield* ComputerAvailability
    const seatFacts = yield* watchTableWrites(
      yield* SqliteGatewayDatabase,
      SEAT_FACT_TABLES,
    )
    let retriedAt = Number.NEGATIVE_INFINITY
    let round = true
    yield* Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      const retryResting = round || at - retriedAt >= SEAT_REST_MS
      if (retryResting) retriedAt = at
      yield* availability.peersAnswering.pipe(
        Effect.flatMap((together) =>
          lifecycle.tick({ together, retryResting }),
        ),
        Effect.catch((cause) => Effect.logError(cause)),
        survivingARound(
          "task_seat_lifecycle_tick_died",
          "A Task seat lifecycle tick died; the next tick runs when the next seat is due.",
        ),
      )
      const next = yield* lifecycle.nextDueAt
      const now = yield* Clock.currentTimeMillis
      const waitMs =
        next === null
          ? Number.POSITIVE_INFINITY
          : Math.max(SEAT_TICK_MIN_MS, next - now)
      round = yield* Effect.raceFirst(
        Number.isFinite(waitMs)
          ? Effect.sleep(Duration.millis(waitMs)).pipe(Effect.as(false))
          : Effect.never,
        Effect.raceFirst(
          Queue.take(availability.rounds).pipe(Effect.as(true)),
          Effect.raceFirst(
            lifecycle.used.pipe(Effect.as(false)),
            seatFacts
              .wait(NO_DUE_TIME)
              .pipe(
                Effect.andThen(Effect.sleep(Duration.millis(SEAT_TICK_MIN_MS))),
                Effect.as(false),
              ),
          ),
        ),
      )
    }).pipe(Effect.forever, afterGatewayStarted, Effect.forkScoped)
  }),
)
