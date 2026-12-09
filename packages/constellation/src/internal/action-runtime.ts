import {
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  Option,
  Schema,
  Semaphore,
} from "effect"

import {
  type ActionDefinition,
  type ActionDefinitionId,
  type ActionRequiredServices,
  ActionExecutionStateSchema,
} from "#contracts/action"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import type { Projection } from "#contracts/projection"
import {
  inspectActionDefinition,
  type ActionDefinitionInspection,
} from "#internal/action-definition"
import type { ActionDiagnosticPublication } from "#internal/action-diagnostics"
import type { ResourceRefreshPort } from "#internal/action-fact-admission"
import {
  type ActionDefectRecipient,
  type ActionDispatchCompletion,
  type ActionOwner,
  type ActionOwnerCensus,
  makeActionOwner,
} from "#internal/action-owner"
import { ActionViewStateTransitionRegistry } from "#internal/action-view-state-transition"
import type { SurfaceDefectRecipient } from "#internal/partition-surface-registry"
import type { ProjectionDiagnosticPublication } from "#internal/projection-diagnostics"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import { inspectAdmittedSurfaceInstance } from "#internal/surface-admission"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type RedactedDataCodec = Schema.Codec<{ readonly redacted: true }, unknown>
type ServiceTags = ReadonlyArray<Context.Service.Any>

const routeDefectCause = <A, R>(
  recipient: ActionDefectRecipient,
  effect: Effect.Effect<A, never, R>,
): Effect.Effect<A, never, R> =>
  effect.pipe(
    Effect.catchCause((cause) =>
      Cause.hasDies(cause)
        ? recipient.offer(cause).pipe(Effect.andThen(Effect.failCause(cause)))
        : Effect.failCause(cause),
    ),
  )

interface SurfaceActionOwnerPort {
  readonly forkTask: <A, E, R>(
    task: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Fiber.Fiber<A, E>, never, R>
  readonly actionPublicationFor: (
    owner: RuntimeIdentity,
    definitionId: ActionDefinitionId,
  ) => ActionDiagnosticPublication
  readonly projectionPublicationFor: (
    owner: RuntimeIdentity,
    definitionId: string,
  ) => ProjectionDiagnosticPublication
}

interface ClosableActionOwner {
  readonly close: Effect.Effect<void>
  readonly inspect: Effect.Effect<ActionOwnerCensus>
}

export interface SurfaceActionRuntimeCensus {
  readonly phase: "open" | "closing" | "closed"
  readonly ownerCount: number
  readonly owners: ReadonlyArray<ActionOwnerCensus>
  readonly pendingDefects: number
}

export interface ActionRuntimeBinding<
  Input extends ContextFreeCodec,
  Success extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  FailurePresentation extends ContextFreeCodec,
> {
  readonly projection: Projection<
    ReturnType<
      typeof ActionExecutionStateSchema<Success, Failure, FailurePresentation>
    >
  >
  readonly dispatch: (
    encodedInput: Input["Encoded"],
  ) => Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >,
    never,
    ActionRequiredServices<Requires>
  >
  readonly dispatchDelegated: (
    encodedInput: Input["Encoded"],
  ) => Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >,
    never,
    ActionRequiredServices<Requires>
  >
  readonly admit: (
    encodedInput: Input["Encoded"],
    context: Context.Context<never>,
  ) => Effect.Effect<void>
}

export interface SurfaceActionRuntime {
  readonly bind: <
    Input extends ContextFreeCodec,
    Success extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends ContextFreeCodec,
    Diagnostics extends RedactedDataCodec,
    FailurePresentation extends ContextFreeCodec,
    Idempotency extends ContextFreeCodec,
    OutcomeFact extends ContextFreeCodec = never,
  >(
    definition: ActionDefinition<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
  ) => Effect.Effect<
    ActionRuntimeBinding<Input, Success, Failure, Requires, FailurePresentation>
  >
  readonly defects: {
    readonly take: Effect.Effect<Cause.Cause<never>>
    readonly pending: Effect.Effect<number>
  }
  readonly viewStateTransitions: ActionViewStateTransitionRegistry
  readonly inspect: Effect.Effect<SurfaceActionRuntimeCensus>
  readonly close: Effect.Effect<void>
}

const selectRequiredContext = <Requires extends ServiceTags>(
  requires: Requires,
  source: Context.Context<never>,
): Context.Context<ActionRequiredServices<Requires>> => {
  const selected = new Map<string, Context.Service.Shape<Requires[number]>>()
  for (const service of requires) {
    const value = Context.getOption(source, service)
    if (Option.isNone(value)) {
      throw new Error(`Missing declared Action service ${service.key}.`)
    }
    selected.set(service.key, value.value)
  }
  return Context.makeUnsafe<ActionRequiredServices<Requires>>(selected)
}

class SurfaceActionRuntimeImplementation implements SurfaceActionRuntime {
  readonly #surface: SurfaceActionOwnerPort
  readonly #refreshPort: ResourceRefreshPort | undefined
  readonly #defects: SurfaceDefectRecipient
  readonly #defectRecipient: ActionDefectRecipient
  readonly #permit: Semaphore.Semaphore
  readonly #viewStateTransitions: ActionViewStateTransitionRegistry
  readonly #actionDefinitionIds: ReadonlySet<ActionDefinitionId>
  readonly #owners = new Map<object, ClosableActionOwner>()
  readonly #admissionOrder: Array<ClosableActionOwner> = []
  #phase: "open" | "closing" | "closed" = "open"
  #closeExit: Exit.Exit<void> | undefined

  constructor(options: {
    readonly surface: SurfaceActionOwnerPort
    readonly refreshPort: ResourceRefreshPort | undefined
    readonly defects: SurfaceDefectRecipient
    readonly permit: Semaphore.Semaphore
    readonly viewStateTransitions: ActionViewStateTransitionRegistry
    readonly actionDefinitionIds: ReadonlySet<ActionDefinitionId>
  }) {
    this.#surface = options.surface
    this.#refreshPort = options.refreshPort
    this.#defects = options.defects
    this.#defectRecipient = options.defects
    this.#permit = options.permit
    this.#viewStateTransitions = options.viewStateTransitions
    this.#actionDefinitionIds = options.actionDefinitionIds
  }

  bind<
    Input extends ContextFreeCodec,
    Success extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends ContextFreeCodec,
    Diagnostics extends RedactedDataCodec,
    FailurePresentation extends ContextFreeCodec,
    Idempotency extends ContextFreeCodec,
    OutcomeFact extends ContextFreeCodec = never,
  >(
    definition: ActionDefinition<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
  ): Effect.Effect<
    ActionRuntimeBinding<Input, Success, Failure, Requires, FailurePresentation>
  > {
    return routeDefectCause(
      this.#defectRecipient,
      this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          if (this.#phase !== "open") {
            return yield* Effect.die("Action runtime is closed to binding.")
          }
          if (
            definition.outcomeFacts !== undefined &&
            this.#refreshPort === undefined
          ) {
            return yield* Effect.die(
              "Action outcome-fact definitions require an admitted delivery boundary.",
            )
          }
          const inspection = Option.getOrThrow(
            inspectActionDefinition(definition),
          )
          const existing = this.#owners.get(definition)
          // SAFETY: the owner map is keyed by the exact nominal definition object, so a hit was created with this definition's same generic parameters.
          const existingOwner =
            existing === undefined
              ? undefined
              : // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Nominal definition identity selects the same generically typed private owner created below.
                (existing as ActionOwner<
                  Input,
                  Success,
                  Failure,
                  Requires,
                  Key,
                  Diagnostics,
                  FailurePresentation,
                  Idempotency,
                  OutcomeFact
                >)
          const owner =
            existingOwner === undefined
              ? yield* this.#makeOwner(definition, inspection)
              : existingOwner
          if (existing === undefined) {
            this.#owners.set(definition, owner)
            this.#admissionOrder.push(owner)
          }
          return {
            projection: owner.projection,
            dispatch: (encodedInput) =>
              this.#dispatch(
                definition,
                inspection,
                owner,
                encodedInput,
                "surface",
              ),
            dispatchDelegated: (encodedInput) =>
              this.#dispatch(
                definition,
                inspection,
                owner,
                encodedInput,
                "caller",
              ),
            admit: (encodedInput, context) =>
              this.#admit(definition, inspection, owner, encodedInput, context),
          }
        }),
      ),
    )
  }

  get defects(): SurfaceActionRuntime["defects"] {
    return {
      take: this.#defects.take,
      pending: this.#defects.pending,
    }
  }

  get viewStateTransitions(): ActionViewStateTransitionRegistry {
    return this.#viewStateTransitions
  }

  get inspect(): Effect.Effect<SurfaceActionRuntimeCensus> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        return {
          phase: this.#phase,
          ownerCount: this.#owners.size,
          owners: yield* Effect.forEach(
            this.#admissionOrder,
            (owner) => owner.inspect,
          ),
          pendingDefects: yield* this.#defects.pending,
        }
      }),
    )
  }

  get close(): Effect.Effect<void> {
    return Effect.uninterruptible(
      this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          if (this.#phase === "closed") {
            if (
              this.#closeExit !== undefined &&
              Exit.isFailure(this.#closeExit)
            ) {
              yield* Effect.failCause(this.#closeExit.cause)
            }
            return
          }
          if (this.#phase === "closing") {
            yield* Effect.die("Action runtime close reentered.")
          }
          this.#phase = "closing"
          const exits = yield* Effect.forEach(this.#admissionOrder, (owner) =>
            Effect.exit(owner.close),
          )
          const transitionExit = yield* Effect.exit(
            this.#viewStateTransitions.close,
          )
          const causes = [
            ...exits.flatMap((exit) =>
              Exit.isFailure(exit) ? [exit.cause] : [],
            ),
            ...(Exit.isFailure(transitionExit) ? [transitionExit.cause] : []),
          ]
          const [first, ...rest] = causes
          const closeExit =
            first === undefined
              ? Exit.void
              : Exit.failCause(
                  rest.reduce(
                    (combined, cause) => Cause.combine(combined, cause),
                    first,
                  ),
                )
          this.#owners.clear()
          this.#admissionOrder.length = 0
          this.#phase = "closed"
          this.#closeExit = closeExit
          if (Exit.isFailure(closeExit)) {
            yield* Effect.failCause(closeExit.cause)
          }
        }),
      ),
    )
  }

  #makeOwner<
    Input extends ContextFreeCodec,
    Success extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends ContextFreeCodec,
    Diagnostics extends RedactedDataCodec,
    FailurePresentation extends ContextFreeCodec,
    Idempotency extends ContextFreeCodec,
    OutcomeFact extends ContextFreeCodec = never,
  >(
    definition: ActionDefinition<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    inspection: ActionDefinitionInspection<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
  ): Effect.Effect<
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
  > {
    const ownerIdentity = Object.freeze({})
    return makeActionOwner({
      definition,
      inspection,
      refreshPort: this.#refreshPort,
      diagnostics: this.#surface.actionPublicationFor(
        ownerIdentity,
        definition.id,
      ),
      projectionDiagnostics: this.#surface.projectionPublicationFor(
        ownerIdentity,
        `action:${definition.id}`,
      ),
      defects: this.#defectRecipient,
      viewStateTransition: this.#actionDefinitionIds.has(definition.id)
        ? this.#viewStateTransitions.execution
        : undefined,
    })
  }

  #dispatch<
    Input extends ContextFreeCodec,
    Success extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends ContextFreeCodec,
    Diagnostics extends RedactedDataCodec,
    FailurePresentation extends ContextFreeCodec,
    Idempotency extends ContextFreeCodec,
    OutcomeFact extends ContextFreeCodec = never,
  >(
    definition: ActionDefinition<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    inspection: ActionDefinitionInspection<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    owner: ActionOwner<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    encodedInput: Input["Encoded"],
    defectCustody: "surface" | "caller",
  ): Effect.Effect<
    ActionDispatchCompletion<
      Success["Type"],
      Failure["Type"],
      FailurePresentation["Type"]
    >,
    never,
    ActionRequiredServices<Requires>
  > {
    return Effect.gen({ self: this }, function* () {
      const prepared = yield* defectCustody === "surface"
        ? routeDefectCause(
            this.#defectRecipient,
            this.#prepare(definition, inspection, encodedInput),
          )
        : this.#prepare(definition, inspection, encodedInput)
      const fiber = yield* this.#surface.forkTask(
        defectCustody === "surface"
          ? owner.dispatch(
              prepared.input,
              prepared.canonicalKey,
              prepared.context,
            )
          : owner.dispatchDelegated(
              prepared.input,
              prepared.canonicalKey,
              prepared.context,
            ),
      )
      return yield* Fiber.join(fiber).pipe(
        Effect.onInterrupt(() =>
          Fiber.interrupt(fiber).pipe(
            Effect.andThen(Fiber.await(fiber)),
            Effect.flatMap((exit) =>
              defectCustody === "caller" &&
              Exit.isFailure(exit) &&
              !Cause.hasInterruptsOnly(exit.cause)
                ? Effect.failCause(exit.cause)
                : Effect.void,
            ),
          ),
        ),
      )
    })
  }

  #admit<
    Input extends ContextFreeCodec,
    Success extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends ContextFreeCodec,
    Diagnostics extends RedactedDataCodec,
    FailurePresentation extends ContextFreeCodec,
    Idempotency extends ContextFreeCodec,
    OutcomeFact extends ContextFreeCodec = never,
  >(
    definition: ActionDefinition<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    inspection: ActionDefinitionInspection<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    owner: ActionOwner<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    encodedInput: Input["Encoded"],
    context: Context.Context<never>,
  ): Effect.Effect<void> {
    return this.#prepareWithContext(
      definition,
      inspection,
      encodedInput,
      context,
    ).pipe(
      Effect.flatMap((prepared) =>
        owner.admit(prepared.input, prepared.canonicalKey, prepared.context),
      ),
    )
  }

  #prepareWithContext<
    Input extends ContextFreeCodec,
    Success extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends ContextFreeCodec,
    Diagnostics extends RedactedDataCodec,
    FailurePresentation extends ContextFreeCodec,
    Idempotency extends ContextFreeCodec,
    OutcomeFact extends ContextFreeCodec = never,
  >(
    definition: ActionDefinition<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    inspection: ActionDefinitionInspection<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    encodedInput: Input["Encoded"],
    source: Context.Context<never>,
  ): Effect.Effect<{
    readonly input: Input["Type"]
    readonly canonicalKey: string | undefined
    readonly context: Context.Context<ActionRequiredServices<Requires>>
  }> {
    return Effect.gen(function* () {
      const input = Schema.decodeUnknownSync(definition.input)(encodedInput, {
        onExcessProperty: "error",
      })
      let canonicalKey: string | undefined
      if (inspection.concurrency.policy === "serialize-by-key") {
        const selected = inspection.concurrency.key.select(input)
        const encoded = Schema.encodeSync(inspection.concurrency.key.codec)(
          selected,
          { onExcessProperty: "error" },
        )
        if (typeof encoded !== "string") {
          return yield* Effect.die("Action lane keys must encode as strings.")
        }
        const decoded = Schema.decodeUnknownSync(
          inspection.concurrency.key.codec,
        )(encoded, { onExcessProperty: "error" })
        const reencoded = Schema.encodeSync(inspection.concurrency.key.codec)(
          decoded,
          { onExcessProperty: "error" },
        )
        if (reencoded !== encoded) {
          return yield* Effect.die("Action lane keys must be canonical.")
        }
        canonicalKey = encoded
      }
      return {
        input,
        canonicalKey,
        context: selectRequiredContext(definition.requires, source),
      }
    })
  }

  #prepare<
    Input extends ContextFreeCodec,
    Success extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends ContextFreeCodec,
    Diagnostics extends RedactedDataCodec,
    FailurePresentation extends ContextFreeCodec,
    Idempotency extends ContextFreeCodec,
    OutcomeFact extends ContextFreeCodec = never,
  >(
    definition: ActionDefinition<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    inspection: ActionDefinitionInspection<
      Input,
      Success,
      Failure,
      Requires,
      Key,
      Diagnostics,
      FailurePresentation,
      Idempotency,
      OutcomeFact
    >,
    encodedInput: Input["Encoded"],
  ): Effect.Effect<
    {
      readonly input: Input["Type"]
      readonly canonicalKey: string | undefined
      readonly context: Context.Context<ActionRequiredServices<Requires>>
    },
    never,
    ActionRequiredServices<Requires>
  > {
    return Effect.gen(function* () {
      const input = Schema.decodeUnknownSync(definition.input)(encodedInput, {
        onExcessProperty: "error",
      })
      let canonicalKey: string | undefined
      if (inspection.concurrency.policy === "serialize-by-key") {
        const selected = inspection.concurrency.key.select(input)
        const encoded = Schema.encodeSync(inspection.concurrency.key.codec)(
          selected,
          { onExcessProperty: "error" },
        )
        if (typeof encoded !== "string") {
          return yield* Effect.die("Action lane keys must encode as strings.")
        }
        const decoded = Schema.decodeUnknownSync(
          inspection.concurrency.key.codec,
        )(encoded, { onExcessProperty: "error" })
        const reencoded = Schema.encodeSync(inspection.concurrency.key.codec)(
          decoded,
          { onExcessProperty: "error" },
        )
        if (reencoded !== encoded) {
          return yield* Effect.die("Action lane keys must be canonical.")
        }
        canonicalKey = encoded
      }
      const source = yield* Effect.context<ActionRequiredServices<Requires>>()
      return {
        input,
        canonicalKey,
        context: selectRequiredContext(definition.requires, source),
      }
    })
  }
}

export const makeSurfaceActionRuntime = (options: {
  readonly instance: AdmittedSurfaceInstance
}): Effect.Effect<SurfaceActionRuntime> =>
  Effect.gen(function* () {
    const admitted = inspectAdmittedSurfaceInstance(options.instance)
    if (Option.isNone(admitted)) {
      return yield* Effect.die(
        "Action runtime requires a genuine admitted Surface instance.",
      )
    }
    const current = yield* admitted.value.registry.admissionFor(
      admitted.value.occurrenceKey,
    )
    if (
      Option.isNone(current) ||
      current.value.instance !== options.instance ||
      !(yield* admitted.value.registry.isCurrentOwner(admitted.value.owner))
    ) {
      return yield* Effect.die(
        "Action runtime requires a current admitted Surface instance.",
      )
    }
    const refreshPort = yield* admitted.value.registry.resourceRefreshPort
    const defects = yield* admitted.value.registry.defectRecipientFor(
      admitted.value.owner,
    )
    const viewStateTransitions = new ActionViewStateTransitionRegistry()
    return yield* admitted.value.owner.runBinding<
      SurfaceActionRuntimeImplementation,
      never,
      never
    >(
      Effect.acquireRelease(
        Effect.gen(function* () {
          return new SurfaceActionRuntimeImplementation({
            surface: admitted.value.owner,
            refreshPort: Option.getOrUndefined(refreshPort),
            defects,
            permit: yield* Semaphore.make(1),
            viewStateTransitions,
            actionDefinitionIds: new Set(
              admitted.value.definition.actions.map((action) => action.id),
            ),
          })
        }),
        (runtime) => runtime.close,
      ),
    )
  })
