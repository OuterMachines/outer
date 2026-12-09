import { Effect, Queue, Ref, Schema, Scope } from "effect"

import type {
  ApplicationRuntimeDiagnosticHandle,
  DiagnosticLocalId,
  PartitionDiagnosticHandle,
  SurfaceScopeDiagnosticHandle,
} from "#contracts/diagnostics"
import { SurfaceScopeDiagnosticHandleSchema } from "#contracts/diagnostics"
import type { SurfaceAdmissionRejectionReason } from "#contracts/application"
import type { SurfaceActivity } from "#contracts/surface"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import {
  type ProjectionDiagnosticCounters,
  type ProjectionDiagnosticPublication,
  type ProjectionDiagnosticPublicationOutcome,
  ProjectionInstanceDiagnosticCapability,
  ProjectionInstanceDiagnosticEventSchema,
  mintProjectionInstanceDiagnosticCapability,
  withResourceProjectionDiagnostics,
} from "#internal/projection-diagnostics"
import {
  SurfaceActivitySchema,
  SurfaceReleaseReasonSchema,
} from "#contracts/surface"
import {
  decodeDiagnosticObservation,
  DiagnosticEnvelopeSchema,
} from "#internal/diagnostic-observation"
import {
  type ActionDiagnosticPublication,
  type ActionDiagnosticPublicationOutcome,
  ActionExecutionDiagnosticEventSchema,
  ActionExecutionDiagnosticCapability,
  mintActionExecutionDiagnosticCapability,
} from "#internal/action-diagnostics"
import type { ActionDefinitionId } from "#contracts/action"
import type { CommandDefinitionId } from "#contracts/registration"
import type { ResourceDefinitionId } from "#contracts/resource"
import {
  type ResourceDiagnosticMode,
  type ResourceDiagnosticPublication,
  type ResourceDiagnosticPublicationOutcome,
  ResourceInstanceDiagnosticCapability,
  ResourceInstanceDiagnosticEventSchema,
  mintResourceInstanceDiagnosticCapability,
} from "#internal/resource-diagnostics"
import {
  type RouteOccurrenceDiagnosticPublication,
  type RouteOccurrenceDiagnosticPublicationOutcome,
  RouteOccurrenceDiagnosticCapability,
  RouteOccurrenceDiagnosticEventSchema,
  mintRouteOccurrenceDiagnosticCapability,
} from "#internal/route-occurrence-diagnostics"
import {
  type CommandRegistrationConflict,
  type CommandRegistrationDiagnosticPublication,
  type CommandRegistrationDiagnosticPublicationOutcome,
  CommandRegistrationDiagnosticEventSchema,
  RegistrationInstanceDiagnosticCapability,
  mintRegistrationInstanceDiagnosticCapability,
} from "#internal/registration-diagnostics"

export type SurfaceTerminalReason = Schema.Schema.Type<
  typeof SurfaceReleaseReasonSchema
>

export const SurfaceContainedDefectOriginSchema = Schema.Literals([
  "render",
  "unowned-suspension",
])
export type SurfaceContainedDefectOrigin = Schema.Schema.Type<
  typeof SurfaceContainedDefectOriginSchema
>

const SurfaceLifecycleDiagnosticEventSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("surface-activity-updated"),
    handle: SurfaceScopeDiagnosticHandleSchema,
    activity: SurfaceActivitySchema,
  }),
  Schema.Struct({
    _tag: Schema.Literal("surface-released"),
    handle: SurfaceScopeDiagnosticHandleSchema,
    reason: SurfaceReleaseReasonSchema,
  }),
  Schema.Struct({
    _tag: Schema.Literal("surface-defect-contained"),
    handle: SurfaceScopeDiagnosticHandleSchema,
    origin: SurfaceContainedDefectOriginSchema,
  }),
])
type SurfaceLifecycleDiagnosticEvent = Schema.Schema.Type<
  typeof SurfaceLifecycleDiagnosticEventSchema
>

const SurfaceLifecycleDiagnosticEnvelopeSchema = DiagnosticEnvelopeSchema(
  SurfaceLifecycleDiagnosticEventSchema,
)

const ActionExecutionDiagnosticEnvelopeSchema = DiagnosticEnvelopeSchema(
  ActionExecutionDiagnosticEventSchema,
)

const ResourceInstanceDiagnosticEnvelopeSchema = DiagnosticEnvelopeSchema(
  ResourceInstanceDiagnosticEventSchema,
)

const ProjectionInstanceDiagnosticEnvelopeSchema = DiagnosticEnvelopeSchema(
  ProjectionInstanceDiagnosticEventSchema,
)

const RouteOccurrenceDiagnosticEnvelopeSchema = DiagnosticEnvelopeSchema(
  RouteOccurrenceDiagnosticEventSchema,
)

const CommandRegistrationDiagnosticEnvelopeSchema = DiagnosticEnvelopeSchema(
  CommandRegistrationDiagnosticEventSchema,
)

const DiagnosticObservationSchema = Schema.Union([
  SurfaceLifecycleDiagnosticEnvelopeSchema,
  RouteOccurrenceDiagnosticEnvelopeSchema,
  ResourceInstanceDiagnosticEnvelopeSchema,
  ProjectionInstanceDiagnosticEnvelopeSchema,
  ActionExecutionDiagnosticEnvelopeSchema,
  CommandRegistrationDiagnosticEnvelopeSchema,
])
type DiagnosticObservation = Schema.Schema.Type<
  typeof DiagnosticObservationSchema
>

const decodeSurfaceLifecycleDiagnosticEvent = Schema.decodeUnknownSync(
  SurfaceLifecycleDiagnosticEventSchema,
  { onExcessProperty: "error" },
)
const decodeSurfaceLifecycleDiagnosticEnvelope = decodeDiagnosticObservation(
  SurfaceLifecycleDiagnosticEnvelopeSchema,
)
const decodeRouteOccurrenceDiagnosticEvent = Schema.decodeUnknownSync(
  RouteOccurrenceDiagnosticEventSchema,
  { onExcessProperty: "error" },
)
const decodeRouteOccurrenceDiagnosticEnvelope = decodeDiagnosticObservation(
  RouteOccurrenceDiagnosticEnvelopeSchema,
)
const decodeActionExecutionDiagnosticEvent = Schema.decodeUnknownSync(
  ActionExecutionDiagnosticEventSchema,
  { onExcessProperty: "error" },
)
const decodeActionExecutionDiagnosticEnvelope = decodeDiagnosticObservation(
  ActionExecutionDiagnosticEnvelopeSchema,
)
const decodeResourceInstanceDiagnosticEvent = Schema.decodeUnknownSync(
  ResourceInstanceDiagnosticEventSchema,
  { onExcessProperty: "error" },
)
const decodeResourceInstanceDiagnosticEnvelope = decodeDiagnosticObservation(
  ResourceInstanceDiagnosticEnvelopeSchema,
)
const decodeProjectionInstanceDiagnosticEvent = Schema.decodeUnknownSync(
  ProjectionInstanceDiagnosticEventSchema,
  { onExcessProperty: "error" },
)
const decodeProjectionInstanceDiagnosticEnvelope = decodeDiagnosticObservation(
  ProjectionInstanceDiagnosticEnvelopeSchema,
)
const decodeCommandRegistrationDiagnosticEvent = Schema.decodeUnknownSync(
  CommandRegistrationDiagnosticEventSchema,
  { onExcessProperty: "error" },
)
const decodeCommandRegistrationDiagnosticEnvelope = decodeDiagnosticObservation(
  CommandRegistrationDiagnosticEnvelopeSchema,
)

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)
const PositiveSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

export const DiagnosticTransportHealthSchema = Schema.Struct({
  capacity: PositiveSafeIntegerSchema,
  queued: NonNegativeSafeIntegerSchema,
  accepted: NonNegativeSafeIntegerSchema,
  delivered: NonNegativeSafeIntegerSchema,
  overflowDropped: NonNegativeSafeIntegerSchema,
  disposalDiscarded: NonNegativeSafeIntegerSchema,
  closed: Schema.Boolean,
})
export type DiagnosticTransportHealth = Schema.Schema.Type<
  typeof DiagnosticTransportHealthSchema
>

export const DiagnosticDeliverySchema = Schema.Struct({
  _tag: Schema.Literal("delivery"),
  observation: DiagnosticObservationSchema,
  droppedBefore: NonNegativeSafeIntegerSchema,
})
export type DiagnosticDelivery = Schema.Schema.Type<
  typeof DiagnosticDeliverySchema
>

export const DiagnosticTransportClosedSchema = Schema.Struct({
  _tag: Schema.Literal("closed"),
  acceptedButUndelivered: NonNegativeSafeIntegerSchema,
})
export type DiagnosticTransportClosed = Schema.Schema.Type<
  typeof DiagnosticTransportClosedSchema
>

export class DiagnosticConsumerUnavailableError extends Schema.TaggedError<DiagnosticConsumerUnavailableError>()(
  "DiagnosticConsumerUnavailableError",
  {
    reason: Schema.Literals(["already-acquired", "runtime-closed"]),
  },
) {}

class DiagnosticCounterExhaustedDefect {
  readonly _tag = "DiagnosticCounterExhaustedDefect"

  constructor(readonly counter: string) {}
}

class RuntimeIssuedDiagnosticCapability<Kind extends string, Observation> {
  readonly #runtimeKind: Kind
  readonly #parent: RuntimeIdentity | undefined

  constructor(
    kind: Kind,
    readonly observation: Observation,
    parent?: RuntimeIdentity,
  ) {
    this.#runtimeKind = kind
    this.#parent = parent
  }

  isKind(kind: Kind): boolean {
    return this.#runtimeKind === kind
  }

  isChildOf(parent: RuntimeIdentity): boolean {
    return this.#parent === parent
  }
}

export type ApplicationRuntimeDiagnosticCapability =
  RuntimeIssuedDiagnosticCapability<
    "application-runtime",
    ApplicationRuntimeDiagnosticHandle
  >

export type PartitionDiagnosticCapability = RuntimeIssuedDiagnosticCapability<
  "partition",
  PartitionDiagnosticHandle
>

export type SurfaceScopeDiagnosticCapability =
  RuntimeIssuedDiagnosticCapability<
    "surface-scope",
    SurfaceScopeDiagnosticHandle
  >

interface DiagnosticLocalIdAllocator {
  readonly next: Effect.Effect<DiagnosticLocalId>
}

export interface DiagnosticConsumer {
  readonly take: Effect.Effect<DiagnosticDelivery | DiagnosticTransportClosed>
}

export type SurfaceDiagnosticPublicationOutcome =
  | { readonly _tag: "accepted" }
  | { readonly _tag: "closed" }

export interface RuntimeDiagnosticCapabilityCandidate {
  readonly kind?: unknown
  readonly observation?: unknown
}

export interface SurfaceDiagnosticPublication {
  readonly issueSurface: Effect.Effect<
    SurfaceScopeDiagnosticCapability,
    never,
    Scope.Scope
  >
  readonly isIssuedSurface: (
    candidate: RuntimeDiagnosticCapabilityCandidate,
  ) => Effect.Effect<boolean>
  readonly emitSurfaceActivity: (
    capability: SurfaceScopeDiagnosticCapability,
    activity: SurfaceActivity,
  ) => Effect.Effect<SurfaceDiagnosticPublicationOutcome>
  readonly emitSurfaceRelease: (
    capability: SurfaceScopeDiagnosticCapability,
    reason: SurfaceTerminalReason,
  ) => Effect.Effect<SurfaceDiagnosticPublicationOutcome>
  readonly emitSurfaceDefect: (
    capability: SurfaceScopeDiagnosticCapability,
    origin: SurfaceContainedDefectOrigin,
  ) => Effect.Effect<SurfaceDiagnosticPublicationOutcome>
}

export interface DiagnosticRuntime {
  readonly application: ApplicationRuntimeDiagnosticCapability
  readonly issuePartition: Effect.Effect<
    PartitionDiagnosticCapability,
    never,
    Scope.Scope
  >
  readonly surfacePublicationFor: (
    partition: PartitionDiagnosticCapability,
  ) => SurfaceDiagnosticPublication
  readonly routeOccurrencePublicationFor: (
    surface: SurfaceScopeDiagnosticCapability,
    owner: RuntimeIdentity,
  ) => RouteOccurrenceDiagnosticPublication
  readonly emitRouteOccurrenceReplacementCommitted: (
    previous: RouteOccurrenceDiagnosticCapability,
    successor: RouteOccurrenceDiagnosticCapability,
  ) => Effect.Effect<RouteOccurrenceDiagnosticPublicationOutcome>
  readonly emitSurfaceRouteAdmissionRejected: (
    reason: SurfaceAdmissionRejectionReason,
  ) => Effect.Effect<RouteOccurrenceDiagnosticPublicationOutcome>
  readonly actionPublicationFor: (
    surface: SurfaceScopeDiagnosticCapability,
    owner: RuntimeIdentity,
    definitionId: ActionDefinitionId,
  ) => ActionDiagnosticPublication
  readonly commandRegistrationPublicationFor: (
    surface: SurfaceScopeDiagnosticCapability,
    owner: RuntimeIdentity,
    commandId: CommandDefinitionId,
  ) => CommandRegistrationDiagnosticPublication
  readonly emitCommandRegistrationConflict: (
    conflict: CommandRegistrationConflict,
  ) => Effect.Effect<CommandRegistrationDiagnosticPublicationOutcome>
  readonly resourcePublicationFor: (
    partition: PartitionDiagnosticCapability,
    owner: RuntimeIdentity,
    definitionId: ResourceDefinitionId,
    mode: ResourceDiagnosticMode,
  ) => ResourceDiagnosticPublication
  readonly projectionPublicationForSurface: (
    surface: SurfaceScopeDiagnosticCapability,
    owner: RuntimeIdentity,
    definitionId: string,
  ) => ProjectionDiagnosticPublication
  readonly isIssuedApplication: (
    candidate: RuntimeDiagnosticCapabilityCandidate,
  ) => Effect.Effect<boolean>
  readonly isIssuedPartition: (
    candidate: RuntimeDiagnosticCapabilityCandidate,
  ) => Effect.Effect<boolean>
  readonly isIssuedSurface: (
    candidate: RuntimeDiagnosticCapabilityCandidate,
  ) => Effect.Effect<boolean>
  readonly emitSurfaceActivity: (
    capability: SurfaceScopeDiagnosticCapability,
    activity: SurfaceActivity,
  ) => Effect.Effect<SurfaceDiagnosticPublicationOutcome>
  readonly emitSurfaceRelease: (
    capability: SurfaceScopeDiagnosticCapability,
    reason: SurfaceTerminalReason,
  ) => Effect.Effect<SurfaceDiagnosticPublicationOutcome>
  readonly emitSurfaceDefect: (
    capability: SurfaceScopeDiagnosticCapability,
    origin: SurfaceContainedDefectOrigin,
  ) => Effect.Effect<SurfaceDiagnosticPublicationOutcome>
  readonly acquireConsumer: Effect.Effect<
    DiagnosticConsumer,
    DiagnosticConsumerUnavailableError
  >
  readonly health: Effect.Effect<DiagnosticTransportHealth>
}

interface DiagnosticMailboxState {
  readonly active: boolean
  readonly sequence: number
  readonly sequenceExhausted: boolean
  readonly applications: ReadonlySet<ApplicationRuntimeDiagnosticCapability>
  readonly partitions: ReadonlySet<PartitionDiagnosticCapability>
  readonly closingPartitions: ReadonlySet<PartitionDiagnosticCapability>
  readonly surfaces: ReadonlySet<SurfaceScopeDiagnosticCapability>
  readonly surfaceParents: ReadonlyMap<
    SurfaceScopeDiagnosticCapability,
    PartitionDiagnosticCapability
  >
  readonly routeOccurrences: ReadonlySet<RouteOccurrenceDiagnosticCapability>
  readonly routeOccurrenceParents: ReadonlyMap<
    RouteOccurrenceDiagnosticCapability,
    {
      readonly surface: SurfaceScopeDiagnosticCapability
      readonly owner: RuntimeIdentity
    }
  >
  readonly actions: ReadonlySet<ActionExecutionDiagnosticCapability>
  readonly actionParents: ReadonlyMap<
    ActionExecutionDiagnosticCapability,
    {
      readonly surface: SurfaceScopeDiagnosticCapability
      readonly owner: RuntimeIdentity
    }
  >
  readonly registrations: ReadonlySet<RegistrationInstanceDiagnosticCapability>
  readonly registrationParents: ReadonlyMap<
    RegistrationInstanceDiagnosticCapability,
    {
      readonly surface: SurfaceScopeDiagnosticCapability
      readonly owner: RuntimeIdentity
    }
  >
  readonly resources: ReadonlySet<RuntimeIdentity>
  readonly resourceParents: ReadonlyMap<
    RuntimeIdentity,
    {
      readonly partition: PartitionDiagnosticCapability
      readonly owner: RuntimeIdentity
    }
  >
  readonly projections: ReadonlySet<ProjectionInstanceDiagnosticCapability>
  readonly projectionParents: ReadonlyMap<
    ProjectionInstanceDiagnosticCapability,
    {
      readonly parent:
        | SurfaceScopeDiagnosticCapability
        | ResourceInstanceDiagnosticCapability
      readonly owner: RuntimeIdentity
    }
  >
  readonly slots: ReadonlyArray<DiagnosticObservation | undefined>
  readonly head: number
  readonly size: number
  readonly droppedBefore: number
  readonly accepted: number
  readonly delivered: number
  readonly overflowDropped: number
  readonly disposalDiscarded: number
  readonly consumerAcquired: boolean
  readonly closed: boolean
}

interface DiagnosticRuntimeTestSeed {
  readonly capacity?: number
  readonly limits?: {
    readonly sequence?: number
    readonly accepted?: number
    readonly delivered?: number
    readonly overflowDropped?: number
    readonly droppedBefore?: number
    readonly disposalDiscarded?: number
  }
}

type CounterName =
  | "sequence"
  | "accepted"
  | "delivered"
  | "overflowDropped"
  | "droppedBefore"
  | "disposalDiscarded"

type MailboxPublicationResult =
  | SurfaceDiagnosticPublicationOutcome
  | { readonly _tag: "invalid-capability" }
  | { readonly _tag: "counter-exhausted"; readonly counter: CounterName }

type MailboxTakeResult =
  | { readonly _tag: "delivery"; readonly value: DiagnosticDelivery }
  | { readonly _tag: "closed"; readonly value: DiagnosticTransportClosed }
  | { readonly _tag: "waiting" }
  | { readonly _tag: "counter-exhausted"; readonly counter: CounterName }

type MailboxCloseResult =
  | { readonly _tag: "closed" }
  | { readonly _tag: "counter-exhausted"; readonly counter: CounterName }

type ConsumerAcquisitionResult =
  | { readonly _tag: "acquired" }
  | {
      readonly _tag: "rejected"
      readonly reason: "already-acquired" | "runtime-closed"
    }

const DEFAULT_DIAGNOSTIC_MAILBOX_CAPACITY = 256

const canAdd = (current: number, increment: number, limit: number): boolean =>
  Number.isSafeInteger(current) &&
  Number.isSafeInteger(increment) &&
  increment >= 0 &&
  current <= limit - increment

const emptySlots = (
  capacity: number,
): ReadonlyArray<DiagnosticObservation | undefined> =>
  Array.from({ length: capacity })

const toHealth = (
  state: DiagnosticMailboxState,
): DiagnosticTransportHealth => ({
  capacity: state.slots.length,
  queued: state.size,
  accepted: state.accepted,
  delivered: state.delivered,
  overflowDropped: state.overflowDropped,
  disposalDiscarded: state.disposalDiscarded,
  closed: state.closed,
})

const dieCounterExhausted = (counter: CounterName): Effect.Effect<never> =>
  Effect.die(new DiagnosticCounterExhaustedDefect(counter))

const makeDiagnosticRuntimeInternal = (
  allocator: DiagnosticLocalIdAllocator,
  seed: DiagnosticRuntimeTestSeed = {},
): Effect.Effect<DiagnosticRuntime, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const capacity = seed.capacity ?? DEFAULT_DIAGNOSTIC_MAILBOX_CAPACITY
      const limits = {
        sequence: seed.limits?.sequence ?? Number.MAX_SAFE_INTEGER,
        accepted: seed.limits?.accepted ?? Number.MAX_SAFE_INTEGER,
        delivered: seed.limits?.delivered ?? Number.MAX_SAFE_INTEGER,
        overflowDropped:
          seed.limits?.overflowDropped ?? Number.MAX_SAFE_INTEGER,
        droppedBefore: seed.limits?.droppedBefore ?? Number.MAX_SAFE_INTEGER,
        disposalDiscarded:
          seed.limits?.disposalDiscarded ?? Number.MAX_SAFE_INTEGER,
      }
      if (!Number.isSafeInteger(capacity) || capacity <= 0) {
        return yield* Effect.die(
          "Diagnostic mailbox capacity must be positive.",
        )
      }
      if (
        Object.values(limits).some(
          (limit) => !Number.isSafeInteger(limit) || limit < 0,
        )
      ) {
        return yield* Effect.die(
          "Diagnostic mailbox counter limits must be non-negative safe integers.",
        )
      }

      const applicationObservation: ApplicationRuntimeDiagnosticHandle = {
        kind: "application-runtime",
        localId: yield* allocator.next,
      }
      const application = new RuntimeIssuedDiagnosticCapability(
        "application-runtime",
        applicationObservation,
      )
      const state = yield* Ref.make<DiagnosticMailboxState>({
        active: true,
        sequence: 0,
        sequenceExhausted: false,
        applications: new Set([application]),
        partitions: new Set<PartitionDiagnosticCapability>(),
        closingPartitions: new Set<PartitionDiagnosticCapability>(),
        surfaces: new Set<SurfaceScopeDiagnosticCapability>(),
        surfaceParents: new Map<
          SurfaceScopeDiagnosticCapability,
          PartitionDiagnosticCapability
        >(),
        routeOccurrences: new Set<RouteOccurrenceDiagnosticCapability>(),
        routeOccurrenceParents: new Map<
          RouteOccurrenceDiagnosticCapability,
          {
            readonly surface: SurfaceScopeDiagnosticCapability
            readonly owner: object
          }
        >(),
        actions: new Set<ActionExecutionDiagnosticCapability>(),
        actionParents: new Map<
          ActionExecutionDiagnosticCapability,
          {
            readonly surface: SurfaceScopeDiagnosticCapability
            readonly owner: object
          }
        >(),
        registrations: new Set<RegistrationInstanceDiagnosticCapability>(),
        registrationParents: new Map<
          RegistrationInstanceDiagnosticCapability,
          {
            readonly surface: SurfaceScopeDiagnosticCapability
            readonly owner: object
          }
        >(),
        resources: new Set<object>(),
        resourceParents: new Map<
          object,
          {
            readonly partition: PartitionDiagnosticCapability
            readonly owner: object
          }
        >(),
        projections: new Set<ProjectionInstanceDiagnosticCapability>(),
        projectionParents: new Map<
          ProjectionInstanceDiagnosticCapability,
          {
            readonly parent:
              | SurfaceScopeDiagnosticCapability
              | ResourceInstanceDiagnosticCapability
            readonly owner: object
          }
        >(),
        slots: emptySlots(capacity),
        head: 0,
        size: 0,
        droppedBefore: 0,
        accepted: 0,
        delivered: 0,
        overflowDropped: 0,
        disposalDiscarded: 0,
        consumerAcquired: false,
        closed: false,
      })
      const wake = yield* Queue.dropping<void>(1)

      const issuePartition = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const partitionScope = yield* Scope.Scope
          const active = yield* Ref.get(state).pipe(
            Effect.map((current) => current.active),
          )
          if (!active) {
            return yield* Effect.die(
              "Partition diagnostics require an active local runtime.",
            )
          }
          const observation: PartitionDiagnosticHandle = {
            kind: "partition",
            localId: yield* restore(allocator.next),
          }
          const capability = new RuntimeIssuedDiagnosticCapability(
            "partition",
            observation,
          )
          const issued = yield* Ref.modify(state, (current) => {
            if (!current.active) return [false, current]
            return [
              true,
              {
                ...current,
                partitions: new Set([...current.partitions, capability]),
              },
            ]
          })
          if (!issued) {
            return yield* Effect.die(
              "Partition diagnostics require an active local runtime.",
            )
          }
          yield* Scope.addFinalizer(
            partitionScope,
            Effect.uninterruptible(
              Ref.update(state, (current) => {
                const removedSurfaces = new Set(
                  [...current.surfaces].filter(
                    (surface) =>
                      current.surfaceParents.get(surface) === capability,
                  ),
                )
                const removedResources = new Set(
                  [...current.resources].filter(
                    (resource) =>
                      current.resourceParents.get(resource)?.partition ===
                      capability,
                  ),
                )
                const removedRouteOccurrences = new Set(
                  [...current.routeOccurrences].filter((occurrence) => {
                    const parent =
                      current.routeOccurrenceParents.get(occurrence)
                    return (
                      parent !== undefined &&
                      removedSurfaces.has(parent.surface)
                    )
                  }),
                )
                const removedProjections = new Set(
                  [...current.projections].filter((projection) => {
                    const parent = current.projectionParents.get(projection)
                    if (parent === undefined) return false
                    return parent.parent instanceof
                      ResourceInstanceDiagnosticCapability
                      ? removedResources.has(parent.parent)
                      : removedSurfaces.has(parent.parent)
                  }),
                )
                return {
                  ...current,
                  closingPartitions: new Set([
                    ...current.closingPartitions,
                    capability,
                  ]),
                  surfaces: new Set(
                    [...current.surfaces].filter(
                      (surface) => !removedSurfaces.has(surface),
                    ),
                  ),
                  surfaceParents: new Map(
                    [...current.surfaceParents].filter(
                      ([, parent]) => parent !== capability,
                    ),
                  ),
                  routeOccurrences: new Set(
                    [...current.routeOccurrences].filter(
                      (occurrence) => !removedRouteOccurrences.has(occurrence),
                    ),
                  ),
                  routeOccurrenceParents: new Map(
                    [...current.routeOccurrenceParents].filter(
                      ([occurrence]) =>
                        !removedRouteOccurrences.has(occurrence),
                    ),
                  ),
                  actions: new Set(
                    [...current.actions].filter((action) => {
                      const parent = current.actionParents.get(action)
                      return (
                        parent === undefined ||
                        !removedSurfaces.has(parent.surface)
                      )
                    }),
                  ),
                  actionParents: new Map(
                    [...current.actionParents].filter(
                      ([, parent]) => !removedSurfaces.has(parent.surface),
                    ),
                  ),
                  registrations: new Set(
                    [...current.registrations].filter((registration) => {
                      const parent =
                        current.registrationParents.get(registration)
                      return (
                        parent === undefined ||
                        !removedSurfaces.has(parent.surface)
                      )
                    }),
                  ),
                  registrationParents: new Map(
                    [...current.registrationParents].filter(
                      ([, parent]) => !removedSurfaces.has(parent.surface),
                    ),
                  ),
                  resources: new Set(
                    [...current.resources].filter(
                      (resource) => !removedResources.has(resource),
                    ),
                  ),
                  resourceParents: new Map(
                    [...current.resourceParents].filter(
                      ([resource]) => !removedResources.has(resource),
                    ),
                  ),
                  projections: new Set(
                    [...current.projections].filter(
                      (projection) => !removedProjections.has(projection),
                    ),
                  ),
                  projectionParents: new Map(
                    [...current.projectionParents].filter(
                      ([projection]) => !removedProjections.has(projection),
                    ),
                  ),
                }
              }).pipe(
                Effect.andThen(
                  Ref.update(state, (current) => ({
                    ...current,
                    partitions: new Set(
                      [...current.partitions].filter(
                        (partition) => partition !== capability,
                      ),
                    ),
                    closingPartitions: new Set(
                      [...current.closingPartitions].filter(
                        (partition) => partition !== capability,
                      ),
                    ),
                  })),
                ),
              ),
            ),
          )
          return capability
        }),
      )

      const isCurrentPartition = (
        candidate: RuntimeDiagnosticCapabilityCandidate,
      ): Effect.Effect<boolean> =>
        Effect.map(
          Ref.get(state),
          (current) =>
            current.active &&
            candidate instanceof RuntimeIssuedDiagnosticCapability &&
            candidate.isKind("partition") &&
            current.partitions.has(candidate) &&
            !current.closingPartitions.has(candidate),
        )

      const issueSurface = (partition: PartitionDiagnosticCapability) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const surfaceScope = yield* Scope.Scope
            if (!(yield* isCurrentPartition(partition))) {
              return yield* Effect.die(
                "Surface diagnostics require a current genuine partition capability.",
              )
            }
            const observation: SurfaceScopeDiagnosticHandle = {
              kind: "surface-scope",
              localId: yield* restore(allocator.next),
            }
            const capability = new RuntimeIssuedDiagnosticCapability(
              "surface-scope",
              observation,
              partition,
            )
            const issued = yield* Ref.modify(state, (current) => {
              if (
                !current.active ||
                !current.partitions.has(partition) ||
                current.closingPartitions.has(partition)
              ) {
                return [false, current]
              }
              return [
                true,
                {
                  ...current,
                  surfaces: new Set([...current.surfaces, capability]),
                  surfaceParents: new Map(current.surfaceParents).set(
                    capability,
                    partition,
                  ),
                },
              ]
            })
            if (!issued) {
              return yield* Effect.die(
                "Surface diagnostics require a current genuine partition capability.",
              )
            }
            yield* Scope.addFinalizer(
              surfaceScope,
              Ref.update(state, (current) => {
                const surfaceParents = new Map(current.surfaceParents)
                surfaceParents.delete(capability)
                const removedProjections = new Set(
                  [...current.projections].filter(
                    (projection) =>
                      current.projectionParents.get(projection)?.parent ===
                      capability,
                  ),
                )
                const removedRouteOccurrences = new Set(
                  [...current.routeOccurrences].filter(
                    (occurrence) =>
                      current.routeOccurrenceParents.get(occurrence)
                        ?.surface === capability,
                  ),
                )
                return {
                  ...current,
                  surfaces: new Set(
                    [...current.surfaces].filter(
                      (currentCapability) => currentCapability !== capability,
                    ),
                  ),
                  surfaceParents,
                  routeOccurrences: new Set(
                    [...current.routeOccurrences].filter(
                      (occurrence) => !removedRouteOccurrences.has(occurrence),
                    ),
                  ),
                  routeOccurrenceParents: new Map(
                    [...current.routeOccurrenceParents].filter(
                      ([occurrence]) =>
                        !removedRouteOccurrences.has(occurrence),
                    ),
                  ),
                  actions: new Set(
                    [...current.actions].filter(
                      (action) =>
                        current.actionParents.get(action)?.surface !==
                        capability,
                    ),
                  ),
                  actionParents: new Map(
                    [...current.actionParents].filter(
                      ([, parent]) => parent.surface !== capability,
                    ),
                  ),
                  registrations: new Set(
                    [...current.registrations].filter(
                      (registration) =>
                        current.registrationParents.get(registration)
                          ?.surface !== capability,
                    ),
                  ),
                  registrationParents: new Map(
                    [...current.registrationParents].filter(
                      ([, parent]) => parent.surface !== capability,
                    ),
                  ),
                  projections: new Set(
                    [...current.projections].filter(
                      (projection) => !removedProjections.has(projection),
                    ),
                  ),
                  projectionParents: new Map(
                    [...current.projectionParents].filter(
                      ([projection]) => !removedProjections.has(projection),
                    ),
                  ),
                }
              }),
            )
            return capability
          }),
        )

      const publishObservation = (
        validate: (current: DiagnosticMailboxState) => boolean,
        makeObservation: (sequence: number) => DiagnosticObservation,
        invalidMessage: string,
      ): Effect.Effect<SurfaceDiagnosticPublicationOutcome> =>
        Effect.uninterruptible(
          Ref.modify(
            state,
            (current): [MailboxPublicationResult, DiagnosticMailboxState] => {
              if (!validate(current)) {
                return [{ _tag: "invalid-capability" }, current]
              }
              if (current.closed) return [{ _tag: "closed" }, current]
              if (!current.active) {
                return [{ _tag: "invalid-capability" }, current]
              }
              if (
                current.sequenceExhausted ||
                current.sequence > limits.sequence
              ) {
                return [
                  { _tag: "counter-exhausted", counter: "sequence" },
                  current,
                ]
              }
              if (!canAdd(current.accepted, 1, limits.accepted)) {
                return [
                  { _tag: "counter-exhausted", counter: "accepted" },
                  current,
                ]
              }

              const full = current.size === current.slots.length
              if (
                full &&
                !canAdd(current.overflowDropped, 1, limits.overflowDropped)
              ) {
                return [
                  {
                    _tag: "counter-exhausted",
                    counter: "overflowDropped",
                  },
                  current,
                ]
              }
              if (
                full &&
                !canAdd(current.droppedBefore, 1, limits.droppedBefore)
              ) {
                return [
                  { _tag: "counter-exhausted", counter: "droppedBefore" },
                  current,
                ]
              }

              const observation = makeObservation(current.sequence)
              const slots = [...current.slots]
              const writeIndex = (current.head + current.size) % slots.length
              slots[writeIndex] = observation
              const sequenceExhausted = current.sequence === limits.sequence
              return [
                { _tag: "accepted" },
                {
                  ...current,
                  sequence: sequenceExhausted
                    ? current.sequence
                    : current.sequence + 1,
                  sequenceExhausted,
                  slots,
                  head: full ? (current.head + 1) % slots.length : current.head,
                  size: full ? current.size : current.size + 1,
                  droppedBefore: full
                    ? current.droppedBefore + 1
                    : current.droppedBefore,
                  accepted: current.accepted + 1,
                  overflowDropped: full
                    ? current.overflowDropped + 1
                    : current.overflowDropped,
                },
              ]
            },
          ).pipe(
            Effect.flatMap(
              (result): Effect.Effect<SurfaceDiagnosticPublicationOutcome> => {
                switch (result._tag) {
                  case "accepted":
                    return Queue.offer(wake, undefined).pipe(Effect.as(result))
                  case "closed":
                    return Effect.succeed(result)
                  case "invalid-capability":
                    return Effect.die(invalidMessage)
                  case "counter-exhausted":
                    return dieCounterExhausted(result.counter)
                  default:
                    return Effect.die(
                      "Unreachable diagnostic publication result.",
                    )
                }
              },
            ),
          ),
        )

      const publish = (
        partition: PartitionDiagnosticCapability | undefined,
        capability: SurfaceScopeDiagnosticCapability,
        event: SurfaceLifecycleDiagnosticEvent,
      ): Effect.Effect<SurfaceDiagnosticPublicationOutcome> =>
        Effect.sync(() => decodeSurfaceLifecycleDiagnosticEvent(event)).pipe(
          Effect.flatMap((decodedEvent) =>
            publishObservation(
              (current) => {
                const parent = current.surfaceParents.get(capability)
                return (
                  current.surfaces.has(capability) &&
                  parent !== undefined &&
                  capability.isChildOf(parent) &&
                  (partition === undefined || parent === partition)
                )
              },
              (sequence) =>
                decodeSurfaceLifecycleDiagnosticEnvelope({
                  version: 1,
                  runtime: application.observation,
                  sequence,
                  redacted: true,
                  event: decodedEvent,
                }),
              "Surface diagnostics require a currently issued local capability.",
            ),
          ),
        )

      const take: DiagnosticConsumer["take"] = Effect.uninterruptibleMask(
        (restore) =>
          Effect.suspend(() =>
            Ref.modify(
              state,
              (current): [MailboxTakeResult, DiagnosticMailboxState] => {
                if (current.size > 0) {
                  if (!canAdd(current.delivered, 1, limits.delivered)) {
                    return [
                      { _tag: "counter-exhausted", counter: "delivered" },
                      current,
                    ]
                  }
                  const observation = current.slots[current.head]
                  if (observation === undefined) {
                    return [
                      { _tag: "counter-exhausted", counter: "delivered" },
                      current,
                    ]
                  }
                  const slots = [...current.slots]
                  slots[current.head] = undefined
                  return [
                    {
                      _tag: "delivery",
                      value: {
                        _tag: "delivery",
                        observation,
                        droppedBefore: current.droppedBefore,
                      },
                    },
                    {
                      ...current,
                      slots,
                      head: (current.head + 1) % slots.length,
                      size: current.size - 1,
                      droppedBefore: 0,
                      delivered: current.delivered + 1,
                    },
                  ]
                }
                if (current.closed) {
                  return [
                    {
                      _tag: "closed",
                      value: {
                        _tag: "closed",
                        acceptedButUndelivered:
                          current.droppedBefore + current.disposalDiscarded,
                      },
                    },
                    current,
                  ]
                }
                return [{ _tag: "waiting" }, current]
              },
            ).pipe(
              Effect.flatMap((result) => {
                switch (result._tag) {
                  case "delivery":
                  case "closed":
                    return Effect.succeed(result.value)
                  case "waiting":
                    return restore(Queue.take(wake)).pipe(Effect.andThen(take))
                  case "counter-exhausted":
                    return dieCounterExhausted(result.counter)
                  default:
                    return Effect.die("Unreachable diagnostic mailbox result.")
                }
              }),
            ),
          ),
      )

      const acquireConsumer = Effect.uninterruptible(
        Ref.modify<DiagnosticMailboxState, ConsumerAcquisitionResult>(
          state,
          (current) => {
            if (current.closed) {
              return [{ _tag: "rejected", reason: "runtime-closed" }, current]
            }
            if (current.consumerAcquired) {
              return [{ _tag: "rejected", reason: "already-acquired" }, current]
            }
            return [
              { _tag: "acquired" },
              { ...current, consumerAcquired: true },
            ]
          },
        ).pipe(
          Effect.flatMap((result) =>
            result._tag === "acquired"
              ? Effect.succeed({ take } satisfies DiagnosticConsumer)
              : Effect.fail(
                  new DiagnosticConsumerUnavailableError({
                    reason: result.reason,
                  }),
                ),
          ),
        ),
      )

      const isIssuedSurface = (
        candidate: RuntimeDiagnosticCapabilityCandidate,
        partition?: PartitionDiagnosticCapability,
      ): Effect.Effect<boolean> =>
        Effect.map(Ref.get(state), (current) => {
          if (
            !current.active ||
            !(candidate instanceof RuntimeIssuedDiagnosticCapability) ||
            !candidate.isKind("surface-scope") ||
            !current.surfaces.has(candidate)
          ) {
            return false
          }
          const parent = current.surfaceParents.get(candidate)
          return (
            parent !== undefined &&
            candidate.isChildOf(parent) &&
            current.partitions.has(parent) &&
            !current.closingPartitions.has(parent) &&
            (partition === undefined || parent === partition)
          )
        })

      const surfacePublicationFor = (
        partition: PartitionDiagnosticCapability,
      ): SurfaceDiagnosticPublication => ({
        issueSurface: issueSurface(partition),
        isIssuedSurface: (candidate) => isIssuedSurface(candidate, partition),
        emitSurfaceActivity: (capability, activity) =>
          publish(partition, capability, {
            _tag: "surface-activity-updated",
            handle: capability.observation,
            activity,
          }),
        emitSurfaceRelease: (capability, reason) =>
          publish(partition, capability, {
            _tag: "surface-released",
            handle: capability.observation,
            reason,
          }),
        emitSurfaceDefect: (capability, origin) =>
          publish(partition, capability, {
            _tag: "surface-defect-contained",
            handle: capability.observation,
            origin,
          }),
      })

      const routeOccurrencePublicationFor = (
        surface: SurfaceScopeDiagnosticCapability,
        owner: RuntimeIdentity,
      ): RouteOccurrenceDiagnosticPublication => {
        const isCurrentParent = (current: DiagnosticMailboxState): boolean => {
          const partition = current.surfaceParents.get(surface)
          return (
            current.surfaces.has(surface) &&
            partition !== undefined &&
            current.partitions.has(partition) &&
            !current.closingPartitions.has(partition)
          )
        }

        const issueOccurrence = Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const occurrenceScope = yield* Scope.Scope
            if (!(yield* Ref.get(state).pipe(Effect.map(isCurrentParent)))) {
              return yield* Effect.die(
                "Route occurrence diagnostics require a current genuine Surface capability.",
              )
            }
            const capability = mintRouteOccurrenceDiagnosticCapability(
              yield* restore(allocator.next),
            )
            const issued = yield* Ref.modify(state, (current) => {
              if (!current.active || !isCurrentParent(current)) {
                return [false, current]
              }
              return [
                true,
                {
                  ...current,
                  routeOccurrences: new Set([
                    ...current.routeOccurrences,
                    capability,
                  ]),
                  routeOccurrenceParents: new Map(
                    current.routeOccurrenceParents,
                  ).set(capability, { surface, owner }),
                },
              ]
            })
            if (!issued) {
              return yield* Effect.die(
                "Route occurrence diagnostics require a current genuine Surface capability.",
              )
            }
            yield* Scope.addFinalizer(
              occurrenceScope,
              Ref.update(state, (current) => {
                const routeOccurrenceParents = new Map(
                  current.routeOccurrenceParents,
                )
                routeOccurrenceParents.delete(capability)
                return {
                  ...current,
                  routeOccurrences: new Set(
                    [...current.routeOccurrences].filter(
                      (currentCapability) => currentCapability !== capability,
                    ),
                  ),
                  routeOccurrenceParents,
                }
              }),
            )
            return capability
          }),
        )

        const isIssuedOccurrence = (
          candidate: RuntimeDiagnosticCapabilityCandidate,
        ) =>
          Effect.map(
            Ref.get(state),
            (current) =>
              candidate instanceof RouteOccurrenceDiagnosticCapability &&
              current.active &&
              current.routeOccurrences.has(candidate) &&
              current.routeOccurrenceParents.get(candidate)?.surface ===
                surface &&
              current.routeOccurrenceParents.get(candidate)?.owner === owner &&
              isCurrentParent(current),
          )

        const publishRouteOccurrence = (
          capability: RouteOccurrenceDiagnosticCapability,
          event: Parameters<typeof decodeRouteOccurrenceDiagnosticEvent>[0],
        ): Effect.Effect<RouteOccurrenceDiagnosticPublicationOutcome> =>
          Effect.sync(() => decodeRouteOccurrenceDiagnosticEvent(event)).pipe(
            Effect.flatMap((decodedEvent) =>
              publishObservation(
                (current) =>
                  current.routeOccurrences.has(capability) &&
                  current.routeOccurrenceParents.get(capability)?.surface ===
                    surface &&
                  current.routeOccurrenceParents.get(capability)?.owner ===
                    owner &&
                  isCurrentParent(current),
                (sequence) =>
                  decodeRouteOccurrenceDiagnosticEnvelope({
                    version: 1,
                    runtime: application.observation,
                    sequence,
                    redacted: true,
                    event: decodedEvent,
                  }),
                "Route occurrence diagnostics require a currently issued local capability and Surface parent.",
              ),
            ),
          )

        const eventFields = (
          capability: RouteOccurrenceDiagnosticCapability,
        ) => ({
          surfaceScope: surface.observation,
          handle: capability.observation,
        })

        return {
          issueOccurrence,
          isIssuedOccurrence,
          emitAdmitted: (capability) =>
            publishRouteOccurrence(capability, {
              _tag: "route-occurrence-admitted",
              ...eventFields(capability),
            }),
          emitReused: (capability) =>
            publishRouteOccurrence(capability, {
              _tag: "route-occurrence-reused",
              ...eventFields(capability),
            }),
          emitReleased: (capability, reason) =>
            publishRouteOccurrence(capability, {
              _tag: "route-occurrence-released",
              ...eventFields(capability),
              reason,
            }),
        }
      }

      const emitRouteOccurrenceReplacementCommitted = (
        previous: RouteOccurrenceDiagnosticCapability,
        successor: RouteOccurrenceDiagnosticCapability,
      ): Effect.Effect<RouteOccurrenceDiagnosticPublicationOutcome> =>
        Effect.gen(function* () {
          const current = yield* Ref.get(state)
          const previousParent = current.routeOccurrenceParents.get(previous)
          const successorParent = current.routeOccurrenceParents.get(successor)
          const previousPartition =
            previousParent === undefined
              ? undefined
              : current.surfaceParents.get(previousParent.surface)
          const successorPartition =
            successorParent === undefined
              ? undefined
              : current.surfaceParents.get(successorParent.surface)
          if (
            !current.routeOccurrences.has(previous) ||
            !current.routeOccurrences.has(successor) ||
            previousParent === undefined ||
            successorParent === undefined ||
            previousPartition === undefined ||
            successorPartition === undefined ||
            previousPartition !== successorPartition ||
            current.closingPartitions.has(previousPartition)
          ) {
            return yield* Effect.die(
              "Route occurrence replacement requires two currently issued local capabilities in one partition.",
            )
          }
          const decodedEvent = decodeRouteOccurrenceDiagnosticEvent({
            _tag: "route-occurrence-replacement-committed",
            previousSurfaceScope: previousParent.surface.observation,
            previousHandle: previous.observation,
            successorSurfaceScope: successorParent.surface.observation,
            successorHandle: successor.observation,
          })
          return yield* publishObservation(
            (latest) => {
              const latestPrevious = latest.routeOccurrenceParents.get(previous)
              const latestSuccessor =
                latest.routeOccurrenceParents.get(successor)
              return (
                latest.routeOccurrences.has(previous) &&
                latest.routeOccurrences.has(successor) &&
                latestPrevious?.surface === previousParent.surface &&
                latestPrevious.owner === previousParent.owner &&
                latestSuccessor?.surface === successorParent.surface &&
                latestSuccessor.owner === successorParent.owner &&
                latest.surfaceParents.get(previousParent.surface) ===
                  previousPartition &&
                latest.surfaceParents.get(successorParent.surface) ===
                  previousPartition &&
                !latest.closingPartitions.has(previousPartition)
              )
            },
            (sequence) =>
              decodeRouteOccurrenceDiagnosticEnvelope({
                version: 1,
                runtime: application.observation,
                sequence,
                redacted: true,
                event: decodedEvent,
              }),
            "Route occurrence replacement requires two currently issued local capabilities in one partition.",
          )
        })

      const emitSurfaceRouteAdmissionRejected = (
        reason: SurfaceAdmissionRejectionReason,
      ): Effect.Effect<RouteOccurrenceDiagnosticPublicationOutcome> => {
        const decodedEvent = decodeRouteOccurrenceDiagnosticEvent({
          _tag: "surface-route-admission-rejected",
          reason,
        })
        return publishObservation(
          (current) => current.closed || current.applications.has(application),
          (sequence) =>
            decodeRouteOccurrenceDiagnosticEnvelope({
              version: 1,
              runtime: application.observation,
              sequence,
              redacted: true,
              event: decodedEvent,
            }),
          "Route admission rejection diagnostics require the local application runtime.",
        )
      }

      const projectionPublicationFor = (
        parent:
          | SurfaceScopeDiagnosticCapability
          | ResourceInstanceDiagnosticCapability,
        owner: RuntimeIdentity,
        definitionId: string,
      ): ProjectionDiagnosticPublication => {
        const isCurrentParent = (current: DiagnosticMailboxState): boolean => {
          if (parent instanceof ResourceInstanceDiagnosticCapability) {
            const resource = current.resourceParents.get(parent)
            return (
              current.resources.has(parent) &&
              resource !== undefined &&
              current.partitions.has(resource.partition) &&
              !current.closingPartitions.has(resource.partition)
            )
          }
          const partition = current.surfaceParents.get(parent)
          return (
            current.surfaces.has(parent) &&
            partition !== undefined &&
            current.partitions.has(partition) &&
            !current.closingPartitions.has(partition)
          )
        }

        const issueInstance = Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const instanceScope = yield* Scope.Scope
            if (!(yield* Ref.get(state).pipe(Effect.map(isCurrentParent)))) {
              return yield* Effect.die(
                "Projection diagnostics require a current genuine parent capability.",
              )
            }
            const capability = mintProjectionInstanceDiagnosticCapability(
              yield* restore(allocator.next),
            )
            const issued = yield* Ref.modify(state, (current) => {
              if (!current.active || !isCurrentParent(current)) {
                return [false, current]
              }
              return [
                true,
                {
                  ...current,
                  projections: new Set([...current.projections, capability]),
                  projectionParents: new Map(current.projectionParents).set(
                    capability,
                    { parent, owner },
                  ),
                },
              ]
            })
            if (!issued) {
              return yield* Effect.die(
                "Projection diagnostics require a current genuine parent capability.",
              )
            }
            yield* Scope.addFinalizer(
              instanceScope,
              Ref.update(state, (current) => {
                const projectionParents = new Map(current.projectionParents)
                projectionParents.delete(capability)
                return {
                  ...current,
                  projections: new Set(
                    [...current.projections].filter(
                      (candidate) => candidate !== capability,
                    ),
                  ),
                  projectionParents,
                }
              }),
            )
            return capability
          }),
        )

        const isIssuedInstance = (
          candidate: RuntimeDiagnosticCapabilityCandidate,
        ) =>
          Effect.map(
            Ref.get(state),
            (current) =>
              candidate instanceof ProjectionInstanceDiagnosticCapability &&
              current.active &&
              current.projections.has(candidate) &&
              current.projectionParents.get(candidate)?.parent === parent &&
              current.projectionParents.get(candidate)?.owner === owner &&
              isCurrentParent(current),
          )

        const publishProjection = (
          capability: ProjectionInstanceDiagnosticCapability,
          event: Parameters<typeof decodeProjectionInstanceDiagnosticEvent>[0],
        ): Effect.Effect<ProjectionDiagnosticPublicationOutcome> =>
          Effect.sync(() =>
            decodeProjectionInstanceDiagnosticEvent(event),
          ).pipe(
            Effect.flatMap((decodedEvent) =>
              publishObservation(
                (current) =>
                  current.projections.has(capability) &&
                  current.projectionParents.get(capability)?.parent ===
                    parent &&
                  current.projectionParents.get(capability)?.owner === owner &&
                  isCurrentParent(current),
                (sequence) =>
                  decodeProjectionInstanceDiagnosticEnvelope({
                    version: 1,
                    runtime: application.observation,
                    sequence,
                    redacted: true,
                    event: decodedEvent,
                  }),
                "Projection diagnostics require a currently issued local capability and parent.",
              ),
            ),
          )

        const eventFields = (
          capability: ProjectionInstanceDiagnosticCapability,
        ) => ({
          parent: parent.observation,
          handle: capability.observation,
          definitionId,
        })

        return {
          definitionId,
          issueInstance,
          isIssuedInstance,
          emitAdmitted: (capability) =>
            publishProjection(capability, {
              _tag: "projection-instance-admitted",
              ...eventFields(capability),
            }),
          emitReleased: (capability, counters: ProjectionDiagnosticCounters) =>
            publishProjection(capability, {
              _tag: "projection-instance-released",
              ...eventFields(capability),
              ...counters,
            }),
        }
      }

      const projectionPublicationForSurface = (
        surface: SurfaceScopeDiagnosticCapability,
        owner: RuntimeIdentity,
        definitionId: string,
      ): ProjectionDiagnosticPublication =>
        projectionPublicationFor(surface, owner, definitionId)

      const resourcePublicationFor = (
        partition: PartitionDiagnosticCapability,
        owner: RuntimeIdentity,
        definitionId: ResourceDefinitionId,
        mode: ResourceDiagnosticMode,
      ): ResourceDiagnosticPublication => {
        const parentFields = Effect.gen(function* () {
          const current = yield* Ref.get(state)
          if (
            !current.active ||
            !current.partitions.has(partition) ||
            current.closingPartitions.has(partition)
          ) {
            return yield* Effect.die(
              "Resource diagnostics require a current partition parent.",
            )
          }
          return {
            partition: partition.observation,
            definitionId,
            mode,
          }
        })

        const issueInstance = Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const instanceScope = yield* Scope.Scope
            yield* parentFields
            const capability = mintResourceInstanceDiagnosticCapability(
              yield* restore(allocator.next),
            )
            const issued = yield* Ref.modify(state, (current) => {
              if (
                !current.active ||
                !current.partitions.has(partition) ||
                current.closingPartitions.has(partition)
              ) {
                return [false, current]
              }
              return [
                true,
                {
                  ...current,
                  resources: new Set([...current.resources, capability]),
                  resourceParents: new Map(current.resourceParents).set(
                    capability,
                    { partition, owner },
                  ),
                },
              ]
            })
            if (!issued) {
              return yield* Effect.die(
                "Resource diagnostics require a current partition parent.",
              )
            }
            yield* Scope.addFinalizer(
              instanceScope,
              Ref.update(state, (current) => {
                const resourceParents = new Map(current.resourceParents)
                resourceParents.delete(capability)
                const removedProjections = new Set(
                  [...current.projections].filter(
                    (projection) =>
                      current.projectionParents.get(projection)?.parent ===
                      capability,
                  ),
                )
                return {
                  ...current,
                  resources: new Set(
                    [...current.resources].filter(
                      (candidate) => candidate !== capability,
                    ),
                  ),
                  resourceParents,
                  projections: new Set(
                    [...current.projections].filter(
                      (projection) => !removedProjections.has(projection),
                    ),
                  ),
                  projectionParents: new Map(
                    [...current.projectionParents].filter(
                      ([projection]) => !removedProjections.has(projection),
                    ),
                  ),
                }
              }),
            )
            return capability
          }),
        )

        const isIssuedInstance = (
          candidate: RuntimeDiagnosticCapabilityCandidate,
        ) =>
          Effect.map(
            Ref.get(state),
            (current) =>
              current.resources.has(candidate) &&
              current.resourceParents.get(candidate)?.partition === partition &&
              current.resourceParents.get(candidate)?.owner === owner,
          )

        const publishResource = (
          capability: ResourceInstanceDiagnosticCapability,
          event: Parameters<typeof decodeResourceInstanceDiagnosticEvent>[0],
          surface?: SurfaceScopeDiagnosticCapability,
        ): Effect.Effect<ResourceDiagnosticPublicationOutcome> =>
          Effect.sync(() => decodeResourceInstanceDiagnosticEvent(event)).pipe(
            Effect.flatMap((decodedEvent) =>
              publishObservation(
                (current) => {
                  const parent = current.resourceParents.get(capability)
                  const resourceCurrent =
                    current.resources.has(capability) &&
                    parent?.partition === partition &&
                    parent.owner === owner &&
                    current.partitions.has(partition) &&
                    !current.closingPartitions.has(partition)
                  if (!resourceCurrent || surface === undefined) {
                    return resourceCurrent
                  }
                  return (
                    current.surfaces.has(surface) &&
                    current.surfaceParents.get(surface) === partition
                  )
                },
                (sequence) =>
                  decodeResourceInstanceDiagnosticEnvelope({
                    version: 1,
                    runtime: application.observation,
                    sequence,
                    redacted: true,
                    event: decodedEvent,
                  }),
                "Resource diagnostics require a currently issued local capability and Surface attribution.",
              ),
            ),
          )

        const eventFields = (
          capability: ResourceInstanceDiagnosticCapability,
        ) =>
          Effect.map(parentFields, (fields) => ({
            ...fields,
            handle: capability.observation,
          }))

        const resource: ResourceDiagnosticPublication = {
          definitionId,
          mode,
          issueInstance,
          isIssuedInstance,
          emitAdmitted: (capability, initiatingSurface) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishResource(
                capability,
                {
                  _tag: "resource-instance-admitted",
                  ...fields,
                  initiatingSurfaceScope: initiatingSurface.observation,
                },
                initiatingSurface,
              ),
            ),
          emitInterestAttached: (capability, surface, counts) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishResource(
                capability,
                {
                  _tag: "resource-interest-attached",
                  ...fields,
                  surfaceScope: surface.observation,
                  ...counts,
                },
                surface,
              ),
            ),
          emitInterestDetached: (capability, surface, counts) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishResource(
                capability,
                {
                  _tag: "resource-interest-detached",
                  ...fields,
                  surfaceScope: surface.observation,
                  ...counts,
                },
                surface,
              ),
            ),
          emitAcquisition: (capability, tag, acquisitionSequence) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishResource(capability, {
                _tag: tag,
                ...fields,
                acquisitionSequence,
              }),
            ),
          emitDefected: (capability) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishResource(capability, {
                _tag: "resource-instance-defected",
                ...fields,
              }),
            ),
          emitReleased: (capability) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishResource(capability, {
                _tag: "resource-instance-released",
                ...fields,
              }),
            ),
        }
        return withResourceProjectionDiagnostics(
          resource,
          (parent, projectionOwner, projectionDefinitionId) =>
            projectionPublicationFor(
              parent,
              projectionOwner,
              projectionDefinitionId,
            ),
        )
      }

      const actionPublicationFor = (
        surface: SurfaceScopeDiagnosticCapability,
        owner: RuntimeIdentity,
        definitionId: ActionDefinitionId,
      ): ActionDiagnosticPublication => {
        const parentFields = Effect.gen(function* () {
          const current = yield* Ref.get(state)
          const partition = current.surfaceParents.get(surface)
          if (
            partition === undefined ||
            !current.active ||
            !current.surfaces.has(surface) ||
            !current.partitions.has(partition) ||
            current.closingPartitions.has(partition)
          ) {
            return yield* Effect.die(
              "Action diagnostics require a current Surface parent.",
            )
          }
          return {
            partition: partition.observation,
            surfaceScope: surface.observation,
            definitionId,
          }
        })

        const issueExecution = Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const executionScope = yield* Scope.Scope
            yield* parentFields
            const capability = mintActionExecutionDiagnosticCapability(
              yield* restore(allocator.next),
            )
            const issued = yield* Ref.modify(state, (current) => {
              const partition = current.surfaceParents.get(surface)
              if (
                !current.active ||
                partition === undefined ||
                !current.surfaces.has(surface) ||
                !current.partitions.has(partition) ||
                current.closingPartitions.has(partition)
              ) {
                return [false, current]
              }
              return [
                true,
                {
                  ...current,
                  actions: new Set([...current.actions, capability]),
                  actionParents: new Map(current.actionParents).set(
                    capability,
                    { surface, owner },
                  ),
                },
              ]
            })
            if (!issued) {
              return yield* Effect.die(
                "Action diagnostics require a current Surface parent.",
              )
            }
            yield* Scope.addFinalizer(
              executionScope,
              Ref.update(state, (current) => {
                const actionParents = new Map(current.actionParents)
                actionParents.delete(capability)
                return {
                  ...current,
                  actions: new Set(
                    [...current.actions].filter(
                      (candidate) => candidate !== capability,
                    ),
                  ),
                  actionParents,
                }
              }),
            )
            return capability
          }),
        )

        const isIssuedExecution = (
          candidate: RuntimeDiagnosticCapabilityCandidate,
        ) =>
          Effect.map(
            Ref.get(state),
            (current) =>
              candidate instanceof ActionExecutionDiagnosticCapability &&
              candidate.isRuntimeMinted &&
              current.actions.has(candidate) &&
              current.actionParents.get(candidate)?.surface === surface &&
              current.actionParents.get(candidate)?.owner === owner,
          )

        const publishAction = (
          capability: ActionExecutionDiagnosticCapability | undefined,
          event: Parameters<typeof decodeActionExecutionDiagnosticEvent>[0],
        ): Effect.Effect<ActionDiagnosticPublicationOutcome> =>
          Effect.sync(() => decodeActionExecutionDiagnosticEvent(event)).pipe(
            Effect.flatMap((decodedEvent) =>
              publishObservation(
                (current) => {
                  const partition = current.surfaceParents.get(surface)
                  if (
                    partition === undefined ||
                    !current.surfaces.has(surface) ||
                    !current.partitions.has(partition) ||
                    current.closingPartitions.has(partition)
                  ) {
                    return false
                  }
                  if (capability === undefined) return true
                  const parent = current.actionParents.get(capability)
                  return (
                    capability.isRuntimeMinted &&
                    current.actions.has(capability) &&
                    parent?.surface === surface &&
                    parent.owner === owner
                  )
                },
                (sequence) =>
                  decodeActionExecutionDiagnosticEnvelope({
                    version: 1,
                    runtime: application.observation,
                    sequence,
                    redacted: true,
                    event: decodedEvent,
                  }),
                "Action diagnostics require a currently issued local capability.",
              ),
            ),
          )

        const eventFields = (capability: ActionExecutionDiagnosticCapability) =>
          Effect.map(parentFields, (fields) => ({
            ...fields,
            handle: capability.observation,
          }))

        return {
          definitionId,
          emitDropped: Effect.flatMap(parentFields, (fields) =>
            publishAction(undefined, {
              _tag: "action-dispatch-dropped",
              ...fields,
            }),
          ),
          issueExecution,
          isIssuedExecution,
          emitAdmitted: (capability) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishAction(capability, {
                _tag: "action-execution-admitted",
                ...fields,
              }),
            ),
          emitStarted: (capability) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishAction(capability, {
                _tag: "action-execution-started",
                ...fields,
              }),
            ),
          emitTerminal: (capability, tag) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishAction(
                capability,
                tag === "action-execution-succeeded" ||
                  tag === "action-execution-expected-failure"
                  ? {
                      _tag: tag,
                      ...fields,
                      definitionDiagnosticsValidated: true,
                    }
                  : { _tag: tag, ...fields },
              ),
            ),
          emitReleased: (capability) =>
            Effect.flatMap(eventFields(capability), (fields) =>
              publishAction(capability, {
                _tag: "action-execution-released",
                ...fields,
              }),
            ),
        }
      }

      const commandRegistrationPublicationFor = (
        surface: SurfaceScopeDiagnosticCapability,
        owner: RuntimeIdentity,
        commandId: CommandDefinitionId,
      ): CommandRegistrationDiagnosticPublication => {
        const parentFields = Effect.gen(function* () {
          const current = yield* Ref.get(state)
          const partition = current.surfaceParents.get(surface)
          if (
            partition === undefined ||
            !current.surfaces.has(surface) ||
            !current.partitions.has(partition) ||
            current.closingPartitions.has(partition)
          ) {
            return yield* Effect.die(
              "Command Registration diagnostics require a current Surface parent.",
            )
          }
          return {
            surfaceScope: surface.observation,
            commandId,
          }
        })

        const issueInstance = Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const instanceScope = yield* Scope.Scope
            yield* parentFields
            const capability = mintRegistrationInstanceDiagnosticCapability(
              yield* restore(allocator.next),
            )
            const issued = yield* Ref.modify(state, (current) => {
              const partition = current.surfaceParents.get(surface)
              if (
                !current.active ||
                partition === undefined ||
                !current.surfaces.has(surface) ||
                !current.partitions.has(partition) ||
                current.closingPartitions.has(partition)
              ) {
                return [false, current]
              }
              return [
                true,
                {
                  ...current,
                  registrations: new Set([
                    ...current.registrations,
                    capability,
                  ]),
                  registrationParents: new Map(current.registrationParents).set(
                    capability,
                    { surface, owner },
                  ),
                },
              ]
            })
            if (!issued) {
              return yield* Effect.die(
                "Command Registration diagnostics require a current Surface parent.",
              )
            }
            yield* Scope.addFinalizer(
              instanceScope,
              Ref.update(state, (current) => {
                const registrationParents = new Map(current.registrationParents)
                registrationParents.delete(capability)
                return {
                  ...current,
                  registrations: new Set(
                    [...current.registrations].filter(
                      (candidate) => candidate !== capability,
                    ),
                  ),
                  registrationParents,
                }
              }),
            )
            return capability
          }),
        )

        const isIssuedInstance = (
          candidate: RuntimeDiagnosticCapabilityCandidate,
        ) =>
          Effect.map(
            Ref.get(state),
            (current) =>
              candidate instanceof RegistrationInstanceDiagnosticCapability &&
              current.registrations.has(candidate) &&
              current.registrationParents.get(candidate)?.surface === surface &&
              current.registrationParents.get(candidate)?.owner === owner,
          )

        const publishRegistration = (
          capability: RegistrationInstanceDiagnosticCapability,
          tag:
            | "command-registration-admitted"
            | "command-registration-updated"
            | "command-registration-released",
        ): Effect.Effect<CommandRegistrationDiagnosticPublicationOutcome> =>
          Effect.flatMap(parentFields, (fields) =>
            Effect.sync(() =>
              decodeCommandRegistrationDiagnosticEvent({
                _tag: tag,
                ...fields,
                handle: capability.observation,
              }),
            ).pipe(
              Effect.flatMap((event) =>
                publishObservation(
                  (current) => {
                    const partition = current.surfaceParents.get(surface)
                    const parent = current.registrationParents.get(capability)
                    return (
                      partition !== undefined &&
                      current.surfaces.has(surface) &&
                      current.partitions.has(partition) &&
                      !current.closingPartitions.has(partition) &&
                      current.registrations.has(capability) &&
                      parent?.surface === surface &&
                      parent.owner === owner
                    )
                  },
                  (sequence) =>
                    decodeCommandRegistrationDiagnosticEnvelope({
                      version: 1,
                      runtime: application.observation,
                      sequence,
                      redacted: true,
                      event,
                    }),
                  "Command Registration diagnostics require a currently issued local capability.",
                ),
              ),
            ),
          )

        return {
          commandId,
          issueInstance,
          isIssuedInstance,
          emitAdmitted: (capability) =>
            publishRegistration(capability, "command-registration-admitted"),
          emitUpdated: (capability) =>
            publishRegistration(capability, "command-registration-updated"),
          emitReleased: (capability) =>
            publishRegistration(capability, "command-registration-released"),
        }
      }

      const emitCommandRegistrationConflict = (
        conflict: CommandRegistrationConflict,
      ): Effect.Effect<CommandRegistrationDiagnosticPublicationOutcome> =>
        Effect.sync(() =>
          decodeCommandRegistrationDiagnosticEvent({
            _tag: "command-registration-conflicted",
            conflict,
          }),
        ).pipe(
          Effect.flatMap((event) =>
            publishObservation(
              (current) => current.active,
              (sequence) =>
                decodeCommandRegistrationDiagnosticEnvelope({
                  version: 1,
                  runtime: application.observation,
                  sequence,
                  redacted: true,
                  event,
                }),
              "Command Registration diagnostics require an active local runtime.",
            ),
          ),
        )

      const runtime: DiagnosticRuntime = {
        application,
        issuePartition,
        surfacePublicationFor,
        routeOccurrencePublicationFor,
        emitRouteOccurrenceReplacementCommitted,
        emitSurfaceRouteAdmissionRejected,
        resourcePublicationFor,
        projectionPublicationForSurface,
        actionPublicationFor,
        commandRegistrationPublicationFor,
        emitCommandRegistrationConflict,
        isIssuedApplication: (candidate) =>
          Effect.map(
            Ref.get(state),
            (current) =>
              current.active &&
              candidate instanceof RuntimeIssuedDiagnosticCapability &&
              candidate.isKind("application-runtime") &&
              current.applications.has(candidate),
          ),
        isIssuedPartition: isCurrentPartition,
        isIssuedSurface,
        emitSurfaceActivity: (capability, activity) =>
          publish(undefined, capability, {
            _tag: "surface-activity-updated",
            handle: capability.observation,
            activity,
          }),
        emitSurfaceRelease: (capability, reason) =>
          publish(undefined, capability, {
            _tag: "surface-released",
            handle: capability.observation,
            reason,
          }),
        emitSurfaceDefect: (capability, origin) =>
          publish(undefined, capability, {
            _tag: "surface-defect-contained",
            handle: capability.observation,
            origin,
          }),
        acquireConsumer,
        health: Ref.get(state).pipe(Effect.map(toHealth)),
      }

      return { limits, runtime, state, wake }
    }),
    ({ limits, state, wake }) =>
      Effect.uninterruptible(
        Ref.modify(
          state,
          (current): [MailboxCloseResult, DiagnosticMailboxState] => {
            if (current.closed) return [{ _tag: "closed" }, current]
            if (
              !canAdd(
                current.disposalDiscarded,
                current.size,
                limits.disposalDiscarded,
              )
            ) {
              return [
                {
                  _tag: "counter-exhausted",
                  counter: "disposalDiscarded",
                },
                {
                  ...current,
                  active: false,
                  closed: true,
                },
              ]
            }
            return [
              { _tag: "closed" },
              {
                ...current,
                active: false,
                slots: emptySlots(current.slots.length),
                head: 0,
                size: 0,
                disposalDiscarded: current.disposalDiscarded + current.size,
                closed: true,
              },
            ]
          },
        ).pipe(
          Effect.flatMap((result) =>
            Queue.offer(wake, undefined).pipe(
              Effect.andThen(
                result._tag === "counter-exhausted"
                  ? dieCounterExhausted(result.counter)
                  : Effect.void,
              ),
            ),
          ),
        ),
      ),
  ).pipe(Effect.map(({ runtime }) => runtime))

export const makeDiagnosticRuntime = (
  allocator: DiagnosticLocalIdAllocator,
): Effect.Effect<DiagnosticRuntime, never, Scope.Scope> =>
  makeDiagnosticRuntimeInternal(allocator)
