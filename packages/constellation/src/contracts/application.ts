import type { Effect, Layer, Option } from "effect"
import { Schema } from "effect"

import type {
  ApplicationRuntimeDiagnosticHandle,
  PartitionDiagnosticHandle,
  SurfaceScopeDiagnosticHandle,
} from "#contracts/diagnostics"
import type { PartitionIdentity } from "#contracts/partition"
import { PartitionIdentitySchema } from "#contracts/partition"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import {
  SurfaceActivitySchema,
  SurfaceDefinitionIdSchema,
  SurfaceOccurrenceKeySchema,
  SurfaceRendererKeySchema,
  type SurfaceResidence,
} from "#contracts/surface"

export const SurfaceRouteAdmissionSchema = Schema.Struct({
  partitionIdentity: PartitionIdentitySchema,
  definitionId: SurfaceDefinitionIdSchema,
  definitionVersion: Schema.Literal(1),
  input: Schema.Unknown,
  occurrenceKey: SurfaceOccurrenceKeySchema,
  rendererKey: SurfaceRendererKeySchema,
  activity: SurfaceActivitySchema,
})
export type SurfaceRouteAdmission = Schema.Schema.Type<
  typeof SurfaceRouteAdmissionSchema
>

export const SurfaceAdmissionRejectionReasonSchema = Schema.Literals([
  "route-invalid",
  "application-closed",
  "partition-not-current",
  "catalog-miss",
  "previous-not-current",
  "detached-residence-forbidden",
  "occurrence-conflict",
  "admission-closed",
])
export type SurfaceAdmissionRejectionReason = Schema.Schema.Type<
  typeof SurfaceAdmissionRejectionReasonSchema
>

export const SurfaceAdmissionRejectedSchema = Schema.TaggedStruct(
  "SurfaceAdmissionRejected",
  {
    reason: SurfaceAdmissionRejectionReasonSchema,
    redacted: Schema.Literal(true),
  },
)
export type SurfaceAdmissionRejected = Schema.Schema.Type<
  typeof SurfaceAdmissionRejectedSchema
>

export const ConstellationApplicationTypeId: unique symbol = Symbol(
  "@outer/constellation/ConstellationApplication",
)
export interface ConstellationApplication {
  readonly [ConstellationApplicationTypeId]: typeof ConstellationApplicationTypeId
}

export interface ConstellationPartitionBinding<Services, PartitionError> {
  // oxlint-disable-next-line typescript-eslint/no-unnecessary-type-arguments -- The ratified public signature explicitly closes the returned Layer environment.
  readonly layer: Layer.Layer<Services, PartitionError, never>
  // oxlint-disable-next-line typescript-eslint/no-unnecessary-type-arguments -- The ratified public signature explicitly closes retirement over the producer's outer requirements.
  readonly retire: Effect.Effect<void, PartitionError, never>
}

export type ConstellationPartitionProducer<
  Services,
  PartitionError,
  Requirements,
> = (
  identity: PartitionIdentity,
) => Effect.Effect<
  ConstellationPartitionBinding<Services, PartitionError>,
  PartitionError,
  Requirements
>

export interface ConstellationDiagnosticCorrelation {
  readonly application: Effect.Effect<
    Option.Option<ApplicationRuntimeDiagnosticHandle>
  >
  readonly currentPartition: Effect.Effect<
    Option.Option<PartitionDiagnosticHandle>
  >
  readonly surface: (
    instance: AdmittedSurfaceInstance,
  ) => Effect.Effect<Option.Option<SurfaceScopeDiagnosticHandle>>
}

export const ConstellationHostTypeId: unique symbol = Symbol(
  "@outer/constellation/ConstellationHost",
)
export interface ConstellationHost<
  PartitionError = never,
  Requirements = never,
> {
  readonly [ConstellationHostTypeId]: typeof ConstellationHostTypeId
  readonly application: ConstellationApplication
  readonly diagnosticCorrelation: ConstellationDiagnosticCorrelation
  readonly replacePartition: (
    identity: PartitionIdentity,
  ) => Effect.Effect<void, PartitionError, Requirements>
  readonly releasePartition: Effect.Effect<void, PartitionError>
  // oxlint-disable-next-line typescript-eslint/no-unnecessary-type-parameters -- The Host intentionally accepts caller-shaped routes; the runtime owns strict SurfaceRouteAdmission Schema decoding.
  readonly admitSurface: <Route>(
    route: Route,
    previous?: AdmittedSurfaceInstance,
  ) => Effect.Effect<AdmittedSurfaceInstance, SurfaceAdmissionRejected>
  readonly releaseSurface: (
    instance: AdmittedSurfaceInstance,
  ) => Effect.Effect<SurfaceResidence>
}
