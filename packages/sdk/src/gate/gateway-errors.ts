import {
  GatewayInternalErrorBodySchema,
  GatewayRefusalBodySchema,
  GatewayRequestUndecodableBodySchema,
} from "@outer/gate/contracts/gateway-error"
import { Data, Option, Schema } from "effect"
import type { SdkBoundaryValue } from "#gate/boundary-values"

export class OuterRequestUndecodable extends Data.TaggedError(
  "OuterRequestUndecodable",
)<{
  readonly message: string
  readonly issues: ReadonlyArray<string>
}> {}

export class OuterGatewayInternalError extends Data.TaggedError(
  "OuterGatewayInternalError",
)<{
  readonly message: string
  readonly requestId: string
}> {}

export class OuterGatewayRefused extends Data.TaggedError(
  "OuterGatewayRefused",
)<{
  readonly code: string
  readonly message: string
}> {}

export type OuterGatewayError =
  | OuterRequestUndecodable
  | OuterGatewayInternalError
  | OuterGatewayRefused

const decodeUndecodable = Schema.decodeUnknownOption(
  GatewayRequestUndecodableBodySchema,
)
const decodeInternalError = Schema.decodeUnknownOption(
  GatewayInternalErrorBodySchema,
)
const decodeRefusal = Schema.decodeUnknownOption(GatewayRefusalBodySchema)

export function gatewayErrorOf(
  value: SdkBoundaryValue,
): OuterGatewayError | null {
  const undecodable = decodeUndecodable(value)
  if (Option.isSome(undecodable))
    return new OuterRequestUndecodable({
      message: undecodable.value.data.message,
      issues: undecodable.value.data.issues,
    })
  const internal = decodeInternalError(value)
  if (Option.isSome(internal))
    return new OuterGatewayInternalError({
      message: internal.value.data.message,
      requestId: internal.value.data.requestId,
    })
  const refused = decodeRefusal(value)
  return Option.isSome(refused)
    ? new OuterGatewayRefused({
        code: refused.value.code,
        message: refused.value.data.message,
      })
    : null
}
