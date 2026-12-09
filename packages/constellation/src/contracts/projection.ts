import { Schema } from "effect"

type ContextFreeCodec = Schema.Codec<unknown, unknown> & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}

const ProjectionSnapshotVersionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)

export const ProjectionSnapshotSchema = <Value extends ContextFreeCodec>(
  value: Value,
) =>
  Schema.Struct({
    version: ProjectionSnapshotVersionSchema,
    value,
  })

export type ProjectionSnapshot<Value extends ContextFreeCodec> =
  Schema.Struct.Type<{
    readonly version: typeof ProjectionSnapshotVersionSchema
    readonly value: Value
  }>

export interface Projection<Value extends ContextFreeCodec> {
  readonly id: string
  readonly schema: Value
  readonly getSnapshot: () => ProjectionSnapshot<Value>
  readonly subscribe: (listener: () => void) => () => void
}
