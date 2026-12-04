import { Data, Result, Schema } from "effect"
import type { SdkBoundaryValue } from "#gate/boundary-values"

export class OuterGatewayResultMismatch extends Data.TaggedError(
  "OuterGatewayResultMismatch",
)<{
  readonly operation: string
  readonly message: string
}> {}

export function decodeGatewayResult<
  S extends Schema.ConstraintDecoder<SdkBoundaryValue>,
>(operation: string, schema: S, value: SdkBoundaryValue): S["Type"] {
  const decoded = Schema.decodeUnknownResult(schema)(value)
  if (Result.isSuccess(decoded)) return decoded.success
  throw new OuterGatewayResultMismatch({
    operation,
    message: `The Gateway's answer to ${operation} does not match its contract: ${decoded.failure.message}`,
  })
}
