import {
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
  Scope,
} from "effect"

import {
  type ConstellationDiagnosticCorrelation,
  type ConstellationHost,
  type ConstellationPartitionProducer,
  type SurfaceAdmissionRejected,
  type SurfaceRouteAdmission,
  SurfaceAdmissionRejectedSchema,
  SurfaceRouteAdmissionSchema,
} from "#contracts/application"
import {
  type DiagnosticLocalId,
  DiagnosticLocalIdSchema,
} from "#contracts/diagnostics"
import type { PartitionIdentity } from "#contracts/partition"
import { PartitionIdentitySchema } from "#contracts/partition"
import type { ProductReadFamilyCatalog } from "#contracts/product-read-family"
import type {
  AdmittedSurfaceInstance,
  SurfaceCatalog,
} from "#contracts/surface-admission"
import type { SurfaceDefinition } from "#contracts/surface"
import {
  type ApplicationActionAccess,
  issueApplicationCommandDispatcher,
  issueApplicationActionAccess,
  retireApplicationCommandDispatcher,
} from "#internal/application-action-access"
import {
  issueApplicationPhysicalDefectRecipient,
  makeApplicationPhysicalDefectRecipient,
  retireApplicationPhysicalDefectRecipient,
} from "#internal/application-physical-defect-recipient"
import {
  type ApplicationProductReadFamilyAccess,
  issueApplicationProductReadFamilyAccess,
  registerApplicationProductReadFamilyAccessInspector,
} from "#internal/application-product-read-family-access"
import { makeDiagnosticRuntime } from "#internal/diagnostic-runtime"
import {
  type ApplicationHostBindingPort,
  makeConstellationHostImplementation,
} from "#internal/application-host-access"
import {
  type ApplicationRuntimeInspection,
  type ApplicationResourceAcquire,
  inspectApplicationDiagnosticObservationPort,
  inspectCurrentApplicationResourceCensusReceipt,
  inspectCurrentApplicationResourceAccess,
  inspectCurrentApplicationSurface,
  issueApplicationResourceAccess,
  makeConstellationApplication,
  withCurrentApplicationSurface,
} from "#internal/application-resource-access"
import type { PartitionSurfaceRegistry } from "#internal/partition-surface-registry"
import type { ResourceRuntimeCensus } from "#internal/resource-owner-registry"
import {
  makeEnvironmentClosedResourceAcquire,
  makeHostPartitionResourceRuntime,
} from "#internal/resource-runtime"
import { makeApplicationPartitionLifetime } from "#internal/scope-runtime"
import {
  inspectAdmittedSurfaceInstance,
  makeSurfaceAdmission,
  type AdmittedSurfaceInstanceInspection,
  type SurfaceAdmission,
  type SurfaceAdmissionReservation,
} from "#internal/surface-admission"
import { inspectSurfaceCatalog } from "#internal/surface-catalog"
import {
  makePartitionReadGraph,
  type PartitionReadGraph,
  type PartitionReadGraphCensus,
} from "#internal/partition-read-graph"
import { inspectProductReadFamilyCatalog } from "#internal/product-read-family-definition"

interface ApplicationGeneration {
  readonly identity: PartitionIdentity
  readonly readGraph: Option.Option<PartitionReadGraph>
  readonly actionAccessFor: (
    instance: AdmittedSurfaceInstance,
    assertCurrent: Effect.Effect<void>,
  ) => Effect.Effect<ApplicationActionAccess>
  readonly productReadFamilyAccessFor: (
    instance: AdmittedSurfaceInstance,
    assertCurrent: Effect.Effect<void>,
  ) => ApplicationProductReadFamilyAccess
  readonly resourceAcquireFor: (
    instance: AdmittedSurfaceInstance,
  ) => ApplicationResourceAcquire
  readonly resourceCensus: Effect.Effect<ResourceRuntimeCensus>
  readonly registry: PartitionSurfaceRegistry
  readonly admission: SurfaceAdmission
}

interface ApplicationProductReadGraphCensusReceipt {
  readonly census: Effect.Effect<PartitionReadGraphCensus>
}

interface ApplicationProductReadFamilyInspection {
  readonly accessFor: (
    instance: AdmittedSurfaceInstance,
  ) => Effect.Effect<Option.Option<ApplicationProductReadFamilyAccess>>
  readonly census: Effect.Effect<
    Option.Option<ApplicationProductReadGraphCensusReceipt>
  >
}

const applicationProductReadFamilyInspections = new WeakMap<
  object,
  ApplicationProductReadFamilyInspection
>()

export {
  inspectApplicationDiagnosticObservationPort,
  inspectCurrentApplicationResourceCensusReceipt,
  inspectCurrentApplicationResourceAccess,
  inspectCurrentApplicationSurface,
}

const rejection = (
  reason: SurfaceAdmissionRejected["reason"],
): SurfaceAdmissionRejected =>
  Schema.decodeUnknownSync(SurfaceAdmissionRejectedSchema)(
    { _tag: "SurfaceAdmissionRejected", reason, redacted: true },
    { onExcessProperty: "error" },
  )

const failAdmission = (
  reason: SurfaceAdmissionRejected["reason"],
): Effect.Effect<never, SurfaceAdmissionRejected> =>
  Effect.fail(rejection(reason))

const samePartitionIdentity = (
  left: PartitionIdentity,
  right: PartitionIdentity,
): boolean =>
  left.version === right.version &&
  left.namespace === right.namespace &&
  left.encodedKey === right.encodedKey

const sameSurfaceIdentity = (
  definition: SurfaceDefinition,
  input: SurfaceRouteAdmission["input"],
  renderer: AdmittedSurfaceInstanceInspection["registration"],
  inspected: AdmittedSurfaceInstanceInspection,
): boolean =>
  inspected.definition === definition &&
  inspected.registration === renderer &&
  Schema.toEquivalence(definition.input)(inspected.input, input)

const isCloseableScope = (scope: Scope.Scope): scope is Scope.Closeable =>
  Predicate.hasProperty(scope, "~effect/Scope/Closeable")

export const makeApplicationRuntime = <
  Services,
  PartitionError,
  Requirements,
>(options: {
  readonly catalog: SurfaceCatalog
  readonly readFamilies: ProductReadFamilyCatalog
  readonly partitionProducer: ConstellationPartitionProducer<
    Services,
    PartitionError,
    Requirements
  >
}): Effect.Effect<
  ConstellationHost<PartitionError, Requirements>,
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    if (Option.isNone(inspectSurfaceCatalog(options.catalog))) {
      return yield* Effect.die(
        "Constellation Host requires a genuine Surface catalog.",
      )
    }
    if (Option.isNone(inspectProductReadFamilyCatalog(options.readFamilies))) {
      return yield* Effect.die(
        "Constellation Host requires a genuine product read-family catalog.",
      )
    }
    const applicationScope = yield* Scope.Scope
    const physicalDefects = yield* makeApplicationPhysicalDefectRecipient()
    const diagnosticSequence = yield* Ref.make(0)
    const diagnostics = yield* makeDiagnosticRuntime({
      next: Ref.modify(diagnosticSequence, (current) => {
        const next = current + 1
        const localId: DiagnosticLocalId = Schema.decodeUnknownSync(
          DiagnosticLocalIdSchema,
        )(`dh_host_${next}`, { onExcessProperty: "error" })
        return [localId, next]
      }),
    })
    const currentGeneration = yield* Ref.make(
      Option.none<ApplicationGeneration>(),
    )
    const issuedSurfaces = new WeakMap<
      object,
      AdmittedSurfaceInstanceInspection
    >()
    const open = yield* Ref.make(true)

    const lifetime = yield* makeApplicationPartitionLifetime({
      diagnostics,
      acquirePartition: (identity) =>
        Scope.provide(applicationScope)(
          options.partitionProducer(identity),
        ).pipe(
          Effect.map((partition) => ({
            prepare: Effect.gen(function* () {
              const memoMap = yield* Layer.makeMemoMap
              const partitionScope = yield* Scope.Scope
              return yield* Layer.buildWithMemoMap(
                partition.layer,
                memoMap,
                partitionScope,
              )
            }),
            build: ({
              prepared: context,
              surfaces,
            }: {
              readonly prepared: Context.Context<Services>
              readonly surfaces: PartitionSurfaceRegistry
            }) =>
              Effect.gen(function* () {
                const actionAccesses = new WeakMap<
                  object,
                  ApplicationActionAccess
                >()
                const productReadFamilyAccesses = new WeakMap<
                  object,
                  ApplicationProductReadFamilyAccess
                >()
                const readGraph = yield* makePartitionReadGraph({
                  identity,
                  catalog: options.readFamilies,
                })
                const resourceRuntime = yield* makeHostPartitionResourceRuntime(
                  {
                    registry: surfaces,
                    readGraph: Option.getOrUndefined(readGraph)?.resourcePort,
                  },
                )
                const generation: ApplicationGeneration = {
                  identity,
                  readGraph,
                  actionAccessFor: (instance, assertCurrent) =>
                    Effect.sync(() => {
                      const existing = actionAccesses.get(instance)
                      if (existing !== undefined) return existing
                      const access = issueApplicationActionAccess({
                        instance,
                        assertCurrent,
                        context,
                        actionDefinitionIds: new Set(
                          Option.getOrThrow(
                            inspectAdmittedSurfaceInstance(instance),
                          ).definition.actions.map((action) => action.id),
                        ),
                      })
                      actionAccesses.set(instance, access)
                      return access
                    }),
                  productReadFamilyAccessFor: (instance, assertCurrent) => {
                    const existing = productReadFamilyAccesses.get(instance)
                    if (existing !== undefined) return existing
                    const access = issueApplicationProductReadFamilyAccess({
                      assertCurrent,
                      readGraph,
                    })
                    productReadFamilyAccesses.set(instance, access)
                    return access
                  },
                  resourceAcquireFor: (instance) =>
                    makeEnvironmentClosedResourceAcquire({
                      context,
                      instance,
                      runtime: resourceRuntime,
                    }),
                  resourceCensus: resourceRuntime.inspect,
                  registry: surfaces,
                  admission: makeSurfaceAdmission({
                    catalog: options.catalog,
                    registry: surfaces,
                  }),
                }
                return {
                  invalidateOwnerState: Ref.update(
                    currentGeneration,
                    (current) =>
                      Option.isSome(current) && current.value === generation
                        ? Option.none()
                        : current,
                  ),
                  publishReady: Ref.set(
                    currentGeneration,
                    Option.some(generation),
                  ),
                }
              }),
            retireOwnerState: partition.retire,
          })),
        ),
    })

    const inspection: ApplicationRuntimeInspection = {
      open,
      diagnosticObservation: Object.freeze({
        acquireConsumer: diagnostics.acquireConsumer,
        health: diagnostics.health,
      }),
      currentGeneration: Ref.get(currentGeneration).pipe(
        Effect.map(
          Option.map(
            ({
              identity,
              registry,
              admission,
              actionAccessFor,
              resourceAcquireFor,
              resourceCensus,
            }) => ({
              identity,
              registry,
              admission,
              actionAccessFor,
              resourceAcquireFor,
              resourceCensus,
            }),
          ),
        ),
      ),
      issuedSurfaces,
      withCurrentPartition: lifetime.withCurrentPartition,
    }
    const application = makeConstellationApplication(inspection)
    applicationProductReadFamilyInspections.set(application, {
      accessFor: (instance) =>
        withCurrentApplicationSurface(application, instance, () =>
          Effect.gen(function* () {
            const generation = yield* Ref.get(currentGeneration)
            if (Option.isNone(generation)) {
              return yield* Effect.die(
                "Product read-family access requires a current partition generation.",
              )
            }
            return generation.value.productReadFamilyAccessFor(
              instance,
              withCurrentApplicationSurface(
                application,
                instance,
                () => Effect.void,
              ).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () =>
                      Effect.die(
                        "Product read-family access requires the current application-issued Surface.",
                      ),
                    onSome: Effect.succeed,
                  }),
                ),
              ),
            )
          }),
        ),
      census: Effect.gen(function* () {
        if (!(yield* Ref.get(open))) return Option.none()
        const generation = yield* Ref.get(currentGeneration)
        if (Option.isNone(generation)) return Option.none()
        const result = yield* lifetime.withCurrentPartition(
          generation.value.identity,
          () =>
            Ref.get(currentGeneration).pipe(
              Effect.map((current) =>
                Option.isSome(current) &&
                current.value === generation.value &&
                Option.isSome(current.value.readGraph)
                  ? Option.some(
                      Object.freeze({
                        census: current.value.readGraph.value.inspect,
                      }),
                    )
                  : Option.none<ApplicationProductReadGraphCensusReceipt>(),
              ),
            ),
        )
        return result._tag === "current" ? result.value : Option.none()
      }),
    })
    registerApplicationProductReadFamilyAccessInspector(
      application,
      (instance) =>
        applicationProductReadFamilyInspections
          .get(application)
          ?.accessFor(instance) ?? Effect.succeed(Option.none()),
    )
    issueApplicationPhysicalDefectRecipient(application, physicalDefects)
    issueApplicationCommandDispatcher(application, (commandId) =>
      Ref.get(currentGeneration).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (generation) =>
              generation.registry.commandRegistrations.dispatchSelected(
                commandId,
              ),
          }),
        ),
      ),
    )
    yield* Scope.addFinalizer(applicationScope, Ref.set(open, false))
    yield* Scope.addFinalizer(
      applicationScope,
      physicalDefects.close.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            retireApplicationCommandDispatcher(application)
            retireApplicationPhysicalDefectRecipient(
              application,
              physicalDefects,
            )
          }),
        ),
      ),
    )

    const diagnosticCorrelation: ConstellationDiagnosticCorrelation =
      Object.freeze({
        application: Effect.gen(function* () {
          if (!(yield* Ref.get(open))) return Option.none()
          return (yield* diagnostics.isIssuedApplication(
            diagnostics.application,
          ))
            ? Option.some(diagnostics.application.observation)
            : Option.none()
        }),
        currentPartition: Effect.gen(function* () {
          if (!(yield* Ref.get(open))) return Option.none()
          const generation = yield* Ref.get(currentGeneration)
          if (Option.isNone(generation)) return Option.none()
          return (yield* diagnostics.isIssuedPartition(
            generation.value.registry.diagnostic,
          ))
            ? Option.some(generation.value.registry.diagnosticObservation)
            : Option.none()
        }),
        surface: (instance: AdmittedSurfaceInstance) =>
          withCurrentApplicationSurface(application, instance, (inspected) =>
            inspected.owner.isDiagnosticCurrent.pipe(
              Effect.map((issued) =>
                issued
                  ? Option.some(inspected.owner.diagnosticObservation)
                  : Option.none(),
              ),
            ),
          ).pipe(Effect.map(Option.flatten)),
      })

    const replacePartition = (identity: PartitionIdentity) => {
      return Effect.sync(() =>
        Schema.decodeUnknownSync(PartitionIdentitySchema)(identity, {
          onExcessProperty: "error",
        }),
      ).pipe(Effect.flatMap(lifetime.replaceChangedPartition))
    }

    const observeAdmissionFailure = <A>(
      effect: Effect.Effect<A, SurfaceAdmissionRejected>,
    ): Effect.Effect<A, SurfaceAdmissionRejected> =>
      effect.pipe(
        Effect.tapError((failure) =>
          diagnostics.emitSurfaceRouteAdmissionRejected(failure.reason),
        ),
      )

    const reserveApplicationSurface = (
      route: unknown,
      previous?: AdmittedSurfaceInstance,
    ): Effect.Effect<
      {
        readonly generation: ApplicationGeneration
        readonly reservation: SurfaceAdmissionReservation
      },
      SurfaceAdmissionRejected
    > =>
      observeAdmissionFailure(
        Schema.decodeUnknownEffect(SurfaceRouteAdmissionSchema)(route, {
          onExcessProperty: "error",
        }).pipe(
          Effect.mapError(() => rejection("route-invalid")),
          Effect.flatMap((decodedRoute) =>
            lifetime.withCurrentPartition(
              decodedRoute.partitionIdentity,
              ({ identity, surfaces }) =>
                Effect.gen(function* () {
                  const generation = yield* Ref.get(currentGeneration)
                  if (
                    Option.isNone(generation) ||
                    !samePartitionIdentity(
                      generation.value.identity,
                      identity,
                    ) ||
                    generation.value.registry !== surfaces
                  ) {
                    return yield* failAdmission("partition-not-current")
                  }

                  const definition = options.catalog.lookupDefinition({
                    id: decodedRoute.definitionId,
                    version: decodedRoute.definitionVersion,
                  })
                  const registration = options.catalog.lookupRegistration({
                    definitionId: decodedRoute.definitionId,
                    version: decodedRoute.definitionVersion,
                    key: decodedRoute.rendererKey,
                  })
                  if (
                    Option.isNone(definition) ||
                    Option.isNone(registration)
                  ) {
                    return yield* failAdmission("catalog-miss")
                  }

                  const decodedInput = yield* Schema.decodeUnknownEffect(
                    definition.value.input,
                  )(decodedRoute.input, { onExcessProperty: "error" }).pipe(
                    Effect.mapError(() => rejection("route-invalid")),
                  )

                  let previousInspection =
                    Option.none<AdmittedSurfaceInstanceInspection>()
                  if (previous !== undefined) {
                    const inspected = inspectAdmittedSurfaceInstance(previous)
                    if (
                      Option.isNone(inspected) ||
                      inspected.value.registry !== surfaces ||
                      !(yield* generation.value.admission.isCurrent(previous))
                    ) {
                      return yield* failAdmission("previous-not-current")
                    }
                    previousInspection = inspected
                  }

                  if (
                    decodedRoute.activity.attachment === "detached" &&
                    registration.value.detachedResidence === "release-required"
                  ) {
                    return yield* failAdmission("detached-residence-forbidden")
                  }

                  const target = yield* surfaces.admissionFor(
                    decodedRoute.occurrenceKey,
                  )
                  if (
                    (Option.isSome(previousInspection) &&
                      Option.isSome(target) &&
                      target.value.instance !== previous) ||
                    (Option.isNone(previousInspection) &&
                      Option.isSome(target) &&
                      !sameSurfaceIdentity(
                        definition.value,
                        decodedInput,
                        registration.value,
                        Option.getOrThrow(
                          inspectAdmittedSurfaceInstance(target.value.instance),
                        ),
                      ))
                  ) {
                    return yield* failAdmission("occurrence-conflict")
                  }

                  const reserved = yield* generation.value.admission.reserve({
                    previous,
                    definition: definition.value,
                    input: decodedRoute.input,
                    occurrenceKey: decodedRoute.occurrenceKey,
                    rendererKey: decodedRoute.rendererKey,
                    activity: decodedRoute.activity,
                  })
                  return { generation: generation.value, reserved }
                }),
            ),
          ),
          Effect.flatMap((result) => {
            if (result._tag === "application-closed") {
              return failAdmission("application-closed")
            }
            if (result._tag === "partition-not-current") {
              return failAdmission("partition-not-current")
            }
            const { generation, reserved } = result.value
            if (reserved._tag === "occurrence-conflict") {
              return failAdmission("occurrence-conflict")
            }
            if (reserved._tag === "admission-closed") {
              return failAdmission("admission-closed")
            }
            return Effect.succeed({
              generation,
              reservation: reserved.reservation,
            })
          }),
        ),
      )

    // oxlint-disable-next-line typescript-eslint/no-unnecessary-type-parameters -- The generic preserves caller evidence until reserveApplicationSurface performs strict Schema admission.
    const admitSurface = <Route>(
      route: Route,
      previous?: AdmittedSurfaceInstance,
    ): Effect.Effect<AdmittedSurfaceInstance, SurfaceAdmissionRejected> =>
      Effect.uninterruptibleMask((restore) =>
        reserveApplicationSurface(route, previous).pipe(
          Effect.flatMap(({ generation, reservation }) =>
            restore(
              generation.admission.acquireReserved(reservation, Effect.void),
            ).pipe(
              Effect.ensuring(
                generation.admission.cancelReservation(reservation),
              ),
              Effect.flatMap(
                Option.match({
                  onNone: () =>
                    observeAdmissionFailure(failAdmission("admission-closed")),
                  onSome: (instance) =>
                    Effect.sync(() => {
                      issuedSurfaces.set(
                        instance,
                        Option.getOrThrow(
                          inspectAdmittedSurfaceInstance(instance),
                        ),
                      )
                      return instance
                    }),
                }),
              ),
            ),
          ),
        ),
      )

    const releaseSurface = (instance: AdmittedSurfaceInstance) => {
      const owned = issuedSurfaces.get(instance)
      if (owned === undefined) {
        return Effect.die(
          "Surface release requires this application's genuine issued instance.",
        )
      }
      return withCurrentApplicationSurface(application, instance, (inspected) =>
        Ref.get(currentGeneration).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.die(
                  "Surface release requires a current partition generation.",
                ),
              onSome: (generation) =>
                inspected.registry === generation.registry
                  ? generation.admission.releaseByProduct(instance)
                  : Effect.die(
                      "Surface release requires the current partition generation.",
                    ),
            }),
          ),
        ),
      ).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => owned.owner.awaitTerminal,
            onSome: Effect.succeed,
          }),
        ),
      )
    }

    const bindingPort: ApplicationHostBindingPort = {
      admit: (route, previous, acquire) =>
        Effect.uninterruptibleMask((restore) =>
          reserveApplicationSurface(route, previous).pipe(
            Effect.flatMap(({ generation, reservation }) =>
              Effect.gen(function* () {
                const committed = yield* Deferred.make<boolean>()
                const signalAbandoned = Deferred.succeed(committed, false).pipe(
                  Effect.asVoid,
                )
                const result = yield* restore(
                  generation.admission.acquireReservedBinding(
                    reservation,
                    ({ instance, inspection }) => {
                      // Access from a Surface the application has retired, or
                      // after the application closed, is work that outlived
                      // its owner and simply stops. Access from a Surface that
                      // is still admitted but is not the current issue is a
                      // genuine defect and dies.
                      const retired = Effect.gen(function* () {
                        if (!(yield* Ref.get(open))) return true
                        return !(yield* generation.admission.isCurrent(
                          instance,
                        ))
                      })
                      const assertCurrent = Deferred.await(committed).pipe(
                        Effect.flatMap((ready) =>
                          ready
                            ? withCurrentApplicationSurface(
                                application,
                                instance,
                                () => Effect.void,
                              ).pipe(
                                Effect.flatMap(
                                  Option.match({
                                    onNone: () =>
                                      retired.pipe(
                                        Effect.flatMap((gone) =>
                                          gone
                                            ? Effect.interrupt
                                            : Effect.die(
                                                "Committed React DOM Resource access requires the current application-issued Surface.",
                                              ),
                                        ),
                                      ),
                                    onSome: Effect.succeed,
                                  }),
                                ),
                              )
                            : Effect.interrupt,
                        ),
                      )
                      const resourceAccess = issueApplicationResourceAccess({
                        assertCurrent,
                        acquire: generation.resourceAcquireFor(instance),
                      })
                      return generation
                        .actionAccessFor(instance, assertCurrent)
                        .pipe(
                          Effect.flatMap((actionAccess) =>
                            acquire({
                              instance,
                              inspection,
                              actionAccess,
                              productReadFamilyAccess:
                                generation.productReadFamilyAccessFor(
                                  instance,
                                  assertCurrent,
                                ),
                              resourceAccess,
                            }),
                          ),
                          Effect.onError(() => signalAbandoned),
                        )
                    },
                    () => signalAbandoned,
                    (instance) =>
                      Effect.sync(() => {
                        issuedSurfaces.set(
                          instance,
                          Option.getOrThrow(
                            inspectAdmittedSurfaceInstance(instance),
                          ),
                        )
                      }).pipe(
                        Effect.andThen(Deferred.succeed(committed, true)),
                        Effect.asVoid,
                      ),
                    (cause) =>
                      isCloseableScope(applicationScope)
                        ? Scope.close(applicationScope, Exit.failCause(cause))
                        : Effect.void,
                  ),
                ).pipe(
                  Effect.ensuring(
                    generation.admission.cancelReservation(reservation),
                  ),
                )
                if (Option.isNone(result)) {
                  yield* signalAbandoned
                  return yield* observeAdmissionFailure(
                    failAdmission("admission-closed"),
                  )
                }
                const admission = result.value
                return admission
              }),
            ),
          ),
        ),
      release: releaseSurface,
      awaitReleased: (instance) => {
        const owned = issuedSurfaces.get(instance)
        return owned === undefined
          ? Effect.die(
              "Surface release observation requires this application's genuine issued instance.",
            )
          : owned.owner.awaitTerminal
      },
    }

    return makeConstellationHostImplementation({
      application,
      diagnosticCorrelation,
      replacePartition,
      releasePartition: lifetime.releaseCurrentPartition,
      admitSurface,
      releaseSurface,
      bindingPort,
    })
  })
