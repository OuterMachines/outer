import { CONTRACT_DIGEST_HEADER } from "@outer/gate/contracts/contract-revision"
import { Clock, Context, Effect, Option, Schema, Stream } from "effect"
import {
  FetchHttpClient,
  Headers,
  HttpClient,
  HttpClientRequest,
} from "effect/http"
import { API_CLIENT_MAX_RESPONSE_BYTES } from "#api-client/contracts"
import { ApiClientError, apiClientError } from "#api-client/errors"

export const API_REDACTED_HEADERS = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
] as const

export class ApiBrokerTransport extends Context.Service<
  ApiBrokerTransport,
  {
    readonly proxyUrl: string
    readonly proxyAuthorization: string
    readonly apiSocket?: string
    readonly certificateAuthority: string
    readonly endpoint: string
    readonly attemptId: string
    readonly grantDigest: string
  }
>()("@outer/api-client/ApiBrokerTransport") {}

export function brokerRequest(
  broker: Context.Service.Shape<typeof ApiBrokerTransport> | undefined,
  url: string,
) {
  if (broker === undefined) return { url, headers: {}, init: {} }
  if (broker.apiSocket === undefined)
    return {
      url,
      headers: {},
      init: {
        proxy: broker.proxyUrl,
        tls: { ca: broker.certificateAuthority },
      },
    }
  const throughSocket = new URL(url)
  throughSocket.protocol = "http:"
  return {
    url: throughSocket.href,
    headers: { "proxy-authorization": broker.proxyAuthorization },
    init: { unix: broker.apiSocket },
  }
}

type ApiHttpRequest = {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  readonly url: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
  readonly correlationId: string
}

type ApiResponseChunks = {
  size: number
  readonly chunks: Array<Uint8Array>
}

function emptyResponseChunks(): ApiResponseChunks {
  return { size: 0, chunks: [] }
}

export function apiHttpRequest(input: ApiHttpRequest) {
  return Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Effect.serviceOption(ApiBrokerTransport)
      if (
        Option.isSome(broker) &&
        new URL(input.url).origin !== broker.value.endpoint
      )
        return yield* apiClientError(
          "gateway_mismatch",
          "The protected route does not address this Gateway.",
        )
      const client = yield* HttpClient.HttpClient
      const route = brokerRequest(Option.getOrUndefined(broker), input.url)
      let request = HttpClientRequest.make(input.method)(route.url).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/json",
          ...input.headers,
          ...route.headers,
          "x-request-id": input.correlationId,
        }),
      )
      if (input.body !== undefined)
        request = request.pipe(
          HttpClientRequest.bodyText(input.body, "application/json"),
        )
      const init: BunFetchRequestInit = {
        redirect: "error",
        credentials: "omit",
        timeout: false,
        ...route.init,
      }
      const response = yield* client
        .execute(request)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, init),
          Effect.provideService(
            Headers.CurrentRedactedNames,
            API_REDACTED_HEADERS,
          ),
        )
      if (response.headers["x-request-id"] !== input.correlationId)
        return yield* new ApiClientError({
          code: "correlation_mismatch",
          message:
            "The Gateway did not echo the exact request correlation identity.",
          correlationId: input.correlationId,
          status: response.status,
        })
      const chunks = yield* response.stream.pipe(
        Stream.runFoldEffect(emptyResponseChunks, (state, chunk) => {
          const nextSize = state.size + chunk.byteLength
          if (nextSize > API_CLIENT_MAX_RESPONSE_BYTES)
            return Effect.fail(
              apiClientError(
                "response_too_large",
                "The Gateway response exceeds the client byte limit.",
              ),
            )
          state.chunks.push(chunk)
          state.size = nextSize
          return Effect.succeed(state)
        }),
      )
      const bytes = new Uint8Array(chunks.size)
      let offset = 0
      for (const chunk of chunks.chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      const body = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Json),
      )(new TextDecoder().decode(bytes)).pipe(
        Effect.mapError(() =>
          apiClientError(
            "invalid_output",
            "The Gateway response is not valid JSON.",
          ),
        ),
      )
      return {
        status: response.status,
        body,
        contractDigest: response.headers[CONTRACT_DIGEST_HEADER],
      }
    }),
  ).pipe(
    Effect.mapError((error) =>
      error instanceof ApiClientError
        ? error
        : apiClientError(
            "transport_unavailable",
            "The selected Gateway could not complete the request.",
          ),
    ),
  )
}

export function apiRequestDeadline(milliseconds: number, waitedFor: string) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.timeoutOption(milliseconds),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              apiClientError(
                "deadline_exceeded",
                `${waitedFor} did not answer within ${milliseconds} ms, its bound; no retry was attempted.`,
              ),
            ),
          onSome: Effect.succeed,
        }),
      ),
    )
}

export const apiNow = Clock.currentTimeMillis.pipe(
  Effect.map((now) => new Date(now).toISOString()),
)
