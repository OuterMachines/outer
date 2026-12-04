import { type ResolvedSpaceComposition } from "#outer/spaces/space-composition"

import { type SpaceCompositionResult, type SpaceSummary } from "@outer/gate"

import { type ProcessorExecutionModel } from "#outer/spaces/services/processor-compatibility"

import { type ProcessorModelRouteUnavailable } from "@outer/services/processor"

import { type resolveRuntimeProviderAvailability } from "#outer/spaces/services/provider-state"

import { type OuterServiceDescriptor } from "#outer/spaces/services/service-registry"

export type GatewayResolvedSpaceServices = ResolvedSpaceComposition

export type ProjectedSpaceResponse = SpaceSummary

type RuntimeProviderAvailabilityRequest = Parameters<
  typeof resolveRuntimeProviderAvailability
>[0]

export type RuntimeProviderAvailabilityKind =
  RuntimeProviderAvailabilityRequest["kind"]

export type RuntimeProviderAvailabilitySummary = {
  readonly available: boolean
  readonly reason?: string | null
} | null

export type ProjectedServiceItem = Omit<OuterServiceDescriptor, "source"> & {
  readonly enabled: boolean
  readonly source: string
}

export type MutableSpaceContributionItem = {
  -readonly [Field in keyof SpaceCompositionResult["contributions"][number]]: SpaceCompositionResult["contributions"][number][Field]
}

export type SpaceModelRouteUnavailable = ProcessorModelRouteUnavailable & {
  readonly processorId: string
  readonly processorRouteIds: ReadonlyArray<string>
}

export type InternalSpaceModelCatalog = {
  readonly spaceSlug: string
  readonly executionModels: ReadonlyArray<ProcessorExecutionModel>
  readonly discoveryUnavailable: ReadonlyArray<string>
  readonly discoveryInstalling: ReadonlyArray<string>
  readonly unavailableRoutes: ReadonlyArray<SpaceModelRouteUnavailable>
}
