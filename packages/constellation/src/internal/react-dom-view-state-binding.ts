import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Queue,
  Ref,
  Schema,
} from "effect"
import {
  createContext,
  createElement,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter owns ViewState receipt setup and cleanup.
  useContext,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter owns ViewState receipt setup and cleanup.
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react"
import { flushSync } from "react-dom"

import type { Projection, ProjectionSnapshot } from "#contracts/projection"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import type { ViewStateDefinition } from "#contracts/view-state"
import {
  type ApplicationActionAccess,
  assertApplicationActionAccessFor,
} from "#internal/application-action-access"
import {
  enterSynchronousRender,
  exitSynchronousRender,
  isSynchronousRenderActive,
} from "#internal/render-phase"
import { inspectViewStateDefinition } from "#internal/view-state-definition"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import type { ReactResourceBinding } from "#internal/react-resource-binding"
import {
  acquireViewStateOwner,
  inspectViewStateOwner,
  inspectViewStateOwnerRegistryCensus,
  type ViewStateOwner,
} from "#internal/view-state-owner"
import { inspectAdmittedSurfaceInstance } from "#internal/surface-admission"
import { useProjection } from "#internal/use-projection"

type ContextFreeCodec = Schema.Codec<unknown, unknown> & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}

interface ViewStateReceiptCensus {
  readonly listenerCount: number
  readonly mounted: boolean
  readonly ownerBound: boolean
  readonly pendingDispatches: number
}

interface ViewStateReceiptTask {
  readonly census: ViewStateReceiptCensus
  readonly close: Effect.Effect<void>
  mount(): void
  unmount(): void
}

type ViewStateOwnerSettlement =
  | {
      readonly _tag: "completed"
      readonly exit: Exit.Exit<void>
    }
  | { readonly _tag: "closed" }

class ReactDomViewStateReceipt<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
> implements ViewStateReceiptTask {
  readonly #access: ApplicationActionAccess
  readonly #instance: AdmittedSurfaceInstance
  readonly #definition: ViewStateDefinition<State, Event>
  readonly #fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>
  readonly #ownerSettlements: Queue.Enqueue<ViewStateOwnerSettlement>
  readonly #resourceBinding: ReactResourceBinding
  readonly #closeGate = Deferred.makeUnsafe<void>()
  readonly #listeners = new Set<() => void>()
  readonly #initialSnapshot: ProjectionSnapshot<State>
  readonly projection: Projection<State>
  #owner: ViewStateOwner<State, Event> | undefined
  #ownerCompletion: Deferred.Deferred<Exit.Exit<void>> | undefined
  #ownerFiber: Fiber.Fiber<void> | undefined
  #unsubscribe: (() => void) | undefined
  #mounted = false
  #closed = false
  #pendingDispatches = 0

  constructor(options: {
    readonly access: ApplicationActionAccess
    readonly instance: AdmittedSurfaceInstance
    readonly definition: ViewStateDefinition<State, Event>
    readonly fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>
    readonly ownerSettlements: Queue.Enqueue<ViewStateOwnerSettlement>
    readonly resourceBinding: ReactResourceBinding
  }) {
    this.#access = options.access
    this.#instance = options.instance
    this.#definition = options.definition
    this.#fork = options.fork
    this.#ownerSettlements = options.ownerSettlements
    this.#resourceBinding = options.resourceBinding
    const inspection = Option.getOrThrow(
      inspectViewStateDefinition(options.definition),
    )
    const existingOwner = Option.getOrUndefined(
      inspectViewStateOwner(options.access, options.definition),
    )
    if (existingOwner !== undefined) {
      this.#initialSnapshot = existingOwner.projection.getSnapshot()
    } else if (inspection.acquired === undefined) {
      this.#initialSnapshot = Object.freeze({
        version: 0,
        value: inspection.initial,
      })
    } else {
      throw new TypeError(
        "React DOM ViewState requires acquired definitions to be pre-acquired by their exact Surface occurrence.",
      )
    }
    this.projection = Object.freeze({
      id: `view-state-receipt:${options.definition.id}`,
      schema: options.definition.state,
      getSnapshot: this.#getProjectionSnapshot,
      subscribe: this.#subscribe,
    })
    if (existingOwner !== undefined) this.#bindOwner(existingOwner)
  }

  get definition(): ViewStateDefinition<State, Event> {
    return this.#definition
  }

  readonly #subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  readonly dispatch = (event: Schema.Codec.Encoded<Event>): void => {
    if (isSynchronousRenderActive()) {
      throw new TypeError(
        "React DOM ViewState cannot dispatch during synchronous render.",
      )
    }
    if (!this.#mounted || this.#closed) {
      throw new TypeError(
        "React DOM ViewState dispatch requires a committed mounted hook receipt.",
      )
    }
    this.#pendingDispatches += 1
    this.#fork(
      this.#acquireOwnerEffect().pipe(
        Effect.flatMap((owner) => owner.dispatch(event)),
        Effect.exit,
        Effect.ensuring(
          Effect.sync(() => {
            this.#pendingDispatches -= 1
          }),
        ),
        Effect.asVoid,
      ),
    )
  }

  mount(): void {
    if (this.#closed) {
      throw new TypeError("React DOM ViewState receipt is closed.")
    }
    this.#mounted = true
    this.#subscribeProjection()
    if (this.#owner !== undefined || this.#ownerFiber !== undefined) return
    const completion = Deferred.makeUnsafe<Exit.Exit<void>>()
    this.#ownerCompletion = completion
    this.#ownerFiber = this.#fork(
      this.#acquireOwnerEffect().pipe(
        Effect.asVoid,
        Effect.onExit((exit) =>
          Effect.uninterruptible(
            Queue.offer(this.#ownerSettlements, {
              _tag: "completed",
              exit,
            }).pipe(
              Effect.andThen(Deferred.succeed(completion, exit)),
              Effect.asVoid,
            ),
          ),
        ),
        Effect.exit,
        Effect.asVoid,
      ),
    )
  }

  unmount(): void {
    this.#mounted = false
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
  }

  readonly close: Effect.Effect<void> = Effect.uninterruptible(
    Effect.suspend(() => {
      if (this.#closed) return Deferred.await(this.#closeGate)
      this.#closed = true
      return Effect.gen({ self: this }, function* () {
        this.unmount()
        this.#listeners.clear()
        const ownerFiber = this.#ownerFiber
        this.#ownerFiber = undefined
        if (ownerFiber === undefined) return
        yield* Fiber.interrupt(ownerFiber)
        yield* Fiber.await(ownerFiber)
        const completion = this.#ownerCompletion
        if (completion !== undefined && !Deferred.isDoneUnsafe(completion)) {
          yield* Deferred.succeed(completion, Exit.void)
        }
      }).pipe(
        Effect.exit,
        Effect.flatMap((exit) =>
          Deferred.done(this.#closeGate, exit).pipe(
            Effect.andThen(replayCloseExit(exit)),
          ),
        ),
      )
    }),
  )

  get census(): ViewStateReceiptCensus {
    return {
      listenerCount: this.#listeners.size,
      mounted: this.#mounted,
      ownerBound: this.#owner !== undefined,
      pendingDispatches: this.#pendingDispatches,
    }
  }

  #acquireOwnerEffect(): Effect.Effect<ViewStateOwner<State, Event>> {
    return acquireViewStateOwner({
      access: this.#access,
      instance: this.#instance,
      definition: this.#definition,
    }).pipe(
      Effect.tap((owner) =>
        Effect.sync(() => {
          this.#bindOwner(owner)
        }),
      ),
    )
  }

  #bindOwner(owner: ViewStateOwner<State, Event>): void {
    if (this.#owner === owner) return
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
    this.#owner = owner
    this.#subscribeProjection()
    this.#notifyListeners()
  }

  #subscribeProjection(): void {
    if (
      !this.#mounted ||
      this.#closed ||
      this.#owner === undefined ||
      this.#unsubscribe !== undefined
    ) {
      return
    }
    this.#unsubscribe = this.#owner.projection.subscribe(this.#notifyListeners)
  }

  readonly #notifyListeners = (): void => {
    if (this.#listeners.size === 0) return
    this.#resourceBinding.beginViewStatePublication()
    enterSynchronousRender()
    try {
      flushSync(() => {
        for (const listener of this.#listeners) listener()
      })
    } finally {
      try {
        exitSynchronousRender()
      } finally {
        this.#resourceBinding.completeViewStatePublication()
      }
    }
  }

  readonly #getProjectionSnapshot = (): ProjectionSnapshot<State> =>
    this.#owner?.projection.getSnapshot() ?? this.#initialSnapshot
}

export interface ReactDomViewStateBinding {
  readonly ownerSettlement: Effect.Effect<Option.Option<Cause.Cause<never>>>
  readonly close: Effect.Effect<void>
  readonly makeReceipt: <
    State extends ContextFreeCodec,
    Event extends ContextFreeCodec,
  >(
    definition: ViewStateDefinition<State, Event>,
  ) => ReactDomViewStateReceipt<State, Event>
  readonly mount: (receipt: ViewStateReceiptTask) => void
  readonly unmount: (receipt: ViewStateReceiptTask) => void
  readonly census: Effect.Effect<{
    readonly phase: "open" | "closed"
    readonly listenerCount: number
    readonly ownerCount: number
    readonly pendingDispatches: number
    readonly projectionAllocations: number
    readonly projectionRetirements: number
    readonly receiptCount: number
  }>
}

const physicalViewStateBindings = new WeakMap<
  RuntimeIdentity,
  ReactDomViewStateBinding
>()

export const registerReactDomPhysicalViewStateBinding = (
  physicalBinding: RuntimeIdentity,
  viewStateBinding: ReactDomViewStateBinding,
): void => {
  physicalViewStateBindings.set(physicalBinding, viewStateBinding)
}

export const aliasReactDomPhysicalViewStateBinding = (
  sourceBinding: RuntimeIdentity,
  alias: RuntimeIdentity,
): void => {
  const binding = physicalViewStateBindings.get(sourceBinding)
  if (binding !== undefined) physicalViewStateBindings.set(alias, binding)
}

const ViewStateBindingContext = createContext<ReactDomViewStateBinding | null>(
  null,
)

export const ReactDomViewStateBindingProvider = ({
  binding,
  children,
}: {
  readonly binding: ReactDomViewStateBinding
  readonly children?: ReactNode
}): ReactNode =>
  createElement(ViewStateBindingContext.Provider, { value: binding }, children)

const replayCloseExit = (exit: Exit.Exit<void>): Effect.Effect<void> =>
  Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.void

export const makeReactDomViewStateBinding = (options: {
  readonly access: ApplicationActionAccess
  readonly instance: AdmittedSurfaceInstance
  readonly fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>
  readonly resourceBinding: ReactResourceBinding
}): Effect.Effect<ReactDomViewStateBinding> =>
  assertApplicationActionAccessFor(options.access, options.instance).pipe(
    Effect.andThen(
      Effect.gen(function* () {
        const admitted = Option.getOrThrow(
          inspectAdmittedSurfaceInstance(options.instance),
        )
        const acquiredDefinitions = new Set<RuntimeIdentity>(
          admitted.definition.viewStates,
        )
        const receipts = new Set<ViewStateReceiptTask>()
        const issuedReceipts = new WeakSet<ViewStateReceiptTask>()
        const ownerSettlements =
          yield* Queue.unbounded<ViewStateOwnerSettlement>()
        const closeClaim = yield* Ref.make(false)
        const closeGate = yield* Deferred.make<void>()
        let phase: "open" | "closed" = "open"

        const close: Effect.Effect<void> = Effect.uninterruptible(
          Effect.gen(function* () {
            const winner = yield* Ref.modify(
              closeClaim,
              (claimed) => [!claimed, true] as const,
            )
            if (!winner) return yield* Deferred.await(closeGate)
            phase = "closed"
            const exits = yield* Effect.forEach(receipts, (receipt) =>
              Effect.exit(receipt.close),
            )
            receipts.clear()
            yield* Queue.offer(ownerSettlements, { _tag: "closed" })
            const causes = exits.flatMap((exit) =>
              Exit.isFailure(exit) ? [exit.cause] : [],
            )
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
            yield* Deferred.done(closeGate, closeExit)
            return yield* replayCloseExit(closeExit)
          }),
        )

        return {
          ownerSettlement: Effect.suspend(
            function awaitOwnerSettlement(): Effect.Effect<
              Option.Option<Cause.Cause<never>>
            > {
              return Queue.take(ownerSettlements).pipe(
                Effect.flatMap((settlement) => {
                  if (settlement._tag === "closed") {
                    return Effect.succeed(Option.none())
                  }
                  if (
                    Exit.isFailure(settlement.exit) &&
                    !Cause.hasInterruptsOnly(settlement.exit.cause)
                  ) {
                    return Effect.succeed(Option.some(settlement.exit.cause))
                  }
                  return awaitOwnerSettlement()
                }),
              )
            },
          ),
          close,
          makeReceipt: (definition) => {
            if (phase === "closed") {
              throw new TypeError("React DOM ViewState binding is closed.")
            }
            const definitionInspection = Option.getOrUndefined(
              inspectViewStateDefinition(definition),
            )
            if (definitionInspection === undefined) {
              throw new TypeError(
                "React DOM ViewState requires one genuine nominal definition.",
              )
            }
            if (
              definitionInspection.acquired !== undefined &&
              !acquiredDefinitions.has(definition)
            ) {
              throw new TypeError(
                "React DOM ViewState requires acquired definitions from the exact Surface roster.",
              )
            }
            const receipt = new ReactDomViewStateReceipt({
              access: options.access,
              instance: options.instance,
              definition,
              fork: options.fork,
              ownerSettlements,
              resourceBinding: options.resourceBinding,
            })
            issuedReceipts.add(receipt)
            return receipt
          },
          mount: (receipt) => {
            if (phase === "closed" || !issuedReceipts.has(receipt)) {
              throw new TypeError(
                "React DOM ViewState binding requires its current issued receipt.",
              )
            }
            receipts.add(receipt)
            receipt.mount()
          },
          unmount: (receipt) => {
            if (phase === "closed" || !receipts.has(receipt)) return
            receipt.unmount()
            options.fork(
              Effect.yieldNow.pipe(
                Effect.andThen(
                  Effect.suspend(() => {
                    if (receipt.census.mounted || !receipts.has(receipt)) {
                      return Effect.void
                    }
                    return receipt.close.pipe(
                      Effect.ensuring(
                        Effect.sync(() => {
                          receipts.delete(receipt)
                        }),
                      ),
                    )
                  }),
                ),
              ),
            )
          },
          census: Effect.gen(function* () {
            const values = [...receipts].map((receipt) => receipt.census)
            const ownerCensus = yield* inspectViewStateOwnerRegistryCensus(
              options.access,
            )
            return {
              phase,
              receiptCount: receipts.size,
              listenerCount: values.reduce(
                (count, receipt) => count + receipt.listenerCount,
                0,
              ),
              pendingDispatches: values.reduce(
                (count, receipt) => count + receipt.pendingDispatches,
                0,
              ),
              ownerCount: ownerCensus.ownerCount,
              projectionAllocations: ownerCensus.projectionAllocations,
              projectionRetirements: ownerCensus.projectionRetirements,
            }
          }),
        } satisfies ReactDomViewStateBinding
      }),
    ),
  )

export const useViewState = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  Selected,
>(
  definition: ViewStateDefinition<State, Event>,
  selector: (snapshot: ProjectionSnapshot<State>) => Selected,
  equals: (previous: Selected, next: Selected) => boolean = Object.is,
): Readonly<{
  readonly state: Selected
  readonly dispatch: (event: Schema.Codec.Encoded<Event>) => void
}> => {
  const binding = useContext(ViewStateBindingContext)
  if (binding === null) {
    throw new TypeError(
      "useViewState requires a current React DOM Surface binding.",
    )
  }
  const receiptRef = useRef<ReactDomViewStateReceipt<State, Event>>(undefined)
  let receipt = receiptRef.current
  if (receipt === undefined) {
    receipt = binding.makeReceipt(definition)
    receiptRef.current = receipt
  } else if (receipt.definition !== definition) {
    throw new TypeError(
      "useViewState requires one nominal definition per hook receipt.",
    )
  }

  useLayoutEffect(() => {
    binding.mount(receipt)
    return () => {
      binding.unmount(receipt)
    }
  }, [binding, receipt])

  const state = useProjection(receipt.projection, selector, equals)
  const resultRef = useRef<
    Readonly<{
      readonly state: Selected
      readonly dispatch: (event: Schema.Codec.Encoded<Event>) => void
    }>
  >(undefined)
  if (
    resultRef.current === undefined ||
    !Object.is(resultRef.current.state, state)
  ) {
    resultRef.current = Object.freeze({ state, dispatch: receipt.dispatch })
  }
  return resultRef.current
}
