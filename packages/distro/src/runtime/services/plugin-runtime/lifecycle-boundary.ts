import {
  PluginRuntimeLifecycleDefinitionRequestSchema,
  PluginRuntimeLifecycleDefinitionResponseSchema,
  type PluginRuntimeLifecycleOperation,
  PluginRuntimeLifecycleResolveStateRequestSchema,
  PluginRuntimeLifecycleResolveStateResponseSchema,
  PluginRuntimeLifecycleStartRequestSchema,
  PluginRuntimeLifecycleStartResponseSchema,
  PluginRuntimeLifecycleStopRequestSchema,
  PluginRuntimeLifecycleStopResponseSchema,
} from "@outer/gate/contracts"
import { Schema } from "effect"

type LifecyclePayloadDirection = "request" | "response"

const pluginRuntimeLifecycleOperations: ReadonlySet<string> = new Set([
  "definition",
  "resolveState",
  "start",
  "stop",
])

type LifecycleDecodeErrorCode =
  | "plugin_runtime_lifecycle_operation_unknown"
  | "plugin_runtime_lifecycle_request_decode_failed"
  | "plugin_runtime_lifecycle_response_decode_failed"

type LifecycleDecodeError = {
  readonly kind: "error"
  readonly code: LifecycleDecodeErrorCode
  readonly message: string
  readonly data: {
    readonly operation: string
    readonly direction?: LifecyclePayloadDirection
  }
}

type LifecycleDecodeSuccess = {
  readonly kind: "decoded"
  readonly operation: PluginRuntimeLifecycleOperation
  readonly direction: LifecyclePayloadDirection
  readonly value: unknown
}

export function isPluginRuntimeLifecycleOperation(
  operation: string,
): operation is PluginRuntimeLifecycleOperation {
  return pluginRuntimeLifecycleOperations.has(operation)
}

function decodeLifecyclePayload(input: {
  readonly operation: PluginRuntimeLifecycleOperation
  readonly direction: LifecyclePayloadDirection
  readonly schema: Schema.Decoder<unknown>
  readonly payload: unknown
}): LifecycleDecodeSuccess | LifecycleDecodeError {
  try {
    return {
      kind: "decoded",
      operation: input.operation,
      direction: input.direction,
      value: Schema.decodeUnknownSync(input.schema)(input.payload),
    }
  } catch (error) {
    return {
      kind: "error",
      code:
        input.direction === "request"
          ? "plugin_runtime_lifecycle_request_decode_failed"
          : "plugin_runtime_lifecycle_response_decode_failed",
      message: `Plugin-runtime lifecycle ${input.direction} payload failed to decode for operation "${input.operation}": ${
        error instanceof Error ? error.message : String(error)
      }`,
      data: {
        operation: input.operation,
        direction: input.direction,
      },
    }
  }
}

export function decodePluginRuntimeLifecyclePayload(input: {
  readonly operation: string
  readonly direction: LifecyclePayloadDirection
  readonly payload: unknown
}) {
  if (!isPluginRuntimeLifecycleOperation(input.operation)) {
    return {
      kind: "error",
      code: "plugin_runtime_lifecycle_operation_unknown",
      message: `Operation "${input.operation}" is not a plugin-runtime lifecycle operation.`,
      data: { operation: input.operation },
    } as const
  }

  switch (input.operation) {
    case "definition":
      if (input.direction === "request") {
        return decodeLifecyclePayload({
          operation: input.operation,
          direction: input.direction,
          schema: PluginRuntimeLifecycleDefinitionRequestSchema,
          payload: input.payload,
        })
      }
      return decodeLifecyclePayload({
        operation: input.operation,
        direction: input.direction,
        schema: PluginRuntimeLifecycleDefinitionResponseSchema,
        payload: input.payload,
      })
    case "resolveState":
      if (input.direction === "request") {
        return decodeLifecyclePayload({
          operation: input.operation,
          direction: input.direction,
          schema: PluginRuntimeLifecycleResolveStateRequestSchema,
          payload: input.payload,
        })
      }
      return decodeLifecyclePayload({
        operation: input.operation,
        direction: input.direction,
        schema: PluginRuntimeLifecycleResolveStateResponseSchema,
        payload: input.payload,
      })
    case "start":
      if (input.direction === "request") {
        return decodeLifecyclePayload({
          operation: input.operation,
          direction: input.direction,
          schema: PluginRuntimeLifecycleStartRequestSchema,
          payload: input.payload,
        })
      }
      return decodeLifecyclePayload({
        operation: input.operation,
        direction: input.direction,
        schema: PluginRuntimeLifecycleStartResponseSchema,
        payload: input.payload,
      })
    case "stop":
      if (input.direction === "request") {
        return decodeLifecyclePayload({
          operation: input.operation,
          direction: input.direction,
          schema: PluginRuntimeLifecycleStopRequestSchema,
          payload: input.payload,
        })
      }
      return decodeLifecyclePayload({
        operation: input.operation,
        direction: input.direction,
        schema: PluginRuntimeLifecycleStopResponseSchema,
        payload: input.payload,
      })
  }
  return input.operation satisfies never
}
