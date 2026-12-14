import type { VolumeCatalog } from "@outer/gate/contracts/volume"

export function changeVolumeMetadata(
  catalog: VolumeCatalog,
  management: NonNullable<VolumeCatalog["management"]>,
  displayName: string,
): VolumeCatalog {
  if (management.action === "rename")
    return { ...catalog, displayName, management }
  return {
    family: catalog.family,
    protocol: catalog.protocol,
    resource: catalog.resource,
    registrationSource: catalog.registrationSource,
    writer: catalog.writer,
    generation: catalog.generation,
    displayName: catalog.displayName,
    management,
    entries: [],
    moves: [],
  }
}
