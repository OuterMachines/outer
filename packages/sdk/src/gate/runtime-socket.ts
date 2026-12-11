import type { RuntimeEventEnvelope } from "@outer/gate/contracts/event-bus"
import type {
  RuntimeRpcClientMethod,
  RuntimeRpcClientResult,
  RuntimeRpcInitializeResult,
  RuntimeRpcServerMessage,
  RuntimeRpcSpaceFollowParams,
  SpaceViewChange,
} from "@outer/gate/contracts/runtime-rpc"
import {
  RuntimeRpcClientResultSchemaByMethod,
  RuntimeRpcInitializeResultSchema,
  RuntimeRpcServerMessageSchema,
  RuntimeRpcSpaceFollowWireParamsSchema,
} from "@outer/gate/contracts/runtime-rpc"
import {
  CONTRACT_REVISION,
  CONTRACT_REVISION_QUERY,
} from "@outer/gate/contracts/contract-revision"
import {
  type ContractSocketTranslator,
  makeContractSocketTranslator,
} from "@outer/gate/contracts/contract-translation"
import { Clock, Effect, Fiber, Option, Predicate, Schema } from "effect"
import type { SdkBoundaryRecord, SdkBoundaryValue } from "./boundary-values.js"
import { decodeGatewayResult } from "#gate/result-mismatch"
import {
  outerContractFetch,
  contractRefusalOf,
  contractRevisionToSpeak,
} from "#gate/contract-revision"

export type GatewayRuntimeEvent = RuntimeEventEnvelope

export type GatewayAppEventSocketEvent = RuntimeEventEnvelope

export interface GatewayRuntimeSocket {
  subscribeSpace(spaceSlug: string): void
  unsubscribeSpace(spaceSlug: string): void
  close(code?: number, reason?: string): void
}

export type GatewaySocketPosition = {
  readonly connectionId: string
  readonly seq: number
}

export interface RuntimeCommandSocket extends GatewayRuntimeSocket {
  readonly runtimeInstanceId: string
  readonly spaceViews: boolean
  followSpace(params: RuntimeRpcSpaceFollowParams): Promise<void>
  unfollowSpace(spaceSlug: string): void
  openedThread(taskId: string): void
  request<Method extends RuntimeRpcClientMethod>(input: {
    action: Method
    payload: SdkBoundaryValue
    signal?: AbortSignal
  }): Promise<RuntimeRpcClientResult<Method>>
}

type RuntimeSocketMessageEvent = {
  data: string
}

export const GATEWAY_SOCKET_KEEPALIVE_PING_MILLIS = 120_000

export const GATEWAY_SOCKET_KEEPALIVE_ANSWER_MILLIS = 60_000

export const GATEWAY_SOCKET_KEEPALIVE_UNANSWERED_PINGS = 3

export const GATEWAY_SOCKET_CONNECT_MILLIS = 10_000

export const GATEWAY_SOCKET_CONNECT_MOST_MILLIS = 60_000

const connectBounds = new Map<string, number>()

export type ConnectProgress = { reached: boolean }

const closeCodeSendable = (code: number) =>
  code === 1000 || (code >= 3000 && code <= 4999)

const sendableCloseCode = (code: number) =>
  closeCodeSendable(code) ? code : 4000 + (code % 1000)

type RuntimeSocketEventMap = {
  open: SdkBoundaryValue
  close: SdkBoundaryValue
  error: SdkBoundaryValue
  message: RuntimeSocketMessageEvent
}

type RuntimeSocketProtocols = string | Array<string>

export type GatewaySocketClosed = {
  readonly code: number | null
  readonly reason: string
  readonly closedBy: "this_end" | "other_end"
}

function gatewaySocketClosed(
  event: SdkBoundaryValue,
  closedHere: boolean,
): GatewaySocketClosed {
  return {
    code:
      Predicate.hasProperty(event, "code") && Predicate.isNumber(event.code)
        ? event.code
        : null,
    reason:
      Predicate.hasProperty(event, "reason") && Predicate.isString(event.reason)
        ? event.reason
        : "",
    closedBy: closedHere ? "this_end" : "other_end",
  }
}

export interface RuntimeSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener<Type extends keyof RuntimeSocketEventMap>(
    type: Type,
    listener: (event: RuntimeSocketEventMap[Type]) => void,
  ): void
  removeEventListener<Type extends keyof RuntimeSocketEventMap>(
    type: Type,
    listener: (event: RuntimeSocketEventMap[Type]) => void,
  ): void
}

const RuntimeCommandLeaseCapabilitiesSchema = Schema.Struct({
  commandSocket: Schema.Literal(true),
  uploads: Schema.optional(Schema.Boolean),
})

const RuntimeCommandLeaseComputerAuthRequirementSchema = Schema.Struct({
  kind: Schema.Literal("computer_principal"),
  principal: Schema.Literal("computer_token"),
  bearerHeader: Schema.Literal("authorization"),
  webSocketSubprotocolPrefix: Schema.Literal("outer.bearer.v1."),
})

const RuntimeCommandLeaseBaseSchema = Schema.Struct({
  leaseId: Schema.String,
  runtimeInstanceId: Schema.String,
  socketUrl: Schema.String,
  token: Schema.String,
  expiresAt: Schema.String,
  capabilities: RuntimeCommandLeaseCapabilitiesSchema,
  maxFrameBytes: Schema.Number,
})

const RuntimeCommandLeaseSchema = Schema.Union([
  Schema.Struct({
    ...RuntimeCommandLeaseBaseSchema.fields,
    transportMode: Schema.Literal("direct"),
  }),
  Schema.Struct({
    ...RuntimeCommandLeaseBaseSchema.fields,
    transportMode: Schema.Literal("network"),
    computerAuth: RuntimeCommandLeaseComputerAuthRequirementSchema,
  }),
])
export type RuntimeCommandLease = Schema.Schema.Type<
  typeof RuntimeCommandLeaseSchema
>

interface BaseConnectSocketOptions {
  baseUrl: string
  authToken?: string
  fetch?: typeof fetch
  signal?: AbortSignal
  webSocketFactory?: (
    url: string,
    protocols?: RuntimeSocketProtocols,
  ) => RuntimeSocketLike
  onClose?: () => void
  onError?: (error: SdkBoundaryValue) => void
}

export interface ConnectGatewayRuntimeSocketOptions extends BaseConnectSocketOptions {
  clientKind?: string
  shellMode?: "desktop" | "web-attached" | "web-detached"
  profileKind?: "local" | "remote"
  origin?: string
  runtimeLeasePath: string
  spaceSlug?: string | null
  onEvent?: (
    event: GatewayRuntimeEvent,
    position: GatewaySocketPosition | null,
  ) => void
  onSpaceView?: (
    change: SpaceViewChange,
    position: GatewaySocketPosition | null,
  ) => void
  lease?: RuntimeCommandLease | undefined
}

const RuntimeCommandLeaseResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: RuntimeCommandLeaseSchema,
})
const decodeRuntimeCommandLeaseResponse = Schema.decodeUnknownOption(
  RuntimeCommandLeaseResponseSchema,
)

type PendingRequest = {
  resolve: (value: SdkBoundaryValue) => void
  reject: (error: Error) => void
}

function rpcIdKey(id: string | number | null): string | null {
  return id === null ? null : String(id)
}

function rpcRequest(
  id: string,
  method: string,
  params?: SdkBoundaryValue,
): SdkBoundaryRecord & { readonly id: string } {
  return {
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  }
}

function createAbortError(): Error {
  const error = new Error("The operation was aborted.")
  error.name = "AbortError"
  return error
}

export type GatewaySocketError = Error & {
  code?: string
  status?: number
  data?: SdkBoundaryValue
}

export const GATEWAY_SOCKET_REQUEST_REFUSED_CODE = "-32004"

const GATEWAY_SOCKET_REFUSED_RETRIES = 20

const GATEWAY_SOCKET_RESENT_UNTIL_CLOSED = "channels.outbound.ack"

const GATEWAY_SOCKET_WAITING_RETRY_MILLIS = 250

const RequestRefusalSchema = Schema.Struct({
  code: Schema.Literal(GATEWAY_SOCKET_REQUEST_REFUSED_CODE),
})

const refusedRetryMillis = (error: Error): number | null =>
  Option.match(Schema.decodeUnknownOption(RequestRefusalSchema)(error), {
    onNone: () => null,
    onSome: () => GATEWAY_SOCKET_WAITING_RETRY_MILLIS,
  })

const waitBeforeRetry = (millis: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, millis)
    signal?.addEventListener("abort", done, { once: true })
  })

function createRuntimeSocketError(
  message: string,
  code?: string,
  status?: number,
  data?: SdkBoundaryValue,
): GatewaySocketError {
  const error: GatewaySocketError = new Error(message)
  if (code) {
    error.code = code
  }
  if (typeof status === "number") {
    error.status = status
  }
  if (data !== undefined) {
    error.data = data
  }
  return error
}

function decodeRuntimeInitializeResult(
  value: SdkBoundaryValue,
): RuntimeRpcInitializeResult {
  const decoded = Schema.decodeUnknownOption(RuntimeRpcInitializeResultSchema)(
    value,
  )
  if (decoded._tag === "Some") return decoded.value
  throw createRuntimeSocketError(
    "Runtime socket returned an invalid initialize response",
    "runtime_protocol_invalid",
  )
}

function getWebSocketFactory(
  input?: BaseConnectSocketOptions["webSocketFactory"],
): (url: string, protocols?: RuntimeSocketProtocols) => RuntimeSocketLike {
  if (input) return input

  return (url: string, protocols?: RuntimeSocketProtocols) => {
    if (typeof WebSocket === "undefined") {
      throw new Error("WebSocket is not available in this place")
    }

    // SAFETY: The platform WebSocket provides the RuntimeSocketLike methods consumed by this adapter.
    return new WebSocket(url, protocols) as RuntimeSocketLike
  }
}

function resolveFetch(input?: typeof fetch): typeof fetch {
  const fetchImpl = input ?? globalThis.fetch
  if (!fetchImpl) {
    throw new Error("fetch is not available in this place")
  }
  return outerContractFetch(fetchImpl)
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().length > 0 ? baseUrl : "http://127.0.0.1:4040"
}

function createRequestId(prefix: string): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `${prefix}:${crypto.randomUUID()}`
  }

  return `${prefix}:${Date.now().toString(36)}:${Math.random()
    .toString(36)
    .slice(2, 10)}`
}

function registerAbort(
  signal: AbortSignal | undefined,
  onAbort: () => void,
): VoidFunction {
  if (!signal) {
    return () => undefined
  }

  if (signal.aborted) {
    onAbort()
    return () => undefined
  }

  signal.addEventListener("abort", onAbort, { once: true })
  return () => {
    signal.removeEventListener("abort", onAbort)
  }
}

function parseRuntimeCommandLease(
  payload: SdkBoundaryValue,
): RuntimeCommandLease {
  const decoded = decodeRuntimeCommandLeaseResponse(payload)
  if (decoded._tag === "None") {
    throw new Error("Runtime lease response was invalid")
  }
  return decoded.value.data
}

const SOCKET_BEARER_SUBPROTOCOL_PREFIX = "outer.bearer.v1."

function runtimeSocketUrlForBase(socketUrl: string, baseUrl: string): string {
  const parsedSocket = new URL(socketUrl)
  const parsedBase = new URL(normalizeBaseUrl(baseUrl))
  parsedSocket.protocol = parsedBase.protocol === "https:" ? "wss:" : "ws:"
  parsedSocket.host = parsedBase.host
  return parsedSocket.toString()
}

function gatewaySocketUrl(socketUrl: string, revision: number): string {
  const url = new URL(socketUrl)
  url.searchParams.delete("token")
  url.searchParams.delete("ticket")
  url.searchParams.set(CONTRACT_REVISION_QUERY, String(revision))
  return url.toString()
}

function runtimeSocketProtocols(token: string): Array<string> {
  return [`${SOCKET_BEARER_SUBPROTOCOL_PREFIX}${token}`]
}

export async function fetchRuntimeCommandLease(
  input: Omit<ConnectGatewayRuntimeSocketOptions, "lease">,
): Promise<RuntimeCommandLease> {
  const requestUrl = new URL(
    input.runtimeLeasePath,
    normalizeBaseUrl(input.baseUrl),
  )
  const headers = new Headers({
    "content-type": "application/json",
  })
  const trimmedAuthToken = input.authToken?.trim()
  if (trimmedAuthToken) {
    headers.set("authorization", `Bearer ${trimmedAuthToken}`)
  }

  const body = {
    clientKind:
      input.clientKind ?? (input.shellMode === "desktop" ? "desktop" : "web"),
    ...(input.shellMode ? { shellMode: input.shellMode } : undefined),
    ...(input.profileKind ? { profileKind: input.profileKind } : undefined),
    ...(input.origin ? { origin: input.origin } : undefined),
    ...(input.spaceSlug ? { spaceSlug: input.spaceSlug } : undefined),
  }

  const response = await resolveFetch(input.fetch)(requestUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    redirect: "error",
    signal: input.signal ?? AbortSignal.timeout(30_000),
  })

  if (!response.ok) {
    const errorCode =
      response.status === 503 ? "runtime_not_ready" : "runtime_lease_failed"
    const payload: SdkBoundaryValue = await response.json().catch(() => null)
    const record = Predicate.isObject(payload) ? payload : {}
    const data = Predicate.isObject(record.data) ? record.data : {}
    const message =
      Predicate.isString(data.message) && data.message.trim()
        ? data.message.trim()
        : `Runtime lease request failed: ${response.status} ${response.statusText}`

    throw createRuntimeSocketError(message, errorCode, response.status)
  }

  return parseRuntimeCommandLease(await response.json())
}

type GatewaySocketPath = "runtime" | "app"

export type GatewaySocketNotification = Extract<
  RuntimeRpcServerMessage,
  { readonly method: string }
>

export interface GatewaySocketClient {
  readonly closed: boolean
  request(
    method: string,
    params?: SdkBoundaryValue,
    signal?: AbortSignal,
  ): Promise<SdkBoundaryValue>
  send(method: string, params?: SdkBoundaryValue): void
  close(code?: number, reason?: string): void
}

export async function openGatewaySocket(input: {
  readonly url: string
  readonly path: GatewaySocketPath
  readonly protocols?: Array<string>
  readonly revisionBaseUrl?: string
  readonly signal?: AbortSignal
  readonly webSocketFactory?: BaseConnectSocketOptions["webSocketFactory"]
  readonly closeQuietly?: boolean
  readonly onNotification?: (
    notification: GatewaySocketNotification,
    seq: number,
  ) => void
  readonly onClose?: (error: Error | null, ending: GatewaySocketClosed) => void
  readonly onError?: (error: SdkBoundaryValue) => void
  readonly keepalive?: boolean
}): Promise<GatewaySocketClient> {
  if (input.signal?.aborted) throw createAbortError()
  const speak = contractRevisionToSpeak(input.revisionBaseUrl ?? input.url)
  const contract: ContractSocketTranslator | null =
    speak === CONTRACT_REVISION
      ? null
      : makeContractSocketTranslator({
          socket: input.path,
          app: CONTRACT_REVISION,
          gateway: speak,
        })
  const socket = getWebSocketFactory(input.webSocketFactory)(
    gatewaySocketUrl(input.url, speak),
    input.protocols,
  )
  const pendingRequests = new Map<string, PendingRequest>()
  const early: Array<RuntimeSocketMessageEvent> = []
  let closed = false
  let opened = false
  let received = 0
  let closeError: Error | null = null
  let closeReported = false
  const reportClose = (error: Error | null, ending: GatewaySocketClosed) => {
    if (closeReported || !opened) return
    closeReported = true
    input.onClose?.(error, ending)
  }
  let keepalive: Fiber.Fiber<void> | undefined
  const stopKeepalive = () => {
    const running = keepalive
    keepalive = undefined
    if (running !== undefined) Effect.runFork(Fiber.interrupt(running))
  }
  let receive = (event: RuntimeSocketMessageEvent) => {
    early.push(event)
  }

  const rejectPending = (error: Error) => {
    for (const pending of pendingRequests.values()) pending.reject(error)
    pendingRequests.clear()
  }

  const closeSocket = (code?: number, reason?: string) => {
    if (closed) return
    closed = true
    stopKeepalive()
    Effect.runSync(
      Effect.try(() =>
        code === undefined
          ? socket.close()
          : socket.close(sendableCloseCode(code), reason),
      ).pipe(
        Effect.catch(() => Effect.try(() => socket.close())),
        Effect.catch(() =>
          Effect.sync(() =>
            reportClosedHere(
              code === undefined ? 1000 : sendableCloseCode(code),
              reason ?? "",
            ),
          ),
        ),
      ),
    )
  }

  const reportClosedHere = (code: number, reason: string) => {
    const error =
      closeError ??
      createRuntimeSocketError("Gateway socket closed", "socket_closed")
    socket.removeEventListener("message", handleMessage)
    socket.removeEventListener("close", handleClose)
    socket.removeEventListener("error", handleError)
    rejectPending(error)
    reportClose(closeError, { code, reason, closedBy: "this_end" })
  }

  const handleMessage = (event: RuntimeSocketMessageEvent) => receive(event)
  const handleClose = (event: SdkBoundaryValue) => {
    const ending = gatewaySocketClosed(event, closed)
    closed = true
    stopKeepalive()
    const error =
      closeError ??
      createRuntimeSocketError("Gateway socket closed", "socket_closed")
    rejectPending(error)
    reportClose(closeError, ending)
  }
  const handleError = (error: SdkBoundaryValue) => {
    input.onError?.(error)
  }
  socket.addEventListener("message", handleMessage)
  socket.addEventListener("close", handleClose)
  socket.addEventListener("error", handleError)

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      socket.removeEventListener("open", handleOpen)
      socket.removeEventListener("close", handleEarlyClose)
      socket.removeEventListener("error", handleEarlyError)
      input.signal?.removeEventListener("abort", handleAbort)
    }
    const handleAbort = () => {
      cleanup()
      closeSocket(1000, "aborted")
      reject(createAbortError())
    }
    const handleOpen = () => {
      cleanup()
      opened = true
      resolve()
    }
    const handleEarlyClose = () => {
      cleanup()
      reject(
        createRuntimeSocketError(
          "Gateway socket closed before it connected",
          "socket_closed_before_connect",
        ),
      )
    }
    const handleEarlyError = () => {
      cleanup()
      closeSocket()
      reject(
        createRuntimeSocketError(
          "Gateway socket failed to connect",
          "socket_connect_failed",
        ),
      )
    }
    socket.addEventListener("open", handleOpen)
    socket.addEventListener("close", handleEarlyClose)
    socket.addEventListener("error", handleEarlyError)
    input.signal?.addEventListener("abort", handleAbort, { once: true })
  })

  receive = (event: RuntimeSocketMessageEvent) => {
    let parsed: SdkBoundaryValue
    try {
      parsed = JSON.parse(event.data)
    } catch (error) {
      input.onError?.(error)
      return
    }
    if (
      Predicate.isObject(parsed) &&
      Predicate.hasProperty(parsed, "method") &&
      !Predicate.hasProperty(parsed, "id")
    ) {
      const numbered = Predicate.hasProperty(parsed, "seq")
        ? parsed.seq
        : received + 1
      if (numbered !== received + 1) {
        closeError = createRuntimeSocketError(
          `Gateway socket frame ${String(numbered)} followed frame ${received}, so frames were lost`,
          "socket_frames_lost",
        )
        closeSocket(1002, "socket_frames_lost")
        return
      }
      received += 1
    }
    if (
      Predicate.isObject(parsed) &&
      Predicate.hasProperty(parsed, "id") &&
      Predicate.hasProperty(parsed, "seq") &&
      Predicate.isNumber(parsed.seq) &&
      parsed.seq > received
    ) {
      closeError = createRuntimeSocketError(
        `Gateway socket answer named frame ${String(parsed.seq)} after frame ${received}, so frames were lost`,
        "socket_frames_lost",
      )
      closeSocket(1002, "socket_frames_lost")
      return
    }
    const route = contract?.response(parsed) ?? null
    const translated = route === null ? { frame: parsed } : route.translate()
    if (translated === null) return
    const result = Schema.decodeUnknownOption(RuntimeRpcServerMessageSchema)(
      translated.frame,
    )
    if (result._tag === "None") {
      input.onError?.(new Error("Gateway socket returned an invalid frame"))
      return
    }
    const message: RuntimeRpcServerMessage = result.value
    if ("method" in message) {
      if (message.method === "goaway") {
        closeError = createRuntimeSocketError(
          message.params.message,
          message.params.code,
        )
        input.onNotification?.(message, received)
        closeSocket(1012, message.params.code)
        return
      }
      input.onNotification?.(message, received)
      return
    }
    const responseId = rpcIdKey(message.id)
    if (!responseId) {
      if ("error" in message)
        input.onError?.(
          createRuntimeSocketError(
            message.error.message || "Gateway socket refused a frame",
            String(message.error.code),
            undefined,
            message.error.data,
          ),
        )
      return
    }
    const pending = pendingRequests.get(responseId)
    if (!pending) return
    pendingRequests.delete(responseId)
    if ("result" in message) {
      pending.resolve(message.result)
      return
    }
    pending.reject(
      contractRefusalOf(message.error.data) ??
        createRuntimeSocketError(
          message.error.message || "Gateway socket request failed",
          String(message.error.code),
          undefined,
          message.error.data,
        ),
    )
  }
  for (const event of early.splice(0)) receive(event)

  const write = (message: SdkBoundaryRecord) => {
    socket.send(
      JSON.stringify(contract === null ? message : contract.request(message)),
    )
  }

  const requestOnce = (
    method: Parameters<GatewaySocketClient["request"]>[0],
    params: Parameters<GatewaySocketClient["request"]>[1],
    signal: Parameters<GatewaySocketClient["request"]>[2],
  ) =>
    new Promise<SdkBoundaryValue>((resolve, reject) => {
      if (closed) {
        reject(
          closeError ??
            createRuntimeSocketError(
              "Gateway socket is closed",
              "socket_closed",
            ),
        )
        return
      }
      const id = createRequestId(`socket-${method}`)
      const unregisterAbort = registerAbort(signal, () => {
        pendingRequests.delete(id)
        reject(createAbortError())
      })
      pendingRequests.set(id, {
        resolve(value) {
          unregisterAbort()
          resolve(value)
        },
        reject(error) {
          unregisterAbort()
          reject(error)
        },
      })
      try {
        write(rpcRequest(id, method, params))
      } catch (error) {
        unregisterAbort()
        pendingRequests.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })

  const client: GatewaySocketClient = {
    get closed() {
      return closed
    },
    request: async (method, params, signal) => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await requestOnce(method, params, signal)
        } catch (error) {
          const retryAfter =
            error instanceof Error ? refusedRetryMillis(error) : null
          if (
            retryAfter === null ||
            (attempt >= GATEWAY_SOCKET_REFUSED_RETRIES &&
              method !== GATEWAY_SOCKET_RESENT_UNTIL_CLOSED) ||
            closed ||
            signal?.aborted === true
          )
            throw error
          await waitBeforeRetry(retryAfter, signal)
        }
      }
    },
    send(method, params) {
      if (closed) return
      try {
        write(rpcRequest(createRequestId(`socket-${method}`), method, params))
      } catch (error) {
        input.onError?.(error)
      }
    },
    close(code, reason) {
      if (input.closeQuietly === true) {
        socket.removeEventListener("message", handleMessage)
        socket.removeEventListener("close", handleClose)
        socket.removeEventListener("error", handleError)
      }
      closeSocket(code, reason)
      rejectPending(
        closeError ??
          createRuntimeSocketError("Gateway socket closed", "socket_closed"),
      )
    },
  }

  const abandon = (error: Error) => {
    if (closed) return
    closeError = error
    socket.removeEventListener("message", handleMessage)
    socket.removeEventListener("close", handleClose)
    socket.removeEventListener("error", handleError)
    closeSocket(1001, "keepalive timeout")
    rejectPending(error)
    reportClose(error, {
      code: sendableCloseCode(1001),
      reason: "keepalive timeout",
      closedBy: "this_end",
    })
  }

  const keepaliveOpen = () => !closed
  const keepaliveLost = () => {
    keepalive = undefined
    abandon(
      createRuntimeSocketError(
        `The Gateway answered none of ${GATEWAY_SOCKET_KEEPALIVE_UNANSWERED_PINGS} keepalive pings, so the connection is taken as lost`,
        "keepalive_timeout",
      ),
    )
  }
  const keepaliveRound = Effect.gen(function* () {
    let misses = 0
    let nextPingAt =
      (yield* Clock.currentTimeMillis) + GATEWAY_SOCKET_KEEPALIVE_PING_MILLIS
    while (keepaliveOpen()) {
      const now = yield* Clock.currentTimeMillis
      yield* Effect.sleep(Math.max(0, nextPingAt - now))
      nextPingAt += GATEWAY_SOCKET_KEEPALIVE_PING_MILLIS
      let ponged = false
      yield* Effect.sync(() => {
        client.request("ping").then(
          () => {
            ponged = true
          },
          () => undefined,
        )
      })
      yield* Effect.sleep(GATEWAY_SOCKET_KEEPALIVE_ANSWER_MILLIS)
      misses = ponged ? 0 : misses + 1
      if (misses >= GATEWAY_SOCKET_KEEPALIVE_UNANSWERED_PINGS) {
        yield* Effect.sync(keepaliveLost)
        break
      }
    }
  })
  if (!closed && input.keepalive === true)
    keepalive = Effect.runFork(keepaliveRound)

  return client
}

export async function withGatewaySocketConnectBound<A>(
  gateway: string,
  signal: AbortSignal | undefined,
  connect: (signal: AbortSignal, progress: ConnectProgress) => Promise<A>,
): Promise<A> {
  const bound = connectBounds.get(gateway) ?? GATEWAY_SOCKET_CONNECT_MILLIS
  const connecting = new AbortController()
  const progress: ConnectProgress = { reached: false }
  let timedOut = false
  const giveUp = setTimeout(() => {
    timedOut = true
    connecting.abort()
  }, bound)
  const abandon = () => connecting.abort()
  signal?.addEventListener("abort", abandon, { once: true })
  if (signal?.aborted === true) connecting.abort()
  try {
    const connected = await connect(connecting.signal, progress)
    connectBounds.delete(gateway)
    return connected
  } catch (error) {
    if (timedOut && progress.reached)
      connectBounds.set(
        gateway,
        Math.min(bound * 2, GATEWAY_SOCKET_CONNECT_MOST_MILLIS),
      )
    else if (timedOut) connectBounds.delete(gateway)
    throw error
  } finally {
    clearTimeout(giveUp)
    signal?.removeEventListener("abort", abandon)
  }
}

export async function connectRuntimeCommandSocket(
  input: ConnectGatewayRuntimeSocketOptions,
): Promise<RuntimeCommandSocket> {
  return await withGatewaySocketConnectBound(
    normalizeBaseUrl(input.baseUrl),
    input.signal,
    (signal, progress) =>
      connectRuntimeCommandSocketWithin(input, signal, progress),
  )
}

async function connectRuntimeCommandSocketWithin(
  input: ConnectGatewayRuntimeSocketOptions,
  signal: AbortSignal,
  progress: ConnectProgress,
): Promise<RuntimeCommandSocket> {
  const lease =
    input.lease ?? (await fetchRuntimeCommandLease({ ...input, signal }))
  progress.reached = input.lease === undefined
  let runtimeInstanceId = lease.runtimeInstanceId
  let connectionId: string | null = null
  const socket = await openGatewaySocket({
    keepalive: true,
    url: runtimeSocketUrlForBase(lease.socketUrl, input.baseUrl),
    path: "runtime",
    closeQuietly: true,
    protocols: runtimeSocketProtocols(lease.token),
    revisionBaseUrl: normalizeBaseUrl(input.baseUrl),
    signal,
    webSocketFactory: input.webSocketFactory,
    onError: input.onError,
    onClose: () => input.onClose?.(),
    onNotification: (message, seq) => {
      if (message.method === "runtime.event") {
        const event = message.params.event
        const connectedInstanceId =
          event.type === "server.connected"
            ? event.properties?.runtimeInstanceId
            : undefined
        if (typeof connectedInstanceId === "string" && connectedInstanceId)
          runtimeInstanceId = connectedInstanceId
        const connectedSocket =
          event.type === "server.connected"
            ? event.properties?.["socketConnectionId"]
            : undefined
        if (typeof connectedSocket === "string" && connectedSocket)
          connectionId = connectedSocket
        input.onEvent?.(
          event,
          connectionId === null ? null : { connectionId, seq },
        )
        return
      }
      if (message.method === "space.view")
        input.onSpaceView?.(
          message.params,
          connectionId === null ? null : { connectionId, seq },
        )
    },
  })
  progress.reached = true
  const subjectTurns = new Map<string, Promise<void>>()
  const inSubjectOrder = <A>(
    subject: string,
    run: () => Promise<A>,
  ): Promise<A> => {
    const next = (subjectTurns.get(subject) ?? Promise.resolve()).then(run)
    const turn = next.then(
      () => undefined,
      () => undefined,
    )
    subjectTurns.set(subject, turn)
    void turn.then(() => {
      if (subjectTurns.get(subject) === turn) subjectTurns.delete(subject)
    })
    return next
  }
  const control = (
    subject: string,
    method: string,
    params: SdkBoundaryRecord,
  ) => {
    void inSubjectOrder(subject, () => socket.request(method, params)).catch(
      (error) => input.onError?.(error),
    )
  }
  const initialized = await socket
    .request(
      "initialize",
      {
        contractRevision: contractRevisionToSpeak(
          normalizeBaseUrl(input.baseUrl),
        ),
        client: { name: "@outer/sdk" },
        capabilities: { runtimeEvents: true, spaceViews: true, uploads: false },
      },
      signal,
    )
    .then(decodeRuntimeInitializeResult)
    .catch((error) => {
      socket.close()
      return Promise.reject(error)
    })
  const spaceViews = initialized.capabilities["spaceViews"] === true

  return {
    get runtimeInstanceId() {
      return runtimeInstanceId
    },
    spaceViews,
    async followSpace(params: RuntimeRpcSpaceFollowParams) {
      await inSubjectOrder(`space:${params.spaceSlug}`, () =>
        socket.request("space.follow", encodeSpaceFollowParams(params)),
      )
    },
    unfollowSpace(spaceSlug: string) {
      control(`space:${spaceSlug}`, "space.unfollow", { spaceSlug })
    },
    subscribeSpace(spaceSlug: string) {
      control(`space:${spaceSlug}`, "space.subscribe", { spaceSlug })
    },
    unsubscribeSpace(spaceSlug: string) {
      control(`space:${spaceSlug}`, "space.unsubscribe", { spaceSlug })
    },
    openedThread(taskId: string) {
      void socket.request("thread.opened", { taskId }).catch(() => undefined)
    },
    request: async <Method extends RuntimeRpcClientMethod>(requestInput: {
      action: Method
      payload: SdkBoundaryValue
      signal?: AbortSignal
    }): Promise<RuntimeRpcClientResult<Method>> =>
      decodeGatewayResult(
        requestInput.action,
        RuntimeRpcClientResultSchemaByMethod[requestInput.action],
        await socket.request(
          requestInput.action,
          requestInput.payload,
          requestInput.signal,
        ),
      ),
    close(code?: number, reason?: string) {
      socket.close(code, reason)
    },
  }
}

const encodeSpaceFollowParams = Schema.encodeSync(
  RuntimeRpcSpaceFollowWireParamsSchema,
)

export async function connectGatewayRuntimeSocket(
  input: ConnectGatewayRuntimeSocketOptions,
): Promise<GatewayRuntimeSocket> {
  const socket = await connectRuntimeCommandSocket(input)
  return {
    subscribeSpace(spaceSlug) {
      socket.subscribeSpace(spaceSlug)
    },
    unsubscribeSpace(spaceSlug) {
      socket.unsubscribeSpace(spaceSlug)
    },
    close(code, reason) {
      socket.close(code, reason)
    },
  }
}
