import {
  type ProjectionData,
  projectionSpaceId,
} from "#outer/spaces/services/space-projection-data"

import { objectField } from "#outer/gateway/http/fields"

import {
  resolvedSpaceCompositionFromDeclaration,
  resolvedSpaceCompositionFromManifest,
} from "#outer/spaces/space-composition"

import { type GatewayResolvedSpaceServices } from "#outer/spaces/services/space-projection/contracts"

import { metadataString } from "#outer/spaces/services/space-projection/metadata"

import { type SpaceBindingRecord } from "#outer/spaces/repository"

import { type SpaceRulesView } from "#outer/spaces/space-rules"

import { Predicate } from "effect"

export function spaceRulesView(
  data: Pick<ProjectionData, "spaceRules">,
  spaceSlug: string,
): SpaceRulesView | undefined {
  return data.spaceRules.find((view) => view.spaceSlug === spaceSlug)
}

export function rulesResolvedSpaceServices(
  view: SpaceRulesView | undefined,
): GatewayResolvedSpaceServices | undefined {
  return view
    ? resolvedSpaceCompositionFromDeclaration({ declaration: view.rules })
    : undefined
}

export function spaceRulesComposition(
  data: Pick<ProjectionData, "spaceRules">,
  spaceSlug: string,
): GatewayResolvedSpaceServices | undefined {
  return rulesResolvedSpaceServices(spaceRulesView(data, spaceSlug))
}

function spaceManifestSource(
  data: Pick<ProjectionData, "spaceRules" | "plan">,
  spaceSlug: string,
):
  | SpaceRulesView["rules"]
  | ProjectionData["plan"]["spaceModules"][number]["space"]["manifest"]
  | undefined {
  return (
    spaceRulesView(data, spaceSlug)?.rules ??
    data.plan.spaceModules.find((module) => module.space.slug === spaceSlug)
      ?.space.manifest
  )
}

export function spaceRulesRuntime(data: ProjectionData, spaceSlug: string) {
  return objectField(spaceRulesComposition(data, spaceSlug), "runtime")
}

export function spaceComposition(data: ProjectionData, spaceSlug: string) {
  const manifest = spaceManifestSource(data, spaceSlug)
  return withSelectedExecutionSurfaceBinding({
    data,
    spaceSlug,
    composition:
      spaceRulesComposition(data, spaceSlug) ??
      resolvedSpaceCompositionFromManifest(manifest),
  })
}

type ExecutionSurfaceSelectionData = {
  readonly userSpaces: ReadonlyArray<{
    readonly id: string
    readonly slug: string
  }>
  readonly spaceBindings: ReadonlyArray<SpaceBindingRecord>
  readonly serviceRegistryDescriptors: ReadonlyArray<{
    readonly id: string
    readonly executionSurfaceId?: string | null
    readonly globallyActive: boolean
  }>
}

export function selectedExecutionSurfaceBinding(input: {
  readonly data: ExecutionSurfaceSelectionData
  readonly spaceSlug: string
}) {
  const executionSurfaceServices = new Map(
    input.data.serviceRegistryDescriptors.flatMap((service) => {
      const executionSurfaceId = metadataString(service.executionSurfaceId)
      return executionSurfaceId && service.globallyActive
        ? [[service.id, { serviceId: service.id, executionSurfaceId }]]
        : []
    }),
  )
  const latestEnabledBinding = input.data.spaceBindings
    .filter(
      (binding) =>
        binding.spaceId === projectionSpaceId(input.data, input.spaceSlug) &&
        binding.kind === "provider_selection" &&
        binding.role === "execution_surface" &&
        binding.enabled &&
        executionSurfaceServices.has(binding.itemId),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0]
  return latestEnabledBinding
    ? (executionSurfaceServices.get(latestEnabledBinding.itemId) ?? null)
    : null
}

export function withSelectedExecutionSurfaceBinding(input: {
  readonly data: ExecutionSurfaceSelectionData
  readonly spaceSlug: string
  readonly composition: GatewayResolvedSpaceServices | undefined
}): GatewayResolvedSpaceServices | undefined {
  if (!input.composition) return undefined
  const selected = selectedExecutionSurfaceBinding({
    data: input.data,
    spaceSlug: input.spaceSlug,
  })
  if (!selected) return input.composition
  const executionSurfaces = input.composition.executionSurfaces.filter(
    (surface) => surface.surfaceId === selected.executionSurfaceId,
  )
  return executionSurfaces.length === 0
    ? input.composition
    : { ...input.composition, executionSurfaces }
}

export function runtimeRecord(
  composition: GatewayResolvedSpaceServices | undefined,
) {
  const runtime = composition?.runtime
  return Predicate.isObject(runtime) ? runtime : null
}
