import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  Schema,
  Scope,
  Semaphore,
} from "effect"

import {
  type ResourceDefinition,
  type ResourceObserverPublisher,
  type ResourceRequiredServices,
  ResourceStateSchema,
} from "#contracts/resource"
import type { Projection } from "#contracts/projection"
import type { SurfaceScopeDiagnosticCapability } from "#internal/diagnostic-runtime"
import type {
  ResourceDiagnosticPublication,
  ResourceInstanceDiagnosticCapability,
} from "#internal/resource-diagnostics"
import type { SurfaceDefectRecipient } from "#internal/partition-surface-registry"
import type {
  ProductReadGraphResourceOccurrence,
  ProductReadGraphResourcePort,
} from "#internal/partition-read-graph"
import type { ResourceDefinitionInspection } from "#internal/resource-definition"
import { makeProjection, type ProjectionBinding } from "#internal/projection"
import { projectionDiagnosticsForResource } from "#internal/projection-diagnostics"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type CanonicalResourceKeyCodec = Schema.Codec<unknown, string>
type ServiceTags = ReadonlyArray<Context.Service.Any>
type ResourceMode = "request" | "observer"

type ResourceDefectCause = Cause.Cause<never>

interface ResourceRefreshFactCodec extends Schema.Codec<unknown, unknown> {}

interface ResourceInterestCounts {
  readonly surfaceInterestCountAfter: number
  readonly totalInterestCountAfter: number
}

export interface ResourceOwnerInspection {
  readonly definitionId: string
  readonly mode: ResourceMode
  readonly generation: number
  readonly phase: "active" | "terminal" | "closing" | "closed"
  readonly observerPhase: "not-observer" | "opening" | "replaying" | "live"
  readonly interestCount: number
  readonly hasPrevious: boolean
  readonly projectionVersion: number
  readonly liveFibers: number
}

interface ResourceOwnerInterest {
  readonly token: symbol
  readonly recipient: SurfaceDefectRecipient
  readonly surface: SurfaceScopeDiagnosticCapability
}

interface ResourceOwnerInterestState {
  readonly recipient: SurfaceDefectRecipient
  readonly surface: SurfaceScopeDiagnosticCapability
}

type StateCodec<
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
> = ReturnType<typeof ResourceStateSchema<Value, Failure>>

const isValidatedResourceValueState = <
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
>(
  state: unknown,
  value: Value["Type"],
): state is StateCodec<Value, Failure>["Type"] =>
  Predicate.isObject(state) &&
  "status" in state &&
  "value" in state &&
  "freshness" in state &&
  state.value === value &&
  ((state.status === "ready" &&
    (state.freshness === "fresh" || state.freshness === "stale")) ||
    (state.status === "refreshing" && state.freshness === "stale"))

interface OwnerMutableState<
  Value extends ContextFreeCodec,
  Requires extends ServiceTags,
> {
  phase: "active" | "terminal" | "closing" | "closed"
  observerPhase: "not-observer" | "opening" | "replaying" | "live"
  interests: Map<symbol, ResourceOwnerInterestState>
  lastValue: Value["Type"] | typeof NoValue
  process: Fiber.Fiber<void> | undefined
  terminalCause: ResourceDefectCause | undefined
  started: boolean
  context: Context.Context<ResourceRequiredServices<Requires>> | undefined
  reading: boolean
  trailingDemand: boolean
  readScope: Scope.Closeable
  acquisitionSequence: number
  acquisitionSequenceExhausted: boolean
  defectDiagnosticDisposition: "pending" | "emitted" | "suppressed"
}

const NoValue = Symbol("ResourceOwnerNoValue")

class ResourceGenerationRetiredDefect extends Error {
  readonly _tag = "ResourceGenerationRetiredDefect"
}

class ResourceObserverProtocolDefect extends Error {
  readonly _tag = "ResourceObserverProtocolDefect"

  constructor(readonly operation: string) {
    super(`Observer operation ${operation} is invalid in the current phase.`)
  }
}

class ResourceObserverCompletedDefect extends Error {
  readonly _tag = "ResourceObserverCompletedDefect"

  constructor() {
    super("An interested observer Resource completed normally.")
  }
}

class ResourceAcquisitionSequenceExhaustedDefect extends Error {
  readonly _tag = "ResourceAcquisitionSequenceExhaustedDefect"

  constructor() {
    super("Resource acquisition sequence exhausted.")
  }
}

const combineCauses = (
  causes: ReadonlyArray<ResourceDefectCause>,
): ResourceDefectCause | undefined => {
  const [first, ...rest] = causes
  return first === undefined
    ? undefined
    : rest.reduce((combined, cause) => Cause.combine(combined, cause), first)
}

const replayVoidExit = (exit: Exit.Exit<void>): Effect.Effect<void> =>
  Exit.isSuccess(exit) ? Effect.void : Effect.failCause(exit.cause)

const hasAcquisitionSequenceExhaustion = (
  cause: ResourceDefectCause,
): boolean =>
  cause.reasons.some(
    (reason) =>
      Cause.isDieReason(reason) &&
      reason.defect instanceof ResourceAcquisitionSequenceExhaustedDefect,
  )

export class ResourceOwner<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
  Mode extends ResourceMode,
  Facts extends ContextFreeCodec = never,
> {
  readonly #definition: ResourceDefinition<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  >
  readonly #inspection: ResourceDefinitionInspection<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode
  >
  readonly #input: Input["Type"]
  readonly #key: Key["Type"]
  readonly #generation: number
  readonly #binding: ProjectionBinding<StateCodec<Value, Failure>>
  readonly #diagnostic: ResourceInstanceDiagnosticCapability
  readonly #diagnostics: ResourceDiagnosticPublication
  readonly #diagnosticScope: Scope.Closeable
  readonly #permit: Semaphore.Semaphore
  readonly #processScope: Scope.Closeable
  readonly #closeCompletion: Deferred.Deferred<Exit.Exit<void>>
  readonly #readGraph: ProductReadGraphResourcePort | undefined
  readonly #readGraphOccurrence: ProductReadGraphResourceOccurrence
  readonly #state: OwnerMutableState<Value, Requires>
  #readGraphRevision = 0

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
    readonly generation: number
    readonly binding: ProjectionBinding<StateCodec<Value, Failure>>
    readonly diagnostic: ResourceInstanceDiagnosticCapability
    readonly diagnostics: ResourceDiagnosticPublication
    readonly diagnosticScope: Scope.Closeable
    readonly permit: Semaphore.Semaphore
    readonly processScope: Scope.Closeable
    readonly resourceScope: Scope.Closeable
    readonly closeCompletion: Deferred.Deferred<Exit.Exit<void>>
    readonly initialAcquisitionSequence: number
    readonly readGraph?: ProductReadGraphResourcePort
  }) {
    this.#definition = options.definition
    this.#inspection = options.inspection
    this.#input = options.input
    this.#key = options.key
    this.#generation = options.generation
    this.#binding = options.binding
    this.#diagnostic = options.diagnostic
    this.#diagnostics = options.diagnostics
    this.#diagnosticScope = options.diagnosticScope
    this.#permit = options.permit
    this.#processScope = options.processScope
    this.#closeCompletion = options.closeCompletion
    this.#readGraph = options.readGraph
    this.#readGraphOccurrence = Object.freeze({
      owner: this,
      definition: options.definition,
      canonicalKey: Schema.encodeUnknownSync(options.definition.key.codec)(
        options.key,
        { onExcessProperty: "error" },
      ),
      generation: options.generation,
    })
    this.#state = {
      phase: "active",
      observerPhase:
        options.inspection.mode === "observer" ? "opening" : "not-observer",
      interests: new Map(),
      lastValue: NoValue,
      process: undefined,
      terminalCause: undefined,
      started: false,
      context: undefined,
      reading: false,
      trailingDemand: false,
      readScope: options.resourceScope,
      acquisitionSequence: options.initialAcquisitionSequence,
      acquisitionSequenceExhausted:
        options.initialAcquisitionSequence === Number.MAX_SAFE_INTEGER,
      defectDiagnosticDisposition: "pending",
    }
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

  get refreshFacts(): ResourceRefreshFactCodec | undefined {
    const declaration: {
      readonly mode: ResourceMode
      readonly refreshOn: "none" | { readonly facts: ContextFreeCodec }
    } = this.#definition
    return declaration.mode === "request" && declaration.refreshOn !== "none"
      ? declaration.refreshOn.facts
      : undefined
  }

  get projection(): Projection<StateCodec<Value, Failure>> {
    return this.#binding.projection
  }

  get generation(): number {
    return this.#generation
  }

  get diagnosticCapability(): ResourceInstanceDiagnosticCapability {
    return this.#diagnostic
  }

  addInterest(interest: ResourceOwnerInterest): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        if (this.#state.phase === "closing" || this.#state.phase === "closed") {
          throw new ResourceGenerationRetiredDefect()
        }
        this.#state.interests.set(interest.token, {
          recipient: interest.recipient,
          surface: interest.surface,
        })
        const counts = this.#interestCounts(interest.surface)
        const emitted =
          this.#state.interests.size === 1
            ? yield* this.#diagnostics.emitAdmitted(
                this.#diagnostic,
                interest.surface,
              )
            : yield* this.#diagnostics.emitInterestAttached(
                this.#diagnostic,
                interest.surface,
                counts,
              )
        if (emitted._tag === "closed") {
          this.#state.interests.delete(interest.token)
          yield* Effect.die(
            new Error(
              "Resource admission cannot outlive its diagnostic runtime.",
            ),
          )
        }
      }),
    )
  }

  removeInterest(token: symbol): Effect.Effect<number> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        const interest = this.#state.interests.get(token)
        if (interest === undefined) return this.#state.interests.size
        this.#state.interests.delete(token)
        const emitted = yield* this.#diagnostics.emitInterestDetached(
          this.#diagnostic,
          interest.surface,
          this.#interestCounts(interest.surface),
        )
        if (emitted._tag === "closed") {
          return yield* Effect.die(
            new Error(
              "Resource interest release cannot outlive its diagnostic runtime.",
            ),
          )
        }
        return this.#state.interests.size
      }),
    )
  }

  #interestCounts(
    surface: SurfaceScopeDiagnosticCapability,
  ): ResourceInterestCounts {
    let surfaceInterestCountAfter = 0
    for (const interest of this.#state.interests.values()) {
      if (interest.surface === surface) surfaceInterestCountAfter += 1
    }
    return {
      surfaceInterestCountAfter,
      totalInterestCountAfter: this.#state.interests.size,
    }
  }

  start(
    context: Context.Context<ResourceRequiredServices<Requires>>,
  ): Effect.Effect<void> {
    const process = this.#supervised(this.#run(context))

    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        if (this.#state.phase !== "active" || this.#state.started) {
          return
        }
        this.#state.started = true
        this.#state.context = context
        if (this.#inspection.mode === "request") {
          this.#state.reading = true
        }
        this.#state.process = yield* Effect.forkIn(process, this.#processScope)
      }),
    )
  }

  get demandRefresh(): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        if (
          this.#inspection.mode !== "request" ||
          this.refreshFacts === undefined
        ) {
          yield* Effect.die(
            new Error(
              "Only refresh-declared request Resources accept refresh demands.",
            ),
          )
          return
        }
        if (this.#state.phase !== "active" || !this.#state.started) {
          return
        }
        if (this.#state.reading) {
          this.#state.trailingDemand = true
          return
        }
        const context = this.#state.context
        if (context === undefined) {
          yield* Effect.die(
            new Error(
              "Resource refresh requires a started acquisition context.",
            ),
          )
          return
        }
        this.#state.reading = true
        const process = this.#supervised(
          this.#requestReadLoop(this.#inspection.acquire, context, "refresh"),
        )
        this.#state.process = yield* Effect.forkIn(process, this.#processScope)
      }),
    )
  }

  #supervised(run: Effect.Effect<void>): Effect.Effect<void> {
    return run.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : this.#terminateWithCause(
              cause,
              !hasAcquisitionSequenceExhaustion(cause),
            ),
      ),
    )
  }

  get #beginAcquisition(): Effect.Effect<number> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        if (this.#state.acquisitionSequenceExhausted) {
          return yield* Effect.die(
            new ResourceAcquisitionSequenceExhaustedDefect(),
          )
        }
        const acquisitionSequence = this.#state.acquisitionSequence + 1
        this.#state.acquisitionSequence = acquisitionSequence
        this.#state.acquisitionSequenceExhausted =
          acquisitionSequence === Number.MAX_SAFE_INTEGER
        const emitted = yield* this.#diagnostics.emitAcquisition(
          this.#diagnostic,
          "resource-acquisition-started",
          acquisitionSequence,
        )
        if (emitted._tag === "closed") {
          return yield* Effect.die(
            new Error(
              "Resource acquisition cannot outlive its diagnostic runtime.",
            ),
          )
        }
        return acquisitionSequence
      }),
    )
  }

  #completeAcquisition(
    acquisitionSequence: number,
    tag:
      | "resource-acquisition-succeeded"
      | "resource-acquisition-expected-failure"
      | "resource-acquisition-interrupted",
  ): Effect.Effect<void> {
    return this.#diagnostics
      .emitAcquisition(this.#diagnostic, tag, acquisitionSequence)
      .pipe(
        Effect.flatMap((outcome) =>
          outcome._tag === "accepted"
            ? Effect.void
            : Effect.die(
                new Error(
                  "Resource acquisition completion cannot outlive its diagnostic runtime.",
                ),
              ),
        ),
      )
  }

  get inspection(): Effect.Effect<ResourceOwnerInspection> {
    return this.#permit.withPermit(
      Effect.sync(() => ({
        definitionId: this.#definition.id,
        mode: this.#definition.mode,
        generation: this.#generation,
        phase: this.#state.phase,
        observerPhase: this.#state.observerPhase,
        interestCount: this.#state.interests.size,
        hasPrevious: this.#state.lastValue !== NoValue,
        projectionVersion: this.projection.getSnapshot().version,
        liveFibers:
          this.#state.process === undefined ||
          this.#state.process.pollUnsafe() !== undefined
            ? 0
            : 1,
      })),
    )
  }

  get close(): Effect.Effect<void> {
    return Effect.uninterruptible(
      this.#permit
        .withPermit(
          Effect.sync(() => {
            if (
              this.#state.phase === "closing" ||
              this.#state.phase === "closed"
            ) {
              return false
            }
            this.#state.phase = "closing"
            return true
          }),
        )
        .pipe(
          Effect.flatMap((first) =>
            first ? this.#performClose : Deferred.await(this.#closeCompletion),
          ),
          Effect.flatMap(replayVoidExit),
        ),
    )
  }

  readonly #performClose: Effect.Effect<Exit.Exit<void>> = Effect.gen(
    { self: this },
    function* () {
      const processExit = yield* Effect.exit(
        Scope.close(this.#processScope, Exit.void),
      )
      const resourceExit = yield* Effect.exit(
        Scope.close(this.#state.readScope, Exit.void),
      )
      const interestTokens = yield* this.#permit.withPermit(
        Effect.sync(() => [...this.#state.interests.keys()]),
      )
      const interestExits = yield* Effect.forEach(interestTokens, (token) =>
        Effect.exit(this.removeInterest(token)),
      )
      const readGraphExit =
        this.#readGraph === undefined
          ? Exit.void
          : yield* Effect.exit(
              this.#readGraph.withdraw(this.#readGraphOccurrence),
            )
      const projectionExit = yield* Effect.exit(this.#binding.retire)
      const preReleaseCauses = [
        this.#state.terminalCause,
        Exit.isFailure(processExit) ? processExit.cause : undefined,
        Exit.isFailure(resourceExit) ? resourceExit.cause : undefined,
        ...interestExits.flatMap((exit) =>
          Exit.isFailure(exit) ? [exit.cause] : [],
        ),
        Exit.isFailure(readGraphExit) ? readGraphExit.cause : undefined,
        Exit.isFailure(projectionExit) ? projectionExit.cause : undefined,
      ].filter((cause): cause is ResourceDefectCause => cause !== undefined)
      const emitCloseDefect = yield* this.#permit.withPermit(
        Effect.sync(() => {
          if (
            preReleaseCauses.length === 0 ||
            this.#state.defectDiagnosticDisposition !== "pending"
          ) {
            return false
          }
          this.#state.defectDiagnosticDisposition = "emitted"
          return true
        }),
      )
      const defectedExit = emitCloseDefect
        ? yield* Effect.exit(
            this.#diagnostics
              .emitDefected(this.#diagnostic)
              .pipe(
                Effect.flatMap((outcome) =>
                  outcome._tag === "accepted"
                    ? Effect.void
                    : Effect.die(
                        new Error(
                          "Resource defect observation cannot outlive its diagnostic runtime.",
                        ),
                      ),
                ),
              ),
          )
        : Exit.void
      const releasedExit = yield* Effect.exit(
        this.#diagnostics
          .emitReleased(this.#diagnostic)
          .pipe(
            Effect.flatMap((outcome) =>
              outcome._tag === "accepted"
                ? Effect.void
                : Effect.die(
                    new Error(
                      "Resource release cannot outlive its diagnostic runtime.",
                    ),
                  ),
            ),
          ),
      )
      const diagnosticExit = yield* Effect.exit(
        Scope.close(this.#diagnosticScope, Exit.void),
      )
      const completion = yield* this.#permit.withPermit(
        Effect.sync(() => {
          const causes = [
            this.#state.terminalCause,
            Exit.isFailure(processExit) ? processExit.cause : undefined,
            Exit.isFailure(resourceExit) ? resourceExit.cause : undefined,
            ...interestExits.flatMap((exit) =>
              Exit.isFailure(exit) ? [exit.cause] : [],
            ),
            Exit.isFailure(readGraphExit) ? readGraphExit.cause : undefined,
            Exit.isFailure(projectionExit) ? projectionExit.cause : undefined,
            Exit.isFailure(defectedExit) ? defectedExit.cause : undefined,
            Exit.isFailure(releasedExit) ? releasedExit.cause : undefined,
            Exit.isFailure(diagnosticExit) ? diagnosticExit.cause : undefined,
          ].filter((cause): cause is ResourceDefectCause => cause !== undefined)
          const combined = combineCauses(causes)
          this.#state.phase = "closed"
          this.#state.interests.clear()
          this.#state.process = undefined
          return combined === undefined ? Exit.void : Exit.failCause(combined)
        }),
      )
      yield* Deferred.succeed(this.#closeCompletion, completion)
      return completion
    },
  )

  #run(
    context: Context.Context<ResourceRequiredServices<Requires>>,
  ): Effect.Effect<void> {
    if (this.#inspection.mode === "request") {
      return this.#requestReadLoop(this.#inspection.acquire, context, "initial")
    }

    const publisher: ResourceObserverPublisher<Schema.Codec.Encoded<Value>> = {
      initial: (encoded) => this.#publishObserverValue("initial", encoded),
      replay: (encoded) => this.#publishObserverValue("replay", encoded),
      drain: this.#publishObserverDrain,
      live: (encoded) => this.#publishObserverValue("live", encoded),
      reconnecting: this.#publishObserverReconnecting,
    }
    const acquisition = Scope.provide(this.#state.readScope)(
      Effect.provide(
        this.#inspection.acquire({
          input: this.#input,
          key: this.#key,
          publish: publisher,
        }),
        context,
      ),
    )
    return Effect.gen({ self: this }, function* () {
      const acquisitionSequence = yield* this.#beginAcquisition
      const outcome = yield* Effect.matchEffect(acquisition, {
        onFailure: (failure) =>
          this.#publishObserverFailure(failure).pipe(
            Effect.andThen(this.#closeTerminalResources),
            Effect.as("expected-failure" as const),
          ),
        onSuccess: () =>
          this.#handleObserverCompletion.pipe(Effect.as("succeeded" as const)),
      }).pipe(
        Effect.onInterrupt(() =>
          this.#completeAcquisition(
            acquisitionSequence,
            "resource-acquisition-interrupted",
          ),
        ),
      )
      yield* this.#completeAcquisition(
        acquisitionSequence,
        outcome === "succeeded"
          ? "resource-acquisition-succeeded"
          : "resource-acquisition-expected-failure",
      )
    })
  }

  #requestReadLoop(
    acquire: (input: {
      readonly input: Input["Type"]
      readonly key: Key["Type"]
    }) => Effect.Effect<
      Value["Type"],
      Failure["Type"],
      ResourceRequiredServices<Requires> | Scope.Scope
    >,
    context: Context.Context<ResourceRequiredServices<Requires>>,
    entry: "initial" | "refresh",
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const refreshable = this.refreshFacts !== undefined
      let replaceScopeFirst = entry === "refresh"
      while (true) {
        if (replaceScopeFirst) {
          yield* this.#replaceReadScope
        }
        const acquisition = Scope.provide(this.#state.readScope)(
          Effect.provide(
            acquire({ input: this.#input, key: this.#key }),
            context,
          ),
        )
        const acquisitionSequence = yield* this.#beginAcquisition
        const outcome = yield* Effect.matchEffect(acquisition, {
          onFailure: (failure) =>
            this.#publishRequestFailure(failure).pipe(
              Effect.as("failure" as const),
            ),
          onSuccess: (value) =>
            this.#publishDecodedState({
              status: "ready",
              value,
              freshness: "fresh",
            }).pipe(Effect.as("success" as const)),
        }).pipe(
          Effect.onInterrupt(() =>
            this.#completeAcquisition(
              acquisitionSequence,
              "resource-acquisition-interrupted",
            ),
          ),
        )
        yield* this.#completeAcquisition(
          acquisitionSequence,
          outcome === "success"
            ? "resource-acquisition-succeeded"
            : "resource-acquisition-expected-failure",
        )
        if (outcome === "failure" && !refreshable) {
          yield* this.#closeTerminalResources
          return
        }
        if (outcome === "failure") {
          yield* Scope.close(this.#state.readScope, Exit.void)
        }
        const next = yield* this.#permit.withPermit(
          Effect.sync(() => {
            if (this.#state.phase !== "active" || !refreshable) {
              this.#state.reading = false
              this.#state.trailingDemand = false
              return "stop" as const
            }
            if (this.#state.trailingDemand) {
              this.#state.trailingDemand = false
              return "continue" as const
            }
            this.#state.reading = false
            return "stop" as const
          }),
        )
        if (next === "stop") return
        replaceScopeFirst = true
      }
    }).pipe(
      Effect.onInterrupt(() =>
        this.#permit.withPermit(
          Effect.sync(() => {
            this.#state.reading = false
            this.#state.trailingDemand = false
          }),
        ),
      ),
    )
  }

  get #replaceReadScope(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      yield* Scope.close(this.#state.readScope, Exit.void)
      const fresh = yield* Scope.make("sequential")
      yield* this.#permit.withPermit(
        Effect.sync(() => {
          this.#state.readScope = fresh
        }),
      )
    })
  }

  #publishObserverValue(
    operation: "initial" | "replay" | "live",
    encoded: Schema.Codec.Encoded<Value>,
  ): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        this.#assertCurrentGeneration()
        const phase = this.#state.observerPhase
        const valid =
          operation === "initial"
            ? phase === "opening" && this.#state.lastValue === NoValue
            : operation === "replay"
              ? phase === "replaying" && this.#state.lastValue !== NoValue
              : phase === "live" && this.#state.lastValue !== NoValue
        if (!valid) {
          yield* Effect.die(new ResourceObserverProtocolDefect(operation))
        }
        const value = Schema.decodeUnknownSync(this.#definition.value)(
          encoded,
          {
            onExcessProperty: "error",
          },
        )
        const nextPhase = operation === "live" ? "live" : "replaying"
        yield* this.#commitValidatedValueState(
          operation === "live"
            ? { status: "ready" as const, value, freshness: "fresh" as const }
            : {
                status: "refreshing" as const,
                value,
                freshness: "stale" as const,
              },
          () => {
            this.#state.lastValue = value
            this.#state.observerPhase = nextPhase
          },
        )
        return
      }),
    )
  }

  get #publishObserverDrain(): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        this.#assertCurrentGeneration()
        if (
          this.#state.observerPhase !== "replaying" ||
          this.#state.lastValue === NoValue
        ) {
          yield* Effect.die(new ResourceObserverProtocolDefect("drain"))
        }
        const value = this.#state.lastValue
        if (value === NoValue) {
          yield* Effect.die(new ResourceObserverProtocolDefect("drain"))
          return
        }
        yield* this.#commitValidatedValueState(
          { status: "ready" as const, value, freshness: "fresh" as const },
          () => {
            this.#state.observerPhase = "live"
          },
        )
        return
      }),
    )
  }

  get #publishObserverReconnecting(): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        this.#assertCurrentGeneration()
        if (this.#state.lastValue === NoValue) {
          return
        }
        const value = this.#state.lastValue
        yield* this.#commitValidatedValueState(
          { status: "refreshing" as const, value, freshness: "stale" as const },
          () => {
            this.#state.observerPhase = "replaying"
          },
        )
      }),
    )
  }

  #publishObserverFailure(failure: Failure["Type"]): Effect.Effect<void> {
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        this.#assertCurrentGeneration()
        const state =
          this.#state.lastValue === NoValue
            ? { status: "failed" as const, failure }
            : {
                status: "failed" as const,
                failure,
                previous: this.#state.lastValue,
              }
        yield* this.#commitState(state, () => {
          this.#state.phase = "terminal"
        })
      }),
    )
  }

  #publishRequestFailure(failure: Failure["Type"]): Effect.Effect<void> {
    const refreshable = this.refreshFacts !== undefined
    return this.#permit.withPermit(
      Effect.gen({ self: this }, function* () {
        this.#assertCurrentGeneration()
        yield* this.#commitState({ status: "failed", failure }, () => {
          if (!refreshable) {
            this.#state.phase = "terminal"
          }
        })
      }),
    )
  }

  get #handleObserverCompletion(): Effect.Effect<void> {
    const transition = this.#permit.withPermit(
      Effect.sync((): "ignore" | "close" | "defect" => {
        if (this.#state.phase !== "active") return "ignore"
        if (this.#state.interests.size > 0) return "defect"
        this.#state.phase = "terminal"
        return "close"
      }),
    )
    return transition.pipe(
      Effect.flatMap((next) =>
        next === "close"
          ? this.#closeTerminalResources
          : next === "defect"
            ? Effect.die(new ResourceObserverCompletedDefect())
            : Effect.void,
      ),
    )
  }

  // oxlint-disable-next-line typescript-eslint/no-unnecessary-type-parameters -- The generic preserves the precise state variant until the owner round-trips it through its exact ResourceState Schema.
  #publishDecodedState<State>(state: State): Effect.Effect<void> {
    return this.#permit.withPermit(this.#commitState(state, () => {}))
  }

  #commitValidatedValueState(
    state:
      | {
          readonly status: "ready"
          readonly value: Value["Type"]
          readonly freshness: "fresh" | "stale"
        }
      | {
          readonly status: "refreshing"
          readonly value: Value["Type"]
          readonly freshness: "stale"
        },
    onCommit: () => void,
  ): Effect.Effect<void> {
    if (!isValidatedResourceValueState<Value, Failure>(state, state.value)) {
      return Effect.die(new Error("Invalid validated Resource state."))
    }
    return this.#commitValidatedState(state, onCommit)
  }

  #commitValidatedState(
    decoded: ReturnType<typeof ResourceStateSchema<Value, Failure>>["Type"],
    onCommit: () => void,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const graphValue =
        Predicate.isObject(decoded) &&
        "status" in decoded &&
        (decoded.status === "ready" || decoded.status === "refreshing") &&
        "value" in decoded
          ? Option.some(decoded.value)
          : Option.none()
      if (
        this.#readGraph !== undefined &&
        Option.isSome(graphValue) &&
        this.#readGraphRevision === Number.MAX_SAFE_INTEGER
      ) {
        return yield* Effect.die(
          new Error("Resource read-graph publication revision exhausted."),
        )
      }
      const before = this.projection.getSnapshot()
      const exit = yield* Effect.exit(
        this.#binding.publisher.publishDecoded(decoded),
      )
      const after = this.projection.getSnapshot()
      if (after !== before) onCommit()
      if (Exit.isFailure(exit)) yield* Effect.failCause(exit.cause)
      if (after === before) {
        yield* Effect.die(
          new Error("Resource state publication completed without a commit."),
        )
      }
      if (this.#readGraph !== undefined) {
        if (Option.isNone(graphValue)) {
          yield* this.#readGraph.withdraw(this.#readGraphOccurrence)
        } else {
          this.#readGraphRevision += 1
          yield* this.#readGraph.publish({
            occurrence: this.#readGraphOccurrence,
            revision: this.#readGraphRevision,
            value: graphValue.value,
          })
        }
      }
      return yield* Effect.void
    })
  }

  // oxlint-disable-next-line typescript-eslint/no-unnecessary-type-parameters -- The generic preserves the precise state variant until the owner round-trips it through its exact ResourceState Schema.
  #commitState<State>(state: State, onCommit: () => void): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const stateSchema = ResourceStateSchema(
        this.#definition.value,
        this.#definition.failure,
      )
      const encoded = Schema.encodeUnknownSync(stateSchema)(state, {
        onExcessProperty: "error",
      })
      const decoded = Schema.decodeUnknownSync(stateSchema)(encoded, {
        onExcessProperty: "error",
      })
      return yield* this.#commitValidatedState(decoded, onCommit)
    })
  }

  readonly #closeTerminalResources: Effect.Effect<void> = Effect.gen(
    { self: this },
    function* () {
      const exit = yield* Effect.exit(
        Scope.close(this.#state.readScope, Exit.void),
      )
      if (Exit.isFailure(exit)) yield* Effect.failCause(exit.cause)
    },
  )

  #assertCurrentGeneration(): void {
    if (this.#state.phase !== "active") {
      throw new ResourceGenerationRetiredDefect()
    }
  }

  #terminateWithCause(
    cause: ResourceDefectCause,
    emitDiagnostic = true,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const shouldClose = yield* this.#permit.withPermit(
        Effect.sync(() => {
          if (this.#state.phase !== "active") return false
          this.#state.phase = "terminal"
          return true
        }),
      )
      if (!shouldClose) return

      const resourceExit = yield* Effect.exit(
        Scope.close(this.#state.readScope, Exit.failCause(cause)),
      )
      const combined = combineCauses([
        cause,
        ...(Exit.isFailure(resourceExit) ? [resourceExit.cause] : []),
      ])
      if (combined === undefined) return

      const diagnosticExit = emitDiagnostic
        ? yield* Effect.exit(
            this.#diagnostics
              .emitDefected(this.#diagnostic)
              .pipe(
                Effect.flatMap((outcome) =>
                  outcome._tag === "accepted"
                    ? Effect.void
                    : Effect.die(
                        new Error(
                          "Resource defect observation cannot outlive its diagnostic runtime.",
                        ),
                      ),
                ),
              ),
          )
        : Exit.void
      const finalCombined = combineCauses([
        combined,
        ...(Exit.isFailure(diagnosticExit) ? [diagnosticExit.cause] : []),
      ])
      if (finalCombined === undefined) return

      const recipients = yield* this.#permit.withPermit(
        Effect.sync(() => {
          if (this.#state.phase === "closed") return []
          if (this.#state.terminalCause !== undefined) return []
          this.#state.terminalCause = finalCombined
          this.#state.defectDiagnosticDisposition = emitDiagnostic
            ? "emitted"
            : "suppressed"
          return [
            ...new Set(
              [...this.#state.interests.values()].map(
                (interest) => interest.recipient,
              ),
            ),
          ]
        }),
      )
      yield* Effect.forEach(
        recipients,
        (recipient) => recipient.offer(finalCombined),
        {
          discard: true,
        },
      )
    })
  }
}

export const makeResourceOwner = <
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
  Mode extends ResourceMode,
  Facts extends ContextFreeCodec = never,
>(options: {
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
  readonly generation: number
  readonly diagnostics: ResourceDiagnosticPublication
  readonly diagnostic: ResourceInstanceDiagnosticCapability
  readonly diagnosticScope: Scope.Closeable
  readonly initialAcquisitionSequence?: number
  readonly readGraph?: ProductReadGraphResourcePort
}): Effect.Effect<
  ResourceOwner<Input, Value, Failure, Requires, Key, Mode, Facts>
> =>
  Effect.gen(function* () {
    const initialAcquisitionSequence = options.initialAcquisitionSequence ?? 0
    if (
      !Number.isSafeInteger(initialAcquisitionSequence) ||
      initialAcquisitionSequence < 0 ||
      initialAcquisitionSequence > Number.MAX_SAFE_INTEGER
    ) {
      return yield* Effect.die(
        new Error(
          "Resource acquisition sequence must be a non-negative safe integer.",
        ),
      )
    }
    const projectionOwner = Object.freeze({})
    const binding = yield* makeProjection({
      id: options.definition.id,
      schema: ResourceStateSchema(
        options.definition.value,
        options.definition.failure,
      ),
      initial: { status: "pending" },
      diagnostics: projectionDiagnosticsForResource(
        options.diagnostics,
        options.diagnostic,
        projectionOwner,
        options.definition.id,
      ),
    })
    return new ResourceOwner({
      ...options,
      binding,
      permit: yield* Semaphore.make(1),
      processScope: yield* Scope.make("sequential"),
      resourceScope: yield* Scope.make("sequential"),
      closeCompletion: yield* Deferred.make<Exit.Exit<void>>(),
      initialAcquisitionSequence,
    })
  })
