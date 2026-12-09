import { Context, Deferred, Effect, Exit, Schema, Semaphore } from "effect"

import type { ViewStateDefinition } from "#contracts/view-state"
import type { RuntimeIdentity } from "#internal/runtime-identity"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type EncodedViewStateEvent = Schema.Codec.Encoded<ContextFreeCodec>

interface ActionViewStateTransitionTarget {
  readonly definition: RuntimeIdentity
  readonly dispatch: (
    encodedEvent: EncodedViewStateEvent,
  ) => Effect.Effect<void>
  readonly snapshot: Effect.Effect<unknown>
  readonly drained: Deferred.Deferred<void>
  phase: "open" | "closing" | "closed"
  active: number
}

interface ActionViewStateTransitionLifetime {
  open: boolean
}

interface ActionViewStateTransitionCapability {
  readonly lifetime: ActionViewStateTransitionLifetime
  readonly registry: ActionViewStateTransitionRegistry
}

const CurrentActionViewStateTransition = Context.Reference<
  ActionViewStateTransitionCapability | undefined
>("@outer/constellation/internal/CurrentActionViewStateTransition", {
  defaultValue: () => undefined,
})

interface ActionViewStateTransitionRegistration {
  readonly close: Effect.Effect<void>
}

export interface ActionViewStateTransitionExecution {
  readonly run: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
}

interface ActionViewStateTransitionCensus {
  readonly phase: "open" | "closing" | "closed"
  readonly targetCount: number
  readonly activeTransitions: number
  readonly activeExecutions: number
}

export class ActionViewStateTransitionRegistry {
  readonly #permit = Semaphore.makeUnsafe(1)
  readonly #targets = new Map<
    RuntimeIdentity,
    ActionViewStateTransitionTarget
  >()
  readonly #closeGate = Deferred.makeUnsafe<Exit.Exit<void>>()
  #phase: "open" | "closing" | "closed" = "open"
  #activeExecutions = 0
  #activeTransitions = 0

  readonly execution: ActionViewStateTransitionExecution = Object.freeze({
    run: <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen({ self: this }, function* () {
          const lifetime: ActionViewStateTransitionLifetime = { open: true }
          yield* this.#permit.withPermit(
            Effect.sync(() => {
              if (this.#phase !== "open") {
                throw new TypeError(
                  "Action ViewState transition execution requires an open Surface registry.",
                )
              }
              this.#activeExecutions += 1
            }),
          )
          const exit = yield* Effect.exit(
            restore(
              Effect.provideService(effect, CurrentActionViewStateTransition, {
                lifetime,
                registry: this,
              }),
            ),
          )
          yield* this.#permit.withPermit(
            Effect.sync(() => {
              lifetime.open = false
              this.#activeExecutions -= 1
            }),
          )
          return yield* Exit.isFailure(exit)
            ? Effect.failCause(exit.cause)
            : Effect.succeed(exit.value)
        }),
      ),
  })

  register<
    State extends ContextFreeCodec,
    Event extends ContextFreeCodec,
  >(options: {
    readonly definition: ViewStateDefinition<State, Event>
    readonly dispatch: (encodedEvent: Event["Encoded"]) => Effect.Effect<void>
    readonly snapshot: Effect.Effect<State["Type"]>
  }): Effect.Effect<ActionViewStateTransitionRegistration> {
    return this.#permit.withPermit(
      Effect.sync(() => {
        if (this.#phase !== "open") {
          throw new TypeError(
            "ViewState transition registration requires an open Surface registry.",
          )
        }
        if (this.#targets.has(options.definition)) {
          throw new TypeError(
            "ViewState transition registration requires one nominal owner per definition.",
          )
        }
        const target: ActionViewStateTransitionTarget = {
          definition: options.definition,
          dispatch: (encodedEvent) => {
            const decoded = Schema.decodeUnknownSync(options.definition.event)(
              encodedEvent,
              { onExcessProperty: "error" },
            )
            const canonical = Schema.encodeSync(options.definition.event)(
              decoded,
              { onExcessProperty: "error" },
            )
            return options.dispatch(canonical)
          },
          snapshot: options.snapshot,
          drained: Deferred.makeUnsafe<void>(),
          phase: "open",
          active: 0,
        }
        this.#targets.set(options.definition, target)
        return Object.freeze({ close: this.#closeTarget(target) })
      }),
    )
  }

  transition<State extends ContextFreeCodec, Event extends ContextFreeCodec>(
    lifetime: ActionViewStateTransitionLifetime,
    definition: ViewStateDefinition<State, Event>,
    encodedEvent: Schema.Codec.Encoded<Event>,
  ): Effect.Effect<void> {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen({ self: this }, function* () {
        const target = yield* this.#permit.withPermit(
          Effect.sync(() => {
            if (!lifetime.open || this.#phase !== "open") {
              throw new TypeError(
                "ViewState transition requires the current Action execution.",
              )
            }
            const target = this.#targets.get(definition)
            if (target === undefined || target.phase !== "open") {
              throw new TypeError(
                "ViewState transition requires a nominal open owner in the same Surface occurrence.",
              )
            }
            target.active += 1
            this.#activeTransitions += 1
            return target
          }),
        )
        const exit = yield* Effect.exit(
          restore(
            Effect.provideService(
              target.dispatch(encodedEvent),
              CurrentActionViewStateTransition,
              undefined,
            ),
          ),
        )
        yield* this.#finishTargetOperation(target, true)
        return yield* Exit.isFailure(exit)
          ? Effect.failCause(exit.cause)
          : Effect.void
      }),
    )
  }

  read<State extends ContextFreeCodec, Event extends ContextFreeCodec>(
    lifetime: ActionViewStateTransitionLifetime,
    definition: ViewStateDefinition<State, Event>,
  ): Effect.Effect<State["Type"]> {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen({ self: this }, function* () {
        const target = yield* this.#permit.withPermit(
          Effect.sync(() => {
            if (!lifetime.open || this.#phase !== "open") {
              throw new TypeError(
                "ViewState read requires the current Action execution.",
              )
            }
            const target = this.#targets.get(definition)
            if (target === undefined || target.phase !== "open") {
              throw new TypeError(
                "ViewState read requires a nominal open owner in the same Surface occurrence.",
              )
            }
            target.active += 1
            return target
          }),
        )
        const exit = yield* Effect.exit(restore(target.snapshot))
        yield* this.#finishTargetOperation(target, false)
        if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause)
        // SAFETY: The target is recovered only by the exact nominal generic ViewState definition supplied to this read.
        // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- the private heterogeneous target registry preserves the exact definition identity as its type witness.
        return exit.value as State["Type"]
      }),
    )
  }

  readonly close: Effect.Effect<void> = Effect.uninterruptible(
    Effect.gen({ self: this }, function* () {
      const targets = yield* this.#permit.withPermit(
        Effect.sync(() => {
          if (this.#phase === "closed") return undefined
          if (this.#phase === "closing") return null
          this.#phase = "closing"
          const targets = [...this.#targets.values()]
          this.#targets.clear()
          for (const target of targets) {
            target.phase = "closing"
            if (target.active === 0) {
              target.phase = "closed"
              Deferred.doneUnsafe(target.drained, Effect.void)
            }
          }
          return targets
        }),
      )
      if (targets === undefined || targets === null) {
        const completion = yield* Deferred.await(this.#closeGate)
        return yield* Exit.isFailure(completion)
          ? Effect.failCause(completion.cause)
          : Effect.void
      }
      yield* Effect.forEach(
        targets,
        (target) => Deferred.await(target.drained),
        {
          discard: true,
        },
      )
      yield* this.#permit.withPermit(
        Effect.sync(() => {
          this.#phase = "closed"
        }),
      )
      Deferred.doneUnsafe(this.#closeGate, Effect.succeed(Exit.void))
      return undefined
    }),
  )

  readonly census: Effect.Effect<ActionViewStateTransitionCensus> =
    this.#permit.withPermit(
      Effect.sync(() => ({
        phase: this.#phase,
        targetCount: this.#targets.size,
        activeTransitions: this.#activeTransitions,
        activeExecutions: this.#activeExecutions,
      })),
    )

  #closeTarget(target: ActionViewStateTransitionTarget): Effect.Effect<void> {
    return Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const wait = yield* this.#permit.withPermit(
          Effect.sync(() => {
            if (target.phase === "closed") return false
            if (target.phase === "closing") return true
            target.phase = "closing"
            this.#targets.delete(target.definition)
            if (target.active === 0) {
              target.phase = "closed"
              Deferred.doneUnsafe(target.drained, Effect.void)
            }
            return true
          }),
        )
        if (wait) yield* Deferred.await(target.drained)
      }),
    )
  }

  #finishTargetOperation(
    target: ActionViewStateTransitionTarget,
    transition: boolean,
  ): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.sync(() => {
        target.active -= 1
        if (transition) this.#activeTransitions -= 1
        if (target.phase === "closing" && target.active === 0) {
          target.phase = "closed"
          Deferred.doneUnsafe(target.drained, Effect.void)
        }
      }),
    )
  }
}

export const transitionActionViewState = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
>(
  definition: ViewStateDefinition<State, Event>,
  encodedEvent: Schema.Codec.Encoded<Event>,
): Effect.Effect<void> =>
  Effect.flatMap(CurrentActionViewStateTransition, (capability) =>
    capability === undefined
      ? Effect.die(
          new TypeError(
            "ViewState transition requires one current admitted Action execution.",
          ),
        )
      : capability.registry.transition(
          capability.lifetime,
          definition,
          encodedEvent,
        ),
  )

export const readActionViewState = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
>(
  definition: ViewStateDefinition<State, Event>,
): Effect.Effect<State["Type"]> =>
  Effect.flatMap(CurrentActionViewStateTransition, (capability) =>
    capability === undefined
      ? Effect.die(
          new TypeError(
            "ViewState read requires one current admitted Action execution.",
          ),
        )
      : capability.registry.read(capability.lifetime, definition),
  )
