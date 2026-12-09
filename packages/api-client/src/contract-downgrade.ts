import {
  CONTRACT_DIGEST,
  CONTRACT_OLDEST_REVISION,
  CONTRACT_REVISION,
  ContractRevisionRefusedBodySchema,
  CONTRACT_REVISION_REFUSED_STATUS,
} from "@outer/gate/contracts/contract-revision"
import {
  contractChain,
  contractHttpRoute,
  translateContractValue,
} from "@outer/gate/contracts/contract-translation"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Option, Schema } from "effect"

const decodeRefusal = Schema.decodeUnknownOption(
  ContractRevisionRefusedBodySchema,
)

const decodeRouteRefusal = Schema.decodeUnknownOption(
  Schema.Struct({
    code: Schema.optional(Schema.String),
    data: Schema.Struct({ message: Schema.String }),
  }),
)

const UNREGISTERED_ROUTE = "No gateway route is registered for "

export function olderGatewayRevision(response: {
  readonly status: number
  readonly body: GatewayUnknownValue
}): Option.Option<number> {
  if (response.status !== CONTRACT_REVISION_REFUSED_STATUS) return Option.none()
  return Option.flatMap(decodeRefusal(response.body), (refused) =>
    refused.code === "update_gateway" &&
    refused.data.gatewayRevision < CONTRACT_REVISION &&
    refused.data.gatewayRevision >= CONTRACT_OLDEST_REVISION
      ? Option.some(refused.data.gatewayRevision)
      : Option.none(),
  )
}

export function requestAtRevision(input: {
  readonly method: string
  readonly pathname: string
  readonly body: GatewayUnknownValue
  readonly revision: number
}): GatewayUnknownValue {
  const route = contractHttpRoute(input)
  const chain =
    route === null
      ? null
      : contractChain({
          message: route.message,
          direction: "request",
          from: CONTRACT_REVISION,
          to: input.revision,
        })
  return chain === null ? input.body : translateContractValue(chain, input.body)
}

export function responseFromRevision(input: {
  readonly method: string
  readonly pathname: string
  readonly body: GatewayUnknownValue
  readonly revision: number
}): GatewayUnknownValue {
  const route = contractHttpRoute(input)
  const chain =
    route === null
      ? null
      : contractChain({
          message: route.message,
          direction: "response",
          from: input.revision,
          to: CONTRACT_REVISION,
        })
  return chain === null || route === null
    ? input.body
    : translateContractValue(chain, input.body, route.responseAt)
}

export function olderGatewayMessage(input: {
  readonly operationId: string
  readonly gatewayRevision: number
}) {
  return `The Gateway speaks contract revision ${input.gatewayRevision} and this client speaks revision ${CONTRACT_REVISION}; its answer to ${input.operationId} does not match this client's contract, so update the Gateway or use a client of its build.`
}

export function otherBuildMessage(input: {
  readonly operationId: string
  readonly gatewayDigest: string
}) {
  return `The Gateway and this client both speak contract revision ${CONTRACT_REVISION}, but from different builds: the Gateway's contract is ${input.gatewayDigest} and this client's is ${CONTRACT_DIGEST ?? "unrecorded"}. Its answer to ${input.operationId} does not match this client's contract, so use a client of the Gateway's build.`
}

export function olderGatewayLacksOperation(input: {
  readonly response: {
    readonly status: number
    readonly body: GatewayUnknownValue
  }
  readonly gatewayRevision: number
}): boolean {
  if (input.gatewayRevision >= CONTRACT_REVISION) return false
  const refused = decodeRouteRefusal(input.response.body)
  if (Option.isNone(refused)) return false
  return input.response.status === 404
    ? refused.value.data.message.startsWith(UNREGISTERED_ROUTE)
    : input.response.status === 405 &&
        refused.value.code === "method_not_allowed"
}

export function olderGatewayLacksMessage(input: {
  readonly operationId: string
  readonly gatewayRevision: number
}) {
  return `The Gateway speaks contract revision ${input.gatewayRevision} and this client speaks revision ${CONTRACT_REVISION}; its build has no ${input.operationId}, which is newer than it, so update the Gateway or use a client of its build.`
}
