import {
  type JsonRpcId,
  JsonRpcRequestSchema,
  type RuntimeRpcClientMessage,
  RuntimeRpcClientMessageSchema,
  RuntimeRpcClientMethodSchema,
} from "@outer/gate"
import { Effect, Option, Result, Schema } from "effect"
import { socketMessageToText } from "#outer/gateway/http/socket-transport"

const JsonUnknownFromStringSchema = Schema.fromJsonString(Schema.Unknown)
const SocketRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type SocketRecord = Schema.Schema.Type<typeof SocketRecordSchema>
const decodeJsonUnknownFromStringOption = Schema.decodeUnknownOption(
  JsonUnknownFromStringSchema,
)
const decodeClientMessageResult = Schema.decodeUnknownResult(
  RuntimeRpcClientMessageSchema,
)
const MAX_UNDECODABLE_FRAME_MESSAGE = 400

export function responseErrorMessage(error: unknown): string {
  const parsed = Schema.decodeUnknownOption(Schema.instanceOf(Error))(error)
  return Option.isSome(parsed) ? parsed.value.message : String(error)
}

function recordFromUnknown(value: unknown): SocketRecord {
  const parsed = Schema.decodeUnknownOption(SocketRecordSchema)(value)
  return Option.isSome(parsed) ? parsed.value : {}
}

export function decodeRuntimeSocketFrame(
  message: string | Uint8Array,
): Effect.Effect<RuntimeSocketFrameDecodeResult> {
  return Effect.sync((): RuntimeSocketFrameDecodeResult => {
    const parsed = decodeJsonUnknownFromStringOption(
      socketMessageToText(message),
    )
    if (Option.isNone(parsed)) {
      return {
        _tag: "parseError",
        message: "Invalid JSON in runtime JSON-RPC request",
      }
    }

    const envelope = Schema.decodeUnknownOption(JsonRpcRequestSchema)(
      parsed.value,
    )
    if (envelope._tag === "None") {
      return {
        _tag: "invalidRequest",
        method: Option.getOrNull(
          Schema.decodeUnknownOption(Schema.NonEmptyString)(
            recordFromUnknown(parsed.value)["method"],
          ),
        ),
        message: "Invalid runtime JSON-RPC request",
      }
    }

    const request = envelope.value
    if (!Schema.is(RuntimeRpcClientMethodSchema)(request.method)) {
      return {
        _tag: "methodNotFound",
        id: request.id,
        method: request.method,
        message: `Runtime JSON-RPC method not found: ${request.method}`,
      }
    }

    const decoded = decodeClientMessageResult(parsed.value, {
      onExcessProperty: "error",
    })
    if (Result.isFailure(decoded)) {
      return {
        _tag: "invalidParams",
        id: request.id,
        method: request.method,
        message:
          `The Gateway could not decode the socket request ${request.method}: ${decoded.failure.message}`.slice(
            0,
            MAX_UNDECODABLE_FRAME_MESSAGE,
          ),
      }
    }

    return {
      _tag: "request",
      request: decoded.success,
    }
  })
}

export type RuntimeSocketFrameDecodeResult =
  | {
      readonly _tag: "request"
      readonly request: RuntimeRpcClientMessage
    }
  | {
      readonly _tag: "parseError"
      readonly message: string
    }
  | {
      readonly _tag: "invalidRequest"
      readonly method: string | null
      readonly message: string
    }
  | {
      readonly _tag: "methodNotFound"
      readonly id: JsonRpcId
      readonly method: string
      readonly message: string
    }
  | {
      readonly _tag: "invalidParams"
      readonly id: JsonRpcId
      readonly method: string
      readonly message: string
    }
