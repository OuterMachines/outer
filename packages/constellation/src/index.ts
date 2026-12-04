import type { Schema } from "effect"

import type { ProductReadFamilyCatalog as ProductReadFamilyCatalogContract } from "#contracts/product-read-family"
import type { Projection, ProjectionSnapshot } from "#contracts/projection"
import { ProductReadFamilyCatalog as ProductReadFamilyCatalogDefinition } from "#definitions/product-read-family"
import { useProjection as useProjectionImplementation } from "#internal/use-projection"

export {
  type ConstellationApplication,
  type ConstellationDiagnosticCorrelation,
  type ConstellationHost,
  type ConstellationPartitionBinding,
  type ConstellationPartitionProducer,
  type SurfaceAdmissionRejected,
  SurfaceAdmissionRejectedSchema,
  type SurfaceAdmissionRejectionReason,
  SurfaceAdmissionRejectionReasonSchema,
  type SurfaceRouteAdmission,
  SurfaceRouteAdmissionSchema,
} from "#contracts/application"

export {
  type ActionConcurrencyPolicy,
  ActionConcurrencyPolicySchema,
  type ActionDefinition,
  type ActionDefinitionId,
  ActionDefinitionIdSchema,
  type ActionExecutionId,
  ActionExecutionIdSchema,
  type ActionExecutionState,
  ActionExecutionStateSchema,
} from "#contracts/action"
export * from "#contracts/diagnostics"
export {
  type FormModelDefinition,
  type FormModelDefinitionId,
  FormModelDefinitionIdSchema,
  type FormModelDraftDeclaration,
} from "#contracts/form-model"
export * from "#contracts/partition"
export {
  type Projection,
  type ProjectionSnapshot,
  ProjectionSnapshotSchema,
} from "#contracts/projection"
export {
  type ProductReadFamilyContribution,
  type ProductReadFamilyDependencyIndexId,
  ProductReadFamilyDependencyIndexIdSchema,
  type ProductReadFamilyDefinition,
  type ProductReadFamilyDefinitionId,
  ProductReadFamilyDefinitionIdSchema,
  type ProductReadFamilyIndexedSource,
  type ProductReadFamilyReadState,
  ProductReadFamilyReadStateSchema,
} from "#contracts/product-read-family"
export {
  type CommandDefinition,
  type CommandDefinitionId,
  CommandDefinitionIdSchema,
} from "#contracts/registration"
export {
  type ResourceDefinition,
  type ResourceDefinitionId,
  ResourceDefinitionIdSchema,
  type ResourceObserverPublisher,
  type ResourceState,
  ResourceStateSchema,
} from "#contracts/resource"
export {
  type SemanticNode,
  type SemanticObservation,
  SemanticObservationSchema,
} from "#contracts/semantic-observation"
export {
  type SurfaceActionDescriptor,
  type SurfaceActivity,
  SurfaceActivitySchema,
  type SurfaceDefinition,
  type SurfaceDefinitionId,
  SurfaceDefinitionIdSchema,
  type SurfaceDetachedResidence,
  SurfaceDetachedResidenceSchema,
  type SurfaceOccurrenceKey,
  SurfaceOccurrenceKeySchema,
  type SurfaceReleaseReason,
  SurfaceReleaseReasonSchema,
  type SurfaceRendererKey,
  SurfaceRendererKeySchema,
  type SurfaceRendererKind,
  SurfaceRendererKindSchema,
  type SurfaceRendererRegistrationId,
  SurfaceRendererRegistrationIdSchema,
  type SurfaceRequiredCapabilityDescriptor,
  type SurfaceRequiredCapabilityId,
  SurfaceRequiredCapabilityIdSchema,
  type SurfaceResidence,
  SurfaceResidenceSchema,
  type SurfaceSemanticDescriptor,
  type SurfaceSyntheticFixtureDescriptor,
  type SurfaceSyntheticFixtureId,
  SurfaceSyntheticFixtureIdSchema,
} from "#contracts/surface"
export {
  type AdmittedSurfaceInstance,
  type SurfaceBindingInput,
  type SurfaceRendererRegistration,
} from "#contracts/surface-admission"
export {
  type ViewStateDefinition,
  type ViewStateDefinitionId,
  ViewStateDefinitionIdSchema,
} from "#contracts/view-state"
export { ViewState } from "#definitions/view-state"
export { Action } from "#definitions/action"
export { Command } from "#definitions/command"
export { FormModel } from "#definitions/form-model"
export {
  ProductReadFamily,
  ProductReadFamilyDependency,
} from "#definitions/product-read-family"
export type ProductReadFamilyCatalog = ProductReadFamilyCatalogContract
export const ProductReadFamilyCatalog = ProductReadFamilyCatalogDefinition
export { Resource } from "#definitions/resource"
export { Surface } from "#definitions/surface"
export { SurfaceCatalog } from "#definitions/surface-catalog"
export { makeConstellationHost } from "#application"

type PublicProjectionCodec = Schema.Codec<unknown, unknown> & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}

export const useProjection: <Value extends PublicProjectionCodec, Selected>(
  projection: Projection<Value>,
  selector: (snapshot: ProjectionSnapshot<Value>) => Selected,
  equals?: (previous: Selected, next: Selected) => boolean,
) => Selected = useProjectionImplementation
