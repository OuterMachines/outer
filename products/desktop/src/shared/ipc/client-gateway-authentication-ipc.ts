import { AuthLoginInputSchema } from "@outer/gate/contracts/users-auth"
import { Schema } from "effect"

export const DesktopClientGatewayAuthenticationLoginInputSchema = Schema.Struct(
  {
    version: Schema.Literal(1),
    input: AuthLoginInputSchema,
  },
)

export const DesktopClientGatewayAuthenticationResultSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    result: Schema.Literal("succeeded"),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    result: Schema.Literal("failed"),
    redacted: Schema.Literal(true),
  }),
])

export type DesktopClientGatewayAuthenticationLoginInput = Schema.Schema.Type<
  typeof DesktopClientGatewayAuthenticationLoginInputSchema
>
export type DesktopClientGatewayAuthenticationResult = Schema.Schema.Type<
  typeof DesktopClientGatewayAuthenticationResultSchema
>

export const DesktopClientGatewayAuthenticationIpc = Object.freeze({
  login: "outer:client-gateway-authentication:login",
  logout: "outer:client-gateway-authentication:logout",
})
