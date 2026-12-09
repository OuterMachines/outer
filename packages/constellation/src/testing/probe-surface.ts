import { Schema } from "effect"

import { ActionDefinitionIdSchema } from "#contracts/action"
import {
  type SurfaceActionDescriptor,
  type SurfaceDefinition,
  type SurfaceSemanticDescriptor,
  type SurfaceSyntheticFixtureDescriptor,
} from "#contracts/surface"
import {
  SemanticObservationSchema,
  SemanticTextSchema,
} from "#contracts/semantic-observation"
import { Surface } from "#definitions/surface"

export const ProbeSurfaceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})
export type ProbeSurfaceInput = Schema.Schema.Type<
  typeof ProbeSurfaceInputSchema
>

export const ProbeFixtureDataSchema = Schema.Struct({
  version: Schema.Literal(1),
  messages: Schema.Array(SemanticTextSchema).check(Schema.isMaxLength(2_048)),
})
export type ProbeFixtureData = Schema.Schema.Type<typeof ProbeFixtureDataSchema>

export const ProbeMessageResourceValueSchema = Schema.Struct({
  count: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(2_048),
  ),
  latest: Schema.NullOr(SemanticTextSchema),
})
export const ProbeMessageResourceFailureSchema = Schema.Never

export const ProbeSemanticObservationSchema: typeof SemanticObservationSchema =
  SemanticObservationSchema
export type ProbeSemanticObservation = Schema.Schema.Type<
  typeof ProbeSemanticObservationSchema
>

const ProbeActionDefinitionId = Schema.decodeUnknownSync(
  ActionDefinitionIdSchema,
)("constellation.probe.append-message", { onExcessProperty: "error" })

export const ProbeSurface: SurfaceDefinition<
  typeof ProbeSurfaceInputSchema,
  readonly [],
  readonly [SurfaceActionDescriptor],
  SurfaceSemanticDescriptor<typeof ProbeSemanticObservationSchema>,
  readonly [SurfaceSyntheticFixtureDescriptor<typeof ProbeFixtureDataSchema>]
> = Surface.define({
  id: "constellation.probe",
  version: 1,
  input: ProbeSurfaceInputSchema,
  requiredCapabilities: [],
  actions: [{ id: ProbeActionDefinitionId }],
  semantics: { codec: ProbeSemanticObservationSchema },
  fixtures: [{ id: "stream", data: ProbeFixtureDataSchema }],
})
