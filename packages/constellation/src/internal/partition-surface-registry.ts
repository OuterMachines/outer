import {
  Cause,
  Deferred,
  Effect,
  Equal,
  Exit,
  Fiber,
  Option,
  Queue,
  Ref,
  Scope,
  Semaphore,
} from "effect"

import type {
  PartitionDiagnosticHandle,
  SurfaceScopeDiagnosticHandle,
} from "#contracts/diagnostics"
import type {
  SurfaceActivity,
  SurfaceOccurrenceKey,
  SurfaceReleaseReason,
  SurfaceResidence,
} from "#contracts/surface"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import type { ActionDefinition, ActionDefinitionId } from "#contracts/action"
import type { ResourceDefinitionId } from "#contracts/resource"
import type { ActionDiagnosticPublication } from "#internal/action-diagnostics"
import type { ResourceRefreshPort } from "#internal/action-fact-admission"
import type {
  DiagnosticRuntime,
  PartitionDiagnosticCapability,
  SurfaceContainedDefectOrigin,
  SurfaceDiagnosticPublication,
  SurfaceScopeDiagnosticCapability,
  SurfaceTerminalReason,
} from "#internal/diagnostic-runtime"
import type {
  ResourceDiagnosticMode,
  ResourceDiagnosticPublication,
} from "#internal/resource-diagnostics"
import type { ProjectionDiagnosticPublication } from "#internal/projection-diagnostics"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import type {
  RouteOccurrenceDiagnosticCapability,
  RouteOccurrenceDiagnosticPublication,
} from "#internal/route-occurrence-diagnostics"
import {
  type CommandRegistrationActionAdmission,
  type CommandRegistrationInput,
  type CommandRegistrationReceipt,
  type CommandRegistrationRegistry,
  makeCommandRegistrationRegistry,
} from "#internal/command-registration"
import type { CommandDefinition } from "#contracts/registration"

type SurfaceOwnerState =
  | {
      readonly phase: "provisional" | "resident"
      readonly activity: SurfaceActivity
    }
  | { readonly phase: "terminal"; readonly reason: SurfaceReleaseReason }
  | { readonly phase: "abandoned" }

export interface SurfaceDefectRecipient {
  readonly offer: (cause: Cause.Cause<never>) => Effect.Effect<void>
  readonly take: Effect.Effect<Cause.Cause<never>>
  readonly pending: Effect.Effect<number>
}

interface SurfaceDefectRecipientOwner extends SurfaceDefectRecipient {
  readonly close: Effect.Effect<void>
}

const makeSurfaceDefectRecipient =
  (): Effect.Effect<SurfaceDefectRecipientOwner> =>
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<Cause.Cause<never>>()
      const permit = yield* Semaphore.make(1)
      const open = yield* Ref.make(true)
      return {
        offer: (cause) =>
          permit.withPermit(
            Ref.get(open).pipe(
              Effect.flatMap((accepting) =>
                accepting
                  ? Queue.offer(queue, cause).pipe(Effect.asVoid)
                  : Effect.failCause(cause),
              ),
            ),
          ),
        take: Queue.take(queue),
        pending: Queue.size(queue),
        close: permit.withPermit(
          Ref.set(open, false).pipe(Effect.andThen(Queue.shutdown(queue))),
        ),
      }
    })

const residenceFromState = (
  state: SurfaceOwnerState,
): Effect.Effect<SurfaceResidence> => {
  switch (state.phase) {
    case "provisional":
    case "resident":
      return Effect.succeed({ status: "resident", activity: state.activity })
    case "terminal":
      return Effect.succeed({ status: "released", reason: state.reason })
    case "abandoned":
      break
  }
  return Effect.die("An abandoned Surface owner has no public residence.")
}

const combinedCause = <Success>(
  exits: ReadonlyArray<Exit.Exit<Success>>,
): Option.Option<Cause.Cause<never>> => {
  const causes = exits.flatMap((exit) =>
    Exit.isFailure(exit) ? [exit.cause] : [],
  )
  const [first, ...rest] = causes
  return first === undefined
    ? Option.none()
    : Option.some(
        rest.reduce((combined, cause) => Cause.combine(combined, cause), first),
      )
}

const replayReleaseExit = (
  exit: Exit.Exit<SurfaceResidence>,
): Effect.Effect<SurfaceResidence> =>
  Exit.isSuccess(exit)
    ? Effect.succeed(exit.value)
    : Effect.failCause(exit.cause)

interface PartitionSurfaceRegistryState {
  readonly admitting: boolean
  readonly memberships: ReadonlySet<PartitionSurfaceMembership>
  readonly admissions: ReadonlyMap<
    SurfaceOccurrenceKey,
    PartitionSurfaceAdmissionRecord
  >
}

export interface PartitionSurfaceAdmissionRecord {
  readonly occurrenceKey: SurfaceOccurrenceKey
  readonly instance: AdmittedSurfaceInstance
  readonly owner: SurfaceScopeOwner
}

interface SurfaceAdmissionTransferBarrier {
  readonly entered: Deferred.Deferred<void>
  readonly proceed: Deferred.Deferred<void>
}

interface SurfaceAdmissionTransferInstrumentation {
  readonly beforeCommit?: SurfaceAdmissionTransferBarrier
  readonly committed?: Deferred.Deferred<void>
}

const passTransferBarrier = (
  barrier: SurfaceAdmissionTransferBarrier | undefined,
): Effect.Effect<void> =>
  barrier === undefined
    ? Effect.void
    : Deferred.succeed(barrier.entered, undefined).pipe(
        Effect.andThen(Deferred.await(barrier.proceed)),
      )

const preserveAllExits = <Success>(
  exits: ReadonlyArray<Exit.Exit<Success>>,
): Effect.Effect<void> => {
  const causes = exits.flatMap((exit) =>
    Exit.isFailure(exit) ? [exit.cause] : [],
  )
  const [first, ...rest] = causes
  if (first === undefined) return Effect.void
  return Effect.failCause(
    rest.reduce((combined, cause) => Cause.combine(combined, cause), first),
  )
}

const preserveFailureWithCleanup = <E>(
  failure: Cause.Cause<E>,
  cleanups: ReadonlyArray<Exit.Exit<void, E>>,
): Effect.Effect<never, E> => {
  const cleanupCauses = cleanups.flatMap((exit) =>
    Exit.isFailure(exit) ? [exit.cause] : [],
  )
  return Effect.failCause(
    cleanupCauses.reduce(
      (combined, cause) => Cause.combine(combined, cause),
      failure,
    ),
  )
}

class PartitionSurfaceMembership {
  readonly #registryState: Ref.Ref<PartitionSurfaceRegistryState>
  readonly #owner: Ref.Ref<Option.Option<SurfaceScopeOwner>>

  constructor(
    registryState: Ref.Ref<PartitionSurfaceRegistryState>,
    owner: Ref.Ref<Option.Option<SurfaceScopeOwner>>,
  ) {
    this.#registryState = registryState
    this.#owner = owner
  }

  bind(owner: SurfaceScopeOwner): Effect.Effect<void> {
    return Ref.set(this.#owner, Option.some(owner))
  }

  get owner(): Effect.Effect<Option.Option<SurfaceScopeOwner>> {
    return Ref.get(this.#owner)
  }

  get remove(): Effect.Effect<void> {
    const owner = this.#owner
    return Ref.get(owner).pipe(
      Effect.flatMap((boundOwner) =>
        Ref.update(this.#registryState, (current) => ({
          ...current,
          memberships: new Set(
            [...current.memberships].filter(
              (membership) => membership !== this,
            ),
          ),
          admissions: new Map(
            [...current.admissions].filter(
              ([, admission]) =>
                Option.isNone(boundOwner) ||
                admission.owner !== boundOwner.value,
            ),
          ),
        })),
      ),
    )
  }

  isBoundTo(candidate: RuntimeIdentity): Effect.Effect<boolean> {
    return Ref.get(this.#owner).pipe(
      Effect.map(
        Option.match({
          onNone: () => false,
          onSome: (owner) => owner === candidate,
        }),
      ),
    )
  }

  get isRegistered(): Effect.Effect<boolean> {
    return Ref.get(this.#registryState).pipe(
      Effect.map((current) => current.memberships.has(this)),
    )
  }
}

const SurfaceScopeOwnerMint = Object.freeze({})

class SurfaceScopeOwnerImplementation {
  readonly #resourceScope: Scope.Closeable
  readonly #bindingScope: Scope.Closeable
  readonly #taskScope: Scope.Closeable
  readonly #diagnostic: SurfaceScopeDiagnosticCapability
  readonly #diagnosticRuntime: DiagnosticRuntime
  readonly #diagnostics: SurfaceDiagnosticPublication
  readonly #defects: SurfaceDefectRecipientOwner
  readonly #commandRegistrations: CommandRegistrationRegistry
  readonly #state: Ref.Ref<SurfaceOwnerState>
  readonly #releaseCompletion: Deferred.Deferred<Exit.Exit<SurfaceResidence>>
  readonly #membership: PartitionSurfaceMembership
  #routeOccurrence:
    | {
        readonly capability: RouteOccurrenceDiagnosticCapability
        readonly publication: RouteOccurrenceDiagnosticPublication
      }
    | undefined

  constructor(
    mint: typeof SurfaceScopeOwnerMint,
    options: {
      readonly resourceScope: Scope.Closeable
      readonly bindingScope: Scope.Closeable
      readonly taskScope: Scope.Closeable
      readonly diagnostic: SurfaceScopeDiagnosticCapability
      readonly diagnosticRuntime: DiagnosticRuntime
      readonly diagnostics: SurfaceDiagnosticPublication
      readonly defects: SurfaceDefectRecipientOwner
      readonly commandRegistrations: CommandRegistrationRegistry
      readonly state: Ref.Ref<SurfaceOwnerState>
      readonly releaseCompletion: Deferred.Deferred<Exit.Exit<SurfaceResidence>>
      readonly membership: PartitionSurfaceMembership
    },
  ) {
    if (mint !== SurfaceScopeOwnerMint) {
      throw new TypeError(
        "Surface owners can only be minted by their registry.",
      )
    }
    this.#resourceScope = options.resourceScope
    this.#bindingScope = options.bindingScope
    this.#taskScope = options.taskScope
    this.#diagnostic = options.diagnostic
    this.#diagnosticRuntime = options.diagnosticRuntime
    this.#diagnostics = options.diagnostics
    this.#defects = options.defects
    this.#commandRegistrations = options.commandRegistrations
    this.#state = options.state
    this.#releaseCompletion = options.releaseCompletion
    this.#membership = options.membership
  }

  get residence(): Effect.Effect<SurfaceResidence> {
    return Ref.get(this.#state).pipe(Effect.flatMap(residenceFromState))
  }

  get awaitTerminal(): Effect.Effect<SurfaceResidence> {
    return Deferred.await(this.#releaseCompletion).pipe(
      Effect.flatMap(replayReleaseExit),
    )
  }

  get defects(): SurfaceDefectRecipient {
    return this.#defects
  }

  get diagnostic(): SurfaceScopeDiagnosticCapability {
    return this.#diagnostic
  }

  registerCommand<Action extends ActionDefinition>(
    definition: CommandDefinition<Action>,
    input: CommandRegistrationInput<Action>,
    actionAdmission: CommandRegistrationActionAdmission<Action>,
  ): Effect.Effect<CommandRegistrationReceipt<Action>> {
    return this.#commandRegistrations.register(
      this,
      definition,
      input,
      actionAdmission,
    )
  }

  get diagnosticObservation(): SurfaceScopeDiagnosticHandle {
    return this.#diagnostic.observation
  }

  get resourceDiagnosticAttribution(): SurfaceScopeDiagnosticCapability {
    return this.#diagnostic
  }

  get isDiagnosticCurrent(): Effect.Effect<boolean> {
    return this.#diagnosticRuntime.isIssuedSurface(this.#diagnostic)
  }

  get prepareRouteOccurrence(): Effect.Effect<void> {
    if (this.#routeOccurrence !== undefined) {
      return Effect.die(
        "A Surface owner can issue only one route occurrence capability.",
      )
    }
    const diagnosticRuntime = this.#diagnosticRuntime
    const diagnostic = this.#diagnostic
    const resourceScope = this.#resourceScope
    const publication = diagnosticRuntime.routeOccurrencePublicationFor(
      diagnostic,
      this,
    )
    return Scope.provide(resourceScope)(publication.issueOccurrence).pipe(
      Effect.tap((capability) =>
        Effect.sync(() => {
          this.#routeOccurrence = { capability, publication }
        }),
      ),
      Effect.asVoid,
    )
  }

  get emitRouteOccurrenceAdmitted(): Effect.Effect<void> {
    const routeOccurrence = this.#routeOccurrence
    return routeOccurrence === undefined
      ? Effect.die("Route occurrence admission requires issued custody.")
      : routeOccurrence.publication
          .emitAdmitted(routeOccurrence.capability)
          .pipe(Effect.asVoid)
  }

  get emitRouteOccurrenceReused(): Effect.Effect<void> {
    const routeOccurrence = this.#routeOccurrence
    return routeOccurrence === undefined
      ? Effect.die("Route occurrence reuse requires issued custody.")
      : routeOccurrence.publication
          .emitReused(routeOccurrence.capability)
          .pipe(Effect.asVoid)
  }

  emitRouteOccurrenceReplacementCommitted(
    previous: SurfaceScopeOwner,
  ): Effect.Effect<void> {
    const previousRoute = previous.#routeOccurrence
    const successorRoute = this.#routeOccurrence
    if (previousRoute === undefined || successorRoute === undefined) {
      return Effect.die(
        "Route occurrence replacement requires issued predecessor and successor custody.",
      )
    }
    return this.#diagnosticRuntime
      .emitRouteOccurrenceReplacementCommitted(
        previousRoute.capability,
        successorRoute.capability,
      )
      .pipe(Effect.asVoid)
  }

  actionPublicationFor(
    owner: RuntimeIdentity,
    definitionId: ActionDefinitionId,
  ): ActionDiagnosticPublication {
    return this.#diagnosticRuntime.actionPublicationFor(
      this.#diagnostic,
      owner,
      definitionId,
    )
  }

  projectionPublicationFor(
    owner: RuntimeIdentity,
    definitionId: string,
  ): ProjectionDiagnosticPublication {
    return this.#diagnosticRuntime.projectionPublicationForSurface(
      this.#diagnostic,
      owner,
      definitionId,
    )
  }

  forkTask<A, E, R>(
    task: Effect.Effect<A, E, R>,
  ): Effect.Effect<Fiber.Fiber<A, E>, never, R> {
    const state = this.#state
    const taskScope = this.#taskScope
    return Effect.gen(function* () {
      const admitted = yield* Ref.modify(state, (current) => [
        current.phase === "resident",
        current,
      ])
      if (!admitted) {
        return yield* Effect.die(
          "Surface work requires a resident nominal owner.",
        )
      }
      return yield* Effect.forkIn(task, taskScope)
    })
  }

  acquireProvisional<AcquisitionError, Requirements>(
    acquisition: Effect.Effect<
      void,
      AcquisitionError,
      Scope.Scope | Requirements
    >,
  ): Effect.Effect<void, AcquisitionError, Requirements> {
    return Scope.provide(this.#resourceScope)(acquisition)
  }

  get commitAdmission(): Effect.Effect<void> {
    const diagnostic = this.#diagnostic
    const diagnostics = this.#diagnostics
    const state = this.#state
    return Effect.uninterruptible(
      Effect.gen(function* () {
        const activity = yield* Ref.get(state).pipe(
          Effect.flatMap((current) =>
            current.phase === "provisional"
              ? Effect.succeed(current.activity)
              : Effect.die("Surface admission lost its provisional owner."),
          ),
        )
        yield* diagnostics.emitSurfaceActivity(diagnostic, activity)
        const committed = yield* Ref.modify(state, (current) => [
          current.phase === "provisional",
          current.phase === "provisional"
            ? { ...current, phase: "resident" as const }
            : current,
        ])
        if (!committed) {
          yield* Effect.die(
            "Surface admission lost registry custody before commit.",
          )
        }
      }),
    )
  }

  reclaimProvisional<Success, Failure>(
    exit: Exit.Exit<Success, Failure>,
  ): Effect.Effect<void> {
    const resourceScope = this.#resourceScope
    const bindingScope = this.#bindingScope
    const taskScope = this.#taskScope
    const state = this.#state
    const membership = this.#membership
    const defects = this.#defects
    return Effect.uninterruptible(
      Effect.gen(function* () {
        const claimed = yield* Ref.modify(state, (current) => [
          current.phase === "provisional",
          current.phase === "provisional"
            ? ({ phase: "abandoned" } as const)
            : current,
        ])
        if (!claimed) {
          yield* membership.remove
          return
        }

        const taskExit = yield* Effect.exit(Scope.close(taskScope, exit))
        const bindingExit = yield* Effect.exit(Scope.close(bindingScope, exit))
        const resourceExit = yield* Effect.exit(
          Scope.close(resourceScope, exit),
        )
        const defectsExit = yield* Effect.exit(defects.close)
        const membershipExit = yield* Effect.exit(membership.remove)
        const cleanupCause = combinedCause([
          taskExit,
          bindingExit,
          resourceExit,
          defectsExit,
          membershipExit,
        ])
        if (Option.isSome(cleanupCause)) {
          yield* Effect.failCause(cleanupCause.value)
        }
      }),
    )
  }

  reclaimFromRegistry(
    reason: Exclude<SurfaceTerminalReason, "product-released">,
  ): Effect.Effect<void> {
    const state = this.#state
    return Ref.get(state).pipe(
      Effect.flatMap((current) =>
        current.phase === "provisional" || current.phase === "abandoned"
          ? this.reclaimProvisional(Exit.void)
          : this.release(reason, reason).pipe(Effect.asVoid),
      ),
    )
  }

  containDefect(origin: SurfaceContainedDefectOrigin): Effect.Effect<void> {
    const diagnostic = this.#diagnostic
    const diagnostics = this.#diagnostics
    const state = this.#state
    return Effect.gen(function* () {
      const resident = yield* Ref.get(state).pipe(
        Effect.map((current) => current.phase === "resident"),
      )
      if (!resident) return
      yield* diagnostics.emitSurfaceDefect(diagnostic, origin)
    })
  }

  updateActivity<Axis extends keyof SurfaceActivity>(
    axis: Axis,
    value: SurfaceActivity[Axis],
  ): Effect.Effect<void> {
    const diagnostic = this.#diagnostic
    const diagnostics = this.#diagnostics
    const commandRegistrations = this.#commandRegistrations
    const state = this.#state
    const update = Effect.gen({ self: this }, function* () {
      const { activity, commandExit } =
        yield* commandRegistrations.commitActivityTransition(
          this,
          Ref.modify(state, (current) => {
            if (current.phase !== "resident") {
              return [Option.none<SurfaceActivity>(), current]
            }
            const next = { ...current.activity, [axis]: value }
            return [Option.some(next), { ...current, activity: next }]
          }),
        )
      if (Option.isNone(activity)) return
      const diagnosticExit = yield* Effect.exit(
        diagnostics
          .emitSurfaceActivity(diagnostic, activity.value)
          .pipe(Effect.asVoid),
      )
      yield* preserveAllExits([commandExit, diagnosticExit])
    })
    return this.forkTask(update).pipe(Effect.flatMap(Fiber.join))
  }

  runResource<A, E, R>(
    resource: Effect.Effect<A, E, Scope.Scope | R>,
  ): Effect.Effect<A, E, R> {
    return this.forkTask(Scope.provide(this.#resourceScope)(resource)).pipe(
      Effect.flatMap((fiber) =>
        Fiber.join(fiber).pipe(
          Effect.onInterrupt(() =>
            Fiber.interrupt(fiber).pipe(
              Effect.andThen(Fiber.await(fiber)),
              Effect.asVoid,
            ),
          ),
        ),
      ),
    )
  }

  runBinding<A, E, R>(
    binding: Effect.Effect<A, E, Scope.Scope | R>,
  ): Effect.Effect<A, E, R> {
    return this.forkTask(Scope.provide(this.#bindingScope)(binding)).pipe(
      Effect.flatMap((fiber) =>
        Fiber.join(fiber).pipe(
          Effect.onInterrupt(() =>
            Fiber.interrupt(fiber).pipe(
              Effect.andThen(Fiber.await(fiber)),
              Effect.asVoid,
            ),
          ),
        ),
      ),
    )
  }

  runProvisionalBinding<A, E, R>(
    binding: Effect.Effect<A, E, Scope.Scope | R>,
  ): Effect.Effect<A, E, R> {
    const state = this.#state
    const bindingScope = this.#bindingScope
    return Effect.gen(function* () {
      const provisional = yield* Ref.get(state).pipe(
        Effect.map((current) => current.phase === "provisional"),
      )
      if (!provisional) {
        return yield* Effect.die(
          "Provisional Surface binding acquisition requires a provisional nominal owner.",
        )
      }
      return yield* Scope.provide(bindingScope)(binding)
    })
  }

  get releaseByProduct(): Effect.Effect<SurfaceResidence> {
    return this.release("product-released", "product-released")
  }

  get releaseForIdentityReplacement(): Effect.Effect<SurfaceResidence> {
    return this.release("identity-replaced", "identity-replaced")
  }

  abandonProvisional<E>(failure: Cause.Cause<E>): Effect.Effect<never, E> {
    const reclaimProvisional = <Success, Failure>(
      exit: Exit.Exit<Success, Failure>,
    ) => this.reclaimProvisional(exit)
    return Effect.uninterruptible(
      Effect.gen(function* () {
        const cleanupExit = yield* Effect.exit(
          reclaimProvisional(Exit.failCause(failure)),
        )
        return yield* Effect.failCause(
          Exit.isFailure(cleanupExit)
            ? Cause.combine(failure, cleanupExit.cause)
            : failure,
        )
      }),
    )
  }

  private release(
    reason: SurfaceReleaseReason,
    diagnosticReason?: SurfaceTerminalReason,
  ): Effect.Effect<SurfaceResidence> {
    const resourceScope = this.#resourceScope
    const bindingScope = this.#bindingScope
    const taskScope = this.#taskScope
    const diagnostic = this.#diagnostic
    const diagnostics = this.#diagnostics
    const state = this.#state
    const releaseCompletion = this.#releaseCompletion
    const membership = this.#membership
    const defects = this.#defects
    const routeOccurrence = this.#routeOccurrence
    const commandRegistrations = this.#commandRegistrations
    return Effect.uninterruptible(
      Effect.gen(function* () {
        const claim = yield* commandRegistrations.linearizeSurfaceTransition(
          Ref.modify(state, (current) => {
            if (current.phase === "terminal") {
              return ["wait" as const, current]
            }
            if (current.phase !== "resident") {
              return ["invalid" as const, current]
            }
            return ["winner" as const, { phase: "terminal" as const, reason }]
          }),
        )
        if (claim === "wait") {
          return yield* Deferred.await(releaseCompletion).pipe(
            Effect.flatMap(replayReleaseExit),
          )
        }
        if (claim === "invalid") {
          return yield* Effect.die(
            "Only a resident Surface owner can receive a release reason.",
          )
        }

        yield* Effect.yieldNow
        const taskExit = yield* Effect.exit(Scope.close(taskScope, Exit.void))
        const bindingExit = yield* Effect.exit(
          Scope.close(bindingScope, Exit.void),
        )
        const routeDiagnosticExit = yield* Effect.exit(
          routeOccurrence === undefined
            ? Effect.void
            : routeOccurrence.publication.emitReleased(
                routeOccurrence.capability,
                reason,
              ),
        )
        const diagnosticExit = yield* Effect.exit(
          diagnosticReason === undefined
            ? Effect.void
            : diagnostics.emitSurfaceRelease(diagnostic, diagnosticReason),
        )
        const resourceExit = yield* Effect.exit(
          Scope.close(resourceScope, Exit.void),
        )
        const defectsExit = yield* Effect.exit(defects.close)
        const membershipExit = yield* Effect.exit(membership.remove)
        const residence: SurfaceResidence = { status: "released", reason }
        const cleanupCause = combinedCause([
          taskExit,
          bindingExit,
          routeDiagnosticExit,
          diagnosticExit,
          resourceExit,
          defectsExit,
          membershipExit,
        ])
        const completion = Option.isSome(cleanupCause)
          ? Exit.failCause(cleanupCause.value)
          : Exit.succeed(residence)
        yield* Deferred.succeed(releaseCompletion, completion)
        return yield* replayReleaseExit(completion)
      }),
    )
  }
}

const makeSurfaceScopeOwner = (options: {
  readonly activity: SurfaceActivity
  readonly diagnosticRuntime: DiagnosticRuntime
  readonly diagnostics: SurfaceDiagnosticPublication
  readonly membership: PartitionSurfaceMembership
  readonly commandRegistrations: CommandRegistrationRegistry
}): Effect.Effect<SurfaceScopeOwnerImplementation> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const resourceScope = yield* Scope.make("sequential")
      const bindingScope = yield* Scope.make("sequential")
      const taskScope = yield* Scope.make("sequential")
      const diagnosticExit = yield* Effect.exit(
        restore(Scope.provide(resourceScope)(options.diagnostics.issueSurface)),
      )
      if (Exit.isFailure(diagnosticExit)) {
        const taskExit = yield* Effect.exit(
          Scope.close(taskScope, diagnosticExit),
        )
        const bindingExit = yield* Effect.exit(
          Scope.close(bindingScope, diagnosticExit),
        )
        const resourceExit = yield* Effect.exit(
          Scope.close(resourceScope, diagnosticExit),
        )
        return yield* preserveFailureWithCleanup(diagnosticExit.cause, [
          taskExit,
          bindingExit,
          resourceExit,
        ])
      }

      const diagnostic = diagnosticExit.value
      const admitted = yield* options.diagnostics.isIssuedSurface(diagnostic)
      if (!admitted) {
        const invalidCause = Cause.die(
          "Surface owner requires a currently issued diagnostic capability.",
        )
        const invalid = Exit.failCause(invalidCause)
        const taskExit = yield* Effect.exit(Scope.close(taskScope, invalid))
        const bindingExit = yield* Effect.exit(
          Scope.close(bindingScope, invalid),
        )
        const resourceExit = yield* Effect.exit(
          Scope.close(resourceScope, invalid),
        )
        return yield* preserveFailureWithCleanup(invalidCause, [
          taskExit,
          bindingExit,
          resourceExit,
        ])
      }

      const state = yield* Ref.make<SurfaceOwnerState>({
        phase: "provisional",
        activity: options.activity,
      })
      const releaseCompletion =
        yield* Deferred.make<Exit.Exit<SurfaceResidence>>()
      const defects = yield* makeSurfaceDefectRecipient()
      return new SurfaceScopeOwnerImplementation(SurfaceScopeOwnerMint, {
        resourceScope,
        bindingScope,
        taskScope,
        diagnostic,
        diagnosticRuntime: options.diagnosticRuntime,
        diagnostics: options.diagnostics,
        defects,
        commandRegistrations: options.commandRegistrations,
        state,
        releaseCompletion,
        membership: options.membership,
      })
    }),
  )

export type SurfaceScopeOwner = SurfaceScopeOwnerImplementation

export class PartitionSurfaceRegistry {
  readonly #state: Ref.Ref<PartitionSurfaceRegistryState>
  readonly #diagnosticRuntime: DiagnosticRuntime
  readonly #diagnostics: SurfaceDiagnosticPublication
  readonly #diagnosticScope: Scope.Closeable
  readonly #admissionScope: Scope.Closeable
  readonly #transferPermit: Semaphore.Semaphore
  readonly #admissionTransitionPermit: Semaphore.Semaphore
  readonly #commandRegistrations: CommandRegistrationRegistry
  readonly #transferInstrumentation:
    | SurfaceAdmissionTransferInstrumentation
    | undefined
  #resourceRefreshPort: ResourceRefreshPort | undefined
  #resourceOwnerClose: Effect.Effect<void> | undefined

  constructor(
    state: Ref.Ref<PartitionSurfaceRegistryState>,
    diagnosticRuntime: DiagnosticRuntime,
    diagnostics: SurfaceDiagnosticPublication,
    readonly diagnostic: PartitionDiagnosticCapability,
    diagnosticScope: Scope.Closeable,
    admissionScope: Scope.Closeable,
    transferPermit: Semaphore.Semaphore,
    admissionTransitionPermit: Semaphore.Semaphore,
    commandRegistrations: CommandRegistrationRegistry,
    transferInstrumentation:
      | SurfaceAdmissionTransferInstrumentation
      | undefined,
  ) {
    this.#state = state
    this.#diagnosticRuntime = diagnosticRuntime
    this.#diagnostics = diagnostics
    this.#diagnosticScope = diagnosticScope
    this.#admissionScope = admissionScope
    this.#transferPermit = transferPermit
    this.#admissionTransitionPermit = admissionTransitionPermit
    this.#commandRegistrations = commandRegistrations
    this.#transferInstrumentation = transferInstrumentation
  }

  admit<AcquisitionError, Requirements>(options: {
    readonly activity: SurfaceActivity
    readonly acquire: Effect.Effect<
      void,
      AcquisitionError,
      Scope.Scope | Requirements
    >
  }): Effect.Effect<
    Option.Option<SurfaceScopeOwner>,
    AcquisitionError,
    Requirements
  > {
    return this.admitWithOwner({
      activity: options.activity,
      acquire: (owner) => owner.acquireProvisional(options.acquire),
    })
  }

  admitWithOwner<AcquisitionError, Requirements>(options: {
    readonly activity: SurfaceActivity
    readonly acquire: (
      owner: SurfaceScopeOwner,
    ) => Effect.Effect<void, AcquisitionError, Requirements>
    readonly beforeAbandon?: (cause: Cause.Cause<never>) => Effect.Effect<void>
  }): Effect.Effect<
    Option.Option<SurfaceScopeOwner>,
    AcquisitionError,
    Requirements
  > {
    const state = this.#state
    const diagnosticRuntime = this.#diagnosticRuntime
    const diagnostics = this.#diagnostics
    const admissionScope = this.#admissionScope
    const transferPermit = this.#transferPermit
    const transferInstrumentation = this.#transferInstrumentation
    const commandRegistrations = this.#commandRegistrations
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const ownerRef = yield* Ref.make(Option.none<SurfaceScopeOwner>())
        const membership = new PartitionSurfaceMembership(state, ownerRef)
        const admitted = yield* Ref.modify(state, (current) => {
          if (!current.admitting) return [false, current]
          return [
            true,
            {
              ...current,
              memberships: new Set([...current.memberships, membership]),
            },
          ]
        })
        if (!admitted) return Option.none()

        const admission = Effect.uninterruptibleMask((restoreAdmission) =>
          Effect.gen(function* () {
            const admissionExit = yield* Effect.exit(
              Effect.gen(function* () {
                const owner = yield* restoreAdmission(
                  makeSurfaceScopeOwner({
                    activity: options.activity,
                    diagnosticRuntime,
                    diagnostics,
                    membership,
                    commandRegistrations,
                  }),
                )
                yield* membership.bind(owner)
                yield* restoreAdmission(options.acquire(owner))
                yield* restoreAdmission(Effect.yieldNow)
                return owner
              }),
            )
            if (Exit.isSuccess(admissionExit)) return admissionExit.value

            const cleanupExit = yield* Effect.exit(
              Ref.get(ownerRef).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => membership.remove,
                    onSome: (owner) => owner.reclaimProvisional(admissionExit),
                  }),
                ),
              ),
            )
            return yield* preserveFailureWithCleanup(admissionExit.cause, [
              cleanupExit,
            ])
          }),
        )
        const fiber = yield* Effect.forkIn(
          Effect.interruptible(admission),
          admissionScope,
        )
        const admissionExit = yield* Effect.exit(restore(Fiber.join(fiber)))
        if (Exit.isFailure(admissionExit)) {
          const completedChild = fiber.pollUnsafe()
          if (completedChild === undefined) {
            yield* Fiber.interrupt(fiber)
          }
          const childExit = completedChild ?? (yield* Fiber.await(fiber))
          const childCleanupExit: Exit.Exit<void, AcquisitionError> =
            Exit.isFailure(childExit) &&
            !Equal.equals(admissionExit.cause, childExit.cause)
              ? Exit.failCause(childExit.cause)
              : Exit.void
          const custodyExit = yield* Effect.exit(
            Semaphore.withPermit(
              transferPermit,
              Ref.get(ownerRef).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => membership.remove,
                    onSome: (owner) => owner.reclaimProvisional(admissionExit),
                  }),
                ),
              ),
            ),
          )
          return yield* preserveFailureWithCleanup(admissionExit.cause, [
            childCleanupExit,
            custodyExit,
          ])
        }

        const owner = admissionExit.value
        const transferred = yield* Semaphore.withPermit(
          transferPermit,
          Effect.gen(function* () {
            const beforeCommitExit = yield* Effect.exit(
              restore(
                passTransferBarrier(transferInstrumentation?.beforeCommit),
              ),
            )
            if (Exit.isFailure(beforeCommitExit)) {
              yield* (
                options.beforeAbandon?.(beforeCommitExit.cause) ?? Effect.void
              )
              return yield* owner.abandonProvisional(beforeCommitExit.cause)
            }
            const accepting = yield* Ref.get(state).pipe(
              Effect.map((current) => current.admitting),
            )
            const registered = yield* membership.isRegistered
            const bound = yield* membership.isBoundTo(owner)
            if (!accepting || !registered || !bound) {
              yield* (
                options.beforeAbandon?.(
                  Cause.die(
                    "Surface binding lost registry custody before admission commit.",
                  ),
                ) ?? Effect.void
              )
              yield* owner.reclaimProvisional(Exit.void)
              return Option.none()
            }
            const commitExit = yield* Effect.exit(owner.commitAdmission)
            if (Exit.isFailure(commitExit)) {
              yield* options.beforeAbandon?.(commitExit.cause) ?? Effect.void
              return yield* owner.abandonProvisional(commitExit.cause)
            }
            return Option.some(owner)
          }),
        )
        if (
          Option.isSome(transferred) &&
          transferInstrumentation?.committed !== undefined
        ) {
          yield* Deferred.succeed(transferInstrumentation.committed, undefined)
        }
        return transferred
      }),
    )
  }

  bindResourceRefreshPort(port: ResourceRefreshPort): Effect.Effect<void> {
    return Effect.sync(() => {
      if (this.#resourceRefreshPort !== undefined) {
        throw new Error("The partition Resource refresh port is already bound.")
      }
      this.#resourceRefreshPort = port
    })
  }

  bindResourceRuntimeOwner(
    port: ResourceRefreshPort,
    close: Effect.Effect<void>,
  ): Effect.Effect<void> {
    return Effect.sync(() => {
      if (
        this.#resourceRefreshPort !== undefined ||
        this.#resourceOwnerClose !== undefined
      ) {
        throw new Error("The partition Resource owner is already bound.")
      }
      this.#resourceRefreshPort = port
      this.#resourceOwnerClose = close
    })
  }

  get resourceRefreshPort(): Effect.Effect<Option.Option<ResourceRefreshPort>> {
    return Effect.sync(() => Option.fromNullishOr(this.#resourceRefreshPort))
  }

  get size(): Effect.Effect<number> {
    return Ref.get(this.#state).pipe(
      Effect.map((state) => state.memberships.size),
    )
  }

  get isAdmitting(): Effect.Effect<boolean> {
    return Ref.get(this.#state).pipe(Effect.map((state) => state.admitting))
  }

  get stopAdmissions(): Effect.Effect<void> {
    return Semaphore.withPermit(
      this.#admissionTransitionPermit,
      Ref.update(this.#state, (current) => ({
        ...current,
        admitting: false,
      })),
    )
  }

  get diagnosticObservation(): PartitionDiagnosticHandle {
    return this.diagnostic.observation
  }

  get commandRegistrations(): CommandRegistrationRegistry {
    return this.#commandRegistrations
  }

  resourcePublicationFor(
    owner: RuntimeIdentity,
    definitionId: ResourceDefinitionId,
    mode: ResourceDiagnosticMode,
  ): ResourceDiagnosticPublication {
    return this.#diagnosticRuntime.resourcePublicationFor(
      this.diagnostic,
      owner,
      definitionId,
      mode,
    )
  }

  withAdmissionTransition<A, E, R>(
    transition: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> {
    return Semaphore.withPermit(this.#admissionTransitionPermit, transition)
  }

  admissionFor(
    occurrenceKey: SurfaceOccurrenceKey,
  ): Effect.Effect<Option.Option<PartitionSurfaceAdmissionRecord>> {
    return Ref.get(this.#state).pipe(
      Effect.map((state) =>
        Option.fromNullishOr(state.admissions.get(occurrenceKey)),
      ),
    )
  }

  installAdmission(
    admission: PartitionSurfaceAdmissionRecord,
  ): Effect.Effect<boolean> {
    const state = this.#state
    return this.isCurrentOwner(admission.owner).pipe(
      Effect.flatMap((currentOwner) =>
        Ref.modify(state, (current) => {
          if (!current.admitting || !currentOwner) return [false, current]
          return [
            true,
            {
              ...current,
              admissions: new Map(current.admissions).set(
                admission.occurrenceKey,
                admission,
              ),
            },
          ]
        }),
      ),
    )
  }

  removeAdmission(
    admission: PartitionSurfaceAdmissionRecord,
  ): Effect.Effect<boolean> {
    return Ref.modify(this.#state, (current) => {
      if (current.admissions.get(admission.occurrenceKey) !== admission) {
        return [false, current]
      }
      const admissions = new Map(current.admissions)
      admissions.delete(admission.occurrenceKey)
      return [true, { ...current, admissions }]
    })
  }

  get admissionSize(): Effect.Effect<number> {
    return Ref.get(this.#state).pipe(
      Effect.map((state) => state.admissions.size),
    )
  }

  isCurrentOwner(candidate: RuntimeIdentity): Effect.Effect<boolean> {
    return Ref.get(this.#state).pipe(
      Effect.flatMap((state) =>
        Effect.all(
          [...state.memberships].map((membership) =>
            membership.isBoundTo(candidate),
          ),
        ).pipe(Effect.map((results) => results.some((current) => current))),
      ),
    )
  }

  defectRecipientFor(
    candidate: SurfaceScopeOwner,
  ): Effect.Effect<SurfaceDefectRecipient> {
    return this.isCurrentOwner(candidate).pipe(
      Effect.flatMap((current) =>
        current && candidate instanceof SurfaceScopeOwnerImplementation
          ? Effect.succeed(candidate.defects)
          : Effect.die(
              "Surface defects require this registry's current nominal owner.",
            ),
      ),
    )
  }

  get releaseForPartitionReplacement(): Effect.Effect<void> {
    return this.releaseAll("partition-replaced")
  }

  get releaseForApplicationDisposal(): Effect.Effect<void> {
    return this.releaseAll("application-disposed")
  }

  private releaseAll(
    reason: Exclude<SurfaceTerminalReason, "product-released">,
  ): Effect.Effect<void> {
    const state = this.#state
    const admissionScope = this.#admissionScope
    const diagnosticScope = this.#diagnosticScope
    const transferPermit = this.#transferPermit
    const admissionTransitionPermit = this.#admissionTransitionPermit
    const commandRegistrations = this.#commandRegistrations
    const resourceOwnerClose = this.#resourceOwnerClose
    return Effect.uninterruptible(
      Effect.gen(function* () {
        const memberships = yield* Semaphore.withPermit(
          admissionTransitionPermit,
          Ref.modify(state, (current) => [
            [...current.memberships],
            {
              ...current,
              admitting: false,
            },
          ]),
        )
        yield* Effect.yieldNow
        const admissionExit = yield* Effect.exit(
          Scope.close(admissionScope, Exit.void),
        )
        yield* Semaphore.withPermit(transferPermit, Effect.void)
        const releaseExits = yield* Effect.all(
          memberships.map((membership) =>
            membership.owner.pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () => membership.remove,
                  onSome: (owner) => owner.reclaimFromRegistry(reason),
                }),
              ),
              Effect.exit,
            ),
          ),
          { concurrency: "unbounded" },
        )
        const remaining = yield* Ref.get(state).pipe(
          Effect.map((current) => current.memberships.size),
        )
        const invariantExit =
          remaining === 0
            ? Exit.void
            : Exit.failCause(
                Cause.die(
                  "Partition Surface registry was not empty after parent release.",
                ),
              )
        const resourceExit = yield* Effect.exit(
          resourceOwnerClose ?? Effect.void,
        )
        const commandExit = yield* Effect.exit(commandRegistrations.close)
        const diagnosticExit = yield* Effect.exit(
          Scope.close(diagnosticScope, Exit.void),
        )
        return yield* preserveAllExits([
          admissionExit,
          ...releaseExits,
          invariantExit,
          resourceExit,
          commandExit,
          diagnosticExit,
        ])
      }),
    )
  }
}

export const makePartitionSurfaceRegistry = (
  diagnostics: DiagnosticRuntime,
  transferInstrumentation?: SurfaceAdmissionTransferInstrumentation,
): Effect.Effect<PartitionSurfaceRegistry> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const diagnosticScope = yield* Scope.make("sequential")
      const diagnosticExit = yield* Effect.exit(
        restore(Scope.provide(diagnosticScope)(diagnostics.issuePartition)),
      )
      if (Exit.isFailure(diagnosticExit)) {
        const cleanupExit = yield* Effect.exit(
          Scope.close(diagnosticScope, diagnosticExit),
        )
        return yield* preserveFailureWithCleanup(diagnosticExit.cause, [
          cleanupExit,
        ])
      }
      const diagnostic = diagnosticExit.value
      const publication = diagnostics.surfacePublicationFor(diagnostic)
      const state = yield* Ref.make<PartitionSurfaceRegistryState>({
        admitting: true,
        memberships: new Set<PartitionSurfaceMembership>(),
        admissions: new Map<
          SurfaceOccurrenceKey,
          PartitionSurfaceAdmissionRecord
        >(),
      })
      const admissionScope = yield* Scope.make("sequential")
      const transferPermit = yield* Semaphore.make(1)
      const admissionTransitionPermit = yield* Semaphore.make(1)
      const commandRegistrations =
        yield* makeCommandRegistrationRegistry(diagnostics)
      return new PartitionSurfaceRegistry(
        state,
        diagnostics,
        publication,
        diagnostic,
        diagnosticScope,
        admissionScope,
        transferPermit,
        admissionTransitionPermit,
        commandRegistrations,
        transferInstrumentation,
      )
    }),
  )
