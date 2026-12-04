import { TASK_ALWAYS_ON_KEY } from "@outer/gate/contracts/space-places"
import { Effect, Option, Schema } from "effect"
import {
  ComputerAvailability,
  SEAT_TAKEOVER_SILENCE_MILLIS,
} from "#outer/fleet/computer-availability"

const UnattendedDefinitionSchema = Schema.Struct({
  triggers: Schema.optional(Schema.Array(Schema.Unknown)),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
const UnattendedDefinitionJson = Schema.fromJsonString(
  UnattendedDefinitionSchema,
)

export function definesUnattendedWork(
  definition: Schema.Schema.Type<typeof UnattendedDefinitionSchema>,
) {
  return (
    (definition.triggers?.length ?? 0) > 0 ||
    definition.metadata?.[TASK_ALWAYS_ON_KEY] === true
  )
}

export const unattendedDefinitionOf = (definitionJson: string) =>
  Option.match(
    Schema.decodeUnknownOption(UnattendedDefinitionJson)(definitionJson),
    { onNone: () => false, onSome: definesUnattendedWork },
  )

export const holderSilence = (holder: string) =>
  Effect.gen(function* () {
    const availability = yield* ComputerAvailability
    return {
      silent: yield* availability.silentFor(holder),
      needed: SEAT_TAKEOVER_SILENCE_MILLIS,
    }
  })
