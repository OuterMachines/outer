import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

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
const decodeStarted = Schema.decodeUnknownOption(StartedToolSchema)
const decodeCompleted = Schema.decodeUnknownOption(CompletedToolSchema)

function startedInput(fields: typeof StartedToolSchema.Type.fields) {
  if (fields.input !== undefined) return fields.input
  const input = fields.metadata.state?.input
  return input === undefined ? null : canonicalJson(input)
}

export type RunningToolCall = {
  readonly attemptId: string
  readonly toolCallId: string
  readonly name: string
  readonly startedAt: string
  readonly input: string | null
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
}

export class RunningToolCalls extends Context.Service<
  RunningToolCalls,
  RunningToolCallsApi
>()("@outer/conversation/RunningToolCalls") {}

export const runningToolCallsLayer = Layer.sync(RunningToolCalls, () => {
  const byTask = new Map<string, Map<string, RunningToolCall>>()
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
  return RunningToolCalls.of({
    observe: ({ taskId, attemptId, event }) =>
      Effect.gen(function* () {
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
        if (Option.isSome(completed))
          yield* Effect.sync(() =>
            remove(
              taskId,
              (call) => call.toolCallId !== completed.value.final.callID,
            ),
          )
      }),
    endAttempt: ({ taskId, attemptId }) =>
      Effect.sync(() => remove(taskId, (call) => call.attemptId !== attemptId)),
    ofTask: (taskId) =>
      Effect.sync(() => [...(byTask.get(taskId)?.values() ?? [])]),
  })
})
