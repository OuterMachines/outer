import { type Option, type Schema } from "effect"

import {
  type SurfaceActivity,
  type SurfaceDefinition,
  type SurfaceDefinitionId,
  type SurfaceDetachedResidence,
  type SurfaceOccurrenceKey,
  type SurfaceRendererKey,
} from "#contracts/surface"

export const SurfaceRendererRegistrationTypeId: unique symbol = Symbol(
  "@outer/constellation/SurfaceRendererRegistration",
)

export interface SurfaceRendererRegistration<
  Definition extends SurfaceDefinition = SurfaceDefinition,
> {
  readonly [SurfaceRendererRegistrationTypeId]: typeof SurfaceRendererRegistrationTypeId
  readonly definition: Definition
  readonly key: SurfaceRendererKey
  readonly detachedResidence: SurfaceDetachedResidence
}

export const SurfaceCatalogTypeId: unique symbol = Symbol(
  "@outer/constellation/SurfaceCatalog",
)

export interface SurfaceCatalog {
  readonly [SurfaceCatalogTypeId]: typeof SurfaceCatalogTypeId
  readonly definitions: ReadonlyArray<SurfaceDefinition>
  readonly registrations: ReadonlyArray<SurfaceRendererRegistration>
  readonly lookupDefinition: (identity: {
    readonly id: SurfaceDefinitionId
    readonly version: 1
  }) => Option.Option<SurfaceDefinition>
  readonly lookupRegistration: (identity: {
    readonly definitionId: SurfaceDefinitionId
    readonly version: 1
    readonly key: SurfaceRendererKey
  }) => Option.Option<SurfaceRendererRegistration>
}

export interface SurfaceCatalogConstructor {
  (input: {
    readonly definitions: ReadonlyArray<SurfaceDefinition>
    readonly registrations: ReadonlyArray<SurfaceRendererRegistration>
  }): SurfaceCatalog
}

export const AdmittedSurfaceInstanceTypeId: unique symbol = Symbol(
  "@outer/constellation/AdmittedSurfaceInstance",
)

export interface AdmittedSurfaceInstance {
  readonly [AdmittedSurfaceInstanceTypeId]: typeof AdmittedSurfaceInstanceTypeId
}

export interface SurfaceBindingInput<
  Definition extends SurfaceDefinition = SurfaceDefinition,
> {
  readonly input: Definition["input"]["Type"]
}

export interface SurfaceAdmissionRequest<
  Definition extends SurfaceDefinition = SurfaceDefinition,
> {
  readonly previous?: AdmittedSurfaceInstance
  readonly definition: Definition
  readonly input: Schema.Codec.Encoded<Definition["input"]>
  readonly occurrenceKey: SurfaceOccurrenceKey
  readonly rendererKey: SurfaceRendererKey
  readonly activity: SurfaceActivity
}
