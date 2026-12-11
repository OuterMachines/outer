import { clearSpaceThreadMemoryCaches } from "#internal/space-thread"
import {
  forgetSpaceThreadOutbox,
  setSpaceThreadOutboxAccount,
} from "#internal/space-thread-outbox"
import type {
  ConstellationHost,
  PartitionIdentity,
  Projection,
} from "@outer/constellation"
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Schema,
  Scope,
  Semaphore,
} from "effect"

import type { OuterHostApplicationActivity, OuterHostFocus } from "#host"

import {
  type OuterClientAccountAdmissionInput,
  OuterClientAccountAdmissionInputSchema,
  type OuterClientGateFailure,
  type OuterClientGateState,
  OuterClientGateStateSchema,
  type OuterClientServerReadinessInput,
  OuterClientServerReadinessInputSchema,
  type OuterClientShellMode,
  type ClientGateBinding,
  decodeOuterClientAccountAdmissionInput,
  decodeOuterClientServerReadinessInput,
} from "#internal/client-gate"
import {
  type OuterClientRoutePresentation,
  makeOuterClientRoutePresentation,
} from "#internal/route-presentation"
import { makeOuterClientSurfaceRouterAdapter } from "#internal/surface-router-adapter"
import type { OuterClientRouteBindingObservation } from "#internal/surface-router-adapter"
import type {
  OuterClientRouteHostFailure,
  OuterClientWebDesktopRouteDirectiveSource,
} from "#router-host"
import type { OuterRootViewNavigationOwner } from "#internal/root-view-navigation"
import * as Base64Url from "effect/encoding/Base64Url"

export interface OuterClientRuntimeController<PartitionError, Requirements> {
  readonly beginServerReadiness: (
    input: Schema.Codec.Encoded<typeof OuterClientServerReadinessInputSchema>,
  ) => Effect.Effect<void, PartitionError>
  readonly completeServerReadiness: Effect.Effect<void>
  readonly failServerReadiness: Effect.Effect<void>
  readonly completeRuntimeReadiness: Effect.Effect<void>
  readonly failRuntimeReadiness: Effect.Effect<void>
  readonly failAuthentication: Effect.Effect<void>
  readonly requireAuthentication: Effect.Effect<void, PartitionError>
  readonly admitAccount: (
    input: Schema.Codec.Encoded<typeof OuterClientAccountAdmissionInputSchema>,
  ) => Effect.Effect<void, PartitionError, Requirements>
}

export interface OuterClientMountHandle<PartitionError, Requirements> {
  readonly gate: Projection<typeof OuterClientGateStateSchema>
  readonly controller: OuterClientRuntimeController<
    PartitionError,
    Requirements
  >
  readonly release: Effect.Effect<void, PartitionError>
  readonly awaitReleased: Effect.Effect<void, PartitionError>
  readonly installWebDesktopSurfaceRouter: Effect.Effect<
    never,
    PartitionError | OuterClientRouteHostFailure,
    | OuterClientWebDesktopRouteDirectiveSource
    | OuterHostApplicationActivity
    | OuterHostFocus
    | Scope.Scope
  >
}

const routeBindingObservations = new WeakMap<
  object,
  Effect.Effect<Option.Option<OuterClientRouteBindingObservation>>
>()

class OuterClientRuntimeInvariantDefect extends Error {
  readonly _tag = "OuterClientRuntimeInvariantDefect"
}

const invariantDefect = (message: string): Effect.Effect<never> =>
  Effect.die(new OuterClientRuntimeInvariantDefect(message))

const failure = (
  stage: OuterClientGateFailure["stage"],
): OuterClientGateFailure =>
  Object.freeze({
    _tag: "OuterClientGateFailure",
    stage,
    redacted: true,
  })

const replayExit = <E>(exit: Exit.Exit<void, E>): Effect.Effect<void, E> =>
  Exit.isSuccess(exit) ? Effect.void : Effect.failCause(exit.cause)

const flattenTaskFiberExit = <A, E>(
  exit: Exit.Exit<Exit.Exit<A, E>>,
): Exit.Exit<A, E> =>
  Exit.isSuccess(exit) ? exit.value : Exit.failCause(exit.cause)

const promoteToStructuralCause = <E>(
  cause: Cause.Cause<E>,
): Cause.Cause<never> =>
  // SAFETY: This Cause is used only after its caller proves it contains a defect; changing the phantom error parameter preserves the exact Cause tree and identity.
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- A Cause proven to contain a defect crosses the private worker boundary structurally without changing its identity.
  cause as Cause.Cause<never>

const combineExits = <E>(
  exits: ReadonlyArray<Exit.Exit<void, E>>,
): Exit.Exit<void, E> => {
  const causes = exits.filter(Exit.isFailure).map((exit) => exit.cause)
  const [first, ...rest] = causes
  return first === undefined
    ? Exit.void
    : Exit.failCause(
        rest.reduce((combined, cause) => Cause.combine(combined, cause), first),
      )
}

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length &&
  left.every((byte, index) => byte === right[index])

interface CanonicalAccountIdentity {
  readonly partitionIdentity: PartitionIdentity
  readonly bytes: Uint8Array
}

type TransitionCancellationReason = "caller" | "release"

const deriveOuterClientAccountPartitionIdentity = (
  input: OuterClientAccountAdmissionInput,
): CanonicalAccountIdentity => {
  const profile = input.profileIdentityBytes
  const account = input.accountIdentityBytes
  const bytes = new Uint8Array(3 + profile.length + account.length)
  bytes[0] = 1
  bytes[1] = profile.length
  bytes.set(profile, 2)
  bytes[2 + profile.length] = account.length
  bytes.set(account, 3 + profile.length)
  return Object.freeze({
    bytes,
    partitionIdentity: Object.freeze({
      version: 1,
      namespace: "outer.client.account",
      encodedKey: Base64Url.encode(bytes),
    }),
  })
}

interface MakeClientRuntimeOptions<PartitionError, Requirements> {
  readonly shellMode: OuterClientShellMode
  readonly initialServer: OuterClientServerReadinessInput
  readonly host: ConstellationHost<PartitionError, Requirements>
  readonly gate: ClientGateBinding
  readonly applicationScope: Scope.Closeable
  readonly unmount: Effect.Effect<void>
  readonly mountRootSurface?: (
    partitionIdentity: PartitionIdentity,
  ) => Effect.Effect<void>
  readonly routePresentation?: OuterClientRoutePresentation
  readonly rootViewNavigation: OuterRootViewNavigationOwner
}

export const makeClientRuntime = <PartitionError, Requirements>(
  options: MakeClientRuntimeOptions<PartitionError, Requirements>,
): Effect.Effect<OuterClientMountHandle<PartitionError, Requirements>> =>
  Effect.gen(function* () {
    const transitionScope = yield* Scope.make("sequential")
    const transitionPermit = yield* Semaphore.make(1)
    const admissionPermit = yield* Semaphore.make(1)
    const releasePermit = yield* Semaphore.make(1)
    const releaseCompletion =
      yield* Deferred.make<Exit.Exit<void, PartitionError>>()
    let accepting = true
    let releaseStarted = false
    let currentAccount: CanonicalAccountIdentity | undefined
    const routePresentation =
      options.routePresentation ?? (yield* makeOuterClientRoutePresentation())
    const surfaceRouter = yield* makeOuterClientSurfaceRouterAdapter({
      host: options.host,
      currentPartitionIdentity: Effect.sync(
        () => currentAccount?.partitionIdentity,
      ),
      presentation: routePresentation,
      rootViewNavigation: options.rootViewNavigation,
    })
    const activeTransitions = new Set<{
      readonly cancellation: Deferred.Deferred<TransitionCancellationReason>
      readonly await: Effect.Effect<void, PartitionError>
    }>()

    const currentPhase = (): OuterClientGateState["phase"] =>
      options.gate.projection.getSnapshot().value.phase

    const assertPhase = (
      operation: string,
      admitted: ReadonlyArray<OuterClientGateState["phase"]>,
    ): Effect.Effect<void> =>
      Effect.suspend(() =>
        admitted.includes(currentPhase())
          ? Effect.void
          : invariantDefect(
              `${operation} is not legal from client gate phase ${currentPhase()}.`,
            ),
      )

    const submit = <A, E extends PartitionError, R>(
      task: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, R> =>
      Effect.gen(function* () {
        const admitted = yield* admissionPermit.withPermit(
          Effect.gen(function* () {
            if (!accepting) {
              return yield* invariantDefect(
                "The client runtime cannot accept transitions after release.",
              )
            }
            const cancellation =
              yield* Deferred.make<TransitionCancellationReason>()
            const runner = Effect.gen(function* () {
              const taskScope = yield* Scope.make("sequential")
              const taskFiber = yield* Effect.forkIn(
                Effect.exit(
                  Scope.provide(taskScope)(transitionPermit.withPermit(task)),
                ),
                taskScope,
              )
              const winner = yield* Effect.raceFirst(
                Fiber.await(taskFiber).pipe(
                  Effect.map((exit) => ({
                    _tag: "task-fiber" as const,
                    exit,
                  })),
                ),
                Deferred.await(cancellation).pipe(
                  Effect.map((reason) => ({
                    _tag: "cancelled" as const,
                    reason,
                  })),
                ),
              )
              if (winner._tag === "cancelled") {
                const scopeExit = yield* Effect.exit(
                  Scope.close(taskScope, Exit.interrupt()),
                )
                const interruptedTask = flattenTaskFiberExit(
                  yield* Fiber.await(taskFiber),
                )
                const causes: Array<Cause.Cause<never>> = [
                  ...(Exit.isFailure(interruptedTask) &&
                  Cause.hasDies(interruptedTask.cause)
                    ? [promoteToStructuralCause(interruptedTask.cause)]
                    : []),
                  ...(Exit.isFailure(scopeExit) ? [scopeExit.cause] : []),
                ]
                const [first, ...rest] = causes
                if (first !== undefined) {
                  return yield* Effect.failCause(
                    rest.reduce(
                      (combined, cause) => Cause.combine(combined, cause),
                      first,
                    ),
                  )
                }
                return winner
              }
              const taskExit = flattenTaskFiberExit(winner.exit)
              const scopeExit = yield* Effect.exit(
                Scope.close(taskScope, taskExit),
              )
              if (Exit.isFailure(winner.exit)) {
                const cause = Exit.isFailure(scopeExit)
                  ? Cause.combine(winner.exit.cause, scopeExit.cause)
                  : winner.exit.cause
                return yield* Effect.failCause(cause)
              }
              if (Exit.isFailure(scopeExit)) {
                const cause = Exit.isFailure(taskExit)
                  ? Cause.combine(taskExit.cause, scopeExit.cause)
                  : scopeExit.cause
                return yield* Effect.failCause(cause)
              }
              return { _tag: "task" as const, exit: taskExit }
            })
            const fiber = yield* Effect.forkIn(runner, transitionScope, {
              uninterruptible: false,
            })
            const active = {
              cancellation,
              await: Fiber.await(fiber).pipe(
                Effect.flatMap((exit) =>
                  Exit.isSuccess(exit)
                    ? Effect.void
                    : Effect.failCause(exit.cause),
                ),
              ),
            }
            activeTransitions.add(active)
            return { active, fiber }
          }),
        )
        const workerExit = yield* Fiber.await(admitted.fiber).pipe(
          Effect.onInterrupt(() =>
            Deferred.succeed(admitted.active.cancellation, "caller").pipe(
              Effect.andThen(admitted.active.await),
            ),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              activeTransitions.delete(admitted.active)
            }),
          ),
        )
        if (Exit.isFailure(workerExit)) {
          return yield* Effect.failCause(workerExit.cause)
        }
        const completion = workerExit.value
        if (completion._tag === "cancelled") {
          return yield* Effect.interrupt
        }
        return yield* Exit.isSuccess(completion.exit)
          ? Effect.succeed(completion.exit.value)
          : Effect.failCause(completion.exit.cause)
      })

    const publishPhase = (
      phase: Exclude<
        OuterClientGateState["phase"],
        "server-readiness" | "failed"
      >,
    ): Effect.Effect<void> =>
      options.gate.publish({
        version: 1,
        phase,
        shellMode: options.shellMode,
      })

    const publishServerReadiness = (
      input: OuterClientServerReadinessInput,
    ): Effect.Effect<void> =>
      options.gate.publish({
        version: 1,
        phase: "server-readiness",
        shellMode: options.shellMode,
        cachedContext: input.cachedContext,
      })

    const publishFailure = (
      stage: OuterClientGateFailure["stage"],
    ): Effect.Effect<void> =>
      options.gate.publish({
        version: 1,
        phase: "failed",
        shellMode: options.shellMode,
        failure: failure(stage),
      })

    const releaseHostGeneration = <E>(
      release: Effect.Effect<void, E>,
    ): Effect.Effect<Exit.Exit<void, E>> =>
      Effect.gen(function* () {
        const receipt = yield* surfaceRouter.beginHostGenerationTeardown
        const released = yield* Effect.exit(release)
        const terminalized = yield* Effect.exit(
          surfaceRouter.finishHostGenerationTeardown(receipt),
        )
        return combineExits([released, terminalized])
      })

    const beginServerReadiness = (
      input: Schema.Codec.Encoded<typeof OuterClientServerReadinessInputSchema>,
    ): Effect.Effect<void, PartitionError> =>
      submit(
        Effect.gen(function* () {
          const decoded = decodeOuterClientServerReadinessInput(input)
          const released = yield* releaseHostGeneration(
            options.host.releasePartition,
          )
          currentAccount = undefined
          setSpaceThreadOutboxAccount(undefined)
          clearSpaceThreadMemoryCaches()
          const publication = yield* Effect.exit(
            publishServerReadiness(decoded),
          )
          return yield* replayExit(combineExits([released, publication]))
        }),
      )

    const completeServerReadiness = submit(
      assertPhase("completeServerReadiness", ["server-readiness"]).pipe(
        Effect.andThen(publishPhase("runtime-readiness")),
      ),
    )

    const completeRuntimeReadiness = submit(
      assertPhase("completeRuntimeReadiness", ["runtime-readiness"]).pipe(
        Effect.andThen(publishPhase("authentication-check")),
      ),
    )

    const failAt = (
      operation: string,
      phase: OuterClientGateState["phase"],
      stage: OuterClientGateFailure["stage"],
    ): Effect.Effect<void> =>
      submit(
        assertPhase(operation, [phase]).pipe(
          Effect.andThen(publishFailure(stage)),
        ),
      )

    const requireAuthentication = submit(
      Effect.gen(function* () {
        yield* assertPhase("requireAuthentication", [
          "authentication-check",
          "ready",
        ])
        const released = yield* releaseHostGeneration(
          options.host.releasePartition,
        )
        currentAccount = undefined
        setSpaceThreadOutboxAccount(undefined)
        clearSpaceThreadMemoryCaches()
        const publication = yield* Effect.exit(
          publishPhase("authentication-required"),
        )
        return yield* replayExit(combineExits([released, publication]))
      }),
    )

    const admitAccount = (
      input: Schema.Codec.Encoded<
        typeof OuterClientAccountAdmissionInputSchema
      >,
    ): Effect.Effect<void, PartitionError, Requirements> =>
      submit(
        Effect.gen(function* () {
          const decoded = decodeOuterClientAccountAdmissionInput(input)
          const next = deriveOuterClientAccountPartitionIdentity(decoded)
          const requirements = yield* Effect.context<Requirements>()
          yield* assertPhase("admitAccount", [
            "authentication-check",
            "authentication-required",
            "ready",
          ])
          if (
            currentPhase() === "ready" &&
            currentAccount !== undefined &&
            sameBytes(currentAccount.bytes, next.bytes)
          ) {
            return yield* Effect.void
          }

          const replacing = yield* Effect.exit(
            publishPhase("partition-replacing"),
          )
          clearSpaceThreadMemoryCaches()
          if (currentAccount !== undefined) {
            forgetSpaceThreadOutbox()
          }
          const teardown = yield* surfaceRouter.beginHostGenerationTeardown
          const replacement = yield* Effect.exit(
            options.host
              .replacePartition(next.partitionIdentity)
              .pipe(Effect.provide(requirements)),
          )
          const terminalized = yield* Effect.exit(
            surfaceRouter.finishHostGenerationTeardown(teardown),
          )
          if (Exit.isFailure(replacement)) {
            currentAccount = undefined
            setSpaceThreadOutboxAccount(undefined)
            const failed = yield* Effect.exit(
              publishFailure("partition-transition"),
            )
            return yield* replayExit(
              combineExits([replacing, replacement, terminalized, failed]),
            )
          }

          setSpaceThreadOutboxAccount(
            `${next.partitionIdentity.namespace}:${next.partitionIdentity.encodedKey}`,
          )
          yield* (
            options.mountRootSurface?.(next.partitionIdentity) ?? Effect.void
          )
          currentAccount = next
          const ready = yield* Effect.exit(publishPhase("ready"))
          const route = yield* Effect.exit(surfaceRouter.refresh)
          return yield* replayExit(
            combineExits([replacing, terminalized, ready, route]),
          )
        }),
      )

    const closeTransitionAdmission = Effect.gen(function* () {
      const transitions = yield* admissionPermit.withPermit(
        Effect.sync(() => {
          accepting = false
          return Array.from(activeTransitions)
        }),
      )
      const cancellationExits = yield* Effect.forEach(
        transitions,
        (transition) =>
          Effect.exit(
            Deferred.succeed(transition.cancellation, "release").pipe(
              Effect.asVoid,
            ),
          ),
      )
      const transitionExits = yield* Effect.forEach(transitions, (transition) =>
        Effect.exit(transition.await),
      )
      const scopeExit = yield* Effect.exit(
        Scope.close(transitionScope, Exit.void),
      )
      return yield* replayExit(
        combineExits([...cancellationExits, ...transitionExits, scopeExit]),
      )
    })

    const cleanup = Effect.gen(function* () {
      const admission = yield* Effect.exit(closeTransitionAdmission)
      const teardown = yield* Effect.exit(
        surfaceRouter.beginHostGenerationTeardown,
      )
      const application = yield* Effect.exit(
        Scope.close(options.applicationScope, Exit.void),
      )
      const terminalized = Exit.isSuccess(teardown)
        ? yield* Effect.exit(
            surfaceRouter.finishHostGenerationTeardown(teardown.value),
          )
        : Exit.void
      const teardownFailure = Exit.isFailure(teardown) ? teardown : Exit.void
      const router = yield* Effect.exit(surfaceRouter.release)
      const unmount = yield* Effect.exit(options.unmount)
      currentAccount = undefined
      const projection = yield* Effect.exit(options.gate.retire)
      return yield* replayExit(
        combineExits([
          admission,
          teardownFailure,
          application,
          terminalized,
          router,
          unmount,
          projection,
        ]),
      )
    })

    const release = Effect.uninterruptible(
      releasePermit.withPermit(
        Effect.gen(function* () {
          if (releaseStarted) {
            return yield* replayExit(yield* Deferred.await(releaseCompletion))
          }
          releaseStarted = true
          const completion = yield* Effect.exit(cleanup)
          yield* Deferred.succeed(releaseCompletion, completion)
          return yield* replayExit(completion)
        }),
      ),
    )

    const awaitReleased = Deferred.await(releaseCompletion).pipe(
      Effect.flatMap(replayExit),
    )

    const controller: OuterClientRuntimeController<
      PartitionError,
      Requirements
    > = Object.freeze({
      beginServerReadiness,
      completeServerReadiness,
      failServerReadiness: failAt(
        "failServerReadiness",
        "server-readiness",
        "server-readiness",
      ),
      completeRuntimeReadiness,
      failRuntimeReadiness: failAt(
        "failRuntimeReadiness",
        "runtime-readiness",
        "runtime-readiness",
      ),
      failAuthentication: failAt(
        "failAuthentication",
        "authentication-check",
        "authentication",
      ),
      requireAuthentication,
      admitAccount,
    })

    const handle: OuterClientMountHandle<PartitionError, Requirements> =
      Object.freeze({
        gate: options.gate.projection,
        controller,
        release,
        awaitReleased,
        installWebDesktopSurfaceRouter: surfaceRouter.install,
      })
    routeBindingObservations.set(
      handle,
      surfaceRouter.currentBindingObservation,
    )
    return handle
  })
