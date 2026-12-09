import { Effect } from "effect"

import type { ConstellationApplication } from "#contracts/application"
import type { Projection } from "#contracts/projection"
import { ResourceStateSchema } from "#contracts/resource"
import type {
  SurfaceRendererKey,
  SurfaceRendererKind,
} from "#contracts/surface"
import type { SurfaceRendererRegistration } from "#contracts/surface-admission"
import {
  ProbeMessageResourceFailureSchema,
  ProbeMessageResourceValueSchema,
  ProbeSurface,
} from "#testing/probe-surface"
import type { SurfacePhysicalDriver } from "#testing/surface-driver"

export type ProbeApplicationProjection = Projection<
  ReturnType<
    typeof ResourceStateSchema<
      typeof ProbeMessageResourceValueSchema,
      typeof ProbeMessageResourceFailureSchema
    >
  >
>

type ProbeApplicationRendererKey<Renderer extends SurfaceRendererKind> = Omit<
  SurfaceRendererKey,
  "renderer"
> & { readonly renderer: Renderer }

export interface ProbeApplicationPhysicalBindingPayload<
  Renderer extends SurfaceRendererKind = SurfaceRendererKind,
> {
  readonly renderer: Renderer
  readonly rendererKey: ProbeApplicationRendererKey<Renderer>
  readonly registration: SurfaceRendererRegistration<typeof ProbeSurface>
  readonly bindProjection: (
    projection: ProbeApplicationProjection,
  ) => Effect.Effect<void>
  readonly clearProjection: Effect.Effect<void>
  readonly makeDriver: (
    application: ConstellationApplication,
  ) => SurfacePhysicalDriver
}

const ProbeApplicationPhysicalBindingTypeId: unique symbol = Symbol(
  "@outer/constellation/testing/ProbeApplicationPhysicalBinding",
)

export interface ProbeApplicationPhysicalBinding<
  Renderer extends SurfaceRendererKind = SurfaceRendererKind,
> {
  readonly [ProbeApplicationPhysicalBindingTypeId]: typeof ProbeApplicationPhysicalBindingTypeId
  readonly renderer: Renderer
}

const physicalBindingPayloads = new WeakMap<
  ProbeApplicationPhysicalBinding,
  ProbeApplicationPhysicalBindingPayload
>()

export const issueProbeApplicationPhysicalBinding = <
  Renderer extends SurfaceRendererKind,
>(
  payload: ProbeApplicationPhysicalBindingPayload<Renderer>,
): ProbeApplicationPhysicalBinding<Renderer> => {
  const binding: ProbeApplicationPhysicalBinding<Renderer> = {
    [ProbeApplicationPhysicalBindingTypeId]:
      ProbeApplicationPhysicalBindingTypeId,
    renderer: payload.renderer,
  }
  Object.freeze(binding)
  physicalBindingPayloads.set(binding, payload)
  return binding
}

export function inspectProbeApplicationPhysicalBinding<
  Renderer extends SurfaceRendererKind,
>(
  binding: ProbeApplicationPhysicalBinding<Renderer>,
): ProbeApplicationPhysicalBindingPayload<Renderer> | undefined
export function inspectProbeApplicationPhysicalBinding(
  binding: ProbeApplicationPhysicalBinding,
): ProbeApplicationPhysicalBindingPayload | undefined {
  return physicalBindingPayloads.get(binding)
}
