import { Effect, Option, Schema } from "effect"
import {
  isReplyTool,
  type makeReplyTypingObserver,
} from "#outer/conversation/reply-typing"
import type { ModelEgressResponseObserver } from "#outer/model-egress/session"

const ReplyStartedSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("response.output_item.added"),
    item: Schema.Struct({
      type: Schema.Literal("function_call"),
      name: Schema.String,
      namespace: Schema.optional(Schema.Literal("outer")),
      call_id: Schema.NonEmptyString,
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("content_block_start"),
    content_block: Schema.Struct({
      type: Schema.Literal("tool_use"),
      name: Schema.String,
      id: Schema.NonEmptyString,
    }),
  }),
])

const decodeReplyStarted = Schema.decodeUnknownOption(ReplyStartedSchema)

const REPLY_START_EVENT_TYPES = [
  "response.output_item.added",
  "content_block_start",
]
const REPLY_START_TYPES: ReadonlySet<Schema.Json | undefined> = new Set(
  REPLY_START_EVENT_TYPES,
)

function isJsonArray(
  value: Schema.JsonArray | Schema.JsonObject,
): value is Schema.JsonArray {
  return Array.isArray(value)
}

function replyCallStarted(event: Schema.Json) {
  if (
    typeof event !== "object" ||
    event === null ||
    isJsonArray(event) ||
    !REPLY_START_TYPES.has(event.type)
  )
    return undefined
  const started = decodeReplyStarted(event)
  if (Option.isNone(started)) return undefined
  const call =
    started.value.type === "content_block_start"
      ? {
          name: started.value.content_block.name,
          id: started.value.content_block.id,
        }
      : { name: started.value.item.name, id: started.value.item.call_id }
  return isReplyTool(call.name) ? call.id : undefined
}

export const makeReplyTypingResponses = (
  observer: ReturnType<typeof makeReplyTypingObserver>,
): ModelEgressResponseObserver => {
  const streams = new Map<string, Set<string>>()
  return {
    eventTypes: REPLY_START_EVENT_TYPES,
    event: (streamId, event) => {
      const callId = replyCallStarted(event)
      if (callId === undefined) return undefined
      const calls = streams.get(streamId) ?? new Set<string>()
      streams.set(streamId, calls)
      calls.add(callId)
      return observer.update(callId, true)
    },
    ended: (streamId, clean) =>
      Effect.suspend(() => {
        const calls = streams.get(streamId)
        streams.delete(streamId)
        return clean || calls === undefined
          ? Effect.void
          : Effect.forEach([...calls], (id) => observer.update(id, false), {
              discard: true,
            })
      }),
  }
}
