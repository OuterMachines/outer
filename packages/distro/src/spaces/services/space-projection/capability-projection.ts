import { selectedExecutionSurfaceIdForComposition } from "#outer/spaces/execution-surface-selection"
import { type ProjectionData } from "#outer/spaces/services/space-projection-data"
import {
  applyProviderAvailability,
  configuredCapabilitySummary,
  placeProviderSummary,
  providerAvailabilityFromMap,
  providerAvailabilityRequestKey,
  selectedRuntimeCapabilityProviderId,
} from "#outer/spaces/services/space-projection/capabilities"
import {
  type RuntimeProviderAvailabilityKind,
  type RuntimeProviderAvailabilitySummary,
} from "#outer/spaces/services/space-projection/contracts"
import { accessRootsForSpace } from "#outer/spaces/services/space-projection/folders"
import { spaceComposition } from "#outer/spaces/services/space-projection/snapshot"
import {
  type SpaceCapabilitiesResult,
  SpaceCapabilitiesResultSchema,
} from "@outer/gate"
import { Effect, Schema } from "effect"
export function prepareSpaceCapabilities(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
}) {
  const { data, spaceSlug } = input
  const composition = spaceComposition(data, spaceSlug)
  const resolvedServices = composition ?? null
  const selectedEvidenceSearchProviderId = selectedRuntimeCapabilityProviderId({
    composition: resolvedServices ?? undefined,
    configField: "evidenceSearchProviderId",
    providers: resolvedServices?.evidenceSearchProviders,
    idFields: ["providerId", "id"],
  })
  const rawEvidenceSearchProvider = configuredCapabilitySummary({
    data,
    spaceSlug,
    composition: resolvedServices ?? undefined,
    selectedIdBinding: selectedEvidenceSearchProviderId,
    configField: "evidenceSearchProviderId",
    responseField: "providerId",
    processorIdsField: "evidenceSearchProviderIds",
    serviceProviderField: "evidenceSearchProviderId",
    noneReason: "No Evidence Search service is enabled for this space.",
  })
  const selectedExecutionSurfaceId = resolvedServices
    ? selectedExecutionSurfaceIdForComposition(resolvedServices)
    : null
  const rawExecutionSurface = configuredCapabilitySummary({
    data,
    spaceSlug,
    composition: resolvedServices ?? undefined,
    selectedIdBinding: selectedExecutionSurfaceId,
    responseField: "surfaceId",
    processorIdsField: "executionSurfaceIds",
    serviceProviderField: "executionSurfaceId",
    noneReason: "No execution surface service is enabled for this space.",
  })
  const rawSandbox = placeProviderSummary(data, spaceSlug)
  const availabilityRequests = new Map<
    string,
    {
      readonly kind: RuntimeProviderAvailabilityKind
      readonly id: string
    }
  >()
  const addAvailabilityRequest = (
    kind: RuntimeProviderAvailabilityKind,
    id: string | null | undefined,
  ) => {
    if (!id) return
    const request = { kind, id }
    availabilityRequests.set(providerAvailabilityRequestKey(request), request)
  }
  if (
    rawEvidenceSearchProvider.status === "selected" &&
    typeof selectedEvidenceSearchProviderId === "string"
  ) {
    addAvailabilityRequest("evidence_search", selectedEvidenceSearchProviderId)
  }
  if (rawSandbox.status === "selected" && rawSandbox.providerId) {
    addAvailabilityRequest("sandbox", rawSandbox.providerId)
  }
  if (
    rawExecutionSurface.status === "selected" &&
    typeof selectedExecutionSurfaceId === "string"
  ) {
    addAvailabilityRequest("execution_surface", selectedExecutionSurfaceId)
  }
  return {
    composition,
    resolvedServices,
    selectedEvidenceSearchProviderId,
    rawEvidenceSearchProvider,
    selectedExecutionSurfaceId,
    rawExecutionSurface,
    rawSandbox,
    availabilityRequests,
  }
}
export function projectSpaceCapabilities(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
  readonly selection: ReturnType<typeof prepareSpaceCapabilities>
  readonly availabilityByKey: ReadonlyMap<
    string,
    RuntimeProviderAvailabilitySummary
  >
  readonly callableInventory: SpaceCapabilitiesResult["callableInventory"]
}) {
  return Effect.gen(function* () {
    const { data, spaceSlug, availabilityByKey, callableInventory } = input
    const {
      selectedEvidenceSearchProviderId,
      rawEvidenceSearchProvider,
      selectedExecutionSurfaceId,
      rawExecutionSurface,
      rawSandbox,
    } = input.selection
    const evidenceSearchAvailability = providerAvailabilityFromMap(
      availabilityByKey,
      "evidence_search",
      selectedEvidenceSearchProviderId,
    )
    const sandbox = applyProviderAvailability(
      rawSandbox,
      providerAvailabilityFromMap(
        availabilityByKey,
        "sandbox",
        rawSandbox.providerId,
      ),
    )
    const executionSurfaceAvailability = providerAvailabilityFromMap(
      availabilityByKey,
      "execution_surface",
      selectedExecutionSurfaceId,
    )
    const evidenceSearchProvider = applyProviderAvailability(
      rawEvidenceSearchProvider,
      evidenceSearchAvailability,
    )
    const executionSurface = applyProviderAvailability(
      rawExecutionSurface,
      executionSurfaceAvailability,
    )
    return yield* Schema.decodeUnknownEffect(SpaceCapabilitiesResultSchema, {
      onExcessProperty: "error",
    })({
      spaceSlug,
      effectiveAccessRoots: yield* accessRootsForSpace(data, spaceSlug),
      callableInventory,
      evidenceSearchProvider,
      sandbox,
      executionSurface,
    })
  })
}
