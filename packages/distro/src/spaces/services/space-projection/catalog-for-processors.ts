import { type InternalSpaceModelCatalog } from "#outer/spaces/services/space-projection/contracts"

const catalogsForProcessors = new WeakMap<
  InternalSpaceModelCatalog,
  Map<string, InternalSpaceModelCatalog>
>()

export function internalModelCatalogForProcessors(
  catalog: InternalSpaceModelCatalog,
  processorIds: ReadonlySet<string>,
): InternalSpaceModelCatalog {
  const key = [...processorIds].sort().join("\u0000")
  const held = catalogsForProcessors.get(catalog) ?? new Map()
  catalogsForProcessors.set(catalog, held)
  const known = held.get(key)
  if (known !== undefined) return known
  const restricted: InternalSpaceModelCatalog = {
    ...catalog,
    executionModels: catalog.executionModels.filter((model) =>
      processorIds.has(model.processorId),
    ),
    discoveryUnavailable: catalog.discoveryUnavailable.filter((processorId) =>
      processorIds.has(processorId),
    ),
    discoveryInstalling: catalog.discoveryInstalling.filter((processorId) =>
      processorIds.has(processorId),
    ),
    unavailableRoutes: catalog.unavailableRoutes.filter((route) =>
      processorIds.has(route.processorId),
    ),
  }
  held.set(key, restricted)
  return restricted
}
