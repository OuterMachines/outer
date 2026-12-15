import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

const LIVE_ASSISTANT_TEXT_CHARACTERS = 400
const MAX_CACHED_ASSISTANT_TEXT_TASKS = 2_048

const ToolPartSchema = Schema.Struct({
  type: Schema.Literal("tool"),
  tool: Schema.String,
  callID: Schema.NonEmptyString,
  state: Schema.optional(
    Schema.Struct({ input: Schema.optional(Schema.Json) }),
  ),
})
const StartedToolSchema = Schema.Struct({
  type: Schema.Literal("part.started"),
  fields: Schema.Struct({
    metadata: Schema.fromJsonString(ToolPartSchema),
    input: Schema.optional(Schema.String),
  }),
})
const CompletedToolSchema = Schema.Struct({
  type: Schema.Literal("part.completed"),
  final: ToolPartSchema,
})
const AssistantItemStartedSchema = Schema.Struct({
  type: Schema.Literal("item.started"),
  itemID: Schema.NonEmptyString,
  role: Schema.Literal("assistant"),
})
const CompletedTextBlockSchema = Schema.Struct({
  type: Schema.Literal("part.block.completed"),
  itemID: Schema.NonEmptyString,
  partType: Schema.Literal("text"),
  text: Schema.String,
  completedAt: Schema.optional(Schema.String),
})
const CompletedTextPartSchema = Schema.Struct({
  type: Schema.Literal("part.completed"),
  itemID: Schema.NonEmptyString,
  final: Schema.Struct({
    type: Schema.Literal("text"),
    text: Schema.optional(Schema.String),
  }),
  fields: Schema.optional(
    Schema.Struct({
      text: Schema.optional(Schema.String),
    }),
  ),
  completedAt: Schema.optional(Schema.String),
})
const decodeStarted = Schema.decodeUnknownOption(StartedToolSchema)
const decodeCompleted = Schema.decodeUnknownOption(CompletedToolSchema)
const decodeAssistantItemStarted = Schema.decodeUnknownOption(
  AssistantItemStartedSchema,
)
const decodeCompletedTextBlock = Schema.decodeUnknownOption(
  CompletedTextBlockSchema,
)
const decodeCompletedTextPart = Schema.decodeUnknownOption(
  CompletedTextPartSchema,
)

function startedInput(fields: typeof StartedToolSchema.Type.fields) {
  if (fields.input !== undefined) return fields.input
  const input = fields.metadata.state?.input
  return input === undefined ? null : canonicalJson(input)
}

function boundedAssistantText(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === "") return null
  return trimmed.length <= LIVE_ASSISTANT_TEXT_CHARACTERS
    ? trimmed
    : `${trimmed.slice(0, LIVE_ASSISTANT_TEXT_CHARACTERS - 1)}…`
}

function attemptKey(taskId: string, attemptId: string) {
  return `${taskId}\0${attemptId}`
}

export type RunningToolCall = {
  readonly attemptId: string
  readonly toolCallId: string
  readonly name: string
  readonly startedAt: string
  readonly input: string | null
}

export type LiveAssistantText = {
  readonly attemptId: string
  readonly text: string
  readonly at: string
}

type RunningToolCallsApi = {
  readonly observe: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly event: unknown
  }) => Effect.Effect<void>
  readonly endAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) => Effect.Effect<ReadonlyArray<RunningToolCall>>
  readonly ofTask: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<RunningToolCall>>
  readonly latestTextOfTask: (
    taskId: string,
  ) => Effect.Effect<Option.Option<LiveAssistantText>>
}

export class RunningToolCalls extends Context.Service<
  RunningToolCalls,
  RunningToolCallsApi
>()("@outer/conversation/RunningToolCalls") {}

export const runningToolCallsLayer = Layer.sync(RunningToolCalls, () => {
  const byTask = new Map<string, Map<string, RunningToolCall>>()
  const assistantItemsByAttempt = new Map<string, Set<string>>()
  const latestTextByTask = new Map<string, LiveAssistantText>()
  const remove = (taskId: string, keep: (call: RunningToolCall) => boolean) => {
    const calls = byTask.get(taskId)
    if (calls === undefined) return []
    const removed: Array<RunningToolCall> = []
    for (const [id, call] of calls)
      if (!keep(call)) {
        removed.push(call)
        calls.delete(id)
      }
    if (calls.size === 0) byTask.delete(taskId)
    return removed
  }
  const recordAssistantText = (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly raw: string
    readonly at: string
  }) => {
    const text = boundedAssistantText(input.raw)
    if (text === null) return
    if (latestTextByTask.has(input.taskId)) {
      latestTextByTask.delete(input.taskId)
    } else if (latestTextByTask.size >= MAX_CACHED_ASSISTANT_TEXT_TASKS) {
      const oldest = latestTextByTask.keys().next().value
      if (oldest !== undefined) latestTextByTask.delete(oldest)
    }
    latestTextByTask.set(input.taskId, {
      attemptId: input.attemptId,
      text,
      at: input.at,
    })
  }
  return RunningToolCalls.of({
    observe: ({ taskId, attemptId, event }) =>
      Effect.gen(function* () {
        const assistantItem = decodeAssistantItemStarted(event)
        if (Option.isSome(assistantItem)) {
          const key = attemptKey(taskId, attemptId)
          const itemIds = assistantItemsByAttempt.get(key) ?? new Set()
          itemIds.add(assistantItem.value.itemID)
          assistantItemsByAttempt.set(key, itemIds)
          return
        }
        const started = decodeStarted(event)
        if (Option.isSome(started)) {
          const part = started.value.fields.metadata
          const now = yield* Clock.currentTimeMillis
          const calls = byTask.get(taskId) ?? new Map()
          calls.set(part.callID, {
            attemptId,
            toolCallId: part.callID,
            name: part.tool,
            startedAt: new Date(now).toISOString(),
            input: startedInput(started.value.fields),
          })
          byTask.set(taskId, calls)
          return
        }
        const completed = decodeCompleted(event)
        if (Option.isSome(completed)) {
          yield* Effect.sync(() =>
            remove(
              taskId,
              (call) => call.toolCallId !== completed.value.final.callID,
            ),
          )
          return
        }
        const block = decodeCompletedTextBlock(event)
        if (Option.isSome(block)) {
          const itemIds = assistantItemsByAttempt.get(
            attemptKey(taskId, attemptId),
          )
          if (!itemIds?.has(block.value.itemID)) return
          const now = yield* Clock.currentTimeMillis
          recordAssistantText({
            taskId,
            attemptId,
            raw: block.value.text,
            at: block.value.completedAt ?? new Date(now).toISOString(),
          })
          return
        }
        const completedText = decodeCompletedTextPart(event)
        if (Option.isSome(completedText)) {
          const itemIds = assistantItemsByAttempt.get(
            attemptKey(taskId, attemptId),
          )
          if (!itemIds?.has(completedText.value.itemID)) return
          const raw =
            completedText.value.fields?.text ?? completedText.value.final.text
          if (raw === undefined) return
          const now = yield* Clock.currentTimeMillis
          recordAssistantText({
            taskId,
            attemptId,
            raw,
            at: completedText.value.completedAt ?? new Date(now).toISOString(),
          })
        }
      }),
    endAttempt: ({ taskId, attemptId }) =>
      Effect.sync(() => {
        assistantItemsByAttempt.delete(attemptKey(taskId, attemptId))
        return remove(taskId, (call) => call.attemptId !== attemptId)
      }),
    ofTask: (taskId) =>
      Effect.sync(() => [...(byTask.get(taskId)?.values() ?? [])]),
    latestTextOfTask: (taskId) =>
      Effect.sync(() => Option.fromUndefinedOr(latestTextByTask.get(taskId))),
  })
})
