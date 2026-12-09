import {
  gatewayIsStopping,
  GATEWAY_STOPPING_MESSAGE,
} from "#outer/runtime/gateway-started"
import type { JsonRpcId, RuntimeRpcClientMessage } from "@outer/gate"
import { JsonRpcErrorCode } from "@outer/gate"
import { APP_SOCKET_FRAME_UNDECODABLE } from "@outer/gate/contracts/contract-translation"
import type { ContractSocketTranslator } from "@outer/gate/contracts/contract-translation"
import type { GatewaySocketBackpressure } from "@outer/gate/http"
import { Cause, Effect, Option, Schema } from "effect"
import type { Socket } from "effect/socket"
import {
  dispatchRuntimeRpcRequest,
  jsonRpcError,
  RuntimeRpcCustomErrorCode,
} from "#outer/gateway/http/runtime-rpc-dispatcher"
import {
  decodeRuntimeSocketFrame,
  responseErrorMessage,
  type RuntimeSocketFrameDecodeResult,
} from "#outer/gateway/http/socket-codecs"
import {
  GATEWAY_SOCKET_REQUESTS_WAITING,
  type GatewaySocketEnding,
  runGatewaySocket,
} from "#outer/gateway/http/socket-transport"
import type { GatewaySocketConnection } from "#outer/gateway/http/types"

const decodeErrorCode = {
  parseError: JsonRpcErrorCode.parseError,
  invalidRequest: JsonRpcErrorCode.invalidRequest,
  methodNotFound: JsonRpcErrorCode.methodNotFound,
  invalidParams: JsonRpcErrorCode.invalidParams,
} as const

const decodeRequestId = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ id: Schema.Union([Schema.String, Schema.Number]) }),
  ),
)

const requestIdOf = (message: string | Uint8Array): JsonRpcId | undefined =>
  Option.match(
    decodeRequestId(
      typeof message === "string" ? message : new TextDecoder().decode(message),
    ),
    { onNone: () => undefined, onSome: (frame) => frame.id },
  )

function refuseOverLimit(
  connection: GatewaySocketConnection,
  id: JsonRpcId | null,
  limit: { readonly kind: "waiting"; readonly requests: number },
) {
  connection.sendJson(
    jsonRpcError({
      id,
      code: RuntimeRpcCustomErrorCode.requestBudgetExceeded,
      message:
        "This connection has too many requests waiting, so the request was not run; send it again once earlier answers arrive.",
      data: { code: "conflict", limit },
    }),
  )
}

function refuseUndecodable(
  connection: GatewaySocketConnection,
  decoded: Exclude<
    RuntimeSocketFrameDecodeResult,
    { readonly _tag: "request" }
  >,
) {
  connection.sendJson(
    jsonRpcError({
      id: "id" in decoded ? decoded.id : null,
      code: decodeErrorCode[decoded._tag],
      message: decoded.message,
      data: {
        code: APP_SOCKET_FRAME_UNDECODABLE,
        frame: "method" in decoded ? decoded.method : null,
      },
    }),
  )
}

export function runRpcSocket<A, E, R, CloseE = never, CloseR = never>(input: {
  readonly socket: Socket.Socket
  readonly backpressure?: GatewaySocketBackpressure
  readonly contract: ContractSocketTranslator | null
  readonly numbered: boolean
  readonly fairnessKey: string
  readonly connection?: {
    readonly connectionId: string
    readonly personId: string
  }
  readonly onOpen: (connection: GatewaySocketConnection) => void
  readonly onClose?: (
    ending: GatewaySocketEnding,
  ) => void | Effect.Effect<void, CloseE, CloseR>
  readonly handle: (
    connection: GatewaySocketConnection,
    request: RuntimeRpcClientMessage,
  ) => Effect.Effect<A, E, R>
}) {
  return runGatewaySocket({
    socket: input.socket,
    backpressure: input.backpressure,
    contract: input.contract,
    numbered: input.numbered,
    fairnessKey: input.fairnessKey,
    ...(input.connection === undefined ? {} : { connection: input.connection }),
    onOpen: input.onOpen,
    onClose: input.onClose,
    refuse: (connection, message) => {
      const id = requestIdOf(message)
      if (id !== undefined)
        refuseOverLimit(connection, id, {
          kind: "waiting",
          requests: GATEWAY_SOCKET_REQUESTS_WAITING,
        })
    },
    onMessage: (connection, message) => {
      let requestId: JsonRpcId | null = null
      let method: string | null = null
      return Effect.gen(function* () {
        const decoded = yield* decodeRuntimeSocketFrame(message)
        if (decoded._tag !== "request") {
          refuseUndecodable(connection, decoded)
          return
        }
        requestId = decoded.request.id
        method = decoded.request.method
        if (yield* gatewayIsStopping) {
          connection.sendJson(
            jsonRpcError({
              id: requestId,
              code: RuntimeRpcCustomErrorCode.runtimeSocketError,
              message: GATEWAY_STOPPING_MESSAGE,
            }),
          )
          return
        }
        yield* dispatchRuntimeRpcRequest({
          connection,
          request: decoded.request,
          handle: (request) => input.handle(connection, request),
        })
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            connection.sendJson(
              jsonRpcError({
                id: requestId,
                code: RuntimeRpcCustomErrorCode.runtimeSocketError,
                message: responseErrorMessage(error),
              }),
            )
          }),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logError(
                "A socket request failed inside the Gateway; it is answered internal and the connection stays.",
                { method, cause: Cause.pretty(cause) },
              ).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    if (requestId !== null)
                      connection.sendJson(
                        jsonRpcError({
                          id: requestId,
                          code: JsonRpcErrorCode.internalError,
                          message:
                            "The request failed inside the Gateway, so it was not completed.",
                          data: { code: "internal", method },
                        }),
                      )
                  }),
                ),
              ),
        ),
      )
    },
  })
}
