import { Effect, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { API_CLIENT_MAX_RESPONSE_BYTES } from "@outer/api-client"
import { CONTRACT_DIGEST_HEADER } from "@outer/gate/contracts/contract-revision"
import {
  CommandSchema,
  DriverError,
  driverError,
  RefusalSchema,
  type DriverCommand,
} from "#environment-driver/contracts"

const REQUEST_BOUND_MS = 30_000
const DRIVER_COMMAND_BOUND_MS = 1_810_000

export function requestJson(input: {
  readonly url: string
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  readonly body?: Schema.Json
  readonly headers?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly waitedFor?: string
  readonly tls?:
    | { readonly ca: string; readonly serverName: string }
    | undefined
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      let request = HttpClientRequest.make(input.method ?? "GET")(
        input.url,
      ).pipe(HttpClientRequest.setHeaders(input.headers ?? {}))
      if (input.body !== undefined)
        request = request.pipe(
          HttpClientRequest.bodyText(
            JSON.stringify(input.body),
            "application/json",
          ),
        )
      const requestOptions: BunFetchRequestInit = {
        redirect: "error",
        credentials: "omit",
        timeout: false,
      }
      if (input.tls !== undefined) requestOptions.tls = input.tls
      const response = yield* client
        .execute(request)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, requestOptions),
        )
      let size = 0
      const chunks: Uint8Array[] = []
      yield* response.stream.pipe(
        Stream.runForEach((chunk) =>
          Effect.gen(function* () {
            size += chunk.byteLength
            if (size > API_CLIENT_MAX_RESPONSE_BYTES)
              return yield* driverError(
                "limit_exceeded",
                "The response exceeds the API client's 16 MiB response bound.",
              )
            chunks.push(chunk)
            return yield* Effect.void
          }),
        ),
      )
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      const body = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Json),
      )(new TextDecoder().decode(bytes))
      return {
        status: response.status,
        body,
        correlationId: response.headers["x-request-id"] ?? null,
        contractDigest: response.headers[CONTRACT_DIGEST_HEADER] ?? null,
      }
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: `${input.timeoutMs ?? REQUEST_BOUND_MS} millis`,
      orElse: () =>
        driverError(
          "deadline_exceeded",
          `${input.waitedFor ?? `${input.method ?? "GET"} ${new URL(input.url).pathname}`} did not answer within ${input.timeoutMs ?? REQUEST_BOUND_MS} ms, its bound.`,
        ),
    }),
  )
}

export const HandleSchema = Schema.Struct({
  origin: Schema.NonEmptyString,
  token: Schema.NonEmptyString,
  environmentId: Schema.NonEmptyString,
})
export type DriverHandle = typeof HandleSchema.Type
export const parseHandle = (text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(HandleSchema))(text).pipe(
    Effect.flatMap((handle) =>
      Effect.gen(function* () {
        const origin = yield* Effect.try(() => new URL(handle.origin))
        return origin.protocol === "http:" &&
          origin.hostname === "127.0.0.1" &&
          origin.pathname === "/" &&
          !origin.username &&
          !origin.password &&
          !origin.search &&
          !origin.hash
          ? handle
          : yield* driverError(
              "invalid_input",
              "The driver handle must name a loopback origin.",
            )
      }),
    ),
  )

const ResponseSchema = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), result: Schema.Json }),
  Schema.Struct({
    ok: Schema.Literal(false),
    error: Schema.Struct({
      code: DriverError.fields.code,
      message: Schema.String,
      refusal: Schema.optional(RefusalSchema),
    }),
  }),
])

const DRIVER_CLOSE_BOUND = "10 seconds"

function driverClosed(origin: string) {
  return Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const listening = client.get(`${origin}/commands`).pipe(
      Effect.scoped,
      Effect.as(true),
      Effect.timeoutOrElse({
        duration: "1 second",
        orElse: () => Effect.succeed(true),
      }),
      Effect.catch(() => Effect.succeed(false)),
    )
    while (yield* listening) yield* Effect.sleep("50 millis")
  }).pipe(
    Effect.timeoutOrElse({
      duration: DRIVER_CLOSE_BOUND,
      orElse: () => Effect.void,
    }),
  )
}

export function invokeDriver(handle: DriverHandle, command: DriverCommand) {
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(CommandSchema)(command)
    const response = yield* requestJson({
      url: `${handle.origin}/commands`,
      method: "POST",
      headers: {
        authorization: `Bearer ${handle.token}`,
        "x-outer-environment": handle.environmentId,
      },
      body: decoded,
      timeoutMs: DRIVER_COMMAND_BOUND_MS,
      waitedFor: `The environment driver's ${decoded.operation}`,
    })
    const output = yield* Schema.decodeUnknownEffect(ResponseSchema)(
      response.body,
    )
    if (!output.ok) return yield* new DriverError(output.error)
    if (decoded.operation === "env.stop") yield* driverClosed(handle.origin)
    return output.result
  })
}
