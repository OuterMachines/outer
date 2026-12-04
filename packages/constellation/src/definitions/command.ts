import type { CommandDefinitionConstructor } from "#contracts/registration"
import { makeCommandDefinition } from "#internal/command-definition"

interface CommandNamespace {
  readonly define: CommandDefinitionConstructor
}

export const Command: CommandNamespace = {
  define: makeCommandDefinition,
}
