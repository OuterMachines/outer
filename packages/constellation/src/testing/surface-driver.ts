import type { Effect, Scope } from "effect"

import type { SurfaceRendererKind } from "#contracts/surface"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import type { SemanticInspection } from "#testing/semantic-inspection"

export interface PhysicalSurfaceBindingCensus {
  readonly phase: "mounted" | "released"
  readonly mounts: number
  readonly unmounts: number
  readonly annotationCount: number
  readonly containedDefects: number
  readonly rootHeld: boolean
}

export interface PhysicalSurfaceHandle {
  readonly release: Effect.Effect<void>
  readonly awaitReleased: Effect.Effect<void>
  readonly census: Effect.Effect<PhysicalSurfaceBindingCensus>
  readonly semantics: SemanticInspection
  readonly text: Effect.Effect<string>
}

export interface SurfacePhysicalDriver {
  readonly renderer: SurfaceRendererKind
  readonly mount: (
    instance: AdmittedSurfaceInstance,
  ) => Effect.Effect<PhysicalSurfaceHandle, never, Scope.Scope>
}
