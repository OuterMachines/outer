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
  Scope,
  Semaphore,
  Stream,
} from "effect"

import type { Projection } from "#contracts/projection"
import type { SurfaceViewStateDefinition } from "#contracts/surface"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import type {
  ViewStateDefinition,
  ViewStateRequiredServices,
} from "#contracts/view-state"
import {
  type ApplicationActionAccess,
  acquireApplicationActionRuntime,
  inspectApplicationActionAccessFor,
} from "#internal/application-action-access"
import { makeSurfaceActionRuntime } from "#internal/action-runtime"
import { makeProjection } from "#internal/projection"
import {
  inspectViewStateDefinition,
  type ViewStateFollowEnvelope,
  ViewStateReducerAuthority,
  type ViewStateReducerCommand,
} from "#internal/view-state-definition"
import type { SurfaceDefectRecipient } from "#internal/partition-surface-registry"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import { shareEqualStructure } from "#internal/share-equal-structure"
import { inspectAdmittedSurfaceInstance } from "#internal/surface-admission"

type ContextFreeCodec = Schema.Codec<unknown, unknown> & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}
type ServiceTags = ReadonlyArray<Context.Service.Any>

export interface ViewStateOwnerCensus {
  readonly phase: "open" | "closed"
  readonly publicationCount: number
  readonly subscriberCount: number
  readonly sourcePhase:
    | "absent"
    | "provisional"
    | "sealed"
    | "active"
    | "terminal"
    | "closed"
  readonly bufferedSourceEvents: number
  readonly sourceWorkerActive: boolean
}

export interface ViewStateOwner<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
> {
  readonly definition: ViewStateDefinition<State, Event>
  readonly projection: Projection<State>
  readonly seal: Effect.Effect<void>
  readonly activate: Effect.Effect<void>
  readonly dispatch: (event: Schema.Codec.Encoded<Event>) => Effect.Effect<void>
  readonly close: Effect.Effect<void>
  readonly census: Effect.Effect<ViewStateOwnerCensus>
}

interface ViewStateAccessOwners {
  readonly permit: Semaphore.Semaphore
  readonly owners: Map<
    RuntimeIdentity,
    ViewStateOwner<ContextFreeCodec, ContextFreeCodec>
  >
  projectionAllocations: number
  projectionRetirements: number
}

const ownersByAccess = new WeakMap<RuntimeIdentity, ViewStateAccessOwners>()

const replayCloseExit = (exit: Exit.Exit<void>): Effect.Effect<void> =>
  Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.void

const combineCauses = (
  causes: ReadonlyArray<Cause.Cause<never>>,
): Cause.Cause<never> | undefined => {
  const [first, ...rest] = causes
  return first === undefined
    ? undefined
    : rest.reduce((combined, cause) => Cause.combine(combined, cause), first)
}

const replayOrderedCauses = (
  causes: ReadonlyArray<Cause.Cause<never>>,
): Effect.Effect<void> => {
  const combined = combineCauses(causes)
  return combined === undefined ? Effect.void : Effect.failCause(combined)
}

const makeViewStateProjection = <Type, Encoded>(
  id: string,
  schema: Schema.Codec<Type, Encoded> & {
    readonly "~type.optionality": "required"
    readonly "~encoded.optionality": "required"
  },
  initial: Encoded,
) => makeProjection({ id, schema, initial })

const FollowEnvelopeSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("initial"),
    state: Schema.Unknown,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("event"),
    event: Schema.Unknown,
  }),
])

const decodeFollowEnvelope = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
>(
  definition: ViewStateDefinition<State, Event>,
  input: unknown,
):
  | { readonly _tag: "initial"; readonly state: State["Type"] }
  | { readonly _tag: "event"; readonly event: Event["Type"] } => {
  const envelope = Schema.decodeUnknownSync(FollowEnvelopeSchema)(input, {
    onExcessProperty: "error",
  })
  return envelope._tag === "initial"
    ? {
        _tag: "initial",
        state: Schema.decodeUnknownSync(definition.state)(envelope.state, {
          onExcessProperty: "error",
        }),
      }
    : {
        _tag: "event",
        event: Schema.decodeUnknownSync(definition.event)(envelope.event, {
          onExcessProperty: "error",
        }),
      }
}

const selectRequiredContext = <Requires extends ServiceTags>(
  requires: Requires,
  source: Context.Context<never>,
): Context.Context<ViewStateRequiredServices<Requires>> => {
  const selected = new Map<string, unknown>()
  for (const service of requires) {
    const value = Context.getOption(source, service)
    if (Option.isNone(value)) {
      throw new Error(
        `Missing declared ViewState initial service ${service.key}.`,
      )
    }
    selected.set(service.key, value.value)
  }
  return Context.makeUnsafe(selected)
}

const makeOwner = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  Requires extends ServiceTags,
>(options: {
  readonly access: ApplicationActionAccess
  readonly instance: AdmittedSurfaceInstance
  readonly definition: ViewStateDefinition<State, Event, Requires>
  readonly registry: ViewStateAccessOwners
  readonly assertAcquisitionCurrent: Effect.Effect<void>
  readonly deferActionActivation: boolean
}): Effect.Effect<ViewStateOwner<State, Event>> =>
  Effect.gen(function* () {
    const inspection = Option.getOrThrow(
      inspectViewStateDefinition(options.definition),
    )
    const accessInspection = yield* inspectApplicationActionAccessFor(
      options.access,
      options.instance,
    )
    const admitted = Option.getOrThrow(
      inspectAdmittedSurfaceInstance(options.instance),
    )
    const sourceScope = yield* Scope.make("sequential")
    const projectionScope = yield* Scope.make("sequential")
    yield* options.assertAcquisitionCurrent
    return yield* Effect.gen(function* () {
      const decodeState = Schema.decodeUnknownSync(options.definition.state)
      const encodeState = Schema.encodeSync(options.definition.state)
      let followPull:
        | Effect.Effect<
            ReadonlyArray<ViewStateFollowEnvelope<State, Event>>,
            Cause.Done
          >
        | undefined
      let initial: State["Type"]
      const acquired = inspection.acquired
      if (acquired === undefined) {
        initial = inspection.initial
      } else if (acquired._tag === "acquire") {
        initial = yield* acquired.acquire.pipe(
          Effect.provide(
            selectRequiredContext(acquired.requires, accessInspection.context),
          ),
          Effect.map((encoded) =>
            decodeState(encoded, { onExcessProperty: "error" }),
          ),
        )
      } else {
        const stream = yield* acquired.follow.pipe(
          Effect.provide(
            selectRequiredContext(acquired.requires, accessInspection.context),
          ),
        )
        const pull = yield* Scope.provide(sourceScope)(
          stream.pipe(Stream.rechunk(1), Stream.toPull),
        )
        followPull = pull
        const first = yield* pull.pipe(
          Effect.catch((done) =>
            Cause.isDone(done)
              ? Effect.die(
                  new TypeError(
                    "ViewState follow source completed before its initial envelope.",
                  ),
                )
              : Effect.die(done),
          ),
        )
        if (first.length !== 1) {
          return yield* Effect.die(
            new TypeError(
              "ViewState follow source must yield one envelope per pull.",
            ),
          )
        }
        const envelope = decodeFollowEnvelope(options.definition, first[0])
        if (envelope._tag !== "initial") {
          return yield* Effect.die(
            new TypeError(
              "ViewState follow source must begin with one initial envelope.",
            ),
          )
        }
        initial = envelope.state
      }
      const encodedInitial = encodeState(initial, {
        onExcessProperty: "error",
      })
      const canonicalInitial = decodeState(encodedInitial, {
        onExcessProperty: "error",
      })
      yield* options.assertAcquisitionCurrent
      const prepareAction = Effect.gen(function* () {
        const runtime = yield* acquireApplicationActionRuntime(
          options.access,
          makeSurfaceActionRuntime({ instance: options.instance }),
        )
        const action = yield* runtime.bind(inspection.action)
        return { action, runtime }
      })
      const preparedAction = options.deferActionActivation
        ? undefined
        : yield* prepareAction
      const stateSchema: Schema.Codec<State["Type"], State["Encoded"]> & {
        readonly "~type.optionality": "required"
        readonly "~encoded.optionality": "required"
      } = options.definition.state
      return yield* Scope.provide(projectionScope)(
        Effect.gen(function* () {
          const binding = yield* Effect.acquireRelease(
            makeViewStateProjection(
              `view-state:${options.definition.id}`,
              stateSchema,
              encodeState(canonicalInitial, {
                onExcessProperty: "error",
              }),
            ).pipe(
              Effect.tap(
                Effect.sync(() => {
                  options.registry.projectionAllocations += 1
                }),
              ),
            ),
            (binding) =>
              binding.retire.pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    options.registry.projectionRetirements += 1
                  }),
                ),
              ),
          )
          const subscribers = new Set<symbol>()
          let phase: "open" | "closed" = "open"
          let publicationCount = 0
          let sourcePhase:
            | "absent"
            | "provisional"
            | "sealed"
            | "active"
            | "terminal"
            | "closed" = followPull === undefined ? "absent" : "provisional"
          let sourceWorkerActive = false
          let sourceFailureAtClose: Cause.Cause<never> | undefined
          let sourceRecipient: SurfaceDefectRecipient | undefined
          const bufferedSourceStates: Array<State["Encoded"]> = []
          let provisionalState = canonicalInitial
          const reducerPermit = Semaphore.makeUnsafe(1)
          const projection: Projection<State> = Object.freeze({
            id: binding.projection.id,
            schema: options.definition.state,
            getSnapshot: binding.projection.getSnapshot,
            subscribe: (listener: () => void) => {
              if (phase === "closed") return () => {}
              const receipt = Symbol("ViewStateSubscription")
              subscribers.add(receipt)
              const unsubscribe = binding.projection.subscribe(listener)
              let active = true
              return () => {
                if (!active) return
                active = false
                subscribers.delete(receipt)
                unsubscribe()
              }
            },
          })
          const readSnapshot = (): State["Type"] =>
            binding.projection.getSnapshot().value
          const reduceStrict = (
            current: State["Type"],
            event: Event["Type"],
          ): Readonly<{
            encoded: State["Encoded"]
            value: State["Type"]
          }> => {
            const next = inspection.reduce(current, event)
            const encoded = encodeState(next, { onExcessProperty: "error" })
            const value = shareEqualStructure(
              current,
              decodeState(encoded, { onExcessProperty: "error" }),
            )
            return Object.freeze({ encoded, value })
          }
          const publishReduced = (event: Event["Type"]): Effect.Effect<void> =>
            reducerPermit.withPermit(
              Effect.gen(function* () {
                if (phase === "closed") {
                  yield* Effect.die(
                    new TypeError(
                      "ViewState dispatch requires an open Surface owner.",
                    ),
                  )
                }
                const next = reduceStrict(readSnapshot(), event)
                yield* binding.publisher.publishDecoded(next.value)
                publicationCount += 1
                yield* Effect.void
              }),
            )
          const authority = {
            reduce: ({ event }: ViewStateReducerCommand) =>
              publishReduced(
                Schema.decodeUnknownSync(options.definition.event)(event, {
                  onExcessProperty: "error",
                }),
              ),
          }
          const actionContext = Context.make(
            ViewStateReducerAuthority,
            authority,
          )
          let actionDispatch:
            | ((event: Schema.Codec.Encoded<Event>) => Effect.Effect<void>)
            | undefined
          const activationPermit = Semaphore.makeUnsafe(1)
          const assertOwnerOpen = Effect.suspend(() =>
            phase === "closed"
              ? Effect.die(
                  new TypeError(
                    "ViewState activation requires an open Surface owner.",
                  ),
                )
              : Effect.void,
          )
          const sourceSealRequested = yield* Deferred.make<void>()
          const sourceSealResult = yield* Deferred.make<void>()
          const sourceActivationRequested = yield* Deferred.make<void>()
          const sourceActivationReady = yield* Deferred.make<void>()
          const pullNext =
            followPull === undefined
              ? undefined
              : followPull.pipe(
                  Effect.map((values) =>
                    Object.freeze({ _tag: "values", values }),
                  ),
                  Effect.catch((done) =>
                    Cause.isDone(done)
                      ? Effect.succeed(Object.freeze({ _tag: "completed" }))
                      : Effect.die(done),
                  ),
                )
          const failSourceBeforeCommit = (
            cause: Cause.Cause<never>,
          ): Effect.Effect<void> =>
            Effect.sync(() => {
              sourcePhase = "terminal"
            }).pipe(
              Effect.andThen(
                Deferred.done(sourceSealResult, Exit.failCause(cause)),
              ),
              Effect.asVoid,
            )
          const prepareSourceValues = (
            values: ReadonlyArray<ViewStateFollowEnvelope<State, Event>>,
          ): Effect.Effect<void> =>
            Effect.gen(function* () {
              if (values.length !== 1) {
                yield* Effect.die(
                  new TypeError(
                    "ViewState follow source must yield one envelope per pull.",
                  ),
                )
              }
              const envelope = decodeFollowEnvelope(
                options.definition,
                values[0],
              )
              const event =
                envelope._tag === "event"
                  ? envelope.event
                  : yield* Effect.die(
                      new TypeError(
                        "ViewState follow source may emit its initial envelope only once.",
                      ),
                    )
              const next = reduceStrict(provisionalState, event)
              provisionalState = next.value
              bufferedSourceStates.push(next.encoded)
              yield* Effect.void
            })
          const containLiveSourceCause = (
            cause: Cause.Cause<never>,
          ): Effect.Effect<void> =>
            Effect.gen(function* () {
              sourcePhase = "terminal"
              const recipient = sourceRecipient
              if (recipient === undefined) {
                sourceFailureAtClose = cause
                return
              }
              const offerExit = yield* Effect.exit(recipient.offer(cause))
              if (Exit.isFailure(offerExit)) {
                sourceFailureAtClose = Cause.combine(cause, offerExit.cause)
              }
            })
          const sourceWorkerEffect =
            pullNext === undefined
              ? undefined
              : Effect.gen(function* () {
                  sourceWorkerActive = true
                  let sealed = false
                  while (!sealed) {
                    if (bufferedSourceStates.length >= 64) {
                      yield* Deferred.await(sourceSealRequested)
                      sealed = true
                      continue
                    }
                    const next = yield* Effect.raceFirst(
                      Effect.exit(pullNext).pipe(
                        Effect.map((exit) =>
                          Object.freeze({ _tag: "source", exit }),
                        ),
                      ),
                      Deferred.await(sourceSealRequested).pipe(
                        Effect.as(Object.freeze({ _tag: "seal" })),
                      ),
                    )
                    if (next._tag === "seal") {
                      sealed = true
                      continue
                    }
                    if (Exit.isFailure(next.exit)) {
                      yield* failSourceBeforeCommit(next.exit.cause)
                      return
                    }
                    if (next.exit.value._tag === "completed") {
                      yield* failSourceBeforeCommit(
                        Cause.die(
                          new TypeError(
                            "ViewState follow source completed unexpectedly.",
                          ),
                        ),
                      )
                      return
                    }
                    const preparationExit = yield* Effect.exit(
                      options.assertAcquisitionCurrent.pipe(
                        Effect.andThen(
                          prepareSourceValues(next.exit.value.values),
                        ),
                        Effect.andThen(options.assertAcquisitionCurrent),
                      ),
                    )
                    if (Exit.isFailure(preparationExit)) {
                      yield* failSourceBeforeCommit(preparationExit.cause)
                      return
                    }
                  }
                  const sealExit = yield* Effect.exit(
                    options.assertAcquisitionCurrent,
                  )
                  if (Exit.isFailure(sealExit)) {
                    yield* failSourceBeforeCommit(sealExit.cause)
                    return
                  }
                  sourcePhase = "sealed"
                  yield* Deferred.succeed(sourceSealResult, undefined)
                  yield* Deferred.await(sourceActivationRequested)
                  const activationExit = yield* Effect.exit(
                    reducerPermit.withPermit(
                      Effect.gen(function* () {
                        yield* accessInspection.assertCurrent
                        for (const encoded of bufferedSourceStates) {
                          yield* accessInspection.assertCurrent
                          yield* binding.publisher.publish(encoded)
                          publicationCount += 1
                        }
                        bufferedSourceStates.length = 0
                        yield* accessInspection.assertCurrent
                        sourcePhase = "active"
                      }),
                    ),
                  )
                  yield* Deferred.done(sourceActivationReady, activationExit)
                  if (Exit.isFailure(activationExit)) return
                  for (;;) {
                    const liveExit = yield* Effect.exit(pullNext)
                    if (Exit.isFailure(liveExit)) {
                      if (Cause.hasInterruptsOnly(liveExit.cause)) {
                        yield* Effect.failCause(liveExit.cause)
                        return
                      }
                      yield* containLiveSourceCause(liveExit.cause)
                      return
                    }
                    if (liveExit.value._tag === "completed") {
                      yield* containLiveSourceCause(
                        Cause.die(
                          new TypeError(
                            "ViewState follow source completed unexpectedly.",
                          ),
                        ),
                      )
                      return
                    }
                    const publicationExit = yield* Effect.exit(
                      Effect.forEach(
                        liveExit.value.values,
                        (value) => {
                          const envelope = decodeFollowEnvelope(
                            options.definition,
                            value,
                          )
                          return envelope._tag === "initial"
                            ? Effect.die(
                                new TypeError(
                                  "ViewState follow source may emit its initial envelope only once.",
                                ),
                              )
                            : accessInspection.assertCurrent.pipe(
                                Effect.andThen(publishReduced(envelope.event)),
                              )
                        },
                        { discard: true },
                      ),
                    )
                    if (Exit.isFailure(publicationExit)) {
                      if (Cause.hasInterruptsOnly(publicationExit.cause)) {
                        yield* Effect.failCause(publicationExit.cause)
                        return
                      }
                      yield* containLiveSourceCause(publicationExit.cause)
                      return
                    }
                  }
                }).pipe(
                  Effect.onExit((exit) =>
                    Effect.gen(function* () {
                      sourceWorkerActive = false
                      if (!Deferred.isDoneUnsafe(sourceSealResult)) {
                        yield* Deferred.done(sourceSealResult, exit)
                      }
                      if (!Deferred.isDoneUnsafe(sourceActivationReady)) {
                        yield* Deferred.done(sourceActivationReady, exit)
                      }
                    }),
                  ),
                )
          const sourceWorker =
            sourceWorkerEffect === undefined
              ? undefined
              : yield* Scope.provide(sourceScope)(
                  Effect.forkScoped(sourceWorkerEffect),
                )
          const seal: Effect.Effect<void> =
            sourceWorker === undefined
              ? options.assertAcquisitionCurrent
              : Deferred.succeed(sourceSealRequested, undefined).pipe(
                  Effect.andThen(Deferred.await(sourceSealResult)),
                  Effect.andThen(options.assertAcquisitionCurrent),
                )
          const activate = activationPermit.withPermit(
            Effect.suspend(() => {
              if (phase === "closed") return assertOwnerOpen
              if (actionDispatch !== undefined) return Effect.void
              return Effect.gen(function* () {
                yield* accessInspection.assertCurrent
                yield* assertOwnerOpen
                const prepared = preparedAction ?? (yield* prepareAction)
                const { action, runtime } = prepared
                yield* assertOwnerOpen
                if (sourceWorker !== undefined) {
                  sourceRecipient = yield* admitted.registry.defectRecipientFor(
                    admitted.owner,
                  )
                  yield* Deferred.succeed(sourceActivationRequested, undefined)
                  yield* Deferred.await(sourceActivationReady)
                  yield* assertOwnerOpen
                }
                yield* Scope.provide(projectionScope)(
                  Effect.acquireRelease(
                    runtime.viewStateTransitions.register({
                      definition: options.definition,
                      snapshot: Effect.suspend(() => {
                        if (phase === "closed") {
                          return Effect.die(
                            new TypeError(
                              "ViewState read requires an open Surface owner.",
                            ),
                          )
                        }
                        return accessInspection.assertCurrent.pipe(
                          Effect.andThen(
                            Effect.sync(() => {
                              if (phase === "closed") {
                                throw new TypeError(
                                  "ViewState read requires an open Surface owner.",
                                )
                              }
                              return readSnapshot()
                            }),
                          ),
                        )
                      }),
                      dispatch: (event) =>
                        Effect.suspend(() => {
                          if (phase === "closed") {
                            return Effect.die(
                              new TypeError(
                                "ViewState transition requires an open Surface owner.",
                              ),
                            )
                          }
                          return accessInspection.assertCurrent.pipe(
                            Effect.andThen(
                              Effect.suspend(() =>
                                action.dispatchDelegated(event),
                              ).pipe(Effect.provide(actionContext)),
                            ),
                            Effect.asVoid,
                          )
                        }),
                    }),
                    (registration) => registration.close,
                  ),
                )
                actionDispatch = (event) =>
                  action
                    .dispatch(event)
                    .pipe(Effect.provide(actionContext), Effect.asVoid)
              })
            }),
          )
          const closeClaim = yield* Ref.make(false)
          const closeGate = yield* Deferred.make<void>()
          const close: Effect.Effect<void> = Effect.uninterruptible(
            Effect.gen(function* () {
              const winner = yield* Ref.modify(
                closeClaim,
                (claimed) => [!claimed, true] as const,
              )
              if (!winner) return yield* Deferred.await(closeGate)
              phase = "closed"
              if (sourcePhase !== "absent") sourcePhase = "closed"
              subscribers.clear()
              const sourceWorkerExit =
                sourceWorker === undefined
                  ? Exit.void
                  : yield* Fiber.interrupt(sourceWorker).pipe(
                      Effect.andThen(Fiber.await(sourceWorker)),
                    )
              bufferedSourceStates.length = 0
              const exit = yield* Effect.exit(
                activationPermit.withPermit(
                  Effect.gen(function* () {
                    const sourceScopeExit = yield* Effect.exit(
                      Scope.close(sourceScope, Exit.void),
                    )
                    const projectionScopeExit = yield* Effect.exit(
                      Scope.close(projectionScope, Exit.void),
                    )
                    const causes = [
                      ...(sourceFailureAtClose === undefined
                        ? []
                        : [sourceFailureAtClose]),
                      ...(Exit.isFailure(sourceWorkerExit) &&
                      !Cause.hasInterruptsOnly(sourceWorkerExit.cause)
                        ? [sourceWorkerExit.cause]
                        : []),
                      ...(Exit.isFailure(sourceScopeExit)
                        ? [sourceScopeExit.cause]
                        : []),
                      ...(Exit.isFailure(projectionScopeExit)
                        ? [projectionScopeExit.cause]
                        : []),
                    ]
                    sourceFailureAtClose = undefined
                    yield* replayOrderedCauses(causes)
                  }),
                ),
              )
              yield* Deferred.done(closeGate, exit)
              return yield* replayCloseExit(exit)
            }),
          )
          return Object.freeze({
            definition: options.definition,
            projection,
            seal,
            activate,
            dispatch: (event: Schema.Codec.Encoded<Event>) =>
              Effect.suspend(() => {
                if (phase === "closed") {
                  return Effect.die(
                    new TypeError(
                      "ViewState dispatch requires an open Surface owner.",
                    ),
                  )
                }
                return activate.pipe(
                  Effect.andThen(accessInspection.assertCurrent),
                  Effect.andThen(
                    Effect.suspend(() => {
                      const dispatch = actionDispatch
                      return dispatch === undefined
                        ? Effect.die(
                            "ViewState Action binding was not activated.",
                          )
                        : dispatch(event)
                    }),
                  ),
                  Effect.asVoid,
                )
              }),
            close,
            census: Effect.sync(() => ({
              phase,
              publicationCount,
              subscriberCount: subscribers.size,
              sourcePhase,
              bufferedSourceEvents: bufferedSourceStates.length,
              sourceWorkerActive,
            })),
          })
        }),
      )
    }).pipe(
      Effect.onExit((exit) =>
        Exit.isFailure(exit)
          ? Effect.exit(Scope.close(sourceScope, exit)).pipe(
              Effect.flatMap((sourceExit) =>
                Effect.exit(Scope.close(projectionScope, exit)).pipe(
                  Effect.flatMap((projectionExit) =>
                    replayOrderedCauses([
                      ...(Exit.isFailure(sourceExit) ? [sourceExit.cause] : []),
                      ...(Exit.isFailure(projectionExit)
                        ? [projectionExit.cause]
                        : []),
                    ]),
                  ),
                ),
              ),
            )
          : Effect.void,
      ),
    )
  })

export const acquireViewStateOwner = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
>(options: {
  readonly access: ApplicationActionAccess
  readonly instance: AdmittedSurfaceInstance
  readonly definition: ViewStateDefinition<State, Event>
}): Effect.Effect<ViewStateOwner<State, Event>> =>
  inspectApplicationActionAccessFor(options.access, options.instance).pipe(
    Effect.flatMap((inspection) => {
      if (Option.isNone(inspectViewStateDefinition(options.definition))) {
        return Effect.die(
          "ViewState ownership requires one genuine nominal static definition.",
        )
      }
      let accessOwners = ownersByAccess.get(options.access)
      if (accessOwners === undefined) {
        accessOwners = {
          permit: Semaphore.makeUnsafe(1),
          owners: new Map(),
          projectionAllocations: 0,
          projectionRetirements: 0,
        }
        ownersByAccess.set(options.access, accessOwners)
      }
      const currentOwners = accessOwners
      return currentOwners.permit.withPermit(
        inspection.assertCurrent.pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const existing = currentOwners.owners.get(options.definition)
              if (existing !== undefined) {
                // SAFETY: The registry key is the exact nominal generic ViewState definition supplied to this lookup.
                // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- This WeakMap entry is keyed by the exact nominal generic ViewState definition supplied to this lookup.
                const owner = existing as ViewStateOwner<State, Event>
                return owner.activate.pipe(Effect.as(owner))
              }
              const definitionInspection = Option.getOrThrow(
                inspectViewStateDefinition(options.definition),
              )
              if (definitionInspection.acquired !== undefined) {
                return Effect.die(
                  "Acquired ViewState ownership requires pre-acquisition from the exact Surface roster.",
                )
              }
              return inspection
                .runBinding<ViewStateOwner<State, Event>, never, never>(
                  Effect.acquireRelease(
                    makeOwner({
                      ...options,
                      registry: currentOwners,
                      assertAcquisitionCurrent: inspection.assertCurrent,
                      deferActionActivation: false,
                    }),
                    (owner) =>
                      owner.close.pipe(
                        Effect.ensuring(
                          Effect.sync(() => {
                            currentOwners.owners.delete(options.definition)
                          }),
                        ),
                      ),
                  ),
                )
                .pipe(
                  Effect.tap((owner) => owner.activate),
                  Effect.tap((owner) =>
                    Effect.sync(() => {
                      currentOwners.owners.set(
                        options.definition,
                        // SAFETY: Erasure occurs only after storing under the exact nominal definition identity that recovers these schema parameters.
                        // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The registry erases only schema generics while retaining exact nominal definition identity as the key.
                        owner as ViewStateOwner<
                          ContextFreeCodec,
                          ContextFreeCodec
                        >,
                      )
                    }),
                  ),
                )
            }),
          ),
        ),
      )
    }),
  )

export const acquireProvisionalViewStateOwners = (options: {
  readonly access: ApplicationActionAccess
  readonly instance: AdmittedSurfaceInstance
  readonly definitions: ReadonlyArray<SurfaceViewStateDefinition>
}): Effect.Effect<void> =>
  inspectApplicationActionAccessFor(options.access, options.instance).pipe(
    Effect.flatMap(() => {
      const admitted = Option.getOrThrow(
        inspectAdmittedSurfaceInstance(options.instance),
      )
      const assertProvisional = admitted.owner.runProvisionalBinding<
        void,
        never,
        never
      >(Effect.void)
      let accessOwners = ownersByAccess.get(options.access)
      if (accessOwners === undefined) {
        accessOwners = {
          permit: Semaphore.makeUnsafe(1),
          owners: new Map(),
          projectionAllocations: 0,
          projectionRetirements: 0,
        }
        ownersByAccess.set(options.access, accessOwners)
      }
      const currentOwners = accessOwners
      return Effect.forEach(
        options.definitions,
        (definition) =>
          currentOwners.permit.withPermit(
            assertProvisional.pipe(
              Effect.andThen(
                Effect.suspend(() => {
                  const definitionInspection = Option.getOrUndefined(
                    inspectViewStateDefinition(definition),
                  )
                  if (
                    definitionInspection === undefined ||
                    definitionInspection.acquired === undefined
                  ) {
                    return Effect.die(
                      "Provisional ViewState acquisition requires a genuine rostered acquired definition.",
                    )
                  }
                  if (currentOwners.owners.has(definition)) {
                    return Effect.die(
                      "Provisional ViewState acquisition requires one fresh owner per roster entry.",
                    )
                  }
                  return admitted.owner.runProvisionalBinding<
                    void,
                    never,
                    never
                  >(
                    Effect.acquireRelease(
                      makeOwner({
                        access: options.access,
                        instance: options.instance,
                        definition,
                        registry: currentOwners,
                        assertAcquisitionCurrent: assertProvisional,
                        deferActionActivation: true,
                      }),
                      (owner) =>
                        owner.close.pipe(
                          Effect.ensuring(
                            Effect.sync(() => {
                              currentOwners.owners.delete(definition)
                            }),
                          ),
                        ),
                    ).pipe(
                      Effect.tap((owner) =>
                        Effect.sync(() => {
                          currentOwners.owners.set(definition, owner)
                        }),
                      ),
                      Effect.asVoid,
                    ),
                  )
                }),
              ),
            ),
          ),
        { discard: true },
      ).pipe(Effect.andThen(assertProvisional))
    }),
  )

export const acquireCurrentViewStateOwners = (options: {
  readonly access: ApplicationActionAccess
  readonly instance: AdmittedSurfaceInstance
  readonly definitions: ReadonlyArray<SurfaceViewStateDefinition>
}): Effect.Effect<void> =>
  inspectApplicationActionAccessFor(options.access, options.instance).pipe(
    Effect.flatMap((accessInspection) => {
      let accessOwners = ownersByAccess.get(options.access)
      if (accessOwners === undefined) {
        accessOwners = {
          permit: Semaphore.makeUnsafe(1),
          owners: new Map(),
          projectionAllocations: 0,
          projectionRetirements: 0,
        }
        ownersByAccess.set(options.access, accessOwners)
      }
      const currentOwners = accessOwners
      return Effect.forEach(
        options.definitions,
        (definition) =>
          currentOwners.permit.withPermit(
            accessInspection.assertCurrent.pipe(
              Effect.andThen(
                Effect.suspend(() => {
                  const definitionInspection = Option.getOrUndefined(
                    inspectViewStateDefinition(definition),
                  )
                  if (
                    definitionInspection === undefined ||
                    definitionInspection.acquired === undefined
                  ) {
                    return Effect.die(
                      "Current ViewState roster acquisition requires a genuine acquired definition.",
                    )
                  }
                  if (currentOwners.owners.has(definition)) {
                    return Effect.die(
                      "Current ViewState roster acquisition requires one fresh owner per entry.",
                    )
                  }
                  return accessInspection.runBinding<void, never, never>(
                    Effect.acquireRelease(
                      makeOwner({
                        access: options.access,
                        instance: options.instance,
                        definition,
                        registry: currentOwners,
                        assertAcquisitionCurrent:
                          accessInspection.assertCurrent,
                        deferActionActivation: false,
                      }),
                      (owner) =>
                        owner.close.pipe(
                          Effect.ensuring(
                            Effect.sync(() => {
                              currentOwners.owners.delete(definition)
                            }),
                          ),
                        ),
                    ).pipe(
                      Effect.tap((owner) => owner.seal),
                      Effect.tap((owner) => owner.activate),
                      Effect.tap((owner) =>
                        Effect.sync(() => {
                          currentOwners.owners.set(definition, owner)
                        }),
                      ),
                      Effect.asVoid,
                    ),
                  )
                }),
              ),
            ),
          ),
        { discard: true },
      ).pipe(Effect.andThen(accessInspection.assertCurrent))
    }),
  )

export const sealProvisionalViewStateOwners = (options: {
  readonly access: ApplicationActionAccess
  readonly instance: AdmittedSurfaceInstance
  readonly definitions: ReadonlyArray<SurfaceViewStateDefinition>
}): Effect.Effect<void> =>
  inspectApplicationActionAccessFor(options.access, options.instance).pipe(
    Effect.flatMap(() => {
      const admitted = Option.getOrThrow(
        inspectAdmittedSurfaceInstance(options.instance),
      )
      const assertProvisional = admitted.owner.runProvisionalBinding<
        void,
        never,
        never
      >(Effect.void)
      if (options.definitions.length === 0) return assertProvisional
      const currentOwners = ownersByAccess.get(options.access)
      if (currentOwners === undefined) {
        return Effect.die(
          "ViewState source sealing requires pre-acquired occurrence owners.",
        )
      }
      return currentOwners.permit.withPermit(
        assertProvisional.pipe(
          Effect.andThen(
            Effect.forEach(
              options.definitions,
              (definition) =>
                Effect.suspend(() => {
                  const owner = currentOwners.owners.get(definition)
                  return owner === undefined
                    ? Effect.die(
                        "ViewState source sealing requires every exact pre-acquired owner.",
                      )
                    : owner.seal
                }),
              { discard: true },
            ),
          ),
          Effect.andThen(assertProvisional),
        ),
      )
    }),
  )

export const activateCurrentViewStateOwners = (options: {
  readonly access: ApplicationActionAccess
  readonly instance: AdmittedSurfaceInstance
  readonly definitions: ReadonlyArray<SurfaceViewStateDefinition>
}): Effect.Effect<void> =>
  inspectApplicationActionAccessFor(options.access, options.instance).pipe(
    Effect.flatMap((accessInspection) => {
      if (options.definitions.length === 0) {
        return accessInspection.assertCurrent
      }
      const currentOwners = ownersByAccess.get(options.access)
      if (currentOwners === undefined) {
        return Effect.die(
          "ViewState roster activation requires pre-acquired occurrence owners.",
        )
      }
      return currentOwners.permit.withPermit(
        accessInspection.assertCurrent.pipe(
          Effect.andThen(
            Effect.forEach(
              options.definitions,
              (definition) =>
                Effect.suspend(() => {
                  const owner = currentOwners.owners.get(definition)
                  return owner === undefined
                    ? Effect.die(
                        "ViewState roster activation requires every exact pre-acquired owner.",
                      )
                    : owner.activate
                }),
              { discard: true },
            ),
          ),
          Effect.andThen(accessInspection.assertCurrent),
        ),
      )
    }),
  )

export const inspectViewStateOwner = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
>(
  access: RuntimeIdentity,
  definition: ViewStateDefinition<State, Event>,
): Option.Option<ViewStateOwner<State, Event>> => {
  const owner = ownersByAccess.get(access)?.owners.get(definition)
  return owner === undefined
    ? Option.none()
    : Option.some(
        // SAFETY: The owner was stored under the exact nominal generic definition supplied to this lookup.
        // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The owner registry is keyed by the exact nominal generic definition supplied to this lookup.
        owner as ViewStateOwner<State, Event>,
      )
}

export const inspectViewStateOwnerRegistryCensus = (
  access: RuntimeIdentity,
): Effect.Effect<
  Readonly<{
    ownerCount: number
    projectionAllocations: number
    projectionRetirements: number
  }>
> =>
  Effect.sync(() => {
    const registry = ownersByAccess.get(access)
    return {
      ownerCount: registry?.owners.size ?? 0,
      projectionAllocations: registry?.projectionAllocations ?? 0,
      projectionRetirements: registry?.projectionRetirements ?? 0,
    }
  })
