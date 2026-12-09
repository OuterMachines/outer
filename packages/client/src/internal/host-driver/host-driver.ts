import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Scope,
  Semaphore,
  Stream,
} from "effect"

import type {
  OuterHostAuthenticationEvent,
  OuterHostReadinessGeneration,
  OuterHostReadinessOutcome,
} from "#host"
import type { OuterClientRuntimeController } from "#internal/client-runtime"

export interface StrictHostReadinessGeneration extends OuterHostReadinessGeneration {
  readonly input: OuterHostReadinessGeneration["input"]
  readonly server: Effect.Effect<OuterHostReadinessOutcome>
  readonly runtime: Effect.Effect<OuterHostReadinessOutcome>
  readonly runtimeTransitionReceipt:
    | {
        readonly identity: object
        readonly commit: Effect.Effect<void>
      }
    | undefined
}

export interface StrictHostAuthenticationEvent {
  readonly event: OuterHostAuthenticationEvent
  readonly runtimeTransitionReceipt:
    | {
        readonly identity: object
        readonly claimDelivery: Effect.Effect<boolean>
      }
    | undefined
  readonly terminalCause: Cause.Cause<never> | undefined
}

interface HostDriverInput {
  readonly readiness: Stream.Stream<StrictHostReadinessGeneration>
  readonly authentication: Stream.Stream<StrictHostAuthenticationEvent>
}

interface StageWorker {
  readonly close: Effect.Effect<void>
}

interface HostReadinessGenerationIdentity {
  readonly _tag: "HostReadinessGenerationIdentity"
}

interface CurrentGeneration {
  readonly identity: HostReadinessGenerationIdentity
  readonly runtimeTransitionReceiptIdentity: object | undefined
  predecessor: StageWorker | undefined
  worker: StageWorker | undefined
}

interface Supervisor<PartitionError> {
  readonly scope: Scope.Closeable
  readonly fiber: Fiber.Fiber<Exit.Exit<void, PartitionError>>
}

class OuterHostSupervisorEndedDefect extends Error {
  readonly _tag = "OuterHostSupervisorEndedDefect"
  constructor(readonly supervisor: "authentication" | "readiness") {
    super(`The ${supervisor} host supervisor ended without interruption.`)
  }
}

const combineExits = (
  exits: ReadonlyArray<Exit.Exit<void>>,
): Exit.Exit<void> => {
  const causes = exits.filter(Exit.isFailure).map((exit) => exit.cause)
  const [first, ...rest] = causes
  return first === undefined
    ? Exit.void
    : Exit.failCause(
        rest.reduce((combined, cause) => Cause.combine(combined, cause), first),
      )
}

const replayExit = <E>(exit: Exit.Exit<void, E>): Effect.Effect<void, E> =>
  Exit.isSuccess(exit) ? Effect.void : Effect.failCause(exit.cause)

const cleanupExit = <E>(
  exit: Exit.Exit<Exit.Exit<void, E>>,
): Exit.Exit<void> => {
  const task = Exit.isSuccess(exit) ? exit.value : Exit.failCause(exit.cause)
  if (Exit.isSuccess(task)) return Exit.void
  const reasons = task.cause.reasons.filter(Cause.isDieReason)
  return reasons.length === 0
    ? Exit.void
    : Exit.failCause(Cause.fromReasons(reasons))
}

const closeWorker = (worker: StageWorker | undefined): Effect.Effect<void> =>
  worker === undefined ? Effect.void : worker.close

const closeSupervisor = <PartitionError>(
  supervisor: Supervisor<PartitionError>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const closed = yield* Effect.exit(
      Scope.close(supervisor.scope, Exit.interrupt()),
    )
    const task = cleanupExit(yield* Fiber.await(supervisor.fiber))
    return yield* replayExit(combineExits([closed, task]))
  })

export const installHostDriver = <PartitionError, Requirements>(
  controller: OuterClientRuntimeController<PartitionError, Requirements>,
  input: HostDriverInput,
): Effect.Effect<never, PartitionError, Requirements | Scope.Scope> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const transitionPermit = yield* Semaphore.make(1)
      const terminal = yield* Deferred.make<Cause.Cause<PartitionError>>()
      let accepting = true
      let current: CurrentGeneration | undefined

      const failTerminal = (
        cause: Cause.Cause<PartitionError>,
      ): Effect.Effect<void> =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Deferred.succeed(terminal, cause).pipe(Effect.asVoid)

      const isCurrent = (identity: HostReadinessGenerationIdentity): boolean =>
        accepting && current?.identity === identity

      const holdFatal = <A, E extends PartitionError, R>(
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E, R> =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : failTerminal(cause).pipe(Effect.andThen(Effect.never)),
          ),
        )

      const applyOutcome = (
        identity: HostReadinessGenerationIdentity,
        outcome: OuterHostReadinessOutcome,
        complete: Effect.Effect<void>,
        fail: Effect.Effect<void>,
        afterComplete: Effect.Effect<void> = Effect.void,
      ): Effect.Effect<boolean> =>
        transitionPermit.withPermit(
          Effect.suspend(() => {
            if (!isCurrent(identity)) return Effect.succeed(false)
            return outcome._tag === "ready"
              ? Effect.uninterruptibleMask((restoreComplete) =>
                  restoreComplete(complete).pipe(
                    Effect.andThen(afterComplete),
                    Effect.as(true),
                  ),
                )
              : fail.pipe(Effect.as(false))
          }),
        )

      const runGeneration = (
        generation: StrictHostReadinessGeneration,
        identity: HostReadinessGenerationIdentity,
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          const server = yield* generation.server
          const runRuntime = yield* applyOutcome(
            identity,
            server,
            controller.completeServerReadiness,
            controller.failServerReadiness,
          )
          if (!runRuntime) return
          const runtime = yield* generation.runtime
          yield* applyOutcome(
            identity,
            runtime,
            controller.completeRuntimeReadiness,
            controller.failRuntimeReadiness,
            generation.runtimeTransitionReceipt?.commit,
          )
        })

      const startStageWorker = (
        generation: StrictHostReadinessGeneration,
        identity: HostReadinessGenerationIdentity,
      ): Effect.Effect<StageWorker> =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const scope = yield* Scope.make("sequential")
            const fiber = yield* Effect.forkIn(
              Effect.exit(runGeneration(generation, identity)).pipe(
                Effect.flatMap((exit) =>
                  Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                    ? failTerminal(exit.cause).pipe(
                        Effect.andThen(Effect.never),
                      )
                    : Effect.succeed(exit),
                ),
              ),
              scope,
              { uninterruptible: false },
            )
            const completion = yield* Deferred.make<Exit.Exit<void>>()
            let closeStarted = false
            const close = Effect.uninterruptible(
              Effect.suspend(() => {
                if (closeStarted) {
                  return Deferred.await(completion).pipe(
                    Effect.flatMap(replayExit),
                  )
                }
                closeStarted = true
                return Effect.gen(function* () {
                  const closed = yield* Effect.exit(
                    Scope.close(scope, Exit.interrupt()),
                  )
                  const task = cleanupExit(yield* Fiber.await(fiber))
                  const exit = combineExits([closed, task])
                  yield* Deferred.succeed(completion, exit)
                  return yield* replayExit(exit)
                })
              }),
            )
            return { close }
          }),
        )

      const installStageWorker = (
        generation: StrictHostReadinessGeneration,
        identity: HostReadinessGenerationIdentity,
        next: CurrentGeneration,
      ): Effect.Effect<void> =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const worker = yield* startStageWorker(generation, identity)
            const committed = yield* Effect.sync(() => {
              if (!isCurrent(identity)) return false
              next.worker = worker
              return true
            })
            if (!committed) yield* worker.close
          }),
        )

      const onReadinessGeneration = (
        generation: StrictHostReadinessGeneration,
      ): Effect.Effect<void, PartitionError> =>
        transitionPermit.withPermit(
          Effect.gen(function* () {
            if (!accepting) return
            const predecessor = current?.worker ?? current?.predecessor
            const identity: HostReadinessGenerationIdentity = Object.freeze({
              _tag: "HostReadinessGenerationIdentity",
            })
            const next: CurrentGeneration = {
              identity,
              runtimeTransitionReceiptIdentity:
                generation.runtimeTransitionReceipt?.identity,
              predecessor,
              worker: undefined,
            }
            current = next
            const beginning = yield* Effect.exit(
              controller.beginServerReadiness(generation.input),
            )
            const predecessorCleanup = yield* Effect.exit(
              closeWorker(next.predecessor),
            )
            next.predecessor = undefined
            if (Exit.isFailure(beginning)) {
              yield* Effect.failCause(
                Exit.isFailure(predecessorCleanup)
                  ? Cause.combine(beginning.cause, predecessorCleanup.cause)
                  : beginning.cause,
              )
              return
            }
            if (Exit.isFailure(predecessorCleanup)) {
              yield* Effect.failCause(predecessorCleanup.cause)
              return
            }
            if (!isCurrent(identity)) return
            yield* installStageWorker(generation, identity, next)
          }),
        )

      const onAuthenticationEvent = (
        input: StrictHostAuthenticationEvent,
      ): Effect.Effect<void, PartitionError, Requirements> =>
        transitionPermit.withPermit(
          Effect.uninterruptibleMask((restoreOperation) =>
            Effect.gen(function* () {
              if (!accepting) return
              if (
                input.runtimeTransitionReceipt !== undefined &&
                current?.runtimeTransitionReceiptIdentity !==
                  input.runtimeTransitionReceipt.identity
              ) {
                return
              }
              if (
                input.runtimeTransitionReceipt !== undefined &&
                !(yield* input.runtimeTransitionReceipt.claimDelivery)
              ) {
                return
              }
              const event = input.event
              const operation =
                event._tag === "authentication-required"
                  ? controller.requireAuthentication
                  : event._tag === "authentication-failed"
                    ? controller.failAuthentication
                    : controller.admitAccount(event.input)
              const operationExit = yield* Effect.exit(
                restoreOperation(operation),
              )
              if (input.terminalCause !== undefined) {
                if (
                  Exit.isFailure(operationExit) &&
                  !Cause.hasInterruptsOnly(operationExit.cause)
                ) {
                  yield* Effect.failCause(
                    Cause.combine(input.terminalCause, operationExit.cause),
                  )
                }
                yield* Effect.failCause(input.terminalCause)
              }
              yield* replayExit(operationExit)
            }),
          ),
        )

      const startSupervisor = (
        name: "authentication" | "readiness",
        run: Effect.Effect<void, PartitionError, Requirements>,
      ): Effect.Effect<Supervisor<PartitionError>, never, Requirements> =>
        Effect.gen(function* () {
          const scope = yield* Scope.make("sequential")
          const fiber = yield* Effect.forkIn(
            Effect.exit(run).pipe(
              Effect.flatMap((exit) =>
                Exit.isFailure(exit)
                  ? failTerminal(exit.cause).pipe(Effect.andThen(Effect.never))
                  : failTerminal(
                      Cause.die(new OuterHostSupervisorEndedDefect(name)),
                    ).pipe(Effect.andThen(Effect.never)),
              ),
            ),
            scope,
            { uninterruptible: false },
          )
          return { scope, fiber }
        })

      const readiness = yield* startSupervisor(
        "readiness",
        Stream.runForEach(input.readiness, (generation) =>
          holdFatal(onReadinessGeneration(generation)),
        ),
      )
      const authentication = yield* startSupervisor(
        "authentication",
        Stream.runForEach(input.authentication, (event) =>
          holdFatal(onAuthenticationEvent(event)),
        ),
      )

      const close = Effect.uninterruptible(
        Effect.gen(function* () {
          const stages = yield* Effect.sync(() => {
            accepting = false
            const workers = [current?.worker, current?.predecessor].filter(
              (worker): worker is StageWorker => worker !== undefined,
            )
            current = undefined
            return [...new Set(workers)]
          })
          const stageExits = yield* Effect.forEach(
            stages,
            (stage) => Effect.exit(stage.close),
            { concurrency: 1 },
          )
          const readinessExit = yield* Effect.exit(closeSupervisor(readiness))
          const authenticationExit = yield* Effect.exit(
            closeSupervisor(authentication),
          )
          return yield* replayExit(
            combineExits([...stageExits, readinessExit, authenticationExit]),
          )
        }),
      )

      const owner = {
        awaitTerminal: Deferred.await(terminal).pipe(
          Effect.flatMap(Effect.failCause),
        ),
        close,
      }
      const body = yield* Effect.exit(restore(owner.awaitTerminal))
      const cleanup = yield* Effect.exit(owner.close)
      if (Exit.isFailure(body)) {
        if (Exit.isFailure(cleanup)) {
          return yield* Effect.failCause(
            Cause.hasInterruptsOnly(body.cause)
              ? cleanup.cause
              : Cause.combine(body.cause, cleanup.cause),
          )
        }
        return yield* Effect.failCause(body.cause)
      }
      if (Exit.isFailure(cleanup)) {
        return yield* Effect.failCause(cleanup.cause)
      }
      return yield* Effect.never
    }),
  )
