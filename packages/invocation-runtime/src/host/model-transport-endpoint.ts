import {
  OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER,
  OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
  createAuthorizedModelTransportFetch,
  ProcessorModelTransportError,
  type ProcessorModelTransportRuntime,
} from "@outer/processor"
import {
  type ProcessorHarnessLocalEndpoint,
  type ProcessorHarnessLocalHandler,
  type ProcessorHarnessModelEndpoint,
  type ProcessorHarnessModelEndpointInput,
  ProcessorHarnessModelEndpointInputSchema,
  type ProcessorHarnessModelEndpointAdapter,
  type ProcessorHarnessModelEndpointAdapterReference,
  type ProcessorHarnessModelEndpointFailure as ModelTransportEndpointFailure,
  type ProcessorHarnessModelEndpointFailureKind as ModelTransportEndpointFailureKind,
} from "@outer/processor/harness-runtime"
import { RunnerTransportResourceExhaustedError } from "@outer/invocation-runtime-protocol"
import { hostStoppedAnsweringIn } from "#runner-host/host-stopped-answering"
import {
  Cause,
  Data,
  Effect,
  Exit,
  Option,
  Predicate,
  Schema,
  Scope,
} from "effect"
import * as Crypto from "@outer/utils/crypto"
import type { ExecutorPorts } from "@outer/processor/executor"
import * as Base64 from "effect/encoding/Base64"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"

const LOOPBACK_HOSTNAME = "127.0.0.1"
const CAPABILITY_BYTES = 32
const ENDPOINT_ID_BYTES = 12
const FORWARD_ORIGIN = "http://model-transport.invalid"
const COMPLETE_REQUEST_BODY_MAX_BYTES = 1024 * 1024
const STREAMED_REQUEST_FRAME_BYTES = 256 * 1024

const CREDENTIAL_REQUEST_HEADER =
  /(?:^|[-_])(?:authorization|api[-_]?key|account[-_]?id)(?:$|[-_])/iu
const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "upgrade",
  "te",
  "trailer",
  "accept-encoding",
  "cookie",
  "cookie2",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
])
const DROPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "content-encoding",
  "set-cookie",
  "set-cookie2",
  "proxy-authenticate",
])
const CREDENTIAL_PLACEHOLDER_TEMPLATES = new Set<string>([
  OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
  OUTER_MODEL_TRANSPORT_ACCOUNT_PLACEHOLDER,
])
const BEARER_PLACEHOLDER_TOKENS = new Set<string>([
  OUTER_MODEL_TRANSPORT_CREDENTIAL_PLACEHOLDER,
])
const BEARER_CREDENTIAL = /^bearer[ \t]+(\S+)$/iu
const PERMISSION_TRANSPORT_CODES = new Set([
  "model_egress_harness_route_unfrozen",
  "model_egress_route_unavailable",
  "model_egress_policy_invalid",
  "model_egress_grant_invalid",
  "model_egress_credential_kind_refused",
  "model_egress_credential_presentation_refused",
])
const INVALID_REQUEST_TRANSPORT_CODES = new Set([
  "model_egress_payload_invalid",
  "invalid_envelope",
])
const AUTHENTICATION_TRANSPORT_CODES = new Set([
  "model_egress_account_missing",
  "credential_version_mismatch",
])

export class ModelTransportEndpointError extends Data.TaggedError(
  "ModelTransportEndpointError",
)<{
  readonly reason:
    | "invalid_input"
    | "route_unavailable"
    | "scope_closed"
    | "bind_failed"
    | "host_refused"
  readonly message: string
  readonly cause?: unknown
}> {}

export class ModelTransportEndpointWebSocketRefusal extends Data.TaggedError(
  "ModelTransportEndpointWebSocketRefusal",
)<{
  readonly code: "model_endpoint_websocket_unsupported"
  readonly message: string
}> {}

export function classifyModelTransportFailure(input: {
  readonly code: string
  readonly retryable: boolean
}): ModelTransportEndpointFailureKind {
  if (input.retryable) return "unavailable"
  if (input.code === "model_egress_request_bytes_exhausted") return "too_large"
  if (
    input.code.endsWith("_budget_exhausted") ||
    input.code.endsWith("_bytes_exhausted") ||
    input.code === "model_egress_deadline_exceeded"
  )
    return "quota"
  if (PERMISSION_TRANSPORT_CODES.has(input.code)) return "permission"
  if (
    input.code.startsWith("model_egress_credential_") ||
    AUTHENTICATION_TRANSPORT_CODES.has(input.code)
  )
    return "authentication"
  if (input.code.endsWith("_refused")) return "permission"
  if (INVALID_REQUEST_TRANSPORT_CODES.has(input.code)) return "invalid_request"
  return "unavailable"
}

function failureFromCause(cause: unknown): ModelTransportEndpointFailure {
  if (cause instanceof ProcessorModelTransportError) {
    return {
      kind: classifyModelTransportFailure(cause),
      code: cause.code,
      message: cause.message,
    }
  }
  if (cause instanceof ModelTransportEndpointWebSocketRefusal) {
    return { kind: "unsupported", code: cause.code, message: cause.message }
  }
  if (cause instanceof RunnerTransportResourceExhaustedError) {
    return {
      kind: cause.refusal === "too_large" ? "too_large" : "rate_limit",
      code: cause.code,
      message: cause.message,
    }
  }
  return {
    kind: "unavailable",
    code: "model_endpoint_transport_failed",
    message:
      cause instanceof Error && cause.message
        ? cause.message
        : "The authorized model transport failed.",
  }
}

function placeholderCredentialValue(value: string): string | undefined {
  const trimmed = value.trim()
  if (CREDENTIAL_PLACEHOLDER_TEMPLATES.has(trimmed)) return trimmed
  const token = BEARER_CREDENTIAL.exec(trimmed)?.[1]
  return token !== undefined && BEARER_PLACEHOLDER_TOKENS.has(token)
    ? `Bearer ${token}`
    : undefined
}

function forwardedRequestHeaders(headers: Headers): Headers {
  const forwarded = new Headers()
  for (const [name, value] of headers) {
    const normalized = name.toLowerCase()
    if (
      DROPPED_REQUEST_HEADERS.has(normalized) ||
      normalized.startsWith("proxy-") ||
      normalized.startsWith("sec-websocket-")
    )
      continue
    if (CREDENTIAL_REQUEST_HEADER.test(normalized)) {
      const placeholder = placeholderCredentialValue(value)
      if (placeholder !== undefined) forwarded.append(name, placeholder)
      continue
    }
    forwarded.append(name, value)
  }
  return forwarded
}

function requestBodyFrames(chunk: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = []
  for (
    let offset = 0;
    offset < chunk.byteLength;
    offset += STREAMED_REQUEST_FRAME_BYTES
  ) {
    frames.push(chunk.subarray(offset, offset + STREAMED_REQUEST_FRAME_BYTES))
  }
  return frames
}

function concatenated(
  chunks: ReadonlyArray<Uint8Array>,
  byteLength: number,
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function streamedRequestBody(
  buffered: ReadonlyArray<Uint8Array>,
  reader: ReadableStreamDefaultReader<Uint8Array>,
): ReadableStream<Uint8Array> {
  const pending = buffered.flatMap(requestBodyFrames)
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        while (pending.length === 0) {
          const chunk = await reader.read()
          if (chunk.done) {
            controller.close()
            return
          }
          pending.push(...requestBodyFrames(chunk.value))
        }
        const frame = pending.shift()
        if (frame) controller.enqueue(frame)
      },
      cancel(reason) {
        return reader.cancel(reason)
      },
    },
    { highWaterMark: 0 },
  )
}

async function forwardedRequestBody(
  request: Request,
  method: string,
): Promise<Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array> | undefined> {
  if (method === "GET" || method === "HEAD" || !request.body) return undefined
  const reader = request.body.getReader()
  const buffered: Uint8Array[] = []
  let bufferedBytes = 0
  while (bufferedBytes <= COMPLETE_REQUEST_BODY_MAX_BYTES) {
    const chunk = await reader.read()
    if (chunk.done) return concatenated(buffered, bufferedBytes)
    buffered.push(chunk.value)
    bufferedBytes += chunk.value.byteLength
  }
  return streamedRequestBody(buffered, reader)
}

function forwardedResponseHeaders(headers: Headers): Headers {
  const forwarded = new Headers()
  for (const [name, value] of headers) {
    if (!DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) {
      forwarded.append(name, value)
    }
  }
  return forwarded
}

function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get("upgrade")?.trim().toLowerCase() === "websocket"
}

function capabilityRequestTarget(
  pathname: string,
  capabilityPrefix: string,
): string | undefined {
  if (pathname === capabilityPrefix) return "/"
  return pathname.startsWith(`${capabilityPrefix}/`)
    ? pathname.slice(capabilityPrefix.length)
    : undefined
}

async function forwardThroughTransport(input: {
  readonly request: Request
  readonly requestTarget: string
  readonly adapter: ProcessorHarnessModelEndpointAdapter
  readonly fetch: typeof globalThis.fetch
}): Promise<Response> {
  const method = input.request.method.toUpperCase()
  try {
    const body = await forwardedRequestBody(input.request, method)
    const response = await input.fetch(
      `${FORWARD_ORIGIN}${input.requestTarget}`,
      {
        method,
        headers: forwardedRequestHeaders(
          input.adapter.requestHeaders?.(input.request.headers) ??
            input.request.headers,
        ),
        ...(body ? { body } : {}),
        signal: input.request.signal,
      },
    )
    const projected = await input.adapter.response(response, failureFromCause)
    return new Response(projected.body, {
      status: projected.status,
      statusText: projected.statusText,
      headers: forwardedResponseHeaders(projected.headers),
    })
  } catch (cause) {
    return input.adapter.errorResponse(failureFromCause(cause))
  }
}

type ModelEndpointRoute = {
  readonly capabilityPrefix: string
  readonly adapter: ProcessorHarnessModelEndpointAdapter
  readonly fetch: typeof globalThis.fetch
}

type LocalEndpointRoute = {
  readonly capabilityPrefix: string
  readonly handle: ProcessorHarnessLocalHandler
}

type EndpointRoute = ModelEndpointRoute | LocalEndpointRoute

function localRequestHandler(input: LocalEndpointRoute) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const requestTarget = capabilityRequestTarget(
      url.pathname,
      input.capabilityPrefix,
    )
    if (requestTarget === undefined || requestTarget.startsWith("//"))
      return new Response(null, { status: 404 })
    return input.handle(
      new Request(
        new URL(`${requestTarget}${url.search}`, url.origin),
        request,
      ),
    )
  }
}

function routedRequestHandler(routes: ReadonlyMap<string, EndpointRoute>) {
  return async (request: Request): Promise<Response> => {
    const pathname = new URL(request.url).pathname
    const separator = pathname.indexOf("/", 1)
    const route = routes.get(
      separator === -1 ? pathname : pathname.slice(0, separator),
    )
    if (route === undefined) return new Response(null, { status: 404 })
    return "handle" in route
      ? localRequestHandler(route)(request)
      : endpointRequestHandler(route)(request)
  }
}

function endpointRequestHandler(input: ModelEndpointRoute) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const requestTarget = capabilityRequestTarget(
      url.pathname,
      input.capabilityPrefix,
    )
    if (requestTarget === undefined) {
      return input.adapter.errorResponse({
        kind: "not_found",
        code: "model_endpoint_capability_refused",
        message: "The model endpoint capability does not match.",
      })
    }
    if (isWebSocketUpgrade(request)) {
      return input.adapter.errorResponse(
        failureFromCause(
          new ModelTransportEndpointWebSocketRefusal({
            code: "model_endpoint_websocket_unsupported",
            message:
              "The model endpoint serves HTTP and server-sent events only.",
          }),
        ),
      )
    }
    if (requestTarget.startsWith("//")) {
      return input.adapter.errorResponse({
        kind: "invalid_request",
        code: "model_endpoint_target_invalid",
        message: "The model request target must be a single rooted path.",
      })
    }
    const local = input.adapter.localResponse?.(
      new Request(
        new URL(`${requestTarget}${url.search}`, url.origin),
        request,
      ),
    )
    if (local !== undefined) return local
    return forwardThroughTransport({
      request,
      requestTarget: `${requestTarget}${url.search}`,
      adapter: input.adapter,
      fetch: input.fetch,
    })
  }
}

export type ModelEndpointListener = {
  readonly port: number
  readonly routes: Map<string, EndpointRoute>
  readonly stop: () => Promise<void>
}

export const startModelEndpointListenerOn = (
  requestedPort: number,
): Effect.Effect<ModelEndpointListener, ModelTransportEndpointError> =>
  Effect.try({
    try: () => {
      const routes = new Map<string, EndpointRoute>()
      const server = Bun.serve({
        hostname: LOOPBACK_HOSTNAME,
        port: requestedPort,
        idleTimeout: 0,
        fetch: routedRequestHandler(routes),
      })
      let stopped: Promise<void> | undefined
      const stop = () => {
        stopped ??= server.stop(true)
        return stopped
      }
      const port = server.port
      if (port === undefined || !Number.isSafeInteger(port) || port < 1) {
        void stop()
        throw new Error("The model endpoint did not bind a loopback port.")
      }
      return { port, routes, stop }
    },
    catch: (cause) =>
      new ModelTransportEndpointError({
        reason: "bind_failed",
        message:
          cause instanceof Error
            ? cause.message
            : "The model endpoint could not bind a loopback port.",
        cause,
      }),
  })

export const startModelEndpointListener = startModelEndpointListenerOn(0)

type DeclaredPortListener = {
  readonly listener: ModelEndpointListener
  holders: number
}

const declaredPortListeners = new Map<number, DeclaredPortListener>()
const declaredPortsStopping = new Map<number, Promise<void>>()

const releaseDeclaredPort = (port: number, held: DeclaredPortListener) =>
  Effect.promise(async () => {
    held.holders -= 1
    if (held.holders > 0 || declaredPortListeners.get(port) !== held) return
    declaredPortListeners.delete(port)
    const stopping = held.listener.stop().finally(() => {
      if (declaredPortsStopping.get(port) === stopping)
        declaredPortsStopping.delete(port)
    })
    declaredPortsStopping.set(port, stopping)
    await stopping
  })

const holdDeclaredPort = (port: number) =>
  Effect.gen(function* () {
    const stopping = declaredPortsStopping.get(port)
    if (stopping !== undefined) yield* Effect.promise(() => stopping)
    const held = declaredPortListeners.get(port)
    if (held !== undefined) {
      held.holders += 1
      return held
    }
    const started: DeclaredPortListener = {
      listener: yield* startModelEndpointListenerOn(port),
      holders: 1,
    }
    declaredPortListeners.set(port, started)
    return started
  })

export const holdModelEndpointListenerOn = (
  port: number,
): Effect.Effect<
  ModelEndpointListener,
  ModelTransportEndpointError,
  Scope.Scope
> =>
  port === 0
    ? Effect.acquireRelease(startModelEndpointListener, (started) =>
        Effect.promise(() => started.stop()).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("A model endpoint listener did not stop.", {
                  cause,
                }),
          ),
        ),
      )
    : Effect.acquireRelease(holdDeclaredPort(port), (held) =>
        releaseDeclaredPort(port, held),
      ).pipe(Effect.map((held) => held.listener))

function decodedEndpointInput(
  transport: Pick<ProcessorModelTransportRuntime, "route">,
  input: unknown,
) {
  return Schema.decodeUnknownEffect(ProcessorHarnessModelEndpointInputSchema)(
    input,
  ).pipe(
    Effect.mapError(
      (cause) =>
        new ModelTransportEndpointError({
          reason: "invalid_input",
          message: "The model endpoint request is invalid.",
          cause,
        }),
    ),
    Effect.filterOrFail(
      (endpoint) =>
        endpoint.routeId === undefined ||
        endpoint.routeId === transport.route.routeId,
      () =>
        new ModelTransportEndpointError({
          reason: "route_unavailable",
          message: `The model endpoint can serve only the Attempt's selected route ${transport.route.routeId}.`,
        }),
    ),
  )
}

export function serveModelTransportEndpoint(input: {
  readonly transport: ProcessorModelTransportRuntime
  readonly endpoint: unknown
  readonly adapter: ProcessorHarnessModelEndpointAdapter
  readonly listener?: ModelEndpointListener | undefined
}): Effect.Effect<
  { readonly baseUrl: string },
  ModelTransportEndpointError,
  Crypto.Crypto | Scope.Scope
> {
  return Effect.gen(function* () {
    yield* decodedEndpointInput(input.transport, input.endpoint)
    const crypto = yield* Crypto.Crypto
    const randomBytes = (size: number) =>
      crypto.randomBytes(size).pipe(
        Effect.mapError(
          (cause) =>
            new ModelTransportEndpointError({
              reason: "bind_failed",
              message: "The model endpoint could not mint its capability.",
              cause,
            }),
        ),
      )
    const capabilityPrefix = `/${Base64Url.encode(yield* randomBytes(CAPABILITY_BYTES))}`
    const endpointId = Hex.encode(yield* randomBytes(ENDPOINT_ID_BYTES))
    const listener =
      input.listener ??
      (yield* Effect.acquireRelease(startModelEndpointListener, (started) =>
        Effect.promise(() => started.stop()).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("A model endpoint listener did not stop.", {
                  cause,
                }),
          ),
        ),
      ))
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        listener.routes.set(capabilityPrefix, {
          capabilityPrefix,
          adapter: input.adapter,
          fetch: createAuthorizedModelTransportFetch(input.transport, {
            callIdentity: {
              kind: "per_call",
              semanticRequestNamespace: `model-endpoint:${endpointId}`,
            },
          }),
        }),
      ),
      () => Effect.sync(() => listener.routes.delete(capabilityPrefix)),
    )
    return {
      baseUrl: `http://${LOOPBACK_HOSTNAME}:${listener.port}${capabilityPrefix}`,
    }
  })
}

export function serveLocalEndpoint(input: {
  readonly handle: ProcessorHarnessLocalHandler
  readonly listener?: ModelEndpointListener | undefined
}): Effect.Effect<
  { readonly baseUrl: string },
  ModelTransportEndpointError,
  Crypto.Crypto | Scope.Scope
> {
  return Effect.gen(function* () {
    const capability = yield* (yield* Crypto.Crypto)
      .randomBytes(CAPABILITY_BYTES)
      .pipe(
        Effect.mapError(
          (cause) =>
            new ModelTransportEndpointError({
              reason: "bind_failed",
              message: "The local endpoint could not mint its capability.",
              cause,
            }),
        ),
      )
    const capabilityPrefix = `/${Base64Url.encode(capability)}`
    const listener =
      input.listener ??
      (yield* Effect.acquireRelease(startModelEndpointListener, (started) =>
        Effect.promise(() => started.stop()).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("A model endpoint listener did not stop.", {
                  cause,
                }),
          ),
        ),
      ))
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        listener.routes.set(capabilityPrefix, {
          capabilityPrefix,
          handle: input.handle,
        }),
      ),
      () => Effect.sync(() => listener.routes.delete(capabilityPrefix)),
    )
    return {
      baseUrl: `http://${LOOPBACK_HOSTNAME}:${listener.port}${capabilityPrefix}`,
    }
  })
}

export function serveLocalEndpointOn(input: {
  readonly listener: ModelEndpointListener
  readonly handle: ProcessorHarnessLocalHandler
}): Effect.Effect<
  { readonly baseUrl: string },
  ModelTransportEndpointError,
  Scope.Scope
> {
  return serveLocalEndpoint(input).pipe(Effect.provide(NodeCrypto.layer))
}

export interface TurnScopedLocalEndpoint extends ProcessorHarnessLocalEndpoint {
  readonly suspend: () => Promise<void>
  readonly resume: () => void
  readonly largestReceived: () => number
  readonly forgetReceived: () => void
  readonly ended: Promise<string>
}

export type HostServedLocalEndpoints = (
  handle: ProcessorHarnessLocalHandler,
) => Promise<TurnScopedLocalEndpoint>

type RelayedHostRequest = {
  readonly requestId: string
  readonly method: string
  readonly target: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly bodyBase64: string
  readonly bodyBytes?: number | undefined
}

const RELAYED_REQUEST_ORIGIN = "http://local-endpoint.invalid"
const RELAYED_ANSWER_REFUSED = 502
const BODYLESS_ANSWER_STATUSES = new Set([204, 205, 304])
const HOOK_TAKE_RETRY_DELAY_MS = 250
const HOOK_TAKE_MAX_CONSECUTIVE_FAILURES = 5
export const HOOK_BODY_PIECE_BYTES = 4_194_304

function isRetryableHookTakeFailure(cause: unknown): boolean {
  if (Option.isSome(hostStoppedAnsweringIn(cause))) return true
  if (!Predicate.isError(cause)) return false
  return (
    cause.message.includes("Runner host RPC timed out") ||
    cause.message.includes("Runner host RPC cancellation was not acknowledged")
  )
}

function waitBeforeHookTakeRetry(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

type RelayedAnswerAddress = {
  readonly endpointId: string
  readonly requestId: string
}

type RelayedAnswerBodyPiece = RelayedAnswerAddress & {
  readonly bodyBase64: string
  readonly end?: "complete" | "broken" | undefined
}

export class HookEndpointPayloadError extends Data.TaggedError(
  "HookEndpointPayloadError",
)<{
  readonly reason: "read_failed" | "too_large"
  readonly message: string
  readonly cause?: unknown
}> {}

export const HOOK_ENDPOINT_BODY_MAX_BYTES = 67_108_864
export const HOOK_ENDPOINT_BODY_READ_MAX_BYTES = 268_435_456
export const HOOK_REQUEST_RECEIVED_BYTES_HEADER =
  "x-outer-request-received-bytes"

function megabytes(bytes: number) {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

export function hookRequestTooLargeMessage(maxBytes: number) {
  return `This request is larger than the ${megabytes(maxBytes)} Outer carries between a harness and its runner, even with older images left out, so it was not sent. Retrying it will not help: the conversation has to be compacted or started again.`
}

export function readHookEndpointBody(
  message: Pick<Request, "body" | "headers">,
  maxBytes = HOOK_ENDPOINT_BODY_MAX_BYTES,
) {
  const readFailed = (cause: unknown) =>
    new HookEndpointPayloadError({
      reason: "read_failed",
      message: "The hook body could not be read.",
      cause,
    })
  const tooLarge = () =>
    new HookEndpointPayloadError({
      reason: "too_large",
      message: hookRequestTooLargeMessage(maxBytes),
    })
  return Effect.gen(function* () {
    const stream = message.body
    if (stream === null) return new Uint8Array(0)
    return yield* Effect.acquireUseRelease(
      Effect.try({ try: () => stream.getReader(), catch: readFailed }),
      (reader) =>
        Effect.gen(function* () {
          const chunks: Array<Uint8Array> = []
          let length = 0
          while (true) {
            const chunk = yield* Effect.tryPromise({
              try: () => reader.read(),
              catch: readFailed,
            })
            if (chunk.done) break
            length += chunk.value.byteLength
            if (length > maxBytes) return yield* Effect.fail(tooLarge())
            chunks.push(chunk.value)
          }
          const body = new Uint8Array(length)
          let offset = 0
          for (const chunk of chunks) {
            body.set(chunk, offset)
            offset += chunk.byteLength
          }
          return body
        }),
      (reader) =>
        Effect.tryPromise({
          try: () => reader.cancel(),
          catch: readFailed,
        }).pipe(
          Effect.ignore,
          Effect.forkChild({ startImmediately: true, uninterruptible: false }),
          Effect.asVoid,
          Effect.ensuring(Effect.sync(() => reader.releaseLock())),
        ),
    )
  })
}

export async function relayedHostEndpoint(input: {
  readonly handle: ProcessorHarnessLocalHandler
  readonly serve: () => Promise<{
    readonly endpointId: string
    readonly baseUrl: string
  }>
  readonly take: (
    endpointId: string,
    signal: AbortSignal,
  ) => Promise<{
    readonly open: boolean
    readonly request: RelayedHostRequest | null
    readonly withdrawn?: ReadonlyArray<string> | undefined
  }>
  readonly readBody: (piece: {
    readonly endpointId: string
    readonly requestId: string
    readonly offset: number
  }) => Promise<{ readonly bodyBase64: string }>
  readonly answer: (
    answer: RelayedAnswerAddress & {
      readonly status: number
      readonly headers: ReadonlyArray<readonly [string, string]>
      readonly bodyBase64: string
      readonly bodyFollows?: true | undefined
    },
  ) => Promise<{ readonly answered: boolean }>
  readonly answerBody: (
    piece: RelayedAnswerBodyPiece,
  ) => Promise<{ readonly taken: boolean }>
  readonly close: (endpointId: string) => Promise<{ readonly closed: boolean }>
}): Promise<TurnScopedLocalEndpoint> {
  const served = await input.serve()
  let largestReceived = 0
  let closed = false
  let closingByCaller = false
  let polling: AbortController | undefined
  let relayDone = Promise.resolve()
  let draining = false
  let takenWhileDraining: ReadonlyArray<RelayedHostRequest> = []
  let resolveEnded: (reason: string) => void = () => undefined
  const ended = new Promise<string>((resolve) => {
    resolveEnded = resolve
  })
  const answers = new Set<Promise<void>>()
  const inFlight = new Map<string, AbortController>()
  const notRelayed = (what: string, cause: unknown) =>
    console.error(
      `[invocation-runtime] ${what}: ${Predicate.isError(cause) ? cause.message : String(cause)}`,
    )
  const notClosed = (cause: unknown) =>
    notRelayed(
      `Hook endpoint ${served.endpointId} could not be closed at the host`,
      cause,
    )
  const bodyOf = async (request: RelayedHostRequest) => {
    const total = request.bodyBytes
    if (total === undefined) return Buffer.from(request.bodyBase64, "base64")
    const body = new Uint8Array(total)
    let offset = 0
    while (offset < total) {
      const piece = Buffer.from(
        (
          await input.readBody({
            endpointId: served.endpointId,
            requestId: request.requestId,
            offset,
          })
        ).bodyBase64,
        "base64",
      )
      if (piece.byteLength === 0 || offset + piece.byteLength > total)
        throw new Error(
          `Hook request ${request.requestId} came with ${offset + piece.byteLength} of its ${total} bytes.`,
        )
      body.set(piece, offset)
      offset += piece.byteLength
    }
    return body
  }
  const handled = async (request: RelayedHostRequest, signal: AbortSignal) => {
    const body = await bodyOf(request).catch((cause: unknown) => {
      notRelayed(
        `Hook request ${request.requestId} could not be read from the host, so it is answered 502`,
        cause,
      )
      return undefined
    })
    if (body === undefined)
      return new Response(null, { status: RELAYED_ANSWER_REFUSED })
    const received = Number(
      request.headers.find(
        ([name]) => name.toLowerCase() === HOOK_REQUEST_RECEIVED_BYTES_HEADER,
      )?.[1],
    )
    if (Number.isSafeInteger(received) && received > largestReceived)
      largestReceived = received
    return input
      .handle(
        new Request(new URL(request.target, RELAYED_REQUEST_ORIGIN), {
          method: request.method,
          headers: request.headers
            .filter(
              ([name]) =>
                name.toLowerCase() !== HOOK_REQUEST_RECEIVED_BYTES_HEADER,
            )
            .map(([name, value]) => [name, value]),
          ...(body.byteLength === 0 ? {} : { body }),
          signal,
        }),
      )
      .catch(() => new Response(null, { status: 500 }))
  }
  const relayAnswerBody = async (
    answered: RelayedAnswerAddress,
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ) => {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      for (
        let offset = 0;
        offset < chunk.value.byteLength;
        offset += HOOK_BODY_PIECE_BYTES
      ) {
        const piece = await input.answerBody({
          ...answered,
          bodyBase64: Base64.encode(
            chunk.value.subarray(offset, offset + HOOK_BODY_PIECE_BYTES),
          ),
        })
        if (!piece.taken) return false
      }
    }
    await input.answerBody({ ...answered, bodyBase64: "", end: "complete" })
    return true
  }
  const answerUnlessWithdrawn = async (
    request: RelayedHostRequest,
    withdrawal: AbortSignal,
  ) => {
    const response = await handled(request, withdrawal)
    const reader = response.body?.getReader()
    let bodyEnded = false
    const stopReading = () => {
      if (!bodyEnded) void reader?.cancel().catch(() => undefined)
    }
    withdrawal.addEventListener("abort", stopReading, { once: true })
    try {
      if (withdrawal.aborted) return
      const answered = {
        endpointId: served.endpointId,
        requestId: request.requestId,
      }
      const streamed =
        reader !== undefined && !BODYLESS_ANSWER_STATUSES.has(response.status)
      const head = await input
        .answer({
          ...answered,
          status: response.status,
          headers: [...response.headers].filter(
            ([name]) => !DROPPED_RESPONSE_HEADERS.has(name.toLowerCase()),
          ),
          bodyBase64: "",
          ...(streamed ? { bodyFollows: true as const } : {}),
        })
        .catch(async (cause: unknown) => {
          if (withdrawal.aborted) return undefined
          notRelayed(
            `The host refused the answer to hook request ${request.requestId}, so it is answered 502`,
            cause,
          )
          return input.answer({
            ...answered,
            status: RELAYED_ANSWER_REFUSED,
            headers: [],
            bodyBase64: "",
          })
        })
      if (!streamed || head?.answered !== true || withdrawal.aborted) return
      bodyEnded = await relayAnswerBody(answered, reader).catch(
        async (cause: unknown) => {
          if (withdrawal.aborted) return false
          notRelayed(
            `The answer to hook request ${request.requestId} broke off at the harness runtime`,
            cause,
          )
          await input
            .answerBody({ ...answered, bodyBase64: "", end: "broken" })
            .catch(() => undefined)
          return false
        },
      )
    } finally {
      withdrawal.removeEventListener("abort", stopReading)
      stopReading()
    }
  }
  const answer = (request: RelayedHostRequest) => {
    const withdrawal = new AbortController()
    inFlight.set(request.requestId, withdrawal)
    return answerUnlessWithdrawn(request, withdrawal.signal).finally(() =>
      inFlight.delete(request.requestId),
    )
  }
  const serve = (request: RelayedHostRequest) => {
    const pending = answer(request).catch((cause: unknown) =>
      notRelayed(
        `Hook request ${request.requestId} could not be answered at the host`,
        cause,
      ),
    )
    answers.add(pending)
    void pending.finally(() => answers.delete(pending))
  }
  const withdraw = (requestId: string) => {
    inFlight.get(requestId)?.abort()
    takenWhileDraining = takenWhileDraining.filter(
      (request) => request.requestId !== requestId,
    )
  }
  const relay = async (signal: AbortSignal) => {
    const relaying = () => !closed && !signal.aborted
    let consecutiveFailures = 0
    while (relaying()) {
      let taken: Awaited<ReturnType<typeof input.take>>
      try {
        taken = await input.take(served.endpointId, signal)
        consecutiveFailures = 0
      } catch (cause) {
        if (!relaying()) return
        if (
          isRetryableHookTakeFailure(cause) &&
          consecutiveFailures < HOOK_TAKE_MAX_CONSECUTIVE_FAILURES
        ) {
          consecutiveFailures += 1
          notRelayed(
            `Hook endpoint ${served.endpointId} take failed (${consecutiveFailures}/${HOOK_TAKE_MAX_CONSECUTIVE_FAILURES}); retrying`,
            cause,
          )
          await waitBeforeHookTakeRetry(HOOK_TAKE_RETRY_DELAY_MS, signal)
          continue
        }
        throw cause
      }
      for (const requestId of taken.withdrawn ?? []) withdraw(requestId)
      if (!taken.open) {
        if (!closingByCaller) {
          closed = true
          resolveEnded(
            `Hook endpoint ${served.endpointId} was closed by the host.`,
          )
        }
        return
      }
      if (taken.request === null) continue
      if (draining) takenWhileDraining = [...takenWhileDraining, taken.request]
      else serve(taken.request)
    }
  }
  const suspend = async () => {
    draining = true
    await Promise.all(answers)
    polling?.abort()
    await relayDone
    polling = undefined
  }
  const resume = () => {
    if (closed || polling !== undefined) return
    const controller = new AbortController()
    polling = controller
    draining = false
    const waited = takenWhileDraining
    takenWhileDraining = []
    for (const request of waited) serve(request)
    relayDone = relay(controller.signal).catch((cause: unknown) => {
      if (controller.signal.aborted || closingByCaller) return undefined
      const detail = Predicate.isError(cause) ? cause.message : String(cause)
      const reason = `Hook endpoint ${served.endpointId} could not take its next request, so it is closed at the host: ${detail}`
      notRelayed(
        `Hook endpoint ${served.endpointId} could not take its next request, so it is closed at the host`,
        cause,
      )
      closed = true
      resolveEnded(reason)
      return input
        .close(served.endpointId)
        .then(() => undefined)
        .catch(notClosed)
    })
  }
  resume()
  return {
    baseUrl: served.baseUrl,
    suspend,
    resume,
    largestReceived: () => largestReceived,
    forgetReceived: () => {
      largestReceived = 0
    },
    ended,
    close: async () => {
      closingByCaller = true
      closed = true
      polling?.abort()
      for (const controller of inFlight.values()) controller.abort()
      inFlight.clear()
      await input.close(served.endpointId)
    },
  }
}

export interface ModelTransportEndpointScope {
  readonly suspend: () => Promise<void>
  readonly resume: () => void
  readonly claimLocalHttpPort?: ExecutorPorts["claimLocalHttpPort"]
  readonly serveHttp: (
    transport: ProcessorModelTransportRuntime,
    input: ProcessorHarnessModelEndpointInput,
    adapters: ReadonlyArray<ProcessorHarnessModelEndpointAdapter>,
    admitted: ReadonlyArray<ProcessorHarnessModelEndpointAdapterReference>,
  ) => Promise<ProcessorHarnessModelEndpoint>
  readonly serveLocal: (
    handle: ProcessorHarnessLocalHandler,
  ) => Promise<ProcessorHarnessLocalEndpoint>
  readonly largestRequestReceived: () => number
  readonly forgetRequestsReceived: () => void
  readonly localEndpointEnded: Promise<string>
  readonly close: () => Promise<void>
}

export function makeModelTransportEndpointScope(
  hostServedLocal?: HostServedLocalEndpoints,
  localHttpPorts?: ReadonlyArray<number>,
  sharedPort?: number,
): ModelTransportEndpointScope {
  const attemptScope = Scope.makeUnsafe()
  const localEndpoints = new Set<TurnScopedLocalEndpoint>()
  const availablePorts =
    localHttpPorts === undefined ? undefined : new Set(localHttpPorts)
  let closed = false
  let resolveLocalEndpointEnded: (reason: string) => void = () => undefined
  const localEndpointEnded = new Promise<string>((resolve) => {
    resolveLocalEndpointEnded = resolve
  })
  const scopeClosed = () =>
    new ModelTransportEndpointError({
      reason: "scope_closed",
      message: "The Attempt's model endpoint scope is closed.",
    })
  let listener: Promise<ModelEndpointListener> | undefined
  const runtimeListener = () => {
    listener ??= Effect.gen(function* () {
      if (sharedPort !== undefined)
        return yield* holdModelEndpointListenerOn(sharedPort)
      const port = availablePorts?.values().next().value
      if (availablePorts !== undefined && port === undefined)
        return yield* scopeClosed()
      if (port !== undefined) availablePorts?.delete(port)
      return yield* holdModelEndpointListenerOn(port ?? 0)
    }).pipe(Scope.provide(attemptScope), Effect.runPromise)
    return listener
  }
  const servedInRuntime = (
    transport: ProcessorModelTransportRuntime,
    input: ProcessorHarnessModelEndpointInput,
    adapters: ReadonlyArray<ProcessorHarnessModelEndpointAdapter>,
    admitted: ReadonlyArray<ProcessorHarnessModelEndpointAdapterReference>,
  ) =>
    Effect.gen(function* () {
      const declaration = admitted.find((entry) => entry.id === input.adapterId)
      const matching = adapters.filter(
        (entry) =>
          entry.id === input.adapterId &&
          entry.version === declaration?.version,
      )
      if (
        declaration === undefined ||
        matching.length !== 1 ||
        matching[0] === undefined
      )
        return yield* new ModelTransportEndpointError({
          reason: "invalid_input",
          message:
            "The requested model endpoint adapter was not admitted for this executor.",
        })
      const bound = yield* Effect.tryPromise({
        try: runtimeListener,
        catch: (cause) =>
          new ModelTransportEndpointError({
            reason: "bind_failed",
            message:
              "The confined model endpoint could not bind its declared port.",
            cause,
          }),
      })
      return yield* serveModelTransportEndpoint({
        transport,
        endpoint: input,
        adapter: matching[0],
        listener: bound,
      })
    })
  const servedOnDeclaredPort = (handle: ProcessorHarnessLocalHandler) =>
    Effect.tryPromise({
      try: runtimeListener,
      catch: (cause) =>
        new ModelTransportEndpointError({
          reason: "bind_failed",
          message:
            "The confined local endpoint could not bind its declared port.",
          cause,
        }),
    }).pipe(
      Effect.flatMap((listener) => serveLocalEndpoint({ handle, listener })),
    )
  const localServedByHost = (
    serve: HostServedLocalEndpoints,
    handle: ProcessorHarnessLocalHandler,
  ) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          const endpoint = await serve(handle)
          localEndpoints.add(endpoint)
          void endpoint.ended.then((reason) => {
            if (!closed) resolveLocalEndpointEnded(reason)
          })
          return endpoint
        },
        catch: (cause) =>
          new ModelTransportEndpointError({
            reason: "host_refused",
            message:
              cause instanceof Error
                ? cause.message
                : "The host did not serve the local endpoint.",
            cause,
          }),
      }),
      (served) =>
        Effect.promise(async () => {
          localEndpoints.delete(served)
          await served.close().catch(() => undefined)
        }),
    ).pipe(Effect.map((served) => ({ baseUrl: served.baseUrl })))
  const inAttemptScope = <E>(
    serve: Effect.Effect<
      { readonly baseUrl: string },
      E,
      Crypto.Crypto | Scope.Scope
    >,
  ) =>
    Effect.gen(function* () {
      if (closed) return yield* scopeClosed()
      const endpointScope = yield* Scope.fork(attemptScope)
      const served = yield* serve.pipe(
        Scope.provide(endpointScope),
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? Scope.close(endpointScope, exit) : Effect.void,
        ),
      )
      if (closed) {
        yield* Scope.close(endpointScope, Exit.void)
        return yield* scopeClosed()
      }
      return {
        baseUrl: served.baseUrl,
        close: () => Effect.runPromise(Scope.close(endpointScope, Exit.void)),
      }
    }).pipe(Effect.provide(NodeCrypto.layer), Effect.runPromise)
  return {
    suspend: async () => {
      await Promise.all(
        [...localEndpoints].map((endpoint) => endpoint.suspend()),
      )
    },
    resume: () => {
      for (const endpoint of localEndpoints) endpoint.resume()
    },
    claimLocalHttpPort:
      availablePorts === undefined
        ? undefined
        : () =>
            Effect.gen(function* () {
              if (closed) return yield* scopeClosed()
              const port = availablePorts.values().next().value
              if (port === undefined)
                return yield* new ModelTransportEndpointError({
                  reason: "host_refused",
                  message:
                    "The worker's declared local HTTP ports are already in use.",
                })
              availablePorts.delete(port)
              let released = false
              return {
                port,
                release: () => {
                  if (!released && !closed) availablePorts.add(port)
                  released = true
                },
              }
            }).pipe(Effect.runPromise),
    serveHttp: (transport, input, adapters, admitted) =>
      inAttemptScope(servedInRuntime(transport, input, adapters, admitted)),
    serveLocal: (handle) =>
      inAttemptScope(
        hostServedLocal !== undefined
          ? localServedByHost(hostServedLocal, handle)
          : availablePorts === undefined && sharedPort === undefined
            ? serveLocalEndpoint({ handle })
            : servedOnDeclaredPort(handle),
      ),
    largestRequestReceived: () =>
      Math.max(
        0,
        ...[...localEndpoints].map((endpoint) => endpoint.largestReceived()),
      ),
    forgetRequestsReceived: () => {
      for (const endpoint of localEndpoints) endpoint.forgetReceived()
    },
    localEndpointEnded,
    close: () => {
      closed = true
      availablePorts?.clear()
      return Effect.runPromise(Scope.close(attemptScope, Exit.void))
    },
  }
}
