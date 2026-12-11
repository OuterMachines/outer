import { RuntimePackGrantSchema } from "@outer/gate"
import type { ExecutionEvidenceCustody } from "@outer/gate/contracts/execution-host"
import {
  EXECUTION_CELL_RESOURCE_POLICY_SCHEMA_VERSION,
  type RuntimeExecutablePluginCellResourcePolicy,
} from "@outer/services/runtime-executable"
import {
  Clock,
  Data,
  Deferred,
  Duration,
  Effect,
  Context as EffectContext,
  Exit,
  Layer,
  Option,
  Queue,
  Ref,
  Scope,
  Schema,
} from "effect"
import { executionCellOwnerKey } from "#outer/execution-cells/scope-identity"
import { survivingARound } from "#outer/effect/surviving-round"

const CELL_BUSY_RECHECK_MILLIS = 250
const NO_SWEEP_DUE = Number.POSITIVE_INFINITY
const RuntimePackCellBindingsSchema = Schema.Array(
  Schema.Struct({
    selectedComputerId: RuntimePackGrantSchema.fields.selectedComputerId,
    resolutionSetFingerprint:
      RuntimePackGrantSchema.fields.resolutionSetFingerprint,
  }),
)

export type ExecutionCellDescriptor = {
  readonly principalFingerprint: string
  readonly replacementGroupFingerprint: string
  readonly imageFingerprint: string
  readonly memberPluginKeys: ReadonlyArray<string>
  readonly scopeKey: string
  readonly ownerKey: string
  readonly executionHostOfferId?: string
  readonly runtimePackBindings?: ReadonlyArray<{
    readonly selectedComputerId: string
    readonly resolutionSetFingerprint: string
  }>
  readonly executionIdentity: {
    readonly providerFingerprint: string
    readonly locusFingerprint: string
    readonly profileFingerprint: string
    readonly workspaceLeaseFingerprint: string | null
    readonly custody: ExecutionEvidenceCustody
    readonly offerGeneration: number | null
  }
  readonly resourcePolicy: RuntimeExecutablePluginCellResourcePolicy
}

export type ExecutionCellObservation = {
  readonly activeRequests: number
  readonly activeStreams: number
  readonly memberDemand: Readonly<Record<string, number>>
  readonly memberHealth: Readonly<Record<string, "healthy" | "unhealthy">>
  readonly memberRequestCounts: Readonly<Record<string, number>>
  readonly memberErrorCounts: Readonly<Record<string, number>>
}

export type ExecutionCellResourceSample = {
  readonly processId: number | null
  readonly processTitle: string
  readonly rssBytes: number
  readonly cpuTimeMs: number
  readonly eventLoopDelayMs: number | null
  readonly processCount: number | null
  readonly openFileCount: number | null
}

export type ExecutionCellResource = {
  readonly value: unknown
  readonly observe: Effect.Effect<ExecutionCellObservation, Error>
  readonly sampleResources: Effect.Effect<ExecutionCellResourceSample, Error>
  readonly shutdown: (reason: Error) => Effect.Effect<void>
}

export type ManagedExecutionCell = ExecutionCellResource & {
  readonly descriptor: ExecutionCellDescriptor
  readonly activatedAt: number
  readonly lastActivityAt: Ref.Ref<number>
}

export type ExecutionCellLease = {
  readonly cell: ManagedExecutionCell
  readonly release: Effect.Effect<void>
}

export type ExecutionCellSnapshot = {
  readonly principalFingerprint: string
  readonly replacementGroupFingerprint: string
  readonly imageFingerprint: string
  readonly memberPluginKeys: ReadonlyArray<string>
  readonly scopeKey: string
  readonly ownerKey: string
  readonly executionHostOfferId?: string
  readonly executionIdentity: ExecutionCellDescriptor["executionIdentity"]
  readonly resourcePolicy: RuntimeExecutablePluginCellResourcePolicy
  readonly activatedAt: number
  readonly lastActivityAt: number
  readonly activeRequests: number
  readonly activeStreams: number
  readonly memberDemand: Readonly<Record<string, number>>
  readonly memberHealth: Readonly<Record<string, "healthy" | "unhealthy">>
  readonly memberRequestCounts: Readonly<Record<string, number>>
  readonly memberErrorCounts: Readonly<Record<string, number>>
}

export type ExecutionCellCandidate = {
  readonly descriptor: ExecutionCellDescriptor
  readonly start: Effect.Effect<ExecutionCellResource, Error>
  readonly releaseCandidate: Effect.Effect<void>
}

export type ExecutionCellQuarantine = {
  readonly imageFingerprint: string
  readonly scopeKey: string | null
  readonly reason: string
  readonly quarantinedAt: number
}

type StartingExecutionCell = {
  readonly descriptor: ExecutionCellDescriptor
  readonly deferred: Deferred.Deferred<ManagedExecutionCell, Error>
  readonly leaseClaimants: number
  readonly cancellation: Deferred.Deferred<never, Error>
}

export type ExecutionCellRetirement = {
  readonly predicate: (descriptor: ExecutionCellDescriptor) => boolean
  readonly mode: "drain" | "reap"
  readonly reason: Error
}

type ExecutionCellRetirementState = {
  readonly mode: ExecutionCellRetirement["mode"]
  readonly reason: Error
}

type ExecutionCellManagerState = {
  readonly cells: Map<string, ManagedExecutionCell>
  readonly starting: Map<string, StartingExecutionCell>
  readonly leaseCounts: Map<string, number>
  readonly retirements: Map<string, ExecutionCellRetirementState>
  readonly retirementRules: ReadonlyArray<ExecutionCellRetirement>
  readonly quarantines: ReadonlyArray<ExecutionCellQuarantine>
  readonly closing: boolean
}

type AcquireState =
  | {
      readonly kind: "existing"
      readonly cell: ManagedExecutionCell
      readonly stale: ReadonlyArray<ManagedExecutionCell>
    }
  | {
      readonly kind: "starting"
      readonly deferred: Deferred.Deferred<ManagedExecutionCell, Error>
      readonly stale: ReadonlyArray<ManagedExecutionCell>
    }
  | {
      readonly kind: "revision_starting"
      readonly deferred: Deferred.Deferred<ManagedExecutionCell, Error>
      readonly stale: ReadonlyArray<ManagedExecutionCell>
    }
  | {
      readonly kind: "created"
      readonly deferred: Deferred.Deferred<ManagedExecutionCell, Error>
      readonly stale: ReadonlyArray<ManagedExecutionCell>
    }
  | {
      readonly kind: "refused"
      readonly reason: Error
      readonly stale: ReadonlyArray<ManagedExecutionCell>
    }

type ActivationAcceptance =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly reason: Error }

export class ExecutionCellManagerError extends Data.TaggedError(
  "ExecutionCellManagerError",
)<{
  readonly code:
    | "closed"
    | "quarantined"
    | "activation_failed"
    | "invalid_descriptor"
  readonly message: string
  readonly cause?: unknown
}> {}

export type ExecutionCellManagerApi = {
  readonly retire: (
    input: ExecutionCellRetirement,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly acquire: (
    input: ExecutionCellCandidate,
  ) => Effect.Effect<ManagedExecutionCell, Error>
  readonly acquireLease: (
    input: ExecutionCellCandidate,
  ) => Effect.Effect<ExecutionCellLease, Error>
  readonly acquireExistingLease: (
    principalFingerprint: string,
  ) => Effect.Effect<ExecutionCellLease | null>
  readonly list: Effect.Effect<ReadonlyArray<ManagedExecutionCell>>
  readonly touch: (principalFingerprint: string) => Effect.Effect<boolean>
  readonly invalidateKey: (input: {
    readonly principalFingerprint: string
    readonly reason: Error
  }) => Effect.Effect<boolean>
  readonly invalidateIdleKey: (input: {
    readonly principalFingerprint: string
    readonly reason: Error
  }) => Effect.Effect<boolean>
  readonly invalidate: (input: {
    readonly predicate: (descriptor: ExecutionCellDescriptor) => boolean
    readonly reason: Error
    readonly preserveLeases?: boolean
  }) => Effect.Effect<ReadonlyArray<string>>
  readonly quarantine: (input: {
    readonly imageFingerprint: string
    readonly scopeKey?: string
    readonly reason: Error
  }) => Effect.Effect<ReadonlyArray<string>>
  readonly clearQuarantine: (input: {
    readonly imageFingerprint: string
    readonly scopeKey?: string
  }) => Effect.Effect<void>
  readonly demote: (input: {
    readonly principalFingerprint: string
    readonly fallbackCandidates: ReadonlyArray<ExecutionCellCandidate>
    readonly reason: Error
    readonly quarantineImage?: boolean
  }) => Effect.Effect<ReadonlyArray<ManagedExecutionCell>, Error>
  readonly quarantines: Effect.Effect<ReadonlyArray<ExecutionCellQuarantine>>
  readonly snapshot: Effect.Effect<ReadonlyArray<ExecutionCellSnapshot>, Error>
  readonly shutdown: Effect.Effect<void>
}

export class ExecutionCellManager extends EffectContext.Service<
  ExecutionCellManager,
  ExecutionCellManagerApi
>()("@outer/distro/ExecutionCellManager") {}

function managerError(
  code: ExecutionCellManagerError["code"],
  message: string,
  cause?: unknown,
) {
  return new ExecutionCellManagerError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function validDescriptor(descriptor: ExecutionCellDescriptor) {
  const idlePolicy = descriptor.resourcePolicy.idlePolicy
  const stableOwnerKey = executionCellOwnerKey(descriptor.scopeKey)
  return (
    descriptor.principalFingerprint.trim() &&
    descriptor.replacementGroupFingerprint.trim() &&
    descriptor.imageFingerprint.trim() &&
    descriptor.scopeKey.trim() &&
    descriptor.ownerKey.trim() &&
    stableOwnerKey === descriptor.ownerKey &&
    descriptor.memberPluginKeys.length > 0 &&
    descriptor.memberPluginKeys.every((member) => member.trim()) &&
    Schema.is(RuntimePackCellBindingsSchema)(
      descriptor.runtimePackBindings ?? [],
    ) &&
    descriptor.executionIdentity.providerFingerprint.trim() &&
    descriptor.executionIdentity.locusFingerprint.trim() &&
    descriptor.executionIdentity.profileFingerprint.trim() &&
    (descriptor.executionIdentity.workspaceLeaseFingerprint === null ||
      descriptor.executionIdentity.workspaceLeaseFingerprint.trim()) &&
    (descriptor.executionIdentity.offerGeneration === null ||
      descriptor.executionIdentity.offerGeneration > 0) &&
    descriptor.resourcePolicy.schemaVersion ===
      EXECUTION_CELL_RESOURCE_POLICY_SCHEMA_VERSION &&
    /^sha256:[a-f0-9]{64}$/u.test(descriptor.resourcePolicy.policyRevision) &&
    (idlePolicy.kind === "lifecycle_bound" ||
      (Number.isInteger(idlePolicy.timeoutMs) && idlePolicy.timeoutMs > 0))
  )
}

function sameExecutionIdentity(
  left: ExecutionCellDescriptor,
  right: ExecutionCellDescriptor,
) {
  return (
    left.principalFingerprint === right.principalFingerprint &&
    left.imageFingerprint === right.imageFingerprint &&
    left.scopeKey === right.scopeKey &&
    left.ownerKey === right.ownerKey &&
    left.executionHostOfferId === right.executionHostOfferId &&
    JSON.stringify(left.runtimePackBindings ?? []) ===
      JSON.stringify(right.runtimePackBindings ?? []) &&
    JSON.stringify(left.executionIdentity) ===
      JSON.stringify(right.executionIdentity)
  )
}

function quarantineMatches(
  quarantine: ExecutionCellQuarantine,
  descriptor: ExecutionCellDescriptor,
) {
  return (
    quarantine.imageFingerprint === descriptor.imageFingerprint &&
    (quarantine.scopeKey === null ||
      quarantine.scopeKey === descriptor.scopeKey)
  )
}

function stopCells(cells: ReadonlyArray<ManagedExecutionCell>, reason: Error) {
  return Effect.forEach(
    cells,
    (cell) =>
      Effect.gen(function* () {
        if (
          process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1" ||
          process.env.OUTER_DEBUG_CLONE_PROVIDER === "1"
        ) {
          process.stderr.write(
            `[execution-cell-manager] shutdown:${cell.descriptor.memberPluginKeys.join(",")}:start:${reason.message}\n`,
          )
        }
        yield* cell.shutdown(reason).pipe(Effect.catch(() => Effect.void))
        if (
          process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1" ||
          process.env.OUTER_DEBUG_CLONE_PROVIDER === "1"
        ) {
          process.stderr.write(
            `[execution-cell-manager] shutdown:${cell.descriptor.memberPluginKeys.join(",")}:finish\n`,
          )
        }
      }),
    { concurrency: "unbounded", discard: true },
  )
}

function releaseCandidates(candidates: ReadonlyArray<ExecutionCellCandidate>) {
  return Effect.forEach(
    candidates,
    (candidate) => candidate.releaseCandidate.pipe(Effect.ignore),
    { concurrency: "unbounded", discard: true },
  )
}

function validDemotion(
  source: ManagedExecutionCell,
  candidates: ReadonlyArray<ExecutionCellCandidate>,
) {
  if (
    candidates.length !== source.descriptor.memberPluginKeys.length ||
    candidates.some(
      (candidate) =>
        candidate.descriptor.scopeKey !== source.descriptor.scopeKey ||
        candidate.descriptor.memberPluginKeys.length !== 1,
    )
  ) {
    return false
  }
  const sourceMembers = [...source.descriptor.memberPluginKeys].sort()
  const fallbackMembers = candidates
    .map((candidate) => candidate.descriptor.memberPluginKeys[0]!)
    .sort()
  return (
    new Set(fallbackMembers).size === fallbackMembers.length &&
    sourceMembers.every((member, index) => member === fallbackMembers[index])
  )
}

function makeExecutionCellManager() {
  return Effect.gen(function* () {
    const managerScope = yield* Scope.make()
    const activityClock = yield* Ref.make(0)
    const state = yield* Ref.make<ExecutionCellManagerState>({
      cells: new Map(),
      starting: new Map(),
      leaseCounts: new Map(),
      retirements: new Map(),
      retirementRules: [],
      quarantines: [],
      closing: false,
    })
    const sweepWakes = yield* Queue.sliding<void>(1)
    const wakeSweep = Queue.offer(sweepWakes, undefined).pipe(Effect.asVoid)

    const nextActivityAt = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      return yield* Ref.modify(activityClock, (previous) => {
        const next = Math.max(now, previous + 1)
        return [next, next] as const
      })
    })

    const stopDrained = (principalFingerprint: string) =>
      Effect.gen(function* () {
        const before = yield* Ref.get(state)
        const retirement = before.retirements.get(principalFingerprint)
        const cell = before.cells.get(principalFingerprint)
        if (
          !cell ||
          retirement?.mode !== "drain" ||
          (before.leaseCounts.get(principalFingerprint) ?? 0) > 0
        )
          return
        const observation = yield* cell.observe.pipe(Effect.option)
        if (
          observation._tag === "Some" &&
          (observation.value.activeRequests > 0 ||
            observation.value.activeStreams > 0)
        )
          return
        const removed = yield* Ref.modify(state, (current) => {
          if (
            current.cells.get(principalFingerprint) !== cell ||
            (current.leaseCounts.get(principalFingerprint) ?? 0) > 0
          )
            return [false, current] as const
          const cells = new Map(current.cells)
          cells.delete(principalFingerprint)
          const leaseCounts = new Map(current.leaseCounts)
          leaseCounts.delete(principalFingerprint)
          return [true, { ...current, cells, leaseCounts }] as const
        })
        if (removed) yield* stopCells([cell], retirement.reason)
      })

    const retire: ExecutionCellManagerApi["retire"] = (input) =>
      Effect.gen(function* () {
        const selected = yield* Ref.modify(state, (current) => {
          const cells = new Map(current.cells)
          const leaseCounts = new Map(current.leaseCounts)
          const retirements = new Map(current.retirements)
          const matchedCells = [...cells.values()].filter((cell) =>
            input.predicate(cell.descriptor),
          )
          const matchedStarting = [...current.starting.values()].filter(
            (starting) => input.predicate(starting.descriptor),
          )
          const principals = [
            ...new Set([
              ...matchedCells.map(
                (cell) => cell.descriptor.principalFingerprint,
              ),
              ...matchedStarting.map(
                (starting) => starting.descriptor.principalFingerprint,
              ),
            ]),
          ]
          for (const principal of principals) {
            const previous = retirements.get(principal)
            retirements.set(
              principal,
              previous?.mode === "reap"
                ? previous
                : { mode: input.mode, reason: input.reason },
            )
            if (input.mode === "reap") {
              cells.delete(principal)
              leaseCounts.delete(principal)
            }
          }
          return [
            { cells: matchedCells, starting: matchedStarting, principals },
            {
              ...current,
              cells,
              leaseCounts,
              retirements,
              retirementRules: [...current.retirementRules, input],
            },
          ] as const
        })
        if (input.mode === "reap") {
          yield* Effect.forEach(
            selected.starting,
            (starting) => Deferred.fail(starting.cancellation, input.reason),
            { discard: true },
          )
          yield* stopCells(selected.cells, input.reason)
        } else {
          yield* Effect.forEach(selected.principals, stopDrained, {
            discard: true,
          })
          yield* wakeSweep
        }
        return selected.principals
      })

    const invalidate = (input: {
      readonly predicate: (descriptor: ExecutionCellDescriptor) => boolean
      readonly reason: Error
      readonly preserveLeases?: boolean
    }) =>
      Effect.gen(function* () {
        const removed = yield* Ref.modify(state, (current) => {
          const cells = new Map(current.cells)
          const leaseCounts = new Map(current.leaseCounts)
          const selected = [...cells.values()].filter(
            (cell) =>
              input.predicate(cell.descriptor) &&
              (!input.preserveLeases ||
                (current.leaseCounts.get(
                  cell.descriptor.principalFingerprint,
                ) ?? 0) === 0),
          )
          for (const cell of selected) {
            cells.delete(cell.descriptor.principalFingerprint)
            leaseCounts.delete(cell.descriptor.principalFingerprint)
          }
          return [selected, { ...current, cells, leaseCounts }] as const
        })
        yield* stopCells(removed, input.reason)
        return removed.map((cell) => cell.descriptor.principalFingerprint)
      })

    const invalidateKey: ExecutionCellManagerApi["invalidateKey"] = (input) =>
      invalidate({
        predicate: (descriptor) =>
          descriptor.principalFingerprint === input.principalFingerprint,
        reason: input.reason,
      }).pipe(Effect.map((removed) => removed.length > 0))

    const invalidateIdleCell = (input: {
      readonly principalFingerprint: string
      readonly reason: Error
      readonly expectedCell?: ManagedExecutionCell
    }) =>
      Effect.gen(function* () {
        const removed = yield* Ref.modify(state, (current) => {
          if ((current.leaseCounts.get(input.principalFingerprint) ?? 0) > 0) {
            return [null, current] as const
          }
          const cell = current.cells.get(input.principalFingerprint)
          if (!cell) return [null, current] as const
          if (input.expectedCell !== undefined && cell !== input.expectedCell) {
            return [null, current] as const
          }
          const cells = new Map(current.cells)
          cells.delete(input.principalFingerprint)
          return [cell, { ...current, cells }] as const
        })
        if (!removed) return false
        yield* stopCells([removed], input.reason)
        return true
      })

    const invalidateIdleKey: ExecutionCellManagerApi["invalidateIdleKey"] = (
      input,
    ) => invalidateIdleCell(input)

    const shutdownCells = Effect.gen(function* () {
      const closing = yield* Ref.modify(state, (current) => [
        {
          cells: [...current.cells.values()],
          starting: [...current.starting.values()],
        },
        {
          ...current,
          cells: new Map(),
          starting: new Map(),
          leaseCounts: new Map(),
          closing: true,
        },
      ])
      const reason = managerError(
        "closed",
        "Execution-cell manager closed before the requested cell was available.",
      )
      yield* stopCells(closing.cells, reason)
      yield* Effect.forEach(
        closing.starting,
        (starting) =>
          Deferred.fail(starting.cancellation, reason).pipe(
            Effect.ignore,
            Effect.andThen(
              Deferred.fail(starting.deferred, reason).pipe(Effect.ignore),
            ),
          ),
        { concurrency: "unbounded", discard: true },
      )
    })

    const shutdown = shutdownCells.pipe(
      Effect.ensuring(
        Scope.close(managerScope, Exit.void).pipe(
          Effect.catch(() => Effect.void),
        ),
      ),
    )

    const acquireManaged = (
      input: ExecutionCellCandidate,
      claimLease: boolean,
    ): Effect.Effect<ExecutionCellLease, Error> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (!validDescriptor(input.descriptor)) {
            yield* input.releaseCandidate.pipe(Effect.ignore)
            return yield* Effect.fail(
              managerError(
                "invalid_descriptor",
                "Execution-cell activation requires one complete exact descriptor.",
              ),
            )
          }
          const deferred = yield* Deferred.make<ManagedExecutionCell, Error>()
          const cancellation = yield* Deferred.make<never, Error>()
          const acquisition = yield* Ref.modify(
            state,
            (current): readonly [AcquireState, ExecutionCellManagerState] => {
              const stale = [...current.cells.values()].filter(
                (cell) =>
                  cell.descriptor.replacementGroupFingerprint ===
                    input.descriptor.replacementGroupFingerprint &&
                  !sameExecutionIdentity(cell.descriptor, input.descriptor) &&
                  (current.leaseCounts.get(
                    cell.descriptor.principalFingerprint,
                  ) ?? 0) === 0,
              )
              const cells = new Map(current.cells)
              const leaseCounts = new Map(current.leaseCounts)
              for (const cell of stale) {
                cells.delete(cell.descriptor.principalFingerprint)
                leaseCounts.delete(cell.descriptor.principalFingerprint)
              }
              if (current.closing) {
                return [
                  {
                    kind: "refused",
                    reason: managerError(
                      "closed",
                      "Execution-cell manager is closed.",
                    ),
                    stale,
                  },
                  { ...current, cells, leaseCounts },
                ] as const
              }
              const quarantine = current.quarantines.find((entry) =>
                quarantineMatches(entry, input.descriptor),
              )
              if (quarantine) {
                return [
                  {
                    kind: "refused",
                    reason: managerError(
                      "quarantined",
                      `Execution image ${input.descriptor.imageFingerprint} is quarantined${quarantine.scopeKey ? ` for ${quarantine.scopeKey}` : ""}: ${quarantine.reason}`,
                    ),
                    stale,
                  },
                  { ...current, cells, leaseCounts },
                ] as const
              }
              const retirement =
                current.retirements.get(
                  input.descriptor.principalFingerprint,
                ) ??
                current.retirementRules.find((rule) =>
                  rule.predicate(input.descriptor),
                )
              if (retirement) {
                return [
                  { kind: "refused", reason: retirement.reason, stale },
                  { ...current, cells, leaseCounts },
                ] as const
              }
              const existing = cells.get(input.descriptor.principalFingerprint)
              if (existing) {
                if (
                  !sameExecutionIdentity(existing.descriptor, input.descriptor)
                ) {
                  return [
                    {
                      kind: "refused",
                      reason: managerError(
                        "invalid_descriptor",
                        "An active execution-cell principal cannot change its execution identity.",
                      ),
                      stale,
                    },
                    { ...current, cells, leaseCounts },
                  ] as const
                }
                if (claimLease) {
                  leaseCounts.set(
                    input.descriptor.principalFingerprint,
                    (leaseCounts.get(input.descriptor.principalFingerprint) ??
                      0) + 1,
                  )
                }
                return [
                  { kind: "existing", cell: existing, stale },
                  { ...current, cells, leaseCounts },
                ] as const
              }
              const starting = current.starting.get(
                input.descriptor.replacementGroupFingerprint,
              )
              if (starting) {
                const sameIdentity = sameExecutionIdentity(
                  starting.descriptor,
                  input.descriptor,
                )
                const nextStarting = new Map(current.starting)
                if (sameIdentity && claimLease) {
                  nextStarting.set(
                    input.descriptor.replacementGroupFingerprint,
                    {
                      ...starting,
                      leaseClaimants: starting.leaseClaimants + 1,
                    },
                  )
                }
                return [
                  {
                    kind: sameIdentity ? "starting" : "revision_starting",
                    deferred: starting.deferred,
                    stale,
                  },
                  { ...current, cells, leaseCounts, starting: nextStarting },
                ] as const
              }
              const nextStarting = new Map(current.starting)
              nextStarting.set(input.descriptor.replacementGroupFingerprint, {
                descriptor: input.descriptor,
                deferred,
                leaseClaimants: claimLease ? 1 : 0,
                cancellation,
              })
              return [
                { kind: "created", deferred, stale },
                { ...current, cells, leaseCounts, starting: nextStarting },
              ] as const
            },
          )
          yield* stopCells(
            acquisition.stale,
            new Error(
              `Execution cell ${input.descriptor.replacementGroupFingerprint} was replaced by a new exact revision.`,
            ),
          )
          if (acquisition.kind === "existing") {
            yield* input.releaseCandidate.pipe(Effect.ignore)
            yield* api.touch(input.descriptor.principalFingerprint)
            return yield* makeLease(acquisition.cell, claimLease)
          }
          if (acquisition.kind === "starting") {
            const releaseStartingClaim = claimLease
              ? Effect.gen(function* () {
                  const decrementedStarting = yield* Ref.modify(
                    state,
                    (current) => {
                      const entry = current.starting.get(
                        input.descriptor.replacementGroupFingerprint,
                      )
                      if (entry?.deferred !== acquisition.deferred) {
                        return [false, current] as const
                      }
                      const nextStarting = new Map(current.starting)
                      nextStarting.set(
                        input.descriptor.replacementGroupFingerprint,
                        {
                          ...entry,
                          leaseClaimants: Math.max(0, entry.leaseClaimants - 1),
                        },
                      )
                      return [
                        true,
                        { ...current, starting: nextStarting },
                      ] as const
                    },
                  )
                  if (decrementedStarting) return
                  const settled = yield* Deferred.poll(acquisition.deferred)
                  if (Option.isNone(settled)) return
                  const settledExit = yield* Effect.exit(settled.value)
                  if (Exit.isFailure(settledExit)) return
                  const activatedCell = settledExit.value
                  const releasedActive = yield* Ref.modify(state, (current) => {
                    if (
                      current.cells.get(
                        input.descriptor.principalFingerprint,
                      ) !== activatedCell
                    ) {
                      return [false, current] as const
                    }
                    const leaseCounts = new Map(current.leaseCounts)
                    const next = Math.max(
                      0,
                      (leaseCounts.get(input.descriptor.principalFingerprint) ??
                        0) - 1,
                    )
                    if (next === 0) {
                      leaseCounts.delete(input.descriptor.principalFingerprint)
                    } else {
                      leaseCounts.set(
                        input.descriptor.principalFingerprint,
                        next,
                      )
                    }
                    return [true, { ...current, leaseCounts }] as const
                  })
                  if (releasedActive) {
                    yield* stopDrained(input.descriptor.principalFingerprint)
                    yield* wakeSweep
                  }
                })
              : Effect.void
            const cell = yield* restore(
              Deferred.await(acquisition.deferred),
            ).pipe(
              Effect.onInterrupt(() => releaseStartingClaim),
              Effect.ensuring(input.releaseCandidate.pipe(Effect.ignore)),
            )
            yield* api.touch(input.descriptor.principalFingerprint)
            return yield* makeLease(cell, claimLease)
          }
          if (acquisition.kind === "revision_starting") {
            yield* restore(
              Deferred.await(acquisition.deferred).pipe(Effect.exit),
            ).pipe(
              Effect.onInterrupt(() =>
                input.releaseCandidate.pipe(Effect.ignore),
              ),
            )
            return yield* acquireManaged(input, claimLease)
          }
          if (acquisition.kind === "refused") {
            yield* input.releaseCandidate.pipe(Effect.ignore)
            return yield* Effect.fail(acquisition.reason)
          }

          const started = yield* restore(
            Effect.raceFirst(input.start, Deferred.await(cancellation)),
          ).pipe(Effect.exit)
          if (started._tag === "Failure") {
            yield* Ref.update(state, (current) => {
              const starting = new Map(current.starting)
              if (
                starting.get(input.descriptor.replacementGroupFingerprint)
                  ?.deferred === acquisition.deferred
              ) {
                starting.delete(input.descriptor.replacementGroupFingerprint)
              }
              return { ...current, starting }
            })
            yield* Deferred.failCause(acquisition.deferred, started.cause)
            yield* input.releaseCandidate.pipe(Effect.ignore)
            return yield* Effect.failCause(started.cause)
          }
          const now = yield* nextActivityAt
          const lastActivityAt = yield* Ref.make(now)
          const cell: ManagedExecutionCell = {
            ...started.value,
            descriptor: input.descriptor,
            activatedAt: now,
            lastActivityAt,
          }
          const acceptance = yield* Ref.modify(
            state,
            (
              current,
            ): readonly [ActivationAcceptance, ExecutionCellManagerState] => {
              const starting = new Map(current.starting)
              const leaseCounts = new Map(current.leaseCounts)
              const acceptedStarting = starting.get(
                input.descriptor.replacementGroupFingerprint,
              )
              if (
                starting.get(input.descriptor.replacementGroupFingerprint)
                  ?.deferred === acquisition.deferred
              ) {
                starting.delete(input.descriptor.replacementGroupFingerprint)
              }
              if (current.closing) {
                return [
                  {
                    accepted: false,
                    reason: managerError(
                      "closed",
                      "Execution-cell manager closed during activation.",
                    ),
                  },
                  { ...current, starting },
                ] as const
              }
              const quarantine = current.quarantines.find((entry) =>
                quarantineMatches(entry, input.descriptor),
              )
              if (quarantine) {
                return [
                  {
                    accepted: false,
                    reason: managerError(
                      "quarantined",
                      `Execution image ${input.descriptor.imageFingerprint} was quarantined during activation: ${quarantine.reason}`,
                    ),
                  },
                  { ...current, starting },
                ] as const
              }
              const retirement =
                current.retirements.get(
                  input.descriptor.principalFingerprint,
                ) ??
                current.retirementRules.find((rule) =>
                  rule.predicate(input.descriptor),
                )
              if (
                retirement?.mode === "reap" ||
                (retirement?.mode === "drain" &&
                  (acceptedStarting?.leaseClaimants ?? 0) === 0)
              ) {
                return [
                  { accepted: false, reason: retirement.reason },
                  { ...current, starting },
                ] as const
              }
              const cells = new Map(current.cells)
              cells.set(input.descriptor.principalFingerprint, cell)
              if ((acceptedStarting?.leaseClaimants ?? 0) > 0) {
                leaseCounts.set(
                  input.descriptor.principalFingerprint,
                  acceptedStarting!.leaseClaimants,
                )
              }
              return [
                { accepted: true },
                { ...current, cells, starting, leaseCounts },
              ] as const
            },
          )
          if (!acceptance.accepted) {
            yield* cell.shutdown(acceptance.reason).pipe(Effect.ignore)
            yield* input.releaseCandidate.pipe(Effect.ignore)
            yield* Deferred.fail(acquisition.deferred, acceptance.reason).pipe(
              Effect.ignore,
            )
            return yield* Effect.fail(acceptance.reason)
          }
          yield* Deferred.succeed(acquisition.deferred, cell).pipe(
            Effect.ignore,
          )
          yield* wakeSweep
          return yield* makeLease(cell, claimLease)
        }),
      )

    const makeLease = (
      cell: ManagedExecutionCell,
      claimed: boolean,
    ): Effect.Effect<ExecutionCellLease> =>
      Effect.gen(function* () {
        const released = yield* Ref.make(false)
        return {
          cell,
          release: claimed
            ? Ref.modify(
                released,
                (alreadyReleased) => [!alreadyReleased, true] as const,
              ).pipe(
                Effect.flatMap((shouldRelease) =>
                  shouldRelease
                    ? Ref.modify(state, (current) => {
                        if (
                          current.cells.get(
                            cell.descriptor.principalFingerprint,
                          ) !== cell
                        ) {
                          return [false, current] as const
                        }
                        const leaseCounts = new Map(current.leaseCounts)
                        const next = Math.max(
                          0,
                          (leaseCounts.get(
                            cell.descriptor.principalFingerprint,
                          ) ?? 0) - 1,
                        )
                        if (next === 0) {
                          leaseCounts.delete(
                            cell.descriptor.principalFingerprint,
                          )
                        } else {
                          leaseCounts.set(
                            cell.descriptor.principalFingerprint,
                            next,
                          )
                        }
                        return [true, { ...current, leaseCounts }] as const
                      }).pipe(
                        Effect.flatMap((releasedActive) =>
                          releasedActive
                            ? stopDrained(
                                cell.descriptor.principalFingerprint,
                              ).pipe(Effect.andThen(wakeSweep))
                            : Effect.void,
                        ),
                      )
                    : Effect.void,
                ),
              )
            : Effect.void,
        }
      })

    const acquireExistingLease: ExecutionCellManagerApi["acquireExistingLease"] =
      (principalFingerprint) =>
        Effect.gen(function* () {
          const cell = yield* Ref.modify(state, (current) => {
            if (
              current.closing ||
              current.retirements.has(principalFingerprint)
            )
              return [null, current] as const
            const existing = current.cells.get(principalFingerprint)
            if (!existing) return [null, current] as const
            const leaseCounts = new Map(current.leaseCounts)
            leaseCounts.set(
              principalFingerprint,
              (leaseCounts.get(principalFingerprint) ?? 0) + 1,
            )
            return [existing, { ...current, leaseCounts }] as const
          })
          if (!cell) return null
          yield* api.touch(principalFingerprint)
          return yield* makeLease(cell, true)
        })

    const api: ExecutionCellManagerApi = {
      retire,
      acquire: (input) =>
        acquireManaged(input, false).pipe(Effect.map((lease) => lease.cell)),
      acquireLease: (input) => acquireManaged(input, true),
      acquireExistingLease,
      list: Ref.get(state).pipe(
        Effect.map((current) => [...current.cells.values()]),
      ),
      touch: (principalFingerprint) =>
        Effect.gen(function* () {
          const cell = (yield* Ref.get(state)).cells.get(principalFingerprint)
          if (!cell) return false
          yield* Ref.set(cell.lastActivityAt, yield* nextActivityAt)
          return true
        }),
      invalidateKey,
      invalidateIdleKey,
      invalidate,
      quarantine: (input) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const entry: ExecutionCellQuarantine = {
            imageFingerprint: input.imageFingerprint,
            scopeKey: input.scopeKey ?? null,
            reason: input.reason.message,
            quarantinedAt: now,
          }
          const matchingStarting = yield* Ref.modify(state, (current) => [
            [...current.starting.values()].filter((starting) =>
              quarantineMatches(entry, starting.descriptor),
            ),
            {
              ...current,
              quarantines: [
                ...current.quarantines.filter(
                  (existing) =>
                    !(
                      existing.imageFingerprint === entry.imageFingerprint &&
                      existing.scopeKey === entry.scopeKey
                    ),
                ),
                entry,
              ],
            },
          ])
          yield* Effect.forEach(
            matchingStarting,
            (starting) =>
              Deferred.fail(
                starting.cancellation,
                managerError(
                  "quarantined",
                  `Execution image ${starting.descriptor.imageFingerprint} was quarantined during activation: ${entry.reason}`,
                ),
              ).pipe(Effect.ignore),
            { concurrency: "unbounded", discard: true },
          )
          return yield* invalidate({
            predicate: (descriptor) =>
              descriptor.imageFingerprint === input.imageFingerprint &&
              (input.scopeKey === undefined ||
                descriptor.scopeKey === input.scopeKey),
            reason: input.reason,
          })
        }),
      clearQuarantine: (input) =>
        Ref.update(state, (current) => ({
          ...current,
          quarantines: current.quarantines.filter(
            (entry) =>
              !(
                entry.imageFingerprint === input.imageFingerprint &&
                entry.scopeKey === (input.scopeKey ?? null)
              ),
          ),
        })),
      demote: (input) =>
        Effect.gen(function* () {
          const source = (yield* Ref.get(state)).cells.get(
            input.principalFingerprint,
          )
          if (!source || !validDemotion(source, input.fallbackCandidates)) {
            yield* releaseCandidates(input.fallbackCandidates)
            return yield* Effect.fail(
              managerError(
                "invalid_descriptor",
                "Execution-cell demotion requires exact one-member fallbacks for every source member in the same scope.",
              ),
            )
          }
          if (input.quarantineImage) {
            yield* api.quarantine({
              imageFingerprint: source.descriptor.imageFingerprint,
              scopeKey: source.descriptor.scopeKey,
              reason: input.reason,
            })
          } else {
            yield* api.invalidateKey({
              principalFingerprint: source.descriptor.principalFingerprint,
              reason: input.reason,
            })
          }
          const acquired: ManagedExecutionCell[] = []
          for (
            let index = 0;
            index < input.fallbackCandidates.length;
            index += 1
          ) {
            const candidate = input.fallbackCandidates[index]!
            const result = yield* api.acquire(candidate).pipe(Effect.exit)
            if (Exit.isFailure(result)) {
              yield* invalidate({
                predicate: (descriptor) =>
                  acquired.some(
                    (cell) =>
                      cell.descriptor.principalFingerprint ===
                      descriptor.principalFingerprint,
                  ),
                reason: managerError(
                  "activation_failed",
                  "Execution-cell demotion rolled back because one fallback failed activation.",
                  result.cause,
                ),
              })
              yield* releaseCandidates(
                input.fallbackCandidates.slice(index + 1),
              )
              return yield* Effect.failCause(result.cause)
            }
            acquired.push(result.value)
          }
          return acquired
        }),
      quarantines: Ref.get(state).pipe(
        Effect.map((current) => current.quarantines),
      ),
      snapshot: Effect.gen(function* () {
        const current = yield* Ref.get(state)
        const cells = [...current.cells.values()]
        return yield* Effect.forEach(
          cells,
          (cell) =>
            Effect.all({
              observation: cell.observe,
              lastActivityAt: Ref.get(cell.lastActivityAt),
            }).pipe(
              Effect.map(({ observation, lastActivityAt }) => {
                const snapshot: ExecutionCellSnapshot = {
                  principalFingerprint: cell.descriptor.principalFingerprint,
                  replacementGroupFingerprint:
                    cell.descriptor.replacementGroupFingerprint,
                  imageFingerprint: cell.descriptor.imageFingerprint,
                  memberPluginKeys: cell.descriptor.memberPluginKeys,
                  scopeKey: cell.descriptor.scopeKey,
                  ownerKey: cell.descriptor.ownerKey,
                  executionIdentity: cell.descriptor.executionIdentity,
                  resourcePolicy: cell.descriptor.resourcePolicy,
                  activatedAt: cell.activatedAt,
                  lastActivityAt,
                  ...observation,
                  activeRequests:
                    observation.activeRequests +
                    (current.leaseCounts.get(
                      cell.descriptor.principalFingerprint,
                    ) ?? 0),
                }
                if (cell.descriptor.executionHostOfferId)
                  Reflect.set(
                    snapshot,
                    "executionHostOfferId",
                    cell.descriptor.executionHostOfferId,
                  )
                return snapshot
              }),
            ),
          { concurrency: "unbounded" },
        )
      }),
      shutdown,
    }

    const idleDueAt = (cell: ManagedExecutionCell, now: number) =>
      cell.observe.pipe(
        Effect.flatMap((observation) =>
          Effect.gen(function* () {
            const idlePolicy = cell.descriptor.resourcePolicy.idlePolicy
            if (idlePolicy.kind === "lifecycle_bound") return NO_SWEEP_DUE
            const dueAt =
              (yield* Ref.get(cell.lastActivityAt)) + idlePolicy.timeoutMs
            if (now < dueAt) return dueAt
            if (observation.activeRequests > 0 || observation.activeStreams > 0)
              return now + CELL_BUSY_RECHECK_MILLIS
            yield* invalidateIdleCell({
              principalFingerprint: cell.descriptor.principalFingerprint,
              expectedCell: cell,
              reason: new Error(
                `Execution cell ${cell.descriptor.principalFingerprint} exceeded its ${idlePolicy.timeoutMs}ms ${cell.descriptor.resourcePolicy.policyClass} idle policy.`,
              ),
            })
            return NO_SWEEP_DUE
          }),
        ),
        Effect.catch((cause) =>
          invalidateIdleCell({
            principalFingerprint: cell.descriptor.principalFingerprint,
            expectedCell: cell,
            reason:
              cause instanceof Error
                ? cause
                : new Error(
                    `Execution-cell observation failed for ${cell.descriptor.principalFingerprint}.`,
                    { cause },
                  ),
          }).pipe(Effect.as(NO_SWEEP_DUE)),
        ),
      )

    const sweep = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const cells = yield* api.list
      yield* Effect.forEach(
        cells,
        (cell) => stopDrained(cell.descriptor.principalFingerprint),
        { discard: true },
      )
      const drained = yield* Ref.get(state)
      const stillDraining = [...drained.cells.keys()].some(
        (principal) =>
          drained.retirements.get(principal)?.mode === "drain" &&
          (drained.leaseCounts.get(principal) ?? 0) === 0,
      )
      const dues = yield* Effect.forEach(
        cells,
        (cell) => idleDueAt(cell, now),
        { concurrency: "unbounded" },
      )
      return Math.min(
        stillDraining ? now + CELL_BUSY_RECHECK_MILLIS : NO_SWEEP_DUE,
        ...dues,
      )
    })

    yield* Effect.forkIn(
      Effect.gen(function* () {
        const swept = yield* sweep.pipe(
          survivingARound(
            "execution_cell_sweep_died",
            "An execution-cell idle sweep died; the next sweep runs after its interval.",
          ),
        )
        const now = yield* Clock.currentTimeMillis
        const dueAt =
          typeof swept === "number" ? swept : now + CELL_BUSY_RECHECK_MILLIS
        yield* Number.isFinite(dueAt)
          ? Effect.raceFirst(
              Queue.take(sweepWakes),
              Effect.sleep(Duration.millis(Math.max(0, dueAt - now))),
            )
          : Queue.take(sweepWakes)
      }).pipe(Effect.forever),
      managerScope,
    )

    return api
  })
}

export const executionCellManagerLayer = Layer.effect(
  ExecutionCellManager,
  Effect.acquireRelease(
    makeExecutionCellManager(),
    (manager) => manager.shutdown,
  ),
)
