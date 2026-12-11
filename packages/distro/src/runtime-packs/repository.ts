import { compareCanonicalText } from "@outer/utils/canonical-json"
import {
  RuntimePackCapabilityRefSchema,
  RuntimePackSupplySelectionOutcomeSchema,
  RuntimePackSupplySelectionReasonSchema,
  type RuntimePackCapabilityRef,
  type RuntimePackSupplySelectionOutcome,
  type RuntimePackSupplySelectionReason,
} from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { leaseHeldAt, type Lease } from "@outer/fencing/lease"
import { type RuntimePackAdmittedInventory } from "#outer/runtime-packs/provision-admission"
import {
  decodeAdmittedRuntimePackProvision,
  RuntimePackProvisionSchema,
  RuntimePackPolicySchema,
  RuntimePackEnvironmentSchema,
  runtimePackProvisionFingerprint,
  RuntimePackResolutionSetSchema,
  RuntimePackProvisionTargetSchema,
  RuntimePackRequirementSchema,
  type AdmittedRuntimePackProvision,
  type RuntimePackProvisionTarget,
  type RuntimePackRequirement,
  type RuntimePackPolicy,
  type RuntimePackEnvironment,
  type RuntimePackResolutionSet,
  RUNTIME_PACK_RESOLUTION_SET_SCHEMA_VERSION,
} from "@outer/services/runtime-executable"
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm"
import {
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Queue,
  Schema,
  type Stream,
  SubscriptionRef,
} from "effect"
import {
  outerRuntimePackConvergenceOperations,
  outerRuntimePackComputerRequests,
  outerRuntimePackAmbientWitnesses,
  outerRuntimePackOperationRoots,
  outerRuntimePackPolicyRevisions,
  outerRuntimePackProvisionRevisions,
  outerRuntimePackRealizations,
  outerRuntimePackResolutionMembers,
  outerRuntimePackResolutionSets,
  outerRuntimePackRevocations,
  outerRuntimePackSupplySelections,
} from "#outer/database/runtime-pack-supply-tables"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"
import type { RuntimePackResolvedRelease } from "#outer/runtime-packs/vendor-channel"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  makeRuntimePackSupplyMutation,
  type RuntimePackSupplyMutation,
} from "#outer/runtime-packs/supply-lifecycle"

export class RuntimePackRepositoryError extends Data.TaggedError(
  "RuntimePackRepositoryError",
)<{
  readonly code:
    | "not_found"
    | "conflict"
    | "corrupt"
    | "wrong_computer"
    | "wrong_owner"
    | "stale_revision"
    | "expired"
    | "replayed"
    | "revoked"
    | "witness_changed"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

const decodeRuntimePackPolicyJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RuntimePackPolicySchema),
  { onExcessProperty: "error" },
)
const decodeRuntimePackProvision = Schema.decodeUnknownEffect(
  RuntimePackProvisionSchema,
)
const decodeRuntimePackProvisionJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RuntimePackProvisionSchema),
)

export type RuntimePackPolicyRevisionInput = {
  readonly scopeKind: "product" | "host"
  readonly scopeId: string
  readonly policy: RuntimePackPolicy
  readonly policyFingerprint: `sha256:${string}`
}

export type RuntimePackConvergenceOperationInput = {
  readonly operationId: string
  readonly selectedComputerId: string
  readonly idempotencyKey: string
  readonly scopeKind: string
  readonly scopeId: string
  readonly compositionFingerprint: string
  readonly productPolicyRevisionId: string
  readonly hostPolicyRevisionId: string
  readonly targetKey: string
  readonly createdAt: string
}

export type RuntimePackConvergenceOperationRecord =
  RuntimePackConvergenceOperationInput & {
    readonly convergenceRevision: number
    readonly state: string
    readonly resolutionSetFingerprint: string | null
    readonly failureJson: string | null
    readonly updatedAt: string
  }

export type RuntimePackResolutionCommitInput = {
  readonly operationId: string
  readonly resolutionSetId: string
  readonly productPolicyRevisionId: string
  readonly hostPolicyRevisionId: string
  readonly resolutionSet: RuntimePackResolutionSet
  readonly createdAt: string
}

export type RuntimePackStoredAmbientWitness = {
  readonly witnessId: string
  readonly selectedComputerId: string
  readonly packId: string
  readonly provisionFingerprint: string
  readonly witnessSpecId: string
  readonly witnessFingerprint: string
  readonly closureFingerprint: string
  readonly state:
    | "valid"
    | "changed"
    | "unsafe"
    | "incompatible"
    | "missing"
    | "revoked"
  readonly summaryJson: string
  readonly privatePayloadJson: string
  readonly observedAt: string
  readonly validatedAt: string
}

export type RuntimePackManagedRealizationRecordInput = {
  readonly selectedComputerId: string
  readonly packId: string
  readonly provisionFingerprint: string
  readonly targetKey: string
  readonly generationFingerprint: string
  readonly treeFingerprint: string
  readonly entrypointsFingerprint: string
  readonly release: RuntimePackResolvedRelease | null
  readonly recordedAt: string
}

export type RuntimePackManagedRealizationRecord = {
  readonly realizationId: string
  readonly selectedComputerId: string
  readonly packId: string
  readonly provisionFingerprint: string
  readonly targetKey: string
  readonly generationFingerprint: string
  readonly resolvedVersion: string | null
  readonly state: string
  readonly active: boolean
  readonly previousRealizationId: string | null
}

export type RuntimePackGrantAuthorityRecord = {
  readonly resolutionSetId: string
  readonly selectedComputerId: string
  readonly productPolicyRevisionId: string
  readonly hostPolicyRevisionId: string
  readonly convergenceRevision: number
  readonly packId: string
  readonly version: string
  readonly provisionFingerprint: string
  readonly mode: "managed" | "ambient"
  readonly privateRealizationRef: string
  readonly witnessFingerprint: string
  readonly dependencyFingerprint: string
  readonly entrypoints: ReadonlyArray<string>
  readonly provision: AdmittedRuntimePackProvision
}

export type RuntimePackLaunchLease = {
  readonly launchRef: string
  readonly selectedComputerId: string
  readonly resolutionSetId: string
  readonly packId: string
  readonly providerId: string
  readonly spaceId: string
  readonly taskId: string | null
  readonly folderOperationId: string | null
  readonly lease: Lease
}

export type RuntimePackSupplySelectionInput = {
  readonly selectedComputerId: string
  readonly packId: string
  readonly target: RuntimePackProvisionTarget
  readonly targetKey: string
  readonly environment: RuntimePackEnvironment
  readonly capability: RuntimePackCapabilityRef
  readonly capabilityLabel: string
  readonly requirement: RuntimePackRequirement
  readonly reason: RuntimePackSupplySelectionReason
  readonly selectedAt: string
}

export type RuntimePackSupplySelectionRecord =
  RuntimePackSupplySelectionInput & {
    readonly lastOutcome: RuntimePackSupplySelectionOutcome | null
    readonly releasedAt: string | null
  }

export type RuntimePackSupplySelectionKey = {
  readonly selectedComputerId: string
  readonly packId: string
  readonly targetKey: string
}

export type RuntimePackRepositoryApi = {
  readonly withSupplyMutation: RuntimePackSupplyMutation
  readonly persistAdmission: (input: {
    readonly inventory: RuntimePackAdmittedInventory
    readonly admissionRevision: number
    readonly productPolicy: RuntimePackPolicyRevisionInput
    readonly hostPolicy: RuntimePackPolicyRevisionInput
    readonly admittedAt: string
  }) => Effect.Effect<"inserted" | "replayed", RuntimePackRepositoryError>
  readonly beginConvergence: (
    input: RuntimePackConvergenceOperationInput,
  ) => Effect.Effect<"inserted" | "replayed", RuntimePackRepositoryError>
  readonly loadConvergence: (
    operationId: string,
  ) => Effect.Effect<
    RuntimePackConvergenceOperationRecord,
    RuntimePackRepositoryError
  >
  readonly setConvergenceState: (input: {
    readonly operationId: string
    readonly state: string
    readonly failureJson?: string | null
    readonly updatedAt: string
  }) => Effect.Effect<void, RuntimePackRepositoryError>
  readonly admitComputerRequest: (input: {
    readonly requestId: string
    readonly idempotencyKey: string
    readonly requestDigest: string
    readonly requestJson: string
    readonly createdAt: string
  }) => Effect.Effect<void, RuntimePackRepositoryError>
  readonly persistAmbientWitness: (
    input: RuntimePackStoredAmbientWitness,
  ) => Effect.Effect<"inserted" | "replayed", RuntimePackRepositoryError>
  readonly loadAmbientWitness: (
    witnessId: string,
  ) => Effect.Effect<
    RuntimePackStoredAmbientWitness,
    RuntimePackRepositoryError
  >
  readonly setAmbientWitnessState: (input: {
    readonly witnessId: string
    readonly state: RuntimePackStoredAmbientWitness["state"]
    readonly validatedAt: string
  }) => Effect.Effect<void, RuntimePackRepositoryError>
  readonly commitResolutionSet: (
    input: RuntimePackResolutionCommitInput,
  ) => Effect.Effect<"inserted" | "replayed", RuntimePackRepositoryError>
  readonly loadResolutionSet: (
    fingerprint: string,
  ) => Effect.Effect<RuntimePackResolutionSet, RuntimePackRepositoryError>
  readonly recordManagedRealization: (
    input: RuntimePackManagedRealizationRecordInput,
  ) => Effect.Effect<
    "inserted" | "activated" | "replayed",
    RuntimePackRepositoryError
  >
  readonly managedRealizationRevision: Effect.Effect<number>
  readonly managedRealizationChanges: Stream.Stream<number>
  readonly activeManagedRealizations: (input: {
    readonly selectedComputerId: string
    readonly targetKey: string
    readonly packIds: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyArray<RuntimePackManagedRealizationRecord>,
    RuntimePackRepositoryError
  >
  readonly loadManagedRealization: (input: {
    readonly selectedComputerId: string
    readonly packId: string
    readonly generationFingerprint: string
  }) => Effect.Effect<
    RuntimePackManagedRealizationRecord | null,
    RuntimePackRepositoryError
  >
  readonly loadGrantAuthority: (input: {
    readonly resolutionSetFingerprint: string
    readonly packId: string
    readonly entrypoint: string
  }) => Effect.Effect<
    RuntimePackGrantAuthorityRecord,
    RuntimePackRepositoryError
  >
  readonly holdLaunch: (launch: RuntimePackLaunchLease) => Effect.Effect<void>
  readonly releaseLaunch: (launchRef: string) => Effect.Effect<void>
  readonly heldLaunches: (
    at: number,
  ) => Effect.Effect<ReadonlyArray<RuntimePackLaunchLease>>
  readonly holdsReleased: Effect.Effect<void>
  readonly awaitHoldRelease: (input: {
    readonly selectedComputerId: string
    readonly contentAddresses: ReadonlyArray<`sha256:${string}`>
  }) => Effect.Effect<void>
  readonly generationsAwaitingRelease: Effect.Effect<
    ReadonlyArray<{
      readonly contentAddress: `sha256:${string}`
      readonly selectedComputerId: string
    }>
  >
  readonly forgetAwaitingRelease: (
    contentAddresses: ReadonlyArray<`sha256:${string}`>,
  ) => Effect.Effect<void>
  readonly pinOperationRoot: (
    input: RuntimePackOperationHold,
  ) => Effect.Effect<void, RuntimePackRepositoryError>
  readonly bindConsumerRoot: (input: {
    readonly consumerId: string
    readonly selectedComputerId: string
    readonly resolutionSetId: string
    readonly boundAt: string
  }) => Effect.Effect<void, RuntimePackRepositoryError>
  readonly ensureConsumerRootReleased: (input: {
    readonly consumerId: string
    readonly releasedAt: string
  }) => Effect.Effect<
    "absent" | "released" | "replayed",
    RuntimePackRepositoryError
  >
  readonly unbindConsumerRoot: (input: {
    readonly consumerId: string
    readonly releasedAt: string
  }) => Effect.Effect<void, RuntimePackRepositoryError>
  readonly releaseOperationRoot: (input: {
    readonly operationRootId: string
    readonly releasedAt: string
  }) => Effect.Effect<void>
  readonly setResolutionSetState: (input: {
    readonly resolutionSetFingerprint: string
    readonly state: "available" | "draining" | "revoked" | "released"
  }) => Effect.Effect<void, RuntimePackRepositoryError>
  readonly managedGcRoots: (
    selectedComputerId: string,
  ) => Effect.Effect<
    ReadonlyArray<`sha256:${string}`>,
    RuntimePackRepositoryError
  >
  readonly resolutionSetsHoldingPacks: (input: {
    readonly selectedComputerId: string
    readonly packIds: ReadonlyArray<string>
  }) => Effect.Effect<ReadonlyArray<string>, RuntimePackRepositoryError>
  readonly revoke: (input: {
    readonly revocationId: string
    readonly scopeKind:
      | "provider"
      | "provision"
      | "realization"
      | "witness"
      | "resolution-set"
    readonly scopeRef: string
    readonly revision: number
    readonly reason: string
    readonly securityCritical: boolean
    readonly createdAt: string
  }) => Effect.Effect<void, RuntimePackRepositoryError>
  readonly selectSupply: (
    input: RuntimePackSupplySelectionInput,
  ) => Effect.Effect<"inserted" | "updated", RuntimePackRepositoryError>
  readonly releaseSupplySelection: (
    input: RuntimePackSupplySelectionKey & { readonly releasedAt: string },
  ) => Effect.Effect<"released" | "absent", RuntimePackRepositoryError>
  readonly refreshSupplySelection: (
    input: RuntimePackSupplySelectionKey & {
      readonly requirement: RuntimePackRequirement
      readonly capabilityLabel: string
      readonly updatedAt: string
    },
  ) => Effect.Effect<
    "updated" | "unchanged" | "absent",
    RuntimePackRepositoryError
  >
  readonly loadSupplySelection: (
    input: RuntimePackSupplySelectionKey,
  ) => Effect.Effect<
    RuntimePackSupplySelectionRecord | null,
    RuntimePackRepositoryError
  >
  readonly listSupplySelections: (input: {
    readonly selectedComputerId: string
  }) => Effect.Effect<
    ReadonlyArray<RuntimePackSupplySelectionRecord>,
    RuntimePackRepositoryError
  >
  readonly recordSupplyOutcome: (
    input: RuntimePackSupplySelectionKey & {
      readonly outcome: RuntimePackSupplySelectionOutcome
    },
  ) => Effect.Effect<"recorded" | "absent", RuntimePackRepositoryError>
}

export class RuntimePackRepository extends Context.Service<
  RuntimePackRepository,
  RuntimePackRepositoryApi
>()("@outer/distro/RuntimePackRepository") {}

function repositoryError(
  code: RuntimePackRepositoryError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackRepositoryError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export function runtimePackPolicyRevisionId(
  input: RuntimePackPolicyRevisionInput,
) {
  return `${input.scopeKind}:${input.scopeId}:${input.policy.policyId}:${input.policy.policyRevision}`
}

export type RuntimePackOperationHold = {
  readonly operationRootId: string
  readonly operationKind: string
  readonly operationId: string
  readonly selectedComputerId: string
  readonly resolutionSetId: string
}

const keptGrantAuthorities = tableReadFamily<RuntimePackGrantAuthorityRecord>()

const keptAmbientWitnesses = tableReadFamily<RuntimePackStoredAmbientWitness>()

const AmbientWitnessReplaySchema = Schema.Record(Schema.String, Schema.Json)

function ambientWitnessReplayPayload(value: string) {
  const parsed = Schema.decodeUnknownOption(
    Schema.fromJsonString(AmbientWitnessReplaySchema),
  )(value)
  if (Option.isNone(parsed)) return undefined
  const { observedAt, ...stable } = parsed.value
  if (!Schema.is(Schema.NonEmptyString)(observedAt)) return undefined
  return { observedAt, stableJson: JSON.stringify(stable) }
}

function ambientWitnessPayloadsReplay(
  stored: string,
  storedObservedAt: string,
  incoming: string,
  incomingObservedAt: string,
) {
  const storedPayload = ambientWitnessReplayPayload(stored)
  const incomingPayload = ambientWitnessReplayPayload(incoming)
  return (
    storedPayload?.observedAt === storedObservedAt &&
    incomingPayload?.observedAt === incomingObservedAt &&
    storedPayload.stableJson === incomingPayload.stableJson
  )
}

export const runtimePackRepositoryLayer = Layer.effect(
  RuntimePackRepository,
  Effect.gen(function* () {
    const withSupplyMutation = yield* makeRuntimePackSupplyMutation()
    const managedRealizationRevision = yield* SubscriptionRef.make(0)
    const holds = new Map<string, RuntimePackOperationHold>()
    const launches = new Map<string, RuntimePackLaunchLease>()
    const awaitingRelease = new Map<`sha256:${string}`, string>()
    const released = yield* Queue.sliding<void>(1)
    const announceRelease = Queue.offer(released, undefined).pipe(Effect.asVoid)
    const database = yield* SqliteGatewayDatabase
    const storage = <A, E>(
      effect: Effect.Effect<A, E>,
      message: string,
    ): Effect.Effect<A, RuntimePackRepositoryError> =>
      effect.pipe(
        Effect.mapError(
          (cause): RuntimePackRepositoryError =>
            cause instanceof RuntimePackRepositoryError
              ? cause
              : repositoryError("storage_failed", message, cause),
        ),
      )

    const persistPolicy = (
      input: RuntimePackPolicyRevisionInput,
      createdAt: string,
    ) =>
      Effect.gen(function* () {
        const id = runtimePackPolicyRevisionId(input)
        yield* database.db
          .insert(outerRuntimePackPolicyRevisions)
          .values({
            policyRevisionId: id,
            scopeKind: input.scopeKind,
            scopeId: input.scopeId,
            policyId: input.policy.policyId,
            revision: input.policy.policyRevision,
            policyFingerprint: input.policyFingerprint,
            payloadJson: canonicalJson(input.policy),
            createdAt,
          })
          .onConflictDoNothing()
        const rows = yield* database.db
          .select()
          .from(outerRuntimePackPolicyRevisions)
          .where(eq(outerRuntimePackPolicyRevisions.policyRevisionId, id))
          .limit(1)
        const row = rows[0]
        const expectedPolicyJson = canonicalJson(input.policy)
        const retained = row
          ? row.payloadJson === expectedPolicyJson
            ? input.policy
            : yield* decodeRuntimePackPolicyJson(row.payloadJson).pipe(
                Effect.mapError((cause) =>
                  repositoryError(
                    "corrupt",
                    `Runtime-pack policy revision ${id} is malformed.`,
                    cause,
                  ),
                ),
              )
          : null
        if (
          !row ||
          row.policyFingerprint !== input.policyFingerprint ||
          (retained !== input.policy &&
            canonicalJson(retained) !== expectedPolicyJson)
        ) {
          return yield* Effect.fail(
            repositoryError(
              "conflict",
              `Runtime-pack policy revision ${id} conflicts with durable state.`,
            ),
          )
        }
        return id
      })

    const persistAdmission: RuntimePackRepositoryApi["persistAdmission"] = (
      input,
    ) =>
      storage(
        withSqliteTransaction(
          Effect.gen(function* () {
            let inserted = false
            yield* persistPolicy(input.productPolicy, input.admittedAt)
            yield* persistPolicy(input.hostPolicy, input.admittedAt)
            for (const provision of input.inventory.provisions) {
              const declared = yield* decodeRuntimePackProvision(
                provision,
              ).pipe(
                Effect.mapError((cause) =>
                  repositoryError(
                    "corrupt",
                    "Runtime-pack provision is malformed.",
                    cause,
                  ),
                ),
              )
              if (
                runtimePackProvisionFingerprint(declared) !==
                provision.provisionFingerprint
              ) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    `Runtime-pack provision ${provision.packId} does not match its fingerprint.`,
                  ),
                )
              }
              const provisionRevisionId = `${provision.packId}:${input.admissionRevision}`
              const existing = yield* database.db
                .select()
                .from(outerRuntimePackProvisionRevisions)
                .where(
                  or(
                    eq(
                      outerRuntimePackProvisionRevisions.provisionRevisionId,
                      provisionRevisionId,
                    ),
                    eq(
                      outerRuntimePackProvisionRevisions.provisionFingerprint,
                      provision.provisionFingerprint,
                    ),
                  ),
                )
              const payloadJson = JSON.stringify(provision)
              if (existing.length === 0) {
                yield* database.db
                  .insert(outerRuntimePackProvisionRevisions)
                  .values({
                    provisionRevisionId,
                    packId: provision.packId,
                    version: provision.version,
                    providerId: provision.provider.providerId,
                    providerArtifactFingerprint:
                      provision.providerArtifactFingerprint,
                    provisionFingerprint: provision.provisionFingerprint,
                    compositionFingerprint:
                      input.inventory.compositionFingerprint,
                    revision: input.admissionRevision,
                    payloadJson,
                    revoked: provision.revoked,
                    admittedAt: input.admittedAt,
                  })
                inserted = true
              } else {
                for (const row of existing) {
                  if (
                    row.provisionFingerprint ===
                      provision.provisionFingerprint &&
                    row.payloadJson === payloadJson
                  )
                    continue
                  const retained = yield* decodeRuntimePackProvisionJson(
                    row.payloadJson,
                  ).pipe(
                    Effect.mapError((cause) =>
                      repositoryError(
                        "corrupt",
                        `Runtime-pack provision revision ${row.provisionRevisionId} is malformed.`,
                        cause,
                      ),
                    ),
                  )
                  if (
                    row.provisionFingerprint !==
                      provision.provisionFingerprint ||
                    runtimePackProvisionFingerprint(retained) !==
                      provision.provisionFingerprint
                  ) {
                    return yield* Effect.fail(
                      repositoryError(
                        "conflict",
                        `Runtime-pack provision revision ${provisionRevisionId} conflicts with durable state.`,
                      ),
                    )
                  }
                }
              }
            }
            return inserted ? "inserted" : "replayed"
          }),
          database,
        ),
        "Runtime-pack admission persistence failed.",
      )

    const beginConvergence: RuntimePackRepositoryApi["beginConvergence"] = (
      input,
    ) =>
      storage(
        withSqliteTransaction(
          Effect.gen(function* () {
            const existing = yield* database.db
              .select()
              .from(outerRuntimePackConvergenceOperations)
              .where(
                and(
                  eq(
                    outerRuntimePackConvergenceOperations.selectedComputerId,
                    input.selectedComputerId,
                  ),
                  eq(
                    outerRuntimePackConvergenceOperations.idempotencyKey,
                    input.idempotencyKey,
                  ),
                ),
              )
              .limit(1)
            if (existing[0]) {
              const row = existing[0]
              return row.operationId === input.operationId &&
                row.scopeKind === input.scopeKind &&
                row.scopeId === input.scopeId &&
                row.compositionFingerprint === input.compositionFingerprint &&
                row.productPolicyRevisionId === input.productPolicyRevisionId &&
                row.hostPolicyRevisionId === input.hostPolicyRevisionId &&
                row.targetKey === input.targetKey
                ? "replayed"
                : yield* Effect.fail(
                    repositoryError(
                      "conflict",
                      "Runtime-pack convergence idempotency identity conflicts.",
                    ),
                  )
            }
            const previous = yield* database.db
              .select({
                convergenceRevision:
                  outerRuntimePackConvergenceOperations.convergenceRevision,
              })
              .from(outerRuntimePackConvergenceOperations)
              .where(
                eq(
                  outerRuntimePackConvergenceOperations.selectedComputerId,
                  input.selectedComputerId,
                ),
              )
              .orderBy(
                desc(outerRuntimePackConvergenceOperations.convergenceRevision),
              )
              .limit(1)
            yield* database.db
              .insert(outerRuntimePackConvergenceOperations)
              .values({
                ...input,
                convergenceRevision:
                  (previous[0]?.convergenceRevision ?? 0) + 1,
                state: "acquisition_required",
                resolutionSetFingerprint: null,
                failureJson: null,
                updatedAt: input.createdAt,
              })
            return "inserted"
          }),
          database,
        ),
        "Runtime-pack convergence admission failed.",
      )

    const loadConvergence: RuntimePackRepositoryApi["loadConvergence"] = (
      operationId,
    ) =>
      storage(
        database.db
          .select()
          .from(outerRuntimePackConvergenceOperations)
          .where(
            eq(outerRuntimePackConvergenceOperations.operationId, operationId),
          )
          .limit(1),
        `Runtime-pack convergence operation ${operationId} could not be loaded.`,
      ).pipe(
        Effect.flatMap((rows) =>
          rows[0]
            ? Effect.succeed(rows[0])
            : Effect.fail(
                repositoryError(
                  "not_found",
                  `Runtime-pack convergence operation ${operationId} does not exist.`,
                ),
              ),
        ),
      )

    const admitComputerRequest: RuntimePackRepositoryApi["admitComputerRequest"] =
      (input) =>
        storage(
          withSqliteTransaction(
            Effect.gen(function* () {
              const rows = yield* database.db
                .select()
                .from(outerRuntimePackComputerRequests)
                .where(
                  or(
                    eq(
                      outerRuntimePackComputerRequests.requestId,
                      input.requestId,
                    ),
                    eq(
                      outerRuntimePackComputerRequests.idempotencyKey,
                      input.idempotencyKey,
                    ),
                  ),
                )
                .limit(1)
              const row = rows[0]
              if (row === undefined)
                yield* database.db
                  .insert(outerRuntimePackComputerRequests)
                  .values(input)
              else if (
                row.requestId !== input.requestId ||
                row.idempotencyKey !== input.idempotencyKey ||
                row.requestDigest !== input.requestDigest ||
                row.requestJson !== input.requestJson
              )
                yield* Effect.fail(
                  repositoryError(
                    "replayed",
                    "Runtime-pack computer request identity was replayed with substituted authority or payload bytes.",
                  ),
                )
            }),
            database,
          ),
          "Runtime-pack computer request admission failed.",
        )

    const setConvergenceState: RuntimePackRepositoryApi["setConvergenceState"] =
      (input) =>
        storage(
          Effect.gen(function* () {
            const updated = yield* database.db
              .update(outerRuntimePackConvergenceOperations)
              .set({
                state: input.state,
                failureJson: input.failureJson ?? null,
                updatedAt: input.updatedAt,
              })
              .where(
                eq(
                  outerRuntimePackConvergenceOperations.operationId,
                  input.operationId,
                ),
              )
              .returning({
                operationId: outerRuntimePackConvergenceOperations.operationId,
              })
            if (!updated[0]) {
              yield* Effect.fail(
                repositoryError(
                  "not_found",
                  `Runtime-pack convergence operation ${input.operationId} does not exist.`,
                ),
              )
            }
            return undefined
          }),
          `Runtime-pack convergence operation ${input.operationId} could not update state.`,
        )

    const persistAmbientWitness: RuntimePackRepositoryApi["persistAmbientWitness"] =
      (input) =>
        storage(
          withSqliteTransaction(
            Effect.gen(function* () {
              const existing = yield* database.db
                .select()
                .from(outerRuntimePackAmbientWitnesses)
                .where(
                  eq(
                    outerRuntimePackAmbientWitnesses.witnessId,
                    input.witnessId,
                  ),
                )
                .limit(1)
              const row = existing[0]
              if (row) {
                if (
                  row.selectedComputerId !== input.selectedComputerId ||
                  row.packId !== input.packId ||
                  row.provisionFingerprint !== input.provisionFingerprint ||
                  row.witnessSpecId !== input.witnessSpecId ||
                  row.witnessFingerprint !== input.witnessFingerprint ||
                  row.closureFingerprint !== input.closureFingerprint ||
                  !ambientWitnessPayloadsReplay(
                    row.summaryJson,
                    row.observedAt,
                    input.summaryJson,
                    input.observedAt,
                  ) ||
                  !ambientWitnessPayloadsReplay(
                    row.privatePayloadJson,
                    row.observedAt,
                    input.privatePayloadJson,
                    input.observedAt,
                  )
                ) {
                  return yield* Effect.fail(
                    repositoryError(
                      "conflict",
                      `Runtime-pack ambient witness ${input.witnessId} conflicts with durable state.`,
                    ),
                  )
                }
                return "replayed"
              }
              yield* database.db
                .insert(outerRuntimePackAmbientWitnesses)
                .values(input)
              return "inserted"
            }),
            database,
          ),
          "Runtime-pack ambient witness persistence failed.",
        )

    const loadAmbientWitness: RuntimePackRepositoryApi["loadAmbientWitness"] = (
      witnessId,
    ) =>
      keptAmbientWitnesses(database).read(
        witnessId,
        "",
        storage(
          database.db
            .select()
            .from(outerRuntimePackAmbientWitnesses)
            .where(eq(outerRuntimePackAmbientWitnesses.witnessId, witnessId))
            .limit(1),
          `Runtime-pack ambient witness ${witnessId} could not be loaded.`,
        ).pipe(
          Effect.flatMap((rows) => {
            const row = rows[0]
            return row
              ? Schema.decodeUnknownEffect(
                  Schema.Literals([
                    "valid",
                    "changed",
                    "unsafe",
                    "incompatible",
                    "missing",
                    "revoked",
                  ]),
                )(row.state).pipe(
                  Effect.map((state) => ({ ...row, state })),
                  Effect.mapError((cause) =>
                    repositoryError(
                      "corrupt",
                      "Runtime-pack ambient witness state is corrupt.",
                      cause,
                    ),
                  ),
                )
              : Effect.fail(
                  repositoryError(
                    "not_found",
                    `Runtime-pack ambient witness ${witnessId} does not exist.`,
                  ),
                )
          }),
        ),
      )

    const setAmbientWitnessState: RuntimePackRepositoryApi["setAmbientWitnessState"] =
      (input) =>
        storage(
          Effect.gen(function* () {
            const updated = yield* database.db
              .update(outerRuntimePackAmbientWitnesses)
              .set({ state: input.state, validatedAt: input.validatedAt })
              .where(
                eq(outerRuntimePackAmbientWitnesses.witnessId, input.witnessId),
              )
              .returning({
                witnessId: outerRuntimePackAmbientWitnesses.witnessId,
              })
            if (!updated[0]) {
              yield* Effect.fail(
                repositoryError(
                  "not_found",
                  `Runtime-pack ambient witness ${input.witnessId} does not exist.`,
                ),
              )
            }
            return undefined
          }),
          `Runtime-pack ambient witness ${input.witnessId} state could not be updated.`,
        )

    const commitResolutionSet: RuntimePackRepositoryApi["commitResolutionSet"] =
      (input) =>
        storage(
          withSqliteTransaction(
            Effect.gen(function* () {
              const operations = yield* database.db
                .select()
                .from(outerRuntimePackConvergenceOperations)
                .where(
                  eq(
                    outerRuntimePackConvergenceOperations.operationId,
                    input.operationId,
                  ),
                )
                .limit(1)
              const operation = operations[0]
              if (!operation) {
                return yield* Effect.fail(
                  repositoryError(
                    "not_found",
                    `Runtime-pack convergence operation ${input.operationId} does not exist.`,
                  ),
                )
              }
              if (
                operation.selectedComputerId !==
                  input.resolutionSet.selectedComputerId ||
                operation.compositionFingerprint !==
                  input.resolutionSet.compositionFingerprint ||
                operation.productPolicyRevisionId !==
                  input.productPolicyRevisionId ||
                operation.hostPolicyRevisionId !== input.hostPolicyRevisionId ||
                operation.convergenceRevision !==
                  input.resolutionSet.convergenceRevision
              ) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    "Runtime-pack resolution set is detached from its convergence operation authority.",
                  ),
                )
              }
              const existing = yield* database.db
                .select()
                .from(outerRuntimePackResolutionSets)
                .where(
                  or(
                    eq(
                      outerRuntimePackResolutionSets.resolutionSetId,
                      input.resolutionSetId,
                    ),
                    eq(
                      outerRuntimePackResolutionSets.resolutionSetFingerprint,
                      input.resolutionSet.resolutionSetFingerprint,
                    ),
                    and(
                      eq(
                        outerRuntimePackResolutionSets.operationId,
                        input.operationId,
                      ),
                      eq(
                        outerRuntimePackResolutionSets.convergenceRevision,
                        input.resolutionSet.convergenceRevision,
                      ),
                    ),
                  ),
                )
              if (existing.length > 0) {
                const set = existing[0]!
                const members = yield* database.db
                  .select()
                  .from(outerRuntimePackResolutionMembers)
                  .where(
                    eq(
                      outerRuntimePackResolutionMembers.resolutionSetId,
                      set.resolutionSetId,
                    ),
                  )
                  .orderBy(outerRuntimePackResolutionMembers.ordinal)
                const exactNormalizedSet =
                  existing.length === 1 &&
                  set.resolutionSetId === input.resolutionSetId &&
                  set.selectedComputerId ===
                    input.resolutionSet.selectedComputerId &&
                  set.compositionFingerprint ===
                    input.resolutionSet.compositionFingerprint &&
                  set.productPolicyRevisionId ===
                    input.productPolicyRevisionId &&
                  set.hostPolicyRevisionId === input.hostPolicyRevisionId &&
                  set.convergenceRevision ===
                    input.resolutionSet.convergenceRevision &&
                  set.resolutionSetFingerprint ===
                    input.resolutionSet.resolutionSetFingerprint &&
                  members.length === input.resolutionSet.resolutions.length &&
                  members.every((member, ordinal) => {
                    const resolution = input.resolutionSet.resolutions[ordinal]
                    return (
                      resolution !== undefined &&
                      member.resolutionMemberId ===
                        `${input.resolutionSetId}:${resolution.packId}` &&
                      member.ordinal === ordinal &&
                      member.packId === resolution.packId &&
                      member.version === resolution.version &&
                      member.provisionFingerprint ===
                        resolution.provisionFingerprint &&
                      member.mode === resolution.mode &&
                      member.privateRealizationRef ===
                        resolution.privateRealizationRef &&
                      member.witnessFingerprint ===
                        resolution.witnessFingerprint &&
                      member.entrypointsJson ===
                        JSON.stringify(resolution.entrypoints) &&
                      member.dependencyFingerprint ===
                        resolution.dependencyFingerprint
                    )
                  })
                if (!exactNormalizedSet) {
                  return yield* Effect.fail(
                    repositoryError(
                      "conflict",
                      "Runtime-pack resolution-set replay conflicts with durable operation, policy, set, or member state.",
                    ),
                  )
                }
                if (set.operationId === input.operationId) {
                  if (
                    set.createdAt !== input.createdAt ||
                    operation.state !== "available" ||
                    operation.resolutionSetFingerprint !==
                      input.resolutionSet.resolutionSetFingerprint
                  ) {
                    return yield* Effect.fail(
                      repositoryError(
                        "conflict",
                        "Runtime-pack resolution-set creator replay conflicts with durable state.",
                      ),
                    )
                  }
                  return "replayed"
                }
                if (
                  operation.state === "available" &&
                  operation.resolutionSetFingerprint ===
                    input.resolutionSet.resolutionSetFingerprint
                ) {
                  return "replayed"
                }
                if (
                  set.state !== "available" ||
                  !["acquisition_required", "acquiring"].includes(
                    operation.state,
                  ) ||
                  operation.resolutionSetFingerprint !== null
                ) {
                  return yield* Effect.fail(
                    repositoryError(
                      "conflict",
                      "Runtime-pack resolution set cannot bind a stale or completed convergence operation.",
                    ),
                  )
                }
                const rebound = yield* database.db
                  .update(outerRuntimePackConvergenceOperations)
                  .set({
                    state: "available",
                    resolutionSetFingerprint:
                      input.resolutionSet.resolutionSetFingerprint,
                    updatedAt: input.createdAt,
                  })
                  .where(
                    and(
                      eq(
                        outerRuntimePackConvergenceOperations.operationId,
                        input.operationId,
                      ),
                      eq(
                        outerRuntimePackConvergenceOperations.convergenceRevision,
                        operation.convergenceRevision,
                      ),
                      eq(
                        outerRuntimePackConvergenceOperations.state,
                        operation.state,
                      ),
                      isNull(
                        outerRuntimePackConvergenceOperations.resolutionSetFingerprint,
                      ),
                    ),
                  )
                  .returning({
                    operationId:
                      outerRuntimePackConvergenceOperations.operationId,
                  })
                if (!rebound[0]) {
                  return yield* Effect.fail(
                    repositoryError(
                      "conflict",
                      "Runtime-pack convergence operation changed before normalized resolution-set binding.",
                    ),
                  )
                }
                return "replayed"
              }
              if (
                !["acquisition_required", "acquiring"].includes(
                  operation.state,
                ) ||
                operation.resolutionSetFingerprint !== null
              ) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    "Runtime-pack resolution set cannot commit for a stale or completed convergence operation.",
                  ),
                )
              }
              yield* database.db.insert(outerRuntimePackResolutionSets).values({
                resolutionSetId: input.resolutionSetId,
                selectedComputerId: input.resolutionSet.selectedComputerId,
                operationId: input.operationId,
                compositionFingerprint:
                  input.resolutionSet.compositionFingerprint,
                productPolicyRevisionId: input.productPolicyRevisionId,
                hostPolicyRevisionId: input.hostPolicyRevisionId,
                convergenceRevision: input.resolutionSet.convergenceRevision,
                resolutionSetFingerprint:
                  input.resolutionSet.resolutionSetFingerprint,
                state: "available",
                createdAt: input.createdAt,
              })
              yield* Effect.forEach(
                input.resolutionSet.resolutions,
                (resolution, ordinal) =>
                  database.db.insert(outerRuntimePackResolutionMembers).values({
                    resolutionMemberId: `${input.resolutionSetId}:${resolution.packId}`,
                    resolutionSetId: input.resolutionSetId,
                    ordinal,
                    packId: resolution.packId,
                    version: resolution.version,
                    provisionFingerprint: resolution.provisionFingerprint,
                    mode: resolution.mode,
                    privateRealizationRef: resolution.privateRealizationRef,
                    witnessFingerprint: resolution.witnessFingerprint,
                    entrypointsJson: JSON.stringify(resolution.entrypoints),
                    dependencyFingerprint: resolution.dependencyFingerprint,
                  }),
                { discard: true },
              )
              const updated = yield* database.db
                .update(outerRuntimePackConvergenceOperations)
                .set({
                  convergenceRevision: input.resolutionSet.convergenceRevision,
                  state: "available",
                  resolutionSetFingerprint:
                    input.resolutionSet.resolutionSetFingerprint,
                  updatedAt: input.createdAt,
                })
                .where(
                  and(
                    eq(
                      outerRuntimePackConvergenceOperations.operationId,
                      input.operationId,
                    ),
                    eq(
                      outerRuntimePackConvergenceOperations.convergenceRevision,
                      operation.convergenceRevision,
                    ),
                    eq(
                      outerRuntimePackConvergenceOperations.state,
                      operation.state,
                    ),
                  ),
                )
                .returning({
                  operationId:
                    outerRuntimePackConvergenceOperations.operationId,
                })
              if (!updated[0]) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    "Runtime-pack convergence operation changed before resolution-set commit.",
                  ),
                )
              }
              return "inserted"
            }),
            database,
          ),
          "Runtime-pack resolution-set commit failed.",
        )

    const loadResolutionSet: RuntimePackRepositoryApi["loadResolutionSet"] = (
      fingerprint,
    ) =>
      storage(
        Effect.gen(function* () {
          const sets = yield* database.db
            .select()
            .from(outerRuntimePackResolutionSets)
            .where(
              eq(
                outerRuntimePackResolutionSets.resolutionSetFingerprint,
                fingerprint,
              ),
            )
            .limit(1)
          const set = sets[0]
          if (!set) {
            return yield* Effect.fail(
              repositoryError(
                "not_found",
                "Runtime-pack resolution set is missing.",
              ),
            )
          }
          const members = yield* database.db
            .select()
            .from(outerRuntimePackResolutionMembers)
            .where(
              eq(
                outerRuntimePackResolutionMembers.resolutionSetId,
                set.resolutionSetId,
              ),
            )
            .orderBy(outerRuntimePackResolutionMembers.ordinal)
          const policies = yield* database.db
            .select()
            .from(outerRuntimePackPolicyRevisions)
            .where(
              eq(
                outerRuntimePackPolicyRevisions.policyRevisionId,
                set.productPolicyRevisionId,
              ),
            )
            .limit(1)
          const policy = policies[0]
          if (!policy) {
            return yield* Effect.fail(
              repositoryError(
                "corrupt",
                "Runtime-pack resolution set has no product policy revision.",
              ),
            )
          }
          return yield* Schema.decodeUnknownEffect(
            RuntimePackResolutionSetSchema,
            {
              onExcessProperty: "error",
            },
          )({
            schemaVersion: RUNTIME_PACK_RESOLUTION_SET_SCHEMA_VERSION,
            selectedComputerId: set.selectedComputerId,
            compositionFingerprint: set.compositionFingerprint,
            policyId: policy.policyId,
            policyRevision: policy.revision,
            convergenceRevision: set.convergenceRevision,
            resolutions: members.map((member) => ({
              packId: member.packId,
              version: member.version,
              provisionFingerprint: member.provisionFingerprint,
              mode: member.mode,
              privateRealizationRef: member.privateRealizationRef,
              witnessFingerprint: member.witnessFingerprint,
              dependencyFingerprint: member.dependencyFingerprint,
              entrypoints: JSON.parse(member.entrypointsJson),
            })),
            resolutionSetFingerprint: set.resolutionSetFingerprint,
          }).pipe(
            Effect.mapError((cause) =>
              repositoryError(
                "corrupt",
                "Runtime-pack resolution set is corrupt.",
                cause,
              ),
            ),
          )
        }),
        "Runtime-pack resolution-set load failed.",
      )

    const realizationRecord = (
      row: typeof outerRuntimePackRealizations.$inferSelect,
    ): RuntimePackManagedRealizationRecord => ({
      realizationId: row.realizationId,
      selectedComputerId: row.selectedComputerId,
      packId: row.packId,
      provisionFingerprint: row.provisionFingerprint,
      targetKey: row.targetKey,
      generationFingerprint: row.generationFingerprint,
      resolvedVersion: row.resolvedVersion,
      state: row.state,
      active: row.active,
      previousRealizationId: row.previousRealizationId,
    })

    const recordManagedRealization: RuntimePackRepositoryApi["recordManagedRealization"] =
      (input) =>
        storage(
          withSqliteTransaction(
            Effect.gen(function* () {
              const realizationId = `runtime-pack-realization:${input.selectedComputerId}:${input.generationFingerprint}`
              const release = input.release
              const immutable = {
                selectedComputerId: input.selectedComputerId,
                packId: input.packId,
                provisionFingerprint: input.provisionFingerprint,
                mode: "managed",
                targetKey: input.targetKey,
                generationFingerprint: input.generationFingerprint,
                treeFingerprint: input.treeFingerprint,
                entrypointFingerprint: input.entrypointsFingerprint,
                resolvedVersion: release?.version ?? null,
                resolvedAssetUrl: release?.assetUrl ?? null,
                resolvedAssetBytes: release?.assetBytes ?? null,
                resolvedAssetSha256: release?.assetSha256 ?? null,
                resolvedDigestDocumentUrl: release?.digestDocumentUrl ?? null,
                resolvedDigestDocumentSha256:
                  release?.digestDocumentSha256 ?? null,
              }
              const [existing] = yield* database.db
                .select()
                .from(outerRuntimePackRealizations)
                .where(
                  and(
                    eq(
                      outerRuntimePackRealizations.selectedComputerId,
                      input.selectedComputerId,
                    ),
                    eq(outerRuntimePackRealizations.packId, input.packId),
                    eq(
                      outerRuntimePackRealizations.generationFingerprint,
                      input.generationFingerprint,
                    ),
                  ),
                )
                .limit(1)
              if (
                existing &&
                (existing.realizationId !== realizationId ||
                  canonicalJson({
                    selectedComputerId: existing.selectedComputerId,
                    packId: existing.packId,
                    provisionFingerprint: existing.provisionFingerprint,
                    mode: existing.mode,
                    targetKey: existing.targetKey,
                    generationFingerprint: existing.generationFingerprint,
                    treeFingerprint: existing.treeFingerprint,
                    entrypointFingerprint: existing.entrypointFingerprint,
                    resolvedVersion: existing.resolvedVersion,
                    resolvedAssetUrl: existing.resolvedAssetUrl,
                    resolvedAssetBytes: existing.resolvedAssetBytes,
                    resolvedAssetSha256: existing.resolvedAssetSha256,
                    resolvedDigestDocumentUrl:
                      existing.resolvedDigestDocumentUrl,
                    resolvedDigestDocumentSha256:
                      existing.resolvedDigestDocumentSha256,
                  }) !== canonicalJson(immutable))
              )
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    `Runtime-pack realization ${input.generationFingerprint} conflicts with durable state.`,
                  ),
                )
              const activeRows = yield* database.db
                .select()
                .from(outerRuntimePackRealizations)
                .where(
                  and(
                    eq(
                      outerRuntimePackRealizations.selectedComputerId,
                      input.selectedComputerId,
                    ),
                    eq(outerRuntimePackRealizations.packId, input.packId),
                    eq(outerRuntimePackRealizations.targetKey, input.targetKey),
                    eq(outerRuntimePackRealizations.active, true),
                  ),
                )
              if (
                existing?.active === true &&
                existing.state === "active" &&
                activeRows.length === 1
              )
                return "replayed" as const
              const replaced = activeRows.find(
                (row) => row.realizationId !== realizationId,
              )
              for (const row of activeRows) {
                if (row.realizationId === realizationId) continue
                yield* database.db
                  .update(outerRuntimePackRealizations)
                  .set({ active: false, state: "rollback" })
                  .where(
                    eq(
                      outerRuntimePackRealizations.realizationId,
                      row.realizationId,
                    ),
                  )
              }
              if (existing) {
                yield* database.db
                  .update(outerRuntimePackRealizations)
                  .set({
                    active: true,
                    state: "active",
                    verifiedAt: input.recordedAt,
                  })
                  .where(
                    eq(
                      outerRuntimePackRealizations.realizationId,
                      realizationId,
                    ),
                  )
                return "activated" as const
              }
              yield* database.db.insert(outerRuntimePackRealizations).values({
                realizationId,
                ...immutable,
                state: "active",
                active: true,
                previousRealizationId: replaced?.realizationId ?? null,
                verifiedAt: input.recordedAt,
                createdAt: input.recordedAt,
              })
              return "inserted" as const
            }),
            database,
          ),
          "Runtime-pack realization could not be recorded.",
        )

    const activeManagedRealizations: RuntimePackRepositoryApi["activeManagedRealizations"] =
      (input) =>
        storage(
          Effect.gen(function* () {
            if (input.packIds.length === 0) return []
            const rows = yield* database.db
              .select()
              .from(outerRuntimePackRealizations)
              .where(
                and(
                  eq(
                    outerRuntimePackRealizations.selectedComputerId,
                    input.selectedComputerId,
                  ),
                  eq(outerRuntimePackRealizations.targetKey, input.targetKey),
                  eq(outerRuntimePackRealizations.active, true),
                  inArray(outerRuntimePackRealizations.packId, [
                    ...input.packIds,
                  ]),
                ),
              )
            return rows
              .map(realizationRecord)
              .sort((left, right) =>
                compareCanonicalText(left.packId, right.packId),
              )
          }),
          "Active runtime-pack realizations could not be loaded.",
        )

    const loadManagedRealization: RuntimePackRepositoryApi["loadManagedRealization"] =
      (input) =>
        storage(
          Effect.gen(function* () {
            const [row] = yield* database.db
              .select()
              .from(outerRuntimePackRealizations)
              .where(
                and(
                  eq(
                    outerRuntimePackRealizations.selectedComputerId,
                    input.selectedComputerId,
                  ),
                  eq(outerRuntimePackRealizations.packId, input.packId),
                  eq(
                    outerRuntimePackRealizations.generationFingerprint,
                    input.generationFingerprint,
                  ),
                ),
              )
              .limit(1)
            return row ? realizationRecord(row) : null
          }),
          "Runtime-pack realization could not be loaded.",
        )

    const loadGrantAuthority: RuntimePackRepositoryApi["loadGrantAuthority"] = (
      input,
    ) =>
      storage(
        keptGrantAuthorities(database).read(
          `${input.resolutionSetFingerprint}\u0000${input.packId}\u0000${input.entrypoint}`,
          "",
          Effect.gen(function* () {
            const sets = yield* database.db
              .select()
              .from(outerRuntimePackResolutionSets)
              .where(
                eq(
                  outerRuntimePackResolutionSets.resolutionSetFingerprint,
                  input.resolutionSetFingerprint,
                ),
              )
              .limit(1)
            const set = sets[0]
            if (!set || set.state !== "available") {
              return yield* Effect.fail(
                repositoryError(
                  "not_found",
                  "Runtime-pack grant resolution set is unavailable.",
                ),
              )
            }
            const members = yield* database.db
              .select()
              .from(outerRuntimePackResolutionMembers)
              .where(
                and(
                  eq(
                    outerRuntimePackResolutionMembers.resolutionSetId,
                    set.resolutionSetId,
                  ),
                  eq(outerRuntimePackResolutionMembers.packId, input.packId),
                ),
              )
              .limit(1)
            const member = members[0]
            const entrypoints = member
              ? yield* Effect.try({
                  try: () => JSON.parse(member.entrypointsJson),
                  catch: (cause) =>
                    repositoryError(
                      "corrupt",
                      "Runtime-pack grant entrypoints are corrupt.",
                      cause,
                    ),
                })
              : null
            if (
              !member ||
              !Array.isArray(entrypoints) ||
              !entrypoints.every(
                (entrypoint) => typeof entrypoint === "string",
              ) ||
              !entrypoints.includes(input.entrypoint)
            ) {
              return yield* Effect.fail(
                repositoryError(
                  "conflict",
                  "Runtime-pack grant entrypoint is not in the resolution set.",
                ),
              )
            }
            const provisionRows = yield* database.db
              .select()
              .from(outerRuntimePackProvisionRevisions)
              .where(
                eq(
                  outerRuntimePackProvisionRevisions.provisionFingerprint,
                  member.provisionFingerprint,
                ),
              )
              .limit(1)
            const provisionRow = provisionRows[0]
            if (!provisionRow || provisionRow.revoked) {
              return yield* Effect.fail(
                repositoryError(
                  provisionRow?.revoked ? "revoked" : "corrupt",
                  "Runtime-pack grant has no active admitted provision revision.",
                ),
              )
            }
            const revocationFilters = [
              and(
                eq(outerRuntimePackRevocations.scopeKind, "resolution-set"),
                eq(
                  outerRuntimePackRevocations.scopeRef,
                  set.resolutionSetFingerprint,
                ),
              ),
              and(
                eq(outerRuntimePackRevocations.scopeKind, "provision"),
                eq(
                  outerRuntimePackRevocations.scopeRef,
                  member.provisionFingerprint,
                ),
              ),
              and(
                eq(outerRuntimePackRevocations.scopeKind, "provider"),
                eq(
                  outerRuntimePackRevocations.scopeRef,
                  provisionRow.providerId,
                ),
              ),
            ]
            if (member.mode === "managed") {
              const realizationRows = yield* database.db
                .select({
                  realizationId: outerRuntimePackRealizations.realizationId,
                })
                .from(outerRuntimePackRealizations)
                .where(
                  and(
                    eq(
                      outerRuntimePackRealizations.selectedComputerId,
                      set.selectedComputerId,
                    ),
                    eq(outerRuntimePackRealizations.packId, member.packId),
                    eq(
                      outerRuntimePackRealizations.generationFingerprint,
                      member.witnessFingerprint,
                    ),
                  ),
                )
              const realizationIds = [
                ...new Set([
                  ...realizationRows.map((row) => row.realizationId),
                  ...(member.privateRealizationRef
                    ? [member.privateRealizationRef]
                    : []),
                ]),
              ]
              if (realizationIds.length > 0) {
                revocationFilters.push(
                  and(
                    eq(outerRuntimePackRevocations.scopeKind, "realization"),
                    inArray(
                      outerRuntimePackRevocations.scopeRef,
                      realizationIds,
                    ),
                  ),
                )
              }
            } else if (member.mode === "ambient") {
              const witnessRows = yield* database.db
                .select({
                  witnessId: outerRuntimePackAmbientWitnesses.witnessId,
                })
                .from(outerRuntimePackAmbientWitnesses)
                .where(
                  and(
                    eq(
                      outerRuntimePackAmbientWitnesses.selectedComputerId,
                      set.selectedComputerId,
                    ),
                    eq(outerRuntimePackAmbientWitnesses.packId, member.packId),
                    eq(
                      outerRuntimePackAmbientWitnesses.witnessFingerprint,
                      member.witnessFingerprint,
                    ),
                  ),
                )
              const witnessIds = [
                ...new Set([
                  ...witnessRows.map((row) => row.witnessId),
                  member.witnessFingerprint,
                ]),
              ]
              revocationFilters.push(
                and(
                  eq(outerRuntimePackRevocations.scopeKind, "witness"),
                  inArray(outerRuntimePackRevocations.scopeRef, witnessIds),
                ),
              )
            }
            const revocations = yield* database.db
              .select({
                scopeKind: outerRuntimePackRevocations.scopeKind,
              })
              .from(outerRuntimePackRevocations)
              .where(or(...revocationFilters))
              .limit(1)
            if (revocations[0]) {
              return yield* Effect.fail(
                repositoryError(
                  "revoked",
                  `Runtime-pack grant authority is revoked (${revocations[0].scopeKind}).`,
                ),
              )
            }
            const provision = yield* Effect.try({
              try: () =>
                Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
                  provisionRow.payloadJson,
                ),
              catch: (cause) =>
                repositoryError(
                  "corrupt",
                  "Runtime-pack admitted provision payload is not valid JSON.",
                  cause,
                ),
            }).pipe(
              Effect.flatMap((value) =>
                decodeAdmittedRuntimePackProvision(value).pipe(
                  Effect.mapError((cause) =>
                    repositoryError(
                      "corrupt",
                      "Runtime-pack admitted provision payload is malformed.",
                      cause,
                    ),
                  ),
                ),
              ),
            )
            if (
              provision.provisionFingerprint !== member.provisionFingerprint ||
              provision.packId !== member.packId ||
              provision.version !== member.version
            ) {
              return yield* Effect.fail(
                repositoryError(
                  "corrupt",
                  "Runtime-pack grant provision identity does not match its resolution member.",
                ),
              )
            }
            return {
              resolutionSetId: set.resolutionSetId,
              selectedComputerId: set.selectedComputerId,
              productPolicyRevisionId: set.productPolicyRevisionId,
              hostPolicyRevisionId: set.hostPolicyRevisionId,
              convergenceRevision: set.convergenceRevision,
              packId: member.packId,
              version: member.version,
              provisionFingerprint: member.provisionFingerprint,
              mode: yield* Schema.decodeUnknownEffect(
                Schema.Literals(["managed", "ambient"]),
              )(member.mode).pipe(
                Effect.mapError((cause) =>
                  repositoryError(
                    "corrupt",
                    "Runtime-pack member mode is corrupt.",
                    cause,
                  ),
                ),
              ),
              privateRealizationRef: member.privateRealizationRef,
              witnessFingerprint: member.witnessFingerprint,
              dependencyFingerprint: member.dependencyFingerprint,
              entrypoints,
              provision,
            }
          }),
        ),
        "Runtime-pack grant authority load failed.",
      )

    const pinOperationRoot: RuntimePackRepositoryApi["pinOperationRoot"] = (
      input,
    ) =>
      Effect.suspend(() => {
        const existing =
          holds.get(input.operationRootId) ??
          [...holds.values()].find(
            (hold) =>
              hold.operationKind === input.operationKind &&
              hold.operationId === input.operationId,
          )
        if (existing === undefined) {
          holds.set(input.operationRootId, input)
          return Effect.void
        }
        return existing.operationRootId === input.operationRootId &&
          existing.operationKind === input.operationKind &&
          existing.operationId === input.operationId &&
          existing.selectedComputerId === input.selectedComputerId &&
          existing.resolutionSetId === input.resolutionSetId
          ? Effect.void
          : Effect.fail(
              repositoryError(
                "conflict",
                "Runtime-pack operation root identity conflicts with this computer's holds.",
              ),
            )
      })

    const releaseOperationRoot: RuntimePackRepositoryApi["releaseOperationRoot"] =
      (input) =>
        Effect.sync(() => holds.delete(input.operationRootId)).pipe(
          Effect.andThen(announceRelease),
        )

    const holdLaunch: RuntimePackRepositoryApi["holdLaunch"] = (launch) =>
      withSupplyMutation(
        Effect.sync(() => {
          launches.set(launch.launchRef, launch)
        }),
      )

    const releaseLaunch: RuntimePackRepositoryApi["releaseLaunch"] = (
      launchRef,
    ) =>
      withSupplyMutation(Effect.sync(() => launches.delete(launchRef))).pipe(
        Effect.andThen(announceRelease),
      )

    const heldLaunches: RuntimePackRepositoryApi["heldLaunches"] = (at) =>
      Effect.sync(() =>
        [...launches.values()].filter((launch) =>
          leaseHeldAt(launch.lease, at),
        ),
      )

    const awaitHoldRelease: RuntimePackRepositoryApi["awaitHoldRelease"] = (
      input,
    ) =>
      Effect.sync(() => {
        for (const contentAddress of input.contentAddresses)
          awaitingRelease.set(contentAddress, input.selectedComputerId)
      })

    const generationsAwaitingRelease: RuntimePackRepositoryApi["generationsAwaitingRelease"] =
      Effect.sync(() =>
        [...awaitingRelease].map(([contentAddress, selectedComputerId]) => ({
          contentAddress,
          selectedComputerId,
        })),
      )

    const forgetAwaitingRelease: RuntimePackRepositoryApi["forgetAwaitingRelease"] =
      (contentAddresses) =>
        Effect.sync(() => {
          for (const contentAddress of contentAddresses)
            awaitingRelease.delete(contentAddress)
        })

    const bindConsumerRoot: RuntimePackRepositoryApi["bindConsumerRoot"] = (
      input,
    ) =>
      storage(
        withSqliteTransaction(
          Effect.gen(function* () {
            const operationRootId = `runtime-pack-consumer:${input.consumerId}`
            const existing = (yield* database.db
              .select()
              .from(outerRuntimePackOperationRoots)
              .where(
                eq(
                  outerRuntimePackOperationRoots.operationRootId,
                  operationRootId,
                ),
              )
              .limit(1))[0]
            if (!existing) {
              yield* database.db.insert(outerRuntimePackOperationRoots).values({
                operationRootId,
                operationKind: "consumer",
                operationId: input.consumerId,
                selectedComputerId: input.selectedComputerId,
                resolutionSetId: input.resolutionSetId,
                state: "live",
                createdAt: input.boundAt,
                releasedAt: null,
              })
              return undefined
            }
            if (
              existing.operationKind !== "consumer" ||
              existing.operationId !== input.consumerId ||
              existing.selectedComputerId !== input.selectedComputerId
            ) {
              return yield* Effect.fail(
                repositoryError(
                  "conflict",
                  "Runtime-pack consumer root identity conflicts with durable state.",
                ),
              )
            }
            const updated = yield* database.db
              .update(outerRuntimePackOperationRoots)
              .set({
                resolutionSetId: input.resolutionSetId,
                state: "live",
                releasedAt: null,
              })
              .where(
                and(
                  eq(
                    outerRuntimePackOperationRoots.operationRootId,
                    operationRootId,
                  ),
                  eq(
                    outerRuntimePackOperationRoots.resolutionSetId,
                    existing.resolutionSetId,
                  ),
                  eq(outerRuntimePackOperationRoots.state, existing.state),
                ),
              )
              .returning({
                operationRootId: outerRuntimePackOperationRoots.operationRootId,
              })
            if (!updated[0]) {
              yield* Effect.fail(
                repositoryError(
                  "conflict",
                  "Runtime-pack consumer root changed before rebinding.",
                ),
              )
            }
            return undefined
          }),
          database,
        ),
        "Runtime-pack consumer root binding failed.",
      )

    const unbindConsumerRoot: RuntimePackRepositoryApi["unbindConsumerRoot"] = (
      input,
    ) =>
      storage(
        Effect.gen(function* () {
          const operationRootId = `runtime-pack-consumer:${input.consumerId}`
          const roots = yield* database.db
            .select()
            .from(outerRuntimePackOperationRoots)
            .where(
              eq(
                outerRuntimePackOperationRoots.operationRootId,
                operationRootId,
              ),
            )
            .limit(1)
          const root = roots[0]
          if (!root) {
            return yield* Effect.fail(
              repositoryError(
                "not_found",
                "Runtime-pack consumer root is missing.",
              ),
            )
          }
          if (root.state === "released") {
            if (root.releasedAt !== input.releasedAt) {
              return yield* Effect.fail(
                repositoryError(
                  "conflict",
                  "Runtime-pack consumer root release conflicts with durable state.",
                ),
              )
            }
            return undefined
          }
          if (root.state !== "live") {
            return yield* Effect.fail(
              repositoryError(
                "conflict",
                "Runtime-pack consumer root is not live at the release frontier.",
              ),
            )
          }
          const updated = yield* database.db
            .update(outerRuntimePackOperationRoots)
            .set({ state: "released", releasedAt: input.releasedAt })
            .where(
              and(
                eq(
                  outerRuntimePackOperationRoots.operationRootId,
                  operationRootId,
                ),
                eq(outerRuntimePackOperationRoots.state, "live"),
              ),
            )
            .returning({
              operationRootId: outerRuntimePackOperationRoots.operationRootId,
            })
          if (!updated[0]) {
            return yield* Effect.fail(
              repositoryError(
                "conflict",
                "Runtime-pack consumer root changed before release.",
              ),
            )
          }
          return undefined
        }),
        "Runtime-pack consumer root release failed.",
      )

    const ensureConsumerRootReleased: RuntimePackRepositoryApi["ensureConsumerRootReleased"] =
      (input) =>
        storage(
          withSqliteTransaction(
            Effect.gen(function* () {
              const operationRootId = `runtime-pack-consumer:${input.consumerId}`
              const root = (yield* database.db
                .select()
                .from(outerRuntimePackOperationRoots)
                .where(
                  eq(
                    outerRuntimePackOperationRoots.operationRootId,
                    operationRootId,
                  ),
                )
                .limit(1))[0]
              if (!root) {
                return "absent" as const
              }
              if (
                root.operationKind !== "consumer" ||
                root.operationId !== input.consumerId
              ) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    "Runtime-pack consumer root identity conflicts with durable state.",
                  ),
                )
              }
              if (root.state === "released") {
                if (root.releasedAt === null) {
                  return yield* Effect.fail(
                    repositoryError(
                      "corrupt",
                      "Released Runtime-pack consumer root is missing its release time.",
                    ),
                  )
                }
                return "replayed" as const
              }
              if (root.state !== "live" || root.releasedAt !== null) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    "Runtime-pack consumer root is not live at the release frontier.",
                  ),
                )
              }
              const updated = yield* database.db
                .update(outerRuntimePackOperationRoots)
                .set({ state: "released", releasedAt: input.releasedAt })
                .where(
                  and(
                    eq(
                      outerRuntimePackOperationRoots.operationRootId,
                      operationRootId,
                    ),
                    eq(
                      outerRuntimePackOperationRoots.operationKind,
                      "consumer",
                    ),
                    eq(
                      outerRuntimePackOperationRoots.operationId,
                      input.consumerId,
                    ),
                    eq(
                      outerRuntimePackOperationRoots.selectedComputerId,
                      root.selectedComputerId,
                    ),
                    eq(
                      outerRuntimePackOperationRoots.resolutionSetId,
                      root.resolutionSetId,
                    ),
                    eq(outerRuntimePackOperationRoots.state, "live"),
                  ),
                )
                .returning({
                  operationRootId:
                    outerRuntimePackOperationRoots.operationRootId,
                })
              if (!updated[0]) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    "Runtime-pack consumer root changed before release reconciliation.",
                  ),
                )
              }
              return "released" as const
            }),
            database,
          ),
          "Runtime-pack consumer root release reconciliation failed.",
        )

    const setResolutionSetState: RuntimePackRepositoryApi["setResolutionSetState"] =
      (input) =>
        storage(
          Effect.gen(function* () {
            const sets = yield* database.db
              .select()
              .from(outerRuntimePackResolutionSets)
              .where(
                eq(
                  outerRuntimePackResolutionSets.resolutionSetFingerprint,
                  input.resolutionSetFingerprint,
                ),
              )
              .limit(1)
            const set = sets[0]
            if (!set) {
              return yield* Effect.fail(
                repositoryError(
                  "not_found",
                  "Runtime-pack resolution set is missing.",
                ),
              )
            }
            if (set.state === input.state) return undefined
            const updated = yield* database.db
              .update(outerRuntimePackResolutionSets)
              .set({ state: input.state })
              .where(
                and(
                  eq(
                    outerRuntimePackResolutionSets.resolutionSetFingerprint,
                    input.resolutionSetFingerprint,
                  ),
                  eq(outerRuntimePackResolutionSets.state, set.state),
                ),
              )
              .returning({
                resolutionSetId: outerRuntimePackResolutionSets.resolutionSetId,
              })
            if (!updated[0]) {
              return yield* Effect.fail(
                repositoryError(
                  "conflict",
                  "Runtime-pack resolution set changed before lifecycle update.",
                ),
              )
            }
            return undefined
          }),
          "Runtime-pack resolution-set lifecycle update failed.",
        )

    const resolutionSetsHoldingPacks: RuntimePackRepositoryApi["resolutionSetsHoldingPacks"] =
      (input) =>
        storage(
          database.db
            .selectDistinct({
              resolutionSetFingerprint:
                outerRuntimePackResolutionSets.resolutionSetFingerprint,
            })
            .from(outerRuntimePackResolutionMembers)
            .innerJoin(
              outerRuntimePackResolutionSets,
              eq(
                outerRuntimePackResolutionSets.resolutionSetId,
                outerRuntimePackResolutionMembers.resolutionSetId,
              ),
            )
            .where(
              and(
                eq(
                  outerRuntimePackResolutionSets.selectedComputerId,
                  input.selectedComputerId,
                ),
                inArray(outerRuntimePackResolutionMembers.packId, [
                  ...input.packIds,
                ]),
              ),
            )
            .pipe(
              Effect.map((sets) =>
                sets.map((set) => set.resolutionSetFingerprint),
              ),
            ),
          "Runtime-pack resolution sets could not be loaded.",
        )

    const managedGcRoots: RuntimePackRepositoryApi["managedGcRoots"] = (
      selectedComputerId,
    ) =>
      storage(
        Effect.gen(function* () {
          const consumerRoots = yield* database.db
            .select({
              resolutionSetId: outerRuntimePackOperationRoots.resolutionSetId,
            })
            .from(outerRuntimePackOperationRoots)
            .where(
              and(
                eq(
                  outerRuntimePackOperationRoots.selectedComputerId,
                  selectedComputerId,
                ),
                eq(outerRuntimePackOperationRoots.operationKind, "consumer"),
                eq(outerRuntimePackOperationRoots.state, "live"),
              ),
            )
          const heldSetIds = new Set([
            ...consumerRoots.map((root) => root.resolutionSetId),
            ...[...holds.values()]
              .filter((hold) => hold.selectedComputerId === selectedComputerId)
              .map((hold) => hold.resolutionSetId),
            ...[...launches.values()]
              .filter(
                (launch) => launch.selectedComputerId === selectedComputerId,
              )
              .map((launch) => launch.resolutionSetId),
          ])
          if (heldSetIds.size === 0) return []
          const members = yield* database.db
            .select({
              witnessFingerprint:
                outerRuntimePackResolutionMembers.witnessFingerprint,
            })
            .from(outerRuntimePackResolutionMembers)
            .where(
              and(
                inArray(outerRuntimePackResolutionMembers.resolutionSetId, [
                  ...heldSetIds,
                ]),
                eq(outerRuntimePackResolutionMembers.mode, "managed"),
              ),
            )
          return [
            ...new Set(
              members.map((member) =>
                Schema.decodeUnknownSync(
                  Schema.TemplateLiteral(["sha256:", Schema.String]),
                )(member.witnessFingerprint),
              ),
            ),
          ].sort()
        }),
        "Runtime-pack managed GC roots could not be loaded.",
      )

    const revoke: RuntimePackRepositoryApi["revoke"] = (input) =>
      storage(
        withSqliteTransaction(
          Effect.gen(function* () {
            const existingRevocations = yield* database.db
              .select()
              .from(outerRuntimePackRevocations)
              .where(
                or(
                  eq(
                    outerRuntimePackRevocations.revocationId,
                    input.revocationId,
                  ),
                  and(
                    eq(outerRuntimePackRevocations.scopeKind, input.scopeKind),
                    eq(outerRuntimePackRevocations.scopeRef, input.scopeRef),
                    eq(outerRuntimePackRevocations.revision, input.revision),
                  ),
                ),
              )
            if (existingRevocations.length > 0) {
              const revocation = existingRevocations[0]!
              if (
                existingRevocations.length !== 1 ||
                revocation.revocationId !== input.revocationId ||
                revocation.scopeKind !== input.scopeKind ||
                revocation.scopeRef !== input.scopeRef ||
                revocation.revision !== input.revision ||
                revocation.reason !== input.reason ||
                revocation.securityCritical !== input.securityCritical ||
                revocation.createdAt !== input.createdAt
              ) {
                return yield* Effect.fail(
                  repositoryError(
                    "conflict",
                    "Runtime-pack revocation replay conflicts with durable state.",
                  ),
                )
              }
              return undefined
            }
            const targetExists =
              input.scopeKind === "provider"
                ? (yield* database.db
                    .select({
                      id: outerRuntimePackProvisionRevisions.provisionRevisionId,
                    })
                    .from(outerRuntimePackProvisionRevisions)
                    .where(
                      eq(
                        outerRuntimePackProvisionRevisions.providerId,
                        input.scopeRef,
                      ),
                    )
                    .limit(1))[0] !== undefined
                : input.scopeKind === "provision"
                  ? (yield* database.db
                      .select({
                        id: outerRuntimePackProvisionRevisions.provisionRevisionId,
                      })
                      .from(outerRuntimePackProvisionRevisions)
                      .where(
                        eq(
                          outerRuntimePackProvisionRevisions.provisionFingerprint,
                          input.scopeRef,
                        ),
                      )
                      .limit(1))[0] !== undefined
                  : input.scopeKind === "realization"
                    ? (yield* database.db
                        .select({
                          id: outerRuntimePackRealizations.realizationId,
                        })
                        .from(outerRuntimePackRealizations)
                        .where(
                          eq(
                            outerRuntimePackRealizations.realizationId,
                            input.scopeRef,
                          ),
                        )
                        .limit(1))[0] !== undefined
                    : input.scopeKind === "witness"
                      ? (yield* database.db
                          .select({
                            id: outerRuntimePackAmbientWitnesses.witnessId,
                          })
                          .from(outerRuntimePackAmbientWitnesses)
                          .where(
                            eq(
                              outerRuntimePackAmbientWitnesses.witnessId,
                              input.scopeRef,
                            ),
                          )
                          .limit(1))[0] !== undefined
                      : (yield* database.db
                          .select({
                            id: outerRuntimePackResolutionSets.resolutionSetId,
                          })
                          .from(outerRuntimePackResolutionSets)
                          .where(
                            eq(
                              outerRuntimePackResolutionSets.resolutionSetFingerprint,
                              input.scopeRef,
                            ),
                          )
                          .limit(1))[0] !== undefined
            if (!targetExists) {
              return yield* Effect.fail(
                repositoryError(
                  "not_found",
                  "Runtime-pack revocation target is detached from durable state.",
                ),
              )
            }
            yield* database.db.insert(outerRuntimePackRevocations).values(input)
            if (input.scopeKind === "resolution-set") {
              const sets = yield* database.db
                .select()
                .from(outerRuntimePackResolutionSets)
                .where(
                  eq(
                    outerRuntimePackResolutionSets.resolutionSetFingerprint,
                    input.scopeRef,
                  ),
                )
                .limit(1)
              const set = sets[0]
              if (set) {
                const updated = yield* database.db
                  .update(outerRuntimePackResolutionSets)
                  .set({ state: "revoked" })
                  .where(
                    eq(
                      outerRuntimePackResolutionSets.resolutionSetId,
                      set.resolutionSetId,
                    ),
                  )
                  .returning({
                    resolutionSetId:
                      outerRuntimePackResolutionSets.resolutionSetId,
                  })
                if (!updated[0]) {
                  return yield* Effect.fail(
                    repositoryError(
                      "conflict",
                      "Runtime-pack resolution set changed before revocation.",
                    ),
                  )
                }
              }
            }
            return undefined
          }),
          database,
        ),
        "Runtime-pack revocation failed.",
      )

    const supplySelectionWhere = (input: RuntimePackSupplySelectionKey) =>
      and(
        eq(
          outerRuntimePackSupplySelections.selectedComputerId,
          input.selectedComputerId,
        ),
        eq(outerRuntimePackSupplySelections.packId, input.packId),
        eq(outerRuntimePackSupplySelections.targetKey, input.targetKey),
      )

    const supplySelectionRecord = (
      row: typeof outerRuntimePackSupplySelections.$inferSelect,
    ) =>
      Effect.gen(function* () {
        const target = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(RuntimePackProvisionTargetSchema),
          { onExcessProperty: "error" },
        )(row.targetJson)
        const capability = yield* Schema.decodeUnknownEffect(
          RuntimePackCapabilityRefSchema,
          { onExcessProperty: "error" },
        )(
          row.capabilityKind === "product"
            ? { kind: "product", bindingId: row.capabilityId }
            : { kind: "plugin", pluginId: row.capabilityId },
        )
        const requirement = yield* Schema.decodeUnknownEffect(
          RuntimePackRequirementSchema,
          { onExcessProperty: "error" },
        )({
          packId: row.packId,
          versionRange: row.versionRange,
          entrypoint: row.entrypoint,
        })
        const reason = yield* Schema.decodeUnknownEffect(
          RuntimePackSupplySelectionReasonSchema,
        )(row.reason)
        const environment = yield* Schema.decodeUnknownEffect(
          RuntimePackEnvironmentSchema,
        )(row.environment)
        const lastOutcome =
          row.lastOutcomeState === null
            ? null
            : yield* Schema.decodeUnknownEffect(
                RuntimePackSupplySelectionOutcomeSchema,
                { onExcessProperty: "error" },
              )({
                state: row.lastOutcomeState,
                trigger: row.lastOutcomeTrigger,
                resolvedVersion: row.lastResolvedVersion,
                failure:
                  row.lastFailureCode === null
                    ? null
                    : {
                        code: row.lastFailureCode,
                        message: row.lastFailureMessage,
                      },
                completedAt: row.lastOutcomeAt,
              })
        return {
          selectedComputerId: row.selectedComputerId,
          packId: row.packId,
          target,
          targetKey: row.targetKey,
          environment,
          capability,
          capabilityLabel: row.capabilityLabel,
          requirement,
          reason,
          selectedAt: row.selectedAt,
          lastOutcome,
          releasedAt: row.releasedAt,
        } satisfies RuntimePackSupplySelectionRecord
      }).pipe(
        Effect.mapError((cause) =>
          repositoryError(
            "corrupt",
            `Runtime-pack supply selection ${row.selectionId} is malformed.`,
            cause,
          ),
        ),
      )

    const validSupplyRequirement = (input: {
      readonly packId: string
      readonly requirement: RuntimePackRequirement
    }) =>
      input.requirement.packId === input.packId
        ? Schema.decodeUnknownEffect(RuntimePackRequirementSchema)(
            input.requirement,
          ).pipe(
            Effect.mapError((cause) =>
              repositoryError(
                "conflict",
                `Runtime-pack supply selection for ${input.packId} names an invalid requirement.`,
                cause,
              ),
            ),
          )
        : Effect.fail(
            repositoryError(
              "conflict",
              `Runtime-pack supply selection for ${input.packId} names a different requirement.`,
            ),
          )

    const selectSupply: RuntimePackRepositoryApi["selectSupply"] = (input) =>
      storage(
        withSqliteTransaction(
          Effect.gen(function* () {
            yield* validSupplyRequirement(input)
            const mutable = {
              targetJson: canonicalJson(input.target),
              environment: input.environment,
              capabilityKind: input.capability.kind,
              capabilityId:
                input.capability.kind === "product"
                  ? input.capability.bindingId
                  : input.capability.pluginId,
              capabilityLabel: input.capabilityLabel,
              entrypoint: input.requirement.entrypoint,
              versionRange: input.requirement.versionRange,
              reason: input.reason,
              updatedAt: input.selectedAt,
            }
            const [existing] = yield* database.db
              .select({
                selectionId: outerRuntimePackSupplySelections.selectionId,
                releasedAt: outerRuntimePackSupplySelections.releasedAt,
              })
              .from(outerRuntimePackSupplySelections)
              .where(supplySelectionWhere(input))
              .limit(1)
            if (existing) {
              yield* database.db
                .update(outerRuntimePackSupplySelections)
                .set({
                  ...mutable,
                  releasedAt: null,
                  ...(existing.releasedAt === null
                    ? {}
                    : { selectedAt: input.selectedAt }),
                })
                .where(
                  eq(
                    outerRuntimePackSupplySelections.selectionId,
                    existing.selectionId,
                  ),
                )
              return "updated" as const
            }
            yield* database.db.insert(outerRuntimePackSupplySelections).values({
              selectionId: `runtime-pack-supply-selection:${input.selectedComputerId}:${input.packId}:${input.targetKey}`,
              selectedComputerId: input.selectedComputerId,
              packId: input.packId,
              targetKey: input.targetKey,
              selectedAt: input.selectedAt,
              ...mutable,
            })
            return "inserted" as const
          }),
          database,
        ),
        "Runtime-pack supply selection could not be recorded.",
      )

    const releaseSupplySelection: RuntimePackRepositoryApi["releaseSupplySelection"] =
      (input) =>
        storage(
          withSqliteTransaction(
            Effect.gen(function* () {
              const [existing] = yield* database.db
                .select({
                  selectionId: outerRuntimePackSupplySelections.selectionId,
                })
                .from(outerRuntimePackSupplySelections)
                .where(supplySelectionWhere(input))
                .limit(1)
              if (!existing) return "absent" as const
              yield* database.db
                .update(outerRuntimePackSupplySelections)
                .set({
                  releasedAt: input.releasedAt,
                  updatedAt: input.releasedAt,
                })
                .where(
                  and(
                    eq(
                      outerRuntimePackSupplySelections.selectionId,
                      existing.selectionId,
                    ),
                    isNull(outerRuntimePackSupplySelections.releasedAt),
                  ),
                )
              return "released" as const
            }),
            database,
          ),
          "Runtime-pack supply selection could not be released.",
        )

    const refreshSupplySelection: RuntimePackRepositoryApi["refreshSupplySelection"] =
      (input) =>
        storage(
          withSqliteTransaction(
            Effect.gen(function* () {
              yield* validSupplyRequirement(input)
              const [existing] = yield* database.db
                .select({
                  selectionId: outerRuntimePackSupplySelections.selectionId,
                  entrypoint: outerRuntimePackSupplySelections.entrypoint,
                  versionRange: outerRuntimePackSupplySelections.versionRange,
                  capabilityLabel:
                    outerRuntimePackSupplySelections.capabilityLabel,
                })
                .from(outerRuntimePackSupplySelections)
                .where(supplySelectionWhere(input))
                .limit(1)
              if (!existing) return "absent" as const
              if (
                existing.entrypoint === input.requirement.entrypoint &&
                existing.versionRange === input.requirement.versionRange &&
                existing.capabilityLabel === input.capabilityLabel
              )
                return "unchanged" as const
              yield* database.db
                .update(outerRuntimePackSupplySelections)
                .set({
                  entrypoint: input.requirement.entrypoint,
                  versionRange: input.requirement.versionRange,
                  capabilityLabel: input.capabilityLabel,
                  updatedAt: input.updatedAt,
                })
                .where(
                  eq(
                    outerRuntimePackSupplySelections.selectionId,
                    existing.selectionId,
                  ),
                )
              return "updated" as const
            }),
            database,
          ),
          "Runtime-pack supply selection could not be refreshed.",
        )

    const loadSupplySelection: RuntimePackRepositoryApi["loadSupplySelection"] =
      (input) =>
        storage(
          Effect.gen(function* () {
            const [row] = yield* database.db
              .select()
              .from(outerRuntimePackSupplySelections)
              .where(supplySelectionWhere(input))
              .limit(1)
            return row ? yield* supplySelectionRecord(row) : null
          }),
          "Runtime-pack supply selection could not be loaded.",
        )

    const listSupplySelections: RuntimePackRepositoryApi["listSupplySelections"] =
      (input) =>
        storage(
          Effect.gen(function* () {
            const rows = yield* database.db
              .select()
              .from(outerRuntimePackSupplySelections)
              .where(
                eq(
                  outerRuntimePackSupplySelections.selectedComputerId,
                  input.selectedComputerId,
                ),
              )
            const records = yield* Effect.forEach(rows, supplySelectionRecord)
            return records.toSorted(
              (left, right) =>
                compareCanonicalText(left.packId, right.packId) ||
                compareCanonicalText(left.targetKey, right.targetKey),
            )
          }),
          "Runtime-pack supply selections could not be listed.",
        )

    const recordSupplyOutcome: RuntimePackRepositoryApi["recordSupplyOutcome"] =
      (input) =>
        storage(
          withSqliteTransaction(
            Effect.gen(function* () {
              const outcome = yield* Schema.decodeUnknownEffect(
                RuntimePackSupplySelectionOutcomeSchema,
                { onExcessProperty: "error" },
              )(input.outcome).pipe(
                Effect.mapError((cause) =>
                  repositoryError(
                    "conflict",
                    "Runtime-pack supply outcome is malformed.",
                    cause,
                  ),
                ),
              )
              const [existing] = yield* database.db
                .select({
                  selectionId: outerRuntimePackSupplySelections.selectionId,
                })
                .from(outerRuntimePackSupplySelections)
                .where(supplySelectionWhere(input))
                .limit(1)
              if (!existing) return "absent" as const
              yield* database.db
                .update(outerRuntimePackSupplySelections)
                .set({
                  lastOutcomeState: outcome.state,
                  lastOutcomeTrigger: outcome.trigger,
                  lastResolvedVersion: outcome.resolvedVersion,
                  lastFailureCode: outcome.failure?.code ?? null,
                  lastFailureMessage: outcome.failure?.message ?? null,
                  lastOutcomeAt: outcome.completedAt,
                  updatedAt: outcome.completedAt,
                })
                .where(
                  eq(
                    outerRuntimePackSupplySelections.selectionId,
                    existing.selectionId,
                  ),
                )
              return "recorded" as const
            }),
            database,
          ),
          "Runtime-pack supply outcome could not be recorded.",
        )

    return RuntimePackRepository.of({
      withSupplyMutation,
      persistAdmission,
      persistAmbientWitness,
      loadAmbientWitness,
      setAmbientWitnessState,
      beginConvergence,
      loadConvergence,
      setConvergenceState,
      admitComputerRequest,
      commitResolutionSet: (input) =>
        withSupplyMutation(commitResolutionSet(input)),
      loadResolutionSet,
      recordManagedRealization: (input) =>
        withSupplyMutation(recordManagedRealization(input)).pipe(
          Effect.tap((outcome) =>
            outcome === "replayed"
              ? Effect.void
              : SubscriptionRef.update(
                  managedRealizationRevision,
                  (revision) => revision + 1,
                ),
          ),
        ),
      managedRealizationRevision: SubscriptionRef.get(
        managedRealizationRevision,
      ),
      managedRealizationChanges: SubscriptionRef.changes(
        managedRealizationRevision,
      ),
      activeManagedRealizations,
      loadManagedRealization,
      loadGrantAuthority,
      holdLaunch,
      releaseLaunch,
      heldLaunches,
      holdsReleased: Queue.take(released),
      awaitHoldRelease,
      generationsAwaitingRelease,
      forgetAwaitingRelease,
      pinOperationRoot: (input) => withSupplyMutation(pinOperationRoot(input)),
      bindConsumerRoot: (input) =>
        withSupplyMutation(bindConsumerRoot(input)).pipe(
          Effect.tap(() => announceRelease),
        ),
      ensureConsumerRootReleased: (input) =>
        ensureConsumerRootReleased(input).pipe(
          Effect.tap(() => announceRelease),
        ),
      resolutionSetsHoldingPacks,
      unbindConsumerRoot: (input) =>
        unbindConsumerRoot(input).pipe(Effect.tap(() => announceRelease)),
      releaseOperationRoot,
      setResolutionSetState: (input) =>
        withSupplyMutation(setResolutionSetState(input)),
      managedGcRoots,
      revoke,
      selectSupply,
      releaseSupplySelection,
      refreshSupplySelection,
      loadSupplySelection,
      listSupplySelections,
      recordSupplyOutcome,
    })
  }),
)
