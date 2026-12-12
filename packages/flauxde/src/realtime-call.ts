import { BunHttpServer } from "@effect/platform-bun"
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Schema,
} from "effect"
import {
  HttpRouter,
  HttpServer,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import { Socket } from "effect/socket"
import type {
  ConversationItemInputAudioTranscriptionCompletedEvent,
  RealtimeServerEvent,
  RealtimeSession,
  ResponseAudioTranscriptDoneEvent,
  ResponseDoneEvent,
  ResponseFunctionCallArgumentsDoneEvent,
  ResponseFunctionCallArgumentsDeltaEvent,
  ResponseOutputItemAddedEvent,
  ResponseTextDoneEvent,
  SessionCreatedEvent,
} from "openai/resources/realtime/realtime"
import { ScriptedModelServerError } from "#flauxde/server"
import * as NetAddress from "effect/net/NetAddress"
import { runSocketString } from "#flauxde/socket-frames"

export type ScriptedCallStep =
  | { readonly person: string; readonly duplicated?: true }
  | { readonly say: string }
  | {
      readonly tool: string
      readonly input: { readonly [key: string]: Schema.Json }
    }
  | { readonly heard: string }
  | { readonly summarize: string }
  | { readonly hangUp: true }

export type ScriptedCallPlan = {
  readonly answer: string
  readonly expiresInSeconds?: number
  readonly steps: ReadonlyArray<ScriptedCallStep>
}

export type ScriptedCallClientEvent = {
  readonly type: string
  readonly [key: string]: Schema.Json
}

export type ScriptedRealtimeCall = {
  readonly callId: string
  readonly path: string
  readonly authorization: string | null
  readonly accountId: string | null
  readonly offer: string
  readonly session: { readonly [key: string]: Schema.Json }
  readonly sideband: {
    readonly authorization: string | null
    readonly accountId: string | null
  } | null
  readonly received: ReadonlyArray<ScriptedCallClientEvent>
  readonly toolOutputs: ReadonlyArray<{
    readonly callId: string
    readonly name: string
    readonly output: string
  }>
  readonly ended: boolean
  readonly hungUp: boolean
}

export type ScriptedRealtimeServer = {
  readonly baseUrl: string
  readonly calls: Effect.Effect<ReadonlyArray<ScriptedRealtimeCall>>
}

const WebRequestSchema = Schema.instanceOf(Request)
const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)
const ClientEventSchema = Schema.fromJsonString(
  Schema.StructWithRest(Schema.Struct({ type: Schema.String }), [
    Schema.Record(Schema.String, Schema.Json),
  ]),
)
const ItemCreateSchema = Schema.Struct({
  type: Schema.Literal("conversation.item.create"),
  item: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("function_call_output"),
      call_id: Schema.String,
      output: Schema.String,
    }),
    Schema.Struct({
      type: Schema.Literal("message"),
      content: Schema.Array(
        Schema.Struct({
          type: Schema.String,
          text: Schema.optional(Schema.String),
        }),
      ),
    }),
  ]),
})
const TextResponseSchema = Schema.Struct({
  type: Schema.Literal("response.create"),
  response: Schema.Struct({
    output_modalities: Schema.Array(Schema.Literal("text")),
  }),
})

type CallState = {
  readonly callId: string
  readonly plan: ScriptedCallPlan
  readonly record: Ref.Ref<ScriptedRealtimeCall>
}

function formText(form: FormData, name: string) {
  const value = form.get(name)
  if (Predicate.isString(value)) return Effect.succeed(value)
  return value instanceof Blob
    ? Effect.tryPromise(() => value.text())
    : Effect.fail(
        new ScriptedModelServerError({
          message: `The call offer has no ${name} part.`,
        }),
      )
}

function header(
  request: HttpServerRequest.HttpServerRequest,
  name: string,
): string | null {
  return request.headers[name] ?? null
}

function usage() {
  return {
    total_tokens: 30,
    input_tokens: 20,
    output_tokens: 10,
  }
}

const DeclaredToolsSchema = Schema.Struct({
  tools: Schema.Array(Schema.Struct({ name: Schema.String })),
})

function declaredToolName(
  session: { readonly [key: string]: Schema.Json },
  scripted: string,
) {
  const names = Schema.decodeUnknownOption(DeclaredToolsSchema)(session).pipe(
    Option.map((declared) => declared.tools.map((tool) => tool.name)),
    Option.getOrElse((): ReadonlyArray<string> => []),
  )
  if (names.includes(scripted)) return scripted
  const prefixed = names.filter((name) => name.startsWith(`${scripted}_`))
  return prefixed.length === 1 ? (prefixed[0] ?? scripted) : scripted
}

export function serveScriptedRealtimeCalls(options: {
  readonly calls: ReadonlyArray<ScriptedCallPlan>
}) {
  return Effect.gen(function* () {
    const REALTIME_CALL_MAX_BODY_BYTES = 4 * 1024 * 1024
    const states = yield* Ref.make<ReadonlyArray<CallState>>([])
    let nextPlanIndex = 0
    let sequence = 0
    const id = (prefix: string) => {
      sequence += 1
      return `${prefix}${sequence.toString().padStart(6, "0")}`
    }

    const createCall = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const lengthHeader = request.headers["content-length"]
        if (lengthHeader !== undefined) {
          const parsed = Number(lengthHeader)
          if (
            Number.isFinite(parsed) &&
            parsed > REALTIME_CALL_MAX_BODY_BYTES
          ) {
            return yield* Effect.fail(
              new Error("Request body exceeds maximum size."),
            )
          }
        }
        const source = yield* Schema.decodeUnknownEffect(WebRequestSchema)(
          request.source,
        )
        const form = yield* Effect.tryPromise(() => source.formData())
        const offer = yield* formText(form, "sdp")
        const session = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(JsonObjectSchema),
        )(yield* formText(form, "session"))
        const placed = nextPlanIndex
        const plan = options.calls[placed]
        if (plan === undefined)
          return HttpServerResponse.jsonUnsafe(
            {
              error: {
                type: "invalid_request_error",
                message: "The scripted provider has no further call planned.",
              },
            },
            { status: 400 },
          )
        nextPlanIndex += 1
        const callId = id("rtc_scripted_")
        const record = yield* Ref.make<ScriptedRealtimeCall>({
          callId,
          path: new URL(request.url, "http://scripted").pathname,
          authorization: header(request, "authorization"),
          accountId: header(request, "chatgpt-account-id"),
          offer,
          session,
          sideband: null,
          received: [],
          toolOutputs: [],
          ended: false,
          hungUp: false,
        })
        yield* Ref.update(states, (current) => [
          ...current,
          { callId, plan, record },
        ])
        return HttpServerResponse.text(plan.answer, {
          status: 201,
          contentType: "application/sdp",
          headers: { location: `/v1/realtime/calls/${callId}` },
        })
      }).pipe(
        Effect.catch((cause) =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              {
                error: {
                  type: "invalid_request_error",
                  message: String(cause),
                },
              },
              { status: 400 },
            ),
          ),
        ),
      )

    const sideband = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.scoped(
        Effect.gen(function* () {
          const callId = new URL(
            request.url,
            "http://scripted",
          ).searchParams.get("call_id")
          const state = (yield* Ref.get(states)).find(
            (candidate) => candidate.callId === callId,
          )
          const socket = yield* request.upgrade
          const { write } = yield* socket.writer
          if (state === undefined) {
            yield* write(new Socket.CloseEvent(4004, "unknown call"))
            return HttpServerResponse.empty()
          }
          yield* Ref.update(state.record, (call) => ({
            ...call,
            sideband: {
              authorization: header(request, "authorization"),
              accountId: header(request, "chatgpt-account-id"),
            },
          }))
          const arrivals = yield* Queue.unbounded<ScriptedCallClientEvent>()
          const configured = yield* Deferred.make<void>()
          const send = (
            event:
              | RealtimeServerEvent
              | SessionCreatedEvent
              | {
                  readonly type: "session.updated"
                  readonly event_id: string
                  readonly session: { readonly [key: string]: Schema.Json }
                },
          ) => write(JSON.stringify(event))
          const now = yield* Clock.currentTimeMillis
          const created: SessionCreatedEvent & {
            readonly session: Pick<RealtimeSession, "id" | "expires_at">
          } = {
            event_id: id("event_scripted_"),
            type: "session.created",
            session: {
              type: "realtime",
              id: id("sess_scripted_"),
              expires_at:
                Math.floor(now / 1000) + (state.plan.expiresInSeconds ?? 3600),
            },
          }
          yield* send(created)
          const respond = (
            items: ReadonlyArray<
              | ResponseAudioTranscriptDoneEvent
              | ResponseFunctionCallArgumentsDoneEvent
              | ResponseFunctionCallArgumentsDeltaEvent
              | ResponseOutputItemAddedEvent
              | ResponseTextDoneEvent
            >,
            responseId: string,
          ) =>
            Effect.gen(function* () {
              for (const item of items) yield* send(item)
              const done: ResponseDoneEvent = {
                event_id: id("event_scripted_"),
                type: "response.done",
                response: {
                  id: responseId,
                  object: "realtime.response",
                  status: "completed",
                  usage: usage(),
                },
              }
              yield* send(done)
            })
          const passedOver: Array<ScriptedCallClientEvent> = []
          const awaitArrival = (
            accept: (
              event: ScriptedCallClientEvent,
            ) => Option.Option<ScriptedCallClientEvent>,
          ): Effect.Effect<ScriptedCallClientEvent> =>
            Queue.take(arrivals).pipe(
              Effect.flatMap((event) =>
                Option.match(accept(event), {
                  onNone: () => {
                    passedOver.push(event)
                    return awaitArrival(accept)
                  },
                  onSome: Effect.succeed,
                }),
              ),
            )
          const next = (
            accept: (
              event: ScriptedCallClientEvent,
            ) => Option.Option<ScriptedCallClientEvent>,
          ): Effect.Effect<ScriptedCallClientEvent> =>
            Effect.suspend(() => {
              const index = passedOver.findIndex((event) =>
                Option.isSome(accept(event)),
              )
              const [found] = index === -1 ? [] : passedOver.splice(index, 1)
              return found === undefined
                ? awaitArrival(accept)
                : Effect.succeed(found)
            })
          const step = (scripted: ScriptedCallStep) =>
            Effect.gen(function* () {
              if ("person" in scripted) {
                const heard: ConversationItemInputAudioTranscriptionCompletedEvent =
                  {
                    event_id: id("event_scripted_"),
                    type: "conversation.item.input_audio_transcription.completed",
                    item_id: id("item_scripted_"),
                    content_index: 0,
                    transcript: scripted.person,
                    usage: { type: "duration", seconds: 1 },
                  }
                if (scripted.duplicated === true)
                  yield* send({ ...heard, event_id: id("event_scripted_") })
                return yield* send(heard)
              }
              if ("say" in scripted) {
                const responseId = id("resp_scripted_")
                return yield* respond(
                  [
                    {
                      event_id: id("event_scripted_"),
                      type: "response.output_audio_transcript.done",
                      item_id: id("item_scripted_"),
                      output_index: 0,
                      content_index: 0,
                      response_id: responseId,
                      transcript: scripted.say,
                    },
                  ],
                  responseId,
                )
              }
              if ("tool" in scripted) {
                const responseId = id("resp_scripted_")
                const toolCallId = id("call_scripted_")
                const itemId = id("item_scripted_")
                const toolName = declaredToolName(
                  (yield* Ref.get(state.record)).session,
                  scripted.tool,
                )
                yield* respond(
                  [
                    {
                      event_id: id("event_scripted_"),
                      type: "response.output_item.added",
                      output_index: 0,
                      response_id: responseId,
                      item: {
                        id: itemId,
                        type: "function_call",
                        status: "in_progress",
                        call_id: toolCallId,
                        name: toolName,
                        arguments: "",
                      },
                    },
                    {
                      event_id: id("event_scripted_"),
                      type: "response.function_call_arguments.delta",
                      item_id: itemId,
                      output_index: 0,
                      response_id: responseId,
                      call_id: toolCallId,
                      delta: JSON.stringify(scripted.input),
                    },
                    {
                      event_id: id("event_scripted_"),
                      type: "response.function_call_arguments.done",
                      item_id: itemId,
                      output_index: 0,
                      response_id: responseId,
                      call_id: toolCallId,
                      name: toolName,
                      arguments: JSON.stringify(scripted.input),
                    },
                  ],
                  responseId,
                )
                const answered = yield* next((event) =>
                  Schema.decodeUnknownOption(ItemCreateSchema)(event).pipe(
                    Option.filter(
                      (created) =>
                        created.item.type === "function_call_output" &&
                        created.item.call_id === toolCallId,
                    ),
                    Option.as(event),
                  ),
                )
                const output = Schema.decodeUnknownOption(ItemCreateSchema)(
                  answered,
                ).pipe(
                  Option.flatMap((created) =>
                    created.item.type === "function_call_output"
                      ? Option.some(created.item.output)
                      : Option.none(),
                  ),
                  Option.getOrElse(() => ""),
                )
                return yield* Ref.update(state.record, (call) => ({
                  ...call,
                  toolOutputs: [
                    ...call.toolOutputs,
                    { callId: toolCallId, name: toolName, output },
                  ],
                }))
              }
              if ("heard" in scripted) {
                yield* next((event) =>
                  Schema.decodeUnknownOption(ItemCreateSchema)(event).pipe(
                    Option.filter(
                      (created) =>
                        created.item.type === "message" &&
                        created.item.content.some(
                          (part) =>
                            part.text?.includes(scripted.heard) === true,
                        ),
                    ),
                    Option.as(event),
                  ),
                )
                return yield* Effect.void
              }
              if ("summarize" in scripted) {
                yield* next((event) =>
                  Schema.decodeUnknownOption(TextResponseSchema)(event).pipe(
                    Option.as(event),
                  ),
                )
                const responseId = id("resp_scripted_")
                return yield* respond(
                  [
                    {
                      event_id: id("event_scripted_"),
                      type: "response.output_text.done",
                      item_id: id("item_scripted_"),
                      output_index: 0,
                      content_index: 0,
                      response_id: responseId,
                      text: scripted.summarize,
                    },
                  ],
                  responseId,
                )
              }
              yield* Ref.update(state.record, (call) => ({
                ...call,
                ended: true,
              }))
              yield* write(new Socket.CloseEvent(1000, "call ended"))
              return yield* Effect.void
            })
          const script = yield* Deferred.await(configured).pipe(
            Effect.andThen(Effect.forEach(state.plan.steps, step)),
            Effect.forkScoped,
          )
          yield* runSocketString(socket, (message) =>
            Effect.gen(function* () {
              const event =
                yield* Schema.decodeUnknownEffect(ClientEventSchema)(message)
              yield* Ref.update(state.record, (call) => ({
                ...call,
                received: [...call.received, event],
              }))
              if (event.type === "session.update") {
                const session = yield* Schema.decodeUnknownEffect(
                  Schema.Struct({ session: JsonObjectSchema }),
                )(event)
                yield* Ref.update(state.record, (call) => ({
                  ...call,
                  session: { ...call.session, ...session.session },
                }))
                yield* send({
                  event_id: id("event_scripted_"),
                  type: "session.updated",
                  session: { ...session.session, type: "realtime" },
                })
                yield* Deferred.succeed(configured, undefined)
                return
              }
              yield* Queue.offer(arrivals, event)
            }).pipe(Effect.ignore),
          ).pipe(Effect.ignore)
          yield* Fiber.interrupt(script)
          return HttpServerResponse.empty()
        }),
      )

    const hangUp = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const callId = new URL(request.url, "http://scripted").pathname
          .split("/")
          .at(-2)
        const state = (yield* Ref.get(states)).find(
          (candidate) => candidate.callId === callId,
        )
        if (state === undefined)
          return HttpServerResponse.jsonUnsafe(
            { error: { type: "not_found", message: "No such call." } },
            { status: 404 },
          )
        yield* Ref.update(state.record, (call) => ({ ...call, hungUp: true }))
        return HttpServerResponse.empty({ status: 200 })
      })

    const routes = Layer.mergeAll(
      HttpRouter.add("POST", "/v1/realtime/calls/:callId/hangup", hangUp),
      HttpRouter.add("POST", "/v1/realtime/calls", createCall),
      HttpRouter.add("GET", "/v1/realtime", sideband),
    )
    const context = yield* Layer.build(
      HttpRouter.serve(routes, {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
        Layer.provideMerge(
          BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }),
        ),
      ),
    )
    const address = Context.get(context, HttpServer.HttpServer).address
    if (!NetAddress.isInetAddress(address))
      return yield* new ScriptedModelServerError({
        message: "The scripted realtime call server has no TCP address.",
      })
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      calls: Ref.get(states).pipe(
        Effect.flatMap((current) =>
          Effect.forEach(current, (state) => Ref.get(state.record)),
        ),
      ),
    } satisfies ScriptedRealtimeServer
  })
}
