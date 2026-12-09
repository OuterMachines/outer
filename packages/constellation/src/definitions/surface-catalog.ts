import {
  type SurfaceCatalog as SurfaceCatalogContract,
  type SurfaceCatalogConstructor,
} from "#contracts/surface-admission"
import { makeSurfaceCatalog } from "#internal/surface-catalog"

export type SurfaceCatalog = SurfaceCatalogContract

interface SurfaceCatalogNamespace {
  readonly make: SurfaceCatalogConstructor
}

export const SurfaceCatalog: SurfaceCatalogNamespace = {
  make: makeSurfaceCatalog,
}
