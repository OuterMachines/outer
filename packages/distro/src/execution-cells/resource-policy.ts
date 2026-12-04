import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { type GatewayUnknownValue, type GatewayRecord } from "@outer/gate"
import { createHash } from "node:crypto"
import {
  EXECUTION_CELL_RESOURCE_POLICY_SCHEMA_VERSION,
  type ExecutionCellPolicyClass,
  type RuntimeExecutablePluginCellResourcePolicy,
} from "@outer/services/runtime-executable"
import {
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Exit,
  Layer,
  Option,
  Ref,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import { executionCellOwnerKey } from "#outer/execution-cells/scope-identity"
import { OuterTelemetryService } from "#outer/telemetry/api"
import {
  type ExecutionCellCandidate,
  type ExecutionCellLease,
  ExecutionCellManager,
  type ExecutionCellManagerApi,
  type ExecutionCellResourceSample,
  type ExecutionCellRetirement,
  executionCellManagerLayer,
  type ManagedExecutionCell,
} from "#outer/execution-cells/manager"
import { survivingARound } from "#outer/effect/surviving-round"

const EXECUTION_CELL_RESOURCE_GOVERNANCE_SCHEMA_VERSION =
  "outer.execution-cell-resource-governance.v1" as const

const PositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const NullablePositiveIntegerSchema = Schema.NullOr(PositiveIntegerSchema)

const CellCeilingsSchema = Schema.Struct({
  rssBytes: NullablePositiveIntegerSchema,
})

const PolicyClassConfigSchema = Schema.Struct({
  idlePolicy: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("timeout"),
      timeoutMs: PositiveIntegerSchema,
    }),
    Schema.Struct({ kind: Schema.Literal("lifecycle_bound") }),
  ]),
  ceilings: CellCeilingsSchema,
  prewarmAllowed: Schema.Boolean,
})

const ExecutionCellResourceGovernanceConfigSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    EXECUTION_CELL_RESOURCE_GOVERNANCE_SCHEMA_VERSION,
  ),
  samplingIntervalMs: PositiveIntegerSchema,
  global: Schema.Struct({
    maxConcurrentActivations: PositiveIntegerSchema,
    maxMembersPerImage: PositiveIntegerSchema,
  }),
  circuitBreaker: Schema.Struct({
    failureThreshold: PositiveIntegerSchema,
    failureWindowMs: PositiveIntegerSchema,
    openDurationMs: PositiveIntegerSchema,
  }),
  classes: Schema.Struct({
    one_shot: PolicyClassConfigSchema,
    interactive_hot_path: PolicyClassConfigSchema,
    ingress_listener: PolicyClassConfigSchema,
    processor_session: PolicyClassConfigSchema,
    background_service: PolicyClassConfigSchema,
    dedicated_high_risk: PolicyClassConfigSchema,
  }),
})

type ExecutionCellResourceGovernanceConfig = Schema.Schema.Type<
  typeof ExecutionCellResourceGovernanceConfigSchema
>

const MEBIBYTE = 1024 * 1024
const CELL_RSS_CEILING_BYTES = 10 * 1024 * MEBIBYTE
const SUMMARY_INTERVAL_MS = 5 * 60_000

const DEFAULT_EXECUTION_CELL_RESOURCE_GOVERNANCE_CONFIG = {
  schemaVersion: EXECUTION_CELL_RESOURCE_GOVERNANCE_SCHEMA_VERSION,
  samplingIntervalMs: 5_000,
  global: {
    maxConcurrentActivations: 6,
    maxMembersPerImage: 8,
  },
  circuitBreaker: {
    failureThreshold: 3,
    failureWindowMs: 5 * 60_000,
    openDurationMs: 10 * 60_000,
  },
  classes: {
    one_shot: {
      idlePolicy: { kind: "timeout", timeoutMs: 15_000 },
      ceilings: { rssBytes: CELL_RSS_CEILING_BYTES },
      prewarmAllowed: false,
    },
    interactive_hot_path: {
      idlePolicy: { kind: "lifecycle_bound" },
      ceilings: { rssBytes: CELL_RSS_CEILING_BYTES },
      prewarmAllowed: true,
    },
    ingress_listener: {
      idlePolicy: { kind: "lifecycle_bound" },
      ceilings: { rssBytes: CELL_RSS_CEILING_BYTES },
      prewarmAllowed: true,
    },
    processor_session: {
      idlePolicy: { kind: "lifecycle_bound" },
      ceilings: { rssBytes: CELL_RSS_CEILING_BYTES },
      prewarmAllowed: true,
    },
    background_service: {
      idlePolicy: { kind: "lifecycle_bound" },
      ceilings: { rssBytes: CELL_RSS_CEILING_BYTES },
      prewarmAllowed: true,
    },
    dedicated_high_risk: {
      idlePolicy: { kind: "timeout", timeoutMs: 30_000 },
      ceilings: { rssBytes: CELL_RSS_CEILING_BYTES },
      prewarmAllowed: false,
    },
  },
} as const satisfies ExecutionCellResourceGovernanceConfig

export type ExecutionCellPrewarmDemandKind =
  | "model_provider"
  | "processor"
  | "workspace_provider"
  | "channel_ingress"
  | "product_policy"

export type ExecutionCellPrewarmDemand = {
  readonly kind: ExecutionCellPrewarmDemandKind
  readonly scopeKey: string
  readonly pluginKey: string
  readonly demandRevision: string
}

type ExecutionCellFailureKind =
  | "crash"
  | "hang"
  | "malformed_protocol"
  | "resource_excess"
  | "observation_failed"

type ExecutionCellResourceObservation = {
  readonly principalFingerprint: string
  readonly imageFingerprint: string
  readonly ownerKey: string
  readonly scopeKey: string
  readonly policyClass: ExecutionCellPolicyClass
  readonly policyRevision: string
  readonly memberPluginKeys: ReadonlyArray<string>
  readonly activeRequests: number
  readonly activeStreams: number
  readonly memberDemand: Readonly<Record<string, number>>
  readonly memberHealth: Readonly<Record<string, "healthy" | "unhealthy">>
  readonly memberRequestCounts: Readonly<Record<string, number>>
  readonly memberErrorCounts: Readonly<Record<string, number>>
  readonly activatedAt: number
  readonly lastActivityAt: number
  readonly sampledAt: number
  readonly sample: ExecutionCellResourceSample
  readonly peakRssBytes: number
  readonly prewarmed: boolean
}

type ExecutionCellCircuitSnapshot = {
  readonly imageFingerprint: string
  readonly scopeKey: string
  readonly failureKind: ExecutionCellFailureKind
  readonly openedAt: number
  readonly openUntil: number | null
  readonly autoReset: boolean
}

type ExecutionCellResourcePolicySnapshot = {
  readonly policyRevision: string
  readonly observations: ReadonlyArray<ExecutionCellResourceObservation>
  readonly circuits: ReadonlyArray<ExecutionCellCircuitSnapshot>
  readonly prewarmedPrincipals: ReadonlyArray<string>
  readonly inFlightActivations: number
}

type ExecutionCellResourcePolicyApi = {
  readonly retire: (
    input: ExecutionCellRetirement,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly policyRevision: string
  readonly resolvePolicy: (input: {
    readonly policyClass: ExecutionCellPolicyClass
    readonly requestedIdleTimeoutMs?: number
  }) => RuntimeExecutablePluginCellResourcePolicy
  readonly acquire: (input: {
    readonly candidate: ExecutionCellCandidate
    readonly prewarm?: false
  }) => Effect.Effect<ManagedExecutionCell, Error>
  readonly acquireLease: (input: {
    readonly candidate: ExecutionCellCandidate
  }) => Effect.Effect<ExecutionCellLease, Error>
  readonly prewarm: (input: {
    readonly candidate: ExecutionCellCandidate
    readonly demand: ExecutionCellPrewarmDemand
  }) => Effect.Effect<ManagedExecutionCell, Error>
  readonly sampleAndEnforce: () => Effect.Effect<
    ReadonlyArray<ExecutionCellResourceObservation>,
    Error
  >
  readonly recordFailure: (input: {
    readonly principalFingerprint: string
    readonly descriptor?: ExecutionCellCandidate["descriptor"]
    readonly failureKind: ExecutionCellFailureKind
    readonly reason: Error
    readonly forceQuarantine?: boolean
    readonly fallbackCandidates?: ReadonlyArray<ExecutionCellCandidate>
  }) => Effect.Effect<ReadonlyArray<string>, Error>
  readonly clearCircuit: (input: {
    readonly imageFingerprint: string
    readonly scopeKey: string
  }) => Effect.Effect<void>
  readonly invalidate: (input: {
    readonly predicate: (
      descriptor: ExecutionCellCandidate["descriptor"],
    ) => boolean
    readonly reason: Error
    readonly preserveLeases?: boolean
  }) => Effect.Effect<ReadonlyArray<string>>
  readonly invalidateStalePolicy: Effect.Effect<ReadonlyArray<string>>
  readonly snapshot: Effect.Effect<ExecutionCellResourcePolicySnapshot>
  readonly shutdown: Effect.Effect<void>
}

export class ExecutionCellResourcePolicy extends EffectContext.Service<
  ExecutionCellResourcePolicy,
  ExecutionCellResourcePolicyApi
>()("@outer/distro/ExecutionCellResourcePolicy") {}

export class ExecutionCellResourcePolicyError extends Data.TaggedError(
  "ExecutionCellResourcePolicyError",
)<{
  readonly code:
    | "invalid_config"
    | "invalid_scope"
    | "stale_policy"
    | "budget_exhausted"
    | "prewarm_refused"
    | "circuit_open"
    | "resource_excess"
  readonly message: string
  readonly cause?: unknown
}> {}

function policyError(
  code: ExecutionCellResourcePolicyError["code"],
  message: string,
  cause?: unknown,
) {
  return new ExecutionCellResourcePolicyError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function contentAddress(value: GatewayUnknownValue): `sha256:${string}` {
  return `sha256:${createHash("sha256")
    .update(sharedCanonicalJson(value))
    .digest("hex")}`
}

type PolicyMetrics = {
  readonly observations: Map<string, ExecutionCellResourceObservation>
  readonly prewarmed: Map<
    string,
    { readonly demand: ExecutionCellPrewarmDemand; readonly warmedAt: number }
  >
  readonly failures: Map<string, ReadonlyArray<number>>
  readonly lastFailureMessages: Map<string, string>
  readonly circuits: Map<string, ExecutionCellCircuitSnapshot>
  readonly activationReservations: Map<
    string,
    { readonly ownerKey: string; readonly claimants: number }
  >
  readonly prewarmReservations: Map<
    string,
    { readonly ownerKey: string; readonly claimants: number }
  >
}

function circuitKey(imageFingerprint: string, scopeKey: string) {
  return `${imageFingerprint}\0${scopeKey}`
}

function hardLimitExceeded(observed: number | null, ceiling: number | null) {
  return observed !== null && ceiling !== null && observed > ceiling
}

function gibibytes(bytes: number) {
  return `${(bytes / (1024 * MEBIBYTE)).toFixed(1)} GB`
}

function makeExecutionCellResourcePolicy(input: {
  readonly manager: ExecutionCellManagerApi
  readonly config: ExecutionCellResourceGovernanceConfig
  readonly startSampler: boolean
}) {
  return Effect.gen(function* () {
    const policyRevision = contentAddress(input.config)
    const policyScope = yield* Scope.make()
    const telemetry = yield* Effect.serviceOption(OuterTelemetryService)
    const acquisitionPermit = yield* Semaphore.make(1)
    const initialMetrics: PolicyMetrics = {
      observations: new Map(),
      prewarmed: new Map(),
      failures: new Map(),
      lastFailureMessages: new Map(),
      circuits: new Map(),
      activationReservations: new Map(),
      prewarmReservations: new Map(),
    }
    const state = yield* Ref.make(initialMetrics)
    const lastSummaryAt = yield* Ref.make(0)

    const emit = (input: {
      readonly event: string
      readonly properties: GatewayRecord
    }) =>
      Option.isSome(telemetry)
        ? telemetry.value.captureOperationalEvent(input).pipe(Effect.ignore)
        : Effect.void

    const resolvePolicy: ExecutionCellResourcePolicyApi["resolvePolicy"] = (
      resolveInput,
    ) => {
      const selected = input.config.classes[resolveInput.policyClass]
      const idlePolicy =
        selected.idlePolicy.kind === "timeout"
          ? {
              kind: "timeout" as const,
              timeoutMs: Math.min(
                selected.idlePolicy.timeoutMs,
                resolveInput.requestedIdleTimeoutMs ??
                  selected.idlePolicy.timeoutMs,
              ),
            }
          : ({ kind: "lifecycle_bound" } as const)
      return {
        schemaVersion: EXECUTION_CELL_RESOURCE_POLICY_SCHEMA_VERSION,
        policyRevision,
        policyClass: resolveInput.policyClass,
        idlePolicy,
        ceilings: selected.ceilings,
      }
    }

    const validateCandidate = (candidate: ExecutionCellCandidate) =>
      Effect.gen(function* () {
        const descriptor = candidate.descriptor
        const ownerKey = executionCellOwnerKey(descriptor.scopeKey)
        if (!ownerKey || ownerKey !== descriptor.ownerKey) {
          return yield* Effect.fail(
            policyError(
              "invalid_scope",
              `Execution-cell scope ${descriptor.scopeKey} does not bind owner ${descriptor.ownerKey}.`,
            ),
          )
        }
        const selected =
          input.config.classes[descriptor.resourcePolicy.policyClass]
        const exactPolicy = resolvePolicy({
          policyClass: descriptor.resourcePolicy.policyClass,
          ...(descriptor.resourcePolicy.idlePolicy.kind === "timeout"
            ? {
                requestedIdleTimeoutMs:
                  descriptor.resourcePolicy.idlePolicy.timeoutMs,
              }
            : {}),
        })
        if (
          descriptor.resourcePolicy.policyRevision !== policyRevision ||
          sharedCanonicalJson(descriptor.resourcePolicy) !==
            sharedCanonicalJson(exactPolicy) ||
          descriptor.resourcePolicy.schemaVersion !==
            EXECUTION_CELL_RESOURCE_POLICY_SCHEMA_VERSION ||
          descriptor.memberPluginKeys.length >
            input.config.global.maxMembersPerImage ||
          !selected
        ) {
          return yield* Effect.fail(
            policyError(
              "stale_policy",
              `Execution cell ${descriptor.principalFingerprint} does not bind the current exact resource policy.`,
            ),
          )
        }
        return yield* Effect.void
      })

    const cleanPolicyState = (livePrincipals: ReadonlySet<string>) =>
      Ref.update(state, (current) => ({
        ...current,
        observations: new Map(
          [...current.observations].filter(([principal]) =>
            livePrincipals.has(principal),
          ),
        ),
        prewarmed: new Map(
          [...current.prewarmed].filter(([principal]) =>
            livePrincipals.has(principal),
          ),
        ),
      }))

    const ensureCircuitClosed = (candidate: ExecutionCellCandidate) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const descriptor = candidate.descriptor
        const key = circuitKey(descriptor.imageFingerprint, descriptor.scopeKey)
        const current = yield* Ref.get(state)
        const circuit = current.circuits.get(key)
        if (!circuit) return yield* Effect.void
        if (
          circuit.autoReset &&
          circuit.openUntil !== null &&
          circuit.openUntil <= now
        ) {
          yield* Ref.update(state, (current) => {
            const circuits = new Map(current.circuits)
            circuits.delete(key)
            return { ...current, circuits }
          })
          yield* input.manager.clearQuarantine({
            imageFingerprint: descriptor.imageFingerprint,
            scopeKey: descriptor.scopeKey,
          })
          return yield* Effect.void
        }
        return yield* Effect.fail(
          policyError(
            "circuit_open",
            `Execution image ${descriptor.imageFingerprint} is circuit-broken for ${descriptor.scopeKey} after ${circuit.failureKind}: ${current.lastFailureMessages.get(key) ?? "failure detail unavailable"}.`,
          ),
        )
      })

    const replacementStaysWithItsOwner = (candidate: ExecutionCellCandidate) =>
      Effect.gen(function* () {
        const replacement = (yield* input.manager.snapshot).find(
          (snapshot) =>
            snapshot.replacementGroupFingerprint ===
            candidate.descriptor.replacementGroupFingerprint,
        )
        if (
          replacement &&
          replacement.ownerKey !== candidate.descriptor.ownerKey
        ) {
          return yield* Effect.fail(
            policyError(
              "invalid_scope",
              "An execution-cell replacement group cannot cross owner authority.",
            ),
          )
        }
        return yield* Effect.void
      })

    const reserveActivation = (candidate: ExecutionCellCandidate) =>
      Effect.gen(function* () {
        const group = candidate.descriptor.replacementGroupFingerprint
        const current = yield* Ref.get(state)
        const existing = current.activationReservations.get(group)
        if (existing) {
          if (existing.ownerKey !== candidate.descriptor.ownerKey) {
            return yield* Effect.fail(
              policyError(
                "invalid_scope",
                "An in-flight execution-cell replacement group cannot cross owner authority.",
              ),
            )
          }
          yield* Ref.update(state, (metrics) => {
            const activationReservations = new Map(
              metrics.activationReservations,
            )
            activationReservations.set(group, {
              ...existing,
              claimants: existing.claimants + 1,
            })
            return { ...metrics, activationReservations }
          })
          return yield* Effect.void
        }
        if (
          current.activationReservations.size >=
          input.config.global.maxConcurrentActivations
        ) {
          return yield* Effect.fail(
            policyError(
              "budget_exhausted",
              "Execution-cell concurrent activation budget is exhausted.",
            ),
          )
        }
        yield* replacementStaysWithItsOwner(candidate)
        yield* Ref.update(state, (metrics) => {
          const activationReservations = new Map(metrics.activationReservations)
          activationReservations.set(group, {
            ownerKey: candidate.descriptor.ownerKey,
            claimants: 1,
          })
          return { ...metrics, activationReservations }
        })
        return yield* Effect.void
      })

    const releaseReservation = (input: {
      readonly field: "activationReservations" | "prewarmReservations"
      readonly replacementGroupFingerprint: string
    }) =>
      Ref.update(state, (current) => {
        const reservations = new Map(current[input.field])
        const reservation = reservations.get(input.replacementGroupFingerprint)
        if (!reservation) return current
        if (reservation.claimants <= 1) {
          reservations.delete(input.replacementGroupFingerprint)
        } else {
          reservations.set(input.replacementGroupFingerprint, {
            ...reservation,
            claimants: reservation.claimants - 1,
          })
        }
        return { ...current, [input.field]: reservations }
      })

    const reservePrewarm = (candidate: ExecutionCellCandidate) =>
      Effect.gen(function* () {
        const descriptor = candidate.descriptor
        const group = descriptor.replacementGroupFingerprint
        const metrics = yield* Ref.get(state)
        const existingReservation = metrics.prewarmReservations.get(group)
        if (existingReservation) {
          if (existingReservation.ownerKey !== descriptor.ownerKey) {
            return yield* Effect.fail(
              policyError(
                "invalid_scope",
                "An in-flight prewarm replacement group cannot cross owner authority.",
              ),
            )
          }
          yield* Ref.update(state, (current) => {
            const prewarmReservations = new Map(current.prewarmReservations)
            prewarmReservations.set(group, {
              ...existingReservation,
              claimants: existingReservation.claimants + 1,
            })
            return { ...current, prewarmReservations }
          })
          return true
        }
        const snapshots = yield* input.manager.snapshot
        const livePrewarmed = [...metrics.prewarmed.keys()].flatMap(
          (principalFingerprint) => {
            const snapshot = snapshots.find(
              (entry) => entry.principalFingerprint === principalFingerprint,
            )
            return snapshot ? [snapshot] : []
          },
        )
        if (
          livePrewarmed.some(
            (snapshot) => snapshot.replacementGroupFingerprint === group,
          )
        ) {
          return false
        }
        yield* Ref.update(state, (current) => {
          const prewarmReservations = new Map(current.prewarmReservations)
          prewarmReservations.set(group, {
            ownerKey: descriptor.ownerKey,
            claimants: 1,
          })
          return { ...current, prewarmReservations }
        })
        return true
      })

    const acquireCandidate = (acquireInput: {
      readonly candidate: ExecutionCellCandidate
      readonly prewarm: boolean
      readonly demand?: ExecutionCellPrewarmDemand
    }) => {
      let acquiredLease: ExecutionCellLease | undefined
      return Effect.gen(function* () {
        const preflight = yield* Effect.gen(function* () {
          yield* validateCandidate(acquireInput.candidate)
          yield* ensureCircuitClosed(acquireInput.candidate)
          const descriptor = acquireInput.candidate.descriptor
          if (acquireInput.prewarm) {
            const demand = acquireInput.demand
            const selected =
              input.config.classes[descriptor.resourcePolicy.policyClass]
            if (
              !demand ||
              !selected.prewarmAllowed ||
              demand.scopeKey !== descriptor.scopeKey ||
              !descriptor.memberPluginKeys.includes(demand.pluginKey) ||
              !demand.demandRevision.trim()
            ) {
              return yield* Effect.fail(
                policyError(
                  "prewarm_refused",
                  "Execution-cell prewarm requires an exact current demand, scope, member, and prewarm-eligible policy class.",
                ),
              )
            }
          }
          return yield* acquisitionPermit.withPermits(1)(
            Effect.gen(function* () {
              let activationReserved = false
              let prewarmReserved = false
              return yield* Effect.gen(function* () {
                const existing = (yield* input.manager.snapshot).some(
                  (snapshot) =>
                    snapshot.principalFingerprint ===
                    descriptor.principalFingerprint,
                )
                if (!existing) {
                  yield* reserveActivation(acquireInput.candidate)
                  activationReserved = true
                }
                if (acquireInput.prewarm) {
                  prewarmReserved = yield* reservePrewarm(
                    acquireInput.candidate,
                  )
                }
                return {
                  descriptor,
                  existing,
                  activationReserved,
                  prewarmReserved,
                  startedAt: yield* Clock.currentTimeMillis,
                }
              }).pipe(
                Effect.onError(() =>
                  Effect.all(
                    [
                      ...(activationReserved
                        ? [
                            releaseReservation({
                              field: "activationReservations",
                              replacementGroupFingerprint:
                                descriptor.replacementGroupFingerprint,
                            }),
                          ]
                        : []),
                      ...(prewarmReserved
                        ? [
                            releaseReservation({
                              field: "prewarmReservations",
                              replacementGroupFingerprint:
                                descriptor.replacementGroupFingerprint,
                            }),
                          ]
                        : []),
                    ],
                    { discard: true },
                  ),
                ),
              )
            }),
          )
        }).pipe(
          Effect.tapError(() =>
            acquireInput.candidate.releaseCandidate.pipe(Effect.ignore),
          ),
        )
        const releaseReservations = Effect.all(
          [
            ...(preflight.activationReserved
              ? [
                  releaseReservation({
                    field: "activationReservations",
                    replacementGroupFingerprint:
                      preflight.descriptor.replacementGroupFingerprint,
                  }),
                ]
              : []),
            ...(preflight.prewarmReserved
              ? [
                  releaseReservation({
                    field: "prewarmReservations",
                    replacementGroupFingerprint:
                      preflight.descriptor.replacementGroupFingerprint,
                  }),
                ]
              : []),
          ],
          { discard: true },
        )
        return yield* Effect.gen(function* () {
          const lease = yield* input.manager.acquireLease(
            acquireInput.candidate,
          )
          acquiredLease = lease
          const completedAt = yield* Clock.currentTimeMillis
          const now = completedAt
          if (acquireInput.prewarm && acquireInput.demand) {
            yield* Ref.update(state, (current) => {
              const prewarmed = new Map(current.prewarmed)
              prewarmed.set(preflight.descriptor.principalFingerprint, {
                demand: acquireInput.demand!,
                warmedAt: now,
              })
              return { ...current, prewarmed }
            })
          } else {
            const wasPrewarmed = (yield* Ref.get(state)).prewarmed.has(
              preflight.descriptor.principalFingerprint,
            )
            if (wasPrewarmed) {
              yield* Ref.update(state, (current) => {
                const prewarmed = new Map(current.prewarmed)
                prewarmed.delete(preflight.descriptor.principalFingerprint)
                return { ...current, prewarmed }
              })
            }
            yield* emit({
              event: "execution_cell.prewarm",
              properties: {
                principalFingerprint: preflight.descriptor.principalFingerprint,
                imageFingerprint: preflight.descriptor.imageFingerprint,
                ownerKey: preflight.descriptor.ownerKey,
                scopeKey: preflight.descriptor.scopeKey,
                policyClass: preflight.descriptor.resourcePolicy.policyClass,
                status: wasPrewarmed ? "hit" : "miss",
              },
            })
          }
          yield* emit({
            event: "execution_cell.lifecycle",
            properties: {
              principalFingerprint: preflight.descriptor.principalFingerprint,
              imageFingerprint: preflight.descriptor.imageFingerprint,
              ownerKey: preflight.descriptor.ownerKey,
              scopeKey: preflight.descriptor.scopeKey,
              policyClass: preflight.descriptor.resourcePolicy.policyClass,
              policyRevision:
                preflight.descriptor.resourcePolicy.policyRevision,
              memberCount: preflight.descriptor.memberPluginKeys.length,
              durationMs: completedAt - preflight.startedAt,
              status: acquireInput.prewarm
                ? "prewarmed"
                : preflight.existing
                  ? "reused"
                  : "ready",
            },
          })
          return lease
        }).pipe(Effect.ensuring(releaseReservations))
      }).pipe(Effect.tapError(() => acquiredLease?.release ?? Effect.void))
    }

    const recordFailure: ExecutionCellResourcePolicyApi["recordFailure"] = (
      failure,
    ) =>
      Effect.gen(function* () {
        const cell = (yield* input.manager.list).find(
          (candidate) =>
            candidate.descriptor.principalFingerprint ===
            failure.principalFingerprint,
        )
        const descriptor = cell?.descriptor ?? failure.descriptor
        if (!descriptor) return []
        const key = circuitKey(descriptor.imageFingerprint, descriptor.scopeKey)
        const now = yield* Clock.currentTimeMillis
        const metrics = yield* Ref.get(state)
        const recent = [
          ...(metrics.failures.get(key) ?? []).filter(
            (observedAt) =>
              now - observedAt <= input.config.circuitBreaker.failureWindowMs,
          ),
          now,
        ]
        const circuitOpened =
          failure.forceQuarantine === true ||
          recent.length >= input.config.circuitBreaker.failureThreshold
        yield* Ref.update(state, (current) => {
          const failures = new Map(current.failures)
          failures.set(key, recent)
          const lastFailureMessages = new Map(current.lastFailureMessages)
          lastFailureMessages.set(key, failure.reason.message)
          const prewarmed = new Map(current.prewarmed)
          prewarmed.delete(descriptor.principalFingerprint)
          const circuits = new Map(current.circuits)
          if (circuitOpened) {
            circuits.set(key, {
              imageFingerprint: descriptor.imageFingerprint,
              scopeKey: descriptor.scopeKey,
              failureKind: failure.failureKind,
              openedAt: now,
              openUntil: failure.forceQuarantine
                ? null
                : now + input.config.circuitBreaker.openDurationMs,
              autoReset: failure.forceQuarantine !== true,
            })
          }
          return {
            ...current,
            failures,
            lastFailureMessages,
            prewarmed,
            circuits,
          }
        })
        let affected: ReadonlyArray<string>
        if (cell && circuitOpened && failure.fallbackCandidates?.length) {
          const fallbackCandidates = failure.fallbackCandidates
          const fallbackPreflight = yield* Effect.forEach(
            fallbackCandidates,
            (candidate) =>
              validateCandidate(candidate).pipe(
                Effect.andThen(ensureCircuitClosed(candidate)),
              ),
            { discard: true },
          ).pipe(Effect.exit)
          if (Exit.isSuccess(fallbackPreflight)) {
            const fallbacks = yield* input.manager.demote({
              principalFingerprint: descriptor.principalFingerprint,
              fallbackCandidates,
              reason: failure.reason,
              quarantineImage: true,
            })
            affected = [
              descriptor.principalFingerprint,
              ...fallbacks.map(
                (fallback) => fallback.descriptor.principalFingerprint,
              ),
            ]
          } else {
            yield* Effect.forEach(
              fallbackCandidates,
              (candidate) => candidate.releaseCandidate.pipe(Effect.ignore),
              { concurrency: "unbounded", discard: true },
            )
            affected = yield* input.manager.quarantine({
              imageFingerprint: descriptor.imageFingerprint,
              scopeKey: descriptor.scopeKey,
              reason: failure.reason,
            })
          }
        } else if (failure.fallbackCandidates?.length) {
          yield* Effect.forEach(
            failure.fallbackCandidates,
            (candidate) => candidate.releaseCandidate.pipe(Effect.ignore),
            { concurrency: "unbounded", discard: true },
          )
          affected = circuitOpened
            ? yield* input.manager.quarantine({
                imageFingerprint: descriptor.imageFingerprint,
                scopeKey: descriptor.scopeKey,
                reason: failure.reason,
              })
            : (yield* input.manager.invalidateKey({
                  principalFingerprint: descriptor.principalFingerprint,
                  reason: failure.reason,
                }))
              ? [descriptor.principalFingerprint]
              : []
        } else if (circuitOpened) {
          affected = yield* input.manager.quarantine({
            imageFingerprint: descriptor.imageFingerprint,
            scopeKey: descriptor.scopeKey,
            reason: failure.reason,
          })
        } else {
          affected = (yield* input.manager.invalidateKey({
            principalFingerprint: descriptor.principalFingerprint,
            reason: failure.reason,
          }))
            ? [descriptor.principalFingerprint]
            : []
        }
        yield* emit({
          event: "execution_cell.lifecycle",
          properties: {
            principalFingerprint: descriptor.principalFingerprint,
            imageFingerprint: descriptor.imageFingerprint,
            ownerKey: descriptor.ownerKey,
            scopeKey: descriptor.scopeKey,
            policyClass: descriptor.resourcePolicy.policyClass,
            policyRevision: descriptor.resourcePolicy.policyRevision,
            memberCount: descriptor.memberPluginKeys.length,
            status: circuitOpened ? "circuit_open" : "invalidated",
            reason: failure.failureKind,
          },
        })
        return affected
      })

    const sampleCell = (cell: ManagedExecutionCell) =>
      Effect.gen(function* () {
        const [snapshot] = (yield* input.manager.snapshot).filter(
          (candidate) =>
            candidate.principalFingerprint ===
            cell.descriptor.principalFingerprint,
        )
        if (!snapshot) {
          return yield* Effect.fail(
            new Error(
              `Execution cell ${cell.descriptor.principalFingerprint} disappeared during sampling.`,
            ),
          )
        }
        const sample = yield* cell.sampleResources
        const sampledAt = yield* Clock.currentTimeMillis
        const previous = (yield* Ref.get(state)).observations.get(
          snapshot.principalFingerprint,
        )
        const observation: ExecutionCellResourceObservation = {
          principalFingerprint: snapshot.principalFingerprint,
          imageFingerprint: snapshot.imageFingerprint,
          ownerKey: snapshot.ownerKey,
          scopeKey: snapshot.scopeKey,
          policyClass: snapshot.resourcePolicy.policyClass,
          policyRevision: snapshot.resourcePolicy.policyRevision,
          memberPluginKeys: snapshot.memberPluginKeys,
          activeRequests: snapshot.activeRequests,
          activeStreams: snapshot.activeStreams,
          memberDemand: snapshot.memberDemand,
          memberHealth: snapshot.memberHealth,
          memberRequestCounts: snapshot.memberRequestCounts,
          memberErrorCounts: snapshot.memberErrorCounts,
          activatedAt: snapshot.activatedAt,
          lastActivityAt: snapshot.lastActivityAt,
          sampledAt,
          sample,
          peakRssBytes: Math.max(previous?.peakRssBytes ?? 0, sample.rssBytes),
          prewarmed: (yield* Ref.get(state)).prewarmed.has(
            snapshot.principalFingerprint,
          ),
        }
        yield* Ref.update(state, (current) => {
          const observations = new Map(current.observations)
          observations.set(snapshot.principalFingerprint, observation)
          return { ...current, observations }
        })
        yield* Effect.forEach(
          observation.memberPluginKeys,
          (pluginKey) => {
            const status = observation.memberHealth[pluginKey] ?? "unhealthy"
            const before = previous?.memberHealth[pluginKey] ?? "healthy"
            return status === before
              ? Effect.void
              : emit({
                  event: "execution_cell.member_health_changed",
                  properties: {
                    principalFingerprint: observation.principalFingerprint,
                    imageFingerprint: observation.imageFingerprint,
                    pluginKey,
                    requestCount:
                      observation.memberRequestCounts[pluginKey] ?? 0,
                    errorCount: observation.memberErrorCounts[pluginKey] ?? 0,
                    previousStatus: before,
                    status,
                  },
                })
          },
          { discard: true },
        )
        return observation
      })

    const summarizeEvery = (
      observations: ReadonlyArray<ExecutionCellResourceObservation>,
    ) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        if (now - (yield* Ref.get(lastSummaryAt)) < SUMMARY_INTERVAL_MS) return
        yield* Ref.set(lastSummaryAt, now)
        const samples = [
          ...new Map(
            observations.map(({ sample, principalFingerprint }) => [
              sample.processId ?? principalFingerprint,
              sample,
            ]),
          ).values(),
        ]
        const sum = (values: ReadonlyArray<number | null>) =>
          values.reduce((total: number, value) => total + (value ?? 0), 0)
        yield* emit({
          event: "execution_cell.resource_summary",
          properties: {
            cellCount: observations.length,
            warmCount: observations.filter(({ prewarmed }) => prewarmed).length,
            currentRssBytes: sum(samples.map(({ rssBytes }) => rssBytes)),
            peakRssBytes: Math.max(
              0,
              ...observations.map(({ peakRssBytes }) => peakRssBytes),
            ),
            cpuTimeMs: sum(samples.map(({ cpuTimeMs }) => cpuTimeMs)),
            eventLoopDelayMs: Math.max(
              0,
              ...samples.map(({ eventLoopDelayMs }) => eventLoopDelayMs ?? 0),
            ),
            processCount: sum(samples.map(({ processCount }) => processCount)),
            openHandleCount: sum(
              samples.map(({ openFileCount }) => openFileCount),
            ),
            activeRequests: sum(
              observations.map(({ activeRequests }) => activeRequests),
            ),
            activeStreams: sum(
              observations.map(({ activeStreams }) => activeStreams),
            ),
          },
        })
      })

    const sampleAndEnforce: ExecutionCellResourcePolicyApi["sampleAndEnforce"] =
      () =>
        Effect.gen(function* () {
          const cells = yield* input.manager.list
          const livePrincipals = new Set(
            cells.map((cell) => cell.descriptor.principalFingerprint),
          )
          yield* cleanPolicyState(livePrincipals)
          const observations = yield* Effect.forEach(
            cells,
            (cell) =>
              sampleCell(cell).pipe(
                Effect.catch((cause) =>
                  recordFailure({
                    principalFingerprint: cell.descriptor.principalFingerprint,
                    failureKind: "observation_failed",
                    reason:
                      cause instanceof Error
                        ? cause
                        : new Error(
                            "Execution-cell resource sampling failed.",
                            {
                              cause,
                            },
                          ),
                  }).pipe(Effect.as(null)),
                ),
              ),
            { concurrency: "unbounded" },
          ).pipe(
            Effect.map((entries) =>
              entries.filter(
                (entry): entry is ExecutionCellResourceObservation =>
                  entry !== null,
              ),
            ),
          )
          if (observations.length > 0) yield* summarizeEvery(observations)

          const sampledCells = yield* input.manager.list
          for (const observation of observations) {
            const ceilings = sampledCells.find(
              (cell) =>
                cell.descriptor.principalFingerprint ===
                observation.principalFingerprint,
            )?.descriptor.resourcePolicy.ceilings
            if (!ceilings) continue
            if (
              hardLimitExceeded(observation.sample.rssBytes, ceilings.rssBytes)
            ) {
              yield* recordFailure({
                principalFingerprint: observation.principalFingerprint,
                failureKind: "resource_excess",
                reason: policyError(
                  "resource_excess",
                  `${observation.sample.processTitle} (process ${String(observation.sample.processId)}) used ${gibibytes(observation.sample.rssBytes)} of memory, over its ${gibibytes(ceilings.rssBytes ?? 0)} ceiling, so it was ended; Outer starts a fresh one on its next call.`,
                ),
              })
            }
          }

          return observations
        })

    const invalidate: ExecutionCellResourcePolicyApi["invalidate"] = (
      request,
    ) =>
      Effect.gen(function* () {
        const removed = yield* input.manager.invalidate(request)
        if (removed.length > 0) {
          yield* Ref.update(state, (current) => ({
            ...current,
            observations: new Map(
              [...current.observations].filter(
                ([principal]) => !removed.includes(principal),
              ),
            ),
            prewarmed: new Map(
              [...current.prewarmed].filter(
                ([principal]) => !removed.includes(principal),
              ),
            ),
          }))
        }
        return removed
      })

    const api: ExecutionCellResourcePolicyApi = {
      retire: (request) =>
        Effect.gen(function* () {
          const retired = yield* input.manager.retire(request)
          const live = new Set(
            (yield* input.manager.list).map(
              (cell) => cell.descriptor.principalFingerprint,
            ),
          )
          yield* Ref.update(state, (current) => ({
            ...current,
            observations: new Map(
              [...current.observations].filter(([principal]) =>
                live.has(principal),
              ),
            ),
            prewarmed: new Map(
              [...current.prewarmed].filter(
                ([principal]) => !retired.includes(principal),
              ),
            ),
          }))
          return retired
        }),
      policyRevision,
      resolvePolicy,
      acquire: ({ candidate }) =>
        acquireCandidate({ candidate, prewarm: false }).pipe(
          Effect.flatMap((lease) => lease.release.pipe(Effect.as(lease.cell))),
        ),
      acquireLease: ({ candidate }) =>
        acquireCandidate({ candidate, prewarm: false }),
      prewarm: ({ candidate, demand }) =>
        acquireCandidate({ candidate, prewarm: true, demand }).pipe(
          Effect.flatMap((lease) => lease.release.pipe(Effect.as(lease.cell))),
        ),
      sampleAndEnforce,
      recordFailure,
      clearCircuit: (clearInput) =>
        Effect.gen(function* () {
          const key = circuitKey(
            clearInput.imageFingerprint,
            clearInput.scopeKey,
          )
          yield* Ref.update(state, (current) => {
            const circuits = new Map(current.circuits)
            circuits.delete(key)
            const failures = new Map(current.failures)
            failures.delete(key)
            const lastFailureMessages = new Map(current.lastFailureMessages)
            lastFailureMessages.delete(key)
            return { ...current, circuits, failures, lastFailureMessages }
          })
          yield* input.manager.clearQuarantine(clearInput)
        }),
      invalidate,
      invalidateStalePolicy: invalidate({
        predicate: (descriptor) =>
          descriptor.resourcePolicy.policyRevision !== policyRevision,
        reason: new Error(
          `Execution-cell resource policy advanced to ${policyRevision}.`,
        ),
      }),
      snapshot: Effect.gen(function* () {
        const current = yield* Ref.get(state)
        return {
          policyRevision,
          observations: [...current.observations.values()].sort((left, right) =>
            compareCanonicalText(
              left.principalFingerprint,
              right.principalFingerprint,
            ),
          ),
          circuits: [...current.circuits.values()].sort((left, right) =>
            compareCanonicalText(
              circuitKey(left.imageFingerprint, left.scopeKey),
              circuitKey(right.imageFingerprint, right.scopeKey),
            ),
          ),
          prewarmedPrincipals: [...current.prewarmed.keys()].sort(),
          inFlightActivations: current.activationReservations.size,
        }
      }),
      shutdown: Scope.close(policyScope, Exit.void).pipe(Effect.ignore),
    }

    if (input.startSampler) {
      yield* Effect.forkIn(
        Effect.gen(function* () {
          while (true) {
            yield* Effect.sleep(input.config.samplingIntervalMs)
            yield* api.sampleAndEnforce().pipe(
              Effect.catch(() => Effect.void),
              survivingARound(
                "execution_cell_sampler_died",
                "An execution-cell sampling round died; the next round runs after its interval.",
              ),
            )
          }
        }),
        policyScope,
      )
    }
    return api
  })
}

function executionCellResourcePolicyLayer(options?: {
  readonly config?: unknown
  readonly startSampler?: boolean
}) {
  return Layer.effect(
    ExecutionCellResourcePolicy,
    Effect.gen(function* () {
      const manager = yield* ExecutionCellManager
      const config = yield* Schema.decodeUnknownEffect(
        ExecutionCellResourceGovernanceConfigSchema,
        { onExcessProperty: "error" },
      )(
        options?.config ?? DEFAULT_EXECUTION_CELL_RESOURCE_GOVERNANCE_CONFIG,
      ).pipe(
        Effect.mapError((cause) =>
          policyError(
            "invalid_config",
            "Execution-cell resource-governance configuration is malformed.",
            cause,
          ),
        ),
      )
      return yield* Effect.acquireRelease(
        makeExecutionCellResourcePolicy({
          manager,
          config,
          startSampler: options?.startSampler !== false,
        }),
        (policy) => policy.shutdown,
      )
    }),
  )
}

export function executionCellResourceGovernanceLayer(options?: {
  readonly config?: unknown
  readonly startSampler?: boolean
}) {
  return executionCellResourcePolicyLayer(options).pipe(
    Layer.provideMerge(executionCellManagerLayer),
    Layer.orDie,
  )
}
