import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Result,
  Schema,
  Scope,
  Semaphore,
} from "effect"

import {
  type ActionDefinition,
  type ActionExecutionId,
  ActionExecutionIdSchema,
  ActionExecutionStateSchema,
  type ActionRequiredServices,
} from "#contracts/action"
import type { Projection } from "#contracts/projection"
import type { ActionDefinitionInspection } from "#internal/action-definition"
import type { ActionViewStateTransitionExecution } from "#internal/action-view-state-transition"
import {
  makeActionSuccessFactBatch,
  type ResourceRefreshPort,
} from "#internal/action-fact-admission"
import type {
  ActionDiagnosticPublication,
  ActionExecutionDiagnosticCapability,
} from "#internal/action-diagnostics"
import {
  makeActionExecutionProjection,
  type ActionExecutionProjection,
} from "#internal/action-execution"
import type { ProjectionDiagnosticPublication } from "#internal/projection-diagnostics"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type RedactedDataCodec = Schema.Codec<{ readonly redacted: true }, unknown>
type ServiceTags = ReadonlyArray<Context.Service.Any>

const ACTION_OWNER_CAPACITY = 16

export type ActionDispatchCompletion<Success, Failure, Presentation> =
  | {
      readonly _tag: "succeeded"
      readonly executionId: ActionExecutionId
      readonly value: Success
    }
  | {
      readonly _tag: "expected-failure"
      readonly executionId: ActionExecutionId
      readonly failure: Failure
      readonly presentation: Presentation
    }
  | { readonly _tag: "dropped" }
  | { readonly _tag: "replaced" }
  | { readonly _tag: "closed" }

export interface ActionDefectRecipient {
  readonly offer: (cause: Cause.Cause<never>) => Effect.Effect<void>
}

type OwnerPhase = "open" | "closing" | "closed"
type CancellationReason = "caller" | "replaced" | "closed"
type ActionAdmissionSettlement = "owned" | "dropped" | "closed"
type ActionDefectCustody = "surface" | "caller"

interface PendingActionAdmission {
  readonly settlement: Deferred.Deferred<Exit.Exit<ActionAdmissionSettlement>>
  readonly fiber: Fiber.Fiber<void>
  phase: "pending" | "settled"
}

interface ErasedJob {
  readonly id: ActionExecutionId
  readonly admissionOrder: number
  readonly canonicalKey: string | undefined
  readonly cancellation: Deferred.Deferred<CancellationReason>
  readonly defectCustody: ActionDefectCustody
  phase: "queued" | "active" | "retired"
  fiber: Fiber.Fiber<unknown> | undefined
}

export interface ActionOwnerCensus {
  readonly phase: OwnerPhase
  readonly active: number
  readonly queued: number
  readonly executions: number
  readonly keyedLanes: number
  readonly nextExecutionId: number
}

const revalidate = <Codec extends ContextFreeCodec>(
  codec: Codec,
  value: Codec["Type"],
): Codec["Type"] => {
  const encoded = Schema.encodeSync(codec)(value, {
    onExcessProperty: "error",
  })
  return Schema.decodeUnknownSync(codec)(encoded, {
    onExcessProperty: "error",
  })
}

const combineCauses = (
  causes: ReadonlyArray<Cause.Cause<never>>,
): Cause.Cause<never> | undefined => {
  const [first, ...rest] = causes
  return first === undefined
    ? undefined
    : rest.reduce((combined, cause) => Cause.combine(combined, cause), first)
}

const promoteToDefectCause = <E>(cause: Cause.Cause<E>): Cause.Cause<never> =>
  // SAFETY: Composite execution failures are routed as defects here, preserving Cause structure while closing the recoverable Action failure channel.
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Composite/defect execution Causes leave the typed Action failure channel at this boundary without changing their structure.
  cause as Cause.Cause<never>

export class ActionOwner<
  Input extends ContextFreeCodec,
  Success extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends ContextFreeCodec,
  Diagnostics extends RedactedDataCodec,
  FailurePresentation extends ContextFreeCodec,
  Idempotency extends ContextFreeCodec,
  OutcomeFact extends ContextFreeCodec = never,
> {
  readonly #definition: ActionDefinition<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  >
  readonly #inspection: ActionDefinitionInspection<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  >
  readonly #refreshPort: ResourceRefreshPort | undefined
  readonly #diagnostics: ActionDiagnosticPublication
  readonly #defects: ActionDefectRecipient
  readonly #execution: ActionExecutionProjection<
    Success,
    Failure,
    FailurePresentation
  >
  readonly #permit: Semaphore.Semaphore
  readonly #capacity: Semaphore.Semaphore
  readonly #serialLane: Semaphore.Semaphore
  readonly #keyedLanes = new Map<string, Semaphore.Semaphore>()
  readonly #scope: Scope.Closeable
  readonly #closeCompletion: Deferred.Deferred<Exit.Exit<void>>
  readonly #viewStateTransition: ActionViewStateTransitionExecution | undefined
  readonly #jobs = new Map<ActionExecutionId, ErasedJob>()
  readonly #admissionOrder = new Set<ErasedJob>()
  readonly #pendingAdmissions = new Set<PendingActionAdmission>()
  #phase: OwnerPhase = "open"
  #nextExecutionId = 1
  #nextAdmissionOrder = 0
  #dropAdmissionClaimed = false

  constructor(options: {
    readonly definition: ActionDefinition<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >
    readonly inspection: ActionDefinitionInspection<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >
    readonly refreshPort?: ResourceRefreshPort | undefined
    readonly diagnostics: ActionDiagnosticPublication
    readonly defects: ActionDefectRecipient
    readonly execution: ActionExecutionProjection<
      Success,
      Failure,
      FailurePresentation
    >
    readonly permit: Semaphore.Semaphore
    readonly capacity: Semaphore.Semaphore
    readonly serialLane: Semaphore.Semaphore
    readonly scope: Scope.Closeable
    readonly closeCompletion: Deferred.Deferred<Exit.Exit<void>>
    readonly viewStateTransition?:
      | ActionViewStateTransitionExecution
      | undefined
  }) {
    this.#definition = options.definition
    this.#inspection = options.inspection
    this.#refreshPort = options.refreshPort
    this.#diagnostics = options.diagnostics
    this.#defects = options.defects
    this.#execution = options.execution
    this.#permit = options.permit
    this.#capacity = options.capacity
    this.#serialLane = options.serialLane
    this.#scope = options.scope
    this.#closeCompletion = options.closeCompletion
    this.#viewStateTransition = options.viewStateTransition
  }

  get projection(): Projection<
    ReturnType<
      typeof ActionExecutionStateSchema<Success, Failure, FailurePresentation>
    >
  > {
    return this.#execution.projection
  }

  dispatch(
    input: Input["Type"],
    canonicalKey: string | undefined,
    context: Context.Context<ActionRequiredServices<Requires>>,
  ): Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >
  > {
    return this.#dispatch(input, canonicalKey, context, "surface", true)
  }

  dispatchDelegated(
    input: Input["Type"],
    canonicalKey: string | undefined,
    context: Context.Context<ActionRequiredServices<Requires>>,
  ): Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >
  > {
    return this.#dispatch(input, canonicalKey, context, "caller", false)
  }

  #dispatch(
    input: Input["Type"],
    canonicalKey: string | undefined,
    context: Context.Context<ActionRequiredServices<Requires>>,
    defectCustody: ActionDefectCustody,
    enableViewStateTransition: boolean,
    settlement?: Deferred.Deferred<Exit.Exit<ActionAdmissionSettlement>>,
  ): Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >
  > {
    if (this.#inspection.concurrency.policy === "drop-while-running") {
      return this.#dispatchDrop(
        input,
        context,
        defectCustody,
        enableViewStateTransition,
        settlement,
      )
    }
    if (this.#inspection.concurrency.policy === "replace") {
      return this.#dispatchReplace(
        input,
        context,
        defectCustody,
        enableViewStateTransition,
        settlement,
      )
    }
    return this.#capacity.withPermit(
      this.#admitAndRun(
        input,
        canonicalKey,
        context,
        defectCustody,
        enableViewStateTransition,
        "ordinary",
        settlement,
      ),
    )
  }

  admit(
    input: Input["Type"],
    canonicalKey: string | undefined,
    context: Context.Context<ActionRequiredServices<Requires>>,
  ): Effect.Effect<void> {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen({ self: this }, function* () {
        const settlement =
          yield* Deferred.make<Exit.Exit<ActionAdmissionSettlement>>()
        const start = yield* Deferred.make<void>()
        const request = this.#dispatch(
          input,
          canonicalKey,
          context,
          "surface",
          true,
          settlement,
        ).pipe(
          Effect.onExit((exit) =>
            this.#settleAdmissionExit(
              settlement,
              Exit.isFailure(exit)
                ? Exit.failCause(exit.cause)
                : Exit.succeed(
                    exit.value._tag === "dropped"
                      ? "dropped"
                      : exit.value._tag === "closed"
                        ? "closed"
                        : "owned",
                  ),
            ),
          ),
          Effect.asVoid,
        )
        const pending = yield* this.#permit.withPermit(
          Effect.gen({ self: this }, function* () {
            if (this.#phase !== "open") return undefined
            const fiber = yield* Effect.forkIn(
              Deferred.await(start).pipe(Effect.andThen(request)),
              this.#scope,
            )
            const pending: PendingActionAdmission = {
              settlement,
              fiber,
              phase: "pending",
            }
            this.#pendingAdmissions.add(pending)
            yield* Deferred.succeed(start, undefined)
            return pending
          }),
        )
        if (pending !== undefined) {
          yield* restore(Deferred.await(settlement)).pipe(
            Effect.onInterrupt(() => this.#interruptPendingAdmission(pending)),
            Effect.flatMap((admission) =>
              Exit.isFailure(admission)
                ? Effect.failCause(admission.cause)
                : Effect.void,
            ),
            Effect.ensuring(
              this.#permit.withPermit(
                Effect.sync(() => {
                  this.#pendingAdmissions.delete(pending)
                }),
              ),
            ),
          )
        }
      }),
    )
  }

  get inspect(): Effect.Effect<ActionOwnerCensus> {
    return this.#permit.withPermit(
      Effect.sync(() => ({
        phase: this.#phase,
        active: [...this.#jobs.values()].filter((job) => job.phase === "active")
          .length,
        queued: [...this.#jobs.values()].filter((job) => job.phase === "queued")
          .length,
        executions: this.#jobs.size,
        keyedLanes: this.#keyedLanes.size,
        nextExecutionId: this.#nextExecutionId,
      })),
    )
  }

  get close(): Effect.Effect<void> {
    return Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const pendingAdmissions = yield* this.#permit.withPermit(
          Effect.gen({ self: this }, function* () {
            if (this.#phase !== "open") return undefined
            this.#phase = "closing"
            this.#dropAdmissionClaimed = false
            const pendingAdmissions = [...this.#pendingAdmissions].filter(
              (pending) => pending.phase === "pending",
            )
            const closedAdmission =
              Exit.succeed<ActionAdmissionSettlement>("closed")
            for (const pending of pendingAdmissions) {
              pending.phase = "settled"
              Deferred.doneUnsafe(
                pending.settlement,
                Effect.succeed(closedAdmission),
              )
            }
            return pendingAdmissions
          }),
        )
        if (pendingAdmissions === undefined) {
          const completion = yield* Deferred.await(this.#closeCompletion)
          if (Exit.isFailure(completion)) {
            yield* Effect.failCause(completion.cause)
          }
          return
        }

        const pendingExits = yield* Effect.forEach(
          pendingAdmissions,
          (admission) =>
            Fiber.interrupt(admission.fiber).pipe(
              Effect.andThen(Fiber.await(admission.fiber)),
            ),
        )
        const pendingCauseOffers = yield* Effect.forEach(pendingExits, (exit) =>
          Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
            ? Effect.exit(this.#defects.offer(exit.cause))
            : Effect.succeed(Exit.void),
        )
        yield* this.#permit.withPermit(
          Effect.sync(() => {
            for (const pending of pendingAdmissions) {
              this.#pendingAdmissions.delete(pending)
            }
          }),
        )

        const activeJobs = [...this.#admissionOrder]
        yield* Effect.forEach(
          activeJobs,
          (job) => Deferred.succeed(job.cancellation, "closed"),
          { discard: true },
        )
        const exits = yield* Effect.forEach(activeJobs, (job) =>
          job.fiber === undefined
            ? Effect.succeed(Exit.void)
            : Fiber.await(job.fiber),
        )
        const projectionExit = yield* Effect.exit(this.#execution.retire)
        const scopeExit = yield* Effect.exit(
          Scope.close(this.#scope, Exit.void),
        )
        const causes: Array<Cause.Cause<never>> = [
          ...pendingCauseOffers.flatMap((exit) =>
            Exit.isFailure(exit) ? [exit.cause] : [],
          ),
          ...exits.flatMap((exit, index) =>
            Exit.isFailure(exit) &&
            !Cause.hasInterruptsOnly(exit.cause) &&
            activeJobs[index]?.defectCustody === "surface"
              ? [exit.cause]
              : [],
          ),
          ...(Exit.isFailure(projectionExit) ? [projectionExit.cause] : []),
          ...(Exit.isFailure(scopeExit) ? [scopeExit.cause] : []),
        ]
        const cause = combineCauses(causes)
        const completion =
          cause === undefined ? Exit.void : Exit.failCause(cause)
        yield* this.#permit.withPermit(
          Effect.sync(() => {
            this.#phase = "closed"
            this.#jobs.clear()
            this.#admissionOrder.clear()
            this.#keyedLanes.clear()
            this.#pendingAdmissions.clear()
          }),
        )
        yield* Deferred.succeed(this.#closeCompletion, completion)
        if (Exit.isFailure(completion)) {
          yield* Effect.failCause(completion.cause)
        }
      }),
    )
  }

  #dispatchDrop(
    input: Input["Type"],
    context: Context.Context<ActionRequiredServices<Requires>>,
    defectCustody: ActionDefectCustody,
    enableViewStateTransition: boolean,
    settlement?: Deferred.Deferred<Exit.Exit<ActionAdmissionSettlement>>,
  ): Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >
  > {
    return Effect.gen({ self: this }, function* () {
      const decision = yield* this.#permit.withPermit(
        Effect.sync(() => {
          if (this.#phase !== "open") return "closed" as const
          if (this.#dropAdmissionClaimed || this.#jobs.size > 0) {
            return "dropped" as const
          }
          this.#dropAdmissionClaimed = true
          return "admitted" as const
        }),
      )
      if (decision === "closed") {
        yield* this.#settleAdmission(settlement, "closed")
        return { _tag: "closed" as const }
      }
      if (decision === "dropped") {
        yield* this.#diagnostics.emitDropped
        yield* this.#settleAdmission(settlement, "dropped")
        return { _tag: "dropped" as const }
      }
      return yield* this.#admitAndRun(
        input,
        undefined,
        context,
        defectCustody,
        enableViewStateTransition,
        "ordinary",
        settlement,
      ).pipe(
        Effect.ensuring(
          this.#permit.withPermit(
            Effect.sync(() => {
              this.#dropAdmissionClaimed = false
            }),
          ),
        ),
      )
    })
  }

  #dispatchReplace(
    input: Input["Type"],
    context: Context.Context<ActionRequiredServices<Requires>>,
    defectCustody: ActionDefectCustody,
    enableViewStateTransition: boolean,
    settlement?: Deferred.Deferred<Exit.Exit<ActionAdmissionSettlement>>,
  ): Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >
  > {
    return this.#capacity.withPermit(
      this.#admitAndRun(
        input,
        undefined,
        context,
        defectCustody,
        enableViewStateTransition,
        "replace",
        settlement,
      ),
    )
  }

  #admitAndRun(
    input: Input["Type"],
    canonicalKey: string | undefined,
    context: Context.Context<ActionRequiredServices<Requires>>,
    defectCustody: ActionDefectCustody,
    enableViewStateTransition: boolean,
    mode: "ordinary" | "replace" = "ordinary",
    settlement?: Deferred.Deferred<Exit.Exit<ActionAdmissionSettlement>>,
  ): Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >
  > {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen({ self: this }, function* () {
        const diagnosticScope = yield* Scope.make("sequential")
        const taskScope = yield* Scope.make("sequential")
        const capabilityExit = yield* Effect.exit(
          restore(
            Scope.provide(diagnosticScope)(this.#diagnostics.issueExecution),
          ),
        )
        if (Exit.isFailure(capabilityExit)) {
          const taskExit = yield* Effect.exit(
            Scope.close(taskScope, capabilityExit),
          )
          const diagnosticExit = yield* Effect.exit(
            Scope.close(diagnosticScope, capabilityExit),
          )
          const cause = combineCauses([
            promoteToDefectCause(capabilityExit.cause),
            ...(Exit.isFailure(taskExit) ? [taskExit.cause] : []),
            ...(Exit.isFailure(diagnosticExit) ? [diagnosticExit.cause] : []),
          ])
          return yield* Effect.failCause(
            cause ?? promoteToDefectCause(capabilityExit.cause),
          )
        }
        const capability = capabilityExit.value
        const cancellation = yield* Deferred.make<CancellationReason>()
        const start = yield* Deferred.make<void>()
        const job = yield* this.#permit.withPermit(
          Effect.gen({ self: this }, function* () {
            if (this.#phase !== "open") {
              yield* Scope.close(diagnosticScope, Exit.void)
              yield* Scope.close(taskScope, Exit.void)
              return undefined
            }
            if (this.#nextExecutionId > Number.MAX_SAFE_INTEGER) {
              return yield* Effect.die("Action execution identifier exhausted.")
            }
            const id = Schema.decodeUnknownSync(ActionExecutionIdSchema)(
              this.#nextExecutionId,
            )
            this.#nextExecutionId += 1
            const admitted: ErasedJob = {
              id,
              admissionOrder: this.#nextAdmissionOrder++,
              canonicalKey,
              cancellation,
              defectCustody,
              phase: "queued",
              fiber: undefined,
            }
            const replaced = mode === "replace" ? [...this.#jobs.values()] : []
            for (const prior of replaced) {
              if (prior.phase === "queued") {
                yield* this.#execution.transition({
                  _tag: "retired",
                  executionId: prior.id,
                })
                prior.phase = "retired"
                this.#jobs.delete(prior.id)
                this.#admissionOrder.delete(prior)
              }
              yield* Deferred.succeed(prior.cancellation, "replaced")
            }
            this.#jobs.set(id, admitted)
            this.#admissionOrder.add(admitted)
            yield* this.#execution.transition({
              _tag: "enqueued",
              executionId: id,
            })
            yield* this.#diagnostics.emitAdmitted(capability)
            const runner = Deferred.await(start).pipe(
              Effect.andThen(
                this.#runJob({
                  job: admitted,
                  input,
                  canonicalKey,
                  context,
                  capability,
                  diagnosticScope,
                  taskScope,
                  defectCustody,
                  enableViewStateTransition,
                }),
              ),
            )
            const fiber = yield* Effect.forkIn(runner, this.#scope)
            admitted.fiber = fiber
            yield* this.#settleAdmission(settlement, "owned")
            yield* Deferred.succeed(start, undefined)
            return { admitted, fiber }
          }),
        )
        if (job === undefined) {
          yield* this.#settleAdmission(settlement, "closed")
          return { _tag: "closed" as const }
        }

        return yield* restore(Fiber.join(job.fiber)).pipe(
          Effect.onInterrupt(() =>
            Deferred.succeed(job.admitted.cancellation, "caller").pipe(
              Effect.andThen(Fiber.await(job.fiber)),
              Effect.asVoid,
            ),
          ),
        )
      }),
    )
  }

  #runJob(options: {
    readonly job: ErasedJob
    readonly input: Input["Type"]
    readonly canonicalKey: string | undefined
    readonly context: Context.Context<ActionRequiredServices<Requires>>
    readonly capability: ActionExecutionDiagnosticCapability
    readonly diagnosticScope: Scope.Closeable
    readonly taskScope: Scope.Closeable
    readonly defectCustody: ActionDefectCustody
    readonly enableViewStateTransition: boolean
  }): Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >
  > {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen({ self: this }, function* () {
        const lane = this.#laneFor(options.canonicalKey)
        let acquired = false
        const preCancelled = yield* Deferred.poll(options.job.cancellation)
        const laneResult = Option.isSome(preCancelled)
          ? {
              _tag: "cancelled" as const,
              reason: yield* preCancelled.value,
            }
          : yield* restore(
              Effect.raceFirst(
                Deferred.await(options.job.cancellation).pipe(
                  Effect.map((reason) => ({
                    _tag: "cancelled" as const,
                    reason,
                  })),
                ),
                lane.take(1).pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      acquired = true
                    }),
                  ),
                  Effect.as({ _tag: "acquired" as const }),
                ),
              ),
            )
        const postAcquireCancel =
          laneResult._tag === "acquired"
            ? yield* Deferred.poll(options.job.cancellation)
            : Option.none()
        const executionResult =
          laneResult._tag === "cancelled"
            ? laneResult
            : Option.isSome(postAcquireCancel)
              ? {
                  _tag: "cancelled" as const,
                  reason: yield* postAcquireCancel.value,
                }
              : yield* restore(
                  Effect.raceFirst(
                    Deferred.await(options.job.cancellation).pipe(
                      Effect.map((reason) => ({
                        _tag: "cancelled" as const,
                        reason,
                      })),
                    ),
                    Effect.exit(this.#execute(options)).pipe(
                      Effect.map((exit) => ({
                        _tag: "execution" as const,
                        exit,
                      })),
                    ),
                  ),
                )
        let completion:
          | ActionDispatchCompletion<
              Success["Type"],
              Failure["Type"],
              FailurePresentation["Type"]
            >
          | undefined
        let defectCause: Cause.Cause<never> | undefined
        let scopeExit: Exit.Exit<unknown, unknown> = Exit.void
        let terminal: Effect.Effect<unknown> = Effect.void
        if (executionResult._tag === "cancelled") {
          terminal = this.#diagnostics.emitTerminal(
            options.capability,
            "action-execution-interrupted",
          )
          completion = {
            _tag: executionResult.reason === "replaced" ? "replaced" : "closed",
          }
        } else {
          scopeExit = executionResult.exit
          if (Exit.isSuccess(executionResult.exit)) {
            completion = executionResult.exit.value
          } else if (Cause.hasInterruptsOnly(executionResult.exit.cause)) {
            terminal = this.#diagnostics.emitTerminal(
              options.capability,
              "action-execution-interrupted",
            )
            completion = { _tag: "closed" }
          } else {
            defectCause = promoteToDefectCause(executionResult.exit.cause)
            terminal = this.#diagnostics.emitTerminal(
              options.capability,
              "action-execution-defected",
            )
          }
        }

        const terminalExit = yield* Effect.exit(terminal)
        const retireExit = yield* Effect.exit(
          Effect.suspend(() => {
            const snapshot = this.#execution.projection.getSnapshot().value
            return snapshot.active.includes(options.job.id) ||
              snapshot.queued.includes(options.job.id)
              ? this.#execution.transition({
                  _tag: "retired",
                  executionId: options.job.id,
                })
              : Effect.void
          }),
        )
        const taskExit = yield* Effect.exit(
          Scope.close(options.taskScope, scopeExit),
        )
        const releasedExit = yield* Effect.exit(
          this.#diagnostics.emitReleased(options.capability),
        )
        const diagnosticExit = yield* Effect.exit(
          Scope.close(options.diagnosticScope, scopeExit),
        )
        yield* this.#permit.withPermit(
          Effect.sync(() => {
            this.#jobs.delete(options.job.id)
            this.#admissionOrder.delete(options.job)
            if (
              options.canonicalKey !== undefined &&
              ![...this.#jobs.values()].some(
                (job) => job.canonicalKey === options.canonicalKey,
              )
            ) {
              this.#keyedLanes.delete(options.canonicalKey)
            }
          }),
        )
        const laneExit = acquired
          ? yield* Effect.exit(lane.release(1).pipe(Effect.asVoid))
          : Exit.void
        const cleanupCause = combineCauses([
          ...(defectCause === undefined ? [] : [defectCause]),
          ...(Exit.isFailure(terminalExit) ? [terminalExit.cause] : []),
          ...(Exit.isFailure(retireExit) ? [retireExit.cause] : []),
          ...(Exit.isFailure(taskExit) ? [taskExit.cause] : []),
          ...(Exit.isFailure(releasedExit) ? [releasedExit.cause] : []),
          ...(Exit.isFailure(diagnosticExit) ? [diagnosticExit.cause] : []),
          ...(Exit.isFailure(laneExit) ? [laneExit.cause] : []),
        ])
        if (cleanupCause !== undefined) {
          if (options.defectCustody === "surface") {
            yield* this.#defects.offer(cleanupCause)
          }
          return yield* Effect.failCause(cleanupCause)
        }
        return completion ?? { _tag: "closed" }
      }),
    )
  }

  #settleAdmission(
    settlement:
      | Deferred.Deferred<Exit.Exit<ActionAdmissionSettlement>>
      | undefined,
    value: ActionAdmissionSettlement,
  ): Effect.Effect<void> {
    return settlement === undefined
      ? Effect.void
      : this.#settleAdmissionExit(settlement, Exit.succeed(value))
  }

  #settleAdmissionExit(
    settlement: Deferred.Deferred<Exit.Exit<ActionAdmissionSettlement>>,
    exit: Exit.Exit<ActionAdmissionSettlement>,
  ): Effect.Effect<void> {
    return Effect.sync(() => {
      for (const pending of this.#pendingAdmissions) {
        if (pending.settlement !== settlement) continue
        pending.phase = "settled"
        break
      }
      Deferred.doneUnsafe(settlement, Effect.succeed(exit))
    })
  }

  #interruptPendingAdmission(
    pending: PendingActionAdmission,
  ): Effect.Effect<void> {
    return Fiber.interrupt(pending.fiber).pipe(
      Effect.andThen(Fiber.await(pending.fiber)),
      Effect.flatMap((exit) =>
        Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
          ? this.#defects.offer(exit.cause)
          : Effect.void,
      ),
    )
  }

  #execute(options: {
    readonly job: ErasedJob
    readonly input: Input["Type"]
    readonly context: Context.Context<ActionRequiredServices<Requires>>
    readonly capability: ActionExecutionDiagnosticCapability
    readonly taskScope: Scope.Closeable
    readonly enableViewStateTransition: boolean
  }): Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >
  > {
    return Effect.gen({ self: this }, function* () {
      const idempotency =
        this.#inspection.idempotency === undefined
          ? undefined
          : revalidate(
              this.#inspection.idempotency.codec,
              this.#inspection.idempotency.select(options.input),
            )
      yield* this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          if (options.job.phase !== "queued") {
            yield* Effect.die(
              "Only a queued Action execution can enter its active lane.",
            )
          }
          options.job.phase = "active"
          yield* this.#execution.transition({
            _tag: "started",
            executionId: options.job.id,
          })
          yield* this.#diagnostics.emitStarted(options.capability)
        }),
      )
      // SAFETY: The nominal definition inspection and its idempotency discriminant determine the exact private run input variant.
      // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The definition inspection discriminates the private run input by the same idempotency declaration.
      const runInput = (
        this.#inspection.idempotency === undefined
          ? { input: options.input }
          : { input: options.input, idempotency }
      ) as Parameters<
        ActionDefinitionInspection<
          Input,
          Success,
          Failure,
          Requires,
          Key,
          Diagnostics,
          FailurePresentation,
          Idempotency,
          OutcomeFact
        >["run"]
      >[0]
      const executable = Scope.provide(options.taskScope)(
        Effect.provide(this.#inspection.run(runInput), options.context),
      )
      const runExit = yield* Effect.exit(
        options.enableViewStateTransition &&
          this.#viewStateTransition !== undefined
          ? this.#viewStateTransition.run(executable)
          : executable,
      )
      if (Exit.isSuccess(runExit)) {
        const value = revalidate(this.#definition.success, runExit.value)
        const mapped = this.#inspection.diagnostics.map(Result.succeed(value))
        revalidate(this.#inspection.diagnostics.codec, mapped)
        const outcomeFacts = this.#inspection.outcomeFacts
        if (outcomeFacts !== undefined) {
          const batch = makeActionSuccessFactBatch({
            actionId: this.#definition.id,
            outcomeFacts,
            success: value,
          })
          const port = this.#refreshPort
          if (port === undefined) {
            return yield* Effect.die(
              "Action outcome facts require the partition Resource refresh port.",
            )
          }
          yield* port.admit(batch)
        }
        yield* this.#execution.transition({
          _tag: "succeeded",
          executionId: options.job.id,
          value,
        })
        yield* this.#diagnostics.emitTerminal(
          options.capability,
          "action-execution-succeeded",
        )
        return { _tag: "succeeded", executionId: options.job.id, value }
      }
      const [reason] = runExit.cause.reasons
      if (
        runExit.cause.reasons.length !== 1 ||
        reason === undefined ||
        !Cause.isFailReason(reason)
      ) {
        return yield* Effect.failCause(promoteToDefectCause(runExit.cause))
      }
      const failure = revalidate(this.#definition.failure, reason.error)
      const presentation = revalidate(
        this.#inspection.failurePresentation.codec,
        this.#inspection.failurePresentation.map(failure),
      )
      const mapped = this.#inspection.diagnostics.map(Result.fail(failure))
      revalidate(this.#inspection.diagnostics.codec, mapped)
      yield* this.#execution.transition({
        _tag: "expected-failure",
        executionId: options.job.id,
        failure,
        presentation,
      })
      yield* this.#diagnostics.emitTerminal(
        options.capability,
        "action-execution-expected-failure",
      )
      return {
        _tag: "expected-failure",
        executionId: options.job.id,
        failure,
        presentation,
      }
    })
  }

  #laneFor(canonicalKey: string | undefined): Semaphore.Semaphore {
    switch (this.#inspection.concurrency.policy) {
      case "parallel":
      case "drop-while-running":
        return Semaphore.makeUnsafe(1)
      case "replace":
      case "serialize":
        return this.#serialLane
      case "serialize-by-key": {
        if (canonicalKey === undefined) {
          throw new Error("Keyed Action execution requires a canonical key.")
        }
        const current = this.#keyedLanes.get(canonicalKey)
        if (current !== undefined) return current
        const lane = Semaphore.makeUnsafe(1)
        this.#keyedLanes.set(canonicalKey, lane)
        return lane
      }
    }
    throw new Error("Unknown Action concurrency policy.")
  }
}

export const makeActionOwner = <
  Input extends ContextFreeCodec,
  Success extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends ContextFreeCodec,
  Diagnostics extends RedactedDataCodec,
  FailurePresentation extends ContextFreeCodec,
  Idempotency extends ContextFreeCodec,
  OutcomeFact extends ContextFreeCodec = never,
>(options: {
  readonly definition: ActionDefinition<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  >
  readonly inspection: ActionDefinitionInspection<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  >
  readonly refreshPort?: ResourceRefreshPort | undefined
  readonly diagnostics: ActionDiagnosticPublication
  readonly projectionDiagnostics?: ProjectionDiagnosticPublication
  readonly defects: ActionDefectRecipient
  readonly viewStateTransition?: ActionViewStateTransitionExecution | undefined
}): Effect.Effect<
  ActionOwner<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  >
> =>
  Effect.gen(function* () {
    const execution = yield* makeActionExecutionProjection({
      id: `action:${options.definition.id}`,
      success: options.definition.success,
      failure: options.definition.failure,
      presentation: options.definition.failurePresentation.codec,
      diagnostics: options.projectionDiagnostics,
    })
    return new ActionOwner({
      ...options,
      execution,
      permit: yield* Semaphore.make(1),
      capacity: yield* Semaphore.make(ACTION_OWNER_CAPACITY),
      serialLane: yield* Semaphore.make(1),
      scope: yield* Scope.make("sequential"),
      closeCompletion: yield* Deferred.make<Exit.Exit<void>>(),
    })
  })
