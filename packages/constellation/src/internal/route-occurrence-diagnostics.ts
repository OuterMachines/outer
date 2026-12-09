import { Effect, Schema, Scope } from "effect"

import {
  type DiagnosticLocalId,
  DiagnosticLocalIdSchema,
  RouteOccurrenceDiagnosticHandleSchema,
  SurfaceScopeDiagnosticHandleSchema,
} from "#contracts/diagnostics"
import { SurfaceAdmissionRejectionReasonSchema } from "#contracts/application"
import { SurfaceReleaseReasonSchema } from "#contracts/surface"

const RouteOccurrenceDiagnosticFields = {
  surfaceScope: SurfaceScopeDiagnosticHandleSchema,
  handle: RouteOccurrenceDiagnosticHandleSchema,
}

export const RouteOccurrenceDiagnosticEventSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("route-occurrence-admitted"),
    ...RouteOccurrenceDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("route-occurrence-reused"),
    ...RouteOccurrenceDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("route-occurrence-replacement-committed"),
    previousSurfaceScope: SurfaceScopeDiagnosticHandleSchema,
    previousHandle: RouteOccurrenceDiagnosticHandleSchema,
    successorSurfaceScope: SurfaceScopeDiagnosticHandleSchema,
    successorHandle: RouteOccurrenceDiagnosticHandleSchema,
  }),
  Schema.Struct({
    _tag: Schema.Literal("route-occurrence-released"),
    ...RouteOccurrenceDiagnosticFields,
    reason: SurfaceReleaseReasonSchema,
  }),
  Schema.Struct({
    _tag: Schema.Literal("surface-route-admission-rejected"),
    reason: SurfaceAdmissionRejectionReasonSchema,
  }),
])

const RouteOccurrenceDiagnosticCapabilityMint = Object.freeze({})

export class RouteOccurrenceDiagnosticCapability {
  constructor(
    mint: typeof RouteOccurrenceDiagnosticCapabilityMint,
    readonly observation: Schema.Schema.Type<
      typeof RouteOccurrenceDiagnosticHandleSchema
    >,
  ) {
    if (mint !== RouteOccurrenceDiagnosticCapabilityMint) {
      throw new TypeError(
        "Route occurrence diagnostic capabilities require the application runtime mint.",
      )
    }
  }
}

export const mintRouteOccurrenceDiagnosticCapability = (
  localId: DiagnosticLocalId,
): RouteOccurrenceDiagnosticCapability =>
  new RouteOccurrenceDiagnosticCapability(
    RouteOccurrenceDiagnosticCapabilityMint,
    Object.freeze({
      kind: "route-occurrence",
      localId: Schema.decodeUnknownSync(DiagnosticLocalIdSchema)(localId),
    }),
  )

export type RouteOccurrenceDiagnosticPublicationOutcome =
  | { readonly _tag: "accepted" }
  | { readonly _tag: "closed" }

export interface RouteOccurrenceDiagnosticCapabilityCandidate {
  readonly kind?: unknown
  readonly observation?: unknown
}

export interface RouteOccurrenceDiagnosticPublication {
  readonly issueOccurrence: Effect.Effect<
    RouteOccurrenceDiagnosticCapability,
    never,
    Scope.Scope
  >
  readonly isIssuedOccurrence: (
    candidate: RouteOccurrenceDiagnosticCapabilityCandidate,
  ) => Effect.Effect<boolean>
  readonly emitAdmitted: (
    capability: RouteOccurrenceDiagnosticCapability,
  ) => Effect.Effect<RouteOccurrenceDiagnosticPublicationOutcome>
  readonly emitReused: (
    capability: RouteOccurrenceDiagnosticCapability,
  ) => Effect.Effect<RouteOccurrenceDiagnosticPublicationOutcome>
  readonly emitReleased: (
    capability: RouteOccurrenceDiagnosticCapability,
    reason: Schema.Schema.Type<typeof SurfaceReleaseReasonSchema>,
  ) => Effect.Effect<RouteOccurrenceDiagnosticPublicationOutcome>
}
