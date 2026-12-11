import { Buffer } from "node:buffer"
import type { IncomingHttpHeaders } from "node:http"
import { Readable } from "node:stream"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"
import {
  Agent as UndiciAgentRuntime,
  buildConnector as buildUndiciConnector,
  request as undiciRequest,
  type Agent as UndiciAgent,
} from "undici/index.js"
import { WebSocket as WsWebSocket } from "ws"
import type { HostWebSocketConstructor } from "#outer/model-egress/session"

const HttpMethodSchema = Schema.Literals([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "DELETE",
  "CONNECT",
  "OPTIONS",
  "TRACE",
  "PATCH",
])
const NodeReadableStreamSchema = Schema.declare(
  (input: unknown): input is Parameters<typeof Readable.fromWeb>[0] =>
    input instanceof ReadableStream,
)
const ResponseReadableStreamSchema = Schema.declare(
  (input: unknown): input is ReadableStream<Uint8Array> =>
    input instanceof ReadableStream,
)
const HostWebSocketConstructorSchema = Schema.declare(
  (input: unknown): input is HostWebSocketConstructor =>
    Predicate.isFunction(input),
)

export function hostWebSocketFactory(
  route: (
    url: string,
    headers: Readonly<Record<string, string>>,
    taskId?: string,
  ) => {
    readonly url: string
    readonly headers: Readonly<Record<string, string>>
  } = (url, headers) => ({ url, headers }),
): HostWebSocketConstructor {
  return Schema.decodeUnknownSync(HostWebSocketConstructorSchema)(
    class extends WsWebSocket {
      constructor(
        url: string,
        options: {
          readonly headers?: Record<string, string>
          readonly protocols?: ReadonlyArray<string>
          readonly taskId?: string
        },
      ) {
        const routed = route(url, options.headers ?? {}, options.taskId)
        super(
          routed.url,
          options.protocols ? [...options.protocols] : undefined,
          { headers: { ...routed.headers } },
        )
      }
    },
  )
}

function unixSocketConnector(
  socketPath: string,
): import("undici/index.js").buildConnector.connector {
  const connect = buildUndiciConnector({ socketPath })
  return (options, callback) =>
    connect(options, (error, socket) => {
      if (error) {
        callback(error, null)
        return
      }
      Object.defineProperty(socket, "setTypeOfService", { value: undefined })
      callback(null, socket)
    })
}

export type AuthorizedModelEgressFetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>

export interface AuthorizedModelEgressConnectionAuthority {
  readonly partitionKey: string
  readonly credentialLineageKey?: string
  readonly unixSocketPath?: string
  readonly taskId?: string
}

export interface AuthorizedModelEgressConnectionPoolApi {
  readonly fetch: (
    input: string | URL,
    init?: RequestInit,
    authority?: AuthorizedModelEgressConnectionAuthority,
  ) => Promise<Response>
  readonly websocketFactory?: HostWebSocketConstructor
  readonly now?: () => Date
}

export class AuthorizedModelEgressConnectionPool extends EffectContext.Service<
  AuthorizedModelEgressConnectionPool,
  AuthorizedModelEgressConnectionPoolApi
>()("@outer/distro/AuthorizedModelEgressConnectionPool") {}

function responseHeaders(input: IncomingHttpHeaders): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(input)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item)
    } else if (value !== undefined) {
      headers.append(name, value)
    }
  }
  return headers
}

type NormalizedRequestBody =
  | {
      readonly kind: "finite"
      readonly bytes: Buffer
    }
  | {
      readonly kind: "stream"
      readonly stream: Readable
    }

async function normalizeRequestBody(
  body: BodyInit | null | undefined,
): Promise<NormalizedRequestBody> {
  if (body === undefined || body === null) {
    return { kind: "finite", bytes: Buffer.alloc(0) }
  }
  if (body instanceof ReadableStream) {
    return {
      kind: "stream",
      stream: Readable.fromWeb(
        Schema.decodeUnknownSync(NodeReadableStreamSchema)(body),
      ),
    }
  }
  if (body instanceof Blob) {
    return {
      kind: "finite",
      bytes: Buffer.from(new Uint8Array(await body.arrayBuffer())),
    }
  }
  if (body instanceof URLSearchParams) {
    return { kind: "finite", bytes: Buffer.from(body.toString()) }
  }
  if (typeof body === "string") {
    return { kind: "finite", bytes: Buffer.from(body) }
  }
  if (body instanceof ArrayBuffer) {
    return { kind: "finite", bytes: Buffer.from(new Uint8Array(body)) }
  }
  if (ArrayBuffer.isView(body)) {
    return {
      kind: "finite",
      bytes: Buffer.from(
        new Uint8Array(body.buffer, body.byteOffset, body.byteLength),
      ),
    }
  }
  throw new TypeError("Unsupported model request body.")
}

function hostObservedRequestHeaders(
  body: NormalizedRequestBody,
  init?: RequestInit,
) {
  const headers = new Headers(init?.headers)
  headers.delete("transfer-encoding")
  if (body.kind === "stream") {
    headers.delete("content-length")
  } else {
    headers.set("content-length", String(body.bytes.byteLength))
  }
  return Object.fromEntries(headers.entries())
}

async function pooledHttpFetch(input: {
  readonly request: string | URL
  readonly init?: RequestInit
  readonly dispatcherAtDispatch: () => UndiciAgent
}): Promise<Response> {
  const url = new URL(input.request)
  const method = Schema.decodeUnknownSync(HttpMethodSchema)(
    (input.init?.method ?? "GET").toUpperCase(),
  )
  const body = await normalizeRequestBody(input.init?.body)
  const observedHeaders = hostObservedRequestHeaders(body, input.init)
  const requestBody =
    body.kind === "stream"
      ? body.stream
      : input.init?.body === undefined || input.init.body === null
        ? null
        : body.bytes
  const response = await undiciRequest(url, {
    method,
    headers: observedHeaders,
    body: requestBody,
    signal: input.init?.signal ?? undefined,
    dispatcher: input.dispatcherAtDispatch(),
  })
  if (method === "HEAD") {
    await response.body.dump()
    return new Response(null, {
      status: response.statusCode,
      statusText: response.statusText,
      headers: responseHeaders(response.headers),
    })
  }
  return new Response(
    Schema.decodeUnknownSync(ResponseReadableStreamSchema)(
      Readable.toWeb(response.body),
    ),
    {
      status: response.statusCode,
      statusText: response.statusText,
      headers: responseHeaders(response.headers),
    },
  )
}

const ownedConnectionPoolLayer = Layer.effect(
  AuthorizedModelEgressConnectionPool,
  Effect.acquireRelease(
    Effect.sync(() => {
      const agents = new Map<
        string,
        { readonly binding: string; readonly dispatcher: UndiciAgent }
      >()
      const currentBindingByLineage = new Map<string, string>()
      const retiredBindings = new Set<string>()
      const retiring = new Set<UndiciAgent>()
      const rememberRetiredBinding = (binding: string) => {
        retiredBindings.add(binding)
        if (retiredBindings.size > 512) {
          const oldest = retiredBindings.values().next().value
          if (oldest !== undefined) retiredBindings.delete(oldest)
        }
      }
      const retireBinding = (binding: string) => {
        rememberRetiredBinding(binding)
        for (const [key, entry] of agents) {
          if (entry.binding !== binding) continue
          agents.delete(key)
          retiring.add(entry.dispatcher)
          void entry.dispatcher
            .close()
            .catch(() => undefined)
            .finally(() => retiring.delete(entry.dispatcher))
        }
      }
      const agentFor = (
        authority?: AuthorizedModelEgressConnectionAuthority,
      ) => {
        const binding = authority?.partitionKey ?? "model-egress:unpartitioned"
        const lineage = authority?.credentialLineageKey
        if (lineage !== undefined) {
          const current = currentBindingByLineage.get(lineage)
          if (current !== undefined && current !== binding) {
            if (!retiredBindings.has(binding)) {
              retireBinding(current)
              currentBindingByLineage.set(lineage, binding)
            }
          } else {
            currentBindingByLineage.set(lineage, binding)
          }
        }
        const partitionKey = JSON.stringify([
          binding,
          authority?.unixSocketPath ?? null,
        ])
        const existing = agents.get(partitionKey)
        if (existing) return existing.dispatcher
        const dispatcher = new UndiciAgentRuntime({
          keepAliveTimeout: 60_000,
          keepAliveMaxTimeout: 600_000,
          ...(authority?.unixSocketPath
            ? { connect: unixSocketConnector(authority.unixSocketPath) }
            : {}),
        })
        if (retiredBindings.has(binding)) {
          retiring.add(dispatcher)
          queueMicrotask(() => {
            void dispatcher
              .close()
              .catch(() => undefined)
              .finally(() => retiring.delete(dispatcher))
          })
          return dispatcher
        }
        agents.set(partitionKey, { binding, dispatcher })
        return dispatcher
      }
      const websocketFactory = hostWebSocketFactory()
      return {
        agents,
        retiring,
        service: AuthorizedModelEgressConnectionPool.of({
          fetch: async (request, init, authority) => {
            const url = new URL(request)
            if (url.protocol !== "http:" && url.protocol !== "https:") {
              return Promise.reject(
                new TypeError("Authorized model egress requires HTTP(S)."),
              )
            }
            return pooledHttpFetch({
              request,
              init,
              dispatcherAtDispatch: () => agentFor(authority),
            })
          },
          websocketFactory,
        }),
      }
    }),
    ({ agents, retiring }) =>
      Effect.promise(async () => {
        await Promise.all(
          [
            ...Array.from(agents.values(), ({ dispatcher }) => dispatcher),
            ...retiring,
          ].map((dispatcher) => dispatcher.destroy().catch(() => undefined)),
        )
        agents.clear()
        retiring.clear()
      }),
  ).pipe(Effect.map(({ service }) => service)),
)

export const authorizedModelEgressConnectionPoolLayer = Layer.unwrap(
  Effect.serviceOption(AuthorizedModelEgressConnectionPool).pipe(
    Effect.map(
      Option.match({
        onNone: () => ownedConnectionPoolLayer,
        onSome: (pool) =>
          Layer.succeed(AuthorizedModelEgressConnectionPool, pool),
      }),
    ),
  ),
)
