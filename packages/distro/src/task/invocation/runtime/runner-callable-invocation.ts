import type { ModelJsonObject } from "@outer/gate/contracts/model"
import { DISK_FULL_REFUSAL, diskIsFull } from "#outer/database/disk-full"
import {
  type RunnerHostCallableInvokePayload,
  RunnerHostCallableInvokePayloadSchema,
  type RunnerHostCallableInvokeResult,
} from "@outer/services/sandbox"
import {
  type PublishedCallable,
  TOOL_RESULT_MAX_BYTES,
} from "@outer/services/tool"
import {
  OuterTaskToolNames,
  outerTaskToolAddress,
} from "@outer/gate/contracts/task-tools"
import {
  Cause,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect"
import * as Base64 from "effect/encoding/Base64"
import {
  resizedForPrompt,
  resizeNotice,
} from "@outer/invocation-runtime/host/tool-files"
import { contextWithInvokedProcessorCallable } from "#outer/task/invocation/runtime/processor-host-crossing"
import type {
  DistributionRunnerRpcHandlerContext,
  RunnerCallableCheck,
  RunnerCallableInvocationServiceApi,
} from "#outer/task/invocation/runtime/runner-rpc-context"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { FolderMergeRefused } from "#outer/folders/folder-merge-types"
import { SpaceSubtreeCommandRefused } from "#outer/spaces/subtree/commands"
import { formatSchemaIssues } from "#outer/task/composition/schema-refusal"
import { TaskGraphAdmissionRefused } from "#outer/task/composition/task-graph-admission"
import {
  SchedulerPlaceRefusedError,
  type TaskShellError,
  TaskQuestionRefusedError,
  TaskSteeringRefusedError,
  TaskStopRefusedError,
  TaskVerbRejection,
} from "#outer/task/errors"
import type { TaskCallableInvocationOutput } from "#outer/task/invocation/scheduler-contracts"
import { credentialTextMaskedExceptIdentifiers } from "#outer/redaction/shared"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import * as Crypto from "@outer/utils/crypto"

export class RunnerCallableInvocationService extends EffectContext.Service<
  RunnerCallableInvocationService,
  RunnerCallableInvocationServiceApi
>()("@outer/distro/RunnerCallableInvocationService") {
  static readonly layer = () =>
    Layer.succeed(
      this,
      RunnerCallableInvocationService.of(makeRunnerCallableInvocationService()),
    )
}

function trimmed(value: string | undefined): string | undefined {
  const next = value?.trim()
  return next ? next : undefined
}

type AdmittedRunnerCallablePayload = RunnerHostCallableInvokePayload & {
  readonly toolCallId: string
}

function randomToolCallId() {
  return Crypto.Crypto.pipe(
    Effect.flatMap((crypto) => crypto.randomUUIDv4),
    Effect.map((uuid) => `call_${uuid.replaceAll("-", "_")}`),
  )
}

function toolCallIdFrom(input: AdmittedRunnerCallablePayload): string {
  return input.toolCallId.trim()
}

const CallableResultDetailsSchema = Schema.Record(Schema.String, Schema.Unknown)
type CallableResultDetails = Schema.Schema.Type<
  typeof CallableResultDetailsSchema
>

function resultDetails(value: unknown): CallableResultDetails | undefined {
  if (Predicate.isUndefined(value)) return undefined
  return Predicate.isObject(value) ? value : { value }
}

function successResult(input: {
  readonly payload: AdmittedRunnerCallablePayload
  readonly data: unknown
}): RunnerHostCallableInvokeResult {
  const data = resultDetails(input.data)
  const isError = data?.isError === true
  return {
    toolCallId: toolCallIdFrom(input.payload),
    path: input.payload.callable.address,
    status: "completed",
    result: {
      ok: true,
      data: input.data,
    },
    ...(isError ? { isError: true } : {}),
  }
}

function preMutationTaskRefusal(value: Error):
  | {
      readonly reason:
        | "invalid_arguments"
        | "processes_running"
        | "nothing_merged"
        | "refused"
      readonly explanation: string
    }
  | undefined {
  if (value instanceof TaskVerbRejection) {
    return { reason: value.reason, explanation: value.explanation }
  }
  if (Schema.isSchemaError(value)) {
    return {
      reason: "invalid_arguments",
      explanation: formatSchemaIssues(value.issue),
    }
  }
  if (
    value instanceof FolderMergeRefused ||
    value instanceof SpaceSubtreeCommandRefused ||
    value instanceof TaskGraphAdmissionRefused ||
    value instanceof TaskQuestionRefusedError ||
    value instanceof SchedulerPlaceRefusedError ||
    value instanceof TaskSteeringRefusedError ||
    value instanceof TaskStopRefusedError
  ) {
    return { reason: "refused", explanation: value.message }
  }
  return undefined
}

function errorDetails(value: unknown): CallableResultDetails | undefined {
  if (!Predicate.isError(value)) return resultDetails(value)
  const refused = preMutationTaskRefusal(value)
  if (refused !== undefined) {
    return {
      taskRefusal: {
        reason: refused.reason,
        explanation: redactCredentialTextForModel(refused.explanation)
          .replace(/\s+/g, " ")
          .slice(0, 800),
      },
    }
  }
  return {}
}

function errorResultAt(input: {
  readonly toolCallId: string
  readonly path: string
  readonly code: string
  readonly message: string
  readonly details?: unknown
}): RunnerHostCallableInvokeResult {
  const details = errorDetails(input.details)
  const error = {
    code: input.code,
    message: input.message,
    ...(details !== undefined ? { details } : {}),
  }
  return {
    toolCallId: input.toolCallId,
    path: input.path,
    status: "error",
    result: {
      ok: false,
      error,
    },
    error,
    isError: true,
  }
}

function errorResult(input: {
  readonly payload: AdmittedRunnerCallablePayload
  readonly code: string
  readonly message: string
  readonly details?: unknown
}): RunnerHostCallableInvokeResult {
  return errorResultAt({
    toolCallId: toolCallIdFrom(input.payload),
    path: input.payload.callable.address,
    code: input.code,
    message: input.message,
    details: input.details,
  })
}

const InlineImageSchema = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.String,
  mimeType: Schema.String,
})
const decodeInlineImage = Schema.decodeUnknownOption(InlineImageSchema)

const decodeJson = Schema.decodeUnknownOption(Schema.Json)
const decodeJsonObject = Schema.decodeUnknownOption(Schema.JsonObject)

function encodedByteLength(
  result: RunnerHostCallableInvokeResult,
): number | undefined {
  const encoded = Result.try(() => JSON.stringify(result))
  return Result.isSuccess(encoded)
    ? new TextEncoder().encode(encoded.success).byteLength
    : undefined
}

function fitsToolResult(result: RunnerHostCallableInvokeResult) {
  const bytes = encodedByteLength(result)
  return bytes !== undefined && bytes <= TOOL_RESULT_MAX_BYTES
}

function imageResizedToShow(
  item: Schema.Json,
): Effect.Effect<ReadonlyArray<Schema.Json>> {
  const image = decodeInlineImage(item)
  if (Option.isNone(image)) return Effect.succeed([item])
  return Effect.fromResult(Base64.decode(image.value.data)).pipe(
    Effect.flatMap(resizedForPrompt),
    Effect.map((resized) =>
      resized === undefined
        ? [item]
        : [
            {
              type: "image",
              data: Base64.encode(resized.bytes),
              mimeType: resized.mimeType,
            },
            resizeNotice({
              label: "This image",
              source: resized.source,
              shown: resized.shown,
            }),
          ],
    ),
    Effect.orElseSucceed(() => [item]),
  )
}

function imageLeftOut(item: Schema.Json): ReadonlyArray<Schema.Json> {
  const image = decodeInlineImage(item)
  if (Option.isNone(image)) return [item]
  const bytes = Result.getOrUndefined(Base64.decode(image.value.data))
  return [
    {
      type: "text",
      text: `An ${image.value.mimeType} image${bytes === undefined ? "" : ` of ${bytes.byteLength} bytes`} was left out: even resized, it does not fit in the ${TOOL_RESULT_MAX_BYTES} bytes a tool result can carry back.`,
    },
  ]
}

type ImageReplacement = (
  image: Schema.Json,
) => Effect.Effect<ReadonlyArray<Schema.Json>>

function holdsImage(value: Schema.Json): boolean {
  if (Option.isSome(decodeInlineImage(value))) return true
  if (Array.isArray(value)) return value.some(holdsImage)
  const object = decodeJsonObject(value)
  return Option.isSome(object) && Object.values(object.value).some(holdsImage)
}

function withImagesReplaced(
  value: Schema.Json,
  replace: ImageReplacement,
): Effect.Effect<Schema.Json> {
  if (Option.isSome(decodeInlineImage(value)))
    return replace(value).pipe(Effect.map((items) => items[0] ?? null))
  if (Array.isArray(value))
    return Effect.forEach(value, (item: Schema.Json) =>
      Option.isSome(decodeInlineImage(item))
        ? replace(item)
        : withImagesReplaced(item, replace).pipe(Effect.map((next) => [next])),
    ).pipe(Effect.map((items) => items.flat()))
  const object = decodeJsonObject(value)
  if (Option.isNone(object)) return Effect.succeed(value)
  return Effect.forEach(Object.entries(object.value), ([key, item]) =>
    withImagesReplaced(item, replace).pipe(
      Effect.map((next) => [key, next] as const),
    ),
  ).pipe(Effect.map((entries) => Object.fromEntries(entries)))
}

function withImagesFitted(
  result: RunnerHostCallableInvokeResult,
): Effect.Effect<RunnerHostCallableInvokeResult | undefined> {
  return Effect.gen(function* () {
    if (!result.result.ok) return undefined
    const data = decodeJson(result.result.data)
    if (Option.isNone(data) || !holdsImage(data.value)) return undefined
    const answered = (next: Schema.Json): RunnerHostCallableInvokeResult => ({
      ...result,
      result: { ok: true, data: next },
    })
    const resized = answered(
      yield* withImagesReplaced(data.value, imageResizedToShow),
    )
    if (fitsToolResult(resized)) return resized
    const leftOut = answered(
      yield* withImagesReplaced(data.value, (image) =>
        Effect.succeed(imageLeftOut(image)),
      ),
    )
    return fitsToolResult(leftOut) ? leftOut : undefined
  })
}

function boundedToolResult(
  result: RunnerHostCallableInvokeResult,
): Effect.Effect<RunnerHostCallableInvokeResult> {
  return Effect.gen(function* () {
    if (fitsToolResult(result)) return result
    const fitted = yield* withImagesFitted(result)
    if (fitted !== undefined) return fitted
    const bytes = encodedByteLength(result)
    const outcome = result.status === "error" ? "failed" : "ran"
    return errorResultAt({
      toolCallId: result.toolCallId,
      path: result.path,
      code: "tool_result_too_large",
      message:
        bytes === undefined
          ? `The result of ${result.path} cannot be encoded, so it was not returned. The call itself ${outcome}.`
          : `The result of ${result.path} is ${bytes} bytes, more than the ${TOOL_RESULT_MAX_BYTES} bytes a tool result can carry back, so it was not returned. The call itself ${outcome}.`,
    })
  })
}

const OUTER_TOOL_ADDRESSES: ReadonlySet<string> = new Set(
  Object.values(OuterTaskToolNames).map(outerTaskToolAddress),
)

const FILE_TEXT_ACTIONS: ReadonlySet<string> = new Set([
  "read",
  "list",
  "search",
])

function answersWithRecordText(payload: AdmittedRunnerCallablePayload) {
  if (!OUTER_TOOL_ADDRESSES.has(payload.callable.address)) return false
  const action = payload.arguments["action"]
  return !(
    payload.callable.address ===
      outerTaskToolAddress(OuterTaskToolNames.taskFiles) &&
    Predicate.isString(action) &&
    FILE_TEXT_ACTIONS.has(action)
  )
}

const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

function jsonForModel(value: TaskCallableInvocationOutput | TaskShellError) {
  return Effect.try(() => JSON.stringify(value)).pipe(
    Effect.map((text) =>
      text === undefined
        ? Option.none<Schema.Json>()
        : Option.map(
            decodeJsonText(text),
            credentialTextMaskedExceptIdentifiers,
          ),
    ),
    Effect.orElseSucceed(() => Option.none<Schema.Json>()),
  )
}

function errorDetailsForModel(cause: TaskShellError) {
  return Predicate.isError(cause)
    ? Effect.succeed<unknown>(cause)
    : jsonForModel(cause).pipe(Effect.map(Option.getOrUndefined))
}

function callableFailure(cause: unknown): Error {
  if (diskIsFull(cause)) return new Error(DISK_FULL_REFUSAL, { cause })
  return Predicate.isError(cause) ? cause : new Error(String(cause), { cause })
}

function messageFromCause(cause: unknown): string {
  if (diskIsFull(cause)) return DISK_FULL_REFUSAL
  if (Schema.isSchemaError(cause)) return formatSchemaIssues(cause.issue)
  return cause instanceof Error ? cause.message : String(cause)
}

function invokeDynamicSourceCallable(input: {
  readonly context: DistributionRunnerRpcHandlerContext
  readonly payload: AdmittedRunnerCallablePayload
}): Effect.Effect<RunnerHostCallableInvokeResult, Error, Crypto.Crypto> {
  return Effect.gen(function* () {
    const publisher = input.payload.callable.provenance.publisher
    if (publisher.kind !== "dynamic_source") {
      return errorResult({
        payload: input.payload,
        code: "invalid_dynamic_callable_provenance",
        message:
          "Dynamic source invocation requires dynamic source provenance.",
        details: publisher,
      })
    }
    if (
      publisher.sourceKind !== "mcp_server" &&
      publisher.sourceKind !== "app_socket_provider"
    ) {
      return errorResult({
        payload: input.payload,
        code: "unsupported_dynamic_source_kind",
        message: `Dynamic source kind "${publisher.sourceKind}" is not supported by the host invocation bridge.`,
        details: publisher,
      })
    }

    const callMcpTool = input.context.callMcpTool
    const live = input.context.live
    if (callMcpTool === undefined || live === undefined) {
      return errorResult({
        payload: input.payload,
        code: "mcp_call_unavailable",
        message:
          "MCP tool calls require the calling Attempt and the gateway's MCP service.",
        details: publisher,
      })
    }
    const runId = trimmed(input.payload.runId)
    const threadId = trimmed(input.payload.threadId)
    const chatJid = trimmed(input.payload.chatJid)
    const output = yield* callMcpTool({
      spaceSlug: input.context.space.space.slug,
      serverId: publisher.sourceId,
      toolName: input.payload.callable.name,
      arguments: input.payload.arguments,
      toolCallId: input.payload.toolCallId,
      attempt: {
        attemptId: live.attempt.attemptId,
        grantId: live.grant.grantId,
      },
      runId,
      threadId,
      chatJid,
    }).pipe(Effect.result)

    if (Result.isFailure(output)) {
      return errorResult({
        payload: input.payload,
        code: "dynamic_source_tool_execution_failed",
        message: messageFromCause(output.failure),
        details: output.failure,
      })
    }

    return successResult({
      payload: input.payload,
      data: output.success,
    })
  }).pipe(Effect.mapError(callableFailure))
}

function invokeRuntimeProviderCallable(input: {
  readonly context: DistributionRunnerRpcHandlerContext
  readonly payload: AdmittedRunnerCallablePayload
}): Effect.Effect<RunnerHostCallableInvokeResult, Error> {
  return Effect.gen(function* () {
    const live = input.context.live
    const invokePublished =
      input.context.taskCallableInvocation?.invokePublished
    if (!live || !invokePublished) {
      return errorResult({
        payload: input.payload,
        code: "runtime_provider_attempt_unavailable",
        message:
          "Runtime-provider callable invocation requires the exact host Invocation and published-callable service.",
      })
    }
    const result = yield* invokePublished({
      live,
      canPlanJobs:
        input.context.commandPlanning === true &&
        !!input.context.jobHost &&
        !!input.context.jobPhysical &&
        !!input.context.jobSessionKey,
      callable: input.payload.callable,
      arguments: input.payload.arguments,
      toolCallId: input.payload.toolCallId,
      emissionClass:
        input.context.executionCommit !== undefined &&
        input.context.executionCommit.modelRouteCapability.source !==
          "processor_native"
          ? "conversational_model"
          : "executor",
    }).pipe(
      Effect.match({
        onFailure: (cause) => ({ ok: false as const, cause }),
        onSuccess: (output) => ({ ok: true as const, output }),
      }),
    )
    const aModelReads = input.context.answersOnlyItsProgram !== true
    if (!result.ok)
      return errorResult({
        payload: input.payload,
        code: "runtime_provider_attempt_failed",
        message: aModelReads
          ? redactCredentialTextForModel(messageFromCause(result.cause))
          : messageFromCause(result.cause),
        details: aModelReads
          ? yield* errorDetailsForModel(result.cause)
          : result.cause,
      })
    if (!aModelReads || !answersWithRecordText(input.payload))
      return successResult({ payload: input.payload, data: result.output })
    const output = yield* jsonForModel(result.output)
    return Option.isSome(output)
      ? successResult({ payload: input.payload, data: output.value })
      : errorResult({
          payload: input.payload,
          code: "runtime_provider_attempt_failed",
          message: `${input.payload.callable.name} answered with a result that is not JSON, so it was not shown.`,
        })
  }).pipe(Effect.mapError(callableFailure))
}

function checkCallable(input: {
  readonly context: DistributionRunnerRpcHandlerContext
  readonly callable: PublishedCallable
  readonly arguments: ModelJsonObject
}): Effect.Effect<RunnerCallableCheck, Error> {
  return Effect.gen(function* () {
    const committedCallable = input.context.committedPublishedCallables?.find(
      (candidate) => candidate.address === input.callable.address,
    )
    if (
      input.context.live &&
      (!committedCallable ||
        canonicalJson(committedCallable) !== canonicalJson(input.callable))
    ) {
      return yield* Effect.fail(
        new Error(
          `Runner callable invocation refused a descriptor outside the exact committed Attempt grant: ${input.callable.address}`,
        ),
      )
    }
    return { kind: "allowed" } satisfies RunnerCallableCheck
  })
}

function makeRunnerCallableInvocationService(): RunnerCallableInvocationServiceApi {
  return {
    check: (request) => checkCallable(request),
    invoke(rawInput) {
      return Effect.gen(function* () {
        const decodedPayload = yield* Schema.decodeUnknownEffect(
          RunnerHostCallableInvokePayloadSchema,
        )(rawInput.payload)
        const toolCallId =
          decodedPayload.toolCallId && trimmed(decodedPayload.toolCallId)
            ? decodedPayload.toolCallId
            : yield* randomToolCallId()
        const payload: AdmittedRunnerCallablePayload = {
          ...decodedPayload,
          toolCallId,
        }
        yield* checkCallable({
          context: rawInput.context,
          callable: payload.callable,
          arguments: payload.arguments,
        })
        const stagedContext = contextWithInvokedProcessorCallable({
          context: rawInput.context,
          callableRef: payload.callable.address,
        })
        const publisher = payload.callable.provenance.publisher

        if (publisher.kind === "dynamic_source") {
          if (publisher.sourceKind === "runtime_provider") {
            return yield* invokeRuntimeProviderCallable({
              context: stagedContext,
              payload,
            })
          }
          return yield* invokeDynamicSourceCallable({
            context: stagedContext,
            payload,
          })
        }

        return errorResult({
          payload,
          code: "unsupported_callable_provenance",
          message:
            "Callable provenance is not supported by the host invocation bridge.",
          details: publisher,
        })
      }).pipe(
        Effect.flatMap(boundedToolResult),
        Effect.catchCause((cause) =>
          Effect.failCause(Cause.map(cause, callableFailure)),
        ),
      )
    },
  }
}
