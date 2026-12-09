import { ExecutorClassSchema } from "@outer/settlement"
import { Schema } from "effect"

export const OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION =
  "outer.model-transport.v2" as const

export const ProcessorModelTransportProtocolVersionSchema = Schema.Literal(
  OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION,
)

/**
 * Opaque values that native provider libraries may place in their request.
 * The host replaces them at the authorized model-route boundary and never
 * returns the replacement bytes to the confined Processor.
 */
export const OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER =
  "outer-model-transport-credential.v1" as const
export const OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER =
  "outer-model-transport-account.v1" as const

const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const NonNegativeFiniteNumberSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(0),
)
const ModelTransportStreamIdSchema = Schema.NonEmptyString
const ModelTransportHeadersSchema = Schema.Record(Schema.String, Schema.String)
const ModelTransportRequestTargetSchema = Schema.String.check(
  Schema.isPattern(/^\/(?!\/)[^\s#]*$/u),
)
const Base64DataSchema = Schema.String.check(
  Schema.makeFilter((data) =>
    data.length % 4 === 0
      ? undefined
      : "Base64 data has a length that is a multiple of four.",
  ),
  Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/u),
)

const ProcessorModelTransportBytesSchema = Schema.Struct({
  encoding: Schema.Literal("base64"),
  data: Base64DataSchema,
})
export const ProcessorModelTransportOpenInputSchema = Schema.Struct({
  protocolVersion: ProcessorModelTransportProtocolVersionSchema,
  transport: Schema.Literals(["http", "websocket"]),
  semanticRequestId: Schema.optional(Schema.NonEmptyString),
  physicalAttemptIndex: Schema.optional(NonNegativeIntegerSchema),
  relationship: Schema.optional(Schema.Literals(["initial", "retry"])),
  /** Path and query relative to the host-bound route. Never an origin or URL. */
  requestTarget: ModelTransportRequestTargetSchema,
  method: Schema.optional(Schema.NonEmptyString),
  headers: Schema.optional(ModelTransportHeadersSchema),
  protocols: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  body: Schema.optional(ProcessorModelTransportBytesSchema),
  requestBodyMode: Schema.optional(Schema.Literals(["complete", "stream"])),
})
export type ProcessorModelTransportOpenInput = Schema.Schema.Type<
  typeof ProcessorModelTransportOpenInputSchema
>

export const ProcessorModelTransportSendInputSchema = Schema.Struct({
  streamId: ModelTransportStreamIdSchema,
  frame: ProcessorModelTransportBytesSchema,
  binary: Schema.optional(Schema.Boolean),
})
export type ProcessorModelTransportSendInput = Schema.Schema.Type<
  typeof ProcessorModelTransportSendInputSchema
>

export const ProcessorModelTransportStreamInputSchema = Schema.Struct({
  streamId: ModelTransportStreamIdSchema,
})
export const ProcessorModelTransportCloseInputSchema = Schema.Struct({
  streamId: ModelTransportStreamIdSchema,
  code: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1_000, maximum: 4_999 }),
    ),
  ),
  reason: Schema.optional(Schema.String),
})
export type ProcessorModelTransportCloseInput = Schema.Schema.Type<
  typeof ProcessorModelTransportCloseInputSchema
>

const ProcessorModelTransportGrantViewSchema = Schema.Struct({
  grantId: Schema.NonEmptyString,
  semanticRequestId: Schema.NonEmptyString,
  attemptTicketId: Schema.NonEmptyString,
  physicalAttemptIndex: NonNegativeIntegerSchema,
  resourceGrantId: Schema.NonEmptyString,
  subleaseId: Schema.NonEmptyString,
  executorClass: ExecutorClassSchema,
  routeRef: Schema.Struct({
    accessProviderId: Schema.NonEmptyString,
    routeId: Schema.NonEmptyString,
  }),
  deadlineAt: Schema.NullOr(Schema.NonEmptyString),
})
export type ProcessorModelTransportGrantView = Schema.Schema.Type<
  typeof ProcessorModelTransportGrantViewSchema
>

const ProcessorModelTransportOpenedEventSchema = Schema.Struct({
  type: Schema.Literal("opened"),
  streamId: ModelTransportStreamIdSchema,
  sequence: NonNegativeIntegerSchema,
  transport: Schema.Literals(["http", "websocket"]),
  grant: ProcessorModelTransportGrantViewSchema,
  status: Schema.optional(NonNegativeIntegerSchema),
  statusText: Schema.optional(Schema.String),
  headers: Schema.optional(ModelTransportHeadersSchema),
  protocol: Schema.optional(Schema.String),
  extensions: Schema.optional(Schema.String),
})
const ProcessorModelTransportFrameEventSchema = Schema.Struct({
  type: Schema.Literal("frame"),
  streamId: ModelTransportStreamIdSchema,
  sequence: NonNegativeIntegerSchema,
  data: ProcessorModelTransportBytesSchema,
  binary: Schema.Boolean,
})
const ProcessorModelTransportClosedEventSchema = Schema.Struct({
  type: Schema.Literal("closed"),
  streamId: ModelTransportStreamIdSchema,
  sequence: NonNegativeIntegerSchema,
  code: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 0, maximum: 65_535 }),
    ),
  ),
  reason: Schema.optional(Schema.String),
  wasClean: Schema.optional(Schema.Boolean),
})
const ProcessorModelTransportErrorFields = {
  code: Schema.NonEmptyString,
  message: Schema.NonEmptyString,
  retryable: Schema.Boolean,
}

export class ProcessorModelTransportError extends Schema.TaggedError<ProcessorModelTransportError>()(
  "ProcessorModelTransportError",
  ProcessorModelTransportErrorFields,
) {}

const ProcessorModelTransportFailedEventSchema = Schema.Struct({
  type: Schema.Literal("failed"),
  streamId: ModelTransportStreamIdSchema,
  sequence: NonNegativeIntegerSchema,
  error: Schema.Struct(ProcessorModelTransportErrorFields),
})

export const ProcessorModelTransportEventSchema = Schema.Union([
  ProcessorModelTransportOpenedEventSchema,
  ProcessorModelTransportFrameEventSchema,
  ProcessorModelTransportClosedEventSchema,
  ProcessorModelTransportFailedEventSchema,
])
export type ProcessorModelTransportEvent = Schema.Schema.Type<
  typeof ProcessorModelTransportEventSchema
>

export const ProcessorModelTransportOpenResultSchema = Schema.Struct({
  protocolVersion: ProcessorModelTransportProtocolVersionSchema,
  streamId: ModelTransportStreamIdSchema,
  transport: Schema.Literals(["http", "websocket"]),
  grant: ProcessorModelTransportGrantViewSchema,
  openedAt: Schema.NonEmptyString,
  closedAt: Schema.NonEmptyString,
  bytesSent: NonNegativeIntegerSchema,
  bytesReceived: NonNegativeIntegerSchema,
  framesSent: NonNegativeIntegerSchema,
  framesReceived: NonNegativeIntegerSchema,
  transportReceiptEvidenceRef: Schema.NonEmptyString,
})
export type ProcessorModelTransportOpenResult = Schema.Schema.Type<
  typeof ProcessorModelTransportOpenResultSchema
>

export const ProcessorModelTransportMutationResultSchema = Schema.Struct({
  protocolVersion: ProcessorModelTransportProtocolVersionSchema,
  streamId: ModelTransportStreamIdSchema,
  accepted: Schema.Literal(true),
})
export type ProcessorModelTransportMutationResult = Schema.Schema.Type<
  typeof ProcessorModelTransportMutationResultSchema
>

const ProcessorModelTransportUsageSchema = Schema.Struct({
  input: Schema.optional(NonNegativeIntegerSchema),
  output: Schema.optional(NonNegativeIntegerSchema),
  cacheRead: Schema.optional(NonNegativeIntegerSchema),
  cacheWrite: Schema.optional(NonNegativeIntegerSchema),
  inputTokens: Schema.optional(NonNegativeIntegerSchema),
  outputTokens: Schema.optional(NonNegativeIntegerSchema),
  reasoningTokens: Schema.optional(NonNegativeIntegerSchema),
  total: Schema.optional(NonNegativeFiniteNumberSchema),
  totalTokens: Schema.optional(NonNegativeIntegerSchema),
})
export type ProcessorModelTransportUsage = Schema.Schema.Type<
  typeof ProcessorModelTransportUsageSchema
>

export const ProcessorModelTransportRouteSchema = Schema.Struct({
  accessProviderId: Schema.NonEmptyString,
  routeId: Schema.NonEmptyString,
})
export type ProcessorModelTransportRoute = Schema.Schema.Type<
  typeof ProcessorModelTransportRouteSchema
>

export const decodeProcessorModelTransportUsage = Schema.decodeUnknownSync(
  ProcessorModelTransportUsageSchema,
)

export interface ProcessorModelTransportOpenOptions {
  readonly signal?: AbortSignal
}

export interface ProcessorModelTransportRuntime {
  readonly route: ProcessorModelTransportRoute
  readonly open: (
    input: ProcessorModelTransportOpenInput,
    onEvent: (event: ProcessorModelTransportEvent) => void | Promise<void>,
    options?: ProcessorModelTransportOpenOptions,
  ) => Promise<ProcessorModelTransportOpenResult>
  readonly send: (
    input: ProcessorModelTransportSendInput,
  ) => Promise<ProcessorModelTransportMutationResult>
  readonly halfClose: (
    streamId: string,
  ) => Promise<ProcessorModelTransportMutationResult>
  readonly close: (
    input: ProcessorModelTransportCloseInput,
  ) => Promise<ProcessorModelTransportMutationResult>
  /** Records one semantic provider turn before its first transport attempt. */
  readonly beginModelTurn: () => number
  /** Records usage parsed and reported by the native Processor. */
  readonly recordModelUsage: (usage: ProcessorModelTransportUsage) => void
}
