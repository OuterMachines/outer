import { BunFileSystem } from "@effect/platform-bun"
import type { RunnerHostMcpPerform } from "@outer/services/sandbox"
import type {
  PlaceMcpAnswer,
  McpJsonRecord,
} from "#runner-host/place-mcp-servers"
import { Data, Effect, FileSystem, Option, Schema } from "effect"

const REMOTE_MCP_PROTOCOL_VERSION = "2025-06-18"
const REMOTE_MCP_GRANT_HEADER = "x-outer-mcp-grant"

export class RemoteMcpCallError extends Data.TaggedError("RemoteMcpCallError")<{
  readonly message: string
}> {}

type Json = typeof Schema.Json.Type

const JsonRpcIdSchema = Schema.Union([Schema.String, Schema.Number])
const JsonRpcMessageSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.NullOr(JsonRpcIdSchema)),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Json),
  result: Schema.optional(Schema.Json),
  error: Schema.optional(
    Schema.Struct({ code: Schema.Number, message: Schema.String }),
  ),
})
type JsonRpcMessage = typeof JsonRpcMessageSchema.Type
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonRpcMessageSchema),
)
const InitializeResultSchema = Schema.Struct({
  protocolVersion: Schema.String,
})
const RefusalSchema = Schema.fromJsonString(
  Schema.Struct({
    refusal: Schema.String,
    data: Schema.optional(Schema.Struct({ message: Schema.String })),
  }),
)

type RemoteMcpSession = {
  readonly sessionId: string | undefined
  readonly protocolVersion: string
}

type ProxiedRequestInit = RequestInit & {
  readonly proxy: string
  readonly tls: { readonly ca: string | undefined }
}

type OutgoingMessage = {
  readonly jsonrpc: "2.0"
  readonly id?: number | string | null
  readonly method?: string
  readonly params?: Json
  readonly result?: Json
  readonly error?: { readonly code: number; readonly message: string }
}

export type RemoteMcpRequest = RunnerHostMcpPerform & {
  readonly remote: NonNullable<RunnerHostMcpPerform["remote"]>
}

export type RemoteMcpAnswer = (
  method: string,
  params: McpJsonRecord,
) => Promise<PlaceMcpAnswer>

const decodeParams = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json),
)

const INPUT_ROUNDS = 8
const InputRequiredSchema = Schema.Struct({
  resultType: Schema.Literal("input_required"),
  inputRequests: Schema.Record(
    Schema.String,
    Schema.Struct({
      method: Schema.String,
      params: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
  requestState: Schema.optional(Schema.String),
})
const decodeInputRequired = Schema.decodeUnknownOption(InputRequiredSchema)

function failure(message: string) {
  return new RemoteMcpCallError({ message })
}

function messageOf(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

function eventData(event: string) {
  return event
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
}

function proxyRefusal(response: Response) {
  return response.headers.get("x-outer-broker-refusal")
}

export function remoteMcpServers(input: {
  readonly proxy: string | undefined
  readonly authorityFile: string | undefined
}) {
  const { proxy, authorityFile } = input
  const authority =
    authorityFile === undefined
      ? Effect.succeed(undefined)
      : Effect.flatMap(FileSystem.FileSystem, (files) =>
          files.readFileString(authorityFile),
        ).pipe(
          Effect.provide(BunFileSystem.layer),
          Effect.orElseSucceed(() => undefined),
        )
  const sessions = new Map<string, RemoteMcpSession>()
  let sequence = 0
  const nextId = () => {
    sequence += 1
    return sequence
  }
  const send = (
    server: RemoteMcpRequest,
    grant: string,
    message: OutgoingMessage,
    session: RemoteMcpSession | undefined,
    signal: AbortSignal | undefined,
  ) =>
    Effect.gen(function* () {
      if (proxy === undefined)
        return yield* failure(
          `This place has no egress proxy, so it does not reach the remote MCP server ${server.serverId}.`,
        )
      const headers = new Headers({
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      })
      headers.set(REMOTE_MCP_GRANT_HEADER, grant)
      if (session?.sessionId !== undefined)
        headers.set("mcp-session-id", session.sessionId)
      if (session !== undefined)
        headers.set("mcp-protocol-version", session.protocolVersion)
      const init: ProxiedRequestInit = {
        method: "POST",
        headers,
        body: JSON.stringify(message),
        proxy,
        tls: { ca: yield* authority },
        signal: signal ?? null,
      }
      return yield* Effect.tryPromise({
        try: () => fetch(server.remote.url, init),
        catch: (cause) =>
          failure(
            `The remote MCP server ${server.serverId} was not reached: ${messageOf(cause)}`,
          ),
      })
    })
  const text = (server: RemoteMcpRequest, response: Response) =>
    Effect.tryPromise({
      try: () => response.text(),
      catch: (cause) =>
        failure(
          `The remote MCP server ${server.serverId} stopped answering: ${messageOf(cause)}`,
        ),
    })
  const accepted = (server: RemoteMcpRequest, response: Response) =>
    Effect.gen(function* () {
      const refusal = proxyRefusal(response)
      if (refusal === null && response.status >= 200 && response.status < 300)
        return true
      const body = yield* text(server, response)
      return yield* failure(
        refusal === null
          ? `The remote MCP server ${server.serverId} answered HTTP ${response.status}.`
          : `The egress proxy refused the call to the remote MCP server ${server.serverId}: ${Option.match(
              Schema.decodeUnknownOption(RefusalSchema)(body),
              {
                onNone: () => `${refusal}.`,
                onSome: (decoded) =>
                  decoded.data === undefined
                    ? `${decoded.refusal}.`
                    : `${decoded.refusal}. ${decoded.data.message}`,
              },
            )}`,
      )
    })
  const answerServer = (
    server: RemoteMcpRequest,
    message: JsonRpcMessage,
    session: RemoteMcpSession,
    answer: RemoteMcpAnswer,
    signal: AbortSignal | undefined,
  ) =>
    Effect.gen(function* () {
      const id = message.id ?? null
      const method = message.method ?? ""
      const answered: PlaceMcpAnswer =
        method === "ping"
          ? { ok: true, result: {} }
          : yield* Effect.tryPromise(() =>
              answer(
                method,
                Option.getOrElse(decodeParams(message.params), () => ({})),
              ),
            ).pipe(
              Effect.orElseSucceed(
                (): PlaceMcpAnswer => ({
                  ok: false,
                  code: "unavailable",
                  message: `Outer did not answer ${method}.`,
                }),
              ),
            )
      const reply: OutgoingMessage = answered.ok
        ? { jsonrpc: "2.0", id, result: answered.result }
        : {
            jsonrpc: "2.0",
            id,
            error: { code: -32600, message: answered.message },
          }
      const response = yield* send(
        server,
        server.remote.session,
        reply,
        session,
        signal,
      )
      yield* accepted(server, response)
      yield* text(server, response)
    })
  const answered = (
    server: RemoteMcpRequest,
    response: Response,
    id: number,
    session: RemoteMcpSession | undefined,
    answer: RemoteMcpAnswer | undefined,
    signal: AbortSignal | undefined,
  ) =>
    Effect.gen(function* () {
      yield* accepted(server, response)
      const unanswered = failure(
        `The remote MCP server ${server.serverId} sent no answer to its request.`,
      )
      const outcome = (message: JsonRpcMessage) =>
        message.error === undefined
          ? Effect.succeed(message.result ?? null)
          : Effect.fail(
              failure(
                `The remote MCP server ${server.serverId} refused the request: ${message.error.message}`,
              ),
            )
      if (
        !(response.headers.get("content-type") ?? "").includes(
          "text/event-stream",
        )
      ) {
        const message = decodeMessage(yield* text(server, response))
        if (Option.isNone(message) || message.value.id !== id)
          return yield* unanswered
        return yield* outcome(message.value)
      }
      if (response.body === null) return yield* unanswered
      const MAX_SSE_BUFFER_CHARS = 16 * 1024 * 1024
      return yield* Effect.acquireUseRelease(
        Effect.sync(() =>
          response.body!.pipeThrough(new TextDecoderStream()).getReader(),
        ),
        (reader) =>
          Effect.gen(function* () {
            let buffered = ""
            for (;;) {
              const chunk = yield* Effect.tryPromise({
                try: () => reader.read(),
                catch: (cause) =>
                  failure(
                    `The remote MCP server ${server.serverId} stopped answering: ${messageOf(cause)}`,
                  ),
              })
              if (chunk.done) return yield* unanswered
              buffered += chunk.value
              if (buffered.length > MAX_SSE_BUFFER_CHARS)
                return yield* failure(
                  `The remote MCP server ${server.serverId} sent an event larger than the buffer limit.`,
                )
              const events = buffered.split(/\r?\n\r?\n/u)
              buffered = events.pop() ?? ""
              for (const event of events) {
                const message = decodeMessage(eventData(event))
                if (Option.isNone(message)) continue
                if (message.value.method === undefined) {
                  if (message.value.id !== id) continue
                  return yield* outcome(message.value)
                }
                if (
                  message.value.id !== undefined &&
                  session !== undefined &&
                  answer !== undefined
                )
                  yield* answerServer(
                    server,
                    message.value,
                    session,
                    answer,
                    signal,
                  )
              }
            }
          }),
        (reader) =>
          Effect.promise(() => reader.cancel().catch(() => undefined)),
      )
    })
  const open = (server: RemoteMcpRequest, signal: AbortSignal | undefined) =>
    Effect.gen(function* () {
      const initialize = Effect.gen(function* () {
        const id = nextId()
        const response = yield* send(
          server,
          server.remote.session,
          {
            jsonrpc: "2.0",
            id,
            method: "initialize",
            params: {
              protocolVersion: REMOTE_MCP_PROTOCOL_VERSION,
              capabilities: { elicitation: { form: {} } },
              clientInfo: { name: "outer", version: "1.0.0" },
            },
          },
          undefined,
          signal,
        )
        return { id, response }
      })
      const first = yield* initialize
      const { id, response } =
        first.response.status === 401 && proxyRefusal(first.response) === null
          ? yield* text(server, first.response).pipe(Effect.andThen(initialize))
          : first
      const result = yield* Schema.decodeUnknownEffect(InitializeResultSchema)(
        yield* answered(server, response, id, undefined, undefined, signal),
      ).pipe(
        Effect.mapError(() =>
          failure(
            `The remote MCP server ${server.serverId} answered initialize without a protocol version.`,
          ),
        ),
      )
      const opened = {
        sessionId: response.headers.get("mcp-session-id") ?? undefined,
        protocolVersion: result.protocolVersion,
      }
      const initialized = yield* send(
        server,
        server.remote.session,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        opened,
        signal,
      )
      yield* accepted(server, initialized)
      yield* text(server, initialized)
      sessions.set(`${server.serverId}\u0000${server.remote.url}`, opened)
      return opened
    })
  const callOnce = (
    request: RemoteMcpRequest,
    params: Json | undefined,
    answer: RemoteMcpAnswer,
    signal: AbortSignal | undefined,
  ) =>
    Effect.gen(function* () {
      const key = `${request.serverId}\u0000${request.remote.url}`
      let session = sessions.get(key) ?? (yield* open(request, signal))
      for (let tried = 0; ; tried += 1) {
        const id = nextId()
        const response = yield* send(
          request,
          request.remote.grant,
          {
            jsonrpc: "2.0",
            id,
            method: request.method,
            ...(params === undefined ? {} : { params }),
          },
          session,
          signal,
        )
        const retry =
          tried === 0 &&
          proxyRefusal(response) === null &&
          (response.status === 401 ||
            (response.status === 404 && session.sessionId !== undefined))
        if (!retry)
          return yield* answered(request, response, id, session, answer, signal)
        yield* text(request, response)
        sessions.delete(key)
        session = yield* open(request, signal)
      }
    })
  return {
    perform: (
      request: RemoteMcpRequest,
      answer: RemoteMcpAnswer,
      signal: AbortSignal | undefined,
    ) =>
      Effect.gen(function* () {
        const params = request.params
        let result = yield* callOnce(request, params, answer, signal)
        const responses: Record<string, Json> = {}
        for (let round = 0; round < INPUT_ROUNDS; round += 1) {
          const asked = decodeInputRequired(result)
          if (Option.isNone(asked)) return result
          for (const [name, input] of Object.entries(asked.value.inputRequests))
            responses[name] =
              input.method === "elicitation/create"
                ? yield* Effect.tryPromise(() =>
                    answer(input.method, input.params ?? {}),
                  ).pipe(
                    Effect.map(
                      (answered): Json =>
                        answered.ok ? answered.result : { action: "cancel" },
                    ),
                    Effect.orElseSucceed((): Json => ({ action: "cancel" })),
                  )
                : { action: "cancel" }
          result = yield* callOnce(
            request,
            {
              ...Option.getOrElse(
                decodeParams(params),
                (): Record<string, Json> => ({}),
              ),
              ...(asked.value.requestState === undefined
                ? {}
                : { requestState: asked.value.requestState }),
              inputResponses: { ...responses },
            },
            answer,
            signal,
          )
        }
        return yield* failure(
          `The remote MCP server ${request.serverId} kept asking for input, so the call was stopped.`,
        )
      }),
  }
}
