import type { Schema } from "effect"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"

export type GatewayApiComponentCodec = Schema.Codec<
  GatewayUnknownValue,
  GatewayUnknownValue,
  never,
  GatewayUnknownValue
>
export type GatewayApiComponentBindings<Name extends string> = Readonly<
  Record<Name, GatewayApiComponentCodec>
>

export function gatewayApiComponentBindings<const Name extends string>(
  bindings: GatewayApiComponentBindings<Name>,
): GatewayApiComponentBindings<Name> {
  return bindings
}
