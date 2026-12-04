import { Cause, Effect, Exit, Schema } from "effect"
import * as Atom from "effect/reactivity/Atom"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"

import type { Projection, ProjectionSnapshot } from "#contracts/projection"

type ContextFreeCodec = Schema.Codec<unknown, unknown> & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}
type ProductReadFamilyDecodedValue = ContextFreeCodec["Type"]

export interface PreparedProjectionAtomValue {
  readonly value: ProductReadFamilyDecodedValue
  readonly snapshot: ProjectionSnapshot<ContextFreeCodec>
}

export interface ProjectionAtomBridge {
  readonly projection: Projection<ContextFreeCodec>
  readonly prepare: (
    value: ProductReadFamilyDecodedValue,
  ) => Effect.Effect<PreparedProjectionAtomValue>
  readonly activateUnsafe: () => void
  readonly commitUnsafe: (prepared: PreparedProjectionAtomValue) => void
  readonly notify: Effect.Effect<Cause.Cause<never> | undefined>
  readonly set: (value: ProductReadFamilyDecodedValue) => Effect.Effect<void>
  readonly retireUnsafe: () => void
  readonly retire: Effect.Effect<void>
}

class ProjectionAtomBridgeImplementation implements ProjectionAtomBridge {
  readonly #registry: AtomRegistry.AtomRegistry
  readonly #atom: Atom.Writable<
    ProductReadFamilyDecodedValue,
    ProductReadFamilyDecodedValue
  >
  readonly #schema: ContextFreeCodec
  readonly #id: string
  readonly #projection: Projection<ContextFreeCodec>
  readonly #registrations = new Map<symbol, () => void>()
  #snapshot: ProjectionSnapshot<ContextFreeCodec>
  #pending: PreparedProjectionAtomValue | undefined
  #cancelAtomSubscription: (() => void) | undefined
  #active = false
  #retired = false

  constructor(options: {
    readonly registry: AtomRegistry.AtomRegistry
    readonly atom: Atom.Writable<
      ProductReadFamilyDecodedValue,
      ProductReadFamilyDecodedValue
    >
    readonly schema: ContextFreeCodec
    readonly id: string
    readonly initial: ProductReadFamilyDecodedValue
  }) {
    this.#registry = options.registry
    this.#atom = options.atom
    this.#schema = options.schema
    this.#id = options.id
    this.#snapshot = Object.freeze({ version: 0, value: options.initial })
    this.#projection = Object.freeze({
      id: this.#id,
      schema: this.#schema,
      getSnapshot: () => this.#snapshot,
      subscribe: (listener: () => void) => {
        if (!this.#active || this.#retired) return () => {}
        const registration = Symbol("ProductReadFamilyProjectionListener")
        this.#registrations.set(registration, listener)
        return () => {
          this.#registrations.delete(registration)
        }
      },
    })
  }

  get projection(): Projection<ContextFreeCodec> {
    return this.#projection
  }

  prepare(
    value: ProductReadFamilyDecodedValue,
  ): Effect.Effect<PreparedProjectionAtomValue> {
    return Effect.sync(() => {
      if (!this.#active || this.#retired) {
        throw new Error(
          "A retired product read-family Projection cannot publish.",
        )
      }
      if (this.#snapshot.version === Number.MAX_SAFE_INTEGER) {
        throw new Error("Product read-family Projection revision exhausted.")
      }
      const canonical = Schema.encodeSync(this.#schema)(value, {
        onExcessProperty: "error",
      })
      const current = Schema.decodeUnknownSync(this.#schema)(canonical, {
        onExcessProperty: "error",
      })
      return Object.freeze({
        value: current,
        snapshot: Object.freeze({
          version: this.#snapshot.version + 1,
          value: current,
        }),
      })
    })
  }

  activateUnsafe(): void {
    if (this.#active || this.#retired) return
    this.#cancelAtomSubscription = this.#registry.subscribe(this.#atom, () => {
      const pending = this.#pending
      if (pending !== undefined) {
        this.#snapshot = pending.snapshot
        this.#pending = undefined
      }
    })
    const current = this.#registry.get(this.#atom)
    this.#snapshot = Object.freeze({ version: 0, value: current })
    this.#active = true
  }

  commitUnsafe(prepared: PreparedProjectionAtomValue): void {
    this.#pending = prepared
    this.#registry.set(this.#atom, prepared.value)
  }

  get notify(): Effect.Effect<Cause.Cause<never> | undefined> {
    return Effect.gen({ self: this }, function* () {
      let cause: Cause.Cause<never> | undefined
      for (const [registration, listener] of Array.from(
        this.#registrations.entries(),
      )) {
        if (!this.#registrations.has(registration)) continue
        const exit = yield* Effect.exit(Effect.sync(listener))
        if (Exit.isFailure(exit)) {
          cause =
            cause === undefined ? exit.cause : Cause.combine(cause, exit.cause)
        }
      }
      return cause
    })
  }

  set(value: ProductReadFamilyDecodedValue): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const prepared = yield* this.prepare(value)
      Atom.batch(() => this.commitUnsafe(prepared))
      const cause = yield* this.notify
      return yield* cause === undefined ? Effect.void : Effect.failCause(cause)
    })
  }

  retireUnsafe(): void {
    if (this.#retired) return
    this.#retired = true
    this.#active = false
    this.#pending = undefined
    this.#registrations.clear()
    this.#cancelAtomSubscription?.()
    this.#cancelAtomSubscription = undefined
  }

  get retire(): Effect.Effect<void> {
    return Effect.sync(() => this.retireUnsafe())
  }
}

export const prepareProjectionAtomBridge = (options: {
  readonly registry: AtomRegistry.AtomRegistry
  readonly id: string
  readonly schema: ContextFreeCodec
  readonly initial: ProductReadFamilyDecodedValue
}): Effect.Effect<ProjectionAtomBridge> =>
  Effect.sync(() => {
    const canonical = Schema.encodeSync(options.schema)(options.initial, {
      onExcessProperty: "error",
    })
    const current = Schema.decodeUnknownSync(options.schema)(canonical, {
      onExcessProperty: "error",
    })
    return new ProjectionAtomBridgeImplementation({
      registry: options.registry,
      atom: Atom.make(current),
      schema: options.schema,
      id: options.id,
      initial: current,
    })
  })
