import { Cause, Context, Effect, Exit, Schema, Scope, Semaphore } from "effect"

import {
  type ResourceDefinition,
  type ResourceRequiredServices,
  ResourceStateSchema,
} from "#contracts/resource"
import type { Projection } from "#contracts/projection"
import {
  ActionSuccessFactBatch,
  matchConsumerFact,
  type ResourceRefreshPort,
} from "#internal/action-fact-admission"
import type { ResourceDefinitionInspection } from "#internal/resource-definition"
import type {
  ResourceDiagnosticMode,
  ResourceDiagnosticPublication,
} from "#internal/resource-diagnostics"
import {
  makeResourceOwner,
  type ResourceOwner,
  type ResourceOwnerInspection,
} from "#internal/resource-owner"
import type { SurfaceScopeDiagnosticCapability } from "#internal/diagnostic-runtime"
import type { SurfaceDefectRecipient } from "#internal/partition-surface-registry"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import type { ProductReadGraphResourcePort } from "#internal/partition-read-graph"
type ContextFreeCodec = Schema.Codec<unknown, unknown>
type CanonicalResourceKeyCodec = Schema.Codec<unknown, string>
type ServiceTags = ReadonlyArray<Context.Service.Any>
type ResourceMode = "request" | "observer"

interface ClosableResourceOwner {
  readonly close: Effect.Effect<void>
  readonly inspection: Effect.Effect<ResourceOwnerInspection>
  readonly refreshFacts: ContextFreeCodec | undefined
  readonly demandRefresh: Effect.Effect<void>
}

type ResourceDiagnosticPublicationFactory = (
  owner: RuntimeIdentity,
  definitionId: ResourceDefinition["id"],
  mode: ResourceDiagnosticMode,
) => ResourceDiagnosticPublication

interface ResourceOwnerSelection<Owner> {
  readonly owner: Owner
  readonly installed: boolean
}

interface RestoreInterruption {
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>
}

interface ErasedResourceInterest {
  released: boolean
}

interface RegistryMutableState {
  phase: "open" | "closing" | "closed"
  closeExit: Exit.Exit<void> | undefined
  nextGeneration: number
  owners: Map<RuntimeIdentity, Map<string, ClosableResourceOwner>>
  admissionOrder: Array<ClosableResourceOwner>
  interests: Set<ErasedResourceInterest>
}

export interface ResourceRuntimeCensus {
  readonly phase: "open" | "closing" | "closed"
  readonly ownerCount: number
  readonly interestCount: number
  readonly liveGenerationCount: number
  readonly owners: ReadonlyArray<ResourceOwnerInspection>
}

export class ResourceInterestRecord<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
  Mode extends ResourceMode,
  Facts extends ContextFreeCodec = never,
> {
  readonly token = Symbol("ResourceInterest")
  readonly definition: ResourceDefinition<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  >
  readonly recipient: SurfaceDefectRecipient
  readonly surface: SurfaceScopeDiagnosticCapability
  owner: ResourceOwner<Input, Value, Failure, Requires, Key, Mode, Facts>
  encodedKey: string
  released = false

  constructor(options: {
    readonly definition: ResourceDefinition<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >
    readonly recipient: SurfaceDefectRecipient
    readonly surface: SurfaceScopeDiagnosticCapability
    readonly owner: ResourceOwner<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >
    readonly encodedKey: string
  }) {
    this.definition = options.definition
    this.recipient = options.recipient
    this.surface = options.surface
    this.owner = options.owner
    this.encodedKey = options.encodedKey
  }

  get projection(): Projection<
    ReturnType<typeof ResourceStateSchema<Value, Failure>>
  > {
    return this.owner.projection
  }
}

export interface PreparedResourceAdmission<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
  Mode extends ResourceMode,
  Facts extends ContextFreeCodec = never,
> {
  readonly definition: ResourceDefinition<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  >
  readonly inspection: ResourceDefinitionInspection<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode
  >
  readonly input: Input["Type"]
  readonly key: Key["Type"]
  readonly encodedKey: string
  readonly context: Context.Context<ResourceRequiredServices<Requires>>
  readonly recipient: SurfaceDefectRecipient
  readonly surface: SurfaceScopeDiagnosticCapability
}

const replayVoidExit = (exit: Exit.Exit<void>): Effect.Effect<void> =>
  Exit.isSuccess(exit) ? Effect.void : Effect.failCause(exit.cause)

const combineFailedExits = (
  exits: ReadonlyArray<Exit.Exit<void>>,
): Exit.Exit<void> => {
  const causes = exits.flatMap((exit) =>
    Exit.isFailure(exit) ? [exit.cause] : [],
  )
  const [first, ...rest] = causes
  return first === undefined
    ? Exit.void
    : Exit.failCause(
        rest.reduce((combined, cause) => Cause.combine(combined, cause), first),
      )
}

const preserveFailureWithCleanup = <E, CleanupSuccess>(
  cause: Cause.Cause<E>,
  cleanupExits: ReadonlyArray<Exit.Exit<CleanupSuccess>>,
): Effect.Effect<never, E> => {
  const combined = cleanupExits.reduce(
    (current, exit) =>
      Exit.isFailure(exit) ? Cause.combine(current, exit.cause) : current,
    cause,
  )
  return Effect.failCause(combined)
}

export class ResourceOwnerRegistry {
  readonly #permit: Semaphore.Semaphore
  readonly #diagnosticPublicationFor: ResourceDiagnosticPublicationFactory
  readonly #readGraph: ProductReadGraphResourcePort | undefined
  readonly #state: RegistryMutableState
  constructor(
    permit: Semaphore.Semaphore,
    diagnosticPublicationFor: ResourceDiagnosticPublicationFactory,
    readGraph?: ProductReadGraphResourcePort,
  ) {
    this.#permit = permit
    this.#diagnosticPublicationFor = diagnosticPublicationFor
    this.#readGraph = readGraph
    this.#state = {
      phase: "open",
      closeExit: undefined,
      nextGeneration: 0,
      owners: new Map(),
      admissionOrder: [],
      interests: new Set(),
    }
  }

  acquire<
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    prepared: PreparedResourceAdmission<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
  ): Effect.Effect<
    ResourceInterestRecord<Input, Value, Failure, Requires, Key, Mode, Facts>
  > {
    return Effect.uninterruptibleMask((restore) =>
      this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          this.#assertOpen()
          const selected = yield* this.#getOrCreateOwner(prepared, restore)
          const owner = selected.owner
          const interest = new ResourceInterestRecord({
            definition: prepared.definition,
            recipient: prepared.recipient,
            surface: prepared.surface,
            owner,
            encodedKey: prepared.encodedKey,
          })
          const admissionExit = yield* Effect.exit(
            restore(
              owner
                .addInterest({
                  token: interest.token,
                  recipient: interest.recipient,
                  surface: interest.surface,
                })
                .pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      this.#state.interests.add(interest)
                    }),
                  ),
                  Effect.andThen(owner.start(prepared.context)),
                ),
            ),
          )
          if (Exit.isFailure(admissionExit)) {
            const removeInterestExit = yield* Effect.exit(
              owner.removeInterest(interest.token).pipe(Effect.asVoid),
            )
            this.#state.interests.delete(interest)
            const closeExit = selected.installed
              ? yield* Effect.exit(owner.close)
              : Exit.void
            if (selected.installed) {
              this.#removeOwner(prepared.definition, prepared.encodedKey, owner)
            }
            return yield* preserveFailureWithCleanup(admissionExit.cause, [
              removeInterestExit,
              closeExit,
            ])
          }
          return interest
        }),
      ),
    )
  }

  replace<
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    interest: ResourceInterestRecord<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
    prepared: PreparedResourceAdmission<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
  ): Effect.Effect<void> {
    return Effect.uninterruptible(
      this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          this.#assertOpen()
          if (interest.released) return undefined
          if (
            interest.definition === prepared.definition &&
            interest.encodedKey === prepared.encodedKey
          ) {
            return undefined
          }

          const oldOwner = interest.owner
          const oldKey = interest.encodedKey
          const remaining = yield* oldOwner.removeInterest(interest.token)
          if (remaining === 0) {
            const closeExit = yield* Effect.exit(oldOwner.close)
            this.#removeOwner(interest.definition, oldKey, oldOwner)
            if (Exit.isFailure(closeExit)) {
              this.#terminallyReleaseInterest(interest)
              return yield* Effect.failCause(closeExit.cause)
            }
          }

          const selectionExit = yield* Effect.exit(
            this.#getOrCreateOwner(
              prepared,
              <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
            ),
          )
          if (Exit.isFailure(selectionExit)) {
            this.#terminallyReleaseInterest(interest)
            return yield* Effect.failCause(selectionExit.cause)
          }
          const selected = selectionExit.value
          const nextOwner = selected.owner
          const admissionExit = yield* Effect.exit(
            nextOwner
              .addInterest({
                token: interest.token,
                recipient: interest.recipient,
                surface: interest.surface,
              })
              .pipe(Effect.andThen(nextOwner.start(prepared.context))),
          )
          if (Exit.isFailure(admissionExit)) {
            const removeInterestExit = yield* Effect.exit(
              nextOwner.removeInterest(interest.token).pipe(Effect.asVoid),
            )
            this.#terminallyReleaseInterest(interest)
            const closeExit = selected.installed
              ? yield* Effect.exit(nextOwner.close)
              : Exit.void
            if (selected.installed) {
              this.#removeOwner(
                prepared.definition,
                prepared.encodedKey,
                nextOwner,
              )
            }
            return yield* preserveFailureWithCleanup(admissionExit.cause, [
              removeInterestExit,
              closeExit,
            ])
          }
          interest.owner = nextOwner
          interest.encodedKey = prepared.encodedKey
          return undefined
        }),
      ),
    )
  }

  release<
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    interest: ResourceInterestRecord<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
  ): Effect.Effect<void> {
    return Effect.uninterruptible(
      this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          if (interest.released) return
          interest.released = true
          this.#state.interests.delete(interest)
          const remaining = yield* interest.owner.removeInterest(interest.token)
          if (remaining > 0) return
          const closeExit = yield* Effect.exit(interest.owner.close)
          this.#removeOwner(
            interest.definition,
            interest.encodedKey,
            interest.owner,
          )
          yield* replayVoidExit(closeExit)
        }),
      ),
    )
  }

  admitActionSuccessFacts(batch: ActionSuccessFactBatch): Effect.Effect<void> {
    return Effect.uninterruptible(
      this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          if (
            !(batch instanceof ActionSuccessFactBatch) ||
            !batch.isRuntimeMinted
          ) {
            yield* Effect.die(
              new Error(
                "Resource refresh admission requires a genuine Action success fact batch.",
              ),
            )
            return
          }
          if (this.#state.phase !== "open") return
          const matched: Array<ClosableResourceOwner> = []
          for (const owner of this.#state.admissionOrder) {
            const consumer = owner.refreshFacts
            if (consumer === undefined) continue
            let interested = false
            for (const fact of batch.facts) {
              const disposition = yield* matchConsumerFact(
                consumer,
                fact.encoded,
              )
              if (disposition === "match") interested = true
            }
            if (interested) matched.push(owner)
          }
          for (const owner of matched) {
            yield* owner.demandRefresh
          }
        }),
      ),
    )
  }

  get refreshPort(): ResourceRefreshPort {
    return { admit: (batch) => this.admitActionSuccessFacts(batch) }
  }

  get inspect(): Effect.Effect<ResourceRuntimeCensus> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        const owners = yield* Effect.forEach(
          this.#state.admissionOrder,
          (owner) => owner.inspection,
        )
        return {
          phase: this.#state.phase,
          ownerCount: [...this.#state.owners.values()].reduce(
            (count, byKey) => count + byKey.size,
            0,
          ),
          interestCount: this.#state.interests.size,
          liveGenerationCount: owners.reduce(
            (count, owner) => count + owner.liveFibers,
            0,
          ),
          owners,
        }
      }),
    )
  }

  get close(): Effect.Effect<void> {
    return Effect.uninterruptible(
      this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          if (this.#state.phase === "closed") {
            const completion = this.#state.closeExit
            if (completion === undefined) {
              yield* Effect.die(
                new Error("Closed Resource registry has no completion Exit."),
              )
            } else {
              yield* replayVoidExit(completion)
            }
            return
          }
          if (this.#state.phase === "closing") {
            yield* Effect.die(
              new Error("Resource registry close reentered before completion."),
            )
          }
          this.#state.phase = "closing"
          const exits: Array<Exit.Exit<void>> = []
          for (const owner of this.#state.admissionOrder) {
            exits.push(yield* Effect.exit(owner.close))
          }
          for (const interest of this.#state.interests) {
            interest.released = true
          }
          this.#state.interests.clear()
          this.#state.owners.clear()
          this.#state.phase = "closed"
          this.#state.admissionOrder.length = 0
          const completion = combineFailedExits(exits)
          this.#state.closeExit = completion
          yield* replayVoidExit(completion)
        }),
      ),
    )
  }

  #getOrCreateOwner<
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    prepared: PreparedResourceAdmission<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
    restore: RestoreInterruption,
  ): Effect.Effect<
    ResourceOwnerSelection<
      ResourceOwner<Input, Value, Failure, Requires, Key, Mode, Facts>
    >
  > {
    const existing = this.#state.owners
      .get(prepared.definition)
      ?.get(prepared.encodedKey)
    if (existing !== undefined) {
      return Effect.succeed({
        installed: false,
        owner:
          // SAFETY: Nominal definition identity and exact encoded-key equality recover this erased owner specialization.
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Nominal definition identity and exact encoded-key equality prove this erased owner specialization.
          existing as ResourceOwner<
            Input,
            Value,
            Failure,
            Requires,
            Key,
            Mode,
            Facts
          >,
      })
    }
    if (this.#state.nextGeneration === Number.MAX_SAFE_INTEGER) {
      return Effect.die(new Error("Resource generation exhausted."))
    }
    this.#state.nextGeneration += 1
    const generation = this.#state.nextGeneration
    const ownerIdentity = Object.freeze({})
    const diagnostics = this.#diagnosticPublicationFor(
      ownerIdentity,
      prepared.definition.id,
      prepared.inspection.mode,
    )
    return Effect.gen({ self: this }, function* () {
      const diagnosticScope = yield* Scope.make("sequential")
      const diagnosticExit = yield* Effect.exit(
        restore(Scope.provide(diagnosticScope)(diagnostics.issueInstance)),
      )
      if (Exit.isFailure(diagnosticExit)) {
        const cleanupExit = yield* Effect.exit(
          Scope.close(diagnosticScope, diagnosticExit),
        )
        return yield* preserveFailureWithCleanup(diagnosticExit.cause, [
          cleanupExit,
        ])
      }
      const ownerExit = yield* Effect.exit(
        restore(
          makeResourceOwner({
            definition: prepared.definition,
            inspection: prepared.inspection,
            input: prepared.input,
            key: prepared.key,
            generation,
            diagnostics,
            diagnostic: diagnosticExit.value,
            diagnosticScope,
            readGraph: this.#readGraph,
          }),
        ),
      )
      if (Exit.isFailure(ownerExit)) {
        const cleanupExit = yield* Effect.exit(
          Scope.close(diagnosticScope, ownerExit),
        )
        return yield* preserveFailureWithCleanup(ownerExit.cause, [cleanupExit])
      }
      const owner = ownerExit.value
      const byKey = this.#state.owners.get(prepared.definition) ?? new Map()
      byKey.set(prepared.encodedKey, owner)
      this.#state.owners.set(prepared.definition, byKey)
      this.#state.admissionOrder.push(owner)
      return { owner, installed: true }
    })
  }

  #removeOwner(
    definition: RuntimeIdentity,
    encodedKey: string,
    owner: ClosableResourceOwner,
  ): void {
    const byKey = this.#state.owners.get(definition)
    if (byKey?.get(encodedKey) !== owner) return
    byKey.delete(encodedKey)
    if (byKey.size === 0) this.#state.owners.delete(definition)
    const index = this.#state.admissionOrder.indexOf(owner)
    if (index >= 0) this.#state.admissionOrder.splice(index, 1)
  }

  #terminallyReleaseInterest(interest: ErasedResourceInterest): void {
    interest.released = true
    this.#state.interests.delete(interest)
  }

  #assertOpen(): void {
    if (this.#state.phase !== "open") {
      throw new Error("Resource registry is closed to admission.")
    }
  }
}
