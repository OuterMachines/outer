import { BunHttpServer } from "@effect/platform-bun"
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Layer,
  Ref,
  Schema,
  Stream,
} from "effect"
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import * as NetAddress from "effect/net/NetAddress"

export type CursorModelReply = {
  readonly say: string
  readonly summary?: string
  readonly readPath?: string
  readonly hold?: boolean
  readonly error?: {
    readonly code: "CONVERSATION_TOO_LONG" | "BAD_REQUEST"
    readonly message: string
  }
}

export type CursorModelWire = {
  readonly supports: (path: string) => boolean
  readonly request: (path: string, bytes: Uint8Array) => Schema.Json
  readonly response: (path: string, value: Schema.Json) => Uint8Array
  readonly append: (bytes: Uint8Array) => {
    readonly requestId: string
    readonly message: Schema.Json
  }
  readonly streamId: (bytes: Uint8Array) => Promise<string>
  readonly frames: (
    message: Schema.Json,
    reply: CursorModelReply,
  ) => Promise<ReadonlyArray<Uint8Array>>
}

const RunMessageSchema = Schema.Struct({
  runRequest: Schema.Record(Schema.String, Schema.Json),
})
const ExecMessageSchema = Schema.Struct({
  execClientMessage: Schema.Struct({ id: Schema.Number }),
})

export function serveCursorAgentModel(input: {
  readonly wire: CursorModelWire
  readonly reply: CursorModelReply
}) {
  return Effect.gen(function* () {
    const received = yield* Ref.make<ReadonlyArray<Schema.Json>>([])
    const messages = yield* Ref.make<ReadonlyArray<Schema.Json>>([])
    const paths = yield* Ref.make<ReadonlyArray<string>>([])
    const reply = yield* Ref.make(input.reply)
    const streams = new Map<string, Deferred.Deferred<Schema.Json>>()
    const reads = new Map<string, Deferred.Deferred<Schema.Json>>()
    const ready = (id: string, entries = streams) =>
      Effect.gen(function* () {
        const existing = entries.get(id)
        if (existing !== undefined) return existing
        const pending = yield* Deferred.make<Schema.Json>()
        entries.set(id, pending)
        return pending
      })
    const CURSOR_MAX_BODY_BYTES = 32 * 1024 * 1024
    const bytes = (request: HttpServerRequest.HttpServerRequest) =>
      request.arrayBuffer.pipe(
        Effect.provideService(
          HttpServerRequest.MaxBodySize,
          BigInt(CURSOR_MAX_BODY_BYTES),
        ),
        Effect.map((body) => new Uint8Array(body)),
      )
    const answer = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const path = request.url.split("?")[0] ?? request.url
      yield* Ref.update(paths, (current) => [...current, path])
      if (path === "/auth/exchange_user_api_key")
        return HttpServerResponse.jsonUnsafe({
          accessToken: "scripted-cursor-access",
        })
      if (path === "/v1/models")
        return HttpServerResponse.jsonUnsafe({
          items: [{ id: "default", name: "Scripted Cursor" }],
        })
      if (!input.wire.supports(path))
        return HttpServerResponse.empty({ status: 404 })
      const body = yield* bytes(request)
      if (path === "/aiserver.v1.BidiService/BidiAppend") {
        const append = yield* Effect.try(() => input.wire.append(body))
        yield* Ref.update(messages, (current) => [...current, append.message])
        if (Schema.is(RunMessageSchema)(append.message)) {
          yield* Ref.update(received, (current) => [...current, append.message])
          yield* Deferred.succeed(
            yield* ready(append.requestId),
            append.message,
          )
        }
        if (Schema.is(ExecMessageSchema)(append.message))
          yield* Deferred.succeed(
            yield* ready(append.requestId, reads),
            append.message,
          )
        return HttpServerResponse.uint8Array(input.wire.response(path, {}), {
          contentType: "application/proto",
        })
      }
      if (path === "/agent.v1.AgentService/RunSSE") {
        const id = yield* Effect.tryPromise(() => input.wire.streamId(body))
        const streamReady = yield* ready(id)
        const message = yield* Deferred.await(streamReady).pipe(
          Effect.timeout("10 seconds"),
          Effect.ensuring(
            Effect.sync(() => {
              if (streams.get(id) === streamReady) streams.delete(id)
            }),
          ),
        )
        const plan = yield* Ref.get(reply)
        const frames = yield* Effect.tryPromise(() =>
          input.wire.frames(message, plan),
        )
        const cleanupRead = (pending: Deferred.Deferred<Schema.Json>) =>
          Effect.sync(() => {
            if (reads.get(id) === pending) reads.delete(id)
          })
        const responseStream =
          plan.hold === true
            ? Stream.never
            : plan.readPath === undefined
              ? Stream.fromIterable(frames)
              : Stream.concat(
                  Stream.fromIterable(frames.slice(0, 1)),
                  Stream.unwrap(
                    Effect.gen(function* () {
                      const readReady = yield* ready(id, reads)
                      return yield* Deferred.await(readReady).pipe(
                        Effect.timeout("10 seconds"),
                        Effect.ensuring(cleanupRead(readReady)),
                        Effect.as(Stream.fromIterable(frames.slice(1))),
                      )
                    }),
                  ),
                )
        return HttpServerResponse.stream(responseStream, {
          contentType: "application/connect+proto",
          headers: { "connect-protocol-version": "1" },
        })
      }
      yield* Effect.try(() => input.wire.request(path, body))
      const value: Schema.Json = path.endsWith("/GetUsableModels")
        ? { models: [{ modelId: "default", displayName: "Scripted Cursor" }] }
        : {}
      return HttpServerResponse.uint8Array(
        yield* Effect.try(() => input.wire.response(path, value)),
        { contentType: "application/proto" },
      )
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError("Scripted Cursor route failed", cause).pipe(
              Effect.as(HttpServerResponse.empty({ status: 500 })),
            ),
      ),
    )
    const context = yield* Layer.build(
      HttpRouter.serve(HttpRouter.add("*", "/*", answer), {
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
      return yield* Effect.die("Scripted Cursor has no TCP address.")
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      requests: Ref.get(received),
      messages: Ref.get(messages),
      paths: Ref.get(paths),
      reply: (next: CursorModelReply) => Ref.set(reply, next),
    }
  })
}
