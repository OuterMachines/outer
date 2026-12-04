import type { ResourceDefinitionConstructor } from "#contracts/resource"
import { makeResourceDefinition } from "#internal/resource-definition"

interface ResourceNamespace {
  readonly define: ResourceDefinitionConstructor
}

export const Resource: ResourceNamespace = {
  define: makeResourceDefinition,
}
