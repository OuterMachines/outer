import type { ActionDefinitionConstructor } from "#contracts/action"
import { makeActionDefinition } from "#internal/action-definition"

interface ActionNamespace {
  readonly define: ActionDefinitionConstructor
}

export const Action: ActionNamespace = {
  define: makeActionDefinition,
}
