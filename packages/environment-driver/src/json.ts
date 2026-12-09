import { Effect, Schema } from "effect"

export const asJson = (value: unknown) =>
  Effect.try(() => JSON.stringify(value)).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json)),
    ),
  )
