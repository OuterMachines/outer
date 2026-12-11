import { Cause, Deferred, Effect, Exit, Fiber, Schema } from "effect"

import type { Projection, ProjectionSnapshot } from "#contracts/projection"
import {
  type ProductReadFamilyDefinition,
  ProductReadFamilyReadStateSchema,
} from "#contracts/product-read-family"
import {
  type ApplicationProductReadFamilyAccess,
  type ApplicationProductReadFamilyInterest,
  isIssuedApplicationProductReadFamilyAccess,
} from "#internal/application-product-read-family-access"
export interface ReactDomProductReadFamilyReceipt {
  readonly family: ProductReadFamilyDefinition
  readonly encodedKey: string
  readonly projection: Projection<
    ReturnType<
      typeof ProductReadFamilyReadStateSchema<
        ProductReadFamilyDefinition["value"]
      >
    >
  >
  mount(): void
  unmount(): void
}

interface ReceiptTask extends ReactDomProductReadFamilyReceipt {
  readonly hasTask: boolean
  readonly removable: boolean
  beginClose(): void
  processNext(): Effect.Effect<void>
  releaseAfterWorker(): Effect.Effect<void>
}

type ReceiptOperation =
  | { readonly _tag: "active" }
  | { readonly _tag: "release" }

const maximumReceiptOperations = 64

class ReactDomProductReadFamilyReceiptImplementation implements ReceiptTask {
  readonly #access: ApplicationProductReadFamilyAccess
  readonly #family: ProductReadFamilyDefinition
  readonly #encodedKey: string
  readonly #schema: ReturnType<
    typeof ProductReadFamilyReadStateSchema<
      ProductReadFamilyDefinition["value"]
    >
  >
  readonly #listeners = new Set<() => void>()
  readonly #operations: Array<ReceiptOperation> = []
  readonly #signal: () => void
  readonly #onMount: (
    receipt: ReactDomProductReadFamilyReceiptImplementation,
  ) => void
  readonly #projection: Projection<
    ReturnType<
      typeof ProductReadFamilyReadStateSchema<
        ProductReadFamilyDefinition["value"]
      >
    >
  >
  #snapshot: ProjectionSnapshot<
    ReturnType<
      typeof ProductReadFamilyReadStateSchema<
        ProductReadFamilyDefinition["value"]
      >
    >
  >
  #interest: ApplicationProductReadFamilyInterest | undefined
  #unsubscribe: (() => void) | undefined
  #mounted = false
  #closing = false
  #operationRunning = false

  constructor(options: {
    readonly access: ApplicationProductReadFamilyAccess
    readonly family: ProductReadFamilyDefinition
    readonly encodedKey: string
    readonly signal: () => void
    readonly onMount: (
      receipt: ReactDomProductReadFamilyReceiptImplementation,
    ) => void
  }) {
    this.#access = options.access
    this.#family = options.family
    this.#encodedKey = options.encodedKey
    this.#signal = options.signal
    this.#onMount = options.onMount
    this.#schema = ProductReadFamilyReadStateSchema(options.family.value)
    const pending = Schema.decodeUnknownSync(this.#schema)(
      { status: "pending" },
      { onExcessProperty: "error" },
    )
    this.#snapshot = Object.freeze({ version: 0, value: pending })
    this.#projection = Object.freeze({
      id: `constellation.product-read.pending.${options.family.id}`,
      schema: this.#schema,
      getSnapshot: () => this.#snapshot,
      subscribe: (listener: () => void) => {
        if (this.#closing) return () => {}
        this.#listeners.add(listener)
        return () => {
          this.#listeners.delete(listener)
        }
      },
    })
  }

  get family(): ProductReadFamilyDefinition {
    return this.#family
  }

  get encodedKey(): string {
    return this.#encodedKey
  }

  get projection(): Projection<
    ReturnType<
      typeof ProductReadFamilyReadStateSchema<
        ProductReadFamilyDefinition["value"]
      >
    >
  > {
    return this.#projection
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

  mount(): void {
    if (this.#closing) return
    this.#onMount(this)
    this.#mounted = true
    this.#enqueue({ _tag: "active" })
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
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
    this.#listeners.clear()
  }

  releaseAfterWorker(): Effect.Effect<void> {
    const interest = this.#interest
    this.#interest = undefined
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
    this.#listeners.clear()
    return interest?.release ?? Effect.void
  }

  processNext(): Effect.Effect<void> {
    const operation = this.#operations.shift()
    if (operation === undefined) return Effect.void
    if (operation._tag === "release") {
      const interest = this.#interest
      if (interest === undefined) return Effect.void
      return this.#runOperation(
        Effect.uninterruptible(
          interest.release.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                this.#interest = undefined
                this.#unsubscribe?.()
                this.#unsubscribe = undefined
              }),
            ),
          ),
        ),
      )
    }
    if (this.#interest !== undefined) return Effect.void
    return this.#runOperation(
      this.#access.admit(this.#family, this.#encodedKey, {
        accept: (interest) =>
          Effect.sync(() => {
            if (this.#closing || !this.#mounted) return false
            this.#interest = interest
            try {
              this.#unsubscribe = interest.projection.subscribe(
                this.#publishCurrent,
              )
              this.#publishCurrent()
              return true
            } catch (cause) {
              this.#interest = undefined
              this.#unsubscribe?.()
              this.#unsubscribe = undefined
              throw cause
            }
          }).pipe(
            Effect.flatMap((accepted) =>
              accepted ? Effect.void : interest.release,
            ),
          ),
      }),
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

  readonly #publishCurrent = (): void => {
    const current = this.#interest?.projection.getSnapshot()
    if (current === undefined || this.#closing) return
    this.#snapshot = Object.freeze({
      version: this.#snapshot.version + 1,
      value: current.value,
    })
    for (const listener of this.#listeners) listener()
  }

  #enqueue(operation: ReceiptOperation): void {
    const previous = this.#operations.at(-1)
    if (previous?._tag === operation._tag) return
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
    if (this.#operations.length >= maximumReceiptOperations) {
      throw new TypeError(
        "React DOM product read-family binding exceeded its bounded transaction roster.",
      )
    }
    this.#operations.push(operation)
    this.#signal()
  }
}

export interface ReactDomProductReadFamilyBinding {
  readonly receipt: (
    family: ProductReadFamilyDefinition,
    encodedKey: string,
  ) => ReactDomProductReadFamilyReceipt
  readonly close: Effect.Effect<void>
}

export const makeReactDomProductReadFamilyBinding = (options: {
  readonly access: ApplicationProductReadFamilyAccess
  readonly fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>
}): Effect.Effect<ReactDomProductReadFamilyBinding> =>
  Effect.sync(() => {
    if (!isIssuedApplicationProductReadFamilyAccess(options.access)) {
      throw new TypeError(
        "React DOM product read-family binding requires genuine application access.",
      )
    }
    const receipts = new Set<ReactDomProductReadFamilyReceiptImplementation>()
    const closeGate = Deferred.makeUnsafe<Exit.Exit<void>>()
    let worker: Fiber.Fiber<void> | undefined
    let closing = false
    const onMount = (
      receipt: ReactDomProductReadFamilyReceiptImplementation,
    ): void => {
      if (closing) return
      receipts.add(receipt)
    }
    const drain = (): Effect.Effect<void> =>
      Effect.gen(function* () {
        while (true) {
          if (closing) return
          const next = [...receipts].find((receipt) => receipt.hasTask)
          if (next === undefined) return
          yield* next.processNext()
          if (next.removable) receipts.delete(next)
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            worker = undefined
            if (!closing && [...receipts].some((receipt) => receipt.hasTask)) {
              worker = options.fork(drain())
            }
          }),
        ),
      )
    const signal = (): void => {
      if (closing || worker !== undefined) return
      worker = options.fork(drain())
    }
    return Object.freeze({
      receipt: (family: ProductReadFamilyDefinition, encodedKey: string) => {
        if (closing) {
          throw new TypeError(
            "React DOM product read-family binding is closed.",
          )
        }
        const receipt = new ReactDomProductReadFamilyReceiptImplementation({
          access: options.access,
          family,
          encodedKey,
          signal,
          onMount,
        })
        return receipt
      },
      close: Effect.uninterruptible(
        Effect.gen(function* () {
          if (closing) {
            const completion = yield* Deferred.await(closeGate)
            return yield* Exit.isSuccess(completion)
              ? Effect.void
              : Effect.failCause(completion.cause)
          }
          closing = true
          for (const receipt of receipts) receipt.beginClose()
          const activeWorker = worker
          worker = undefined
          const workerExit =
            activeWorker === undefined
              ? Exit.void
              : yield* Fiber.interrupt(activeWorker).pipe(
                  Effect.andThen(Fiber.await(activeWorker)),
                )
          const exits = yield* Effect.all(
            [...receipts]
              .toReversed()
              .map((receipt) => Effect.exit(receipt.releaseAfterWorker())),
          )
          receipts.clear()
          const causes = [workerExit, ...exits].flatMap((exit) =>
            Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
              ? [exit.cause]
              : [],
          )
          const [first, ...rest] = causes
          const completion =
            first === undefined
              ? Exit.void
              : Exit.failCause(
                  rest.reduce(
                    (combined, cause) => Cause.combine(combined, cause),
                    first,
                  ),
                )
          yield* Deferred.succeed(closeGate, completion)
          if (Exit.isFailure(completion)) {
            yield* Effect.failCause(completion.cause)
          }
          return undefined
        }),
      ),
    })
  })
