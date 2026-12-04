import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionMessageFunctionToolCall,
} from "openai/resources/chat/completions"
import { Predicate, Schema } from "effect"
import {
  type Conversation,
  type ConversationImage,
  type ConversationMessage,
  type ConversationPart,
  dataUrlImage,
  estimateTokens,
  type ScriptedStep,
  type StatedUsage,
} from "#scripted-model/script"

const ContentSchema = Schema.NullOr(
  Schema.Union([
    Schema.String,
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        text: Schema.optional(Schema.String),
        image_url: Schema.optional(Schema.Struct({ url: Schema.String })),
      }),
    ),
  ]),
)

const ChatMessageSchema = Schema.Struct({
  role: Schema.String,
  content: Schema.optional(ContentSchema),
  tool_call_id: Schema.optional(Schema.String),
  tool_calls: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        function: Schema.Struct({ name: Schema.String }),
      }),
    ),
  ),
})

export const ChatCompletionsRequestSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  stream: Schema.optional(Schema.Boolean),
  max_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
  max_completion_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
  messages: Schema.Array(ChatMessageSchema),
  tools: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        function: Schema.optional(
          Schema.Struct({
            name: Schema.String,
            parameters: Schema.optional(Schema.Json),
          }),
        ),
      }),
    ),
  ),
})
type ChatCompletionsRequest = Schema.Schema.Type<
  typeof ChatCompletionsRequestSchema
>

function textOf(content: Schema.Schema.Type<typeof ContentSchema> | undefined) {
  if (content === undefined || content === null) return ""
  if (Predicate.isString(content)) return content
  return content
    .flatMap((part) => (part.text === undefined ? [] : [part.text]))
    .join("\n")
}

function imagesOf(
  content: Schema.Schema.Type<typeof ContentSchema> | undefined,
): ReadonlyArray<ConversationImage> {
  if (content === undefined || content === null) return []
  if (Predicate.isString(content)) return []
  return content.flatMap((part) => {
    if (part.type !== "image_url" || part.image_url === undefined) return []
    const image = dataUrlImage(part.image_url.url)
    return image === undefined ? [] : [image]
  })
}

function messageOf(
  message: Schema.Schema.Type<typeof ChatMessageSchema>,
): ConversationMessage | undefined {
  if (message.role === "tool")
    return {
      role: "user",
      parts: [
        {
          kind: "tool_result",
          id: message.tool_call_id ?? "",
          text: textOf(message.content),
          images: imagesOf(message.content),
        },
      ],
    }
  if (message.role !== "user" && message.role !== "assistant") return undefined
  const text = textOf(message.content)
  const parts: Array<ConversationPart> = [
    ...(text === "" ? [] : [{ kind: "text" as const, text }]),
    ...imagesOf(message.content).map((image) => ({
      kind: "image" as const,
      ...image,
    })),
    ...(message.tool_calls ?? []).map((call) => ({
      kind: "tool_call" as const,
      id: call.id,
      name: call.function.name,
    })),
  ]
  return { role: message.role, parts }
}

export function chatCompletionsConversation(
  request: ChatCompletionsRequest,
): Conversation {
  const messages: Array<{
    role: ConversationMessage["role"]
    parts: Array<ConversationPart>
  }> = []
  for (const message of request.messages) {
    const converted = messageOf(message)
    if (converted === undefined) continue
    const last = messages.at(-1)
    if (last?.role === converted.role) last.parts.push(...converted.parts)
    else messages.push({ role: converted.role, parts: [...converted.parts] })
  }
  return {
    system: request.messages
      .flatMap((message) =>
        message.role === "system" || message.role === "developer"
          ? [textOf(message.content)]
          : [],
      )
      .join("\n"),
    messages,
    tools: (request.tools ?? []).map((tool) => ({
      name: tool.function?.name ?? tool.type,
      schema: tool.function?.parameters ?? {},
      freeform: false,
      deferred: false,
    })),
  }
}

type ChatCompletionsReply = {
  readonly completion: ChatCompletion
  readonly chunks: ReadonlyArray<ChatCompletionChunk>
}

export function chatCompletionsReply(input: {
  readonly request: ChatCompletionsRequest
  readonly steps: ReadonlyArray<ScriptedStep>
  readonly id: (prefix: string) => string
  readonly usage?: StatedUsage | undefined
}): ChatCompletionsReply {
  const id = input.id("chatcmpl_scripted_")
  const created = Math.floor(Date.now() / 1000)
  const model = input.request.model ?? "scripted"
  const text = input.steps
    .flatMap((step) => (step.kind === "text" ? [step.text] : []))
    .join("\n")
  const toolCalls: Array<ChatCompletionMessageFunctionToolCall> =
    input.steps.flatMap((step) =>
      step.kind === "tool_call"
        ? [
            {
              id: step.id,
              type: "function" as const,
              function: {
                name: step.name,
                arguments: Predicate.isString(step.input)
                  ? step.input
                  : JSON.stringify(step.input),
              },
            },
          ]
        : [],
    )
  const cachedTokens = input.usage?.cacheRead ?? 0
  const promptTokens =
    input.usage === undefined
      ? estimateTokens(JSON.stringify(input.request.messages))
      : input.usage.input + cachedTokens + (input.usage.cacheWrite ?? 0)
  const completionTokens =
    input.usage?.output ?? estimateTokens(text + JSON.stringify(toolCalls))
  const usage = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
    ...(input.usage === undefined
      ? {}
      : { prompt_tokens_details: { cached_tokens: cachedTokens } }),
  }
  const finishReason = toolCalls.length > 0 ? "tool_calls" : "stop"
  const completion: ChatCompletion = {
    id,
    object: "chat.completion",
    created,
    model,
    choices: [
      {
        index: 0,
        finish_reason: finishReason,
        logprobs: null,
        message: {
          role: "assistant",
          content: text === "" ? null : text,
          refusal: null,
          ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
        },
      },
    ],
    usage,
  }
  const chunk = (
    delta: ChatCompletionChunk.Choice.Delta,
    finish: ChatCompletionChunk.Choice["finish_reason"],
  ): ChatCompletionChunk => ({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finish, logprobs: null }],
  })
  return {
    completion,
    chunks: [
      chunk({ role: "assistant", content: text === "" ? null : text }, null),
      ...toolCalls.map((call, index) =>
        chunk(
          {
            tool_calls: [
              {
                index,
                id: call.id,
                type: "function",
                function: call.function,
              },
            ],
          },
          null,
        ),
      ),
      { ...chunk({}, finishReason), usage },
    ],
  }
}
