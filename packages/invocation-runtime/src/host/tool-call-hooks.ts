import {
  hookInputOf,
  hookJsonOf,
  type RunnerToolCallHookPayload,
} from "@outer/services/sandbox"
import type { RunnerHostBridgeApi } from "@outer/invocation-runtime/tools/host-bridge"
import { Effect, Option, Result, Schedule, Schema } from "effect"

export type ToolCallHook = RunnerHostBridgeApi["toolCallHook"]

type BoundaryValue = Schema.Schema.Type<typeof Schema.Unknown>
type GatewayJsonObject = RunnerToolCallHookPayload["call"]["input"]

const AFTER_HOOK_RETRY_DELAY = "200 millis"

function errorMessageOf(cause: BoundaryValue): string {
  if (cause instanceof Error && cause.message.trim().length > 0)
    return cause.message
  const text = String(cause).trim()
  return text.length > 0 ? text : "unknown error"
}

function toError(cause: BoundaryValue): Error {
  return cause instanceof Error ? cause : new Error(errorMessageOf(cause))
}

function logHookWarning(message: string) {
  return Effect.sync(() => {
    console.error(`[invocation-runtime] ${message}`)
  })
}

function isNonTransientHookError(message: string): boolean {
  return (
    message === "The turn ended." ||
    message === "Runner channel is closed." ||
    message === "Runner host input ended." ||
    message === "The executor worker closed." ||
    message === "The executor worker has no open session." ||
    message.startsWith("Runner host RPC was cancelled for ")
  )
}

const unavailable = (toolName: string, cause?: string) =>
  cause !== undefined && cause.length > 0
    ? `Outer could not run this Space's tool-call hooks, so the ${toolName} call was refused: ${cause}`
    : `Outer could not run this Space's tool-call hooks, so the ${toolName} call was refused.`

const resultUnavailable = (toolName: string, cause?: string) =>
  cause !== undefined && cause.length > 0
    ? `Outer could not run this Space's tool-call hooks on the ${toolName} call's result, so it was replaced with this error: ${cause}`
    : `Outer could not run this Space's tool-call hooks on the ${toolName} call's result, so it was replaced with this error.`

export function beforeHooks(input: {
  readonly hook: ToolCallHook
  readonly toolName: string
  readonly toolCallId: string | null
  readonly input: GatewayJsonObject
}) {
  const callRef =
    input.toolCallId === null
      ? input.toolName
      : `${input.toolName} (${input.toolCallId})`
  return Effect.tryPromise({
    try: () =>
      input.hook({
        phase: "before",
        call: {
          toolName: input.toolName,
          toolCallId: input.toolCallId,
          input: input.input,
        },
      }),
    catch: toError,
  }).pipe(
    Effect.map((answer) =>
      answer.kind === "unchanged"
        ? {
            kind: "run" as const,
            changed: false,
            input: input.input,
            afterHooks: answer.afterHooks,
            afterHooksRequired: answer.afterHooksRequired ?? answer.afterHooks,
          }
        : answer.kind === "changed"
          ? {
              kind: "run" as const,
              changed: true,
              input: answer.input,
              afterHooks: answer.afterHooks,
              afterHooksRequired:
                answer.afterHooksRequired ?? answer.afterHooks,
            }
          : {
              kind: "refused" as const,
              message:
                answer.kind === "refused"
                  ? answer.message
                  : unavailable(input.toolName),
            },
    ),
    Effect.catch((error) =>
      logHookWarning(
        `Tool-call before hook RPC failed for ${callRef}: ${error.message}`,
      ).pipe(
        Effect.as({
          kind: "refused" as const,
          message: unavailable(input.toolName, error.message),
        }),
      ),
    ),
  )
}

export function afterHooks(input: {
  readonly hook: ToolCallHook
  readonly toolName: string
  readonly toolCallId: string | null
  readonly input: GatewayJsonObject
  readonly result: BoundaryValue
  readonly acceptTrailers?: boolean | undefined
  readonly required?: boolean | undefined
}) {
  return Effect.gen(function* () {
    const required = input.required ?? true
    const callRef =
      input.toolCallId === null
        ? input.toolName
        : `${input.toolName} (${input.toolCallId})`
    const result = hookJsonOf(input.result)
    if (Option.isNone(result)) {
      if (!required) {
        yield* logHookWarning(
          `Advisory after-hook skipped for ${callRef} because the tool result could not be encoded as JSON; preserving completed tool result without trailers.`,
        )
        return {
          kind: "result" as const,
          result: input.result,
          changedBy: null,
          trailers: [],
        }
      }
      yield* logHookWarning(
        `Required after-hook failed for ${callRef} because the tool result could not be encoded as JSON.`,
      )
      return {
        kind: "failed" as const,
        message: `The ${input.toolName} call's result could not be shown to this Space's tool-call hooks, so it was replaced with this error.`,
      }
    }
    const payload: RunnerToolCallHookPayload =
      input.acceptTrailers === undefined
        ? {
            phase: "after",
            call: {
              toolName: input.toolName,
              toolCallId: input.toolCallId,
              input: input.input,
            },
            result: result.value,
          }
        : {
            phase: "after",
            call: {
              toolName: input.toolName,
              toolCallId: input.toolCallId,
              input: input.input,
            },
            result: result.value,
            acceptTrailers: input.acceptTrailers,
          }
    let attempt = 0
    const answer = yield* Effect.tryPromise({
      try: () => input.hook(payload),
      catch: toError,
    }).pipe(
      Effect.tapError((error) =>
        Effect.suspend(() => {
          attempt += 1
          const willRetry =
            attempt === 1 && !isNonTransientHookError(error.message)
          return logHookWarning(
            `Tool-call after hook RPC failed for ${callRef} (attempt ${String(attempt)}, required=${String(required)}${willRetry ? ", retrying once" : ""}): ${error.message}`,
          )
        }),
      ),
      Effect.retry({
        times: 1,
        schedule: Schedule.spaced(AFTER_HOOK_RETRY_DELAY),
        while: (error) => !isNonTransientHookError(error.message),
      }),
      Effect.result,
    )
    if (Result.isFailure(answer)) {
      const cause = answer.failure.message
      if (!required) {
        yield* logHookWarning(
          `Advisory after-hook RPC unavailable for ${callRef}; preserving completed tool result without trailers: ${cause}`,
        )
        return {
          kind: "result" as const,
          result: input.result,
          changedBy: null,
          trailers: [],
        }
      }
      yield* logHookWarning(
        `Required after-hook RPC unavailable for ${callRef}; replacing tool result with error: ${cause}`,
      )
      return {
        kind: "failed" as const,
        message: resultUnavailable(input.toolName, cause),
      }
    }
    const decided = answer.success
    if (decided.kind === "result_unchanged")
      return {
        kind: "result" as const,
        result: input.result,
        changedBy: null,
        trailers: decided.trailers ?? [],
      }
    if (decided.kind === "result_changed")
      return {
        kind: "result" as const,
        result: decided.result,
        changedBy: decided.pluginId,
        trailers: decided.trailers ?? [],
      }
    const failureMessage =
      decided.kind === "failed" || decided.kind === "refused"
        ? decided.message
        : resultUnavailable(
            input.toolName,
            `unexpected after-hook answer kind "${decided.kind}"`,
          )
    const pluginFailure =
      decided.kind === "failed" && decided.pluginId !== undefined
    if (!required && !pluginFailure) {
      yield* logHookWarning(
        `Advisory after-hook failed for ${callRef}; preserving completed tool result without trailers: ${failureMessage}`,
      )
      return {
        kind: "result" as const,
        result: input.result,
        changedBy: null,
        trailers: [],
      }
    }
    yield* logHookWarning(
      `Required after-hook failed for ${callRef}; replacing tool result with error: ${failureMessage}`,
    )
    return {
      kind: "failed" as const,
      message: failureMessage,
    }
  })
}

type TrailerAppendResult = {
  readonly appended: boolean
  readonly result: BoundaryValue
}

function isRecord(
  value: BoundaryValue,
): value is Record<string, BoundaryValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function appendTrailersToToolResult(
  result: BoundaryValue,
  trailers: ReadonlyArray<string>,
): TrailerAppendResult {
  if (trailers.length === 0) return { appended: false, result }
  const footer = trailers.join("\n")
  if (typeof result === "string")
    return {
      appended: true,
      result: result.length === 0 ? footer : `${result}\n\n${footer}`,
    }
  if (isRecord(result) && Array.isArray(result.content)) {
    const hasText = result.content.some(
      (item) =>
        isRecord(item) && item.type === "text" && typeof item.text === "string",
    )
    const usesInputText =
      !hasText &&
      result.content.some(
        (item) =>
          isRecord(item) &&
          item.type === "input_text" &&
          typeof item.text === "string",
      )
    return {
      appended: true,
      result: {
        ...result,
        content: [
          ...result.content,
          { type: usesInputText ? "input_text" : "text", text: footer },
        ],
      },
    }
  }
  return { appended: false, result }
}

const ToolResultContentSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("image"),
    data: Schema.String,
    mimeType: Schema.String,
  }),
])

const ToolResultSchema = Schema.Struct({
  content: Schema.Array(ToolResultContentSchema),
  details: Schema.optional(Schema.Unknown),
  isError: Schema.optional(Schema.Boolean),
})

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    details: {},
    isError: true,
  }
}

export function hookedToolExecute(input: {
  readonly hook: ToolCallHook
  readonly toolName: string
  readonly execute: (...args: Array<BoundaryValue>) => BoundaryValue
}) {
  return async (...args: Array<BoundaryValue>): Promise<BoundaryValue> => {
    const [toolCallId, params, ...rest] = args
    const callId = Schema.is(Schema.NonEmptyString)(toolCallId)
      ? toolCallId
      : null
    const before = await Effect.runPromise(
      beforeHooks({
        hook: input.hook,
        toolName: input.toolName,
        toolCallId: callId,
        input: hookInputOf(params),
      }),
    )
    if (before.kind === "refused") return errorResult(before.message)
    const result = await input.execute(
      toolCallId,
      before.changed ? before.input : params,
      ...rest,
    )
    if (!before.afterHooks) return result
    const after = await Effect.runPromise(
      afterHooks({
        hook: input.hook,
        toolName: input.toolName,
        toolCallId: callId,
        input: before.input,
        result,
        required: before.afterHooksRequired,
      }),
    )
    if (after.kind === "failed") return errorResult(after.message)
    if (after.changedBy === null)
      return appendTrailersToToolResult(after.result, after.trailers).result
    return Option.isSome(
      Schema.decodeUnknownOption(ToolResultSchema)(after.result),
    )
      ? appendTrailersToToolResult(after.result, after.trailers).result
      : errorResult(
          `Plugin ${after.changedBy}'s after hook changed this ${input.toolName} call's result into one a tool cannot return, so it was replaced with this error.`,
        )
  }
}
