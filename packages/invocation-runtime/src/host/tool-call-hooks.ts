import {
  hookInputOf,
  hookJsonOf,
  type RunnerToolCallHookPayload,
} from "@outer/services/sandbox"
import type { RunnerHostBridgeApi } from "@outer/invocation-runtime/tools/host-bridge"
import { Effect, Option, Schema } from "effect"

export type ToolCallHook = RunnerHostBridgeApi["toolCallHook"]

type BoundaryValue = Schema.Schema.Type<typeof Schema.Unknown>
type GatewayJsonObject = RunnerToolCallHookPayload["call"]["input"]

const unavailable = (toolName: string) =>
  `Outer could not run this Space's tool-call hooks, so the ${toolName} call was refused.`

const resultUnavailable = (toolName: string) =>
  `Outer could not run this Space's tool-call hooks on the ${toolName} call's result, so it was replaced with this error.`

export function beforeHooks(input: {
  readonly hook: ToolCallHook
  readonly toolName: string
  readonly toolCallId: string | null
  readonly input: GatewayJsonObject
}) {
  return Effect.tryPromise(() =>
    input.hook({
      phase: "before",
      call: {
        toolName: input.toolName,
        toolCallId: input.toolCallId,
        input: input.input,
      },
    }),
  ).pipe(
    Effect.map((answer) =>
      answer.kind === "unchanged"
        ? {
            kind: "run" as const,
            changed: false,
            input: input.input,
            afterHooks: answer.afterHooks,
          }
        : answer.kind === "changed"
          ? {
              kind: "run" as const,
              changed: true,
              input: answer.input,
              afterHooks: answer.afterHooks,
            }
          : {
              kind: "refused" as const,
              message:
                answer.kind === "refused"
                  ? answer.message
                  : unavailable(input.toolName),
            },
    ),
    Effect.orElseSucceed(() => ({
      kind: "refused" as const,
      message: unavailable(input.toolName),
    })),
  )
}

export function afterHooks(input: {
  readonly hook: ToolCallHook
  readonly toolName: string
  readonly toolCallId: string | null
  readonly input: GatewayJsonObject
  readonly result: BoundaryValue
  readonly acceptTrailers?: boolean | undefined
}) {
  return Effect.gen(function* () {
    const result = hookJsonOf(input.result)
    if (Option.isNone(result))
      return {
        kind: "failed" as const,
        message: `The ${input.toolName} call's result could not be shown to this Space's tool-call hooks, so it was replaced with this error.`,
      }
    const answer = yield* Effect.tryPromise(() =>
      input.hook({
        phase: "after",
        call: {
          toolName: input.toolName,
          toolCallId: input.toolCallId,
          input: input.input,
        },
        result: result.value,
        ...(input.acceptTrailers === undefined
          ? {}
          : { acceptTrailers: input.acceptTrailers }),
      }),
    ).pipe(Effect.option)
    if (Option.isNone(answer))
      return {
        kind: "failed" as const,
        message: resultUnavailable(input.toolName),
      }
    const decided = answer.value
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
    return {
      kind: "failed" as const,
      message:
        decided.kind === "failed" || decided.kind === "refused"
          ? decided.message
          : resultUnavailable(input.toolName),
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
    const content = [...result.content]
    let updated = false
    for (let index = content.length - 1; index >= 0; index -= 1) {
      const item = content[index]
      if (
        isRecord(item) &&
        item.type === "text" &&
        typeof item.text === "string"
      ) {
        content[index] = {
          ...item,
          type: "text",
          text: item.text.length === 0 ? footer : `${item.text}\n\n${footer}`,
        }
        updated = true
        break
      }
    }
    if (!updated) content.push({ type: "text", text: footer })
    return {
      appended: true,
      result: {
        ...result,
        content,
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
