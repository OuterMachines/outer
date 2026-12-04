import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import { PluginDataOperationSchema } from "@outer/gate/contracts/plugin-data"
import { PlaceDriverOpeningSchema } from "@outer/services/place"
import {
  FrameError,
  jsonFrameCodec,
  makeFrameReader,
} from "@outer/process-environment/frame"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import {
  mayHoldLoneSurrogate,
  wellFormedJsonValue,
} from "#outer/shared/well-formed-json"

export const PLUGIN_HOST_PROTOCOL_VERSION = 3 as const

const PluginHostErrorSchema = Schema.Struct({
  message: Schema.String,
  code: Schema.optional(Schema.String),
  data: Schema.optional(Schema.Unknown),
})
export type PluginHostError = Schema.Schema.Type<typeof PluginHostErrorSchema>

export const PluginHostTargetSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("built"),
    modulePath: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin-module"),
    modulePath: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("source"),
    root: Schema.String,
  }),
])
export type PluginHostTarget = Schema.Schema.Type<typeof PluginHostTargetSchema>

export const PluginHostAdapterSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("infrastructure-host-provider"),
    modulePath: Schema.String,
    exportName: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("credential-registry"),
    modulePath: Schema.String,
    serviceId: Schema.String,
    context: Schema.Json,
  }),
  Schema.Struct({
    kind: Schema.Literal("private-network"),
    modulePath: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("network-option"),
    modulePath: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("place-driver"),
    modulePath: Schema.String,
    exportName: Schema.String,
    opening: PlaceDriverOpeningSchema,
  }),
])
export type PluginHostAdapter = Schema.Schema.Type<
  typeof PluginHostAdapterSchema
>

const ByteFrames = [
  Schema.Struct({
    kind: Schema.Literal("byte_data"),
    streamId: Schema.String,
    data: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("byte_end"),
    streamId: Schema.String,
    error: Schema.optional(Schema.String),
  }),
]

const PluginHostSourceDefinitionSchema = Schema.Struct({
  manifest: Schema.Unknown,
  contributions: Schema.Unknown,
  triggerSurface: Schema.optional(Schema.Unknown),
})
export type PluginHostSourceDefinition = Schema.Schema.Type<
  typeof PluginHostSourceDefinitionSchema
>

const settled = <Fields extends Schema.Struct.Fields>(fields: Fields) => [
  Schema.Struct({
    ...fields,
    ok: Schema.Literal(true),
    result: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({
    ...fields,
    ok: Schema.Literal(false),
    error: PluginHostErrorSchema,
  }),
]

export const GatewayToPluginHostFrameSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("load"),
    protocolVersion: Schema.Literal(PLUGIN_HOST_PROTOCOL_VERSION),
    moduleId: Schema.String,
    target: PluginHostTargetSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("open"),
    instanceId: Schema.String,
    moduleId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("request"),
    instanceId: Schema.String,
    callId: Schema.String,
    request: Schema.Unknown,
    data: Schema.Boolean,
  }),
  ...settled({
    kind: Schema.Literal("host_result"),
    hostCallId: Schema.String,
  }),
  ...settled({
    kind: Schema.Literal("data_result"),
    dataCallId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("close"),
    instanceId: Schema.String,
    reason: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("adapter_open"),
    adapterId: Schema.String,
    adapter: PluginHostAdapterSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("adapter_call"),
    adapterId: Schema.String,
    callId: Schema.String,
    method: Schema.String,
    args: Schema.Unknown,
  }),
  ...settled({
    kind: Schema.Literal("callback_result"),
    callbackId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("adapter_cancel"),
    callId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("adapter_close"),
    adapterId: Schema.String,
  }),
  ...ByteFrames,
])
export type GatewayToPluginHostFrame = Schema.Schema.Type<
  typeof GatewayToPluginHostFrameSchema
>

export const PluginHostToGatewayFrameSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("loaded"),
    moduleId: Schema.String,
    source: Schema.optional(PluginHostSourceDefinitionSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("load_failed"),
    moduleId: Schema.String,
    message: Schema.String,
    file: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("opened"),
    instanceId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("open_failed"),
    instanceId: Schema.String,
    message: Schema.String,
  }),
  ...settled({
    kind: Schema.Literal("response"),
    callId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("stream_frame"),
    instanceId: Schema.String,
    frame: Schema.Unknown,
  }),
  Schema.Struct({
    kind: Schema.Literal("host_call"),
    instanceId: Schema.String,
    hostCallId: Schema.String,
    request: Schema.Unknown,
  }),
  Schema.Struct({
    kind: Schema.Literal("data_call"),
    callId: Schema.String,
    dataCallId: Schema.String,
    operation: PluginDataOperationSchema,
    input: Schema.Json,
  }),
  Schema.Struct({
    kind: Schema.Literal("closed"),
    instanceId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("stray_error"),
    errorCode: Schema.Literals(["uncaught_exception", "unhandled_rejection"]),
    message: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("adapter_closed"),
    adapterId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("adapter_opened"),
    adapterId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("adapter_open_failed"),
    adapterId: Schema.String,
    message: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("callback"),
    callId: Schema.String,
    callbackId: Schema.String,
    name: Schema.String,
    args: Schema.Unknown,
  }),
  ...ByteFrames,
])
export type PluginHostToGatewayFrame = Schema.Schema.Type<
  typeof PluginHostToGatewayFrameSchema
>

const PLUGIN_HOST_FRAME_BYTES = 64 * 1024 * 1024

const gatewayToPluginHost = jsonFrameCodec(GatewayToPluginHostFrameSchema)
const pluginHostToGateway = jsonFrameCodec(PluginHostToGatewayFrameSchema)

export const encodeGatewayToPluginHostFrame = gatewayToPluginHost.encode
export const decodeGatewayToPluginHostFrame = gatewayToPluginHost.decode
export const encodePluginHostToGatewayFrame = pluginHostToGateway.encode

type DecodedPluginHostToGatewayFrame = {
  readonly frame: PluginHostToGatewayFrame
  readonly repairedCharacters: number
}

const pluginHostFrameText = new TextDecoder("utf-8", { fatal: true })
const decodePluginHostToGatewayJson = Schema.decodeUnknownResult(
  Schema.fromJsonString(PluginHostToGatewayFrameSchema),
)
const decodeFrameJson = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.Unknown),
)
const decodePluginHostToGatewayValue = Schema.decodeUnknownResult(
  PluginHostToGatewayFrameSchema,
)

function unmatchedFrame(issue: { readonly message: string }) {
  return new FrameError({
    code: "frame_unreadable",
    message: `A frame did not match its channel's schema: ${issue.message}`,
  })
}

function wellFormedFrame(
  text: string,
): Result.Result<DecodedPluginHostToGatewayFrame, FrameError> {
  if (!mayHoldLoneSurrogate(text))
    return decodePluginHostToGatewayJson(text).pipe(
      Result.map((frame) => ({ frame, repairedCharacters: 0 })),
      Result.mapError(unmatchedFrame),
    )
  return decodeFrameJson(text).pipe(
    Result.map(wellFormedJsonValue),
    Result.flatMap((repaired) =>
      decodePluginHostToGatewayValue(repaired.value).pipe(
        Result.map((frame) => ({
          frame,
          repairedCharacters: repaired.repairedCharacters,
        })),
      ),
    ),
    Result.mapError(unmatchedFrame),
  )
}

export function decodeWellFormedPluginHostToGatewayFrame(
  payload: Uint8Array,
): Result.Result<DecodedPluginHostToGatewayFrame, FrameError> {
  return Result.try({
    try: () => pluginHostFrameText.decode(payload),
    catch: () =>
      new FrameError({
        code: "frame_unreadable",
        message: "A frame was not UTF-8 text.",
      }),
  }).pipe(Result.flatMap(wellFormedFrame))
}

export const pluginHostFrameReader = () =>
  makeFrameReader({ maxFrameBytes: PLUGIN_HOST_FRAME_BYTES })

const decodeGatewayRecordOption =
  Schema.decodeUnknownOption(GatewayRecordSchema)

function wireValue(value: GatewayUnknownValue): GatewayUnknownValue {
  const encoded = JSON.stringify(value)
  return encoded === undefined ? undefined : JSON.parse(encoded)
}

function errorDataFromUnknown(error: GatewayUnknownValue): GatewayRecord {
  if (error instanceof Error) {
    const data: GatewayRecord = {
      name: error.name,
      message: error.message,
    }
    if (error.stack !== undefined) data.stack = error.stack
    if ("code" in error && typeof error.code === "string")
      data.code = error.code
    if ("retryable" in error && typeof error.retryable === "boolean")
      data.retryable = error.retryable
    if (error.cause !== undefined) {
      data.cause = error.cause
      data.causeMessage = messageFromUnknown(error.cause)
    }
    return data
  }
  return { value: error }
}

export function errorDataRecord(error: GatewayUnknownValue): GatewayRecord {
  return Option.liftThrowable(() =>
    wireValue(errorDataFromUnknown(error)),
  )().pipe(
    Option.flatMap(decodeGatewayRecordOption),
    Option.getOrElse(() => ({ message: messageFromUnknown(error) })),
  )
}

export function pluginHostError(error: GatewayUnknownValue): PluginHostError {
  return {
    message: messageFromUnknown(error) || "The plugin call failed.",
    data: errorDataRecord(error),
  }
}
