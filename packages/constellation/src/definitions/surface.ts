import type { SurfaceDefinitionConstructor } from "#contracts/surface"
import { makeSurfaceDefinition } from "#internal/surface-definition"

interface SurfaceNamespace {
  readonly define: SurfaceDefinitionConstructor
}

export const Surface: SurfaceNamespace = {
  define: makeSurfaceDefinition,
}
