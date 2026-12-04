import type { CredentialProviderOAuthFetch } from "@outer/services/provider-auth"
import { Context, Data, Effect, Ref, Schema, Stream } from "effect"

export const HostOAuthFetch = Context.Reference<CredentialProviderOAuthFetch>(
  "@outer/distro/HostOAuthFetch",
  { defaultValue: () => fetch },
)

type Refusal = "route_refused" | "response_too_large" | "request_too_large"
class HostOAuthHttpError extends Data.TaggedError("HostOAuthHttpError")<{
  readonly reason: Refusal
}> {}

const maximumBytes = 64 * 1024
const isBearerAuthorization = Schema.is(
  Schema.String.check(Schema.isPattern(/^Bearer [^\s]+$/iu)),
)

function routeMatches(routeUrl: string, url: URL) {
  if (routeUrl === url.href) return true
  const route = new URL(routeUrl)
  if (route.origin !== url.origin || url.search.length > 0) return false
  const wanted = route.pathname.split("/")
  const asked = url.pathname.split("/")
  return (
    wanted.length === asked.length &&
    wanted.every((segment, index) => {
      const given = asked[index] ?? ""
      return segment === "*" ? given.length > 0 : segment === given
    })
  )
}

export function makeHostOAuthHttp(input: {
  readonly routes: ReadonlyArray<{
    readonly method: string
    readonly url: string
    readonly sessionAuthorization?: "bearer"
  }>
  readonly signal: AbortSignal
  readonly fetch: CredentialProviderOAuthFetch
}) {
  return Effect.gen(function* () {
    const refusal = yield* Ref.make<Refusal | null>(null)
    const answered = yield* Ref.make<number | null>(null)
    const fail = (reason: Refusal) =>
      Ref.set(refusal, reason).pipe(
        Effect.andThen(Effect.fail(new HostOAuthHttpError({ reason }))),
      )
    const readBody = (
      body: ReadableStream<Uint8Array> | null,
      reason: Refusal,
    ) =>
      Effect.gen(function* () {
        if (!body) return new Uint8Array()
        const buffer = new Uint8Array(maximumBytes)
        const size = yield* Stream.fromReadableStream({
          evaluate: () => body,
          onError: () => new Error("OAuth HTTP body failed."),
        }).pipe(
          Stream.runFoldEffect(
            () => 0,
            (size, chunk) =>
              Effect.gen(function* () {
                if (size + chunk.byteLength > maximumBytes)
                  return yield* fail(reason)
                buffer.set(chunk, size)
                return size + chunk.byteLength
              }),
          ),
        )
        return buffer.slice(0, size)
      })
    const request: CredentialProviderOAuthFetch = (resource, options) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const prepared = yield* Effect.try(
            () => new Request(resource, options),
          )
          const url = yield* Effect.try(() => new URL(prepared.url))
          const route = input.routes.find(
            (route) =>
              route.method === prepared.method && routeMatches(route.url, url),
          )
          const authorization = prepared.headers.get("authorization")
          if (
            url.protocol !== "https:" ||
            url.username ||
            url.password ||
            !route ||
            (authorization !== null &&
              (route.sessionAuthorization !== "bearer" ||
                !isBearerAuthorization(authorization))) ||
            prepared.headers.has("cookie") ||
            prepared.headers.has("proxy-authorization")
          )
            return yield* fail("route_refused")
          const body = yield* readBody(prepared.body, "request_too_large")
          const response = yield* Effect.tryPromise((signal) =>
            input.fetch(prepared.url, {
              method: prepared.method,
              headers: prepared.headers,
              ...(prepared.method === "GET" || prepared.method === "HEAD"
                ? {}
                : { body }),
              redirect: "manual",
              credentials: "omit",
              signal: AbortSignal.any([signal, input.signal, prepared.signal]),
            }),
          )
          if (response.status >= 300 && response.status < 400) {
            yield* Effect.tryPromise(
              () => response.body?.cancel() ?? Promise.resolve(),
            )
            return yield* fail("route_refused")
          }
          yield* Ref.set(answered, response.status)
          const bytes = yield* readBody(response.body, "response_too_large")
          return new Response(bytes, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          })
        }),
        { signal: input.signal },
      )
    return {
      request,
      refusal: Ref.get(refusal),
      answered: Ref.get(answered),
    }
  })
}
