import { Effect, Schema, Scope } from "effect"

import {
  type ResourceDefinitionId,
  ResourceDefinitionIdSchema,
} from "#contracts/resource"
import {
  type DiagnosticLocalId,
  DiagnosticLocalIdSchema,
  PartitionDiagnosticHandleSchema,
  SurfaceScopeDiagnosticHandleSchema,
} from "#contracts/diagnostics"
import type { SurfaceScopeDiagnosticCapability } from "#internal/diagnostic-runtime"

export const ResourceInstanceDiagnosticHandleSchema = Schema.Struct({
  kind: Schema.Literal("resource-instance"),
  localId: DiagnosticLocalIdSchema,
})
type ResourceInstanceDiagnosticHandle = Schema.Schema.Type<
  typeof ResourceInstanceDiagnosticHandleSchema
>

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)
const PositiveSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

export const ResourceDiagnosticModeSchema = Schema.Literals([
  "request",
  "observer",
])
export type ResourceDiagnosticMode = Schema.Schema.Type<
  typeof ResourceDiagnosticModeSchema
>

const ResourceInstanceDiagnosticFields = {
  partition: PartitionDiagnosticHandleSchema,
  handle: ResourceInstanceDiagnosticHandleSchema,
  definitionId: ResourceDefinitionIdSchema,
  mode: ResourceDiagnosticModeSchema,
}

const ResourceInterestDiagnosticFields = {
  ...ResourceInstanceDiagnosticFields,
  surfaceScope: SurfaceScopeDiagnosticHandleSchema,
  surfaceInterestCountAfter: NonNegativeSafeIntegerSchema,
  totalInterestCountAfter: NonNegativeSafeIntegerSchema,
}

const ResourceAcquisitionDiagnosticFields = {
  ...ResourceInstanceDiagnosticFields,
  acquisitionSequence: PositiveSafeIntegerSchema,
}

export const ResourceInstanceDiagnosticEventSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("resource-instance-admitted"),
    ...ResourceInstanceDiagnosticFields,
    initiatingSurfaceScope: SurfaceScopeDiagnosticHandleSchema,
  }),
  Schema.Struct({
    _tag: Schema.Literal("resource-interest-attached"),
    ...ResourceInterestDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("resource-interest-detached"),
    ...ResourceInterestDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("resource-acquisition-started"),
    ...ResourceAcquisitionDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("resource-acquisition-succeeded"),
    ...ResourceAcquisitionDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("resource-acquisition-expected-failure"),
    ...ResourceAcquisitionDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("resource-acquisition-interrupted"),
    ...ResourceAcquisitionDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("resource-instance-defected"),
    ...ResourceInstanceDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("resource-instance-released"),
    ...ResourceInstanceDiagnosticFields,
  }),
])

const ResourceInstanceDiagnosticCapabilityMint = Object.freeze({})

export class ResourceInstanceDiagnosticCapability {
  constructor(
    mint: typeof ResourceInstanceDiagnosticCapabilityMint,
    readonly observation: ResourceInstanceDiagnosticHandle,
  ) {
    if (mint !== ResourceInstanceDiagnosticCapabilityMint) {
      throw new TypeError(
        "Resource diagnostic capabilities require the application runtime mint.",
      )
    }
  }
}

export const mintResourceInstanceDiagnosticCapability = (
  localId: DiagnosticLocalId,
): ResourceInstanceDiagnosticCapability =>
  new ResourceInstanceDiagnosticCapability(
    ResourceInstanceDiagnosticCapabilityMint,
    Object.freeze({ kind: "resource-instance", localId }),
  )

export type ResourceDiagnosticPublicationOutcome =
  | { readonly _tag: "accepted" }
  | { readonly _tag: "closed" }

export type ResourceAcquisitionDiagnosticTag =
  | "resource-acquisition-started"
  | "resource-acquisition-succeeded"
  | "resource-acquisition-expected-failure"
  | "resource-acquisition-interrupted"

export interface ResourceDiagnosticCapabilityCandidate {
  readonly kind?: unknown
  readonly observation?: unknown
}

export interface ResourceInterestDiagnosticCounts {
  readonly surfaceInterestCountAfter: number
  readonly totalInterestCountAfter: number
}

export interface ResourceDiagnosticPublication {
  readonly definitionId: ResourceDefinitionId
  readonly mode: ResourceDiagnosticMode
  readonly issueInstance: Effect.Effect<
    ResourceInstanceDiagnosticCapability,
    never,
    Scope.Scope
  >
  readonly isIssuedInstance: (
    candidate: ResourceDiagnosticCapabilityCandidate,
  ) => Effect.Effect<boolean>
  readonly emitAdmitted: (
    capability: ResourceInstanceDiagnosticCapability,
    initiatingSurface: SurfaceScopeDiagnosticCapability,
  ) => Effect.Effect<ResourceDiagnosticPublicationOutcome>
  readonly emitInterestAttached: (
    capability: ResourceInstanceDiagnosticCapability,
    surface: SurfaceScopeDiagnosticCapability,
    counts: ResourceInterestDiagnosticCounts,
  ) => Effect.Effect<ResourceDiagnosticPublicationOutcome>
  readonly emitInterestDetached: (
    capability: ResourceInstanceDiagnosticCapability,
    surface: SurfaceScopeDiagnosticCapability,
    counts: ResourceInterestDiagnosticCounts,
  ) => Effect.Effect<ResourceDiagnosticPublicationOutcome>
  readonly emitAcquisition: (
    capability: ResourceInstanceDiagnosticCapability,
    tag: ResourceAcquisitionDiagnosticTag,
    acquisitionSequence: number,
  ) => Effect.Effect<ResourceDiagnosticPublicationOutcome>
  readonly emitDefected: (
    capability: ResourceInstanceDiagnosticCapability,
  ) => Effect.Effect<ResourceDiagnosticPublicationOutcome>
  readonly emitReleased: (
    capability: ResourceInstanceDiagnosticCapability,
  ) => Effect.Effect<ResourceDiagnosticPublicationOutcome>
}
