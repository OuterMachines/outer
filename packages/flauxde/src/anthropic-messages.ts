import type {
  ContentBlock,
  Message,
  MessageDeltaUsage,
  MessageTokensCount,
  RawMessageStreamEvent,
  Usage,
} from "@anthropic-ai/sdk/resources/messages"
import type { ErrorResponse } from "@anthropic-ai/sdk/resources/shared"
import { Predicate, Schema } from "effect"
import {
  type Conversation,
  type ConversationMedia,
  type ConversationPart,
  estimateTokens,
  type ScriptedStep,
  type StatedUsage,
} from "#flauxde/script"

const TextBlockSchema = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
})

const MediaSourceSchema = Schema.Struct({
  type: Schema.String,
  media_type: Schema.optional(Schema.String),
  data: Schema.optional(Schema.String),
})

const ToolResultContentSchema = Schema.Union([
  Schema.String,
  Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optional(Schema.String),
      source: Schema.optional(MediaSourceSchema),
    }),
  ),
])

const BlockSchema = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  tool_use_id: Schema.optional(Schema.String),
  content: Schema.optional(ToolResultContentSchema),
  source: Schema.optional(MediaSourceSchema),
})

export const MessagesRequestSchema = Schema.Struct({
  model: Schema.String,
  stream: Schema.optional(Schema.Boolean),
  max_tokens: Schema.optional(Schema.Number),
  system: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(TextBlockSchema)]),
  ),
  messages: Schema.Array(
    Schema.Struct({
      role: Schema.Literals(["user", "assistant", "system"]),
      content: Schema.Union([Schema.String, Schema.Array(BlockSchema)]),
    }),
  ),
  tools: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        input_schema: Schema.optional(Schema.Json),
        defer_loading: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
})
type MessagesRequest = Schema.Schema.Type<typeof MessagesRequestSchema>

function resultText(
  content: Schema.Schema.Type<typeof ToolResultContentSchema> | undefined,
) {
  if (content === undefined) return ""
  if (Predicate.isString(content)) return content
  return content
    .flatMap((part) => (part.text === undefined ? [] : [part.text]))
    .join("\n")
}

function base64Media(
  source: typeof MediaSourceSchema.Type | undefined,
): ReadonlyArray<ConversationMedia> {
  return source?.type === "base64"
    ? [{ mediaType: source.media_type ?? "", dataBase64: source.data ?? "" }]
    : []
}

function resultImages(
  content: Schema.Schema.Type<typeof ToolResultContentSchema> | undefined,
) {
  if (content === undefined || Predicate.isString(content)) return []
  return content.flatMap((part) =>
    part.type === "image" ? base64Media(part.source) : [],
  )
}

function partOf(
  block: Schema.Schema.Type<typeof BlockSchema>,
): ReadonlyArray<ConversationPart> {
  switch (block.type) {
    case "text":
      return [{ kind: "text", text: block.text ?? "" }]
    case "tool_use":
      return [{ kind: "tool_call", id: block.id ?? "", name: block.name ?? "" }]
    case "tool_result":
      return [
        {
          kind: "tool_result",
          id: block.tool_use_id ?? "",
          text: resultText(block.content),
          images: resultImages(block.content),
        },
      ]
    case "image":
    case "document":
      return base64Media(block.source).map((media) => ({
        kind: block.type === "image" ? "image" : "file",
        ...media,
      }))
    default:
      return []
  }
}

function systemText(request: MessagesRequest) {
  const system = request.system
  const own =
    system === undefined
      ? []
      : Predicate.isString(system)
        ? [system]
        : system.map((block) => block.text)
  const inline = request.messages.flatMap((message) =>
    message.role !== "system"
      ? []
      : Predicate.isString(message.content)
        ? [message.content]
        : message.content.flatMap((block) =>
            block.type === "text" ? [block.text ?? ""] : [],
          ),
  )
  return [...own, ...inline].join("\n")
}

export function messagesConversation(request: MessagesRequest): Conversation {
  return {
    system: systemText(request),
    messages: request.messages.flatMap((message) =>
      message.role === "system"
        ? []
        : [
            {
              role: message.role,
              parts: Predicate.isString(message.content)
                ? [{ kind: "text", text: message.content }]
                : message.content.flatMap(partOf),
            },
          ],
    ),
    tools: (request.tools ?? []).map((tool) => ({
      name: tool.name,
      schema: tool.input_schema ?? {},
      freeform: false,
      deferred: tool.defer_loading === true,
      ...(tool.description === undefined
        ? {}
        : { description: tool.description }),
    })),
  }
}

function cacheWritten(stated: StatedUsage | undefined) {
  return (
    stated?.cacheWrite ??
    (stated?.cacheWriteHour ?? 0) + (stated?.cacheWriteFiveMinutes ?? 0)
  )
}

function usage(
  inputTokens: number,
  outputTokens: number,
  stated: StatedUsage | undefined,
): Usage {
  return {
    cache_creation:
      stated?.cacheWriteHour === undefined &&
      stated?.cacheWriteFiveMinutes === undefined
        ? null
        : {
            ephemeral_1h_input_tokens: stated.cacheWriteHour ?? 0,
            ephemeral_5m_input_tokens: stated.cacheWriteFiveMinutes ?? 0,
          },
    cache_creation_input_tokens: cacheWritten(stated),
    cache_read_input_tokens: stated?.cacheRead ?? 0,
    inference_geo: null,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    server_tool_use: null,
    service_tier: "standard",
  }
}

function contentBlock(step: ScriptedStep): ContentBlock {
  return step.kind === "text"
    ? { type: "text", text: step.text, citations: null }
    : {
        type: "tool_use",
        id: step.id,
        name: step.name,
        input: step.input,
        caller: { type: "direct" },
      }
}

type MessagesReply = {
  readonly message: Message
  readonly events: ReadonlyArray<RawMessageStreamEvent>
}

export function messagesReply(input: {
  readonly request: MessagesRequest
  readonly steps: ReadonlyArray<ScriptedStep>
  readonly id: (prefix: string) => string
  readonly usage?: StatedUsage | undefined
}): MessagesReply {
  const content = input.steps.map(contentBlock)
  const inputTokens =
    input.usage?.input ?? estimateTokens(JSON.stringify(input.request.messages))
  const outputTokens =
    input.usage?.output ?? estimateTokens(JSON.stringify(content))
  const stopReason = content.some((block) => block.type === "tool_use")
    ? "tool_use"
    : "end_turn"
  const message: Message = {
    id: input.id("msg_scripted_"),
    type: "message",
    role: "assistant",
    model: input.request.model,
    container: null,
    content,
    stop_details: null,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: usage(inputTokens, outputTokens, input.usage),
  }
  const deltaUsage: MessageDeltaUsage = {
    cache_creation_input_tokens: cacheWritten(input.usage),
    cache_read_input_tokens: input.usage?.cacheRead ?? 0,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    server_tool_use: null,
  }
  const blockEvents = content.flatMap(
    (block, index): ReadonlyArray<RawMessageStreamEvent> =>
      block.type === "tool_use"
        ? [
            {
              type: "content_block_start",
              index,
              content_block: { ...block, input: {} },
            },
            {
              type: "content_block_delta",
              index,
              delta: {
                type: "input_json_delta",
                partial_json: JSON.stringify(block.input),
              },
            },
            { type: "content_block_stop", index },
          ]
        : block.type === "text"
          ? [
              {
                type: "content_block_start",
                index,
                content_block: { type: "text", text: "", citations: null },
              },
              {
                type: "content_block_delta",
                index,
                delta: { type: "text_delta", text: block.text },
              },
              { type: "content_block_stop", index },
            ]
          : [],
  )
  return {
    message,
    events: [
      {
        type: "message_start",
        message: {
          ...message,
          content: [],
          stop_reason: null,
          usage: usage(inputTokens, 1, input.usage),
        },
      },
      ...blockEvents,
      {
        type: "message_delta",
        delta: {
          container: null,
          stop_details: null,
          stop_reason: stopReason,
          stop_sequence: null,
        },
        usage: deltaUsage,
      },
      { type: "message_stop" },
    ],
  }
}

export function messagesTokenCount(
  request: MessagesRequest,
): MessageTokensCount {
  return { input_tokens: estimateTokens(JSON.stringify(request.messages)) }
}

export function messagesRateLimited(requestId: string): ErrorResponse {
  return {
    type: "error",
    request_id: requestId,
    error: {
      type: "rate_limit_error",
      message: "The scripted model answered 429 as scripted.",
    },
  }
}

export function messagesUsageLimited(requestId: string): ErrorResponse {
  return {
    type: "error",
    request_id: requestId,
    error: {
      type: "rate_limit_error",
      message: "The scripted plan's usage limit was reached as scripted.",
    },
  }
}

const MESSAGES_OVERLOADED = {
  type: "overloaded_error",
  message: "Overloaded",
} as const

export function messagesOverloaded(requestId: string): ErrorResponse {
  return { type: "error", request_id: requestId, error: MESSAGES_OVERLOADED }
}

export function messagesFailedInStream(input: {
  readonly request: MessagesRequest
  readonly id: (prefix: string) => string
  readonly usage?: StatedUsage | undefined
}) {
  const failed = { type: "error", error: MESSAGES_OVERLOADED }
  return input.usage === undefined
    ? [failed]
    : [...messagesReply({ ...input, steps: [] }).events.slice(0, 1), failed]
}

export function messagesContextTooLong(requestId: string): ErrorResponse {
  return {
    type: "error",
    request_id: requestId,
    error: {
      type: "invalid_request_error",
      message: "prompt is too long: 200001 tokens > 200000 maximum",
    },
  }
}

export function messagesRequestTooLarge(requestId: string): ErrorResponse {
  return {
    type: "error",
    request_id: requestId,
    error: {
      type: "invalid_request_error",
      message: "Request exceeds the maximum allowed number of bytes.",
    },
  }
}

export function messagesInvalid(
  requestId: string,
  message: string,
): ErrorResponse {
  return {
    type: "error",
    request_id: requestId,
    error: { type: "invalid_request_error", message },
  }
}
