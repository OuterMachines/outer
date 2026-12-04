import type { JsonRpcId, RuntimeRpcClientMessage } from "@outer/gate"
import { RuntimeRpcClientResultSchemaByMethod } from "@outer/gate/contracts/runtime-rpc"
import { Effect, Predicate, Schema } from "effect"
import { runtimeRpcDeferredEffect } from "#outer/runtime/services/runtime-rpc-deferred-effect"
import type { GatewaySocketConnection } from "#outer/gateway/http/types"

export const RuntimeRpcCustomErrorCode = {
  runtimeInstanceMismatch: -32001,
  runtimeSocketError: -32002,
  contractRevisionRefused: -32003,
  requestBudgetExceeded: -32004,
} as const

function jsonRpcSuccess<Result>(id: JsonRpcId, result?: Result) {
  return {
    jsonrpc: "2.0" as const,
    id,
    result: result === undefined ? {} : result,
  }
}

export function jsonRpcError<Data>(input: {
  readonly id: JsonRpcId | null
  readonly code: number
  readonly message: string
  readonly data?: Data
}) {
  return {
    jsonrpc: "2.0" as const,
    id: input.id,
    error: {
      code: input.code,
      message: input.message,
      ...(input.data === undefined ? {} : { data: input.data }),
    },
  }
}

export function jsonRpcNotification<Params>(method: string, params: Params) {
  return { jsonrpc: "2.0" as const, method, params }
}

const runtimeRpcNoResponseSymbol = Symbol.for(
  "@outer/distro/RuntimeRpcNoResponse",
)
type RuntimeRpcNoResponse = {
  readonly [runtimeRpcNoResponseSymbol]: true
}
export const runtimeRpcNoResponse: RuntimeRpcNoResponse = {
  [runtimeRpcNoResponseSymbol]: true,
}

function shouldSendResponse(value: unknown): boolean {
  return !Predicate.hasProperty(value, runtimeRpcNoResponseSymbol)
}

function sendJsonRpcSuccess<S extends Schema.Top>(
  connection: GatewaySocketConnection,
  id: JsonRpcId,
  schema: S,
  result: unknown,
): Effect.Effect<void, Schema.SchemaError, S["DecodingServices"]> {
  return Effect.gen(function* () {
    const validated = yield* Schema.decodeUnknownEffect(schema)(result)
    connection.sendJson(jsonRpcSuccess(id, validated))
  })
}

export function dispatchRuntimeRpcRequest<A, E, R>(input: {
  readonly connection: GatewaySocketConnection
  readonly request: RuntimeRpcClientMessage
  readonly handle: (request: RuntimeRpcClientMessage) => Effect.Effect<A, E, R>
}): Effect.Effect<void, E | Schema.SchemaError, R> {
  const { connection, request } = input
  return Effect.gen(function* () {
    const result = yield* input.handle(request)
    if (!shouldSendResponse(result)) return
    yield* sendJsonRpcSuccess(
      connection,
      request.id,
      RuntimeRpcClientResultSchemaByMethod[request.method],
      result === undefined ? {} : result,
    )
    const deferred = runtimeRpcDeferredEffect(result)
    if (deferred)
      yield* deferred.pipe(
        Effect.catch(() => Effect.void),
        Effect.forkDetach({ startImmediately: true }),
      )
  })
}
