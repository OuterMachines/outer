import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import type { ModelTurnEvent } from "@outer/gate/contracts/model"
import {
  RUNTIME_EVENT_TASK_REPLY_TYPING,
  type TaskReplyTyping,
} from "@outer/gate/contracts/runtime-rpc"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schema } from "effect"
import { readSpaceReaders } from "#outer/journal/read"
import { createRuntimeEvent } from "#outer/runtime/events"
import { OuterChannelRepository } from "#outer/runtime/channel-repository"
import { publishToTaskSpaceReaders } from "#outer/spaces/space-reader-events"
import { publishChannelTyping } from "#outer/task/emission/channel-runtime-delivery"
import {
  originDelivery,
  storedTask,
  taskDeliveryOf,
} from "#outer/task/composition/task-delivery"

export const makeReplyTypingPublisher = Effect.gen(function* () {
  const bus = yield* Effect.serviceOption(GatewayEventBus)
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  const channels = yield* Effect.serviceOption(OuterChannelRepository)
  return (signal: TaskReplyTyping): Effect.Effect<void> => {
    if (Option.isNone(bus) || Option.isNone(database)) return Effect.void
    const toChannel = Effect.gen(function* () {
      if (Option.isNone(channels)) return
      const getTask = (taskId: string) => storedTask(database.value, taskId)
      const task = yield* getTask(signal.taskId)
      if (Option.isNone(task) || Option.isNone(taskDeliveryOf(task.value)))
        return
      const origin = yield* originDelivery({
        task: task.value,
        taskQueries: { getTask },
      })
      if (Option.isNone(origin)) return
      yield* publishChannelTyping({
        eventBus: bus.value,
        channels: channels.value,
        personId: task.value.identity.personId,
        chatJid: origin.value.delivery.thread,
        isTyping: signal.active,
        outboundId: `reply-typing:${signal.taskId}/${signal.toolCallId}/${signal.active ? "on" : "off"}`,
        source: "conversation",
      })
    })
    const toReaders = publishToTaskSpaceReaders({
      bus: bus.value,
      database: database.value,
      reader: {
        spaceReaders: (spaceId) => readSpaceReaders(database.value, spaceId),
      },
      taskId: signal.taskId,
      event: ({ personId, spaceId }) =>
        createRuntimeEvent({
          personId,
          spaceId,
          type: RUNTIME_EVENT_TASK_REPLY_TYPING,
          source: "conversation",
          properties: signal,
        }),
    })
    return Effect.all([toReaders, toChannel], { discard: true }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "The reply typing update could not be published.",
          cause,
        ),
      ),
    )
  }
})

const ToolPartSchema = Schema.Struct({
  type: Schema.Literal("tool"),
  tool: Schema.String,
  callID: Schema.NonEmptyString,
})
const StartedToolSchema = Schema.Struct({
  type: Schema.Literal("part.started"),
  fields: Schema.Struct({ metadata: Schema.fromJsonString(ToolPartSchema) }),
})
const CompletedToolSchema = Schema.Struct({
  type: Schema.Literal("part.completed"),
  final: ToolPartSchema,
})

export const isReplyTool = (name: string) =>
  name === "send_message" ||
  name === "mcp__outer__send_message" ||
  name === "outer_send_message" ||
  name === "outer/send_message"

export const makeReplyTypingObserver = (input: {
  readonly taskId: string
  readonly attemptId: string
  readonly publish: (signal: TaskReplyTyping) => Effect.Effect<void>
}) => {
  const active = new Set<string>()
  const update = (toolCallId: string, typing: boolean) =>
    Effect.suspend(() => {
      if (active.has(toolCallId) === typing) return Effect.void
      if (typing) active.add(toolCallId)
      else active.delete(toolCallId)
      return input.publish({
        taskId: input.taskId,
        attemptId: input.attemptId,
        toolCallId,
        active: typing,
      })
    })
  return {
    update,
    model: (event: ModelTurnEvent) =>
      event.kind === "tool_call_delta" &&
      event.name !== undefined &&
      isReplyTool(event.name)
        ? update(event.toolCallId, true)
        : Effect.void,
    harness: (event: unknown) => {
      const started = Schema.decodeUnknownOption(StartedToolSchema)(event)
      if (
        Option.isSome(started) &&
        isReplyTool(started.value.fields.metadata.tool)
      )
        return update(started.value.fields.metadata.callID, true)
      const completed = Schema.decodeUnknownOption(CompletedToolSchema)(event)
      return Option.isSome(completed)
        ? update(completed.value.final.callID, false)
        : Effect.void
    },
    clear: Effect.suspend(() =>
      Effect.forEach([...active], (id) => update(id, false), { discard: true }),
    ),
  }
}
