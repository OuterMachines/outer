import {
  JobCommandResultSchema,
  JobToolResultSchema,
  JobResourceMinimumsSchema,
} from "@outer/gate/contracts/space-resources/job-peer"
import { ExecutionSurfaceResourceQuantitiesSchema } from "@outer/gate/contracts/execution-surface-placement"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { TaskFolderNameSchema } from "@outer/gate/contracts/space-folders"
import {
  DeclaredJobRequirementsSchema,
  FolderByteRangeSchema,
  FolderFilePageSchema,
  TaskFileStageSchema,
  TaskFileFinishSchema,
  TaskFileResultSchema,
  FolderReadFileSchema,
  FolderFileTargetSchema,
  FolderPublishFileSchema,
  ProgramJobFileSchema,
  ProgramJobInputFileSchema,
  ProgramJobOutputFileSchema,
  SpaceResourceFailureSchema,
} from "@outer/gate/contracts/space-resources"
export { NativeInputAnswerSchema } from "@outer/gate/contracts/native-input"
export type { NativeInputAnswer } from "@outer/gate/contracts/native-input"
import {
  NativeInputRequestSchema,
  NativeInputAnswerSchema,
  type NativeInputAnswer,
} from "@outer/gate/contracts/native-input"
import {
  McpGetPromptResultSchema,
  McpReadResourceResultSchema,
} from "@outer/gate/contracts/mcp"
import { PluginRuntimeProviderTargetSchema } from "@outer/gate/contracts/plugin-runtime-services"
import {
  GatewayJsonObjectSchema,
  GatewayJsonValueSchema,
} from "@outer/gate/contracts/common"
import { HookedToolCallSchema } from "@outer/gate/contracts/tool-call-hooks"
import {
  type PlaceCallRequest,
  PlaceCallRequestSchema,
  type PlaceCallResult,
  PlaceCallResultSchema,
} from "#services/place/place"
import { ToolAnnotationsSchema } from "@outer/gate/contracts/callable-admission"
import { ManagedMcpServerToolSchema } from "@outer/gate/contracts/mcp"
export { hookInputOf, hookJsonOf } from "@outer/gate/contracts/tool-call-hooks"
import { RuntimePackAttemptGrantProjectionListSchema } from "@outer/gate/contracts/runtime-packs"

import {
  INVOCATION_RUNTIME_PROTOCOL_VERSION,
  type RunnerHostRpcMethod as ProtocolRunnerHostRpcMethod,
  type RunnerError,
  type RunnerHostRpcRequest,
  type RunnerHostRpcResponse,
} from "@outer/invocation-runtime-protocol"
import {
  OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION,
  ProcessorModelTransportCloseInputSchema,
  ProcessorModelTransportError,
  ProcessorModelTransportEventSchema,
  ProcessorModelTransportMutationResultSchema,
  ProcessorModelTransportOpenInputSchema,
  ProcessorModelTransportOpenResultSchema,
  ProcessorModelTransportProtocolVersionSchema,
  ProcessorModelTransportSendInputSchema,
  ProcessorModelTransportStreamInputSchema,
} from "@outer/processor/model-transport"
import {
  type LlmAdmission,
  LlmAdmissionSchema,
  type LlmAdmitRequest,
  LlmAdmitRequestSchema,
} from "@outer/services/model"
import {
  ToolProgramExecutionAccessAddress,
  type ToolProgramExecutionAccessAddress as ToolProgramExecutionAccessAddressData,
  ToolProgramLifecycleLookup,
  type ToolProgramLifecycleLookup as ToolProgramLifecycleLookupData,
  TaskValueRequest,
  TaskValueResult,
  ProgramReplayRequest,
  ProgramReplayResult,
} from "#services/execution-surface/tool-program-contracts"
import { Effect, Predicate, Schema } from "effect"
import {
  ProcessorToolInvocationRequestSchema,
  ProcessorToolInvocationResultSchema,
} from "#services/processor/protocol"

const NonEmptyString = Schema.NonEmptyString
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

export const RUNNER_PUBLIC_HTTP_EGRESS_POLICY_ID =
  "destination-policy:runner-public-http:v1" as const

export const RunnerHostProviderCallPayloadSchema = Schema.Struct({
  source: Schema.Unknown,
  scopeKey: NonEmptyString,
  target: PluginRuntimeProviderTargetSchema,
  operation: NonEmptyString,
  input: Schema.optional(Schema.Unknown),
  context: Schema.optional(UnknownRecord),
})

export const RunnerHostProviderCallResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  output: Schema.optional(Schema.Unknown),
  error: Schema.optional(UnknownRecord),
})

export const RuntimePackBrokerOperationSchema = Schema.Literals([
  "describe",
  "execute",
  "openSession",
  "writeSession",
  "pollSession",
  "signalSession",
  "closeSession",
  "locate",
])
export type RuntimePackBrokerOperation = Schema.Schema.Type<
  typeof RuntimePackBrokerOperationSchema
>

export const RunnerHostRuntimePackCallPayloadSchema = Schema.Struct({
  requestId: NonEmptyString,
  operation: Schema.Literals(["describe", "locate"]),
  request: Schema.Unknown,
})
export type RunnerHostRuntimePackCallPayload = Schema.Schema.Type<
  typeof RunnerHostRuntimePackCallPayloadSchema
>

export const RunnerHostRuntimePackOpenSessionResultSchema = Schema.Struct({
  sessionId: NonEmptyString,
  processId: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  generatedSecrets: Schema.optional(
    Schema.Record(
      Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u)),
      Schema.String,
    ),
  ),
})

export const RunnerHostRuntimePackExecuteResultSchema = Schema.Struct({
  status: Schema.NullOr(Schema.Int),
  stdoutBase64: Schema.String.check(Schema.isBase64()),
  stderr: Schema.String,
  timedOut: Schema.Boolean,
})

export const RunnerHostRuntimePackPollSessionResultSchema = Schema.Struct({
  frames: Schema.Array(
    Schema.Struct({
      sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      stream: Schema.Literals(["stdout", "stderr"]),
      payloadBase64: Schema.String.check(Schema.isBase64()),
    }),
  ).check(
    Schema.makeFilter((frames) => {
      let previous = -1
      for (const frame of frames) {
        if (frame.sequence <= previous) {
          return "Runtime-pack output frame sequences must be strictly increasing."
        }
        previous = frame.sequence
      }
      return undefined
    }),
  ),
  status: Schema.Literals(["running", "exited", "failed"]),
  exitCode: Schema.NullOr(Schema.Int),
})

export const RunnerHostRuntimePackLocateResultSchema = Schema.Struct({
  path: NonEmptyString,
  environment: Schema.Record(Schema.String, Schema.String),
})

export const RunnerHostRuntimePackResultSchemaByOperation = {
  describe: RuntimePackAttemptGrantProjectionListSchema,
  execute: RunnerHostRuntimePackExecuteResultSchema,
  openSession: RunnerHostRuntimePackOpenSessionResultSchema,
  writeSession: Schema.Undefined,
  pollSession: RunnerHostRuntimePackPollSessionResultSchema,
  signalSession: Schema.Undefined,
  closeSession: Schema.Undefined,
  locate: RunnerHostRuntimePackLocateResultSchema,
} as const

export const RunnerHostRuntimePackCallResultSchema = Schema.Union([
  RuntimePackAttemptGrantProjectionListSchema,
  RunnerHostRuntimePackExecuteResultSchema,
  RunnerHostRuntimePackOpenSessionResultSchema,
  RunnerHostRuntimePackPollSessionResultSchema,
  RunnerHostRuntimePackLocateResultSchema,
  Schema.Undefined,
])
export type RunnerHostRuntimePackCallResult = Schema.Schema.Type<
  typeof RunnerHostRuntimePackCallResultSchema
>

export function decodeRunnerHostRuntimePackOperationResult(
  operation: RuntimePackBrokerOperation,
  result: unknown,
): Effect.Effect<RunnerHostRuntimePackCallResult, Schema.SchemaError> {
  switch (operation) {
    case "describe":
      return Schema.decodeUnknownEffect(
        RuntimePackAttemptGrantProjectionListSchema,
      )(result, { onExcessProperty: "error" })
    case "execute":
      return Schema.decodeUnknownEffect(
        RunnerHostRuntimePackExecuteResultSchema,
      )(result, { onExcessProperty: "error" })
    case "openSession":
      return Schema.decodeUnknownEffect(
        RunnerHostRuntimePackOpenSessionResultSchema,
      )(result, { onExcessProperty: "error" })
    case "pollSession":
      return Schema.decodeUnknownEffect(
        RunnerHostRuntimePackPollSessionResultSchema,
      )(result, { onExcessProperty: "error" })
    case "writeSession":
    case "signalSession":
    case "closeSession":
      return Schema.decodeUnknownEffect(Schema.Undefined)(result)
    case "locate":
      return Schema.decodeUnknownEffect(
        RunnerHostRuntimePackLocateResultSchema,
      )(result, { onExcessProperty: "error" })
    default:
      return Schema.decodeUnknownEffect(Schema.Never)(operation)
  }
}

export const RunnerHostToolProgramLifecycleLookupPayloadSchema = Schema.Struct({
  executionId: NonEmptyString,
  owner: ToolProgramExecutionAccessAddress,
})
export type RunnerHostToolProgramLifecycleLookupPayload = {
  readonly executionId: string
  readonly owner: ToolProgramExecutionAccessAddressData
}

export const RunnerHostToolProgramLifecycleLookupResultSchema =
  ToolProgramLifecycleLookup
export type RunnerHostToolProgramLifecycleLookupResult =
  ToolProgramLifecycleLookupData

export const MODEL_TRANSPORT_PROTOCOL_VERSION =
  OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION

export const RunnerHostModelTransportOpenPayloadSchema = Schema.Struct({
  ...ProcessorModelTransportOpenInputSchema.fields,
  llm: Schema.optional(
    Schema.Struct({ harness: NonEmptyString, model: NonEmptyString }),
  ),
})

export const RunnerHostModelTransportOpenResultSchema =
  ProcessorModelTransportOpenResultSchema

export const RunnerHostModelTransportEventSchema =
  ProcessorModelTransportEventSchema

export const RunnerHostModelTransportSendPayloadSchema = Schema.Struct({
  protocolVersion: ProcessorModelTransportProtocolVersionSchema,
  ...ProcessorModelTransportSendInputSchema.fields,
})

export const RunnerHostModelTransportStreamPayloadSchema = Schema.Struct({
  protocolVersion: ProcessorModelTransportProtocolVersionSchema,
  ...ProcessorModelTransportStreamInputSchema.fields,
})

export const RunnerHostModelTransportClosePayloadSchema = Schema.Struct({
  protocolVersion: ProcessorModelTransportProtocolVersionSchema,
  ...ProcessorModelTransportCloseInputSchema.fields,
})

export const RunnerHostModelTransportMutationResultSchema =
  ProcessorModelTransportMutationResultSchema

export const RunnerHostModelEndpointServeResultSchema = Schema.Struct({
  endpointId: NonEmptyString,
  baseUrl: NonEmptyString,
})
export type RunnerHostModelEndpointServeResult = Schema.Schema.Type<
  typeof RunnerHostModelEndpointServeResultSchema
>

export const RunnerHostModelEndpointClosePayloadSchema = Schema.Struct({
  endpointId: NonEmptyString,
})
export type RunnerHostModelEndpointClosePayload = Schema.Schema.Type<
  typeof RunnerHostModelEndpointClosePayloadSchema
>

export const RunnerHostModelEndpointCloseResultSchema = Schema.Struct({
  closed: Schema.Boolean,
})
export type RunnerHostModelEndpointCloseResult = Schema.Schema.Type<
  typeof RunnerHostModelEndpointCloseResultSchema
>

export const RunnerHostHookEndpointServePayloadSchema = Schema.Struct({})
export type RunnerHostHookEndpointServePayload = Schema.Schema.Type<
  typeof RunnerHostHookEndpointServePayloadSchema
>

export const RunnerHostHookEndpointServeResultSchema =
  RunnerHostModelEndpointServeResultSchema
export type RunnerHostHookEndpointServeResult = Schema.Schema.Type<
  typeof RunnerHostHookEndpointServeResultSchema
>

const RunnerHostHookHeadersSchema = Schema.Array(
  Schema.Tuple([Schema.String, Schema.String]),
)

export const RunnerHostHookRequestSchema = Schema.Struct({
  requestId: NonEmptyString,
  method: NonEmptyString,
  target: NonEmptyString,
  headers: RunnerHostHookHeadersSchema,
  bodyBase64: Schema.String,
  bodyBytes: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
})
export type RunnerHostHookRequest = Schema.Schema.Type<
  typeof RunnerHostHookRequestSchema
>

export const RunnerHostHookEndpointTakePayloadSchema = Schema.Struct({
  endpointId: NonEmptyString,
})
export type RunnerHostHookEndpointTakePayload = Schema.Schema.Type<
  typeof RunnerHostHookEndpointTakePayloadSchema
>

export const RunnerHostHookEndpointTakeResultSchema = Schema.Struct({
  open: Schema.Boolean,
  request: Schema.NullOr(RunnerHostHookRequestSchema),
  withdrawn: Schema.optional(Schema.Array(NonEmptyString)),
})
export type RunnerHostHookEndpointTakeResult = Schema.Schema.Type<
  typeof RunnerHostHookEndpointTakeResultSchema
>

export const RunnerHostHookEndpointReadBodyPayloadSchema = Schema.Struct({
  endpointId: NonEmptyString,
  requestId: NonEmptyString,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type RunnerHostHookEndpointReadBodyPayload = Schema.Schema.Type<
  typeof RunnerHostHookEndpointReadBodyPayloadSchema
>

export const RunnerHostHookEndpointReadBodyResultSchema = Schema.Struct({
  bodyBase64: Schema.String,
})
export type RunnerHostHookEndpointReadBodyResult = Schema.Schema.Type<
  typeof RunnerHostHookEndpointReadBodyResultSchema
>

export const RunnerHostHookEndpointAnswerPayloadSchema = Schema.Struct({
  endpointId: NonEmptyString,
  requestId: NonEmptyString,
  status: Schema.Number,
  headers: RunnerHostHookHeadersSchema,
  bodyBase64: Schema.String,
  bodyFollows: Schema.optional(Schema.Literal(true)),
})
export type RunnerHostHookEndpointAnswerPayload = Schema.Schema.Type<
  typeof RunnerHostHookEndpointAnswerPayloadSchema
>

export const RunnerHostHookEndpointAnswerResultSchema = Schema.Struct({
  answered: Schema.Boolean,
})
export type RunnerHostHookEndpointAnswerResult = Schema.Schema.Type<
  typeof RunnerHostHookEndpointAnswerResultSchema
>

export const RunnerHostHookEndpointAnswerBodyPayloadSchema = Schema.Struct({
  endpointId: NonEmptyString,
  requestId: NonEmptyString,
  bodyBase64: Schema.String,
  end: Schema.optional(Schema.Literals(["complete", "broken"])),
})
export type RunnerHostHookEndpointAnswerBodyPayload = Schema.Schema.Type<
  typeof RunnerHostHookEndpointAnswerBodyPayloadSchema
>

export const RunnerHostHookEndpointAnswerBodyResultSchema = Schema.Struct({
  taken: Schema.Boolean,
})
export type RunnerHostHookEndpointAnswerBodyResult = Schema.Schema.Type<
  typeof RunnerHostHookEndpointAnswerBodyResultSchema
>

export const RunnerHostCallableInvokePayloadSchema =
  ProcessorToolInvocationRequestSchema

export const RunnerHostCallableInvokeResultSchema = Schema.Struct({
  ...ProcessorToolInvocationResultSchema.fields,
})

export { INVOCATION_RUNTIME_PROTOCOL_VERSION }

export const RunnerRpcErrorPayloadSchema = Schema.Struct({
  code: NonEmptyString,
  message: NonEmptyString,
  details: Schema.optional(Schema.Unknown),
})
export type RunnerRpcErrorPayload = Schema.Schema.Type<
  typeof RunnerRpcErrorPayloadSchema
>

export class RunnerRpcError extends Error {
  readonly code: string
  readonly details?: unknown

  constructor(input: RunnerRpcErrorPayload) {
    super(input.message)
    this.name = "RunnerRpcError"
    this.code = input.code
    this.details = input.details
  }
}

export type RunnerPermissionAuthorizePayload = Schema.Schema.Type<
  typeof RunnerPermissionAuthorizePayloadSchema
>
export type RunnerPermissionAuthorizeResult = Schema.Schema.Type<
  typeof RunnerPermissionAuthorizeResultSchema
>
export type RunnerHostOperationResult = Schema.Schema.Type<
  typeof RunnerHostOperationResultSchema
>
export type RunnerServiceOperationPayload = Schema.Schema.Type<
  typeof RunnerServiceOperationPayloadSchema
>
export type RunnerHostProviderCallPayload = Schema.Schema.Type<
  typeof RunnerHostProviderCallPayloadSchema
>
export type RunnerHostProviderCallResult = Schema.Schema.Type<
  typeof RunnerHostProviderCallResultSchema
>
export type RunnerHostLlmAdmitPayload = LlmAdmitRequest
export type RunnerHostLlmAdmitResult = LlmAdmission
export type RunnerHostTaskValuesInvokePayload = TaskValueRequest
export type RunnerHostTaskValuesInvokeResult = TaskValueResult
export type RunnerHostProgramReplayPayload = ProgramReplayRequest
export type RunnerHostProgramReplayResult = ProgramReplayResult
export type RunnerHostModelTransportOpenPayload = Schema.Schema.Type<
  typeof RunnerHostModelTransportOpenPayloadSchema
>
export type RunnerHostModelTransportOpenResult = Schema.Schema.Type<
  typeof RunnerHostModelTransportOpenResultSchema
>
export type RunnerHostModelTransportEvent = Schema.Schema.Type<
  typeof RunnerHostModelTransportEventSchema
>
export type RunnerHostModelTransportSendPayload = Schema.Schema.Type<
  typeof RunnerHostModelTransportSendPayloadSchema
>
export type RunnerHostModelTransportStreamPayload = Schema.Schema.Type<
  typeof RunnerHostModelTransportStreamPayloadSchema
>
export type RunnerHostModelTransportClosePayload = Schema.Schema.Type<
  typeof RunnerHostModelTransportClosePayloadSchema
>
export type RunnerHostModelTransportMutationResult = Schema.Schema.Type<
  typeof RunnerHostModelTransportMutationResultSchema
>
export type RunnerHostCallableInvokePayload = Schema.Schema.Type<
  typeof RunnerHostCallableInvokePayloadSchema
>
export type RunnerHostCallableInvokeResult = Schema.Schema.Type<
  typeof RunnerHostCallableInvokeResultSchema
>
export type RunnerEnvExecPayload = Schema.Schema.Type<
  typeof RunnerEnvExecPayloadSchema
>
export type RunnerEnvExecResult = Schema.Schema.Type<
  typeof RunnerEnvExecResultSchema
>
export type RunnerEnvWriteStdinPayload = Schema.Schema.Type<
  typeof RunnerEnvWriteStdinPayloadSchema
>
export type RunnerEnvPathPayload = Schema.Schema.Type<
  typeof RunnerEnvPathPayloadSchema
>
export type RunnerEnvReadFileResult = Schema.Schema.Type<
  typeof RunnerEnvReadFileResultSchema
>
export type RunnerEnvWriteFilePayload = Schema.Schema.Type<
  typeof RunnerEnvWriteFilePayloadSchema
>
export type RunnerEnvStatResult = Schema.Schema.Type<
  typeof RunnerEnvStatResultSchema
>
export type RunnerEnvReaddirResult = Schema.Schema.Type<
  typeof RunnerEnvReaddirResultSchema
>
export type RunnerEnvMkdirPayload = Schema.Schema.Type<
  typeof RunnerEnvMkdirPayloadSchema
>
export type RunnerEnvRmPayload = Schema.Schema.Type<
  typeof RunnerEnvRmPayloadSchema
>
export type RunnerEnvExistsResult = Schema.Schema.Type<
  typeof RunnerEnvExistsResultSchema
>

export type RunnerHostRpcMethod = ProtocolRunnerHostRpcMethod
export type RunnerRpcMethod = RunnerHostRpcMethod

export type RunnerRpcRequestPayloadByMethod = {
  "host.llm.admit": RunnerHostLlmAdmitPayload
  "host.task_values.invoke": RunnerHostTaskValuesInvokePayload
  "host.program_replay.invoke": RunnerHostProgramReplayPayload
  "host.tool_program.lifecycle.lookup": RunnerHostToolProgramLifecycleLookupPayload
  "host.model_transport.open": RunnerHostModelTransportOpenPayload
  "host.model_transport.send": RunnerHostModelTransportSendPayload
  "host.model_transport.half_close": RunnerHostModelTransportStreamPayload
  "host.model_transport.close": RunnerHostModelTransportClosePayload
  "host.hook_endpoint.serve": RunnerHostHookEndpointServePayload
  "host.hook_endpoint.take": RunnerHostHookEndpointTakePayload
  "host.hook_endpoint.read_body": RunnerHostHookEndpointReadBodyPayload
  "host.hook_endpoint.answer": RunnerHostHookEndpointAnswerPayload
  "host.hook_endpoint.answer_body": RunnerHostHookEndpointAnswerBodyPayload
  "host.hook_endpoint.close": RunnerHostModelEndpointClosePayload
  "host.service-operations.invoke": RunnerServiceOperationPayload
  "host.callable.invoke": RunnerHostCallableInvokePayload
  "host.provider.call": RunnerHostProviderCallPayload
  "host.runtime_pack.call": RunnerHostRuntimePackCallPayload
  "host.place.call": PlaceCallRequest
  "host.place.list": RunnerPlaceListPayload
  "host.turn.request": RunnerTurnRequestPayload
  "host.job.invoke": RunnerJobPayload
  "host.program.catalog": null
  "host.task.wait": typeof RunnerChildWaitSchema.Type
  "host.command": RunnerCommandPayload
  "host.native_input.request": RunnerNativeInputRequest
  "host.permission.authorize": RunnerPermissionAuthorizePayload
  "host.tool_intent.record": RunnerToolIntentPayload
  "host.tool_call.hook": RunnerToolCallHookPayload
  "host.harness_credential.read": RunnerHarnessCredentialReadPayload
  "host.skills.hold": RunnerHostSkillsHoldPayload
  "host.voice_call": RunnerVoiceCallPayload
  "host.mcp.call": RunnerHostMcpCallPayload
  "host.mcp.request": RunnerHostMcpRequestPayload
  "host.mcp.listed": RunnerHostMcpListedPayload
  "host.mcp.settle": RunnerHostMcpSettlePayload
}

export type RunnerRpcResponseResultByMethod = {
  "host.llm.admit": RunnerHostLlmAdmitResult
  "host.task_values.invoke": RunnerHostTaskValuesInvokeResult
  "host.program_replay.invoke": RunnerHostProgramReplayResult
  "host.tool_program.lifecycle.lookup": RunnerHostToolProgramLifecycleLookupResult
  "host.model_transport.open": RunnerHostModelTransportOpenResult
  "host.model_transport.send": RunnerHostModelTransportMutationResult
  "host.model_transport.half_close": RunnerHostModelTransportMutationResult
  "host.model_transport.close": RunnerHostModelTransportMutationResult
  "host.hook_endpoint.serve": RunnerHostHookEndpointServeResult
  "host.hook_endpoint.take": RunnerHostHookEndpointTakeResult
  "host.hook_endpoint.read_body": RunnerHostHookEndpointReadBodyResult
  "host.hook_endpoint.answer": RunnerHostHookEndpointAnswerResult
  "host.hook_endpoint.answer_body": RunnerHostHookEndpointAnswerBodyResult
  "host.hook_endpoint.close": RunnerHostModelEndpointCloseResult
  "host.service-operations.invoke": RunnerHostOperationResult
  "host.callable.invoke": RunnerHostCallableInvokeResult
  "host.provider.call": RunnerHostProviderCallResult
  "host.runtime_pack.call": RunnerHostRuntimePackCallResult
  "host.place.call": PlaceCallResult
  "host.place.list": RunnerPlaceListResult
  "host.turn.request": RunnerTurnRequestResult
  "host.job.invoke": RunnerJobResult
  "host.program.catalog": typeof RunnerWithdrawnToolsSchema.Type
  "host.task.wait": typeof RunnerChildOutcomeSchema.Type
  "host.command": RunnerCommandResult
  "host.native_input.request": NativeInputAnswer
  "host.permission.authorize": RunnerPermissionAuthorizeResult
  "host.tool_intent.record": RunnerToolIntentResult
  "host.tool_call.hook": RunnerToolCallHookResult
  "host.harness_credential.read": RunnerHarnessCredentialReadResult
  "host.skills.hold": RunnerHostSkillsHoldResult
  "host.voice_call": RunnerVoiceCallResult
  "host.mcp.call": RunnerHostMcpCallResult
  "host.mcp.request": RunnerHostMcpRequestResult
  "host.mcp.listed": RunnerHostMcpListedResult
  "host.mcp.settle": RunnerHostMcpCalled
}

export const decodeRunnerHostModelTransportEvent = Schema.decodeUnknownSync(
  RunnerHostModelTransportEventSchema,
)

const RunnerHostPlaceCallEventSchema = Schema.Struct({
  kind: Schema.Literal("setup_wait"),
  statement: Schema.NullOr(Schema.NonEmptyString),
})
export type RunnerHostPlaceCallEvent =
  typeof RunnerHostPlaceCallEventSchema.Type

export const decodeRunnerHostPlaceCallEvent = Schema.decodeUnknownSync(
  RunnerHostPlaceCallEventSchema,
)

export function modelTransportErrorFromRunnerError(
  error: Pick<RunnerError, "code" | "message" | "retryable" | "details">,
) {
  const transportCode = error.details?.transportCode
  return new ProcessorModelTransportError({
    code:
      Predicate.isString(transportCode) && transportCode.trim()
        ? transportCode
        : error.code,
    message: error.message,
    retryable: error.retryable ?? false,
  })
}

export const RunnerNativeInputRequestSchema = NativeInputRequestSchema
export type RunnerNativeInputRequest = Schema.Schema.Type<
  typeof RunnerNativeInputRequestSchema
>

export const RunnerPermissionAuthorizePayloadSchema = Schema.Struct({
  sourceSpace: NonEmptyString,
  toolName: NonEmptyString,
  permission: NonEmptyString,
  patterns: Schema.Array(Schema.String),
  metadata: Schema.optional(UnknownRecord),
  scope: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(Schema.Number),
  callable: Schema.optional(
    ProcessorToolInvocationRequestSchema.fields.callable,
  ),
  arguments: Schema.optional(
    ProcessorToolInvocationRequestSchema.fields.arguments,
  ),
  annotations: Schema.optional(ToolAnnotationsSchema),
  placeId: Schema.optional(NonEmptyString),
})

export const RunnerTurnRequestPayloadSchema = Schema.Struct({
  key: NonEmptyString,
  text: NonEmptyString,
})
export type RunnerTurnRequestPayload = Schema.Schema.Type<
  typeof RunnerTurnRequestPayloadSchema
>

export const RunnerTurnRequestResultSchema = Schema.Struct({
  told: Schema.Boolean,
})
export type RunnerTurnRequestResult = Schema.Schema.Type<
  typeof RunnerTurnRequestResultSchema
>

export const RunnerCommandPayloadSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("start"),
    toolCallId: NonEmptyString,
    placeId: NonEmptyString,
    command: NonEmptyString,
    title: NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("hand_over"),
    toolCallId: NonEmptyString,
    placeId: NonEmptyString,
    processId: NonEmptyString,
    command: NonEmptyString,
    title: NonEmptyString,
    earlier: Schema.String,
    stdoutFrom: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    stderrFrom: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    action: Schema.Literal("stop"),
    toolCallId: NonEmptyString,
    taskId: NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("check"),
    toolCallId: NonEmptyString,
    placeId: NonEmptyString,
  }),
]).annotate({
  description:
    "A command of the asking Task run as a child Task of its own (a command child): start makes one that runs the command, hand_over makes one that takes over a process the Task already runs in a place with the output read so far, base64, stop cancels one, and check says whether a command in that place can be one.",
})
export type RunnerCommandPayload = Schema.Schema.Type<
  typeof RunnerCommandPayloadSchema
>

export const RunnerWithdrawnToolsSchema = Schema.Array(NonEmptyString)
const RunnerChildWaitIdsSchema = Schema.NonEmptyArray(NonEmptyString).check(
  Schema.isMaxLength(64),
)
export const RunnerChildWaitSchema = Schema.Union([
  RunnerChildWaitIdsSchema,
  Schema.Struct({
    taskIds: RunnerChildWaitIdsSchema,
    timeoutMs: Schema.optionalKey(
      Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    ),
  }),
])
export type RunnerChildWait = typeof RunnerChildWaitSchema.Type
export const RunnerChildOutcomeSchema = Schema.NullOr(
  Schema.Union([
    Schema.Struct({
      taskId: NonEmptyString,
      outcome: Schema.Literals(["succeeded", "failed", "canceled"]),
      recordedAt: NonEmptyString,
    }),
    Schema.Struct({
      timedOut: Schema.Literal(true),
      taskId: NonEmptyString,
      state: NonEmptyString,
    }),
  ]),
)
export type RunnerChildOutcome = typeof RunnerChildOutcomeSchema.Type
export const RunnerCommandResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    taskId: NonEmptyString,
    shortId: NonEmptyString,
    title: NonEmptyString,
    outputName: Schema.NullOr(NonEmptyString),
  }),
  Schema.Struct({ ok: Schema.Literal(false), message: NonEmptyString }),
  Schema.Struct({ ok: Schema.Literal(true), checked: Schema.Boolean }),
])
export type RunnerCommandResult = Schema.Schema.Type<
  typeof RunnerCommandResultSchema
>

export const ProgramCommandSchema = Schema.Struct({
  command: Schema.NonEmptyArray(
    Schema.String.check(
      Schema.isMaxLength(16384),
      Schema.isPattern(/^[^\0]*$/u),
    ),
  ).check(
    Schema.isMaxLength(256),
    Schema.makeFilter((argv) =>
      /^[a-zA-Z0-9_][a-zA-Z0-9._+-]{0,127}$/u.test(argv[0]) &&
      argv.join("\0").length <= 32768
        ? undefined
        : "Expected an executable basename and bounded arguments.",
    ),
  ),
  require: Schema.optionalKey(DeclaredJobRequirementsSchema.fields.require),
})
export type ProgramCommand = Schema.Schema.Type<typeof ProgramCommandSchema>
const jobPath = FolderFileTargetSchema.fields.path
const fileMode = ProgramJobFileSchema.fields.mode
const files = Schema.Record(jobPath, ProgramJobInputFileSchema).check(
  Schema.makeFilter((value) =>
    Object.keys(value).length <= 128
      ? undefined
      : "A job accepts at most 128 files.",
  ),
)
const markedFiles = Schema.Record(jobPath, ProgramJobOutputFileSchema).check(
  Schema.makeFilter((value) =>
    Object.keys(value).length <= 128
      ? undefined
      : "A job accepts at most 128 outputs.",
  ),
)
const jobId = DeclaredJobRequirementsSchema.fields.operationId
export const ProgramJobCommandSchema = Schema.Struct({
  ...ProgramCommandSchema.fields,
  resources: Schema.optionalKey(JobResourceMinimumsSchema),
  inputs: Schema.optionalKey(files),
  outputs: Schema.optionalKey(markedFiles),
  prefer: Schema.optionalKey(DeclaredJobRequirementsSchema.fields.prefer),
  placement: Schema.optionalKey(DeclaredJobRequirementsSchema.fields.placement),
})
export type ProgramJobCommand = typeof ProgramJobCommandSchema.Type
const pageBytes = 12 * 1024
const position = FolderByteRangeSchema.fields.offset
const readRevision = FolderReadFileSchema.fields.revision
const programFolderRead = Schema.Struct({
  kind: Schema.Literal("folder_read"),
  ...ProgramJobFileSchema.fields,
  revision: Schema.optionalKey(readRevision),
  offset: Schema.optionalKey(position),
  length: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: pageBytes })),
  ),
}).check(
  Schema.makeFilter((input) =>
    input.offset === undefined ||
    input.offset === 0 ||
    input.revision !== undefined
      ? undefined
      : "Supply the revision returned by the first page.",
  ),
)
export const ProgramFolderListSchema = Schema.Struct({
  kind: Schema.Literal("folder_list"),
  mode: fileMode,
  alias: TaskFolderNameSchema,
  path: Schema.optionalKey(jobPath),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })),
  ),
  cursor: Schema.optionalKey(jobId),
})

export const ProgramVolumeListSchema = Schema.Struct({
  limit: ProgramFolderListSchema.fields.limit,
  cursor: ProgramFolderListSchema.fields.cursor,
})
export const ProgramVolumeListingSchema = Schema.Struct({
  aliases: Schema.Array(TaskFolderNameSchema).check(Schema.isMaxLength(64)),
  nextCursor: Schema.optionalKey(jobId),
})
export const ProgramVolumeDetailsSchema = Schema.Struct({
  alias: TaskFolderNameSchema,
  writer: ComputerIdSchema,
  generation: Schema.Int.check(Schema.isGreaterThan(0)),
  replicas: Schema.Array(ComputerIdSchema),
})
export const ProgramFolderStageSchema = Schema.Struct({
  ...TaskFileStageSchema.fields,
  mode: fileMode,
})
export const ProgramFolderFinishSchema = Schema.Struct({
  ...TaskFileFinishSchema.fields,
  mode: fileMode,
})
export const ProgramFolderListingSchema = FolderFilePageSchema
export const ProgramFolderFileSchema = TaskFileResultSchema
const placeOptions = {
  require: ProgramCommandSchema.fields.require,
  prefer: ProgramJobCommandSchema.fields.prefer,
  resources: ProgramJobCommandSchema.fields.resources,
}
export const ProgramPlaceSelectorSchema = Schema.Union([
  jobId,
  DeclaredJobRequirementsSchema.fields.placement.members[1].fields.place,
  Schema.Struct({ gpu: Schema.optionalKey(Schema.Boolean), ...placeOptions }),
])
export type ProgramPlaceSelector = typeof ProgramPlaceSelectorSchema.Type
const runFields = {
  selector: Schema.optionalKey(ProgramPlaceSelectorSchema),
  command: Schema.Union([
    Schema.NonEmptyString.check(
      Schema.isMaxLength(32768),
      Schema.isPattern(/^[^\0]*$/u),
      Schema.isPattern(/\S/u),
    ),
    ProgramCommandSchema.fields.command,
  ]),
  ...placeOptions,
}
export const ProgramWorkspaceSelectionSchema = Schema.Struct({
  kind: Schema.Literal("select_workspace"),
  workspaceKey: jobId,
  ...runFields,
})
export const ProgramSandboxRunSchema = Schema.Struct({
  kind: Schema.Literal("run"),
  ...runFields,
  inputs: ProgramJobCommandSchema.fields.inputs,
  outputs: ProgramJobCommandSchema.fields.outputs,
})
export const ProgramWorkItemSchema = Schema.Union([
  Schema.Struct({
    receiptId: jobId,
    state: jobId,
    independent: Schema.optionalKey(Schema.Boolean),
    resources: Schema.optionalKey(ExecutionSurfaceResourceQuantitiesSchema),
    computerId: Schema.optionalKey(ComputerIdSchema),
    placeId: Schema.optionalKey(jobId),
    attemptId: Schema.optionalKey(jobId),
    error: Schema.optionalKey(SpaceResourceFailureSchema),
  }),
  Schema.Struct({ taskId: jobId, state: jobId }),
])
export type ProgramWorkItem = typeof ProgramWorkItemSchema.Type
export const ProgramWorkPageSchema = Schema.Struct({
  work: Schema.Array(ProgramWorkItemSchema).check(Schema.isMaxLength(64)),
  nextCursor: Schema.optionalKey(jobId),
})
export const ProgramJobInputSchema = Schema.Union([
  programFolderRead,
  Schema.Struct({
    kind: Schema.Literal("availability"),
    name: Schema.String.check(
      Schema.isPattern(/^[a-zA-Z0-9_][a-zA-Z0-9._+-]{0,127}$/u),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literals(["lookup", "cancel"]),
    receiptId: jobId,
  }),
  Schema.Struct({
    kind: Schema.Literal("wait"),
    receiptId: jobId,
    timeoutMs: Schema.optionalKey(
      Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    ),
  }),
  ProgramFolderListSchema,
  ProgramFolderStageSchema,
  ProgramFolderFinishSchema,
  Schema.Struct({
    kind: Schema.Literal("volume_list"),
    ...ProgramVolumeListSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("volume_describe"),
    alias: TaskFolderNameSchema,
  }),
  ProgramWorkspaceSelectionSchema,
  ProgramSandboxRunSchema,
  Schema.Struct({
    kind: Schema.Literal("list"),
    cursor: ProgramFolderListSchema.fields.cursor,
    limit: ProgramFolderListSchema.fields.limit,
  }),
  Schema.Struct({ kind: Schema.Literal("cancel_child"), taskId: jobId }),
  Schema.Struct({
    kind: Schema.Literal("select_account"),
    accountAlias: jobId,
    callableAddress: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    callableAddress: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
    arguments: Schema.JsonObject,
  }),
])
export type ProgramJobInput = typeof ProgramJobInputSchema.Type
export const isProgramResourceRead = Schema.is(
  Schema.Struct({
    kind: Schema.Literals([
      "folder_read",
      "folder_list",
      "volume_list",
      "volume_describe",
    ]),
  }),
)
const scopeToken = Schema.NonEmptyString.check(Schema.isMaxLength(16384))
export const RunnerJobPayloadSchema = Schema.Struct({
  callId: jobId,
  resourceScope: Schema.optionalKey(scopeToken),
  executionId: jobId,
  input: ProgramJobInputSchema,
})
export type RunnerJobPayload = typeof RunnerJobPayloadSchema.Type
export const RunnerJobResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    page: Schema.Struct({
      revision: readRevision,
      bytes: position,
      offset: position,
      contentBase64: Schema.String.check(
        Schema.isMaxLength((4 * pageBytes) / 3),
      ),
      nextOffset: Schema.optionalKey(position),
    }),
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    executable: Schema.Literals(["present", "absent", "unknown"]),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    error: SpaceResourceFailureSchema,
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    receiptId: jobId,
    computerId: jobId,
    placeId: jobId,
    revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    state: Schema.Literals([
      "unconfirmed",
      "admitted",
      "running",
      "cancel_pending",
      "canceled",
      "completed",
      "failed",
      "needs_review",
    ]),
    timedOut: Schema.optionalKey(Schema.Literal(true)),
    independent: Schema.Boolean,
    resources: Schema.optionalKey(ExecutionSurfaceResourceQuantitiesSchema),
    stdout: Schema.optionalKey(JobCommandResultSchema.fields.stdout),
    stderr: Schema.optionalKey(JobCommandResultSchema.fields.stderr),
    exitCode: Schema.optionalKey(JobCommandResultSchema.fields.exitCode),
    toolResult: Schema.optionalKey(JobToolResultSchema),
    stdoutTruncated: Schema.optionalKey(Schema.Boolean),
    stderrTruncated: Schema.optionalKey(Schema.Boolean),
    error: Schema.optionalKey(
      Schema.Union([
        ...SpaceResourceFailureSchema.members,
        Schema.TaggedStruct("SpaceResourceFailure", {
          message: SpaceResourceFailureSchema.members[0].fields.message,
          code: Schema.Literals(["command_failed", "interrupted"]),
          next: Schema.Literal("stop"),
        }),
      ]),
    ),
    outputs: Schema.Record(
      jobPath,
      Schema.Struct({
        status: Schema.Literals(["staged", "committed", "merged"]),
        versionId: Schema.optionalKey(jobId),
        stageId: Schema.optionalKey(TaskFileResultSchema.fields.stageId),
        alias: Schema.optionalKey(TaskFolderNameSchema),
        path: Schema.optionalKey(jobPath),
        expected: Schema.optionalKey(FolderPublishFileSchema.fields.expected),
      }),
    ),
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    listing: ProgramFolderListingSchema,
  }),
  Schema.Struct({ ok: Schema.Literal(true), file: ProgramFolderFileSchema }),
  Schema.Struct({
    ok: Schema.Literal(true),
    volumes: ProgramVolumeListingSchema,
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    volume: ProgramVolumeDetailsSchema,
  }),
  Schema.Struct({ ok: Schema.Literal(true), place: NonEmptyString }),
  Schema.Struct({ ok: Schema.Literal(true), taskId: jobId }),
  Schema.Struct({ ok: Schema.Literal(true), ...ProgramWorkPageSchema.fields }),
  Schema.Struct({ ok: Schema.Literal(true), accountId: jobId }),
  Schema.Struct({
    ok: Schema.Literal(true),
    kind: Schema.Literal("selected_space_account"),
  }),
])
export type RunnerJobResult = typeof RunnerJobResultSchema.Type

export const ELIGIBLE_JOB_PLACE = "eligible_job_place"
type UnplacedJob = Extract<RunnerJobResult, { ok: false }> & {
  readonly error: {
    readonly code: "unavailable"
    readonly missingRequirement: typeof ELIGIBLE_JOB_PLACE
  }
}
const isJobReply = Schema.is(RunnerJobResultSchema)
export function isUnplacedJob(reply: unknown): reply is UnplacedJob {
  return (
    isJobReply(reply) &&
    !reply.ok &&
    reply.error.code === "unavailable" &&
    reply.error.missingRequirement === ELIGIBLE_JOB_PLACE
  )
}

export const RunnerPlaceListPayloadSchema = Schema.Struct({
  scope: Schema.optionalKey(
    Schema.Struct({
      executionId: jobId,
      frozen: Schema.optionalKey(scopeToken),
    }),
  ),
  resources: Schema.optionalKey(Schema.Literal(true)),
  compute: Schema.optionalKey(
    Schema.Struct({ place: NonEmptyString, ...ProgramCommandSchema.fields }),
  ),
})
export type RunnerPlaceListPayload = Schema.Schema.Type<
  typeof RunnerPlaceListPayloadSchema
>

export const RunnerPlaceListResultSchema = Schema.Struct({
  scope: Schema.optionalKey(scopeToken),
  resources: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        alias: TaskFolderNameSchema,
        mode: Schema.Literals(["versioned", "volume"]),
        ceiling: Schema.Literals(["read_only", "read_write"]),
        actions: Schema.Array(
          Schema.Literals(["list", "read", "stage", "merge", "publish"]),
        ),
      }),
    ),
  ),
  planned: Schema.optionalKey(
    Schema.Struct({
      offerId: NonEmptyString,
      computerId: NonEmptyString,
      planFingerprint: NonEmptyString,
      executable: Schema.Literals(["present", "absent", "unknown"]),
    }),
  ),
  places: Schema.Array(
    Schema.Struct({
      placeId: NonEmptyString,
      name: NonEmptyString,
      os: Schema.NullOr(Schema.String),
      architecture: Schema.NullOr(Schema.String),
      default: Schema.Boolean,
      own: Schema.Boolean,
      reachable: Schema.Boolean,
    }),
  ),
})
export type RunnerPlaceListResult = Schema.Schema.Type<
  typeof RunnerPlaceListResultSchema
>

export const RunnerHostMcpReadPayloadSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("resource"),
    serverId: NonEmptyString,
    uri: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("prompt"),
    serverId: NonEmptyString,
    promptName: NonEmptyString,
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
])
export type RunnerHostMcpReadPayload = Schema.Schema.Type<
  typeof RunnerHostMcpReadPayloadSchema
>

export const RunnerHostMcpReadResultSchema = Schema.Union([
  McpReadResourceResultSchema,
  McpGetPromptResultSchema,
])
export type RunnerHostMcpReadResult = Schema.Schema.Type<
  typeof RunnerHostMcpReadResultSchema
>

export const RunnerHostMcpRequestPayloadSchema = Schema.Struct({
  serverId: NonEmptyString,
  serverName: Schema.String,
  callId: NonEmptyString,
  method: NonEmptyString,
  params: Schema.Record(Schema.String, Schema.Json),
}).annotate({
  identifier: "RunnerHostMcpRequestPayload",
  description:
    "A request an MCP server in the place sent while it handled one call, which the runner hands to the Gateway as the calling Task's.",
})
export type RunnerHostMcpRequestPayload = Schema.Schema.Type<
  typeof RunnerHostMcpRequestPayloadSchema
>

export const RunnerHostMcpRequestResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    result: Schema.Record(Schema.String, Schema.Json),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: NonEmptyString,
    message: Schema.String,
  }),
])
export type RunnerHostMcpRequestResult = Schema.Schema.Type<
  typeof RunnerHostMcpRequestResultSchema
>

export const RunnerHostMcpListedPayloadSchema = Schema.Struct({
  serverId: NonEmptyString,
  tools: Schema.Array(ManagedMcpServerToolSchema).check(
    Schema.isMaxLength(512),
  ),
}).annotate({
  identifier: "RunnerHostMcpListedPayload",
  description:
    "The tools an MCP server listed in the place when its plugin's manifest records none, such as a person's own command server, so later Tasks are offered them.",
})
export type RunnerHostMcpListedPayload = Schema.Schema.Type<
  typeof RunnerHostMcpListedPayloadSchema
>

export const RunnerHostMcpListedResultSchema = Schema.Struct({
  kept: Schema.Boolean,
})
export type RunnerHostMcpListedResult = Schema.Schema.Type<
  typeof RunnerHostMcpListedResultSchema
>

export const RunnerHostMcpCallPayloadSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("tool"),
    invocation: RunnerHostCallableInvokePayloadSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("read"),
    read: RunnerHostMcpReadPayloadSchema,
  }),
]).annotate({
  identifier: "RunnerHostMcpCallPayload",
  description:
    "An MCP tool call or read an agent made, which the Gateway checks before the runner sends it to the server.",
})
export type RunnerHostMcpCallPayload = Schema.Schema.Type<
  typeof RunnerHostMcpCallPayloadSchema
>

export const RunnerHostMcpPerformSchema = Schema.Struct({
  callId: NonEmptyString,
  serverId: NonEmptyString,
  method: NonEmptyString,
  params: Schema.Record(Schema.String, Schema.Json),
  remote: Schema.optional(
    Schema.Struct({
      url: NonEmptyString,
      grant: NonEmptyString,
      session: NonEmptyString,
    }),
  ),
}).annotate({
  identifier: "RunnerHostMcpPerform",
  description:
    "The request the Gateway approved for one MCP call, which the runner sends from the place: to the server it runs there, or with remote to a remote server through the egress proxy carrying the call's grant.",
})
export type RunnerHostMcpPerform = Schema.Schema.Type<
  typeof RunnerHostMcpPerformSchema
>

export const RunnerHostMcpCalledSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("tool"),
    result: RunnerHostCallableInvokeResultSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("read"),
    result: RunnerHostMcpReadResultSchema,
  }),
])
export type RunnerHostMcpCalled = Schema.Schema.Type<
  typeof RunnerHostMcpCalledSchema
>

export const RunnerHostMcpCallResultSchema = Schema.Union([
  ...RunnerHostMcpCalledSchema.members,
  Schema.Struct({
    kind: Schema.Literal("perform"),
    request: RunnerHostMcpPerformSchema,
  }),
])
export type RunnerHostMcpCallResult = Schema.Schema.Type<
  typeof RunnerHostMcpCallResultSchema
>

export const RunnerHostMcpSettlePayloadSchema = Schema.Struct({
  callId: NonEmptyString,
  outcome: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("answered"),
      result: Schema.Json,
    }),
    Schema.Struct({
      kind: Schema.Literal("failed"),
      message: NonEmptyString,
    }),
  ]),
}).annotate({
  identifier: "RunnerHostMcpSettlePayload",
  description:
    "What the server answered the request the Gateway approved for one MCP call, which the Gateway finishes as the call: a large result becomes a Task artifact.",
})
export type RunnerHostMcpSettlePayload = Schema.Schema.Type<
  typeof RunnerHostMcpSettlePayloadSchema
>

export const RunnerToolIntentPayloadSchema = Schema.Struct({
  toolCallId: NonEmptyString,
  toolName: NonEmptyString,
  phase: Schema.Literals(["intent", "result"]),
  inputDigest: Schema.optional(NonEmptyString),
  placeId: Schema.optional(NonEmptyString),
})
export type RunnerToolIntentPayload = Schema.Schema.Type<
  typeof RunnerToolIntentPayloadSchema
>

export const RunnerToolIntentResultSchema = Schema.Struct({
  disposition: Schema.Literals(["recorded", "interrupted", "kept"]),
  message: Schema.optional(NonEmptyString),
  kept: Schema.optional(
    Schema.Struct({
      stdout: Schema.String,
      stderr: Schema.String,
      exitCode: Schema.NullOr(Schema.Int),
      folder: Schema.optional(Schema.String),
    }),
  ),
})
export type RunnerToolIntentResult = Schema.Schema.Type<
  typeof RunnerToolIntentResultSchema
>

export const RunnerToolCallHookPayloadSchema = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal("before"),
    call: HookedToolCallSchema,
  }),
  Schema.Struct({
    phase: Schema.Literal("after"),
    call: HookedToolCallSchema,
    result: GatewayJsonValueSchema,
    acceptTrailers: Schema.optional(Schema.Boolean),
  }),
])
export type RunnerToolCallHookPayload = Schema.Schema.Type<
  typeof RunnerToolCallHookPayloadSchema
>

export const RunnerToolCallHookResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("unchanged"),
    afterHooks: Schema.Boolean,
    afterHooksRequired: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("changed"),
    input: GatewayJsonObjectSchema,
    afterHooks: Schema.Boolean,
    afterHooksRequired: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: NonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal("result_unchanged"),
    trailers: Schema.optional(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("result_changed"),
    result: GatewayJsonValueSchema,
    pluginId: NonEmptyString,
    trailers: Schema.optional(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    message: NonEmptyString,
    pluginId: Schema.optional(NonEmptyString),
  }),
])
export type RunnerToolCallHookResult = Schema.Schema.Type<
  typeof RunnerToolCallHookResultSchema
>

export const RunnerPermissionAuthorizeResultSchema = Schema.Struct({
  allowed: Schema.Boolean,
  message: Schema.optional(Schema.String),
  restartRequired: Schema.optional(Schema.Boolean),
})

export const RunnerHostOperationResultSchema = Schema.Struct({
  requestId: NonEmptyString,
  ok: Schema.Boolean,
  result: Schema.optional(UnknownRecord),
  error: Schema.optional(
    Schema.Struct({
      message: Schema.optional(Schema.String),
      details: Schema.optional(Schema.Unknown),
    }),
  ),
})

export const RunnerServiceOperationPayloadSchema = Schema.Struct({
  type: Schema.optional(Schema.Literal("service_runtime_operation")),
  serviceId: Schema.optional(NonEmptyString),
  operationId: NonEmptyString,
  sourceSpace: Schema.optional(NonEmptyString),
  requestId: Schema.optional(Schema.String),
  spaceId: Schema.optional(Schema.String),
  taskId: Schema.optional(Schema.String),
  attemptId: Schema.optional(Schema.String),
  chatJid: Schema.optional(Schema.String),
  toolCallId: Schema.optional(Schema.String),
  payload: Schema.optional(UnknownRecord),
})

export const RunnerEnvExecPayloadSchema = Schema.Struct({
  command: NonEmptyString,
  cwd: Schema.optional(Schema.String),
  shell: Schema.optional(Schema.String),
  login: Schema.optional(Schema.Boolean),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  timeoutMs: Schema.optional(Schema.Number),
  yieldTimeMs: Schema.optional(Schema.Number),
  maxOutputTokens: Schema.optional(Schema.Number),
})

export const RunnerEnvExecResultSchema = Schema.Struct({
  stdout: Schema.String,
  stderr: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
  sessionId: Schema.optional(Schema.Number),
  running: Schema.optional(Schema.Boolean),
})

export const RunnerEnvWriteStdinPayloadSchema = Schema.Struct({
  sessionId: Schema.Number,
  chars: Schema.optional(Schema.String),
  yieldTimeMs: Schema.optional(Schema.Number),
  maxOutputTokens: Schema.optional(Schema.Number),
})

export const RunnerEnvPathPayloadSchema = Schema.Struct({
  path: NonEmptyString,
})

export const RunnerEnvReadFileResultSchema = Schema.Struct({
  content: Schema.String,
})

export const RunnerEnvWriteFilePayloadSchema = Schema.Struct({
  path: NonEmptyString,
  content: Schema.String,
})

export const RunnerEnvStatResultSchema = Schema.Struct({
  type: Schema.Union([
    Schema.Literal("file"),
    Schema.Literal("directory"),
    Schema.Literal("symlink"),
    Schema.Literal("other"),
  ]),
  size: Schema.Number,
  mode: Schema.optional(Schema.Number),
  mtimeMs: Schema.optional(Schema.Number),
})

export const RunnerEnvReaddirResultSchema = Schema.Struct({
  entries: Schema.Array(Schema.String),
})

export const RunnerEnvMkdirPayloadSchema = Schema.Struct({
  path: NonEmptyString,
  recursive: Schema.optional(Schema.Boolean),
})

export const RunnerEnvRmPayloadSchema = Schema.Struct({
  path: NonEmptyString,
  recursive: Schema.optional(Schema.Boolean),
  force: Schema.optional(Schema.Boolean),
})

export const RunnerHarnessCredentialReadPayloadSchema = Schema.Struct({})
export type RunnerHarnessCredentialReadPayload = Schema.Schema.Type<
  typeof RunnerHarnessCredentialReadPayloadSchema
>

export const RunnerHarnessCredentialReadResultSchema = Schema.Struct({
  credential: NonEmptyString,
})
export type RunnerHarnessCredentialReadResult = Schema.Schema.Type<
  typeof RunnerHarnessCredentialReadResultSchema
>

export const RunnerHostSkillsHoldPayloadSchema = Schema.Struct({
  harness: NonEmptyString,
  skills: Schema.Array(
    Schema.Struct({
      name: NonEmptyString,
      folder: NonEmptyString,
      file: NonEmptyString,
    }),
  ),
})
export type RunnerHostSkillsHoldPayload = Schema.Schema.Type<
  typeof RunnerHostSkillsHoldPayloadSchema
>

export const RunnerHostSkillsHoldResultSchema = Schema.Struct({
  held: Schema.Array(NonEmptyString),
})
export type RunnerHostSkillsHoldResult = Schema.Schema.Type<
  typeof RunnerHostSkillsHoldResultSchema
>

export const RunnerVoiceCallPayloadSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("offer") }),
  Schema.Struct({ kind: Schema.Literal("answer"), sdp: NonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal("turn"),
    speaker: Schema.Literals(["person", "call"]),
    itemId: NonEmptyString,
    text: NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("continue"), text: NonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("hang_up") }),
])
export type RunnerVoiceCallPayload = Schema.Schema.Type<
  typeof RunnerVoiceCallPayloadSchema
>

export const RunnerVoiceCallResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("offer"), sdp: NonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("recorded") }),
])
export type RunnerVoiceCallResult = Schema.Schema.Type<
  typeof RunnerVoiceCallResultSchema
>

export const RunnerEnvExistsResultSchema = Schema.Struct({
  exists: Schema.Boolean,
})

type RunnerRpcRequestPayloadSchemas = {
  readonly [Method in RunnerRpcMethod]: Schema.Decoder<
    RunnerRpcRequestPayloadByMethod[Method]
  >
}

export const RunnerRpcRequestPayloadSchemaByMethod: RunnerRpcRequestPayloadSchemas =
  {
    "host.llm.admit": LlmAdmitRequestSchema,
    "host.task_values.invoke": TaskValueRequest,
    "host.program_replay.invoke": ProgramReplayRequest,
    "host.tool_program.lifecycle.lookup":
      RunnerHostToolProgramLifecycleLookupPayloadSchema,
    "host.model_transport.open": RunnerHostModelTransportOpenPayloadSchema,
    "host.model_transport.send": RunnerHostModelTransportSendPayloadSchema,
    "host.model_transport.half_close":
      RunnerHostModelTransportStreamPayloadSchema,
    "host.model_transport.close": RunnerHostModelTransportClosePayloadSchema,
    "host.hook_endpoint.serve": RunnerHostHookEndpointServePayloadSchema,
    "host.hook_endpoint.take": RunnerHostHookEndpointTakePayloadSchema,
    "host.hook_endpoint.read_body": RunnerHostHookEndpointReadBodyPayloadSchema,
    "host.hook_endpoint.answer": RunnerHostHookEndpointAnswerPayloadSchema,
    "host.hook_endpoint.answer_body":
      RunnerHostHookEndpointAnswerBodyPayloadSchema,
    "host.hook_endpoint.close": RunnerHostModelEndpointClosePayloadSchema,
    "host.service-operations.invoke": RunnerServiceOperationPayloadSchema,
    "host.callable.invoke": RunnerHostCallableInvokePayloadSchema,
    "host.provider.call": RunnerHostProviderCallPayloadSchema,
    "host.runtime_pack.call": RunnerHostRuntimePackCallPayloadSchema,
    "host.place.call": PlaceCallRequestSchema,
    "host.place.list": RunnerPlaceListPayloadSchema,
    "host.turn.request": RunnerTurnRequestPayloadSchema,
    "host.job.invoke": RunnerJobPayloadSchema,
    "host.program.catalog": Schema.Null,
    "host.task.wait": RunnerChildWaitSchema,
    "host.command": RunnerCommandPayloadSchema,
    "host.native_input.request": RunnerNativeInputRequestSchema,
    "host.permission.authorize": RunnerPermissionAuthorizePayloadSchema,
    "host.tool_intent.record": RunnerToolIntentPayloadSchema,
    "host.tool_call.hook": RunnerToolCallHookPayloadSchema,
    "host.harness_credential.read": RunnerHarnessCredentialReadPayloadSchema,
    "host.skills.hold": RunnerHostSkillsHoldPayloadSchema,
    "host.voice_call": RunnerVoiceCallPayloadSchema,
    "host.mcp.call": RunnerHostMcpCallPayloadSchema,
    "host.mcp.request": RunnerHostMcpRequestPayloadSchema,
    "host.mcp.listed": RunnerHostMcpListedPayloadSchema,
    "host.mcp.settle": RunnerHostMcpSettlePayloadSchema,
  } satisfies Record<RunnerRpcMethod, Schema.Top>

type RunnerRpcResponseResultSchemas = {
  readonly [Method in RunnerRpcMethod]: Schema.Decoder<
    RunnerRpcResponseResultByMethod[Method]
  >
}

export const RunnerRpcResponseResultSchemaByMethod: RunnerRpcResponseResultSchemas =
  {
    "host.llm.admit": LlmAdmissionSchema,
    "host.task_values.invoke": TaskValueResult,
    "host.program_replay.invoke": ProgramReplayResult,
    "host.tool_program.lifecycle.lookup":
      RunnerHostToolProgramLifecycleLookupResultSchema,
    "host.model_transport.open": RunnerHostModelTransportOpenResultSchema,
    "host.model_transport.send": RunnerHostModelTransportMutationResultSchema,
    "host.model_transport.half_close":
      RunnerHostModelTransportMutationResultSchema,
    "host.model_transport.close": RunnerHostModelTransportMutationResultSchema,
    "host.hook_endpoint.serve": RunnerHostHookEndpointServeResultSchema,
    "host.hook_endpoint.take": RunnerHostHookEndpointTakeResultSchema,
    "host.hook_endpoint.read_body": RunnerHostHookEndpointReadBodyResultSchema,
    "host.hook_endpoint.answer": RunnerHostHookEndpointAnswerResultSchema,
    "host.hook_endpoint.answer_body":
      RunnerHostHookEndpointAnswerBodyResultSchema,
    "host.hook_endpoint.close": RunnerHostModelEndpointCloseResultSchema,
    "host.service-operations.invoke": RunnerHostOperationResultSchema,
    "host.callable.invoke": RunnerHostCallableInvokeResultSchema,
    "host.provider.call": RunnerHostProviderCallResultSchema,
    "host.runtime_pack.call": RunnerHostRuntimePackCallResultSchema,
    "host.place.call": PlaceCallResultSchema,
    "host.place.list": RunnerPlaceListResultSchema,
    "host.turn.request": RunnerTurnRequestResultSchema,
    "host.job.invoke": RunnerJobResultSchema,
    "host.program.catalog": RunnerWithdrawnToolsSchema,
    "host.task.wait": RunnerChildOutcomeSchema,
    "host.command": RunnerCommandResultSchema,
    "host.native_input.request": NativeInputAnswerSchema,
    "host.permission.authorize": RunnerPermissionAuthorizeResultSchema,
    "host.tool_intent.record": RunnerToolIntentResultSchema,
    "host.tool_call.hook": RunnerToolCallHookResultSchema,
    "host.harness_credential.read": RunnerHarnessCredentialReadResultSchema,
    "host.skills.hold": RunnerHostSkillsHoldResultSchema,
    "host.voice_call": RunnerVoiceCallResultSchema,
    "host.mcp.call": RunnerHostMcpCallResultSchema,
    "host.mcp.request": RunnerHostMcpRequestResultSchema,
    "host.mcp.listed": RunnerHostMcpListedResultSchema,
    "host.mcp.settle": RunnerHostMcpCalledSchema,
  } satisfies Record<RunnerRpcMethod, Schema.Top>

export function decodeRunnerRpcRequestPayload<
  M extends RunnerRpcMethod,
>(input: {
  readonly method: M
  readonly payload: RunnerHostRpcRequest["payload"]
}): RunnerRpcRequestPayloadByMethod[M] {
  return Schema.decodeUnknownSync<
    Schema.Decoder<RunnerRpcRequestPayloadByMethod[M]>
  >(RunnerRpcRequestPayloadSchemaByMethod[input.method])(input.payload)
}

export function decodeRunnerRpcRequest<M extends RunnerRpcMethod>(
  request: RunnerHostRpcRequest & { readonly method: M },
): RunnerHostRpcRequest & {
  readonly method: M
  readonly payload: RunnerRpcRequestPayloadByMethod[M]
} {
  return {
    ...request,
    payload: decodeRunnerRpcRequestPayload({
      method: request.method,
      payload: request.payload,
    }),
  }
}

export function decodeRunnerRpcResponseResult<
  M extends RunnerRpcMethod,
>(input: {
  readonly method: M
  readonly result: unknown
}): RunnerRpcResponseResultByMethod[M] {
  return Schema.decodeUnknownSync<
    Schema.Decoder<RunnerRpcResponseResultByMethod[M]>
  >(RunnerRpcResponseResultSchemaByMethod[input.method])(input.result)
}

export function decodeRunnerRpcResponse<M extends RunnerRpcMethod>(input: {
  readonly method: M
  readonly response: RunnerHostRpcResponse
}): RunnerHostRpcResponse & {
  readonly result?: RunnerRpcResponseResultByMethod[M]
} {
  if (!input.response.ok) return input.response
  return {
    ...input.response,
    result: decodeRunnerRpcResponseResult({
      method: input.method,
      result: input.response.result,
    }),
  }
}
