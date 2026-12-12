import { BunHttpServer } from "@effect/platform-bun"
import { Context, Effect, Layer, Option, Ref, Schema } from "effect"
import {
  HttpRouter,
  HttpServer,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import type { Transcription } from "openai/resources/audio/transcriptions"
import type {
  ConversationItemInputAudioTranscriptionCompletedEvent,
  SessionUpdatedEvent,
} from "openai/resources/realtime/realtime"
import { ScriptedModelServerError } from "#flauxde/server"
import * as Base64 from "effect/encoding/Base64"
import * as NetAddress from "effect/net/NetAddress"
import { runSocketString } from "#flauxde/socket-frames"

export type ScriptedTranscriptionRequest = {
  readonly transport: "http" | "websocket"
  readonly path: string
  readonly authorization: string | null
  readonly accountId: string | null
  readonly model: string | null
  readonly prompt: string | null
  readonly audio: Uint8Array
}

export type ScriptedTranscriptionServer = {
  readonly baseUrl: string
  readonly requests: Effect.Effect<ReadonlyArray<ScriptedTranscriptionRequest>>
}

const WebRequestSchema = Schema.instanceOf(Request)
const BlobSchema = Schema.instanceOf(Blob)
const TRANSCRIPTION_MAX_BODY_BYTES = 32 * 1024 * 1024
const MAX_REALTIME_AUDIO_BYTES = 32 * 1024 * 1024

function assertWithinBodyLimit(
  request: HttpServerRequest.HttpServerRequest,
  maxBytes: number,
) {
  const lengthHeader = request.headers["content-length"]
  if (lengthHeader !== undefined) {
    const parsed = Number(lengthHeader)
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return Effect.fail(new Error("Request body exceeds maximum size."))
    }
  }
  return Effect.void
}

const RealtimeTranscriptionSettingsSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
})

const RealtimeClientEventSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("session.update"),
      session: Schema.Struct({
        type: Schema.Literal("transcription"),
        audio: Schema.Struct({
          input: Schema.Struct({
            format: Schema.optional(
              Schema.Struct({
                type: Schema.String,
                rate: Schema.optional(Schema.Number),
              }),
            ),
            transcription: RealtimeTranscriptionSettingsSchema,
          }),
        }),
      }),
    }),
    Schema.Struct({
      type: Schema.Literal("input_audio_buffer.append"),
      audio: Schema.String,
    }),
    Schema.Struct({ type: Schema.Literal("input_audio_buffer.commit") }),
  ]),
)

function header(
  request: HttpServerRequest.HttpServerRequest,
  name: string,
): string | null {
  return request.headers[name] ?? null
}

function formString(form: FormData, name: string): string | null {
  const value = form.get(name)
  return typeof value === "string" ? value : null
}

function concatenate(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  const joined = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.byteLength, 0),
  )
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return joined
}

const FileSchema = Schema.instanceOf(File)

function ascii(bytes: Uint8Array, from: number, length: number) {
  return String.fromCharCode(...bytes.subarray(from, from + length))
}

function wavHeard(bytes: Uint8Array, name: string) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 12
  let format: string | null = null
  let rate = 0
  let channels = 0
  let bits = 0
  let dataBytes = 0
  while (at + 8 <= bytes.byteLength) {
    const id = ascii(bytes, at, 4)
    const size = view.getUint32(at + 4, true)
    if (id === "fmt " && at + 24 <= bytes.byteLength) {
      format =
        view.getUint16(at + 8, true) === 1
          ? "PCM"
          : `format ${view.getUint16(at + 8, true)}`
      channels = view.getUint16(at + 10, true)
      rate = view.getUint32(at + 12, true)
      bits = view.getUint16(at + 22, true)
    }
    if (id === "data") dataBytes = size
    at += 8 + size + (size % 2)
  }
  const frames =
    channels > 0 && bits > 0 ? dataBytes / (channels * (bits / 8)) : 0
  const millis = rate > 0 ? Math.round((frames / rate) * 1000) : 0
  return `heard ${name}: ${format ?? "unknown"} WAV, ${rate} Hz, ${channels === 1 ? "mono" : `${channels} channels`}, ${bits}-bit, ${millis} ms`
}

function heardIn(bytes: Uint8Array, name: string) {
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE")
    return wavHeard(bytes, name)
  const words = Option.liftThrowable(() =>
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  )()
  if (Option.isSome(words) && !words.value.includes("\u0000"))
    return words.value.trim()
  return `heard ${name}: ${bytes.byteLength} bytes, starting ${ascii(bytes, 4, 4) === "ftyp" ? "an MP4 box" : ascii(bytes, 0, 4) === "caff" ? "a CAF header" : "with no header it knows"}`
}

export const answerAudioTranscription = (
  request: HttpServerRequest.HttpServerRequest,
) =>
  Effect.gen(function* () {
    yield* assertWithinBodyLimit(request, TRANSCRIPTION_MAX_BODY_BYTES)
    const source = yield* Schema.decodeUnknownEffect(WebRequestSchema)(
      request.source,
    )
    const form = yield* Effect.tryPromise(() => source.formData())
    const file = Schema.decodeUnknownOption(BlobSchema)(form.get("file"))
    if (Option.isSome(file) && file.value.size > TRANSCRIPTION_MAX_BODY_BYTES) {
      return yield* Effect.fail(
        new Error("Uploaded audio exceeds maximum size."),
      )
    }
    const bytes = Option.isSome(file)
      ? new Uint8Array(yield* Effect.tryPromise(() => file.value.arrayBuffer()))
      : new Uint8Array()
    const name = Option.match(file, {
      onNone: () => "audio",
      onSome: (blob) =>
        Schema.decodeUnknownOption(FileSchema)(blob).pipe(
          Option.map((named) => named.name),
          Option.getOrElse(() => "audio"),
        ),
    })
    const reply: Transcription = { text: heardIn(bytes, name) }
    return HttpServerResponse.jsonUnsafe(reply)
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: { message: String(cause) } },
          { status: 400 },
        ),
      ),
    ),
  )

export const answerRealtimeTranscription = (
  request: HttpServerRequest.HttpServerRequest,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const socket = yield* request.upgrade
      const { write } = yield* socket.writer
      const format = yield* Ref.make<{
        readonly type: string
        readonly rate: number | null
      }>({ type: "unstated", rate: null })
      const audioBytes = yield* Ref.make(0)
      let sequence = 0
      const eventId = () => {
        sequence += 1
        return `event_scripted_${sequence}`
      }
      yield* runSocketString(socket, (message) =>
        Effect.gen(function* () {
          const decoded = Schema.decodeUnknownOption(RealtimeClientEventSchema)(
            message,
          )
          if (Option.isNone(decoded)) {
            return yield* write(
              JSON.stringify({
                event_id: eventId(),
                type: "error",
                error: {
                  type: "invalid_request_error",
                  message:
                    "Unsupported or malformed realtime transcription event.",
                },
              }),
            )
          }
          const event = decoded.value
          if (event.type === "session.update") {
            const stated = event.session.audio.input.format
            yield* Ref.set(format, {
              type: stated?.type ?? "unstated",
              rate: stated?.rate ?? null,
            })
            const updated: SessionUpdatedEvent = {
              event_id: eventId(),
              type: "session.updated",
              session: {
                type: "transcription",
                audio: {
                  input: {
                    transcription: event.session.audio.input.transcription,
                  },
                },
              },
            }
            return yield* write(JSON.stringify(updated))
          }
          if (event.type === "input_audio_buffer.append") {
            const chunk = Base64.decode(event.audio)
            if (chunk._tag === "Failure") {
              return yield* write(
                JSON.stringify({
                  event_id: eventId(),
                  type: "error",
                  error: {
                    type: "invalid_request_error",
                    message: "Invalid base64 audio payload.",
                  },
                }),
              )
            }
            const nextBytes =
              (yield* Ref.get(audioBytes)) + chunk.success.byteLength
            if (nextBytes > MAX_REALTIME_AUDIO_BYTES) {
              return yield* write(
                JSON.stringify({
                  event_id: eventId(),
                  type: "error",
                  error: {
                    type: "invalid_request_error",
                    message: "Audio buffer exceeds maximum size.",
                  },
                }),
              )
            }
            return yield* Ref.set(audioBytes, nextBytes)
          }
          const stated = yield* Ref.get(format)
          const bytes = yield* Ref.getAndSet(audioBytes, 0)
          const millis =
            stated.rate === null ||
            !Number.isFinite(stated.rate) ||
            stated.rate <= 0
              ? 0
              : Math.round((bytes / 2 / stated.rate) * 1000)
          const completed: ConversationItemInputAudioTranscriptionCompletedEvent =
            {
              event_id: eventId(),
              type: "conversation.item.input_audio_transcription.completed",
              item_id: "item_scripted_1",
              content_index: 0,
              transcript: `heard ${bytes} bytes of ${stated.type} at ${stated.rate ?? "an unstated rate"} Hz, ${millis} ms of 16-bit mono`,
              usage: { type: "duration", seconds: millis / 1000 },
            }
          return yield* write(JSON.stringify(completed))
        }),
      ).pipe(Effect.ignore)
      return HttpServerResponse.empty()
    }),
  )

export function serveScriptedTranscription(options: {
  readonly transcript: string
}) {
  return Effect.gen(function* () {
    const recorded = yield* Ref.make<
      ReadonlyArray<ScriptedTranscriptionRequest>
    >([])
    const record = (entry: ScriptedTranscriptionRequest) =>
      Ref.update(recorded, (current) => [...current, entry])

    const transcribeFile = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        yield* assertWithinBodyLimit(request, TRANSCRIPTION_MAX_BODY_BYTES)
        const source = yield* Schema.decodeUnknownEffect(WebRequestSchema)(
          request.source,
        )
        const form = yield* Effect.tryPromise(() => source.formData())
        const file = Schema.decodeUnknownOption(BlobSchema)(form.get("file"))
        if (
          Option.isSome(file) &&
          file.value.size > TRANSCRIPTION_MAX_BODY_BYTES
        ) {
          return yield* Effect.fail(
            new Error("Uploaded audio exceeds maximum size."),
          )
        }
        const audio = Option.isSome(file)
          ? new Uint8Array(
              yield* Effect.tryPromise(() => file.value.arrayBuffer()),
            )
          : new Uint8Array()
        yield* record({
          transport: "http",
          path: new URL(request.url, "http://scripted").pathname,
          authorization: header(request, "authorization"),
          accountId: header(request, "chatgpt-account-id"),
          model: formString(form, "model"),
          prompt: formString(form, "prompt"),
          audio,
        })
        const reply: Transcription = { text: options.transcript }
        return HttpServerResponse.jsonUnsafe(reply)
      }).pipe(
        Effect.catch((cause) =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              { error: { message: String(cause) } },
              { status: 400 },
            ),
          ),
        ),
      )

    const transcribeRealtime = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.scoped(
        Effect.gen(function* () {
          const socket = yield* request.upgrade
          const { write } = yield* socket.writer
          const session = yield* Ref.make<{
            readonly model: string | null
            readonly prompt: string | null
          }>({ model: null, prompt: null })
          const audio = yield* Ref.make<{
            readonly chunks: ReadonlyArray<Uint8Array>
            readonly bytes: number
          }>({ chunks: [], bytes: 0 })
          let sequence = 0
          const eventId = () => {
            sequence += 1
            return `event_scripted_${sequence}`
          }
          yield* runSocketString(socket, (message) =>
            Effect.gen(function* () {
              const decoded = Schema.decodeUnknownOption(
                RealtimeClientEventSchema,
              )(message)
              if (Option.isNone(decoded)) {
                return yield* write(
                  JSON.stringify({
                    event_id: eventId(),
                    type: "error",
                    error: {
                      type: "invalid_request_error",
                      message:
                        "Unsupported or malformed realtime transcription event.",
                    },
                  }),
                )
              }
              const event = decoded.value
              if (event.type === "session.update") {
                const transcription = event.session.audio.input.transcription
                yield* Ref.set(session, {
                  model: transcription.model ?? null,
                  prompt: transcription.prompt ?? null,
                })
                const updated: SessionUpdatedEvent = {
                  event_id: eventId(),
                  type: "session.updated",
                  session: {
                    type: "transcription",
                    audio: { input: { transcription } },
                  },
                }
                return yield* write(JSON.stringify(updated))
              }
              if (event.type === "input_audio_buffer.append") {
                const chunk = Base64.decode(event.audio)
                if (chunk._tag === "Failure") {
                  return yield* write(
                    JSON.stringify({
                      event_id: eventId(),
                      type: "error",
                      error: {
                        type: "invalid_request_error",
                        message: "Invalid base64 audio payload.",
                      },
                    }),
                  )
                }
                const current = yield* Ref.get(audio)
                if (
                  current.bytes + chunk.success.byteLength >
                  MAX_REALTIME_AUDIO_BYTES
                ) {
                  return yield* write(
                    JSON.stringify({
                      event_id: eventId(),
                      type: "error",
                      error: {
                        type: "invalid_request_error",
                        message: "Audio buffer exceeds maximum size.",
                      },
                    }),
                  )
                }
                return yield* Ref.set(audio, {
                  chunks: [...current.chunks, chunk.success],
                  bytes: current.bytes + chunk.success.byteLength,
                })
              }
              const settings = yield* Ref.get(session)
              const buffered = yield* Ref.getAndSet(audio, {
                chunks: [],
                bytes: 0,
              })
              yield* record({
                transport: "websocket",
                path: new URL(request.url, "http://scripted").pathname,
                authorization: header(request, "authorization"),
                accountId: header(request, "chatgpt-account-id"),
                model: settings.model,
                prompt: settings.prompt,
                audio: concatenate(buffered.chunks),
              })
              const completed: ConversationItemInputAudioTranscriptionCompletedEvent =
                {
                  event_id: eventId(),
                  type: "conversation.item.input_audio_transcription.completed",
                  item_id: "item_scripted_1",
                  content_index: 0,
                  transcript: options.transcript,
                  usage: { type: "duration", seconds: 1 },
                }
              return yield* write(JSON.stringify(completed))
            }),
          ).pipe(Effect.ignore)
          return HttpServerResponse.empty()
        }),
      )

    const routes = Layer.mergeAll(
      HttpRouter.add("POST", "/v1/audio/transcriptions", transcribeFile),
      HttpRouter.add("GET", "/v1/realtime", transcribeRealtime),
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
        message: "The scripted transcription server has no TCP address.",
      })
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      requests: Ref.get(recorded),
    } satisfies ScriptedTranscriptionServer
  })
}
