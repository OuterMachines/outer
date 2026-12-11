import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Ref,
  Schema,
} from "effect"
import {
  createContext,
  createElement,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter owns Action receipt setup and cleanup.
  useContext,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter owns Action receipt setup and cleanup.
  useLayoutEffect,
  useRef,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter subscribes to the Action execution Projection.
  useSyncExternalStore,
  type ReactNode,
} from "react"

import {
  type ActionDefinition,
  type ActionExecutionState,
  ActionExecutionStateSchema,
  type ActionRequiredServices,
} from "#contracts/action"
import type { Projection } from "#contracts/projection"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import {
  type ApplicationActionAccess,
  type ApplicationActionBinding,
  acquireApplicationActionRuntime,
  assertApplicationActionAccessFor,
  inspectApplicationActionAccessFor,
} from "#internal/application-action-access"
import { makeSurfaceActionRuntime } from "#internal/action-runtime"
import { inspectActionDefinition } from "#internal/action-definition"
import { inspectAdmittedSurfaceInstance } from "#internal/surface-admission"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import type { ReactResourceBinding } from "#internal/react-resource-binding"
import {
  enterSynchronousRender,
  exitSynchronousRender,
  isSynchronousRenderActive,
} from "#internal/render-phase"

type ContextFreeCodec = Schema.Codec<unknown, unknown>

class UndeclaredReactDomActionDefect extends Error {
  readonly _tag = "UndeclaredReactDomActionDefect"
}

const surfaceIdentity = (instance: AdmittedSurfaceInstance): string =>
  Option.match(inspectAdmittedSurfaceInstance(instance), {
    onNone: () => "unadmitted",
    onSome: (admitted) =>
      `${admitted.definition.id}@${String(admitted.definition.version)}`,
  })

type RedactedDataCodec = Schema.Codec<{ readonly redacted: true }, unknown>
type ServiceTags = ReadonlyArray<Context.Service.Any>

const bindReactDomAction = <
  Input extends ContextFreeCodec,
  Success extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends ContextFreeCodec,
  Diagnostics extends RedactedDataCodec,
  FailurePresentation extends ContextFreeCodec,
  Idempotency extends ContextFreeCodec,
  OutcomeFact extends ContextFreeCodec,
>(
  access: ApplicationActionAccess,
  instance: AdmittedSurfaceInstance,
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
  ApplicationActionBinding<Input, Success, Failure, FailurePresentation>
> =>
  inspectApplicationActionAccessFor(access, instance).pipe(
    Effect.flatMap((inspection) => {
      if (Option.isNone(inspectActionDefinition(definition))) {
        return Effect.die(
          new UndeclaredReactDomActionDefect(
            `React DOM Action binding requires a genuine definition declared by its admitted Surface; the Action "${String(definition.id)}" bound on the Surface "${surfaceIdentity(instance)}" is not a genuine Action definition.`,
          ),
        )
      }
      if (!inspection.actionDefinitionIds.has(definition.id)) {
        return Effect.die(
          new UndeclaredReactDomActionDefect(
            `React DOM Action binding requires a genuine definition declared by its admitted Surface; the Surface "${surfaceIdentity(instance)}" does not declare the Action "${definition.id}" that one of its controls binds.`,
          ),
        )
      }
      const runtime = acquireApplicationActionRuntime(
        access,
        inspection.assertCurrent.pipe(
          Effect.andThen(makeSurfaceActionRuntime({ instance })),
        ),
      )
      return inspection.assertCurrent.pipe(
        Effect.andThen(runtime),
        Effect.flatMap((currentRuntime) => currentRuntime.bind(definition)),
        Effect.map((binding) => ({
          projection: binding.projection,
          dispatch: (encodedInput: Schema.Codec.Encoded<Input>) =>
            inspection.assertCurrent.pipe(
              Effect.andThen(
                Effect.suspend(() => binding.dispatch(encodedInput)).pipe(
                  Effect.provide(
                    // SAFETY: Surface admission captured the partition Context and Action runtime validates this definition's exact service roster before dispatch.
                    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Surface admission captured the complete partition Context; Action runtime validates the definition's exact declared service roster before execution admission.
                    inspection.context as Context.Context<
                      ActionRequiredServices<Requires>
                    >,
                  ),
                ),
              ),
              Effect.asVoid,
            ),
        })),
      )
    }),
  )

interface ActionReceiptCensus {
  readonly mounted: boolean
  readonly listenerCount: number
  readonly pendingDispatches: number
  readonly projectionBound: boolean
}

interface ActionReceiptTask {
  readonly census: ActionReceiptCensus
  readonly close: Effect.Effect<void>
  mount(): void
  unmount(): void
}

class ReactDomActionReceipt<
  Input extends ContextFreeCodec,
  Success extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends ContextFreeCodec,
  Diagnostics extends RedactedDataCodec,
  FailurePresentation extends ContextFreeCodec,
  Idempotency extends ContextFreeCodec,
  OutcomeFact extends ContextFreeCodec,
> implements ActionReceiptTask {
  readonly #access: ApplicationActionAccess
  readonly #instance: AdmittedSurfaceInstance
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
  readonly #fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>
  readonly #flush: (publish: () => void) => void
  readonly #containDefect: (cause: Cause.Cause<never>) => void
  readonly #resourceBinding: ReactResourceBinding
  readonly #listeners = new Set<() => void>()
  readonly #initial: ActionExecutionState<Success, Failure, FailurePresentation>
  #snapshot: ActionExecutionState<Success, Failure, FailurePresentation>
  #projection:
    | Projection<
        ReturnType<
          typeof ActionExecutionStateSchema<
            Success,
            Failure,
            FailurePresentation
          >
        >
      >
    | undefined
  #projectionVersion = 0
  #unsubscribe: (() => void) | undefined
  #bindingFiber: Fiber.Fiber<void> | undefined
  #mounted = false
  #closed = false
  #pendingDispatches = 0

  constructor(options: {
    readonly access: ApplicationActionAccess
    readonly instance: AdmittedSurfaceInstance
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
    readonly fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>
    readonly flush: (publish: () => void) => void
    readonly containDefect: (cause: Cause.Cause<never>) => void
    readonly resourceBinding: ReactResourceBinding
  }) {
    this.#flush = options.flush
    this.#containDefect = options.containDefect
    this.#access = options.access
    this.#instance = options.instance
    this.#definition = options.definition
    this.#fork = options.fork
    this.#resourceBinding = options.resourceBinding
    this.#initial = Schema.decodeUnknownSync(
      ActionExecutionStateSchema(
        options.definition.success,
        options.definition.failure,
        options.definition.failurePresentation.codec,
      ),
    )(
      { active: [], queued: [], latest: { _tag: "none" } },
      { onExcessProperty: "error" },
    )
    this.#snapshot = this.#initial
  }

  get definition(): ActionDefinition<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  > {
    return this.#definition
  }

  readonly getSnapshot = (): ActionExecutionState<
    Success,
    Failure,
    FailurePresentation
  > => this.#snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  readonly execute = (encodedInput: Schema.Codec.Encoded<Input>): void => {
    if (isSynchronousRenderActive()) {
      throw new TypeError(
        "React DOM Actions cannot dispatch during synchronous render.",
      )
    }
    if (!this.#mounted || this.#closed) {
      throw new TypeError(
        "React DOM Action execution requires a committed mounted hook receipt.",
      )
    }
    this.#pendingDispatches += 1
    this.#fork(
      this.#bind().pipe(
        Effect.flatMap((binding) =>
          Option.isSome(binding)
            ? binding.value.dispatch(encodedInput)
            : Effect.void,
        ),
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
      throw new TypeError("React DOM Action receipt is closed.")
    }
    this.#mounted = true
    this.#subscribeProjection()
    if (this.#projection !== undefined || this.#bindingFiber !== undefined) {
      return
    }
    this.#bindingFiber = this.#fork(
      this.#bind().pipe(
        Effect.tap((binding) =>
          Effect.sync(() => {
            if (Option.isSome(binding)) this.#bindProjection(binding.value)
          }),
        ),
        Effect.asVoid,
      ),
    )
  }

  #bind(): Effect.Effect<
    Option.Option<
      ApplicationActionBinding<Input, Success, Failure, FailurePresentation>
    >
  > {
    return bindReactDomAction(
      this.#access,
      this.#instance,
      this.#definition,
    ).pipe(
      Effect.map(Option.some),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.sync(() => {
              this.#containDefect(cause)
              return Option.none()
            }),
      ),
    )
  }

  unmount(): void {
    this.#mounted = false
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
  }

  readonly close: Effect.Effect<void> = Effect.uninterruptible(
    Effect.gen({ self: this }, function* () {
      if (this.#closed) return
      this.#closed = true
      this.unmount()
      this.#listeners.clear()
      const bindingFiber = this.#bindingFiber
      this.#bindingFiber = undefined
      if (bindingFiber === undefined) return
      yield* Fiber.interrupt(bindingFiber)
      const exit = yield* Fiber.await(bindingFiber)
      if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
        yield* Effect.failCause(exit.cause)
      }
    }),
  )

  get census(): ActionReceiptCensus {
    return {
      mounted: this.#mounted,
      listenerCount: this.#listeners.size,
      pendingDispatches: this.#pendingDispatches,
      projectionBound: this.#projection !== undefined,
    }
  }

  #bindProjection(
    binding: ApplicationActionBinding<
      Input,
      Success,
      Failure,
      FailurePresentation
    >,
  ): void {
    if (this.#projection === binding.projection) return
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
    this.#projection = binding.projection
    const current = binding.projection.getSnapshot()
    this.#projectionVersion = current.version
    if (current.version > 0) this.#snapshot = current.value
    this.#subscribeProjection()
    if (current.version > 0) this.#notify(false)
  }

  #subscribeProjection(): void {
    if (
      !this.#mounted ||
      this.#closed ||
      this.#projection === undefined ||
      this.#unsubscribe !== undefined
    ) {
      return
    }
    this.#unsubscribe = this.#projection.subscribe(this.#refreshSnapshot)
    this.#refreshSnapshot()
  }

  readonly #refreshSnapshot = (): void => {
    const current = this.#projection?.getSnapshot()
    if (current === undefined || current.version === this.#projectionVersion) {
      return
    }
    this.#projectionVersion = current.version
    this.#snapshot = current.value
    this.#notify()
  }

  #notify(withRenderGuard = true): void {
    if (!withRenderGuard) {
      for (const listener of this.#listeners) listener()
      return
    }
    this.#resourceBinding.beginActionPublication()
    enterSynchronousRender()
    try {
      this.#flush(() => {
        for (const listener of this.#listeners) listener()
      })
    } finally {
      try {
        exitSynchronousRender()
      } finally {
        this.#resourceBinding.completeActionPublication()
      }
    }
  }
}

export interface ReactDomActionBinding {
  readonly close: Effect.Effect<void>
  readonly makeReceipt: <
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
  ) => ReactDomActionReceipt<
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
  readonly mount: (receipt: ActionReceiptTask) => void
  readonly unmount: (receipt: ActionReceiptTask) => void
  readonly census: Effect.Effect<{
    readonly phase: "open" | "closed"
    readonly receiptCount: number
    readonly listenerCount: number
    readonly pendingDispatches: number
  }>
}

const physicalActionBindings = new WeakMap<
  RuntimeIdentity,
  ReactDomActionBinding
>()

export const registerReactDomPhysicalActionBinding = (
  physicalBinding: RuntimeIdentity,
  actionBinding: ReactDomActionBinding,
): void => {
  physicalActionBindings.set(physicalBinding, actionBinding)
}

const ActionBindingContext = createContext<ReactDomActionBinding | null>(null)

export const ReactDomActionBindingProvider = ({
  binding,
  children,
}: {
  readonly binding: ReactDomActionBinding
  readonly children?: ReactNode
}): ReactNode =>
  createElement(ActionBindingContext.Provider, { value: binding }, children)

const replayCloseExit = (exit: Exit.Exit<void>): Effect.Effect<void> =>
  Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.void

export const makeReactDomActionBinding = (options: {
  readonly access: ApplicationActionAccess
  readonly instance: AdmittedSurfaceInstance
  readonly fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>
  readonly flush: (publish: () => void) => void
  readonly containDefect: (cause: Cause.Cause<never>) => void
  readonly resourceBinding: ReactResourceBinding
}): Effect.Effect<ReactDomActionBinding> =>
  assertApplicationActionAccessFor(options.access, options.instance).pipe(
    Effect.andThen(
      Effect.gen(function* () {
        const receipts = new Set<ActionReceiptTask>()
        const closeClaim = yield* Ref.make(false)
        const closeGate = yield* Deferred.make<void>()
        let phase: "open" | "closed" = "open"

        const close: Effect.Effect<void> = Effect.uninterruptible(
          Effect.gen(function* () {
            const winner = yield* Ref.modify(
              closeClaim,
              (claimed) => [!claimed, true] as const,
            )
            if (!winner) {
              yield* Deferred.await(closeGate)
              return
            }
            const exits = yield* Effect.forEach(receipts, (receipt) =>
              Effect.exit(receipt.close),
            )
            receipts.clear()
            phase = "closed"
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
            yield* replayCloseExit(closeExit)
          }),
        )

        const issuedReceipts = new WeakSet<ActionReceiptTask>()
        return {
          close,
          makeReceipt: (definition) => {
            if (phase === "closed") {
              throw new TypeError("React DOM Action binding is closed.")
            }
            const receipt = new ReactDomActionReceipt({
              access: options.access,
              instance: options.instance,
              definition,
              fork: options.fork,
              resourceBinding: options.resourceBinding,
              flush: options.flush,
              containDefect: options.containDefect,
            })
            issuedReceipts.add(receipt)
            return receipt
          },
          mount: (receipt) => {
            if (phase === "closed" || !issuedReceipts.has(receipt)) {
              throw new TypeError(
                "React DOM Action binding requires its current issued receipt.",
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
          census: Effect.sync(() => {
            const values = [...receipts].map((receipt) => receipt.census)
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
            }
          }),
        } satisfies ReactDomActionBinding
      }),
    ),
  )

export const useAction = <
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
): Readonly<{
  readonly execute: (encodedInput: Schema.Codec.Encoded<Input>) => void
  readonly state: ActionExecutionState<Success, Failure, FailurePresentation>
}> => {
  const binding = useContext(ActionBindingContext)
  if (binding === null) {
    throw new TypeError(
      "useAction requires a current React DOM Surface binding.",
    )
  }
  const receiptRef =
    useRef<
      ReactDomActionReceipt<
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
    >(undefined)
  let receipt = receiptRef.current
  if (receipt === undefined) {
    receipt = binding.makeReceipt(definition)
    receiptRef.current = receipt
  } else if (receipt.definition !== definition) {
    throw new TypeError(
      "useAction requires one nominal Action definition per hook receipt.",
    )
  }

  useLayoutEffect(() => {
    binding.mount(receipt)
    return () => {
      binding.unmount(receipt)
    }
  }, [binding, receipt])

  const state = useSyncExternalStore(
    receipt.subscribe,
    receipt.getSnapshot,
    receipt.getSnapshot,
  )
  const resultRef = useRef<
    Readonly<{
      readonly execute: (encodedInput: Schema.Codec.Encoded<Input>) => void
      readonly state: ActionExecutionState<
        Success,
        Failure,
        FailurePresentation
      >
    }>
  >(undefined)
  if (resultRef.current?.state !== state) {
    resultRef.current = Object.freeze({ execute: receipt.execute, state })
  }
  return resultRef.current
}
