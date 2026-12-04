import {
  findProtocol,
  type ProtocolBoundaryRecord,
} from "@outer/services/protocols"
import { Option, Schema } from "effect"
import { isPluginRuntimeLifecycleOperation } from "./lifecycle-boundary.js"

function contributionProtocolId(record: ProtocolBoundaryRecord | undefined) {
  const decoded = Schema.decodeUnknownOption(
    Schema.Struct({ protocol: Schema.Struct({ id: Schema.String }) }),
  )(record)
  return Option.isSome(decoded) ? decoded.value.protocol.id : null
}

function providerProtocolOperation(input: {
  readonly provider: ProtocolBoundaryRecord
  readonly operation: string
}) {
  if (isPluginRuntimeLifecycleOperation(input.operation)) {
    return {
      kind: "error",
      code: "protocol_lifecycle_operation",
      message: `Operation "${input.operation}" is a plugin-runtime lifecycle operation.`,
      data: { operation: input.operation },
    } as const
  }
  const protocolId = contributionProtocolId(input.provider)
  if (!protocolId) {
    return {
      kind: "error",
      code: "protocol_missing",
      message: `Provider operation "${input.operation}" requires a declared protocol.`,
      data: { operation: input.operation },
    } as const
  }
  const protocol = findProtocol(protocolId)
  if (!protocol) {
    return {
      kind: "error",
      code: "protocol_unknown",
      message: `Provider protocol "${protocolId}" is not registered.`,
      data: { protocolId },
    } as const
  }
  const operation = protocol.operations[input.operation]
  if (!operation) {
    return {
      kind: "error",
      code: "protocol_operation_unknown",
      message: `Protocol "${protocol.id}" does not declare operation "${input.operation}".`,
      data: {
        protocolId: protocol.id,
        protocolVersion: protocol.version,
        operation: input.operation,
      },
    } as const
  }
  return { kind: "operation", protocol, operation } as const
}

export function decodeProviderProtocolPayload(input: {
  readonly provider: ProtocolBoundaryRecord
  readonly operation: string
  readonly direction: "request" | "response"
  readonly payload: unknown
}) {
  const protocolOperation = providerProtocolOperation(input)
  if (protocolOperation.kind !== "operation") return protocolOperation
  const schema =
    input.direction === "request"
      ? protocolOperation.operation.request
      : protocolOperation.operation.response
  try {
    if (schema === Schema.Void && input.payload !== undefined) {
      throw new Error("Void protocol payload must be absent.")
    }
    return {
      kind: "decoded",
      value: Schema.decodeUnknownSync(schema)(input.payload, {
        onExcessProperty: "error",
      }),
    } as const
  } catch (error) {
    return {
      kind: "error",
      code:
        input.direction === "request"
          ? "protocol_request_decode_failed"
          : "protocol_response_decode_failed",
      message: `Protocol "${protocolOperation.protocol.id}" ${input.direction} payload failed to decode for operation "${input.operation}": ${
        error instanceof Error ? error.message : String(error)
      }`,
      data: {
        protocolId: protocolOperation.protocol.id,
        protocolVersion: protocolOperation.protocol.version,
        operation: input.operation,
        direction: input.direction,
      },
    } as const
  }
}
