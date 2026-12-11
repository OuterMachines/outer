import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Option,
  Schema,
  Scope,
  Semaphore,
} from "effect"

import type { ActionDefinition } from "#contracts/action"
import type {
  CommandDefinition,
  CommandDefinitionId,
} from "#contracts/registration"
import type { SurfaceActivity, SurfaceResidence } from "#contracts/surface"
import type { SurfaceScopeDiagnosticCapability } from "#internal/diagnostic-runtime"
import type { DiagnosticRuntime } from "#internal/diagnostic-runtime"
import { inspectCommandDefinition } from "#internal/command-definition"
import {
  type CommandRegistrationConflict,
  type CommandRegistrationDiagnosticPublication,
  type RegistrationInstanceDiagnosticCapability,
  CommandRegistrationConflictSchema,
} from "#internal/registration-diagnostics"

const CommandContributionPrioritySchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(Number.MIN_SAFE_INTEGER),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

interface CommandRegistrationSurfacePort {
  readonly residence: Effect.Effect<SurfaceResidence>
  readonly diagnostic: SurfaceScopeDiagnosticCapability
  readonly defects: {
    readonly offer: (cause: Cause.Cause<never>) => Effect.Effect<void>
  }
  readonly runBinding: <A, E, R>(
    binding: Effect.Effect<A, E, Scope.Scope | R>,
  ) => Effect.Effect<A, E, R>
}

export interface CommandRegistrationInput<Action extends ActionDefinition> {
  readonly input: Schema.Codec.Encoded<Action["input"]>
  readonly enabled: boolean
  readonly priority: number
}

const CommandRegistrationActionAdmissionMint = Object.freeze({})

export interface CommandRegistrationActionAdmission<
  Action extends ActionDefinition,
> {
  readonly admit: (
    input: Schema.Codec.Encoded<Action["input"]>,
  ) => Effect.Effect<void>
}

class CommandRegistrationActionAdmissionImplementation<
  Action extends ActionDefinition,
> implements CommandRegistrationActionAdmission<Action> {
  constructor(
    mint: typeof CommandRegistrationActionAdmissionMint,
    readonly admit: (
      input: Schema.Codec.Encoded<Action["input"]>,
    ) => Effect.Effect<void>,
  ) {
    if (mint !== CommandRegistrationActionAdmissionMint) {
      throw new TypeError(
        "Command Action admissions can only be issued by their application owner.",
      )
    }
  }
}

export const issueCommandRegistrationActionAdmission = <
  Action extends ActionDefinition,
>(
  admit: (input: Schema.Codec.Encoded<Action["input"]>) => Effect.Effect<void>,
): CommandRegistrationActionAdmission<Action> =>
  new CommandRegistrationActionAdmissionImplementation(
    CommandRegistrationActionAdmissionMint,
    admit,
  )

interface CommandRegistrationCensus {
  readonly phase: "open" | "closed"
  readonly contributionCount: number
  readonly receiptCount: number
  readonly commandIds: ReadonlyArray<CommandDefinitionId>
}

export interface CommandRegistrationReceipt<Action extends ActionDefinition> {
  readonly update: (
    input: CommandRegistrationInput<Action>,
  ) => Effect.Effect<void>
  readonly release: Effect.Effect<void>
}

interface CommandContribution<
  Action extends ActionDefinition = ActionDefinition,
> {
  readonly owner: CommandRegistrationSurfacePort
  readonly definition: CommandDefinition<Action>
  readonly actionAdmission: CommandRegistrationActionAdmission<Action>
  readonly diagnostic: CommandRegistrationDiagnosticPublication
  readonly capability: RegistrationInstanceDiagnosticCapability
  readonly diagnosticScope: Scope.Closeable
  readonly releaseCompletion: Deferred.Deferred<Exit.Exit<void>>
  receipt: CommandRegistrationReceiptImplementation<Action> | undefined
  current: CommandContributionSnapshot<Action>
  phase: "live" | "releasing" | "released"
}

interface CommandContributionSnapshot<
  Action extends ActionDefinition = ActionDefinition,
> {
  readonly input: Schema.Codec.Encoded<Action["input"]>
  readonly enabled: boolean
  readonly priority: number
}

interface CommandArbitrationCandidate {
  readonly owner: CommandRegistrationSurfacePort
  readonly definition: CommandDefinition
  readonly actionAdmission: CommandRegistrationActionAdmission<ActionDefinition>
  readonly current: CommandContributionSnapshot
  readonly phase: "live" | "releasing" | "released"
}

interface Arbitration {
  readonly selected: CommandArbitrationCandidate | undefined
  readonly tie: ReadonlyArray<CommandArbitrationCandidate>
}

class CommandRegistrationConflictDefect extends Error {
  readonly _tag = "CommandRegistrationConflictDefect"

  constructor(readonly conflict: CommandRegistrationConflict) {
    super(`Command Registration ${conflict.reason}: ${conflict.commandId}`)
  }
}

class CommandRegistrationConfigurationDefect extends Error {
  readonly _tag = "CommandRegistrationConfigurationDefect"

  constructor(readonly commandId: CommandDefinitionId) {
    super(`A Surface may contribute one live receipt for Command ${commandId}.`)
  }
}

const CommandRegistrationReceiptMint = Object.freeze({})

class CommandRegistrationReceiptImplementation<
  Action extends ActionDefinition,
> implements CommandRegistrationReceipt<Action> {
  constructor(
    mint: typeof CommandRegistrationReceiptMint,
    readonly registry: CommandRegistrationRegistry,
    readonly contribution: CommandContribution<Action>,
  ) {
    if (mint !== CommandRegistrationReceiptMint) {
      throw new TypeError(
        "Command Registration receipts can only be minted by their owning registry.",
      )
    }
  }

  update(input: CommandRegistrationInput<Action>): Effect.Effect<void> {
    return this.registry.update(this, input)
  }

  get release(): Effect.Effect<void> {
    return this.registry.release(this)
  }
}

const cloneEncodedInput = <Input>(input: Input): Input => {
  try {
    return structuredClone(input)
  } catch (cause) {
    throw new TypeError(
      "Command Registration requires cloneable encoded Action input.",
      { cause },
    )
  }
}

const decodeContribution = <Action extends ActionDefinition>(
  action: Action,
  input: CommandRegistrationInput<Action>,
): CommandContributionSnapshot<Action> => {
  const envelope = Schema.decodeUnknownSync(
    Schema.Struct({
      input: Schema.Unknown,
      enabled: Schema.Boolean,
      priority: CommandContributionPrioritySchema,
    }),
  )(input, { onExcessProperty: "error" })
  const decodedInput = Schema.decodeUnknownSync(action.input)(envelope.input, {
    onExcessProperty: "error",
  })
  const encoded = Schema.encodeSync(action.input)(decodedInput, {
    onExcessProperty: "error",
  })
  const isolated = cloneEncodedInput(encoded)
  Schema.decodeUnknownSync(action.input)(isolated, {
    onExcessProperty: "error",
  })
  return (
    // SAFETY: Strict decode and re-encode through this nominal Action codec establish the encoded input specialization.
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Strict decode and re-encode through this Action's nominal input codec establish the encoded specialization hidden by ActionDefinition's existential codec type.
    Object.freeze({
      input: isolated,
      enabled: envelope.enabled,
      priority: envelope.priority,
    }) as CommandContributionSnapshot<Action>
  )
}

const isEligible = (activity: SurfaceActivity): boolean =>
  activity.attachment === "attached" &&
  activity.visibility === "visible" &&
  activity.application === "foreground"

const appendCause = <Success>(
  first: Cause.Cause<never>,
  next: Exit.Exit<Success>,
): Cause.Cause<never> =>
  Exit.isFailure(next) ? Cause.combine(first, next.cause) : first

const replayVoidExit = (exit: Exit.Exit<void>): Effect.Effect<void> =>
  Exit.isSuccess(exit) ? Effect.void : Effect.failCause(exit.cause)

export class CommandRegistrationRegistry {
  readonly #diagnostics: DiagnosticRuntime
  readonly #permit: Semaphore.Semaphore
  readonly #buckets = new Map<CommandDefinitionId, Array<CommandContribution>>()
  readonly #byOwner = new Map<
    CommandRegistrationSurfacePort,
    Map<CommandDefinition, CommandContribution>
  >()
  #phase: "open" | "closed" = "open"

  constructor(diagnostics: DiagnosticRuntime, permit: Semaphore.Semaphore) {
    this.#diagnostics = diagnostics
    this.#permit = permit
  }

  register<Action extends ActionDefinition>(
    owner: CommandRegistrationSurfacePort,
    definition: CommandDefinition<Action>,
    input: CommandRegistrationInput<Action>,
    actionAdmission: CommandRegistrationActionAdmission<Action>,
  ): Effect.Effect<CommandRegistrationReceipt<Action>> {
    let committed: CommandRegistrationReceiptImplementation<Action> | undefined
    const admission = owner.runBinding<
      CommandRegistrationReceiptImplementation<Action>,
      never,
      never
    >(
      this.#permit.withPermit(
        Effect.uninterruptibleMask((restore) =>
          Effect.gen({ self: this }, function* () {
            if (this.#phase !== "open") {
              return yield* Effect.die(
                "Command Registration registry is closed.",
              )
            }
            const inspection = Option.getOrUndefined(
              inspectCommandDefinition(definition),
            )
            if (inspection === undefined) {
              return yield* Effect.die(
                "Command Registration requires a genuine nominal Command definition.",
              )
            }
            const residence = yield* owner.residence
            if (residence.status !== "resident") {
              return yield* Effect.die(
                "Command Registration requires a resident Surface owner.",
              )
            }
            const ownerDefinitions = this.#byOwner.get(owner)
            if (ownerDefinitions?.has(definition) === true) {
              return yield* this.#rejectConfiguration(owner, definition.id)
            }
            const bucket = this.#buckets.get(definition.id) ?? []
            if (
              bucket.some(
                (contribution) =>
                  contribution.definition !== definition &&
                  contribution.phase === "live",
              )
            ) {
              return yield* this.#rejectConflict(
                {
                  commandId: definition.id,
                  reason: "definition-conflict",
                  redacted: true,
                },
                [owner],
              )
            }

            let current: ReturnType<typeof decodeContribution>
            try {
              current = decodeContribution(inspection.action, input)
            } catch (error) {
              const cause = Cause.die(error)
              yield* owner.defects
                .offer(cause)
                .pipe(
                  Effect.catchCause((offerCause) =>
                    Cause.hasInterruptsOnly(offerCause)
                      ? Effect.failCause(offerCause)
                      : Effect.void,
                  ),
                )
              return yield* Effect.failCause(cause)
            }
            const candidate: CommandArbitrationCandidate = {
              owner,
              definition,
              actionAdmission,
              current,
              phase: "live",
            }
            const arbitration = yield* this.#arbitrate([...bucket, candidate])
            if (arbitration.tie.length > 0) {
              return yield* this.#rejectConflict(
                {
                  commandId: definition.id,
                  reason: "selection-tie",
                  redacted: true,
                },
                arbitration.tie.map(({ owner }) => owner),
              )
            }

            const diagnosticOwner = Object.freeze({})
            const diagnostic =
              this.#diagnostics.commandRegistrationPublicationFor(
                owner.diagnostic,
                diagnosticOwner,
                definition.id,
              )
            const diagnosticScope = yield* Scope.make("sequential")
            const capabilityExit = yield* Effect.exit(
              restore(Scope.provide(diagnosticScope)(diagnostic.issueInstance)),
            )
            if (Exit.isFailure(capabilityExit)) {
              const cleanupExit = yield* Effect.exit(
                Scope.close(diagnosticScope, capabilityExit),
              )
              const combined = appendCause(capabilityExit.cause, cleanupExit)
              return yield* Effect.failCause(combined)
            }
            const capability = capabilityExit.value
            const releaseCompletion = yield* Deferred.make<Exit.Exit<void>>()
            // SAFETY: This provisional contribution is completed with its receipt before it is published into either registry.
            const provisional = {
              owner,
              definition,
              actionAdmission,
              diagnostic,
              capability,
              diagnosticScope,
              releaseCompletion,
              receipt: undefined,
              current,
              phase: "live",
            } as CommandContribution<Action>
            const receipt = new CommandRegistrationReceiptImplementation(
              CommandRegistrationReceiptMint,
              this,
              provisional,
            )
            provisional.receipt = receipt
            this.#buckets.set(definition.id, [...bucket, provisional])
            this.#byOwner.set(
              owner,
              new Map(ownerDefinitions).set(definition, provisional),
            )
            const bindingScope = yield* Scope.Scope
            yield* Scope.addFinalizer(bindingScope, receipt.release)
            committed = receipt
            yield* restore(
              this.#publishCommitted(
                provisional,
                diagnostic.emitAdmitted(capability),
              ),
            ).pipe(
              Effect.onInterrupt(() =>
                this.#releaseReceiptWithoutPermit(receipt),
              ),
            )
            return receipt
          }),
        ),
      ),
    )
    return admission.pipe(
      Effect.onInterrupt(() =>
        committed === undefined ? Effect.void : committed.release,
      ),
    )
  }

  update<Action extends ActionDefinition>(
    receipt: CommandRegistrationReceiptImplementation<Action>,
    input: CommandRegistrationInput<Action>,
  ): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.uninterruptible(
        Effect.gen({ self: this }, function* () {
          const contribution = receipt.contribution
          if (contribution.receipt !== receipt) {
            yield* Effect.die(
              "Only a live nominal Command Registration receipt may update its contribution.",
            )
          }
          const residence = yield* contribution.owner.residence
          if (residence.status !== "resident") {
            // A released owner's React tree or command-registration worker can
            // still flush an in-flight update while its bindingScope is closing
            // (including after LIFO receipt finalizers have already released
            // the contribution ahead of React unmount). Its receipt is moot, so
            // the update is dropped rather than treated as a misconfiguration.
            return
          }
          if (this.#phase !== "open" || contribution.phase !== "live") {
            yield* Effect.die(
              "Only a live nominal Command Registration receipt may update its contribution.",
            )
          }
          const inspection = Option.getOrThrow(
            inspectCommandDefinition(contribution.definition),
          )
          let current: ReturnType<typeof decodeContribution>
          try {
            current = decodeContribution(inspection.action, input)
          } catch (error) {
            const cause = Cause.die(error)
            yield* contribution.owner.defects
              .offer(cause)
              .pipe(
                Effect.catchCause((offerCause) =>
                  Cause.hasInterruptsOnly(offerCause)
                    ? Effect.failCause(offerCause)
                    : Effect.void,
                ),
              )
            yield* Effect.failCause(cause)
            return
          }
          const bucket = this.#buckets.get(contribution.definition.id) ?? []
          const candidate: CommandArbitrationCandidate = {
            owner: contribution.owner,
            definition: contribution.definition,
            actionAdmission: contribution.actionAdmission,
            current,
            phase: "live",
          }
          const arbitration = yield* this.#arbitrate(
            bucket.map((resident) =>
              resident === contribution ? candidate : resident,
            ),
          )
          if (arbitration.tie.length > 0) {
            yield* this.#rejectConflict(
              {
                commandId: contribution.definition.id,
                reason: "selection-tie",
                redacted: true,
              },
              arbitration.tie.map(({ owner }) => owner),
            )
          }
          contribution.current = current
          yield* this.#publishCommitted(
            contribution,
            contribution.diagnostic.emitUpdated(contribution.capability),
          )
        }),
      ),
    )
  }

  release<Action extends ActionDefinition>(
    receipt: CommandRegistrationReceiptImplementation<Action>,
  ): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.uninterruptible(this.#releaseReceiptWithoutPermit(receipt)),
    )
  }

  #releaseReceiptWithoutPermit<Action extends ActionDefinition>(
    receipt: CommandRegistrationReceiptImplementation<Action>,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const contribution = receipt.contribution
      if (contribution.receipt !== receipt) {
        return yield* Effect.die(
          "Only a nominal Command Registration receipt may release its contribution.",
        )
      }
      if (contribution.phase !== "live") {
        return yield* Deferred.await(contribution.releaseCompletion).pipe(
          Effect.flatMap(replayVoidExit),
        )
      }
      contribution.phase = "releasing"
      const completion = yield* Effect.exit(
        this.#releaseContributionWithoutPermit(contribution),
      )
      contribution.phase = "released"
      yield* Deferred.succeed(contribution.releaseCompletion, completion)
      return yield* replayVoidExit(completion)
    })
  }

  commitActivityTransition(
    owner: CommandRegistrationSurfacePort,
    transition: Effect.Effect<Option.Option<SurfaceActivity>>,
  ): Effect.Effect<{
    readonly activity: Option.Option<SurfaceActivity>
    readonly commandExit: Exit.Exit<void>
  }> {
    return this.#permit.withPermit(
      Effect.uninterruptible(
        Effect.gen({ self: this }, function* () {
          const activity = yield* transition
          const commandExit =
            Option.isNone(activity) || this.#phase !== "open"
              ? Exit.void
              : yield* Effect.exit(this.#activityChangedWithoutPermit(owner))
          return { activity, commandExit }
        }),
      ),
    )
  }

  linearizeSurfaceTransition<A, E, R>(
    transition: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> {
    return this.#permit.withPermit(transition)
  }

  dispatchSelected(commandId: CommandDefinitionId): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        const arbitration = yield* this.#arbitrate(
          this.#buckets.get(commandId) ?? [],
        )
        const selected = arbitration.selected
        if (selected === undefined || arbitration.tie.length > 0) return
        const admissionExit = yield* Effect.exit(
          selected.actionAdmission.admit(
            cloneEncodedInput(selected.current.input),
          ),
        )
        if (Exit.isSuccess(admissionExit)) return
        if (Cause.hasInterruptsOnly(admissionExit.cause)) {
          yield* Effect.failCause(admissionExit.cause)
          return
        }
        yield* selected.owner.defects.offer(admissionExit.cause)
      }),
    )
  }

  get inspect(): Effect.Effect<CommandRegistrationCensus> {
    return this.#permit.withPermit(
      Effect.sync(() => {
        const contributions = [...this.#buckets.values()].flat()
        return {
          phase: this.#phase,
          contributionCount: contributions.length,
          receiptCount: contributions.filter(({ phase }) => phase === "live")
            .length,
          commandIds: [...this.#buckets.keys()].sort(),
        }
      }),
    )
  }

  get close(): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        if (this.#phase === "closed") return
        this.#phase = "closed"
        const contributions = [...this.#buckets.values()]
          .flat()
          .filter(({ phase }) => phase === "live")
        const exits: Array<Exit.Exit<void>> = []
        for (const contribution of contributions) {
          contribution.phase = "releasing"
          const completion = yield* Effect.exit(
            this.#releaseContributionWithoutPermit(contribution),
          )
          contribution.phase = "released"
          yield* Deferred.succeed(contribution.releaseCompletion, completion)
          exits.push(completion)
        }
        const causes = exits.flatMap((exit) =>
          Exit.isFailure(exit) ? [exit.cause] : [],
        )
        const [first, ...rest] = causes
        if (first !== undefined) {
          yield* Effect.failCause(
            rest.reduce(
              (combined, cause) => Cause.combine(combined, cause),
              first,
            ),
          )
        }
      }),
    )
  }

  #releaseContributionWithoutPermit(
    contribution: CommandContribution,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const commandId = contribution.definition.id
      const bucket = this.#buckets.get(commandId) ?? []
      const remaining = bucket.filter(
        (candidate) => candidate !== contribution && candidate.phase === "live",
      )
      if (remaining.length === 0) this.#buckets.delete(commandId)
      else this.#buckets.set(commandId, remaining)
      const ownerDefinitions = this.#byOwner.get(contribution.owner)
      if (ownerDefinitions !== undefined) {
        const next = new Map(ownerDefinitions)
        next.delete(contribution.definition)
        if (next.size === 0) this.#byOwner.delete(contribution.owner)
        else this.#byOwner.set(contribution.owner, next)
      }

      const arbitration = yield* this.#arbitrate(remaining)
      const conflict =
        arbitration.tie.length === 0
          ? undefined
          : Schema.decodeUnknownSync(CommandRegistrationConflictSchema)(
              {
                commandId,
                reason: "selection-tie",
                redacted: true,
              },
              { onExcessProperty: "error" },
            )
      const conflictCause =
        conflict === undefined
          ? undefined
          : Cause.die(new CommandRegistrationConflictDefect(conflict))
      const conflictDiagnosticExit = yield* Effect.exit(
        conflict === undefined
          ? Effect.void
          : this.#diagnostics.emitCommandRegistrationConflict(conflict),
      )
      const releaseDiagnosticExit = yield* Effect.exit(
        contribution.diagnostic.emitReleased(contribution.capability),
      )
      const beforeScopeCauses = [
        conflictCause,
        Exit.isFailure(conflictDiagnosticExit)
          ? conflictDiagnosticExit.cause
          : undefined,
        Exit.isFailure(releaseDiagnosticExit)
          ? releaseDiagnosticExit.cause
          : undefined,
      ].filter((cause): cause is Cause.Cause<never> => cause !== undefined)
      const [firstBeforeScope, ...restBeforeScope] = beforeScopeCauses
      const beforeScopeCause =
        firstBeforeScope === undefined
          ? undefined
          : restBeforeScope.reduce(
              (combined, cause) => Cause.combine(combined, cause),
              firstBeforeScope,
            )
      const diagnosticScopeExit = yield* Effect.exit(
        Scope.close(
          contribution.diagnosticScope,
          beforeScopeCause === undefined
            ? Exit.void
            : Exit.failCause(beforeScopeCause),
        ),
      )
      const combined =
        beforeScopeCause === undefined
          ? Exit.isFailure(diagnosticScopeExit)
            ? diagnosticScopeExit.cause
            : undefined
          : appendCause(beforeScopeCause, diagnosticScopeExit)
      if (combined === undefined) return
      yield* this.#offerToDistinct(
        combined,
        arbitration.tie
          .map(({ owner }) => owner)
          .concat(
            Exit.isFailure(releaseDiagnosticExit) ||
              Exit.isFailure(diagnosticScopeExit)
              ? [contribution.owner]
              : [],
          ),
      )
      yield* Effect.failCause(combined)
    })
  }

  #activityChangedWithoutPermit(
    owner: CommandRegistrationSurfacePort,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const commandIds = new Set(
        [...(this.#byOwner.get(owner)?.values() ?? [])]
          .filter(({ phase }) => phase === "live")
          .map(({ definition }) => definition.id),
      )
      for (const commandId of commandIds) {
        const arbitration = yield* this.#arbitrate(
          this.#buckets.get(commandId) ?? [],
        )
        if (arbitration.tie.length > 0) {
          yield* this.#rejectConflict(
            {
              commandId,
              reason: "selection-tie",
              redacted: true,
            },
            arbitration.tie.map(({ owner: tiedOwner }) => tiedOwner),
          )
        }
      }
    })
  }

  #arbitrate(
    contributions: ReadonlyArray<CommandArbitrationCandidate>,
  ): Effect.Effect<Arbitration> {
    return Effect.gen(function* () {
      const eligible: Array<{
        readonly contribution: CommandArbitrationCandidate
        readonly focus: number
      }> = []
      for (const contribution of contributions) {
        if (contribution.phase !== "live" || !contribution.current.enabled) {
          continue
        }
        const residence = yield* contribution.owner.residence
        if (
          residence.status !== "resident" ||
          !isEligible(residence.activity)
        ) {
          continue
        }
        eligible.push({
          contribution,
          focus: residence.activity.focus === "focused" ? 1 : 0,
        })
      }
      if (eligible.length === 0) {
        return { selected: undefined, tie: [] }
      }
      const focus = Math.max(...eligible.map((candidate) => candidate.focus))
      const focused = eligible.filter((candidate) => candidate.focus === focus)
      const priority = Math.max(
        ...focused.map(({ contribution }) => contribution.current.priority),
      )
      const highest = focused
        .filter(
          ({ contribution }) => contribution.current.priority === priority,
        )
        .map(({ contribution }) => contribution)
      return highest.length === 1
        ? { selected: highest[0], tie: [] }
        : { selected: undefined, tie: highest }
    })
  }

  #rejectConfiguration(
    owner: CommandRegistrationSurfacePort,
    commandId: CommandDefinitionId,
  ): Effect.Effect<never> {
    const cause = Cause.die(
      new CommandRegistrationConfigurationDefect(commandId),
    )
    return owner.defects.offer(cause).pipe(
      Effect.andThen(Effect.failCause(cause)),
      Effect.catchCause((offerCause) =>
        Cause.hasInterruptsOnly(offerCause)
          ? Effect.failCause(offerCause)
          : Effect.failCause(cause),
      ),
    )
  }

  #rejectConflict(
    input: CommandRegistrationConflict,
    recipients: ReadonlyArray<CommandRegistrationSurfacePort>,
  ): Effect.Effect<never> {
    const conflict = Schema.decodeUnknownSync(
      CommandRegistrationConflictSchema,
    )(input, { onExcessProperty: "error" })
    const conflictCause = Cause.die(
      new CommandRegistrationConflictDefect(conflict),
    )
    return Effect.gen({ self: this }, function* () {
      const diagnosticExit = yield* Effect.exit(
        this.#diagnostics.emitCommandRegistrationConflict(conflict),
      )
      const combined = appendCause(conflictCause, diagnosticExit)
      yield* this.#offerToDistinct(combined, recipients)
      return yield* Effect.failCause(combined)
    })
  }

  #publishCommitted<Publication>(
    contribution: CommandContribution,
    publication: Effect.Effect<Publication>,
  ): Effect.Effect<void> {
    return publication.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : this.#routeCommittedPublication(cause, contribution.owner),
      ),
      Effect.asVoid,
    )
  }

  #routeCommittedPublication(
    cause: Cause.Cause<never>,
    owner: CommandRegistrationSurfacePort,
  ): Effect.Effect<void> {
    return owner.defects
      .offer(cause)
      .pipe(
        Effect.catchCause((offerCause) =>
          Cause.hasInterruptsOnly(offerCause)
            ? Effect.failCause(offerCause)
            : Effect.failCause(cause),
        ),
      )
  }

  #offerToDistinct(
    cause: Cause.Cause<never>,
    recipients: ReadonlyArray<CommandRegistrationSurfacePort>,
  ): Effect.Effect<void> {
    return Effect.forEach(new Set(recipients), ({ defects }) =>
      defects
        .offer(cause)
        .pipe(
          Effect.catchCause((offerCause) =>
            Cause.hasInterruptsOnly(offerCause)
              ? Effect.failCause(offerCause)
              : Effect.void,
          ),
        ),
    ).pipe(Effect.asVoid)
  }
}

export const makeCommandRegistrationRegistry = (
  diagnostics: DiagnosticRuntime,
): Effect.Effect<CommandRegistrationRegistry> =>
  Semaphore.make(1).pipe(
    Effect.map(
      (permit) => new CommandRegistrationRegistry(diagnostics, permit),
    ),
  )
