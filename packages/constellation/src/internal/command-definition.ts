import { Option, Schema } from "effect"

import type { ActionDefinition } from "#contracts/action"
import {
  type CommandDefinition,
  type CommandDefinitionId,
  CommandDefinitionIdSchema,
  CommandDefinitionTypeId,
} from "#contracts/registration"
import { inspectActionDefinition } from "#internal/action-definition"
import type { RuntimeIdentity } from "#internal/runtime-identity"

const CommandStaticDeclarationSchema = Schema.Struct({
  id: CommandDefinitionIdSchema,
  action: Schema.Unknown,
})

interface CommandDefinitionInspection<
  Action extends ActionDefinition = ActionDefinition,
> {
  readonly action: Action
}

const CommandDefinitionMint = Object.freeze({})
const commandDefinitionInspections = new WeakMap<
  object,
  CommandDefinitionInspection
>()

class CommandDefinitionImplementation<
  Action extends ActionDefinition,
> implements CommandDefinition<Action> {
  readonly [CommandDefinitionTypeId]: typeof CommandDefinitionTypeId =
    CommandDefinitionTypeId

  constructor(
    mint: typeof CommandDefinitionMint,
    readonly id: CommandDefinitionId,
    readonly actionId: Action["id"],
    inspection: CommandDefinitionInspection<Action>,
  ) {
    if (mint !== CommandDefinitionMint) {
      throw new TypeError(
        "Command definitions can only be minted by Command.define.",
      )
    }
    commandDefinitionInspections.set(this, inspection)
    Object.freeze(this)
  }
}

export const makeCommandDefinition = <Action extends ActionDefinition>(input: {
  readonly id: Schema.Codec.Encoded<typeof CommandDefinitionIdSchema>
  readonly action: Action
}): CommandDefinition<Action> => {
  const declaration = Schema.decodeUnknownSync(CommandStaticDeclarationSchema)(
    input,
    { onExcessProperty: "error" },
  )
  if (Option.isNone(inspectActionDefinition(input.action))) {
    throw new TypeError(
      "Command definitions require a genuine nominal Action definition.",
    )
  }

  return new CommandDefinitionImplementation(
    CommandDefinitionMint,
    declaration.id,
    input.action.id,
    {
      action: input.action,
    },
  )
}

export function inspectCommandDefinition<Action extends ActionDefinition>(
  candidate: CommandDefinition<Action>,
): Option.Option<CommandDefinitionInspection<Action>>
export function inspectCommandDefinition(
  candidate: RuntimeIdentity,
): Option.Option<CommandDefinitionInspection>
export function inspectCommandDefinition(
  candidate: RuntimeIdentity,
): Option.Option<CommandDefinitionInspection> {
  return Option.fromNullishOr(commandDefinitionInspections.get(candidate))
}
