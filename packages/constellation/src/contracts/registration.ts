import { Schema } from "effect"

import type { ActionDefinition } from "#contracts/action"

export const CommandDefinitionIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("CommandDefinitionId"))
export type CommandDefinitionId = Schema.Schema.Type<
  typeof CommandDefinitionIdSchema
>

export const CommandDefinitionTypeId: unique symbol = Symbol(
  "@outer/constellation/CommandDefinition",
)

export interface CommandDefinition<
  Action extends ActionDefinition = ActionDefinition,
> {
  readonly [CommandDefinitionTypeId]: typeof CommandDefinitionTypeId
  readonly id: CommandDefinitionId
  readonly actionId: Action["id"]
}

export interface CommandDefinitionConstructor {
  <Action extends ActionDefinition>(input: {
    readonly id: Schema.Codec.Encoded<typeof CommandDefinitionIdSchema>
    readonly action: Action
  }): CommandDefinition<Action>
}
