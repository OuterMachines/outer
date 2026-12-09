import type { GatewayAuthContext } from "@outer/gate"
import {
  RUNTIME_SOCKET_CONNECTION_HEADER,
  RUNTIME_SOCKET_SEQ_HEADER,
} from "@outer/gate/contracts/runtime-rpc"
import { Effect } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import { gatewaySocketPosition } from "#outer/gateway/http/socket-transport"

export function withSocketSeq<E, R>(
  input: {
    readonly request: HttpServerRequest.HttpServerRequest
    readonly auth: GatewayAuthContext | null
  },
  handled: Effect.Effect<
    HttpServerResponse.HttpServerResponse | undefined,
    E,
    R
  >,
): Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, E, R> {
  const connectionId = input.request.headers[RUNTIME_SOCKET_CONNECTION_HEADER]
  const personId = input.auth?.personId
  if (
    connectionId === undefined ||
    connectionId.length === 0 ||
    personId === undefined
  )
    return handled
  return Effect.suspend(() => {
    const position = gatewaySocketPosition({ connectionId, personId })
    const seq = position?.queuedSeq()
    return handled.pipe(
      Effect.map((response) => {
        if (
          response === undefined ||
          response.status >= 300 ||
          seq === undefined
        )
          return response
        return HttpServerResponse.setHeader(
          response,
          RUNTIME_SOCKET_SEQ_HEADER,
          String(seq),
        )
      }),
    )
  })
}
