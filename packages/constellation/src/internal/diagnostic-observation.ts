import { Schema } from "effect"

import { ApplicationRuntimeDiagnosticHandleSchema } from "#contracts/diagnostics"

type ContextFreeCodec = Schema.Codec<unknown, unknown>

const NonNegativeSafeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const DiagnosticEnvelopeSchema = <Event extends ContextFreeCodec>(
  event: Event,
) =>
  Schema.Struct({
    version: Schema.Literal(1),
    runtime: ApplicationRuntimeDiagnosticHandleSchema,
    sequence: NonNegativeSafeIntegerSchema,
    redacted: Schema.Literal(true),
    event,
  })

export const decodeDiagnosticObservation =
  <Observation extends Schema.Decoder<unknown>>(schema: Observation) =>
  (input: unknown): Observation["Type"] =>
    Schema.decodeUnknownSync(schema)(input, { onExcessProperty: "error" })
