import {
  OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION,
  ProcessorModelTransportError,
  type ProcessorModelTransportEvent,
  type ProcessorModelTransportRuntime,
} from "./model-transport.js"
import { modelRequestWithAgedImages } from "./model-request-images.js"
import type { ProcessorPlainValue } from "./types.js"
import { isRunnerEnvelopeTooLarge } from "@outer/invocation-runtime-protocol"

type ModelTransportCallState = {
  readonly semanticRequestId: string
  nextPhysicalAttemptIndex: number
}

type ModelTransportAttemptIdentity = {
  readonly semanticRequestId: string
  readonly physicalAttemptIndex: number
  readonly relationship: "initial" | "retry"
}

type AuthorizedModelTransportCallIdentity =
  | { readonly kind: "model_turn" }
  | { readonly kind: "per_call"; readonly semanticRequestNamespace: string }

type AuthorizedModelTransportFetchOptions = {
  readonly callIdentity?: AuthorizedModelTransportCallIdentity
}

const modelTransportCallStates = new WeakMap<
  ProcessorModelTransportRuntime,
  ModelTransportCallState
>()

const modelTransportCallOrdinals = new WeakMap<
  ProcessorModelTransportRuntime,
  Map<string, number>
>()

const DECODED_RESPONSE_HEADERS = new Set(["content-encoding", "content-length"])
const COMPLETE_REQUEST_BODY_MAX_BYTES = 1024 * 1024
const STREAMED_REQUEST_FRAME_BYTES = 256 * 1024
const JSON_CONTENT_TYPE = /^application\/(?:[\w.+-]+\+)?json(?:;|$)/iu

export function beginAuthorizedModelTransportTurn(
  transport: ProcessorModelTransportRuntime,
  semanticRequestNamespace = "model-turn",
): number {
  const turnIndex = transport.beginModelTurn()
  modelTransportCallStates.set(transport, {
    semanticRequestId: `${semanticRequestNamespace}:${turnIndex}`,
    nextPhysicalAttemptIndex: 0,
  })
  return turnIndex
}

function nextTurnAttempt(
  transport: ProcessorModelTransportRuntime,
): ModelTransportAttemptIdentity {
  const current = modelTransportCallStates.get(transport) ?? {
    semanticRequestId: "model-turn:unscoped",
    nextPhysicalAttemptIndex: 0,
  }
  const physicalAttemptIndex = current.nextPhysicalAttemptIndex
  current.nextPhysicalAttemptIndex += 1
  modelTransportCallStates.set(transport, current)
  return {
    semanticRequestId: current.semanticRequestId,
    physicalAttemptIndex,
    relationship: physicalAttemptIndex === 0 ? "initial" : "retry",
  }
}

function nextPerCallAttempt(
  transport: ProcessorModelTransportRuntime,
  semanticRequestNamespace: string,
): ModelTransportAttemptIdentity {
  const ordinals = modelTransportCallOrdinals.get(transport) ?? new Map()
  modelTransportCallOrdinals.set(transport, ordinals)
  const ordinal = (ordinals.get(semanticRequestNamespace) ?? 0) + 1
  ordinals.set(semanticRequestNamespace, ordinal)
  return {
    semanticRequestId: `${semanticRequestNamespace}:call:${ordinal}`,
    physicalAttemptIndex: 0,
    relationship: "initial",
  }
}

function nextAttempt(
  transport: ProcessorModelTransportRuntime,
  callIdentity: AuthorizedModelTransportCallIdentity = { kind: "model_turn" },
): ModelTransportAttemptIdentity {
  return callIdentity.kind === "per_call"
    ? nextPerCallAttempt(transport, callIdentity.semanticRequestNamespace)
    : nextTurnAttempt(transport)
}

function decodedModelTransportResponseHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers ?? {}).filter(
      ([name]) => !DECODED_RESPONSE_HEADERS.has(name.toLowerCase()),
    ),
  )
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
    "base64",
  )
}

function bytesFromBase64(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(value, "base64"))
}

function headersRecord(
  headers: Headers,
  bodyRewritten: boolean,
): Record<string, string> {
  return Object.fromEntries(
    [...headers.entries()].filter(
      ([name]) => !bodyRewritten || name.toLowerCase() !== "content-length",
    ),
  )
}

function isJsonRequest(headers: Headers) {
  return JSON_CONTENT_TYPE.test(headers.get("content-type")?.trim() ?? "")
}

function requestBodyFrames(body: Uint8Array): ReadonlyArray<Uint8Array> {
  const frames: Array<Uint8Array> = []
  for (
    let offset = 0;
    offset < body.byteLength;
    offset += STREAMED_REQUEST_FRAME_BYTES
  )
    frames.push(body.subarray(offset, offset + STREAMED_REQUEST_FRAME_BYTES))
  return frames
}

function messageFromUnknown(value: ProcessorPlainValue): string {
  return value instanceof Error ? value.message : String(value)
}

function requestTooLargeResponse(message: string): Response {
  return Response.json(
    { type: "error", error: { type: "request_too_large", message } },
    { status: 413 },
  )
}

function requestTargetFromUrl(value: string): string {
  const url = new URL(value)
  if (url.username || url.password || url.hash) {
    throw new Error(
      "Model transport requests may not contain userinfo or fragments.",
    )
  }
  return `${url.pathname}${url.search}`
}

export function createAuthorizedModelTransportFetch(
  transport: ProcessorModelTransportRuntime,
  options: AuthorizedModelTransportFetchOptions = {},
): typeof globalThis.fetch {
  // SAFETY: This adapter implements the Fetch request/response contract while routing transport bytes through the authorized runtime.
  return (async (resource, init) => {
    const request = new Request(resource, init)
    const method = request.method.toUpperCase()
    const sendsBody = method !== "GET" && method !== "HEAD"
    const jsonBody = sendsBody && isJsonRequest(request.headers)
    const forwardedStream =
      sendsBody && !jsonBody && init?.body instanceof ReadableStream
    const readBody =
      sendsBody && !forwardedStream
        ? new Uint8Array(await request.arrayBuffer())
        : undefined
    const agedBody =
      readBody !== undefined && jsonBody
        ? modelRequestWithAgedImages({
            body: readBody,
            contentEncoding: request.headers.get("content-encoding"),
          })
        : undefined
    const bodyBytes = agedBody ?? readBody
    const framedBody =
      bodyBytes !== undefined &&
      bodyBytes.byteLength > COMPLETE_REQUEST_BODY_MAX_BYTES
        ? requestBodyFrames(bodyBytes)
        : undefined
    const streamingRequestBody = forwardedStream || framedBody !== undefined

    let responseController:
      | ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>
      | undefined
    let responseDemandEpoch = 0
    let releaseResponseDemand: (() => void) | undefined
    let responseOpened = false
    let settled = false
    let responseBodyLocallyClosed = false
    let abortedBeforeStreamAllocation = false
    let streamId: string | undefined
    let resolveAllocated: (streamId: string) => void = () => undefined
    let rejectAllocated: (cause: unknown) => void = () => undefined
    let resolveOpened: (response: Response) => void = () => undefined
    let rejectOpened: (cause: unknown) => void = () => undefined
    const allocatedPromise = new Promise<string>((resolve, reject) => {
      resolveAllocated = resolve
      rejectAllocated = reject
    })
    if (!streamingRequestBody) {
      void allocatedPromise.catch(() => undefined)
    }
    const responsePromise = new Promise<Response>((resolve, reject) => {
      resolveOpened = resolve
      rejectOpened = reject
    })
    const responseBody = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        responseController = controller
      },
      pull() {
        responseDemandEpoch += 1
        releaseResponseDemand?.()
        releaseResponseDemand = undefined
      },
      cancel() {
        responseBodyLocallyClosed = true
        responseDemandEpoch += 1
        releaseResponseDemand?.()
        releaseResponseDemand = undefined
        if (streamId) {
          void transport
            .close({ streamId, reason: "response_body_cancelled" })
            .catch(() => undefined)
        }
      },
    })

    const waitForResponseDemand = (epoch: number): Promise<void> => {
      if (
        settled ||
        responseDemandEpoch !== epoch ||
        (responseController?.desiredSize ?? 1) > 0
      ) {
        return Promise.resolve()
      }
      return new Promise((resolve) => {
        if (
          settled ||
          responseDemandEpoch !== epoch ||
          (responseController?.desiredSize ?? 1) > 0
        ) {
          resolve()
          return
        }
        releaseResponseDemand = resolve
      })
    }

    const onEvent = async (event: ProcessorModelTransportEvent) => {
      const firstStreamEvent = streamId === undefined
      streamId = event.streamId
      if (
        firstStreamEvent &&
        abortedBeforeStreamAllocation &&
        event.type !== "closed" &&
        event.type !== "failed"
      ) {
        void transport
          .close({ streamId: event.streamId, reason: "request_aborted" })
          .catch(() => undefined)
      }
      switch (event.type) {
        case "opened": {
          resolveAllocated(event.streamId)
          // A streaming HTTP request is allocated before its request body has
          // been forwarded. The host sends that first allocation event without
          // response status; the second opened event is the provider response.
          if (event.transport === "http" && event.status === undefined) return
          responseOpened = true
          const noBody =
            method === "HEAD" ||
            event.status === 204 ||
            event.status === 205 ||
            event.status === 304
          resolveOpened(
            new Response(noBody ? null : responseBody, {
              status: event.status ?? 200,
              statusText: event.statusText ?? "",
              headers: decodedModelTransportResponseHeaders(event.headers),
            }),
          )
          return
        }
        case "frame":
          {
            if (responseBodyLocallyClosed) return
            const demandEpoch = responseDemandEpoch
            responseController?.enqueue(bytesFromBase64(event.data.data))
            await waitForResponseDemand(demandEpoch)
          }
          return
        case "closed":
          settled = true
          releaseResponseDemand?.()
          releaseResponseDemand = undefined
          if (!responseOpened) {
            const error = new Error(
              event.reason
                ? `Model transport closed before response opened: ${event.reason}`
                : "Model transport closed before response opened",
            )
            rejectOpened(error)
            rejectAllocated(error)
          } else if (!responseBodyLocallyClosed) {
            responseController?.close()
          }
          return
        case "failed": {
          settled = true
          releaseResponseDemand?.()
          releaseResponseDemand = undefined
          const error = new ProcessorModelTransportError(event.error)
          if (responseOpened && !responseBodyLocallyClosed) {
            responseController?.error(error)
          } else rejectOpened(error)
          rejectAllocated(error)
          return
        }
      }
    }

    const completion = transport.open(
      {
        protocolVersion: OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION,
        transport: "http",
        ...nextAttempt(transport, options.callIdentity),
        requestTarget: requestTargetFromUrl(request.url),
        method,
        headers: headersRecord(request.headers, agedBody !== undefined),
        ...(bodyBytes && bodyBytes.byteLength > 0 && framedBody === undefined
          ? {
              body: {
                encoding: "base64" as const,
                data: bytesToBase64(bodyBytes),
              },
            }
          : {}),
        requestBodyMode: streamingRequestBody ? "stream" : "complete",
      },
      onEvent,
      { signal: request.signal },
    )
    completion.catch((cause) => {
      if (settled) return
      settled = true
      const error =
        cause instanceof Error
          ? cause
          : new Error(`Model transport failed: ${messageFromUnknown(cause)}`)
      if (!responseOpened && isRunnerEnvelopeTooLarge(cause)) {
        resolveOpened(requestTooLargeResponse(cause.message))
        rejectAllocated(error)
        return
      }
      if (responseOpened && !responseBodyLocallyClosed) {
        responseController?.error(error)
      } else rejectOpened(error)
      rejectAllocated(error)
    })

    if (streamingRequestBody) {
      void (async () => {
        const allocatedStreamId = await allocatedPromise
        const sendFrame = (frame: Uint8Array) =>
          transport.send({
            streamId: allocatedStreamId,
            frame: { encoding: "base64", data: bytesToBase64(frame) },
            binary: true,
          })
        if (framedBody !== undefined) {
          for (const frame of framedBody) await sendFrame(frame)
        } else {
          const reader = request.body?.getReader()
          if (reader) {
            let readerFinished = false
            try {
              while (true) {
                const chunk = await reader.read()
                if (chunk.done) {
                  readerFinished = true
                  break
                }
                const value = chunk.value
                if (value.byteLength <= STREAMED_REQUEST_FRAME_BYTES) {
                  await sendFrame(value)
                } else {
                  for (
                    let offset = 0;
                    offset < value.byteLength;
                    offset += STREAMED_REQUEST_FRAME_BYTES
                  ) {
                    await sendFrame(
                      value.subarray(
                        offset,
                        Math.min(
                          value.byteLength,
                          offset + STREAMED_REQUEST_FRAME_BYTES,
                        ),
                      ),
                    )
                  }
                }
              }
            } finally {
              if (!readerFinished) {
                await reader.cancel().catch(() => undefined)
              }
              reader.releaseLock()
            }
          }
        }
        await transport.halfClose(allocatedStreamId)
      })().catch((cause) => {
        const error =
          cause instanceof Error ? cause : new Error(messageFromUnknown(cause))
        rejectOpened(error)
        if (streamId) {
          void transport
            .close({
              streamId,
              reason: "request_body_failed",
            })
            .catch(() => undefined)
        }
      })
    }

    const abort = () => {
      const error =
        request.signal.reason instanceof Error
          ? request.signal.reason
          : new DOMException("The model request was aborted.", "AbortError")
      responseBodyLocallyClosed = true
      responseDemandEpoch += 1
      releaseResponseDemand?.()
      releaseResponseDemand = undefined
      if (responseOpened) responseController?.error(error)
      else {
        rejectOpened(error)
        rejectAllocated(error)
      }
      if (streamId) {
        void transport
          .close({ streamId, reason: "request_aborted" })
          .catch(() => undefined)
      } else abortedBeforeStreamAllocation = true
    }
    if (request.signal.aborted) {
      void allocatedPromise.then(
        () => abort(),
        () => undefined,
      )
    } else request.signal.addEventListener("abort", abort, { once: true })

    void completion
      .finally(() => request.signal.removeEventListener("abort", abort))
      .catch(() => undefined)
    return responsePromise
  }) as typeof globalThis.fetch
}

type WebSocketConstructorOptions = {
  readonly headers?: Record<string, string>
  readonly protocols?: string | ReadonlyArray<string>
}

type PendingWebSocketClose = {
  code?: number
  reason?: string
}

function websocketOptions(
  value?: string | string[] | WebSocketConstructorOptions,
) {
  if (typeof value === "string" || Array.isArray(value)) {
    return {
      protocols: typeof value === "string" ? [value] : [...value],
      headers: undefined,
    }
  }
  const protocols = value?.protocols
  return {
    protocols:
      typeof protocols === "string"
        ? [protocols]
        : protocols
          ? [...protocols]
          : undefined,
    headers: value?.headers,
  }
}

function authorizedModelTransportWebSocketClass(
  transport: ProcessorModelTransportRuntime,
  transportOptions: AuthorizedModelTransportFetchOptions,
) {
  return class OuterModelTransportWebSocket extends EventTarget {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3

    readonly CONNECTING = 0
    readonly OPEN = 1
    readonly CLOSING = 2
    readonly CLOSED = 3
    readonly url: string
    protocol = ""
    extensions = ""
    binaryType: BinaryType = "blob"
    bufferedAmount = 0
    readyState: WebSocket["readyState"] =
      OuterModelTransportWebSocket.CONNECTING
    onopen: ((ev: Event) => ProcessorPlainValue) | null = null
    onmessage: ((ev: MessageEvent) => ProcessorPlainValue) | null = null
    onerror: ((ev: Event) => ProcessorPlainValue) | null = null
    onclose: ((ev: CloseEvent) => ProcessorPlainValue) | null = null
    private streamId: string | undefined
    private failureEmitted = false
    private pendingClose: PendingWebSocketClose | null = null

    constructor(
      url: string | URL,
      protocolsOrOptions?: string | string[] | WebSocketConstructorOptions,
    ) {
      super()
      this.url = String(url)
      const options = websocketOptions(protocolsOrOptions)
      void transport
        .open(
          Object.assign(
            {
              protocolVersion: OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION,
              transport: "websocket" as const,
              ...nextAttempt(transport, transportOptions.callIdentity),
              requestTarget: requestTargetFromUrl(this.url),
            },
            options.headers ? { headers: options.headers } : {},
            options.protocols ? { protocols: options.protocols } : {},
          ),
          (event) => this.handleTransportEvent(event),
        )
        .catch((cause) => this.fail(messageFromUnknown(cause)))
    }

    private emitOpen(event: Event): void {
      super.dispatchEvent(event)
      this.onopen?.(event)
    }

    private emitMessage(event: MessageEvent): void {
      super.dispatchEvent(event)
      this.onmessage?.(event)
    }

    private emitError(event: Event): void {
      super.dispatchEvent(event)
      this.onerror?.(event)
    }

    private emitClose(event: CloseEvent): void {
      super.dispatchEvent(event)
      this.onclose?.(event)
    }

    private fail(message: string): void {
      if (this.failureEmitted || this.readyState === this.CLOSED) return
      this.failureEmitted = true
      this.readyState = this.CLOSED
      const error = new Event("error")
      Object.defineProperty(error, "message", { value: message })
      this.emitError(error)
      this.emitClose(
        Object.assign(new Event("close"), {
          code: 1006,
          reason: message,
          wasClean: false,
        }),
      )
    }

    private handleTransportEvent(event: ProcessorModelTransportEvent): void {
      const firstStreamEvent = this.streamId === undefined
      this.streamId = event.streamId
      if (
        firstStreamEvent &&
        this.pendingClose !== null &&
        event.type !== "closed" &&
        event.type !== "failed"
      ) {
        const pending = this.pendingClose
        this.pendingClose = null
        void transport
          .close({
            streamId: event.streamId,
            ...Object.assign(
              {},
              pending.code === undefined ? {} : { code: pending.code },
              pending.reason === undefined ? {} : { reason: pending.reason },
            ),
          })
          .catch((cause) => this.fail(messageFromUnknown(cause)))
        return
      }
      if (this.readyState === this.CLOSED) return
      switch (event.type) {
        case "opened":
          if (this.readyState === this.CLOSING) return
          this.protocol = event.protocol ?? ""
          this.extensions = event.extensions ?? ""
          this.readyState = this.OPEN
          this.emitOpen(new Event("open"))
          return
        case "frame": {
          if (this.readyState !== this.OPEN) return
          const bytes = bytesFromBase64(event.data.data)
          const data = event.binary
            ? this.binaryType === "arraybuffer"
              ? bytes.buffer.slice(
                  bytes.byteOffset,
                  bytes.byteOffset + bytes.byteLength,
                )
              : new Blob([Uint8Array.from(bytes).buffer])
            : new TextDecoder().decode(bytes)
          this.emitMessage(new MessageEvent("message", { data }))
          return
        }
        case "closed": {
          this.pendingClose = null
          this.readyState = this.CLOSED
          this.emitClose(
            Object.assign(new Event("close"), {
              code: event.code ?? 1000,
              reason: event.reason ?? "",
              wasClean: event.wasClean ?? true,
            }),
          )
          return
        }
        case "failed":
          this.pendingClose = null
          this.fail(event.error.message)
      }
    }

    send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
      if (this.readyState !== this.OPEN || !this.streamId) {
        throw new DOMException("WebSocket is not open", "InvalidStateError")
      }
      if (data instanceof Blob) {
        void data
          .arrayBuffer()
          .then((buffer) => this.send(buffer))
          .catch((cause) => this.fail(messageFromUnknown(cause)))
        return
      }
      const binary = typeof data !== "string"
      const bytes =
        typeof data === "string"
          ? new TextEncoder().encode(data)
          : ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data)
      void transport
        .send({
          streamId: this.streamId,
          frame: { encoding: "base64", data: bytesToBase64(bytes) },
          binary,
        })
        .catch((cause) => this.fail(messageFromUnknown(cause)))
    }

    close(code?: number, reason?: string): void {
      if (this.readyState === this.CLOSED || this.readyState === this.CLOSING)
        return
      this.readyState = this.CLOSING
      if (!this.streamId) {
        const pending: PendingWebSocketClose = {}
        if (code !== undefined) pending.code = code
        if (reason !== undefined) pending.reason = reason
        this.pendingClose = pending
        return
      }
      void transport
        .close({
          streamId: this.streamId,
          ...Object.assign(
            {},
            code === undefined ? {} : { code },
            reason === undefined ? {} : { reason },
          ),
        })
        .catch((cause) => this.fail(messageFromUnknown(cause)))
    }
  }
}

export function createAuthorizedModelTransportWebSocket(
  transport: ProcessorModelTransportRuntime,
  transportOptions: AuthorizedModelTransportFetchOptions = {},
): typeof WebSocket {
  return authorizedModelTransportWebSocketClass(transport, transportOptions)
}

export type AuthorizedModelTransportWebSocket = WebSocket

export function openAuthorizedModelTransportWebSocket(input: {
  readonly transport: ProcessorModelTransportRuntime
  readonly url: string
  readonly headers?: Record<string, string>
  readonly protocols?: ReadonlyArray<string>
  readonly transportOptions?: AuthorizedModelTransportFetchOptions
}): AuthorizedModelTransportWebSocket {
  const Socket = authorizedModelTransportWebSocketClass(
    input.transport,
    input.transportOptions ?? {},
  )
  return new Socket(input.url, input)
}
