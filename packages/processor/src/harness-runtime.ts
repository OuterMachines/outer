import type { Readable, Writable } from "node:stream"
import {
  OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
  type ProcessorModelTransportRoute,
  ProcessorModelTransportRouteSchema,
  type ProcessorModelTransportRuntime,
} from "@outer/processor/model-transport"
import { ToolAnnotationsSchema } from "@outer/gate/contracts/callable-admission"
import { Data, Schema } from "effect"
import type { ChildProcess } from "effect/process"

export const HARNESS_RECONNECT_REQUIRED_REFUSAL_CODE = "reconnect_required"

export const HarnessReconnectRequiredMetadataSchema = Schema.Struct({
  refusal: Schema.Struct({
    code: Schema.Literal(HARNESS_RECONNECT_REQUIRED_REFUSAL_CODE),
  }),
})

const ProcessorHarnessPlaceholderSlotsSchema = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[A-Z_][A-Z0-9_]*$/u)),
  Schema.Literal(OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER),
)
export type ProcessorHarnessPlaceholderSlots = Schema.Schema.Type<
  typeof ProcessorHarnessPlaceholderSlotsSchema
>

const ProcessorHarnessRuntimePackSourceSchema = Schema.Literals([
  "guest_installed",
  "host_ambient",
  "host_managed",
])
const ProcessorHarnessRuntimePackTargetSchema = Schema.Struct({
  platform: Schema.Literals(["darwin", "linux", "windows"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: Schema.Literals(["native", "baseline", "musl"]),
})
export const ProcessorHarnessRuntimePackResolveInputSchema = Schema.Struct({
  packId: Schema.NonEmptyString,
  entrypoint: Schema.NonEmptyString,
})
export type ProcessorHarnessRuntimePackResolveInput = Schema.Schema.Type<
  typeof ProcessorHarnessRuntimePackResolveInputSchema
>

const ProcessorHarnessRuntimePackResolutionSchema = Schema.Struct({
  packId: Schema.NonEmptyString,
  entrypoint: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  contentAddress: Schema.NonEmptyString,
  target: ProcessorHarnessRuntimePackTargetSchema,
  source: ProcessorHarnessRuntimePackSourceSchema,
  grantRef: Schema.NonEmptyString,
})
export type ProcessorHarnessRuntimePackResolution = Schema.Schema.Type<
  typeof ProcessorHarnessRuntimePackResolutionSchema
>

export const ProcessorHarnessSpawnInputSchema = Schema.Struct({
  grantRef: Schema.NonEmptyString,
  args: Schema.Array(Schema.String),
  cwd: Schema.optional(Schema.NonEmptyString),
  env: Schema.Record(Schema.String, Schema.UndefinedOr(Schema.String)),
  placeholderSlots: Schema.optional(ProcessorHarnessPlaceholderSlotsSchema),
})

export interface ProcessorHarnessSpawnInput {
  readonly grantRef: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly placeholderSlots?: ProcessorHarnessPlaceholderSlots
  readonly signal?: AbortSignal
}

export type ProcessorHarnessChildSignal = ChildProcess.Signal

export interface ProcessorHarnessChild {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  readonly killed: boolean
  readonly exitCode: number | null
  kill(signal: ProcessorHarnessChildSignal): boolean
  on(
    event: "exit",
    listener: (
      code: number | null,
      signal: ProcessorHarnessChildSignal | null,
    ) => void,
  ): void
  on(event: "error", listener: (error: Error) => void): void
  once(
    event: "exit",
    listener: (
      code: number | null,
      signal: ProcessorHarnessChildSignal | null,
    ) => void,
  ): void
  once(event: "error", listener: (error: Error) => void): void
  off(
    event: "exit",
    listener: (
      code: number | null,
      signal: ProcessorHarnessChildSignal | null,
    ) => void,
  ): void
  off(event: "error", listener: (error: Error) => void): void
}

export class ProcessorHarnessRuntimePackError extends Data.TaggedError(
  "ProcessorHarnessRuntimePackError",
)<{
  readonly code:
    | "grant_unavailable"
    | "grant_ambiguous"
    | "guest_runtime_unavailable"
    | "invalid_request"
    | "spawn_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

export interface ProcessorHarnessRuntimePacks {
  resolve(
    input: ProcessorHarnessRuntimePackResolveInput,
  ): Promise<ProcessorHarnessRuntimePackResolution>
  spawn(input: ProcessorHarnessSpawnInput): ProcessorHarnessChild
  locate?(input: {
    readonly grantRef: string
  }): Promise<{ readonly path: string }>
}

export const ProcessorHarnessNativeToolRequestSchema = Schema.Struct({
  toolName: Schema.NonEmptyString,
  toolCallId: Schema.optional(Schema.NonEmptyString),
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  runsChangedInput: Schema.optional(Schema.Literal(true)),
  returnsChangedResult: Schema.optional(Schema.Literal(true)),
  decidedByHarness: Schema.optional(Schema.Literal(true)),
  reviewedByHarness: Schema.optional(Schema.Literal(true)),
  annotations: Schema.optional(ToolAnnotationsSchema),
  answerWithinMs: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  place: Schema.optional(Schema.NonEmptyString),
  placeId: Schema.optional(Schema.NonEmptyString),
})
export type ProcessorHarnessNativeToolRequest = Schema.Schema.Type<
  typeof ProcessorHarnessNativeToolRequestSchema
>

const ProcessorHarnessNativeToolDecisionSchema = Schema.Union([
  Schema.Struct({
    decision: Schema.Literal("allow"),
    harnessId: Schema.NonEmptyString,
    toolName: Schema.NonEmptyString,
    changedArguments: Schema.optional(
      Schema.Record(Schema.String, Schema.Json),
    ),
  }),
  Schema.Struct({
    decision: Schema.Literal("deny"),
    harnessId: Schema.NonEmptyString,
    toolName: Schema.NonEmptyString,
    reason: Schema.Literals([
      "tool_disabled",
      "policy_unavailable",
      "policy_invalid",
      "interrupted",
    ]),
    message: Schema.NonEmptyString,
  }),
])
export type ProcessorHarnessNativeToolDecision = Schema.Schema.Type<
  typeof ProcessorHarnessNativeToolDecisionSchema
>
export type ProcessorHarnessChangedToolArguments = NonNullable<
  Extract<
    ProcessorHarnessNativeToolDecision,
    { readonly decision: "allow" }
  >["changedArguments"]
>

const ProcessorHarnessNativeToolResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unchanged") }),
  Schema.Struct({ kind: Schema.Literal("changed"), result: Schema.Json }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    message: Schema.NonEmptyString,
  }),
])
export type ProcessorHarnessNativeToolResult = Schema.Schema.Type<
  typeof ProcessorHarnessNativeToolResultSchema
>

const ProcessorHarnessSettingsSchema = Schema.Struct({
  serviceId: Schema.NonEmptyString,
  values: Schema.Record(Schema.String, Schema.Unknown),
  options: Schema.optional(
    Schema.Record(Schema.NonEmptyString, Schema.Boolean),
  ),
})
export type ProcessorHarnessSettings = Schema.Schema.Type<
  typeof ProcessorHarnessSettingsSchema
>

export const ProcessorHarnessEgressRouteSchema =
  ProcessorModelTransportRouteSchema
export type ProcessorHarnessEgressRoute = ProcessorModelTransportRoute

export const ProcessorHarnessModelEndpointAdapterReferenceSchema =
  Schema.Struct({
    id: Schema.NonEmptyString,
    version: Schema.NonEmptyString,
  })
export type ProcessorHarnessModelEndpointAdapterReference = Schema.Schema.Type<
  typeof ProcessorHarnessModelEndpointAdapterReferenceSchema
>

export type ProcessorHarnessModelEndpointFailureKind =
  | "authentication"
  | "permission"
  | "not_found"
  | "method_not_allowed"
  | "invalid_request"
  | "too_large"
  | "quota"
  | "rate_limit"
  | "unsupported"
  | "unavailable"

export interface ProcessorHarnessModelEndpointFailure {
  readonly kind: ProcessorHarnessModelEndpointFailureKind
  readonly code: string
  readonly message: string
}

export interface ProcessorHarnessModelEndpointAdapter extends ProcessorHarnessModelEndpointAdapterReference {
  readonly errorResponse: (
    failure: ProcessorHarnessModelEndpointFailure,
  ) => Response
  readonly response: (
    response: Response,
    failure: (cause: unknown) => ProcessorHarnessModelEndpointFailure,
  ) => Promise<Response>
  readonly requestHeaders?: (headers: Headers) => Headers
  readonly localResponse?: (request: Request) => Response | undefined
}

export const ProcessorHarnessModelEndpointInputSchema = Schema.Struct({
  adapterId: Schema.NonEmptyString,
  routeId: Schema.optional(Schema.NonEmptyString),
})
export type ProcessorHarnessModelEndpointInput = Schema.Schema.Type<
  typeof ProcessorHarnessModelEndpointInputSchema
>

export interface ProcessorHarnessModelEndpoint {
  readonly baseUrl: string
  close(): Promise<void>
}

export interface ProcessorHarnessLocalEndpoint {
  readonly baseUrl: string
  close(): Promise<void>
}

export type ProcessorHarnessLocalHandler = (
  request: Request,
) => Promise<Response>

export type ProcessorHarnessModelTransportRuntime =
  ProcessorModelTransportRuntime & {
    readonly serveHttp?: (
      input: ProcessorHarnessModelEndpointInput,
    ) => Promise<ProcessorHarnessModelEndpoint>
  }

type ProcessorHarnessCallSpeaker = "person" | "call"

export interface ProcessorHarnessCallRuntime {
  readonly offer: () => Promise<string>
  readonly answer: (sdp: string) => Promise<void>
  readonly turn: (input: {
    readonly speaker: ProcessorHarnessCallSpeaker
    readonly itemId: string
    readonly text: string
  }) => Promise<void>
  readonly continueInFreshSession: (text: string) => Promise<void>
  readonly hangUp: () => Promise<void>
}
