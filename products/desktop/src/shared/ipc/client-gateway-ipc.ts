import { ClientGatewayResponseSchema } from "@outer/client/gateway-request"
import { ContractRevisionRefusalSchema } from "@outer/gate/contracts/contract-revision"
import { Schema } from "effect"

export const clientGatewayChannel = "outer:client:gateway"

export const ClientGatewayIpcResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("answered"),
    response: ClientGatewayResponseSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    refusal: ContractRevisionRefusalSchema,
  }),
])
