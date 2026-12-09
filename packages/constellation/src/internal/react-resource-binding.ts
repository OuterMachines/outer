import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Ref,
  Schema,
} from "effect"
import {
  createContext,
  createElement,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter owns the post-commit Resource transaction lifecycle.
  useContext,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter owns the post-commit Resource transaction lifecycle.
  useLayoutEffect,
  useRef,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter delegates to the genuine Resource Projection store.
  useSyncExternalStore,
  type ReactNode,
} from "react"

import type { Projection } from "#contracts/projection"
import {
  type ResourceDefinition,
  type ResourceState,
  ResourceStateSchema,
} from "#contracts/resource"
import type {
  ApplicationResourceAccess,
  ApplicationResourceInterest,
} from "#internal/application-resource-access"
import { isSynchronousRenderActive } from "#internal/render-phase"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type CanonicalResourceKeyCodec = Schema.Codec<unknown, string>
type ServiceTags = ReadonlyArray<Context.Service.Any>
type ResourceMode = "request" | "observer"

type Wake = (effect: Effect.Effect<void>) => void

interface ResourceReceiptTask {
  readonly hasTask: boolean
  readonly removable: boolean
  beginClose(): void
  processNext(): Effect.Effect<void>
  releaseAfterWorker(): Effect.Effect<void>
}

type ReceiptOperation<Input extends ContextFreeCodec> =
  | {
      readonly _tag: "active"
      readonly input: Schema.Codec.Encoded<Input>
    }
  | { readonly _tag: "release" }

const maximumReceiptOperations = 64

class ReactResourceReceipt<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
  Mode extends ResourceMode,
  Facts extends ContextFreeCodec,
> implements ResourceReceiptTask {
  readonly #access: ApplicationResourceAccess
  readonly #definition: ResourceDefinition<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  >
  readonly #listeners = new Set<() => void>()
  readonly #operations: Array<ReceiptOperation<Input>> = []
  readonly #pending: ResourceState<Value, Failure>
  readonly #signal: () => void
  #interest: ApplicationResourceInterest<Input, Value, Failure> | undefined
  #operationRunning = false
  #closing = false
  #mounted = false
  #projection:
    | Projection<ReturnType<typeof ResourceStateSchema<Value, Failure>>>
    | undefined
  #unsubscribe: (() => void) | undefined
  readonly #sameState: (
    previous: ResourceState<Value, Failure>,
    next: ResourceState<Value, Failure>,
  ) => boolean
  #shared:
    | {
        readonly source: ResourceState<Value, Failure>
        readonly value: ResourceState<Value, Failure>
      }
    | undefined

  constructor(options: {
    readonly access: ApplicationResourceAccess
    readonly definition: ResourceDefinition<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >
    readonly signal: () => void
  }) {
    this.#access = options.access
    this.#definition = options.definition
    this.#signal = options.signal
    const stateSchema = ResourceStateSchema(
      options.definition.value,
      options.definition.failure,
    )
    this.#sameState = Schema.toEquivalence(stateSchema)
    this.#pending = Schema.decodeUnknownSync(stateSchema)(
      { status: "pending" },
      { onExcessProperty: "error" },
    )
  }

  get definition(): ResourceDefinition<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  > {
    return this.#definition
  }

  get hasTask(): boolean {
    return this.#operations.length > 0
  }

  get removable(): boolean {
    return (
      !this.#mounted &&
      this.#operations.length === 0 &&
      this.#interest === undefined
    )
  }

  readonly getSnapshot = (): ResourceState<Value, Failure> => {
    const source = this.#projection?.getSnapshot().value ?? this.#pending
    const shared = this.#shared
    if (shared?.source === source) return shared.value
    const value =
      shared !== undefined && this.#sameState(shared.value, source)
        ? shared.value
        : source
    this.#shared = { source, value }
    return value
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  mount(input: Schema.Codec.Encoded<Input>): void {
    this.#mounted = true
    this.#enqueue({ _tag: "active", input })
  }

  update(input: Schema.Codec.Encoded<Input>): void {
    if (!this.#mounted) return
    this.#enqueue({ _tag: "active", input })
  }

  unmount(): void {
    if (!this.#mounted) return
    this.#mounted = false
    this.#enqueue({ _tag: "release" })
  }

  beginClose(): void {
    this.#closing = true
    this.#mounted = false
    this.#operations.length = 0
    this.#clearProjection()
    this.#listeners.clear()
  }

  releaseAfterWorker(): Effect.Effect<void> {
    const interest = this.#interest
    this.#interest = undefined
    this.#operations.length = 0
    this.#clearProjection()
    this.#listeners.clear()
    return interest?.release ?? Effect.void
  }

  processNext(): Effect.Effect<void> {
    const operation = this.#operations.shift()
    if (operation === undefined) return Effect.void
    if (operation._tag === "release") {
      const interest = this.#interest
      if (interest === undefined) return Effect.void
      return Effect.uninterruptible(
        interest.release.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              this.#interest = undefined
              this.#bindProjection(undefined)
            }),
          ),
        ),
      )
    }
    const interest = this.#interest
    if (interest === undefined) {
      return this.#runOperation(
        Effect.uninterruptible(
          this.#access.acquire(this.#definition, operation.input).pipe(
            Effect.flatMap((acquired) =>
              this.#closing
                ? acquired.release
                : Effect.sync(() => {
                    this.#interest = acquired
                    this.#bindProjection(acquired.projection)
                  }),
            ),
            Effect.asVoid,
          ),
        ),
      )
    }
    return this.#runOperation(
      interest.update(operation.input).pipe(
        Effect.tap((projection) =>
          Effect.sync(() => {
            if (!this.#closing) this.#bindProjection(projection)
          }),
        ),
        Effect.asVoid,
      ),
    )
  }

  #runOperation(effect: Effect.Effect<void>): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.#operationRunning = true
      return effect.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#operationRunning = false
          }),
        ),
      )
    })
  }

  #bindProjection(
    projection:
      | Projection<ReturnType<typeof ResourceStateSchema<Value, Failure>>>
      | undefined,
  ): void {
    if (this.#projection === projection) return
    this.#unsubscribe?.()
    this.#projection = projection
    this.#unsubscribe = projection?.subscribe(this.#notify)
    this.#notify()
  }

  readonly #notify = (): void => {
    for (const listener of this.#listeners) listener()
  }

  #clearProjection(): void {
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
    this.#projection = undefined
  }

  #enqueue(operation: ReceiptOperation<Input>): void {
    const previous = this.#operations.at(-1)
    if (
      previous?._tag === "release" &&
      operation._tag === "active" &&
      this.#interest === undefined &&
      !this.#operationRunning
    ) {
      this.#operations.pop()
      const predecessor = this.#operations.at(-1)
      if (predecessor?._tag === "active") {
        this.#operations[this.#operations.length - 1] = operation
      } else {
        this.#operations.push(operation)
      }
      this.#signal()
      return
    }
    if (previous?._tag === "active" && operation._tag === "active") {
      this.#operations[this.#operations.length - 1] = operation
      this.#signal()
      return
    }
    if (
      previous?._tag === "active" &&
      operation._tag === "release" &&
      this.#interest === undefined &&
      !this.#operationRunning
    ) {
      this.#operations.pop()
      this.#signal()
      return
    }
    if (previous?._tag === "release" && operation._tag === "release") return
    if (this.#operations.length >= maximumReceiptOperations) {
      throw new TypeError(
        "React Resource binding exceeded its bounded transaction roster.",
      )
    }
    this.#operations.push(operation)
    this.#signal()
  }
}

export interface ReactResourceBinding {
  readonly beginActionPublication: () => void
  readonly beginViewStatePublication: () => void
  readonly close: Effect.Effect<void>
  readonly completeActionPublication: () => void
  readonly completeViewStatePublication: () => void
  readonly makeReceipt: <
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    definition: ResourceDefinition<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
  ) => ReactResourceReceipt<Input, Value, Failure, Requires, Key, Mode, Facts>
  readonly mount: <
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec,
  >(
    receipt: ReactResourceReceipt<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
    input: Schema.Codec.Encoded<Input>,
  ) => void
}

const ResourceBindingContext = createContext<ReactResourceBinding | null>(null)

export const ReactResourceBindingProvider = ({
  binding,
  children,
}: {
  readonly binding: ReactResourceBinding
  readonly children?: ReactNode
}): ReactNode =>
  createElement(ResourceBindingContext.Provider, { value: binding }, children)

const replayCloseExit = (exit: Exit.Exit<void>): Effect.Effect<void> =>
  Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.void

export const makeReactResourceBinding = (
  access: ApplicationResourceAccess,
  fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>,
): Effect.Effect<ReactResourceBinding> =>
  Effect.gen(function* () {
    const receipts = new Set<ResourceReceiptTask>()
    let phase: "idle" | "running" | "closing" | "closed" = "idle"
    let revision = 0
    let actionPublicationDepth = 0
    let publicationPending = false
    let viewStatePublicationDepth = 0
    let resume: Wake | undefined
    let worker: Fiber.Fiber<void> | undefined
    const closeClaim = yield* Ref.make(false)
    const closeGate = yield* Deferred.make<void>()

    const signal = (): void => {
      revision += 1
      if (actionPublicationDepth > 0 || viewStatePublicationDepth > 0) {
        publicationPending = true
        return
      }
      const current = resume
      resume = undefined
      current?.(Effect.void)
    }

    const awaitChange = (observed: number): Effect.Effect<void> =>
      Effect.callback<void>((wake) => {
        if (
          revision !== observed &&
          actionPublicationDepth === 0 &&
          viewStatePublicationDepth === 0
        ) {
          wake(Effect.void)
          return Effect.void
        }
        resume = wake
        return Effect.sync(() => {
          if (resume === wake) resume = undefined
        })
      })

    const awaitPublicationFence: Effect.Effect<void> = Effect.suspend(() => {
      if (actionPublicationDepth === 0 && viewStatePublicationDepth === 0) {
        return Effect.void
      }
      publicationPending = true
      const observed = revision
      return awaitChange(observed).pipe(Effect.andThen(awaitPublicationFence))
    })

    const runWorker = Effect.suspend(() => {
      const loop: Effect.Effect<void> = Effect.gen(function* () {
        let progressed = false
        for (const receipt of receipts) {
          yield* awaitPublicationFence
          if (receipt.hasTask) {
            progressed = true
            yield* receipt.processNext()
          }
          if (receipt.removable) receipts.delete(receipt)
        }
        if (phase === "closing" && receipts.size === 0) {
          phase = "closed"
          return
        }
        if (progressed) {
          yield* Effect.yieldNow
          yield* loop
          return
        }
        const observed = revision
        yield* awaitChange(observed)
        // A wake continues this fiber on the waker's stack, which may be a
        // layout effect inside a renderer-owned synchronous flush. Yield so
        // the next request starts after that fence exits, as a fresh worker
        // does.
        yield* Effect.yieldNow
        yield* loop
      })
      return loop
    })

    const start = (): void => {
      if (phase !== "idle") return
      if (actionPublicationDepth > 0 || viewStatePublicationDepth > 0) {
        publicationPending = true
        return
      }
      phase = "running"
      worker = fork(Effect.yieldNow.pipe(Effect.andThen(runWorker)))
    }

    const beginActionPublication = (): void => {
      if (phase === "closing" || phase === "closed") return
      actionPublicationDepth += 1
    }

    const beginViewStatePublication = (): void => {
      if (phase === "closing" || phase === "closed") return
      viewStatePublicationDepth += 1
    }

    const completePublication = (owner: "Action" | "ViewState"): void => {
      if (phase === "closing" || phase === "closed") return
      if (actionPublicationDepth > 0 || viewStatePublicationDepth > 0) return
      if (!publicationPending) return
      if (isSynchronousRenderActive()) {
        throw new TypeError(
          `React Resource ${owner} publication must complete after the synchronous render fence exits.`,
        )
      }
      publicationPending = false
      if (phase === "idle") {
        start()
        return
      }
      const current = resume
      resume = undefined
      current?.(Effect.void)
    }

    const completeActionPublication = (): void => {
      if (phase === "closing" || phase === "closed") return
      if (actionPublicationDepth === 0) {
        throw new TypeError(
          "React Resource Action publication completion requires one matching begin.",
        )
      }
      actionPublicationDepth -= 1
      completePublication("Action")
    }

    const completeViewStatePublication = (): void => {
      if (phase === "closing" || phase === "closed") return
      if (viewStatePublicationDepth === 0) {
        throw new TypeError(
          "React Resource ViewState publication completion requires one matching begin.",
        )
      }
      viewStatePublicationDepth -= 1
      completePublication("ViewState")
    }

    const close: Effect.Effect<void> = Effect.uninterruptible(
      Effect.gen(function* () {
        const winner = yield* Ref.modify(
          closeClaim,
          (claimed) => [!claimed, true] as const,
        )
        if (!winner) return yield* Deferred.await(closeGate)
        phase = "closing"
        publicationPending = false
        for (const receipt of receipts) receipt.beginClose()
        const workerExit =
          worker === undefined
            ? Exit.void
            : yield* Fiber.interrupt(worker).pipe(
                Effect.andThen(Fiber.await(worker)),
              )
        resume = undefined
        const releaseExits = yield* Effect.forEach(receipts, (receipt) =>
          Effect.exit(receipt.releaseAfterWorker()),
        )
        receipts.clear()
        phase = "closed"
        const causes = [
          ...(Exit.isFailure(workerExit) &&
          !Cause.hasInterruptsOnly(workerExit.cause)
            ? [workerExit.cause]
            : []),
          ...releaseExits.flatMap((exit) =>
            Exit.isFailure(exit) ? [exit.cause] : [],
          ),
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
        yield* Deferred.done(closeGate, closeExit)
        return yield* replayCloseExit(closeExit)
      }),
    )

    return {
      beginActionPublication,
      beginViewStatePublication,
      close,
      completeActionPublication,
      completeViewStatePublication,
      makeReceipt: (definition) =>
        new ReactResourceReceipt({ access, definition, signal }),
      mount: (receipt, input) => {
        if (phase === "closing" || phase === "closed") {
          throw new TypeError("React Resource binding is closed.")
        }
        receipts.add(receipt)
        receipt.mount(input)
        start()
      },
    }
  })

export const useResource = <
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
  Mode extends ResourceMode,
  Facts extends ContextFreeCodec = never,
>(
  definition: ResourceDefinition<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  >,
  encodedInput: Schema.Codec.Encoded<Input>,
): ResourceState<Value, Failure> => {
  const binding = useContext(ResourceBindingContext)
  if (binding === null) {
    throw new TypeError("useResource requires a current React Surface binding.")
  }
  const receiptRef =
    useRef<
      ReactResourceReceipt<Input, Value, Failure, Requires, Key, Mode, Facts>
    >(undefined)
  let receipt = receiptRef.current
  if (receipt === undefined) {
    receipt = binding.makeReceipt(definition)
    receiptRef.current = receipt
  } else if (receipt.definition !== definition) {
    throw new TypeError(
      "useResource requires one nominal Resource definition per hook receipt.",
    )
  }

  useLayoutEffect(() => {
    binding.mount(receipt, encodedInput)
    return () => {
      receipt.unmount()
    }
  }, [binding, receipt])
  useLayoutEffect(() => {
    receipt.update(encodedInput)
  })

  return useSyncExternalStore(
    receipt.subscribe,
    receipt.getSnapshot,
    receipt.getSnapshot,
  )
}
