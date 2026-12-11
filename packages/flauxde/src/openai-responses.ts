import type {
  Response,
  ResponseCustomToolCall,
  ResponseFunctionToolCall,
  ResponseOutputItem,
  ResponseOutputMessage,
  ResponseStreamEvent,
  ResponseUsage,
} from "openai/resources/responses/responses"
import { Predicate, Schema } from "effect"
import {
  type Conversation,
  type ConversationMedia,
  type ConversationMessage,
  type ConversationPart,
  dataUrlMedia,
  estimateTokens,
  type OfferedTool,
  type ScriptedStep,
  type StatedUsage,
} from "#flauxde/script"

const NAMESPACE_SEPARATOR = "/"

const TextPartsSchema = Schema.Union([
  Schema.String,
  Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optional(Schema.String),
      image_url: Schema.optional(Schema.String),
      audio_url: Schema.optional(Schema.String),
      encrypted_content: Schema.optional(Schema.String),
    }),
  ),
])

const NEW_TASK_HEADER = "Message Type: NEW_TASK\n"

const FunctionToolSchema = Schema.Struct({
  type: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  parameters: Schema.optional(Schema.NullOr(Schema.Json)),
  defer_loading: Schema.optional(Schema.Boolean),
})

const RequestToolSchema = Schema.Struct({
  type: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  parameters: Schema.optional(Schema.NullOr(Schema.Json)),
  defer_loading: Schema.optional(Schema.Boolean),
  tools: Schema.optional(Schema.Array(FunctionToolSchema)),
})

const InputItemSchema = Schema.Struct({
  type: Schema.optional(Schema.String),
  role: Schema.optional(Schema.String),
  content: Schema.optional(TextPartsSchema),
  call_id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  namespace: Schema.optional(Schema.String),
  output: Schema.optional(TextPartsSchema),
  tools: Schema.optional(Schema.Array(RequestToolSchema)),
})

export const ResponsesRequestSchema = Schema.Struct({
  model: Schema.String,
  stream: Schema.optional(Schema.Boolean),
  max_output_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
  instructions: Schema.optional(Schema.NullOr(Schema.String)),
  input: Schema.Union([Schema.String, Schema.Array(InputItemSchema)]),
  tools: Schema.optional(Schema.Array(RequestToolSchema)),
})
type ResponsesRequest = Schema.Schema.Type<typeof ResponsesRequestSchema>

function textOf(parts: Schema.Schema.Type<typeof TextPartsSchema> | undefined) {
  if (parts === undefined) return ""
  if (Predicate.isString(parts)) return parts
  return parts
    .flatMap((part) => (part.text === undefined ? [] : [part.text]))
    .join("\n")
}

function imagesOf(
  parts: Schema.Schema.Type<typeof TextPartsSchema> | undefined,
): ReadonlyArray<ConversationMedia> {
  if (parts === undefined || Predicate.isString(parts)) return []
  return parts.flatMap((part) => {
    if (part.type !== "input_image") return []
    const image = dataUrlMedia(part.image_url ?? "")
    return image === undefined ? [] : [image]
  })
}

function qualifiedName(name: string, namespace: string | undefined) {
  return namespace === undefined
    ? name
    : `${namespace}${NAMESPACE_SEPARATOR}${name}`
}

type ConversationItem = {
  readonly role: ConversationMessage["role"]
  readonly part: ConversationPart
}

function itemPart(
  item: Schema.Schema.Type<typeof InputItemSchema>,
): ConversationItem | undefined {
  switch (item.type ?? "message") {
    case "message":
      return item.role === "user" || item.role === "assistant"
        ? {
            role: item.role,
            part: { kind: "text", text: textOf(item.content) },
          }
        : undefined
    case "function_call":
    case "custom_tool_call":
    case "local_shell_call":
      return {
        role: "assistant",
        part: {
          kind: "tool_call",
          id: item.call_id ?? "",
          name: qualifiedName(item.name ?? "", item.namespace),
        },
      }
    case "agent_message": {
      const parts = Predicate.isString(item.content) ? [] : (item.content ?? [])
      const text = parts
        .flatMap((part) => [part.text ?? "", part.encrypted_content ?? ""])
        .join("")
      return text.startsWith(NEW_TASK_HEADER)
        ? { role: "user", part: { kind: "text", text } }
        : undefined
    }
    case "function_call_output":
    case "custom_tool_call_output":
    case "local_shell_call_output":
      return {
        role: "user",
        part: {
          kind: "tool_result",
          id: item.call_id ?? "",
          text: textOf(item.output),
          images: imagesOf(item.output),
        },
      }
    default:
      return undefined
  }
}

function requestTools(request: ResponsesRequest) {
  const additional = Predicate.isString(request.input)
    ? []
    : request.input.flatMap((item) =>
        item.type === "additional_tools" ? (item.tools ?? []) : [],
      )
  return [...(request.tools ?? []), ...additional]
}

function hostedTools(request: ResponsesRequest): ReadonlyArray<string> {
  return requestTools(request).flatMap((tool) =>
    tool.name === undefined && tool.type !== "namespace" ? [tool.type] : [],
  )
}

function offeredTools(request: ResponsesRequest): ReadonlyArray<OfferedTool> {
  return requestTools(request).flatMap((tool): ReadonlyArray<OfferedTool> => {
    if (tool.type === "namespace")
      return (tool.tools ?? []).flatMap((inner) =>
        inner.name === undefined
          ? []
          : [
              {
                name: qualifiedName(inner.name, tool.name),
                schema: inner.parameters ?? {},
                freeform: inner.type === "custom",
                deferred: inner.defer_loading === true,
                description: inner.description ?? "",
              },
            ],
      )
    return tool.name === undefined
      ? []
      : [
          {
            name: tool.name,
            schema: tool.parameters ?? {},
            freeform: tool.type === "custom",
            deferred: tool.defer_loading === true,
            description: tool.description ?? "",
          },
        ]
  })
}

export function responsesConversation(request: ResponsesRequest): Conversation {
  const items: ReadonlyArray<ConversationItem> = Predicate.isString(
    request.input,
  )
    ? [{ role: "user", part: { kind: "text", text: request.input } }]
    : request.input.flatMap((item) => {
        const part = itemPart(item)
        if (part === undefined) return []
        if (
          (item.type ?? "message") !== "message" ||
          Predicate.isString(item.content)
        )
          return [part]
        const media = (item.content ?? []).flatMap(
          (content): ConversationItem[] => {
            const url =
              content.type === "input_image"
                ? content.image_url
                : content.type === "input_audio"
                  ? content.audio_url
                  : undefined
            if (!url) return []
            const file = dataUrlMedia(url)
            if (!file) return []
            return [
              {
                role: part.role,
                part: {
                  kind: content.type === "input_image" ? "image" : "file",
                  ...file,
                },
              },
            ]
          },
        )
        return [part, ...media]
      })
  const messages: Array<{
    role: ConversationMessage["role"]
    parts: Array<ConversationPart>
  }> = []
  for (const item of items) {
    const last = messages.at(-1)
    if (last?.role === item.role) last.parts.push(item.part)
    else messages.push({ role: item.role, parts: [item.part] })
  }
  const inline = Predicate.isString(request.input)
    ? []
    : request.input.flatMap((item) =>
        (item.type ?? "message") === "message" &&
        (item.role === "system" || item.role === "developer")
          ? [textOf(item.content)]
          : [],
      )
  return {
    system: [
      ...(request.instructions === undefined || request.instructions === null
        ? []
        : [request.instructions]),
      ...inline,
    ].join("\n"),
    messages,
    tools: offeredTools(request),
    hostedTools: hostedTools(request),
  }
}

function outputItem(
  step: ScriptedStep,
  id: (prefix: string) => string,
  phase: "commentary" | "final_answer",
): ResponseOutputItem {
  if (step.kind === "text") {
    const message: ResponseOutputMessage = {
      id: id("msg_scripted_"),
      type: "message",
      role: "assistant",
      status: "completed",
      phase,
      content: [{ type: "output_text", text: step.text, annotations: [] }],
    }
    return message
  }
  const separator = step.name.lastIndexOf(NAMESPACE_SEPARATOR)
  const name = separator === -1 ? step.name : step.name.slice(separator + 1)
  const namespace =
    separator === -1 ? {} : { namespace: step.name.slice(0, separator) }
  if (step.freeform) {
    const custom: ResponseCustomToolCall = {
      id: id("ctc_scripted_"),
      type: "custom_tool_call",
      call_id: step.id,
      name,
      ...namespace,
      input: Predicate.isString(step.input)
        ? step.input
        : JSON.stringify(step.input),
    }
    return custom
  }
  const call: ResponseFunctionToolCall = {
    id: id("fc_scripted_"),
    type: "function_call",
    status: "completed",
    call_id: step.id,
    name,
    ...namespace,
    arguments: JSON.stringify(step.input),
  }
  return call
}

function itemEvents(
  item: ResponseOutputItem,
  outputIndex: number,
): ReadonlyArray<ResponseStreamEvent> {
  const done: ResponseStreamEvent = {
    type: "response.output_item.done",
    item,
    output_index: outputIndex,
    sequence_number: 0,
  }
  if (item.type === "message") {
    const part = item.content[0]
    const text = part?.type === "output_text" ? part.text : ""
    const itemId = item.id
    return [
      {
        type: "response.output_item.added",
        item: { ...item, status: "in_progress", content: [] },
        output_index: outputIndex,
        sequence_number: 0,
      },
      {
        type: "response.content_part.added",
        item_id: itemId,
        output_index: outputIndex,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
        sequence_number: 0,
      },
      {
        type: "response.output_text.delta",
        item_id: itemId,
        output_index: outputIndex,
        content_index: 0,
        delta: text,
        logprobs: [],
        sequence_number: 0,
      },
      {
        type: "response.output_text.done",
        item_id: itemId,
        output_index: outputIndex,
        content_index: 0,
        text,
        logprobs: [],
        sequence_number: 0,
      },
      {
        type: "response.content_part.done",
        item_id: itemId,
        output_index: outputIndex,
        content_index: 0,
        part: { type: "output_text", text, annotations: [] },
        sequence_number: 0,
      },
      done,
    ]
  }
  if (item.type === "function_call")
    return [
      {
        type: "response.output_item.added",
        item: { ...item, status: "in_progress", arguments: "" },
        output_index: outputIndex,
        sequence_number: 0,
      },
      {
        type: "response.function_call_arguments.delta",
        item_id: item.id ?? item.call_id,
        output_index: outputIndex,
        delta: item.arguments,
        sequence_number: 0,
      },
      {
        type: "response.function_call_arguments.done",
        item_id: item.id ?? item.call_id,
        output_index: outputIndex,
        arguments: item.arguments,
        sequence_number: 0,
      },
      done,
    ]
  if (item.type === "custom_tool_call")
    return [
      {
        type: "response.output_item.added",
        item: { ...item, input: "" },
        output_index: outputIndex,
        sequence_number: 0,
      },
      {
        type: "response.custom_tool_call_input.delta",
        item_id: item.id ?? item.call_id,
        output_index: outputIndex,
        delta: item.input,
        sequence_number: 0,
      },
      {
        type: "response.custom_tool_call_input.done",
        item_id: item.id ?? item.call_id,
        output_index: outputIndex,
        input: item.input,
        sequence_number: 0,
      },
      done,
    ]
  return [done]
}

function response(input: {
  readonly id: string
  readonly request: ResponsesRequest
  readonly status: Response["status"]
  readonly output: Array<ResponseOutputItem>
  readonly usage: ResponseUsage | undefined
}): Response {
  return {
    id: input.id,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model: input.request.model,
    status: input.status,
    output: input.output,
    output_text: input.output
      .flatMap((item) =>
        item.type === "message"
          ? item.content.flatMap((part) =>
              part.type === "output_text" ? [part.text] : [],
            )
          : [],
      )
      .join(""),
    error: null,
    incomplete_details: null,
    instructions: input.request.instructions ?? null,
    metadata: null,
    parallel_tool_calls: false,
    temperature: null,
    tool_choice: "auto",
    tools: [],
    top_p: null,
    ...(input.usage === undefined ? {} : { usage: input.usage }),
  }
}

type ResponsesReply = {
  readonly response: Response
  readonly events: ReadonlyArray<ResponseStreamEvent>
}

export function responsesReply(input: {
  readonly request: ResponsesRequest
  readonly steps: ReadonlyArray<ScriptedStep>
  readonly id: (prefix: string) => string
  readonly usage?: StatedUsage | undefined
}): ResponsesReply {
  const responseId = input.id("resp_scripted_")
  const phase = input.steps.some((step) => step.kind === "tool_call")
    ? "commentary"
    : "final_answer"
  const output = input.steps.map((step) => outputItem(step, input.id, phase))
  const cachedTokens = input.usage?.cacheRead ?? 0
  const cacheWriteTokens = input.usage?.cacheWrite ?? 0
  const inputTokens =
    input.usage === undefined
      ? estimateTokens(JSON.stringify(input.request.input))
      : input.usage.input + cachedTokens + cacheWriteTokens
  const outputTokens =
    input.usage?.output ?? estimateTokens(JSON.stringify(output))
  const usage: ResponseUsage = {
    input_tokens: inputTokens,
    input_tokens_details: {
      cached_tokens: cachedTokens,
      cache_write_tokens: cacheWriteTokens,
    },
    output_tokens: outputTokens,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: inputTokens + outputTokens,
  }
  const started = response({
    id: responseId,
    request: input.request,
    status: "in_progress",
    output: [],
    usage: undefined,
  })
  const completed = response({
    id: responseId,
    request: input.request,
    status: "completed",
    output,
    usage,
  })
  const events: ReadonlyArray<ResponseStreamEvent> = [
    { type: "response.created", response: started, sequence_number: 0 },
    { type: "response.in_progress", response: started, sequence_number: 0 },
    ...output.flatMap(itemEvents),
    { type: "response.completed", response: completed, sequence_number: 0 },
  ]
  return {
    response: completed,
    events: events.map((event, sequence_number) => ({
      ...event,
      sequence_number,
    })),
  }
}

export type ResponsesError = {
  readonly error: {
    readonly message: string
    readonly type: string
    readonly param: string | null
    readonly code: string | null
    readonly resets_at?: number
  }
}

export function responsesUsageLimited(resetsAt: number): ResponsesError {
  return {
    error: {
      message: "The scripted plan's usage limit was reached as scripted.",
      type: "usage_limit_reached",
      param: null,
      code: "usage_limit_reached",
      resets_at: resetsAt,
    },
  }
}

export function responsesRateLimited(): ResponsesError {
  return {
    error: {
      message: "The scripted model answered 429 as scripted.",
      type: "requests",
      param: null,
      code: "rate_limit_exceeded",
    },
  }
}

const RESPONSES_CONTEXT_TOO_LONG =
  "Your input exceeds the context window of this model. Please adjust your input and try again."

export function responsesContextTooLong(): ResponsesError {
  return {
    error: {
      message: RESPONSES_CONTEXT_TOO_LONG,
      type: "invalid_request_error",
      param: "input",
      code: "context_length_exceeded",
    },
  }
}

const SERVER_ERROR =
  "The server had an error while processing your request. Sorry about that!"

export function responsesServerError(): ResponsesError {
  return {
    error: {
      message: SERVER_ERROR,
      type: "server_error",
      param: null,
      code: "server_error",
    },
  }
}

export function responsesFailedInStream(input: {
  readonly request: ResponsesRequest
  readonly id: (prefix: string) => string
  readonly failure: "context_too_long" | "in_stream"
  readonly usage?: StatedUsage | undefined
}) {
  const started = response({
    id: input.id("resp_scripted_"),
    request: input.request,
    status: "in_progress",
    output: [],
    usage: undefined,
  })
  const cached = input.usage?.cacheRead ?? 0
  const written = input.usage?.cacheWrite ?? 0
  const inputTokens = (input.usage?.input ?? 0) + cached + written
  return [
    { type: "response.created", response: started, sequence_number: 0 },
    {
      type: "response.failed",
      response: {
        ...started,
        status: "failed",
        error:
          input.failure === "context_too_long"
            ? {
                code: "context_length_exceeded",
                message: RESPONSES_CONTEXT_TOO_LONG,
              }
            : { code: "server_error", message: SERVER_ERROR },
        ...(input.usage === undefined
          ? {}
          : {
              usage: {
                input_tokens: inputTokens,
                input_tokens_details: {
                  cached_tokens: cached,
                  cache_write_tokens: written,
                },
                output_tokens: input.usage.output,
                output_tokens_details: { reasoning_tokens: 0 },
                total_tokens: inputTokens + input.usage.output,
              },
            }),
      },
      sequence_number: 1,
    },
  ]
}

export function chatCompletionsContextTooLong(): ResponsesError {
  return {
    error: {
      message:
        "This model's maximum context length is 128000 tokens. However, your messages resulted in 128001 tokens. Please reduce the length of the messages.",
      type: "invalid_request_error",
      param: "messages",
      code: "context_length_exceeded",
    },
  }
}

export function responsesInvalid(message: string): ResponsesError {
  return {
    error: { message, type: "invalid_request_error", param: null, code: null },
  }
}
