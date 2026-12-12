import { BunHttpServer } from "@effect/platform-bun"
import { zstdDecompressSync } from "node:zlib"
import {
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Latch,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect"
import * as Socket from "effect/socket/Socket"
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import type { Message } from "@anthropic-ai/sdk/resources/messages"
import type { ErrorResponse } from "@anthropic-ai/sdk/resources/shared"
import type {
  ChatCompletion,
  ChatCompletionChunk,
} from "openai/resources/chat/completions"
import type { Response } from "openai/resources/responses/responses"
import {
  messagesConversation,
  messagesContextTooLong,
  messagesRequestTooLarge,
  messagesFailedInStream,
  messagesInvalid,
  messagesOverloaded,
  messagesRateLimited,
  messagesReply,
  messagesUsageLimited,
  MessagesRequestSchema,
  messagesTokenCount,
} from "#flauxde/anthropic-messages"
import {
  chatCompletionsConversation,
  chatCompletionsReply,
  ChatCompletionsRequestSchema,
} from "#flauxde/openai-chat-completions"
import {
  responsesConversation,
  chatCompletionsContextTooLong,
  responsesContextTooLong,
  responsesFailedInStream,
  responsesInvalid,
  responsesServerError,
  responsesRateLimited,
  responsesReply,
  responsesUsageLimited,
  type ResponsesError,
  ResponsesRequestSchema,
} from "#flauxde/openai-responses"
import {
  makeScriptedSignIn,
  type ScriptedSignIn,
} from "#flauxde/chatgpt-sign-in"
import {
  CacheControlSchema,
  type CachePrompt,
  type CacheReuse,
  makeCacheReuse,
  providerCachePrompt,
} from "#flauxde/cache-reuse"
import {
  type Conversation,
  estimateTokens,
  makeRateLimitLedger,
  planReply,
  unmadeToolCalls,
  type ProviderFailure,
  type ReplyStep,
  type ScriptAction,
  ScriptActionSchema,
  type ScriptedStep,
  ScriptRulesSchema,
  type StatedUsage,
  matchesConversation,
} from "#flauxde/script"

import {
  answerAudioTranscription,
  answerRealtimeTranscription,
} from "#flauxde/transcription"
import { answerChatGptApps, CHATGPT_APPS_MCP_PATH } from "#flauxde/chatgpt-apps"
import {
  answerChatGptImages,
  CHATGPT_IMAGE_EDITS_PATH,
  CHATGPT_IMAGES_PATH,
  OPENAI_IMAGE_EDITS_PATH,
  OPENAI_IMAGES_PATH,
} from "#flauxde/chatgpt-images"

export type { ScriptAction, StatedUsage } from "#flauxde/script"
export { CacheControlSchema, CacheReuseSchema } from "#flauxde/cache-reuse"
export type { CachePrompt, CacheReuse } from "#flauxde/cache-reuse"
export {
  SCRIPTED_SIGN_IN_ACCESS_SECONDS,
  ScriptedSignInRefreshSchema,
  ScriptedSignInRefusalSchema,
} from "#flauxde/chatgpt-sign-in"
export type {
  ScriptedSignInRefresh,
  ScriptedSignInRefusal,
} from "#flauxde/chatgpt-sign-in"
export {
  parseScript,
  unansweredToolCalls,
  ScriptActionSchema,
} from "#flauxde/script"
export {
  ConversationMatchSchema,
  conversationImages,
  matchesConversation,
  ScriptRulesSchema,
  textOccurrences,
} from "#flauxde/script"
import * as NetAddress from "effect/net/NetAddress"
import { runSocketString } from "#flauxde/socket-frames"
import { controlRoutes } from "#flauxde/control-api"

const PROVIDER_REQUEST_MAX_BYTES = 33_554_432
const ARRIVALS_KEPT = 10_000

export type ScriptedModelApi = string
export type { Conversation, ScriptedStep } from "#flauxde/script"

export type ScriptedModelPlan = {
  readonly steps: ReadonlyArray<ScriptedStep>
  readonly failure: string | null
  readonly providerFailure: ProviderFailure | null
  readonly rateLimited: boolean
  readonly resetsAt?: number
  readonly usage: StatedUsage | null
  readonly model: string | null
}
export type ScriptedModelAdapterControl = {
  readonly plan: (
    request: HttpServerRequest.HttpServerRequest,
    input: {
      readonly api: string
      readonly conversation: Conversation
      readonly model?: string
      readonly stream: boolean
      readonly maxOutputTokens: number | null
      readonly callPrefix: string
      readonly cachePrompt?: CachePrompt
    },
  ) => Effect.Effect<ScriptedModelPlan, ScriptedModelServerError>
}
export type ScriptedModelAdapter = {
  readonly supports: (path: string) => boolean
  readonly handle: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, Error>
}
export type ScriptedModelAdapterFactory = {
  readonly id: string
  readonly open: (
    control: ScriptedModelAdapterControl,
  ) => Effect.Effect<ScriptedModelAdapter, Error, Scope.Scope>
}

export type ScriptedModelRequest = {
  readonly api: ScriptedModelApi
  readonly method: string
  readonly path: string
  readonly requestId: string
  readonly receivedAt: number
  readonly tags: RequestTags
  readonly remotePort: number | null
  readonly apiKey: string | null
  readonly authorization: string | null
  readonly model: string | undefined
  readonly stream: boolean
  readonly maxOutputTokens: number | null
  readonly toolNames: ReadonlyArray<string>
  readonly deferredToolNames: ReadonlyArray<string>
  readonly conversation: Conversation
  readonly status: number
  readonly reply: ReadonlyArray<ScriptedStep>
  readonly matchedRuleId?: string
  readonly cache?: CacheReuse
  readonly usage?: StatedUsage | null
}

export type ScriptedModelArrival = Pick<
  ScriptedModelRequest,
  | "api"
  | "method"
  | "path"
  | "requestId"
  | "receivedAt"
  | "tags"
  | "model"
  | "stream"
> & { readonly status: number | null }

export const ScriptedOpenStreamSchema = Schema.Struct({
  requestId: Schema.String,
  api: Schema.String,
  totalEvents: Schema.Int,
  sentEvents: Schema.Int,
  remainingEvents: Schema.Int,
  closed: Schema.Boolean,
})

export type ScriptedOpenStream = typeof ScriptedOpenStreamSchema.Type

type UnansweredRequest = Pick<
  ScriptedModelRequest,
  "api" | "stream" | "receivedAt" | "tags" | "conversation"
>

export type ScriptedModelServer = {
  readonly baseUrl: string
} & ScriptedModelControls

export type ScriptedModelControls = {
  readonly requests: Effect.Effect<ReadonlyArray<ScriptedModelRequest>>
  readonly arrivals: Effect.Effect<ReadonlyArray<ScriptedModelArrival>>
  readonly arrivalsForgotten: Effect.Effect<number>
  readonly held: Effect.Effect<ReadonlyArray<Conversation>>
  readonly release: Effect.Effect<void>
  readonly script: (actions: ReadonlyArray<ScriptAction>) => Effect.Effect<void>
  readonly rules: (
    rules: typeof ScriptRulesSchema.Type,
  ) => Effect.Effect<void, ScriptedModelServerError>
  readonly pending: Effect.Effect<
    ReadonlyArray<{
      readonly requestId: string
      readonly receivedAt: number
      readonly tags: RequestTags
      readonly conversation: Conversation
    }>
  >
  readonly unanswered: Effect.Effect<
    ReadonlyArray<{
      readonly requestId: string
      readonly receivedAt: number
      readonly tags: RequestTags
      readonly conversation: Conversation
      readonly held: boolean
    }>
  >
  readonly hold: (enabled: boolean, silent?: boolean) => Effect.Effect<void>
  readonly holdModelLists: (enabled: boolean) => Effect.Effect<void>
  readonly signIn: Pick<
    ScriptedSignIn,
    | "refreshes"
    | "refusals"
    | "hold"
    | "waiting"
    | "honour"
    | "refuseAccess"
    | "signInAs"
  >
  readonly cache: (
    config: typeof CacheControlSchema.Type,
  ) => Effect.Effect<void, ScriptedModelServerError>
  readonly respond: (input: {
    readonly requestId: string
    readonly actions?: ReadonlyArray<ScriptAction>
  }) => Effect.Effect<void, ScriptedModelServerError | ScriptedResponseRefused>
  readonly streams: Effect.Effect<ReadonlyArray<ScriptedOpenStream>>
  readonly streamOpen: (input: {
    readonly requestId: string
    readonly actions?: ReadonlyArray<ScriptAction>
    readonly emit?: number
  }) => Effect.Effect<
    ScriptedOpenStream,
    ScriptedModelServerError | ScriptedResponseRefused
  >
  readonly streamNext: (input: {
    readonly requestId: string
    readonly count?: number
  }) => Effect.Effect<ScriptedOpenStream, ScriptedModelServerError>
  readonly streamFinish: (input: {
    readonly requestId: string
  }) => Effect.Effect<ScriptedOpenStream, ScriptedModelServerError>
  readonly streamCut: (input: {
    readonly requestId: string
    readonly error?: boolean
  }) => Effect.Effect<ScriptedOpenStream, ScriptedModelServerError>
}

export class ScriptedModelServerError extends Data.TaggedError(
  "ScriptedModelServerError",
)<{ readonly message: string }> {}

export class ScriptedResponseRefused extends Data.TaggedError(
  "ScriptedResponseRefused",
)<{ readonly message: string }> {}

type StreamEvent =
  | { readonly type: string }
  | ChatCompletionChunk
  | ResponsesError

function sseFrame(event: StreamEvent) {
  return "type" in event
    ? `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
    : `data: ${JSON.stringify(event)}\n\n`
}

const HELD_STREAM_OPENS_AFTER = "2 minutes"
const REQUEST_TOO_LARGE = "Request exceeds the maximum allowed number of bytes."
const HELD_STREAM_KEEPALIVE_EVERY = "15 seconds"

function sse(events: ReadonlyArray<StreamEvent>, done: boolean) {
  const encoder = new TextEncoder()
  return HttpServerResponse.stream(
    Stream.fromIterable(
      [...events.map(sseFrame), ...(done ? ["data: [DONE]\n\n"] : [])].map(
        (frame) => encoder.encode(frame),
      ),
    ),
    {
      contentType: "text/event-stream",
      headers: { "cache-control": "no-cache" },
    },
  )
}

const NO_CONVERSATION: Conversation = { messages: [], tools: [] }

const decodeCodexSocketRequest = (message: string) =>
  Schema.decodeUnknownEffect(
    Schema.fromJsonString(
      Schema.StructWithRest(
        Schema.Struct({
          type: Schema.Literal("response.create"),
          previous_response_id: Schema.optional(Schema.String),
          input: Schema.Array(Schema.Json),
        }),
        [Schema.Record(Schema.String, Schema.Json)],
      ),
    ),
  )(message).pipe(
    Effect.mapError(
      (cause) => new ScriptedModelServerError({ message: String(cause) }),
    ),
  )

const encodeJsonItems = (items: ReadonlyArray<object>) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.Json)))(
    JSON.stringify(items),
  ).pipe(
    Effect.mapError(
      (cause) => new ScriptedModelServerError({ message: String(cause) }),
    ),
  )

const RATE_LIMIT_HEADERS = { "retry-after": "0", "retry-after-ms": "10" }

type WireError = ErrorResponse | ResponsesError

type WireKeepalive = {
  readonly frame: string
  readonly error: (body: WireError) => string
}

type WireFormat<Body> = {
  readonly api: ScriptedModelApi
  readonly keepalive?: WireKeepalive
  readonly schema: Schema.Codec<Body, unknown>
  readonly callPrefix: string
  readonly streamEndsWithDone: boolean
  readonly conversation: (body: Body) => Conversation
  readonly model: (body: Body) => string | undefined
  readonly stream: (body: Body) => boolean
  readonly maxOutputTokens: (body: Body) => number | null
  readonly reply: (input: {
    readonly body: Body
    readonly steps: ReadonlyArray<ScriptedStep>
    readonly id: (prefix: string) => string
    readonly usage: StatedUsage | undefined
    readonly model: string | undefined
  }) => {
    readonly json: Message | Response | ChatCompletion
    readonly events: ReadonlyArray<StreamEvent>
  }
  readonly rateLimited: (requestId: string) => WireError
  readonly usageLimited: (
    requestId: string,
    resetsAt: number,
  ) => {
    readonly body: WireError
    readonly headers: Readonly<Record<string, string>>
  }
  readonly invalid: (requestId: string, message: string) => WireError
  readonly providerFailure: (input: {
    readonly failure: ProviderFailure
    readonly body: Body
    readonly requestId: string
    readonly id: (prefix: string) => string
    readonly usage: StatedUsage | undefined
  }) =>
    | { readonly status: number; readonly body: WireError }
    | { readonly events: ReadonlyArray<StreamEvent> }
}

const anthropicMessages: WireFormat<
  Schema.Schema.Type<typeof MessagesRequestSchema>
> = {
  api: "anthropic-messages",
  keepalive: {
    frame: 'event: ping\ndata: {"type": "ping"}\n\n',
    error: (body) => `event: error\ndata: ${JSON.stringify(body)}\n\n`,
  },
  schema: MessagesRequestSchema,
  callPrefix: "toolu_scripted_",
  streamEndsWithDone: false,
  conversation: messagesConversation,
  model: (body) => body.model,
  stream: (body) => body.stream === true,
  maxOutputTokens: (body) => body.max_tokens ?? null,
  reply: ({ body, steps, id, usage, model }) => {
    const reply = messagesReply({
      request: model === undefined ? body : { ...body, model },
      steps,
      id,
      usage,
    })
    return { json: reply.message, events: reply.events }
  },
  rateLimited: messagesRateLimited,
  usageLimited: (requestId, resetsAt) => ({
    body: messagesUsageLimited(requestId),
    headers: {
      "anthropic-ratelimit-unified-status": "rejected",
      "anthropic-ratelimit-unified-reset": String(resetsAt),
      "x-should-retry": "false",
    },
  }),
  invalid: messagesInvalid,
  providerFailure: ({ failure, body, requestId, id, usage }) =>
    failure === "context_too_long"
      ? { status: 400, body: messagesContextTooLong(requestId) }
      : failure === "request_too_large"
        ? { status: 413, body: messagesRequestTooLarge(requestId) }
        : body.stream === true
          ? { events: messagesFailedInStream({ request: body, id, usage }) }
          : { status: 529, body: messagesOverloaded(requestId) },
}

const openaiResponses: WireFormat<
  Schema.Schema.Type<typeof ResponsesRequestSchema>
> = {
  api: "openai-responses",
  schema: ResponsesRequestSchema,
  callPrefix: "call_scripted_",
  streamEndsWithDone: false,
  conversation: responsesConversation,
  model: (body) => body.model,
  stream: (body) => body.stream === true,
  maxOutputTokens: (body) => body.max_output_tokens ?? null,
  reply: ({ body, steps, id, usage, model }) => {
    const reply = responsesReply({
      request: model === undefined ? body : { ...body, model },
      steps,
      id,
      usage,
    })
    return { json: reply.response, events: reply.events }
  },
  rateLimited: () => responsesRateLimited(),
  usageLimited: (_requestId, resetsAt) => ({
    body: responsesUsageLimited(resetsAt),
    headers: { "x-should-retry": "false" },
  }),
  invalid: (_requestId, message) => responsesInvalid(message),
  providerFailure: ({ failure, body, id, usage }) =>
    failure === "request_too_large"
      ? { status: 413, body: responsesInvalid(REQUEST_TOO_LARGE) }
      : body.stream === true
        ? {
            events: responsesFailedInStream({
              request: body,
              id,
              failure,
              usage,
            }),
          }
        : failure === "context_too_long"
          ? { status: 400, body: responsesContextTooLong() }
          : { status: 500, body: responsesServerError() },
}

const openaiChatCompletions: WireFormat<
  Schema.Schema.Type<typeof ChatCompletionsRequestSchema>
> = {
  api: "openai-chat-completions",
  schema: ChatCompletionsRequestSchema,
  callPrefix: "call_scripted_",
  streamEndsWithDone: true,
  conversation: chatCompletionsConversation,
  model: (body) => body.model,
  stream: (body) => body.stream === true,
  maxOutputTokens: (body) =>
    body.max_completion_tokens ?? body.max_tokens ?? null,
  reply: ({ body, steps, id, usage, model }) => {
    const reply = chatCompletionsReply({
      request: model === undefined ? body : { ...body, model },
      steps,
      id,
      usage,
    })
    return { json: reply.completion, events: reply.chunks }
  },
  rateLimited: () => responsesRateLimited(),
  usageLimited: (_requestId, resetsAt) => ({
    body: responsesUsageLimited(resetsAt),
    headers: { "x-should-retry": "false" },
  }),
  invalid: (_requestId, message) => responsesInvalid(message),
  providerFailure: ({ failure, body }) =>
    failure === "request_too_large"
      ? { status: 413, body: responsesInvalid(REQUEST_TOO_LARGE) }
      : failure === "context_too_long"
        ? { status: 400, body: chatCompletionsContextTooLong() }
        : body.stream === true
          ? { events: [responsesServerError()] }
          : { status: 500, body: responsesServerError() },
}

export type RequestTags = Readonly<Record<string, string>>

function tagsOf(
  request: HttpServerRequest.HttpServerRequest,
  tagHeaders: RequestTags,
): RequestTags {
  return Object.fromEntries(
    Object.entries(tagHeaders).flatMap(([tag, header]) => {
      const value = request.headers[header.toLowerCase()]
      return value === undefined ? [] : [[tag, value]]
    }),
  )
}

function requestPath(request: HttpServerRequest.HttpServerRequest) {
  return new URL(request.url, "http://scripted").pathname
}

function remotePort(request: HttpServerRequest.HttpServerRequest) {
  if (!Predicate.hasProperty(request, "bunServer")) return null
  const server = request.bunServer
  if (
    !Predicate.hasProperty(server, "requestIP") ||
    !Predicate.isFunction(server.requestIP)
  )
    return null
  const address = server.requestIP(request.source)
  return Predicate.hasProperty(address, "port") &&
    Predicate.isNumber(address.port)
    ? address.port
    : null
}

export type ScriptedModelOptions = {
  readonly script?: ReadonlyArray<ScriptAction>
  readonly rules?: typeof ScriptRulesSchema.Type
  readonly models?: ReadonlyArray<string>
  readonly modelInputs?: Readonly<Record<string, ReadonlyArray<string>>>
  readonly hold?: boolean
  readonly adapters?: ReadonlyArray<ScriptedModelAdapterFactory>
  readonly requestLimit?: number
  readonly tagHeaders?: RequestTags
  readonly hostname?: string
  readonly port?: number
  readonly control?: boolean
}

function reachableHost(hostname: string) {
  const resolved =
    hostname === "0.0.0.0" || hostname === "::" ? "127.0.0.1" : hostname
  return resolved.includes(":") && !resolved.startsWith("[")
    ? `[${resolved}]`
    : resolved
}

export function serveScriptedModel(options: ScriptedModelOptions = {}) {
  return Effect.gen(function* () {
    const tagHeaders = options.tagHeaders ?? {}
    const hostname = options.hostname ?? "127.0.0.1"
    const requestLimit = yield* Schema.decodeUnknownEffect(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
    )(options.requestLimit ?? 1000)
    const recorded = yield* Ref.make<ReadonlyArray<ScriptedModelRequest>>([])
    const signIn = yield* makeScriptedSignIn
    const cache = makeCacheReuse()
    const arrivals = new Map<string, ScriptedModelArrival>()
    let arrivalsForgotten = 0
    const noteArrival = (
      request: HttpServerRequest.HttpServerRequest,
      arrival: Pick<
        ScriptedModelArrival,
        "api" | "requestId" | "receivedAt" | "model" | "stream" | "status"
      >,
    ) =>
      Effect.sync(() => {
        arrivals.set(arrival.requestId, {
          api: arrival.api,
          method: request.method,
          path: requestPath(request),
          requestId: arrival.requestId,
          receivedAt: arrival.receivedAt,
          tags: tagsOf(request, tagHeaders),
          model: arrival.model,
          stream: arrival.stream,
          status: arrival.status,
        })
        if (arrivals.size <= ARRIVALS_KEPT) return
        const oldest = arrivals.keys().next()
        if (oldest.done === true) return
        arrivals.delete(oldest.value)
        arrivalsForgotten += 1
      })
    const validScript = (actions: ReadonlyArray<ScriptAction>) =>
      Schema.decodeUnknownEffect(Schema.Array(ScriptActionSchema))(
        actions,
      ).pipe(
        Effect.mapError(
          (cause) =>
            new ScriptedModelServerError({
              message: `The fixture script is not a list of model-script actions: ${cause.message}`,
            }),
        ),
        Effect.orDie,
      )
    const fixture = yield* Ref.make(
      options.script === undefined
        ? undefined
        : yield* validScript(options.script),
    )
    const holding = yield* Ref.make(options.hold ?? false)
    const holdingSilently = yield* Ref.make(false)
    const modelListsAnswer = yield* Latch.make(true)
    const rules = yield* Ref.make<typeof ScriptRulesSchema.Type>([])
    type SteppedStreamRequest = {
      readonly emit: number
      readonly opened: Deferred.Deferred<
        ScriptedOpenStream,
        ScriptedModelServerError | ScriptedResponseRefused
      >
    }
    type GateRelease = {
      readonly actions: ReadonlyArray<ScriptAction> | undefined
      readonly stepped?: SteppedStreamRequest
    }
    type StreamSignal =
      | { readonly kind: "frame"; readonly frame: string }
      | { readonly kind: "end" }
      | { readonly kind: "cut" }
    type SteppedStream = {
      readonly requestId: string
      readonly api: ScriptedModelApi
      readonly frames: ReadonlyArray<string>
      readonly errorFrame: string | null
      readonly queue: Queue.Queue<StreamSignal>
      cursor: number
      closed: boolean
    }
    const streamSnapshot = (entry: SteppedStream): ScriptedOpenStream => ({
      requestId: entry.requestId,
      api: entry.api,
      totalEvents: entry.frames.length,
      sentEvents: entry.cursor,
      remainingEvents: Math.max(0, entry.frames.length - entry.cursor),
      closed: entry.closed,
    })
    const openStreams = new Map<string, SteppedStream>()
    const pushStreamFrames = (entry: SteppedStream, count: number) =>
      Effect.gen(function* () {
        let sent = 0
        while (
          !entry.closed &&
          sent < count &&
          entry.cursor < entry.frames.length
        ) {
          const frame = entry.frames[entry.cursor]
          if (frame === undefined) break
          entry.cursor += 1
          sent += 1
          yield* Queue.offer(entry.queue, { kind: "frame", frame })
        }
        if (!entry.closed && entry.cursor >= entry.frames.length) {
          entry.closed = true
          openStreams.delete(entry.requestId)
          yield* Queue.offer(entry.queue, { kind: "end" })
        }
        return streamSnapshot(entry)
      })
    const finishSteppedStream = (entry: SteppedStream) =>
      pushStreamFrames(entry, entry.frames.length - entry.cursor)
    const cutSteppedStream = (entry: SteppedStream, sendError: boolean) =>
      Effect.gen(function* () {
        if (entry.closed) return streamSnapshot(entry)
        entry.closed = true
        openStreams.delete(entry.requestId)
        if (sendError && entry.errorFrame !== null) {
          yield* Queue.offer(entry.queue, {
            kind: "frame",
            frame: entry.errorFrame,
          })
          yield* Queue.offer(entry.queue, { kind: "end" })
        } else {
          yield* Queue.offer(entry.queue, { kind: "cut" })
        }
        return streamSnapshot(entry)
      })
    const steppedStringStream = (entry: SteppedStream) =>
      Stream.unfold(undefined, () =>
        Queue.take(entry.queue).pipe(
          Effect.flatMap((signal) => {
            if (signal.kind === "frame")
              return Effect.succeed([signal.frame, undefined] as const)
            if (signal.kind === "cut")
              return Effect.fail(new Error("The scripted stream was cut."))
            return Effect.succeed(undefined)
          }),
        ),
      ).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            entry.closed = true
            openStreams.delete(entry.requestId)
          }),
        ),
      )
    const gates = new Map<
      string,
      UnansweredRequest & {
        readonly gate: Deferred.Deferred<GateRelease>
      }
    >()
    const arriving = new Map<string, UnansweredRequest>()
    const release = Effect.suspend(() =>
      Effect.forEach(
        [...gates.values()],
        ({ gate }) => Deferred.succeed(gate, { actions: undefined }),
        { discard: true },
      ).pipe(
        Effect.andThen(
          Effect.forEach(
            [...openStreams.values()],
            (entry) => finishSteppedStream(entry),
            { discard: true },
          ),
        ),
        Effect.andThen(modelListsAnswer.open),
        Effect.andThen(signIn.hold(false)),
      ),
    )
    const holdUntilReleased = (
      requestId: string,
      unanswered: UnansweredRequest,
    ) =>
      Effect.gen(function* () {
        if (gates.size >= 128)
          return yield* new ScriptedModelServerError({
            message: "The pending request limit is reached.",
          })
        const gate = yield* Deferred.make<GateRelease>()
        gates.set(requestId, { ...unanswered, gate })
        return yield* Deferred.await(gate).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              gates.delete(requestId)
            }),
          ),
        )
      })
    const rateLimits = makeRateLimitLedger()
    const usageLimitResets = new Map<string, number>()
    let sequence = 0
    const id = (prefix: string) => {
      sequence += 1
      return `${prefix}${sequence.toString().padStart(6, "0")}`
    }
    const withIds = (
      steps: ReadonlyArray<ReplyStep>,
      prefix: string,
    ): ReadonlyArray<ScriptedStep> =>
      steps.map((step) =>
        step.kind === "text" ? step : { ...step, id: id(prefix) },
      )

    const record = (
      request: HttpServerRequest.HttpServerRequest,
      entry: Pick<
        ScriptedModelRequest,
        | "api"
        | "model"
        | "stream"
        | "maxOutputTokens"
        | "conversation"
        | "status"
        | "reply"
        | "matchedRuleId"
        | "cache"
        | "usage"
      >,
      arrival?: { readonly requestId: string; readonly receivedAt: number },
    ) =>
      Effect.gen(function* () {
        const arrived = arrival ?? {
          requestId: id("request_"),
          receivedAt: yield* Clock.currentTimeMillis,
        }
        yield* noteArrival(request, { ...entry, ...arrived })
        yield* Ref.update(recorded, (current) => [
          ...current.slice(Math.max(0, current.length - requestLimit + 1)),
          {
            ...entry,
            ...arrived,
            method: request.method,
            path: requestPath(request),
            tags: tagsOf(request, tagHeaders),
            remotePort: remotePort(request),
            apiKey: request.headers["x-api-key"] ?? null,
            authorization: request.headers.authorization ?? null,
            toolNames: [
              ...entry.conversation.tools.flatMap((tool) =>
                tool.deferred ? [] : [tool.name],
              ),
              ...(entry.conversation.hostedTools ?? []),
            ],
            deferredToolNames: entry.conversation.tools.flatMap((tool) =>
              tool.deferred ? [tool.name] : [],
            ),
          },
        ])
      })

    const decode = <Body>(
      request: HttpServerRequest.HttpServerRequest,
      wire: WireFormat<Body>,
    ) =>
      (request.headers["content-encoding"] === "zstd"
        ? request.arrayBuffer.pipe(
            Effect.flatMap((bytes) =>
              Effect.try(() =>
                zstdDecompressSync(new Uint8Array(bytes), {
                  maxOutputLength: PROVIDER_REQUEST_MAX_BYTES,
                }).toString("utf8"),
              ),
            ),
            Effect.flatMap(
              Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json)),
            ),
          )
        : request.json
      ).pipe(
        Effect.provideService(
          HttpServerRequest.MaxBodySize,
          BigInt(PROVIDER_REQUEST_MAX_BYTES),
        ),
        Effect.flatMap((raw) =>
          Effect.gen(function* () {
            const body = yield* Schema.decodeUnknownEffect(wire.schema)(raw)
            const prompt = cache.enabled
              ? yield* Schema.decodeUnknownEffect(
                  Schema.Record(Schema.String, Schema.Json),
                )(raw)
              : undefined
            return { body, prompt }
          }),
        ),
        Effect.mapError(
          (cause) => new ScriptedModelServerError({ message: String(cause) }),
        ),
      )

    const refuse = <Body>(
      request: HttpServerRequest.HttpServerRequest,
      wire: WireFormat<Body>,
      error: ScriptedModelServerError,
      arrival?: { readonly requestId: string; readonly receivedAt: number },
    ) =>
      record(
        request,
        {
          api: wire.api,
          model: undefined,
          stream: false,
          maxOutputTokens: null,
          conversation: NO_CONVERSATION,
          status: 400,
          reply: [],
        },
        arrival,
      ).pipe(
        Effect.as(
          HttpServerResponse.jsonUnsafe(
            wire.invalid(id("req_scripted_"), error.message),
            { status: 400 },
          ),
        ),
      )

    type InternalPlan = ScriptedModelPlan & {
      readonly requestId: string
      readonly stepped?: SteppedStreamRequest
    }
    type MutableInternalPlan = {
      requestId: string
      steps: ReadonlyArray<ScriptedStep>
      failure: string | null
      providerFailure: ProviderFailure | null
      rateLimited: boolean
      usage: StatedUsage | null
      model: string | null
      resetsAt?: number
      stepped?: SteppedStreamRequest
    }
    const planInternal = (
      request: HttpServerRequest.HttpServerRequest,
      input: Parameters<ScriptedModelAdapterControl["plan"]>[1],
    ): Effect.Effect<InternalPlan, ScriptedModelServerError> =>
      Effect.gen(function* () {
        const arrival = {
          requestId: id("request_"),
          receivedAt: yield* Clock.currentTimeMillis,
        }
        const unanswered: UnansweredRequest = {
          api: input.api,
          stream: input.stream,
          conversation: input.conversation,
          receivedAt: arrival.receivedAt,
          tags: tagsOf(request, tagHeaders),
        }
        arriving.set(arrival.requestId, unanswered)
        yield* noteArrival(request, {
          ...arrival,
          api: input.api,
          model: input.model,
          stream: input.stream,
          status: null,
        })
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            arriving.delete(arrival.requestId)
          }),
        )
        const rule = (yield* Ref.get(rules)).find((candidate) =>
          matchesConversation(input.conversation, candidate.match),
        )
        let planned = planReply({
          conversation: input.conversation,
          fixture: yield* Ref.get(fixture),
          ...(rule === undefined ? {} : { responseActions: rule.actions }),
          rateLimits,
        })
        if ("invalid" in planned)
          return yield* new ScriptedModelServerError({
            message: planned.invalid,
          })
        let stepped: SteppedStreamRequest | undefined
        if (planned.hold || (rule === undefined && (yield* Ref.get(holding)))) {
          const released = yield* holdUntilReleased(
            arrival.requestId,
            unanswered,
          )
          stepped = released.stepped
          if (released.actions !== undefined)
            planned = planReply({
              conversation: input.conversation,
              fixture: undefined,
              responseActions: released.actions,
              heldRequestId: arrival.requestId,
              rateLimits,
            })
        }
        if ("invalid" in planned) {
          const error = new ScriptedModelServerError({
            message: planned.invalid,
          })
          if (stepped !== undefined) yield* Deferred.fail(stepped.opened, error)
          return yield* error
        }
        if (planned.delayMs > 0)
          yield* Effect.sleep(Duration.millis(planned.delayMs)).pipe(
            Effect.onInterrupt(() =>
              stepped === undefined
                ? Effect.void
                : Deferred.fail(
                    stepped.opened,
                    new ScriptedModelServerError({
                      message:
                        "The client closed the request before the stream opened.",
                    }),
                  ).pipe(Effect.asVoid),
            ),
          )
        const now = yield* Clock.currentTimeMillis
        const limitResetsAt =
          planned.usageLimit === null
            ? undefined
            : (usageLimitResets.get(planned.usageLimit.key) ??
              now + planned.usageLimit.resetsInSeconds * 1000)
        if (planned.usageLimit !== null && limitResetsAt !== undefined)
          usageLimitResets.set(planned.usageLimit.key, limitResetsAt)
        const resetsAt =
          limitResetsAt !== undefined && now < limitResetsAt
            ? Math.ceil(limitResetsAt / 1000)
            : undefined
        const status =
          planned.failure !== null ||
          planned.providerFailure === "context_too_long"
            ? 400
            : planned.providerFailure === "request_too_large"
              ? 413
              : planned.providerFailure === "in_stream"
                ? 500
                : planned.rateLimited || resetsAt !== undefined
                  ? 429
                  : 200
        const steps =
          status === 200 ? withIds(planned.steps, input.callPrefix) : []
        const reuse =
          status === 200 &&
          cache.accepts(input.conversation) &&
          input.cachePrompt !== undefined
            ? cache.compare(
                input.api,
                input.model,
                input.cachePrompt,
                arrival.requestId,
              )
            : undefined
        const usage =
          planned.usage ??
          (reuse === undefined || reuse.status === "too_large"
            ? null
            : {
                input: reuse.estimate.input - reuse.estimate.read,
                output: estimateTokens(JSON.stringify(steps)),
                cacheRead: reuse.estimate.read,
                cacheWrite: 0,
              })
        yield* record(
          request,
          {
            api: input.api,
            model: input.model,
            stream: input.stream,
            maxOutputTokens: input.maxOutputTokens,
            conversation: input.conversation,
            status,
            reply: steps,
            cache: reuse,
            usage,
            ...(rule === undefined ? {} : { matchedRuleId: rule.id }),
          },
          arrival,
        )
        const result: MutableInternalPlan = {
          requestId: arrival.requestId,
          steps,
          failure: planned.failure,
          providerFailure: planned.providerFailure,
          rateLimited: planned.rateLimited,
          usage,
          model: planned.model,
        }
        if (resetsAt !== undefined) result.resetsAt = resetsAt
        if (stepped !== undefined) result.stepped = stepped
        return result
      }).pipe(Effect.scoped)
    const plan: ScriptedModelAdapterControl["plan"] = (request, input) =>
      planInternal(request, input).pipe(
        Effect.tap((planned) =>
          planned.stepped === undefined
            ? Effect.void
            : Deferred.fail(
                planned.stepped.opened,
                new ScriptedResponseRefused({
                  message: `The adapter for ${input.api} does not support stepped streaming.`,
                }),
              ).pipe(Effect.asVoid),
        ),
      )
    const adapters = yield* Effect.forEach(options.adapters ?? [], (factory) =>
      factory.open({ plan }),
    )
    const streamErrorFrame = <Body>(wire: WireFormat<Body>) =>
      wire.keepalive !== undefined
        ? wire.keepalive.error(
            wire.invalid(
              id("req_scripted_"),
              "The scripted stream failed mid-response.",
            ),
          )
        : sseFrame(responsesServerError())

    const openSteppedFrames = <Body>(
      wire: WireFormat<Body>,
      requestId: string,
      frames: ReadonlyArray<string>,
      stepped: SteppedStreamRequest,
      errorFrame: string | null = streamErrorFrame(wire),
    ) =>
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<StreamSignal>()
        const entry: SteppedStream = {
          requestId,
          api: wire.api,
          frames,
          errorFrame,
          queue,
          cursor: 0,
          closed: false,
        }
        openStreams.set(requestId, entry)
        const initial = yield* pushStreamFrames(entry, stepped.emit)
        yield* Deferred.succeed(stepped.opened, initial)
        return entry
      })

    const answered = <Body>(
      wire: WireFormat<Body>,
      body: Body,
      planned: InternalPlan,
    ): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
      Effect.gen(function* () {
        const failSteppedIfPresent = (message: string) =>
          planned.stepped === undefined
            ? Effect.void
            : Deferred.fail(
                planned.stepped.opened,
                new ScriptedResponseRefused({ message }),
              ).pipe(Effect.asVoid)
        if (planned.failure !== null) {
          yield* failSteppedIfPresent(
            "The planned response is an error, not an SSE stream.",
          )
          return HttpServerResponse.jsonUnsafe(
            wire.invalid(id("req_scripted_"), planned.failure),
            { status: 400 },
          )
        }
        if (planned.providerFailure !== null) {
          const failed = wire.providerFailure({
            failure: planned.providerFailure,
            body,
            requestId: id("req_scripted_"),
            id,
            usage: planned.usage ?? undefined,
          })
          if (!("events" in failed)) {
            yield* failSteppedIfPresent(
              "The planned provider failure is not an SSE stream.",
            )
            return HttpServerResponse.jsonUnsafe(failed.body, {
              status: failed.status,
            })
          }
          if (planned.stepped !== undefined) {
            const frames = [
              ...failed.events.map(sseFrame),
              ...(wire.streamEndsWithDone ? ["data: [DONE]\n\n"] : []),
            ]
            const entry = yield* openSteppedFrames(
              wire,
              planned.requestId,
              frames,
              planned.stepped,
            )
            const encoder = new TextEncoder()
            return HttpServerResponse.stream(
              steppedStringStream(entry).pipe(
                Stream.map((frame) => encoder.encode(frame)),
              ),
              {
                contentType: "text/event-stream",
                headers: { "cache-control": "no-cache" },
              },
            )
          }
          return sse(failed.events, wire.streamEndsWithDone)
        }
        if (planned.rateLimited) {
          yield* failSteppedIfPresent(
            "The planned response is rate limited, not an SSE stream.",
          )
          return HttpServerResponse.jsonUnsafe(
            wire.rateLimited(id("req_scripted_")),
            { status: 429, headers: RATE_LIMIT_HEADERS },
          )
        }
        if (planned.resetsAt !== undefined) {
          yield* failSteppedIfPresent(
            "The planned response is usage limited, not an SSE stream.",
          )
          const limited = wire.usageLimited(
            id("req_scripted_"),
            planned.resetsAt,
          )
          return HttpServerResponse.jsonUnsafe(limited.body, {
            status: 429,
            headers: limited.headers,
          })
        }
        const reply = wire.reply({
          body,
          steps: planned.steps,
          id,
          usage: planned.usage ?? undefined,
          model: planned.model ?? undefined,
        })
        if (!wire.stream(body)) {
          yield* failSteppedIfPresent(
            `Request ${planned.requestId} is not streaming.`,
          )
          return HttpServerResponse.jsonUnsafe(reply.json)
        }
        if (planned.stepped !== undefined) {
          const frames = [
            ...reply.events.map(sseFrame),
            ...(wire.streamEndsWithDone ? ["data: [DONE]\n\n"] : []),
          ]
          const entry = yield* openSteppedFrames(
            wire,
            planned.requestId,
            frames,
            planned.stepped,
          )
          const encoder = new TextEncoder()
          return HttpServerResponse.stream(
            steppedStringStream(entry).pipe(
              Stream.map((frame) => encoder.encode(frame)),
            ),
            {
              contentType: "text/event-stream",
              headers: { "cache-control": "no-cache" },
            },
          )
        }
        return sse(reply.events, wire.streamEndsWithDone)
      })

    const answeredInOpenStream = <Body>(
      wire: WireFormat<Body>,
      keepalive: WireKeepalive,
      body: Body,
      planned: ScriptedModelPlan,
    ): ReadonlyArray<string> => {
      if (planned.failure !== null)
        return [
          keepalive.error(wire.invalid(id("req_scripted_"), planned.failure)),
        ]
      if (planned.providerFailure !== null) {
        const failed = wire.providerFailure({
          failure: planned.providerFailure,
          body,
          requestId: id("req_scripted_"),
          id,
          usage: planned.usage ?? undefined,
        })
        return "events" in failed
          ? failed.events.map(sseFrame)
          : [keepalive.error(failed.body)]
      }
      if (planned.rateLimited)
        return [keepalive.error(wire.rateLimited(id("req_scripted_")))]
      if (planned.resetsAt !== undefined)
        return [
          keepalive.error(
            wire.usageLimited(id("req_scripted_"), planned.resetsAt).body,
          ),
        ]
      const reply = wire.reply({
        body,
        steps: planned.steps,
        id,
        usage: planned.usage ?? undefined,
        model: planned.model ?? undefined,
      })
      return [
        ...reply.events.map(sseFrame),
        ...(wire.streamEndsWithDone ? ["data: [DONE]\n\n"] : []),
      ]
    }

    const heldInOpenStream = <Body>(
      request: HttpServerRequest.HttpServerRequest,
      wire: WireFormat<Body>,
      keepalive: WireKeepalive,
      body: Body,
      planning: Fiber.Fiber<InternalPlan, ScriptedModelServerError>,
    ) => {
      const encoder = new TextEncoder()
      const pings = Stream.concat(
        Stream.make(keepalive.frame),
        Stream.tick(HELD_STREAM_KEEPALIVE_EVERY).pipe(
          Stream.map(() => keepalive.frame),
        ),
      ).pipe(Stream.interruptWhen(Fiber.await(planning)))
      const rest = Stream.unwrap(
        Fiber.join(planning).pipe(
          Effect.flatMap((planned) => {
            const frames = answeredInOpenStream(wire, keepalive, body, planned)
            if (planned.stepped === undefined)
              return Effect.succeed(Stream.fromIterable(frames))
            return openSteppedFrames(
              wire,
              planned.requestId,
              frames,
              planned.stepped,
            ).pipe(Effect.map(steppedStringStream))
          }),
          Effect.catchTag("ScriptedModelServerError", (error) =>
            record(request, {
              api: wire.api,
              model: wire.model(body),
              stream: true,
              maxOutputTokens: wire.maxOutputTokens(body),
              conversation: wire.conversation(body),
              status: 400,
              reply: [],
            }).pipe(
              Effect.as(
                Stream.make(
                  keepalive.error(
                    wire.invalid(id("req_scripted_"), error.message),
                  ),
                ),
              ),
            ),
          ),
        ),
      )
      return HttpServerResponse.stream(
        Stream.concat(pings, rest).pipe(
          Stream.map((frame) => encoder.encode(frame)),
          Stream.ensuring(Fiber.interrupt(planning)),
        ),
        {
          contentType: "text/event-stream",
          headers: { "cache-control": "no-cache" },
        },
      )
    }

    const answer =
      <Body>(wire: WireFormat<Body>) =>
      (request: HttpServerRequest.HttpServerRequest) =>
        decode(request, wire).pipe(
          Effect.flatMap(({ body, prompt }) =>
            Effect.gen(function* () {
              const planning = planInternal(request, {
                api: wire.api,
                model: wire.model(body),
                stream: wire.stream(body),
                maxOutputTokens: wire.maxOutputTokens(body),
                conversation: wire.conversation(body),
                callPrefix: wire.callPrefix,
                cachePrompt:
                  prompt === undefined
                    ? undefined
                    : providerCachePrompt(wire.api, prompt),
              })
              const keepalive = wire.keepalive
              if (keepalive === undefined || !wire.stream(body))
                return yield* answered(wire, body, yield* planning)
              let handedOff = false
              const planned = yield* Effect.forkDetach(planning)
              return yield* Effect.gen(function* () {
                const early = yield* Fiber.join(planned).pipe(
                  Effect.timeoutOption(HELD_STREAM_OPENS_AFTER),
                )
                if (Option.isSome(early))
                  return yield* answered(wire, body, early.value)
                if (yield* Ref.get(holdingSilently))
                  return yield* answered(wire, body, yield* Fiber.join(planned))
                handedOff = true
                return heldInOpenStream(request, wire, keepalive, body, planned)
              }).pipe(
                Effect.onInterrupt(() =>
                  handedOff ? Effect.void : Fiber.interrupt(planned),
                ),
              )
            }),
          ),
          Effect.catchTag("ScriptedModelServerError", (error) =>
            refuse(request, wire, error),
          ),
        )

    const answerCodexSocket = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.scoped(
        Effect.gen(function* () {
          const socket = yield* request.upgrade
          const { write } = yield* socket.writer
          const continued = new Map<string, ReadonlyArray<Schema.Json>>()
          const respond = (message: string) =>
            Effect.gen(function* () {
              const created = yield* decodeCodexSocketRequest(message)
              const { type: _type, previous_response_id, ...rest } = created
              const earlier =
                previous_response_id === undefined
                  ? []
                  : continued.get(previous_response_id)
              if (earlier === undefined)
                return yield* new ScriptedModelServerError({
                  message: `No response ${previous_response_id} was sent on this connection.`,
                })
              const input = [...earlier, ...rest.input]
              const raw = { ...rest, input }
              const body = yield* Schema.decodeUnknownEffect(
                openaiResponses.schema,
              )(raw).pipe(
                Effect.mapError(
                  (cause) =>
                    new ScriptedModelServerError({ message: String(cause) }),
                ),
              )
              const planned = yield* planInternal(request, {
                api: openaiResponses.api,
                model: body.model,
                stream: true,
                maxOutputTokens: openaiResponses.maxOutputTokens(body),
                conversation: openaiResponses.conversation(body),
                callPrefix: openaiResponses.callPrefix,
                cachePrompt: cache.enabled
                  ? providerCachePrompt(openaiResponses.api, raw)
                  : undefined,
              })
              if (
                planned.failure !== null ||
                planned.providerFailure !== null ||
                planned.rateLimited ||
                planned.resetsAt !== undefined
              ) {
                if (planned.stepped !== undefined)
                  yield* Deferred.fail(
                    planned.stepped.opened,
                    new ScriptedResponseRefused({
                      message:
                        "The planned Codex socket response is an error, not a stream.",
                    }),
                  )
                return yield* write(
                  JSON.stringify({
                    type: "error",
                    error: {
                      type: "scripted_failure",
                      message:
                        planned.failure ??
                        planned.providerFailure ??
                        "The scripted model is rate limited.",
                    },
                  }),
                )
              }
              const reply = responsesReply({
                request:
                  planned.model === null
                    ? body
                    : { ...body, model: planned.model },
                steps: planned.steps,
                id,
                usage: planned.usage ?? undefined,
              })
              continued.set(reply.response.id, [
                ...input,
                ...(yield* encodeJsonItems(reply.response.output)),
              ])
              if (planned.stepped !== undefined) {
                const entry = yield* openSteppedFrames(
                  openaiResponses,
                  planned.requestId,
                  reply.events.map((event) => JSON.stringify(event)),
                  planned.stepped,
                  JSON.stringify({
                    type: "error",
                    error: {
                      type: "scripted_failure",
                      message: "The scripted stream failed mid-response.",
                    },
                  }),
                )
                return yield* steppedStringStream(entry).pipe(
                  Stream.runForEach((frame) => write(frame)),
                  Effect.catch(() =>
                    write(new Socket.CloseEvent(1011, "stream cut")).pipe(
                      Effect.ignore,
                    ),
                  ),
                )
              }
              return yield* Effect.forEach(
                reply.events,
                (event) => write(JSON.stringify(event)),
                { discard: true },
              )
            }).pipe(
              Effect.catchTag("ScriptedModelServerError", (error) =>
                write(
                  JSON.stringify({
                    type: "error",
                    error: { type: "invalid_request", message: error.message },
                  }),
                ),
              ),
            )
          yield* runSocketString(socket, respond).pipe(Effect.ignore)
          return HttpServerResponse.empty()
        }),
      )

    const countTokens = (request: HttpServerRequest.HttpServerRequest) =>
      decode(request, anthropicMessages).pipe(
        Effect.map(({ body }) =>
          HttpServerResponse.jsonUnsafe(messagesTokenCount(body)),
        ),
        Effect.catchTag("ScriptedModelServerError", (error) =>
          refuse(request, anthropicMessages, error),
        ),
      )

    const unknownRoute = (request: HttpServerRequest.HttpServerRequest) => {
      const adapter = adapters.find((candidate) =>
        candidate.supports(new URL(request.url, "http://scripted").pathname),
      )
      if (adapter !== undefined)
        return adapter
          .handle(request)
          .pipe(
            Effect.catch(() =>
              Effect.succeed(HttpServerResponse.empty({ status: 500 })),
            ),
          )
      return record(request, {
        api: "unknown",
        model: undefined,
        stream: false,
        maxOutputTokens: null,
        conversation: NO_CONVERSATION,
        status: 404,
        reply: [],
      }).pipe(
        Effect.as(
          HttpServerResponse.jsonUnsafe(
            {
              error: {
                type: "not_found_error",
                message: "The scripted model serves no such route.",
              },
            },
            { status: 404 },
          ),
        ),
      )
    }

    const signedIn =
      <E, R>(
        handler: (
          request: HttpServerRequest.HttpServerRequest,
        ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
      ) =>
      (request: HttpServerRequest.HttpServerRequest) =>
        signIn
          .refusedAccess(request)
          .pipe(
            Effect.flatMap(
              (
                refusal,
              ): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> =>
                Option.isSome(refusal)
                  ? Effect.succeed(refusal.value)
                  : handler(request),
            ),
          )

    const controls = {
      requests: Ref.get(recorded),
      arrivals: Effect.sync(() => [...arrivals.values()]),
      arrivalsForgotten: Effect.sync(() => arrivalsForgotten),
      held: Effect.sync(() =>
        [...gates.values()].map(({ conversation }) => conversation),
      ),
      pending: Effect.sync(() =>
        [...gates].map(([requestId, held]) => ({
          requestId,
          receivedAt: held.receivedAt,
          tags: held.tags,
          conversation: held.conversation,
        })),
      ),
      unanswered: Effect.sync(() =>
        [...arriving].map(([requestId, unanswered]) => ({
          ...unanswered,
          requestId,
          held: gates.has(requestId),
        })),
      ),
      hold: (enabled, silent) =>
        Ref.set(holding, enabled).pipe(
          Effect.andThen(Ref.set(holdingSilently, silent === true)),
        ),
      holdModelLists: (enabled) =>
        (enabled ? modelListsAnswer.close : modelListsAnswer.open).pipe(
          Effect.asVoid,
        ),
      signIn: {
        refreshes: signIn.refreshes,
        refusals: signIn.refusals,
        hold: signIn.hold,
        waiting: signIn.waiting,
        honour: signIn.honour,
        refuseAccess: signIn.refuseAccess,
        signInAs: signIn.signInAs,
      },
      cache: (config) =>
        Schema.decodeUnknownEffect(CacheControlSchema)(config).pipe(
          Effect.mapError(
            (cause) => new ScriptedModelServerError({ message: cause.message }),
          ),
          Effect.map((valid) => cache.configure(valid)),
        ),
      rules: (input) =>
        Effect.gen(function* () {
          const valid = yield* Schema.decodeUnknownEffect(ScriptRulesSchema)(
            input,
          ).pipe(
            Effect.mapError(
              (cause) =>
                new ScriptedModelServerError({ message: cause.message }),
            ),
          )
          if (new Set(valid.map((rule) => rule.id)).size !== valid.length)
            return yield* new ScriptedModelServerError({
              message: "Future request rule identities must be unique.",
            })
          return yield* Ref.set(rules, valid)
        }),
      respond: ({ requestId, actions }) =>
        Effect.gen(function* () {
          const pending = gates.get(requestId)
          if (pending === undefined)
            return yield* new ScriptedModelServerError({
              message: "The selected request is no longer pending.",
            })
          const selected =
            actions === undefined ? undefined : yield* validScript(actions)
          const unmade =
            selected === undefined
              ? []
              : unmadeToolCalls({
                  conversation: pending.conversation,
                  actions: selected,
                })
          if (unmade.length > 0)
            return yield* new ScriptedResponseRefused({
              message: `The response was not sent, and ${requestId} is still held: ${unmade.join(" ")}`,
            })
          if (!(yield* Deferred.succeed(pending.gate, { actions: selected })))
            return yield* new ScriptedModelServerError({
              message: "The selected request was already answered.",
            })
          return yield* Effect.void
        }),
      streams: Effect.sync(() => [...openStreams.values()].map(streamSnapshot)),
      streamOpen: ({ requestId, actions, emit = 1 }) =>
        Effect.gen(function* () {
          if (!Number.isInteger(emit) || emit < 0 || emit > 1024)
            return yield* new ScriptedModelServerError({
              message: "emit must be an integer between 0 and 1024.",
            })
          const pending = gates.get(requestId)
          if (pending === undefined)
            return yield* new ScriptedModelServerError({
              message: "The selected request is no longer pending.",
            })
          if (!pending.stream)
            return yield* new ScriptedResponseRefused({
              message: `Request ${requestId} is not streaming.`,
            })
          const selected =
            actions === undefined ? undefined : yield* validScript(actions)
          const unmade =
            selected === undefined
              ? []
              : unmadeToolCalls({
                  conversation: pending.conversation,
                  actions: selected,
                })
          if (unmade.length > 0)
            return yield* new ScriptedResponseRefused({
              message: `The response was not sent, and ${requestId} is still held: ${unmade.join(" ")}`,
            })
          const opened = yield* Deferred.make<
            ScriptedOpenStream,
            ScriptedModelServerError | ScriptedResponseRefused
          >()
          if (
            !(yield* Deferred.succeed(pending.gate, {
              actions: selected,
              stepped: { emit, opened },
            }))
          )
            return yield* new ScriptedModelServerError({
              message: "The selected request was already answered.",
            })
          return yield* Deferred.await(opened).pipe(
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () =>
                Effect.fail(
                  new ScriptedModelServerError({
                    message: `Stream ${requestId} did not open before its deadline.`,
                  }),
                ),
            }),
          )
        }),
      streamNext: ({ requestId, count = 1 }) =>
        Effect.gen(function* () {
          if (!Number.isInteger(count) || count < 1 || count > 1024)
            return yield* new ScriptedModelServerError({
              message: "count must be an integer between 1 and 1024.",
            })
          const entry = openStreams.get(requestId)
          if (entry === undefined)
            return yield* new ScriptedModelServerError({
              message: `No open stream exists for ${requestId}.`,
            })
          return yield* pushStreamFrames(entry, count)
        }),
      streamFinish: ({ requestId }) =>
        Effect.gen(function* () {
          const entry = openStreams.get(requestId)
          if (entry === undefined)
            return yield* new ScriptedModelServerError({
              message: `No open stream exists for ${requestId}.`,
            })
          return yield* finishSteppedStream(entry)
        }),
      streamCut: ({ requestId, error = false }) =>
        Effect.gen(function* () {
          const entry = openStreams.get(requestId)
          if (entry === undefined)
            return yield* new ScriptedModelServerError({
              message: `No open stream exists for ${requestId}.`,
            })
          return yield* cutSteppedStream(entry, error)
        }),
      release,
      script: (actions) =>
        validScript(actions).pipe(
          Effect.flatMap((valid) => Ref.set(fixture, valid)),
        ),
    } satisfies ScriptedModelControls
    if (options.rules !== undefined) yield* controls.rules(options.rules)
    const routes = Layer.mergeAll(
      HttpRouter.add("POST", "/v1/messages", answer(anthropicMessages)),
      HttpRouter.add("POST", "/v1/messages/count_tokens", countTokens),
      HttpRouter.add(
        "GET",
        "/v1/models",
        Effect.gen(function* () {
          yield* modelListsAnswer.await
          const request = yield* HttpServerRequest.HttpServerRequest
          const adapterClient = Object.keys(request.headers).some((name) =>
            name.startsWith("x-cursor-"),
          )
          const adapter = adapterClient
            ? adapters.find((candidate) => candidate.supports("/v1/models"))
            : undefined
          if (adapter !== undefined)
            return yield* adapter
              .handle(request)
              .pipe(
                Effect.catch(() =>
                  Effect.succeed(HttpServerResponse.empty({ status: 500 })),
                ),
              )
          const models = options.models ?? ["claude-sonnet-4-5"]
          return request.headers["anthropic-version"] === undefined
            ? yield* HttpServerResponse.json({
                object: "list",
                data: models.map((id) => ({
                  id,
                  object: "model",
                  created: 0,
                  owned_by: "scripted",
                })),
              })
            : yield* HttpServerResponse.json({
                data: models.map((id) => ({
                  id,
                  type: "model",
                  display_name: id,
                  created_at: "2026-01-01T00:00:00Z",
                })),
                has_more: false,
                first_id: models[0] ?? null,
                last_id: models.at(-1) ?? null,
              })
        }),
      ),
      HttpRouter.add("POST", "/v1/responses", answer(openaiResponses)),
      HttpRouter.add(
        "POST",
        "/v1/audio/transcriptions",
        answerAudioTranscription,
      ),
      HttpRouter.add("GET", "/v1/realtime", answerRealtimeTranscription),
      HttpRouter.add("POST", "/responses", answer(openaiResponses)),
      HttpRouter.add(
        "POST",
        "/backend-api/codex/responses",
        signedIn(answer(openaiResponses)),
      ),
      HttpRouter.add(
        "GET",
        "/backend-api/codex/responses",
        signedIn(answerCodexSocket),
      ),
      HttpRouter.add(
        "GET",
        "/backend-api/codex/models",
        signedIn(() =>
          modelListsAnswer.await.pipe(
            Effect.andThen(
              HttpServerResponse.json({
                models: (options.models ?? ["claude-sonnet-4-5"]).map(
                  (slug) => ({
                    slug,
                    display_name: slug,
                    input_modalities: options.modelInputs?.[slug],
                    visibility: "list",
                  }),
                ),
              }),
            ),
          ),
        ),
      ),
      HttpRouter.add("*", CHATGPT_APPS_MCP_PATH, signedIn(answerChatGptApps)),
      HttpRouter.add(
        "POST",
        CHATGPT_IMAGES_PATH,
        signedIn(answerChatGptImages),
      ),
      HttpRouter.add(
        "POST",
        CHATGPT_IMAGE_EDITS_PATH,
        signedIn(answerChatGptImages),
      ),
      HttpRouter.add("POST", OPENAI_IMAGES_PATH, answerChatGptImages),
      HttpRouter.add("POST", OPENAI_IMAGE_EDITS_PATH, answerChatGptImages),
      HttpRouter.add(
        "POST",
        "/api/accounts/deviceauth/usercode",
        signIn.userCode,
      ),
      HttpRouter.add(
        "POST",
        "/api/accounts/deviceauth/token",
        signIn.deviceToken,
      ),
      HttpRouter.add("POST", "/oauth/token", signIn.token),
      HttpRouter.add(
        "POST",
        "/v1/chat/completions",
        answer(openaiChatCompletions),
      ),
      HttpRouter.add(
        "POST",
        "/chat/completions",
        answer(openaiChatCompletions),
      ),
      HttpRouter.add("POST", "/zen/v1/messages", answer(anthropicMessages)),
      HttpRouter.add("POST", "/zen/v1/responses", answer(openaiResponses)),
      HttpRouter.add(
        "POST",
        "/zen/v1/chat/completions",
        answer(openaiChatCompletions),
      ),
      ...(options.control === true ? [controlRoutes(controls)] : []),
      HttpRouter.add("*", "/*", unknownRoute),
    )
    const context = yield* Layer.build(
      HttpRouter.serve(routes, {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
        Layer.provideMerge(
          BunHttpServer.layer({
            hostname,
            port: options.port ?? 0,
            idleTimeout: 0,
          }),
        ),
      ),
    )
    const address = Context.get(context, HttpServer.HttpServer).address
    if (!NetAddress.isInetAddress(address))
      return yield* new ScriptedModelServerError({
        message: "The scripted model server has no TCP address.",
      })
    yield* Effect.addFinalizer(() => release)
    return {
      baseUrl: `http://${reachableHost(hostname)}:${address.port}`,
      ...controls,
    } satisfies ScriptedModelServer
  })
}
