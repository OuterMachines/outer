import { Cause, Effect, Exit, Option, Schema, Scope } from "effect"

import {
  type AdmittedSurfaceInstance,
  AdmittedSurfaceInstanceTypeId,
  type SurfaceAdmissionRequest,
  type SurfaceBindingInput,
  type SurfaceCatalog,
  type SurfaceRendererRegistration,
} from "#contracts/surface-admission"
import {
  type SurfaceActivity,
  SurfaceActivitySchema,
  type SurfaceDefinition,
  SurfaceOccurrenceKeySchema,
  SurfaceRendererKeySchema,
  type SurfaceResidence,
} from "#contracts/surface"
import type {
  PartitionSurfaceAdmissionRecord,
  PartitionSurfaceRegistry,
  SurfaceScopeOwner,
} from "#internal/partition-surface-registry"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import { inspectSurfaceCatalog } from "#internal/surface-catalog"

export interface AdmittedSurfaceInstanceInspection {
  readonly definition: SurfaceDefinition
  readonly input: unknown
  readonly bindingInput: SurfaceBindingInput
  readonly occurrenceKey: Schema.Schema.Type<typeof SurfaceOccurrenceKeySchema>
  readonly registration: SurfaceRendererRegistration
  readonly owner: SurfaceScopeOwner
  readonly registry: PartitionSurfaceRegistry
}

const AdmittedSurfaceInstanceMint = Object.freeze({})
const admittedSurfaceInspections = new WeakMap<
  object,
  AdmittedSurfaceInstanceInspection
>()

class AdmittedSurfaceInstanceImplementation implements AdmittedSurfaceInstance {
  readonly [AdmittedSurfaceInstanceTypeId]: typeof AdmittedSurfaceInstanceTypeId =
    AdmittedSurfaceInstanceTypeId
  constructor(
    mint: typeof AdmittedSurfaceInstanceMint,
    inspection: AdmittedSurfaceInstanceInspection,
  ) {
    if (mint !== AdmittedSurfaceInstanceMint) {
      throw new TypeError(
        "Admitted Surface instances can only be minted by Surface admission.",
      )
    }
    admittedSurfaceInspections.set(this, inspection)
  }
}

export const inspectAdmittedSurfaceInstance = (
  candidate: RuntimeIdentity,
): Option.Option<AdmittedSurfaceInstanceInspection> =>
  Option.fromNullishOr(admittedSurfaceInspections.get(candidate))

const updateActivity = (
  owner: SurfaceScopeOwner,
  current: SurfaceActivity,
  next: SurfaceActivity,
): Effect.Effect<void> =>
  Effect.forEach(
    ["attachment", "visibility", "focus", "application"] as const,
    (axis) =>
      current[axis] === next[axis]
        ? Effect.void
        : owner.updateActivity(axis, next[axis]),
    { discard: true },
  )

const currentResidentActivity = (
  owner: SurfaceScopeOwner,
): Effect.Effect<Option.Option<SurfaceActivity>> =>
  owner.residence.pipe(
    Effect.map((residence) =>
      residence.status === "resident"
        ? Option.some(residence.activity)
        : Option.none(),
    ),
  )

const requireAdmissionTransition = (
  transition: Effect.Effect<boolean>,
  message: string,
): Effect.Effect<void> =>
  transition.pipe(
    Effect.flatMap((completed) =>
      completed ? Effect.void : Effect.die(message),
    ),
  )

const preserveFailureWithCleanup = <CleanupSuccess>(
  failure: Cause.Cause<never>,
  cleanups: ReadonlyArray<Exit.Exit<CleanupSuccess>>,
): Effect.Effect<never> =>
  Effect.failCause(
    cleanups.reduce(
      (combined, cleanup) =>
        Exit.isFailure(cleanup)
          ? Cause.combine(combined, cleanup.cause)
          : combined,
      failure,
    ),
  )

export interface SurfaceAdmission {
  readonly reserve: <Definition extends SurfaceDefinition>(
    request: SurfaceAdmissionRequest<Definition>,
  ) => Effect.Effect<SurfaceAdmissionReservationDisposition>
  readonly cancelReservation: (
    reservation: SurfaceAdmissionReservation,
  ) => Effect.Effect<void>
  readonly acquireReserved: <AcquisitionError, Requirements>(
    reservation: SurfaceAdmissionReservation,
    acquire: Effect.Effect<void, AcquisitionError, Scope.Scope | Requirements>,
  ) => Effect.Effect<
    Option.Option<AdmittedSurfaceInstance>,
    AcquisitionError,
    Requirements
  >
  readonly acquireReservedBinding: <Binding, AcquisitionError, Requirements>(
    reservation: SurfaceAdmissionReservation,
    acquire: (
      provisional: ProvisionalSurfaceBinding,
    ) => Effect.Effect<Binding, AcquisitionError, Scope.Scope | Requirements>,
    onPreCommitFailure: (cause: Cause.Cause<never>) => Effect.Effect<void>,
    onCommitted: (instance: AdmittedSurfaceInstance) => Effect.Effect<void>,
    onCommittedCleanupFailure: (
      cause: Cause.Cause<never>,
    ) => Effect.Effect<void>,
  ) => Effect.Effect<
    Option.Option<SurfaceBindingAdmission<Binding>>,
    AcquisitionError,
    Requirements
  >
  readonly admit: <
    Definition extends SurfaceDefinition,
    AcquisitionError,
    Requirements,
  >(
    request: SurfaceAdmissionRequest<Definition>,
    acquire: Effect.Effect<void, AcquisitionError, Scope.Scope | Requirements>,
  ) => Effect.Effect<
    Option.Option<AdmittedSurfaceInstance>,
    AcquisitionError,
    Requirements
  >
  readonly releaseByProduct: (
    instance: AdmittedSurfaceInstance,
  ) => Effect.Effect<SurfaceResidence>
  readonly isCurrent: (instance: RuntimeIdentity) => Effect.Effect<boolean>
}

export interface ProvisionalSurfaceBinding {
  readonly instance: AdmittedSurfaceInstance
  readonly inspection: AdmittedSurfaceInstanceInspection
}

export interface SurfaceBindingAdmission<Binding> {
  readonly instance: AdmittedSurfaceInstance
  readonly acquisition: Option.Option<Binding>
}

const SurfaceAdmissionReservationTypeId = Symbol(
  "@outer/constellation/SurfaceAdmissionReservation",
)

export interface SurfaceAdmissionReservation {
  readonly [SurfaceAdmissionReservationTypeId]: true
}

export type SurfaceAdmissionReservationDisposition =
  | {
      readonly _tag: "reserved"
      readonly reservation: SurfaceAdmissionReservation
    }
  | { readonly _tag: "occurrence-conflict" }
  | { readonly _tag: "admission-closed" }

interface SurfaceAdmissionReservationInspection {
  readonly request: SurfaceAdmissionRequest
  readonly decodedInput: unknown
  readonly occurrenceKey: Schema.Schema.Type<typeof SurfaceOccurrenceKeySchema>
  readonly registration: SurfaceRendererRegistration
  readonly activity: SurfaceActivity
  readonly previousRecord: Option.Option<PartitionSurfaceAdmissionRecord>
  readonly existingRecord: Option.Option<PartitionSurfaceAdmissionRecord>
  readonly reuse: Option.Option<AdmittedSurfaceInstance>
}

class SurfaceAdmissionReservationImplementation implements SurfaceAdmissionReservation {
  readonly [SurfaceAdmissionReservationTypeId] = true as const
  #active = true

  constructor(readonly inspection: SurfaceAdmissionReservationInspection) {}

  claim(): boolean {
    if (!this.#active) return false
    this.#active = false
    return true
  }

  cancel(): void {
    this.#active = false
  }
}

export const makeSurfaceAdmission = (options: {
  readonly catalog: SurfaceCatalog
  readonly registry: PartitionSurfaceRegistry
}): SurfaceAdmission => {
  if (Option.isNone(inspectSurfaceCatalog(options.catalog))) {
    throw new TypeError("Surface admission requires a genuine Surface catalog.")
  }
  const catalog = options.catalog
  const registry = options.registry
  const reservedOccurrences = new Map<
    Schema.Schema.Type<typeof SurfaceOccurrenceKeySchema>,
    SurfaceAdmissionReservationImplementation
  >()

  const reserve: SurfaceAdmission["reserve"] = (request) =>
    registry.withAdmissionTransition(
      Effect.gen(function* () {
        const occurrenceKey = Schema.decodeUnknownSync(
          SurfaceOccurrenceKeySchema,
        )(request.occurrenceKey, { onExcessProperty: "error" })
        const rendererKey = Schema.decodeUnknownSync(SurfaceRendererKeySchema)(
          request.rendererKey,
          { onExcessProperty: "error" },
        )
        const activity = Schema.decodeUnknownSync(SurfaceActivitySchema)(
          request.activity,
          { onExcessProperty: "error" },
        )
        const catalogDefinition = catalog.lookupDefinition({
          id: request.definition.id,
          version: request.definition.version,
        })
        if (
          Option.isNone(catalogDefinition) ||
          catalogDefinition.value !== request.definition
        ) {
          return yield* Effect.die(
            "Surface admission requires the catalog's genuine definition object.",
          )
        }
        const registration = catalog.lookupRegistration({
          definitionId: request.definition.id,
          version: request.definition.version,
          key: rendererKey,
        })
        if (
          Option.isNone(registration) ||
          registration.value.definition !== request.definition
        ) {
          return yield* Effect.die(
            "Surface admission requires an exact catalog renderer registration.",
          )
        }
        if (
          activity.attachment === "detached" &&
          registration.value.detachedResidence === "release-required"
        ) {
          return yield* Effect.die(
            "Detached Surface residence is not admitted by this renderer registration.",
          )
        }
        const decodedInput = Schema.decodeUnknownSync(request.definition.input)(
          request.input,
          { onExcessProperty: "error" },
        )
        const previousRecord = yield* Effect.suspend(() => {
          if (request.previous === undefined) {
            return Effect.succeed(
              Option.none<PartitionSurfaceAdmissionRecord>(),
            )
          }
          const previous = inspectAdmittedSurfaceInstance(request.previous)
          if (Option.isNone(previous) || previous.value.registry !== registry) {
            return Effect.die(
              "Surface replacement requires this partition's genuine prior instance.",
            )
          }
          return Effect.gen(function* () {
            const current = yield* registry.admissionFor(
              previous.value.occurrenceKey,
            )
            const currentOwner = yield* registry.isCurrentOwner(
              previous.value.owner,
            )
            if (
              Option.isNone(current) ||
              current.value.instance !== request.previous ||
              !currentOwner
            ) {
              return yield* Effect.die(
                "Surface replacement requires a current prior instance.",
              )
            }
            return Option.some(current.value)
          })
        })
        const targetRecord = yield* registry.admissionFor(occurrenceKey)
        if (
          Option.isSome(previousRecord) &&
          Option.isSome(targetRecord) &&
          targetRecord.value !== previousRecord.value
        ) {
          return yield* Effect.die(
            "Surface replacement target is occupied by a different current instance.",
          )
        }
        const existingRecord = Option.isSome(previousRecord)
          ? previousRecord
          : targetRecord
        if (reservedOccurrences.has(occurrenceKey)) {
          return {
            _tag: "occurrence-conflict" as const,
          }
        }
        if (!(yield* registry.isAdmitting)) {
          return { _tag: "admission-closed" as const }
        }
        let reuse = Option.none<AdmittedSurfaceInstance>()
        if (Option.isSome(existingRecord)) {
          const existing = inspectAdmittedSurfaceInstance(
            existingRecord.value.instance,
          )
          if (Option.isNone(existing) || existing.value.registry !== registry) {
            return yield* Effect.die(
              "Surface admission index contained a non-nominal instance.",
            )
          }
          const sameIdentity =
            existing.value.occurrenceKey === occurrenceKey &&
            existing.value.definition === request.definition &&
            existing.value.registration === registration.value &&
            Schema.toEquivalence(request.definition.input)(
              existing.value.input,
              decodedInput,
            )
          if (sameIdentity) {
            const residentActivity = yield* currentResidentActivity(
              existing.value.owner,
            )
            if (Option.isSome(residentActivity)) {
              reuse = Option.some(existingRecord.value.instance)
            }
          }
        }
        const reservation = new SurfaceAdmissionReservationImplementation({
          request,
          decodedInput,
          occurrenceKey,
          registration: registration.value,
          activity,
          previousRecord,
          existingRecord,
          reuse,
        })
        reservedOccurrences.set(occurrenceKey, reservation)
        return {
          _tag: "reserved" as const,
          reservation,
        }
      }),
    )

  const cancelReservation: SurfaceAdmission["cancelReservation"] = (
    reservation,
  ) =>
    Effect.sync(() => {
      if (!(reservation instanceof SurfaceAdmissionReservationImplementation)) {
        throw new TypeError(
          "Surface reservation cancellation requires a genuine reservation.",
        )
      }
      reservation.cancel()
      if (
        reservedOccurrences.get(reservation.inspection.occurrenceKey) ===
        reservation
      ) {
        reservedOccurrences.delete(reservation.inspection.occurrenceKey)
      }
    })

  const acquireReserved: SurfaceAdmission["acquireReserved"] = (
    reservation,
    acquire,
  ) => {
    if (!(reservation instanceof SurfaceAdmissionReservationImplementation)) {
      return Effect.die("Surface acquisition requires a genuine reservation.")
    }
    if (!reservation.claim()) {
      return Effect.die("Surface acquisition requires an active reservation.")
    }
    const reserved = reservation.inspection
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (Option.isSome(reserved.reuse)) {
          const reusedInstance = reserved.reuse.value
          return yield* registry.withAdmissionTransition(
            Effect.gen(function* () {
              if (!(yield* registry.isAdmitting)) {
                return Option.none<AdmittedSurfaceInstance>()
              }
              const current = yield* registry.admissionFor(
                reserved.occurrenceKey,
              )
              if (
                Option.isNone(current) ||
                current.value.instance !== reusedInstance
              ) {
                return Option.none<AdmittedSurfaceInstance>()
              }
              const residentActivity = yield* currentResidentActivity(
                current.value.owner,
              )
              if (Option.isNone(residentActivity)) {
                return Option.none<AdmittedSurfaceInstance>()
              }
              yield* updateActivity(
                current.value.owner,
                residentActivity.value,
                reserved.activity,
              )
              yield* current.value.owner.emitRouteOccurrenceReused
              return Option.some(reusedInstance)
            }),
          )
        }
        const owner = yield* restore(
          registry.admit({ activity: reserved.activity, acquire }),
        )
        if (Option.isNone(owner)) return Option.none()

        return yield* registry.withAdmissionTransition(
          Effect.gen(function* () {
            if (
              !(yield* registry.isAdmitting) ||
              !(yield* registry.isCurrentOwner(owner.value))
            ) {
              yield* owner.value.awaitTerminal
              return Option.none<AdmittedSurfaceInstance>()
            }
            yield* owner.value.prepareRouteOccurrence
            const inspection: AdmittedSurfaceInstanceInspection = {
              definition: reserved.request.definition,
              input: reserved.decodedInput,
              bindingInput: { input: reserved.decodedInput },
              occurrenceKey: reserved.occurrenceKey,
              registration: reserved.registration,
              owner: owner.value,
              registry,
            }
            const instance = new AdmittedSurfaceInstanceImplementation(
              AdmittedSurfaceInstanceMint,
              inspection,
            )
            const record: PartitionSurfaceAdmissionRecord = {
              occurrenceKey: reserved.occurrenceKey,
              instance,
              owner: owner.value,
            }
            const installed = yield* registry.installAdmission(record)
            if (!installed) {
              yield* owner.value.awaitTerminal
              return Option.none()
            }

            if (
              Option.isSome(reserved.previousRecord) &&
              reserved.previousRecord.value.occurrenceKey !==
                reserved.occurrenceKey
            ) {
              const removed = yield* registry.removeAdmission(
                reserved.previousRecord.value,
              )
              if (!removed) {
                const removeSuccessorExit = yield* Effect.exit(
                  requireAdmissionTransition(
                    registry.removeAdmission(record),
                    "Failed Surface replacement must remove its successor admission.",
                  ),
                )
                const releaseSuccessorExit = yield* Effect.exit(
                  owner.value.releaseForIdentityReplacement.pipe(Effect.asVoid),
                )
                const cleanupFailure = [
                  removeSuccessorExit,
                  releaseSuccessorExit,
                ].find(Exit.isFailure)
                if (cleanupFailure !== undefined) {
                  return yield* Effect.failCause(cleanupFailure.cause)
                }
                return Option.none()
              }
            }
            const routeDiagnosticExit = yield* Effect.exit(
              Effect.gen(function* () {
                yield* owner.value.emitRouteOccurrenceAdmitted
                if (Option.isSome(reserved.existingRecord)) {
                  yield* owner.value.emitRouteOccurrenceReplacementCommitted(
                    reserved.existingRecord.value.owner,
                  )
                }
              }),
            )
            if (Exit.isFailure(routeDiagnosticExit)) {
              const removeSuccessorExit = yield* Effect.exit(
                requireAdmissionTransition(
                  registry.removeAdmission(record),
                  "Failed route diagnostics must remove the successor Surface admission.",
                ),
              )
              const restorePreviousExit = yield* Effect.exit(
                Option.isSome(reserved.existingRecord)
                  ? requireAdmissionTransition(
                      registry.installAdmission(reserved.existingRecord.value),
                      "Failed route diagnostics must restore the predecessor Surface admission.",
                    )
                  : Effect.void,
              )
              const releaseSuccessorExit = yield* Effect.exit(
                owner.value.releaseForIdentityReplacement.pipe(Effect.asVoid),
              )
              return yield* preserveFailureWithCleanup(
                routeDiagnosticExit.cause,
                [
                  removeSuccessorExit,
                  restorePreviousExit,
                  releaseSuccessorExit,
                ],
              )
            }
            if (Option.isSome(reserved.existingRecord)) {
              yield* reserved.existingRecord.value.owner
                .releaseForIdentityReplacement
            }
            return Option.some(instance)
          }),
        )
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (
              reservedOccurrences.get(reserved.occurrenceKey) === reservation
            ) {
              reservedOccurrences.delete(reserved.occurrenceKey)
            }
          }),
        ),
      ),
    )
  }

  const acquireReservedBinding = <Binding, AcquisitionError, Requirements>(
    reservation: SurfaceAdmissionReservation,
    acquire: (
      provisional: ProvisionalSurfaceBinding,
    ) => Effect.Effect<Binding, AcquisitionError, Scope.Scope | Requirements>,
    onPreCommitFailure: (cause: Cause.Cause<never>) => Effect.Effect<void>,
    onCommitted: (instance: AdmittedSurfaceInstance) => Effect.Effect<void>,
    onCommittedCleanupFailure: (
      cause: Cause.Cause<never>,
    ) => Effect.Effect<void>,
  ): Effect.Effect<
    Option.Option<SurfaceBindingAdmission<Binding>>,
    AcquisitionError,
    Requirements
  > => {
    if (!(reservation instanceof SurfaceAdmissionReservationImplementation)) {
      return Effect.die("Surface acquisition requires a genuine reservation.")
    }
    if (!reservation.claim()) {
      return Effect.die("Surface acquisition requires an active reservation.")
    }
    const reserved = reservation.inspection
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (Option.isSome(reserved.reuse)) {
          const reusedInstance = reserved.reuse.value
          return yield* registry.withAdmissionTransition(
            Effect.gen(function* () {
              if (!(yield* registry.isAdmitting)) {
                return Option.none<SurfaceBindingAdmission<never>>()
              }
              const current = yield* registry.admissionFor(
                reserved.occurrenceKey,
              )
              if (
                Option.isNone(current) ||
                current.value.instance !== reusedInstance
              ) {
                return Option.none<SurfaceBindingAdmission<never>>()
              }
              const residentActivity = yield* currentResidentActivity(
                current.value.owner,
              )
              if (Option.isNone(residentActivity)) {
                return Option.none<SurfaceBindingAdmission<never>>()
              }
              yield* updateActivity(
                current.value.owner,
                residentActivity.value,
                reserved.activity,
              )
              yield* current.value.owner.emitRouteOccurrenceReused
              return Option.some({
                instance: reusedInstance,
                acquisition: Option.none(),
              })
            }),
          )
        }

        let provisional:
          | {
              readonly instance: AdmittedSurfaceInstance
              readonly inspection: AdmittedSurfaceInstanceInspection
              readonly acquisition: Binding
            }
          | undefined
        const owner = yield* restore(
          registry.admitWithOwner({
            activity: reserved.activity,
            beforeAbandon: onPreCommitFailure,
            acquire: (candidateOwner) =>
              Effect.gen(function* () {
                yield* candidateOwner.prepareRouteOccurrence
                const inspection: AdmittedSurfaceInstanceInspection = {
                  definition: reserved.request.definition,
                  input: reserved.decodedInput,
                  bindingInput: { input: reserved.decodedInput },
                  occurrenceKey: reserved.occurrenceKey,
                  registration: reserved.registration,
                  owner: candidateOwner,
                  registry,
                }
                const instance = new AdmittedSurfaceInstanceImplementation(
                  AdmittedSurfaceInstanceMint,
                  inspection,
                )
                const acquisition = yield* candidateOwner.runProvisionalBinding(
                  acquire({ instance, inspection }),
                )
                provisional = { instance, inspection, acquisition }
              }),
          }),
        )
        if (Option.isNone(owner)) {
          return Option.none<SurfaceBindingAdmission<never>>()
        }
        if (provisional === undefined) {
          return yield* Effect.die(
            "Surface binding acquisition completed without provisional custody.",
          )
        }
        const staged = provisional
        let committedCleanupFailure: Cause.Cause<never> | undefined

        const transitionResult = yield* registry.withAdmissionTransition(
          Effect.gen(function* () {
            if (
              !(yield* registry.isAdmitting) ||
              !(yield* registry.isCurrentOwner(owner.value))
            ) {
              yield* onPreCommitFailure(
                Cause.die(
                  "Surface binding lost current registry custody before route commit.",
                ),
              )
              yield* owner.value.awaitTerminal
              return Option.none<SurfaceBindingAdmission<never>>()
            }
            const record: PartitionSurfaceAdmissionRecord = {
              occurrenceKey: reserved.occurrenceKey,
              instance: staged.instance,
              owner: owner.value,
            }
            const installed = yield* registry.installAdmission(record)
            if (!installed) {
              yield* onPreCommitFailure(
                Cause.die(
                  "Surface binding admission closed before route commit.",
                ),
              )
              yield* owner.value.awaitTerminal
              return Option.none<SurfaceBindingAdmission<never>>()
            }

            if (
              Option.isSome(reserved.previousRecord) &&
              reserved.previousRecord.value.occurrenceKey !==
                reserved.occurrenceKey
            ) {
              const removed = yield* registry.removeAdmission(
                reserved.previousRecord.value,
              )
              if (!removed) {
                const abandonmentCause = Cause.die(
                  "Surface replacement lost its reserved predecessor before commit.",
                )
                const abandonmentExit = yield* Effect.exit(
                  onPreCommitFailure(abandonmentCause),
                )
                const removeSuccessorExit = yield* Effect.exit(
                  requireAdmissionTransition(
                    registry.removeAdmission(record),
                    "Failed Surface replacement must remove its successor admission.",
                  ),
                )
                const releaseSuccessorExit = yield* Effect.exit(
                  owner.value.releaseForIdentityReplacement.pipe(Effect.asVoid),
                )
                const cleanupFailure = [
                  removeSuccessorExit,
                  releaseSuccessorExit,
                ].find(Exit.isFailure)
                if (cleanupFailure !== undefined) {
                  return yield* preserveFailureWithCleanup(abandonmentCause, [
                    abandonmentExit,
                    removeSuccessorExit,
                    releaseSuccessorExit,
                  ])
                }
                return Option.none<SurfaceBindingAdmission<never>>()
              }
            }

            const routeDiagnosticExit = yield* Effect.exit(
              Effect.gen(function* () {
                yield* owner.value.emitRouteOccurrenceAdmitted
                if (Option.isSome(reserved.existingRecord)) {
                  yield* owner.value.emitRouteOccurrenceReplacementCommitted(
                    reserved.existingRecord.value.owner,
                  )
                }
              }),
            )
            if (Exit.isFailure(routeDiagnosticExit)) {
              const abandonmentExit = yield* Effect.exit(
                onPreCommitFailure(routeDiagnosticExit.cause),
              )
              const removeSuccessorExit = yield* Effect.exit(
                requireAdmissionTransition(
                  registry.removeAdmission(record),
                  "Failed route diagnostics must remove the successor Surface admission.",
                ),
              )
              const restorePreviousExit = yield* Effect.exit(
                Option.isSome(reserved.existingRecord)
                  ? requireAdmissionTransition(
                      registry.installAdmission(reserved.existingRecord.value),
                      "Failed route diagnostics must restore the predecessor Surface admission.",
                    )
                  : Effect.void,
              )
              const releaseSuccessorExit = yield* Effect.exit(
                owner.value.releaseForIdentityReplacement.pipe(Effect.asVoid),
              )
              return yield* preserveFailureWithCleanup(
                routeDiagnosticExit.cause,
                [
                  abandonmentExit,
                  removeSuccessorExit,
                  restorePreviousExit,
                  releaseSuccessorExit,
                ],
              )
            }

            yield* onCommitted(staged.instance)

            if (Option.isSome(reserved.existingRecord)) {
              const predecessorExit = yield* Effect.exit(
                reserved.existingRecord.value.owner
                  .releaseForIdentityReplacement,
              )
              if (Exit.isFailure(predecessorExit)) {
                committedCleanupFailure = predecessorExit.cause
                return Option.none<SurfaceBindingAdmission<never>>()
              }
            }
            return Option.some({
              instance: staged.instance,
              acquisition: Option.some(staged.acquisition),
            })
          }),
        )
        if (committedCleanupFailure !== undefined) {
          const supervisionExit = yield* Effect.exit(
            onCommittedCleanupFailure(committedCleanupFailure),
          )
          return yield* preserveFailureWithCleanup(committedCleanupFailure, [
            supervisionExit,
          ])
        }
        return transitionResult
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (
              reservedOccurrences.get(reserved.occurrenceKey) === reservation
            ) {
              reservedOccurrences.delete(reserved.occurrenceKey)
            }
          }),
        ),
      ),
    )
  }

  const admit: SurfaceAdmission["admit"] = (request, acquire) =>
    Effect.uninterruptibleMask((restore) =>
      reserve(request).pipe(
        Effect.flatMap((disposition) =>
          disposition._tag === "reserved"
            ? restore(acquireReserved(disposition.reservation, acquire)).pipe(
                Effect.onInterrupt(() =>
                  cancelReservation(disposition.reservation),
                ),
              )
            : Effect.succeed(Option.none<AdmittedSurfaceInstance>()),
        ),
      ),
    )

  const isCurrent = (instance: RuntimeIdentity): Effect.Effect<boolean> => {
    const inspected = inspectAdmittedSurfaceInstance(instance)
    if (Option.isNone(inspected) || inspected.value.registry !== registry) {
      return Effect.succeed(false)
    }
    return registry.admissionFor(inspected.value.occurrenceKey).pipe(
      Effect.map(
        Option.match({
          onNone: () => false,
          onSome: (record) => record.instance === instance,
        }),
      ),
    )
  }

  const releaseByProduct = (
    instance: AdmittedSurfaceInstance,
  ): Effect.Effect<SurfaceResidence> =>
    registry.withAdmissionTransition(
      Effect.gen(function* () {
        const inspected = inspectAdmittedSurfaceInstance(instance)
        if (Option.isNone(inspected) || inspected.value.registry !== registry) {
          return yield* Effect.die(
            "Product release requires this partition's admitted Surface instance.",
          )
        }
        const current = yield* registry.admissionFor(
          inspected.value.occurrenceKey,
        )
        if (Option.isNone(current) || current.value.instance !== instance) {
          return yield* inspected.value.owner.awaitTerminal
        }
        return yield* inspected.value.owner.releaseByProduct
      }),
    )

  return {
    acquireReserved,
    acquireReservedBinding,
    admit,
    releaseByProduct,
    reserve,
    cancelReservation,
    isCurrent,
  }
}
