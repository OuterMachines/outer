import type { GatewayUnknownValue } from "@outer/gate"
import { Data, Effect, Schema, type SchemaAST } from "effect"
import { schemaIssuePaths } from "#outer/effect/schema-issue-paths"
import {
  decodePeerMessage,
  PeerFieldsNotUnderstood,
  type PeerWireMessage,
} from "@outer/gate/contracts/peer-wire"

export class GatewayRequestUndecodable extends Data.TaggedError(
  "GatewayRequestUndecodable",
)<{
  readonly issues: ReadonlyArray<string>
}> {}

export function decodeRequest<S extends Schema.Constraint>(
  schema: S,
  options?: SchemaAST.ParseOptions,
) {
  const decode = Schema.decodeUnknownEffect(schema, options)
  return (input: GatewayUnknownValue) =>
    decode(input).pipe(
      Effect.mapError(
        (error) =>
          new GatewayRequestUndecodable({
            issues: schemaIssuePaths(error.issue),
          }),
      ),
    )
}

export function decodePeerRequest<N extends PeerWireMessage>(name: N) {
  const decode = decodePeerMessage(name)
  return (input: GatewayUnknownValue, agreed: number) =>
    decode(input, agreed).pipe(
      Effect.mapError((error) =>
        error instanceof PeerFieldsNotUnderstood
          ? error
          : new GatewayRequestUndecodable({
              issues: schemaIssuePaths(error.issue),
            }),
      ),
    )
}
