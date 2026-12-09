import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Option,
  Ref,
  Scope,
  Semaphore,
} from "effect"

import type { PartitionIdentity } from "#contracts/partition"
import type {
  DiagnosticRuntime,
  PartitionDiagnosticCapability,
} from "#internal/diagnostic-runtime"
import {
  makePartitionSurfaceRegistry,
  type PartitionSurfaceRegistry,
} from "#internal/partition-surface-registry"

interface PartitionScopeBinding<OwnerError> {
  readonly stopAdmissions: Effect.Effect<void>
  readonly retireOwnerState: Effect.Effect<void, OwnerError>
  readonly publishReady: Effect.Effect<void, OwnerError>
}

interface PartitionScopeAcquisition<AcquisitionError, OwnerError, Prepared> {
  readonly prepare: Effect.Effect<Prepared, AcquisitionError, Scope.Scope>
  readonly build: (input: {
    readonly diagnostic: PartitionDiagnosticCapability
    readonly prepared: Prepared
    readonly surfaces: PartitionSurfaceRegistry
  }) => Effect.Effect<
    {
      readonly invalidateOwnerState: Effect.Effect<void>
      readonly publishReady: Effect.Effect<void, OwnerError>
    },
    AcquisitionError,
    Scope.Scope
  >
  readonly retireOwnerState: Effect.Effect<void, OwnerError>
}

interface ApplicationPartitionLifetime<
  TransitionError,
  Requirements,
  ReleaseError = TransitionError,
> {
  readonly replaceChangedPartition: (
    nextIdentity: PartitionIdentity,
  ) => Effect.Effect<void, TransitionError, Requirements>
  readonly releaseCurrentPartition: Effect.Effect<void, ReleaseError>
  readonly withCurrentPartition: <A, E, R>(
    identity: PartitionIdentity,
    use: (partition: {
      readonly identity: PartitionIdentity
      readonly surfaces: PartitionSurfaceRegistry
    }) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<
    | { readonly _tag: "application-closed" }
    | { readonly _tag: "partition-not-current" }
    | { readonly _tag: "current"; readonly value: A },
    E,
    R
  >
}

interface ActivePartition<OwnerError> {
  readonly identity: PartitionIdentity
  readonly scope: Scope.Closeable
  readonly binding: PartitionScopeBinding<OwnerError>
  readonly surfaces: PartitionSurfaceRegistry
}

type RestoreInterruption = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>

const preserveSequentialExits = <FirstError, SecondError>(
  first: Exit.Exit<void, FirstError>,
  second: Exit.Exit<void, SecondError>,
): Effect.Effect<void, FirstError | SecondError> => {
  if (Exit.isFailure(first)) {
    return Exit.isFailure(second)
      ? Effect.failCause(Cause.combine(first.cause, second.cause))
      : Effect.failCause(first.cause)
  }
  return Exit.isFailure(second) ? Effect.failCause(second.cause) : Effect.void
}

const stopAndClosePartition = <OwnerError, A, E>(
  active: ActivePartition<OwnerError>,
  exit: Exit.Exit<A, E>,
  reason: "partition-replaced" | "application-disposed",
): Effect.Effect<void> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const stopExit = yield* Effect.exit(active.binding.stopAdmissions)
      const surfaceExit = yield* Effect.exit(
        reason === "partition-replaced"
          ? active.surfaces.releaseForPartitionReplacement
          : active.surfaces.releaseForApplicationDisposal,
      )
      const admissionExit = yield* Effect.exit(
        preserveSequentialExits(stopExit, surfaceExit),
      )
      const closeExit = yield* Effect.exit(Scope.close(active.scope, exit))
      yield* preserveSequentialExits(admissionExit, closeExit)
    }),
  )

const preserveFailureWithCleanup = <A, FailureError, CleanupError>(
  failure: Exit.Failure<A, FailureError>,
  cleanup: Exit.Exit<void, CleanupError>,
): Effect.Effect<never, FailureError | CleanupError> =>
  Effect.failCause(
    Exit.isFailure(cleanup)
      ? Cause.combine(failure.cause, cleanup.cause)
      : failure.cause,
  )

const stopCloseAndRetirePartition = <OwnerError, A, E>(
  active: ActivePartition<OwnerError>,
  exit: Exit.Exit<A, E>,
  reason: "partition-replaced" | "application-disposed",
): Effect.Effect<void, OwnerError> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const closeExit = yield* Effect.exit(
        stopAndClosePartition(active, exit, reason),
      )
      const retirementExit = yield* Effect.exit(active.binding.retireOwnerState)
      yield* preserveSequentialExits(closeExit, retirementExit)
    }),
  )

const preserveFinalizerCause = <E>(
  cleanup: Effect.Effect<void, E>,
): Effect.Effect<void> =>
  cleanup.pipe(
    Effect.catchCause((cause) =>
      // The enclosing Scope already owns this failure channel. Narrowing the
      // Cause preserves its exact structure instead of nesting it in Die.
      // SAFETY: Scope finalizers erase the typed error channel, while this path forwards the original Cause tree without changing any reason.
      // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Scope finalizers erase the typed channel; the original Cause object and tree must cross unchanged.
      Effect.failCause(cause as Cause.Cause<never>),
    ),
  )

interface ApplicationPartitionLifetimeOptions<
  AcquisitionError,
  OwnerError,
  Requirements,
  Prepared,
> {
  readonly diagnostics: DiagnosticRuntime
  readonly acquirePartition: (
    identity: PartitionIdentity,
  ) => Effect.Effect<
    PartitionScopeAcquisition<AcquisitionError, OwnerError, Prepared>,
    AcquisitionError,
    Requirements
  >
}

export function makeApplicationPartitionLifetime<
  AcquisitionError,
  OwnerError,
  Requirements,
  Prepared,
>(
  options: ApplicationPartitionLifetimeOptions<
    AcquisitionError,
    OwnerError,
    Requirements,
    Prepared
  > & { readonly initialPartition?: never },
): Effect.Effect<
  ApplicationPartitionLifetime<
    AcquisitionError | OwnerError,
    Requirements,
    OwnerError
  >,
  never,
  Scope.Scope
>
export function makeApplicationPartitionLifetime<
  AcquisitionError,
  OwnerError,
  Requirements,
  Prepared,
>(
  options: ApplicationPartitionLifetimeOptions<
    AcquisitionError,
    OwnerError,
    Requirements,
    Prepared
  > & { readonly initialPartition: PartitionIdentity },
): Effect.Effect<
  ApplicationPartitionLifetime<
    AcquisitionError | OwnerError,
    Requirements,
    OwnerError
  >,
  AcquisitionError | OwnerError,
  Scope.Scope | Requirements
>
export function makeApplicationPartitionLifetime<
  AcquisitionError,
  OwnerError,
  Requirements,
  Prepared,
>(
  options: ApplicationPartitionLifetimeOptions<
    AcquisitionError,
    OwnerError,
    Requirements,
    Prepared
  > & { readonly initialPartition?: PartitionIdentity },
): Effect.Effect<
  ApplicationPartitionLifetime<
    AcquisitionError | OwnerError,
    Requirements,
    OwnerError
  >,
  AcquisitionError | OwnerError,
  Scope.Scope | Requirements
> {
  return Effect.gen(function* () {
    const applicationScope = yield* Scope.Scope
    const transitionPermit = yield* Semaphore.make(1)
    const applicationClosing = yield* Ref.make(false)
    const applicationClosingSignal = yield* Deferred.make<void>()

    const acquireReadyPartition = (
      identity: PartitionIdentity,
      restore: RestoreInterruption,
      cleanupReason: "partition-replaced" | "application-disposed",
    ): Effect.Effect<
      ActivePartition<OwnerError>,
      AcquisitionError | OwnerError,
      Requirements
    > =>
      Effect.gen(function* () {
        const interruptWhenApplicationCloses = <A, E, R>(
          effect: Effect.Effect<A, E, R>,
        ): Effect.Effect<A, E, R> =>
          restore(
            Effect.raceFirst(
              effect,
              Deferred.await(applicationClosingSignal).pipe(
                Effect.andThen(Effect.interrupt),
              ),
            ),
          )
        const acquisitionExit = yield* Effect.exit(
          interruptWhenApplicationCloses(options.acquirePartition(identity)),
        )
        if (Exit.isFailure(acquisitionExit)) {
          return yield* Effect.failCause(acquisitionExit.cause)
        }
        const acquisition = acquisitionExit.value
        const partitionScope = yield* Scope.make("sequential")
        const preparedExit = yield* Effect.exit(
          interruptWhenApplicationCloses(
            Scope.provide(partitionScope)(acquisition.prepare),
          ),
        )
        if (Exit.isFailure(preparedExit)) {
          const closeExit = yield* Effect.exit(
            Scope.close(partitionScope, preparedExit),
          )
          const retirementExit = yield* Effect.exit(
            acquisition.retireOwnerState,
          )
          const cleanupExit = yield* Effect.exit(
            preserveSequentialExits(closeExit, retirementExit),
          )
          return yield* preserveFailureWithCleanup(preparedExit, cleanupExit)
        }
        const surfaces = yield* makePartitionSurfaceRegistry(
          options.diagnostics,
        )
        const diagnostic = surfaces.diagnostic
        const buildExit = yield* Effect.exit(
          interruptWhenApplicationCloses(
            Scope.provide(partitionScope)(
              acquisition.build({
                diagnostic,
                prepared: preparedExit.value,
                surfaces,
              }),
            ),
          ),
        )
        if (Exit.isFailure(buildExit)) {
          const closing = yield* Ref.get(applicationClosing)
          const cleanupExit = yield* Effect.exit(
            stopCloseAndRetirePartition(
              {
                identity,
                scope: partitionScope,
                binding: {
                  stopAdmissions: surfaces.stopAdmissions,
                  retireOwnerState: acquisition.retireOwnerState,
                  publishReady: Effect.void,
                },
                surfaces,
              },
              buildExit,
              closing ? "application-disposed" : cleanupReason,
            ),
          )
          return yield* preserveFailureWithCleanup(buildExit, cleanupExit)
        }
        const built = buildExit.value
        const binding: PartitionScopeBinding<OwnerError> = {
          stopAdmissions: built.invalidateOwnerState.pipe(
            Effect.andThen(surfaces.stopAdmissions),
          ),
          retireOwnerState: acquisition.retireOwnerState,
          publishReady: built.publishReady,
        }
        const activePartition = {
          identity,
          scope: partitionScope,
          binding,
          surfaces,
        }

        const publicationExit = yield* Effect.exit(
          interruptWhenApplicationCloses(binding.publishReady),
        )
        if (Exit.isFailure(publicationExit)) {
          const closing = yield* Ref.get(applicationClosing)
          const cleanupExit = yield* Effect.exit(
            stopCloseAndRetirePartition(
              activePartition,
              publicationExit,
              closing ? "application-disposed" : cleanupReason,
            ),
          )
          return yield* preserveFailureWithCleanup(publicationExit, cleanupExit)
        }

        return activePartition
      })

    const active = yield* Ref.make(Option.none<ActivePartition<OwnerError>>())

    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* Scope.addFinalizer(
          applicationScope,
          preserveFinalizerCause(
            Effect.gen(function* () {
              yield* Ref.set(applicationClosing, true)
              yield* Deferred.succeed(applicationClosingSignal, undefined)
              yield* Semaphore.withPermit(
                transitionPermit,
                Effect.gen(function* () {
                  const current = yield* Ref.get(active)
                  if (Option.isNone(current)) return
                  yield* Ref.set(active, Option.none())
                  yield* stopCloseAndRetirePartition(
                    current.value,
                    Exit.void,
                    "application-disposed",
                  )
                }),
              )
            }),
          ),
        )

        if (options.initialPartition !== undefined) {
          const initial = yield* acquireReadyPartition(
            options.initialPartition,
            restore,
            "application-disposed",
          )
          yield* Ref.set(active, Option.some(initial))
        }
      }),
    )

    const replaceChangedPartition = (nextIdentity: PartitionIdentity) =>
      Semaphore.withPermit(
        transitionPermit,
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (yield* Ref.get(applicationClosing)) {
              yield* Effect.interrupt
            }
            const current = yield* Ref.get(active)
            if (Option.isSome(current)) {
              if (
                current.value.identity.version === nextIdentity.version &&
                current.value.identity.namespace === nextIdentity.namespace &&
                current.value.identity.encodedKey === nextIdentity.encodedKey
              ) {
                return
              }
              yield* Ref.set(active, Option.none())
              yield* stopCloseAndRetirePartition(
                current.value,
                Exit.void,
                "partition-replaced",
              )
            }
            const replacement = yield* acquireReadyPartition(
              nextIdentity,
              restore,
              "partition-replaced",
            )
            yield* Ref.set(active, Option.some(replacement))
          }),
        ),
      )

    const releaseCurrentPartition = Semaphore.withPermit(
      transitionPermit,
      Effect.uninterruptible(
        Effect.gen(function* () {
          const current = yield* Ref.get(active)
          if (Option.isNone(current)) return
          yield* Ref.set(active, Option.none())
          yield* stopCloseAndRetirePartition(
            current.value,
            Exit.void,
            "partition-replaced",
          )
        }),
      ),
    )

    const withCurrentPartition: ApplicationPartitionLifetime<
      AcquisitionError | OwnerError,
      Requirements,
      OwnerError
    >["withCurrentPartition"] = (identity, use) =>
      Semaphore.withPermit(
        transitionPermit,
        Effect.gen(function* () {
          if (yield* Ref.get(applicationClosing)) {
            return { _tag: "application-closed" as const }
          }
          const current = yield* Ref.get(active)
          if (
            Option.isNone(current) ||
            current.value.identity.version !== identity.version ||
            current.value.identity.namespace !== identity.namespace ||
            current.value.identity.encodedKey !== identity.encodedKey
          ) {
            return { _tag: "partition-not-current" as const }
          }
          return {
            _tag: "current" as const,
            value: yield* use({
              identity: current.value.identity,
              surfaces: current.value.surfaces,
            }),
          }
        }),
      )

    return {
      replaceChangedPartition,
      releaseCurrentPartition,
      withCurrentPartition,
    }
  })
}
