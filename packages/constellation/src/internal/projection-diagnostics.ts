import { Effect, Schema, Scope } from "effect"

import {
  type DiagnosticLocalId,
  DiagnosticLocalIdSchema,
  ProjectionInstanceDiagnosticHandleSchema,
  SurfaceScopeDiagnosticHandleSchema,
} from "#contracts/diagnostics"
import type { ResourceDiagnosticPublication } from "#internal/resource-diagnostics"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import {
  type ResourceInstanceDiagnosticCapability,
  ResourceInstanceDiagnosticHandleSchema,
} from "#internal/resource-diagnostics"

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

const ProjectionDiagnosticParentSchema = Schema.Union([
  SurfaceScopeDiagnosticHandleSchema,
  ResourceInstanceDiagnosticHandleSchema,
])

export interface ProjectionDiagnosticCounters {
  readonly publicationCount: number
  readonly listenerRosterCount: number
  readonly listenerNotifiedCount: number
  readonly listenerSkippedCount: number
  readonly evaluations: number
  readonly initializations: number
  readonly invalidations: number
  readonly suppressions: number
  readonly defects: number
}

const ProjectionDiagnosticCounterFields = {
  publicationCount: NonNegativeSafeIntegerSchema,
  listenerRosterCount: NonNegativeSafeIntegerSchema,
  listenerNotifiedCount: NonNegativeSafeIntegerSchema,
  listenerSkippedCount: NonNegativeSafeIntegerSchema,
  evaluations: NonNegativeSafeIntegerSchema,
  initializations: NonNegativeSafeIntegerSchema,
  invalidations: NonNegativeSafeIntegerSchema,
  suppressions: NonNegativeSafeIntegerSchema,
  defects: NonNegativeSafeIntegerSchema,
}

const projectionDiagnosticCountersFilter = Schema.makeFilter(
  (counters: ProjectionDiagnosticCounters) => {
    if (
      counters.listenerRosterCount !==
      counters.listenerNotifiedCount + counters.listenerSkippedCount
    ) {
      return "Projection listener accounting must conserve the captured roster."
    }
    if (
      counters.evaluations !==
      counters.initializations +
        counters.invalidations +
        counters.suppressions +
        counters.defects
    ) {
      return "Projection selector accounting must conserve evaluations."
    }
    return undefined
  },
)

const ProjectionInstanceDiagnosticFields = {
  parent: ProjectionDiagnosticParentSchema,
  handle: ProjectionInstanceDiagnosticHandleSchema,
  definitionId: Schema.String,
}

export const ProjectionInstanceDiagnosticEventSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("projection-instance-admitted"),
    ...ProjectionInstanceDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("projection-instance-released"),
    ...ProjectionInstanceDiagnosticFields,
    ...ProjectionDiagnosticCounterFields,
  }).check(projectionDiagnosticCountersFilter),
])

const ProjectionInstanceDiagnosticCapabilityMint = Object.freeze({})

export class ProjectionInstanceDiagnosticCapability {
  constructor(
    mint: typeof ProjectionInstanceDiagnosticCapabilityMint,
    readonly observation: Schema.Schema.Type<
      typeof ProjectionInstanceDiagnosticHandleSchema
    >,
  ) {
    if (mint !== ProjectionInstanceDiagnosticCapabilityMint) {
      throw new TypeError(
        "Projection diagnostic capabilities require the application runtime mint.",
      )
    }
  }
}

export const mintProjectionInstanceDiagnosticCapability = (
  localId: DiagnosticLocalId,
): ProjectionInstanceDiagnosticCapability =>
  new ProjectionInstanceDiagnosticCapability(
    ProjectionInstanceDiagnosticCapabilityMint,
    Object.freeze({
      kind: "projection-instance",
      localId: Schema.decodeUnknownSync(DiagnosticLocalIdSchema)(localId),
    }),
  )

export type ProjectionDiagnosticPublicationOutcome =
  | { readonly _tag: "accepted" }
  | { readonly _tag: "closed" }

export interface ProjectionDiagnosticCapabilityCandidate {
  readonly kind?: unknown
  readonly observation?: unknown
}

export interface ProjectionDiagnosticPublication {
  readonly definitionId: string
  readonly issueInstance: Effect.Effect<
    ProjectionInstanceDiagnosticCapability,
    never,
    Scope.Scope
  >
  readonly isIssuedInstance: (
    candidate: ProjectionDiagnosticCapabilityCandidate,
  ) => Effect.Effect<boolean>
  readonly emitAdmitted: (
    capability: ProjectionInstanceDiagnosticCapability,
  ) => Effect.Effect<ProjectionDiagnosticPublicationOutcome>
  readonly emitReleased: (
    capability: ProjectionInstanceDiagnosticCapability,
    counters: ProjectionDiagnosticCounters,
  ) => Effect.Effect<ProjectionDiagnosticPublicationOutcome>
}

type MakeProjectionPublication = (
  parent: ResourceInstanceDiagnosticCapability,
  owner: RuntimeIdentity,
  definitionId: string,
) => ProjectionDiagnosticPublication

const ResourceProjectionDiagnosticPublicationMint = Object.freeze({})

class ResourceProjectionDiagnosticPublication implements ResourceDiagnosticPublication {
  readonly definitionId: ResourceDiagnosticPublication["definitionId"]
  readonly mode: ResourceDiagnosticPublication["mode"]
  readonly issueInstance: ResourceDiagnosticPublication["issueInstance"]
  readonly isIssuedInstance: ResourceDiagnosticPublication["isIssuedInstance"]
  readonly emitAdmitted: ResourceDiagnosticPublication["emitAdmitted"]
  readonly emitInterestAttached: ResourceDiagnosticPublication["emitInterestAttached"]
  readonly emitInterestDetached: ResourceDiagnosticPublication["emitInterestDetached"]
  readonly emitAcquisition: ResourceDiagnosticPublication["emitAcquisition"]
  readonly emitDefected: ResourceDiagnosticPublication["emitDefected"]
  readonly emitReleased: ResourceDiagnosticPublication["emitReleased"]

  readonly #isIssuedResourceInstance: ResourceDiagnosticPublication["isIssuedInstance"]
  readonly #makeProjectionPublication: MakeProjectionPublication

  constructor(
    mint: typeof ResourceProjectionDiagnosticPublicationMint,
    resource: ResourceDiagnosticPublication,
    makeProjectionPublication: MakeProjectionPublication,
  ) {
    if (mint !== ResourceProjectionDiagnosticPublicationMint) {
      throw new TypeError(
        "Resource Projection diagnostic publications require the application runtime mint.",
      )
    }
    this.definitionId = resource.definitionId
    this.mode = resource.mode
    this.issueInstance = resource.issueInstance
    this.isIssuedInstance = resource.isIssuedInstance
    this.emitAdmitted = resource.emitAdmitted
    this.emitInterestAttached = resource.emitInterestAttached
    this.emitInterestDetached = resource.emitInterestDetached
    this.emitAcquisition = resource.emitAcquisition
    this.emitDefected = resource.emitDefected
    this.emitReleased = resource.emitReleased
    this.#isIssuedResourceInstance = resource.isIssuedInstance
    this.#makeProjectionPublication = makeProjectionPublication
  }

  projectionFor(
    parent: ResourceInstanceDiagnosticCapability,
    owner: RuntimeIdentity,
    definitionId: string,
  ): ProjectionDiagnosticPublication {
    const publication = this.#makeProjectionPublication(
      parent,
      owner,
      definitionId,
    )
    const requireCurrentParent = Effect.flatMap(
      this.#isIssuedResourceInstance(parent),
      (issued) =>
        issued
          ? Effect.void
          : Effect.die(
              "Resource-owned Projection diagnostics require the exact current Resource parent.",
            ),
    )

    return {
      definitionId: publication.definitionId,
      issueInstance: Effect.andThen(
        requireCurrentParent,
        publication.issueInstance,
      ),
      isIssuedInstance: (candidate) =>
        Effect.flatMap(this.#isIssuedResourceInstance(parent), (issued) =>
          issued
            ? publication.isIssuedInstance(candidate)
            : Effect.succeed(false),
        ),
      emitAdmitted: (capability) =>
        Effect.andThen(
          requireCurrentParent,
          publication.emitAdmitted(capability),
        ),
      emitReleased: (capability, counters) =>
        Effect.andThen(
          requireCurrentParent,
          publication.emitReleased(capability, counters),
        ),
    }
  }
}

export const withResourceProjectionDiagnostics = (
  resource: ResourceDiagnosticPublication,
  makeProjectionPublication: MakeProjectionPublication,
): ResourceDiagnosticPublication =>
  new ResourceProjectionDiagnosticPublication(
    ResourceProjectionDiagnosticPublicationMint,
    resource,
    makeProjectionPublication,
  )

export const projectionDiagnosticsForResource = (
  resource: ResourceDiagnosticPublication,
  parent: ResourceInstanceDiagnosticCapability,
  owner: RuntimeIdentity,
  definitionId: string,
): ProjectionDiagnosticPublication => {
  if (!(resource instanceof ResourceProjectionDiagnosticPublication)) {
    throw new TypeError(
      "Resource-owned Projection diagnostics require genuine runtime custody.",
    )
  }
  return resource.projectionFor(parent, owner, definitionId)
}
