import {
  AppChannelOutboundAckSchema,
  AppEventTypesResultSchema,
  AppIngestEventResultSchema,
} from "@outer/gate/contracts/apps"
import {
  AppSocketChannelReceiveEndedResultSchema,
  type AppSocketChannelReceiveStartParams,
} from "@outer/gate/contracts/app-socket-rpc"
import {
  RuntimeRpcChannelsInboundSubmitResultSchema,
  RuntimeRpcInteractionsReadParamsSchema,
  RuntimeRpcInteractionsReadResultSchema,
  RuntimeRpcInteractionsListResultSchema,
  RuntimeRpcInteractionsReplyResultSchema,
} from "@outer/gate/contracts/runtime-rpc"
import { Data, Effect, Predicate, Schema } from "effect"
import { APP_SOCKET_FRAME_UNDECODABLE } from "@outer/gate/contracts/contract-translation"
import { applyTreePatch } from "@outer/gate/contracts/app-socket-rpc"
import { TaskSnapshotSchema } from "@outer/gate/contracts/task-commands"
import { createAbortError, registeredEventType } from "#internal.js"
import { decodeGatewayResult } from "#gate/result-mismatch"
import type {
  OuterAppSocketConnection,
  OuterBoundaryRecord,
  OuterBoundaryValue,
  OuterAppMakeConfig,
  OuterChannelDefinition,
  OuterEventSubmitInput,
  OuterEventSubmitResult,
  OuterRootViewListener,
  OuterRegisteredEventType,
  OuterSocketChannelDefinition,
  OuterSocketChannelInboundInput,
  OuterSocketChannelReceiveEnd,
  OuterSocketChannelReceiver,
  OuterSocketClosed,
  OuterSocketOptions,
  OuterSocketOutboundDraft,
  OuterSocketOutboundMessage,
  OuterSocketOutboundTyping,
  OuterToolHandler,
  OuterToolProviderRegistration,
  OuterToolProviderRegistrationResult,
  OuterToolServeInput,
} from "#types.js"
import type {
  GatewayAppEventSocketEvent,
  RuntimeInteractionReplyInput,
  RuntimeInteractionReplyResult,
} from "@outer/sdk/gate/client"
import {
  type ConnectProgress,
  type GatewaySocketClient,
  type GatewaySocketNotification,
  openGatewaySocket,
  withGatewaySocketConnectBound,
} from "#runtime-socket.js"
import type { RuntimeRpcChannelsInboundSubmitResult } from "@outer/gate/contracts/runtime-rpc"
import {
  appSocketToolsRegisterProviderPayloadSchema,
  appSocketToolProviderRegistrationResultSchema,
} from "@outer/sdk/gate/transport"

class OuterToolRegistrationError extends Data.TaggedError(
  "OuterToolRegistrationError",
)<{
  readonly message: string
}> {}

export class OuterAppSocketFrameRefused extends Data.TaggedError(
  "OuterAppSocketFrameRefused",
)<{
  readonly message: string
  readonly frame: string | null
}> {}

export class OuterAppSocketCallTimedOut extends Data.TaggedError(
  "OuterAppSocketCallTimedOut",
)<{
  readonly message: string
  readonly type: string
}> {}

const APP_SOCKET_CALL_DEADLINE = "60 seconds"

const toolRegistrationPayload = Schema.decodeUnknownEffect(
  appSocketToolsRegisterProviderPayloadSchema,
)
const toolRegistrationResult = Schema.decodeUnknownEffect(
  appSocketToolProviderRegistrationResultSchema,
)

const APP_SOCKET_TICKET_SUBPROTOCOL_PREFIX = "outer.app-ticket.v1."

function appSocketTicketProtocols(
  ticket: string | undefined,
): Array<string> | undefined {
  const trimmed = ticket?.trim()
  return trimmed
    ? [`${APP_SOCKET_TICKET_SUBPROTOCOL_PREFIX}${encodeURIComponent(trimmed)}`]
    : undefined
}

const decodeTaskSnapshot = Schema.decodeUnknownSync(TaskSnapshotSchema)
const decodeTreeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Json),
)

function socketRefusal(error: Error): Error {
  const data = Predicate.hasProperty(error, "data") ? error.data : undefined
  return Predicate.isObject(data) &&
    data["code"] === APP_SOCKET_FRAME_UNDECODABLE
    ? new OuterAppSocketFrameRefused({
        message: error.message,
        frame: Predicate.isString(data["frame"]) ? data["frame"] : null,
      })
    : error
}

function socketError(error: OuterBoundaryValue): OuterBoundaryValue {
  return error instanceof Error ? socketRefusal(error) : error
}

function normalizeChannelDefinition(
  input: OuterChannelDefinition | OuterSocketChannelDefinition,
) {
  const channelId = (input.channelId ?? input.id)?.trim()
  if (!channelId) {
    throw new Error("channelId is required")
  }
  return {
    channelId,
    displayName: input.displayName ?? undefined,
    jidPrefixes: input.jidPrefixes,
    capabilities: input.capabilities,
    eventTypes: input.eventTypes,
  }
}

function normalizeToolResult(result: OuterBoundaryValue): OuterBoundaryRecord {
  if (Predicate.isString(result)) {
    return { content: [{ type: "text", text: result }] }
  }
  if (Predicate.isObject(result) && Array.isArray(result.content)) {
    return result
  }
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(result ?? null),
      },
    ],
  }
}

const RECEIVE_AWAKE_CHECK_MS = 1_000
const RECEIVE_AWAY_AFTER_MS = 10_000

export class OuterAppSocket {
  readonly #socket: GatewaySocketClient
  readonly #eventListeners = new Set<
    (event: GatewayAppEventSocketEvent) => void | Promise<void>
  >()
  readonly #outboundListeners = new Set<
    (message: OuterSocketOutboundMessage) => void | Promise<void>
  >()
  readonly #typingListeners = new Set<
    (typing: OuterSocketOutboundTyping) => void | Promise<void>
  >()
  readonly #draftListeners = new Set<
    (draft: OuterSocketOutboundDraft) => void | Promise<void>
  >()
  readonly #interactionListeners = new Set<
    (request: OuterBoundaryValue) => void | Promise<void>
  >()
  readonly #interactionResolvedListeners = new Set<
    (resolution: {
      requestId: string
      kind: string
      reply: OuterBoundaryRecord
      chatJid: string
      runId?: string
      threadId?: string
    }) => void | Promise<void>
  >()
  readonly #rootViewListeners = new Map<string, Set<OuterRootViewListener>>()
  readonly #rootViews = new Map<string, Schema.Json>()
  readonly #toolHandlers = new Map<string, Map<string, OuterToolHandler>>()
  readonly #receiveWindows = new Map<string, AbortController>()
  #receiver: OuterSocketChannelReceiver | null = null
  readonly #registeringProviders = new Set<string>()
  readonly #options: OuterSocketOptions
  readonly #cleanupListeners: Set<() => void> = new Set()
  #closed = false
  #goaway: OuterSocketClosed["goaway"] = null
  #connection: OuterAppSocketConnection

  private constructor(input: {
    socket: GatewaySocketClient
    connection: OuterAppSocketConnection
    options: OuterSocketOptions
  }) {
    this.#socket = input.socket
    this.#connection = input.connection
    this.#options = input.options
  }

  static async connect(input: {
    url: string
    ticket?: string
    exchangeTicket?: (signal: AbortSignal) => Promise<string>
    webSocketFactory?: OuterAppMakeConfig["webSocketFactory"]
    options?: OuterSocketOptions
  }): Promise<OuterAppSocket> {
    const options = input.options ?? {}
    if (options.signal?.aborted) throw createAbortError()
    return await withGatewaySocketConnectBound(
      new URL(input.url).origin,
      options.signal,
      async (signal, progress) => {
        const exchangeTicket = input.exchangeTicket
        if (exchangeTicket === undefined)
          return await OuterAppSocket.#connectWithin(
            input,
            options,
            signal,
            progress,
          )
        const ticket = await exchangeTicket(signal)
        progress.reached = true
        return await OuterAppSocket.#connectWithin(
          { ...input, ticket },
          options,
          signal,
          progress,
        )
      },
    )
  }

  static async #connectWithin(
    input: {
      url: string
      ticket?: string
      webSocketFactory?: OuterAppMakeConfig["webSocketFactory"]
    },
    options: OuterSocketOptions,
    signal: AbortSignal,
    progress: ConnectProgress,
  ): Promise<OuterAppSocket> {
    let appSocket: OuterAppSocket | null = null
    let resolveReady: (ready: GatewaySocketNotification) => void = () =>
      undefined
    let rejectReady: (error: Error) => void = () => undefined
    const ready = new Promise<GatewaySocketNotification>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    const socket = await openGatewaySocket({
      url: input.url,
      path: "app",
      protocols: appSocketTicketProtocols(input.ticket),
      signal,
      webSocketFactory: input.webSocketFactory,
      onError: (error) => options.onError?.(socketError(error)),
      onNotification: (notification) => {
        if (appSocket !== null) {
          appSocket.#receive(notification)
          return
        }
        if (notification.method === "ready") resolveReady(notification)
      },
      onClose: (_error, ending) => {
        if (appSocket === null) {
          rejectReady(new Error("Outer app socket closed before it was ready"))
          return
        }
        const goaway = appSocket.#goaway
        appSocket.close()
        options.onClose?.({ ...ending, goaway })
      },
    })
    progress.reached = true
    const abort = () => {
      socket.close(1000, "aborted")
      rejectReady(createAbortError())
    }
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
    const greeting = await ready.finally(() =>
      signal.removeEventListener("abort", abort),
    )
    if (greeting.method !== "ready")
      throw new Error("Outer app socket was not greeted as ready")
    appSocket = new OuterAppSocket({
      socket,
      connection: greeting.params.connection,
      options,
    })
    const opened = appSocket
    const onAbort = () => opened.close(1000, "aborted")
    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true })
      opened.#cleanupListeners.add(() =>
        options.signal?.removeEventListener("abort", onAbort),
      )
      if (options.signal.aborted) {
        opened.close(1000, "aborted")
      }
    }
    return appSocket
  }

  get connection(): OuterAppSocketConnection {
    return this.#connection
  }

  readonly events = {
    submit: async (
      input: OuterEventSubmitInput,
    ): Promise<OuterEventSubmitResult> => {
      const result = await this.#request(
        "events.submit",
        input,
        AppIngestEventResultSchema,
      )
      return {
        accepted: true,
        eventId: result.eventId,
        ingressEventId: result.ingressEventId,
        deduplicated: result.deduplicated,
      }
    },
    subscribe: async (
      listener?: (event: GatewayAppEventSocketEvent) => void | Promise<void>,
      options?: { ingressEventId?: string },
    ): Promise<VoidFunction> => {
      if (listener) this.#eventListeners.add(listener)
      await this.#call("events.subscribe", options ?? {})
      return () => {
        if (listener) this.#eventListeners.delete(listener)
      }
    },
  }

  readonly channels = {
    register: async (
      input: OuterChannelDefinition | OuterSocketChannelDefinition,
    ): Promise<OuterRegisteredEventType[]> => {
      const result = await this.#request(
        "channels.register",
        normalizeChannelDefinition(input),
        AppEventTypesResultSchema,
      )
      return result.eventTypes.map((eventType) =>
        registeredEventType("channels.register", eventType),
      )
    },
    submitInbound: async (
      input: OuterSocketChannelInboundInput,
    ): Promise<RuntimeRpcChannelsInboundSubmitResult> =>
      await this.#request(
        "channels.inbound.submit",
        {
          channelId: input.channelId,
          chatJid: input.chatJid,
          chatType: input.chatType,
          channelName: input.channelName,
          message: input.message,
          metadata: input.metadata,
        },
        RuntimeRpcChannelsInboundSubmitResultSchema,
      ),
    onOutbound: (
      listener: (message: OuterSocketOutboundMessage) => void | Promise<void>,
    ) => {
      this.#outboundListeners.add(listener)
      void this.#call("channels.outbound.subscribe", {}).catch((error) => {
        this.#options.onError?.(error)
      })
      return () => {
        this.#outboundListeners.delete(listener)
      }
    },
    outbound: (): AsyncIterable<OuterSocketOutboundMessage> => {
      const MAX_OUTBOUND_QUEUE = 1_024
      const queue: OuterSocketOutboundMessage[] = []
      const waiters: Array<
        (value: IteratorResult<OuterSocketOutboundMessage>) => void
      > = []
      let done = this.#closed
      const finish = () => {
        if (done) return
        done = true
        unsubscribe()
        this.#cleanupListeners.delete(finish)
        for (const waiter of waiters.splice(0)) {
          waiter({ done: true, value: undefined })
        }
      }
      const unsubscribe = this.channels.onOutbound((message) => {
        if (done) return
        const waiter = waiters.shift()
        if (waiter) {
          waiter({ done: false, value: message })
          return
        }
        if (queue.length >= MAX_OUTBOUND_QUEUE) {
          queue.shift()
        }
        queue.push(message)
      })
      this.#cleanupListeners.add(finish)

      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              const value = queue.shift()
              if (value) return { done: false, value }
              if (done) return { done: true, value: undefined }
              return await new Promise<
                IteratorResult<OuterSocketOutboundMessage>
              >((resolve) => waiters.push(resolve))
            },
            async return() {
              finish()
              return { done: true, value: undefined }
            },
          }
        },
      }
    },
    ack: async (
      id: string,
      platformMessageId?: string,
    ): Promise<{ readonly acknowledged: true; readonly id: string }> =>
      await this.#request(
        "channels.outbound.ack",
        platformMessageId === undefined ? { id } : { id, platformMessageId },
        AppChannelOutboundAckSchema,
      ),
    onTyping: (
      listener: (typing: OuterSocketOutboundTyping) => void | Promise<void>,
    ) => {
      this.#typingListeners.add(listener)
      void this.#call("channels.outbound.subscribe", {}).catch((error) => {
        this.#options.onError?.(error)
      })
      return () => {
        this.#typingListeners.delete(listener)
      }
    },
    onDraft: (
      listener: (draft: OuterSocketOutboundDraft) => void | Promise<void>,
    ) => {
      this.#draftListeners.add(listener)
      void this.#call("channels.outbound.subscribe", {}).catch((error) => {
        this.#options.onError?.(error)
      })
      return () => {
        this.#draftListeners.delete(listener)
      }
    },
    replyToInteraction: async (
      input: RuntimeInteractionReplyInput,
    ): Promise<RuntimeInteractionReplyResult> =>
      await this.interactions.reply(input),
    onReceive: (receiver: OuterSocketChannelReceiver): VoidFunction => {
      this.#receiver = receiver
      return () => {
        if (this.#receiver === receiver) this.#receiver = null
      }
    },
  }

  readonly interactions = {
    read: async (
      input: Schema.Codec.Encoded<
        typeof RuntimeRpcInteractionsReadParamsSchema
      >,
    ) => {
      const payload = await Effect.runPromise(
        Schema.decodeUnknownEffect(RuntimeRpcInteractionsReadParamsSchema)(
          input,
          { onExcessProperty: "error" },
        ),
      )
      return await this.#request(
        "interactions.read",
        payload,
        RuntimeRpcInteractionsReadResultSchema,
      )
    },
    list: async () =>
      await this.#request(
        "interactions.list",
        {},
        RuntimeRpcInteractionsListResultSchema,
      ),
    reply: async (
      input: RuntimeInteractionReplyInput,
    ): Promise<RuntimeInteractionReplyResult> =>
      await this.#request(
        "interactions.reply",
        input,
        RuntimeRpcInteractionsReplyResultSchema,
      ),
    onRequest: (
      listener: (request: OuterBoundaryValue) => void | Promise<void>,
    ) => {
      this.#interactionListeners.add(listener)
      return () => {
        this.#interactionListeners.delete(listener)
      }
    },
    onResolved: (
      listener: (resolution: {
        requestId: string
        kind: string
        reply: OuterBoundaryRecord
        chatJid: string
        runId?: string
        threadId?: string
      }) => void | Promise<void>,
    ) => {
      this.#interactionResolvedListeners.add(listener)
      return () => {
        this.#interactionResolvedListeners.delete(listener)
      }
    },
  }

  readonly taskViews = {
    subscribe: async (
      rootId: string,
      listener?: OuterRootViewListener,
    ): Promise<VoidFunction> => {
      if (listener) {
        const listeners = this.#rootViewListeners.get(rootId) ?? new Set()
        listeners.add(listener)
        this.#rootViewListeners.set(rootId, listeners)
      }
      await this.#call("task.follow", { rootId })
      return () => {
        if (listener) {
          const listeners = this.#rootViewListeners.get(rootId)
          listeners?.delete(listener)
          if (listeners?.size === 0) this.#rootViewListeners.delete(rootId)
        }
        void this.taskViews.unsubscribe(rootId).catch((error) => {
          this.#options.onError?.(error)
        })
      }
    },
    unsubscribe: async (rootId: string): Promise<void> => {
      await this.#call("task.unfollow", { rootId })
      this.#rootViewListeners.delete(rootId)
      this.#rootViews.delete(rootId)
    },
    opened: async (taskId: string): Promise<void> => {
      await this.#call("thread.opened", { taskId })
    },
  }

  readonly tools = {
    registerProvider: async (
      input: OuterToolProviderRegistration,
    ): Promise<OuterToolProviderRegistrationResult> => {
      const payload = await Effect.runPromise(toolRegistrationPayload(input))
      this.#toolHandlers.delete(payload.providerId)
      const result = await this.#call("tools.register_provider", payload)
      return await Effect.runPromise(toolRegistrationResult(result))
    },
    serve: async (
      input: OuterToolServeInput,
    ): Promise<OuterToolProviderRegistrationResult> => {
      const payload = await Effect.runPromise(toolRegistrationPayload(input))
      if (this.#registeringProviders.has(payload.providerId)) {
        return await Effect.runPromise(
          Effect.fail(
            new OuterToolRegistrationError({
              message: `Provider ${payload.providerId} already has a registration in progress`,
            }),
          ),
        )
      }
      this.#registeringProviders.add(payload.providerId)
      return await Effect.runPromise(
        Effect.gen({ self: this }, function* () {
          const handlers = new Map<string, OuterToolHandler>()
          const toolNames = new Set(payload.tools.map((tool) => tool.name))
          if (toolNames.size !== payload.tools.length) {
            return yield* Effect.fail(
              new OuterToolRegistrationError({
                message: "Duplicate logical tool name",
              }),
            )
          }
          for (const tool of payload.tools) {
            const handler = input.handlers?.[tool.name]
            if (typeof handler !== "function") {
              return yield* Effect.fail(
                new OuterToolRegistrationError({
                  message: `Missing handler for tool "${tool.name}"`,
                }),
              )
            }
            handlers.set(tool.name, handler)
          }
          const result = yield* Effect.tryPromise(() =>
            this.tools.registerProvider(payload),
          )
          if (result.providerId !== payload.providerId || this.#closed) {
            return yield* Effect.fail(
              new OuterToolRegistrationError({
                message:
                  "Provider registration identity changed or socket closed",
              }),
            )
          }
          this.#toolHandlers.set(payload.providerId, handlers)
          return result
        }).pipe(
          Effect.ensuring(
            Effect.sync(() =>
              this.#registeringProviders.delete(payload.providerId),
            ),
          ),
        ),
      )
    },
  }

  ping(): void {
    this.#socket.send("ping")
  }

  close(code?: number, reason?: string): void {
    if (this.#closed) return
    this.#closed = true
    for (const cleanup of Array.from(this.#cleanupListeners)) {
      cleanup()
    }
    this.#cleanupListeners.clear()
    for (const window of this.#receiveWindows.values()) window.abort()
    this.#receiveWindows.clear()
    this.#toolHandlers.clear()
    this.#rootViewListeners.clear()
    this.#rootViews.clear()
    this.#socket.close(code, reason)
  }

  #notify<Value>(
    listeners: Iterable<(value: Value) => void | Promise<void>>,
    value: Value,
  ): void {
    for (const listener of listeners) {
      void Promise.resolve(listener(value)).catch((error) => {
        this.#options.onError?.(error)
      })
    }
  }

  #receive(notification: GatewaySocketNotification): void {
    if (this.#closed) return
    switch (notification.method) {
      case "ready":
        this.#connection = notification.params.connection
        return
      case "runtime.event":
        this.#notify(this.#eventListeners, notification.params.event)
        return
      case "channels.outbound.message":
        this.#notify(this.#outboundListeners, notification.params.message)
        return
      case "channels.outbound.typing":
        this.#notify(this.#typingListeners, notification.params.typing)
        return
      case "channels.outbound.draft":
        this.#notify(this.#draftListeners, notification.params.draft)
        return
      case "interaction.request":
        this.#notify(this.#interactionListeners, notification.params.request)
        return
      case "interaction.resolved":
        this.#notify(this.#interactionResolvedListeners, notification.params)
        return
      case "tool.call":
        void this.#handleToolCall(notification.params).catch((error) => {
          this.#options.onError?.(error)
        })
        return
      case "task.view.change":
        this.#receiveRootView(notification.params)
        return
      case "channels.receive.start":
        void this.#receiveWindow(notification.params).catch((error) => {
          this.#options.onError?.(error)
        })
        return
      case "channels.receive.stop":
        this.#receiveWindows.get(notification.params.receiveId)?.abort()
        return
      case "goaway":
        this.#goaway = {
          code: notification.params.code,
          message: notification.params.message,
        }
        this.close(1000, notification.params.code)
        return
      default:
        return
    }
  }

  #receiveRootView(
    change: Extract<
      GatewaySocketNotification,
      { readonly method: "task.view.change" }
    >["params"],
  ): void {
    const listeners = this.#rootViewListeners.get(change.rootId)
    if (change.tree === undefined && change.patch === undefined) {
      if (this.#rootViews.delete(change.rootId) && listeners?.size) {
        void this.#call("task.follow", { rootId: change.rootId }).catch(
          (error) => {
            this.#options.onError?.(error)
          },
        )
      }
      return
    }
    const held =
      change.tree !== undefined
        ? decodeTreeJson(JSON.stringify(change.tree))
        : change.patch !== undefined && this.#rootViews.has(change.rootId)
          ? applyTreePatch(
              this.#rootViews.get(change.rootId) ?? null,
              change.patch,
            )
          : undefined
    if (held === undefined) return
    this.#rootViews.set(change.rootId, held)
    if (listeners === undefined || listeners.size === 0) return
    let taskTree: Schema.Schema.Type<typeof TaskSnapshotSchema>
    try {
      taskTree = decodeTaskSnapshot(held)
    } catch (error) {
      this.#options.onError?.(error)
      return
    }
    this.#notify(listeners, taskTree)
  }

  async #receiveWindow(
    params: AppSocketChannelReceiveStartParams,
  ): Promise<void> {
    this.#receiveWindows.get(params.receiveId)?.abort()
    const controller = new AbortController()
    this.#receiveWindows.set(params.receiveId, controller)
    const receiver = this.#receiver
    let awake = true
    let checkedAt = Date.now()
    const stillHere = () => {
      if (!awake) return false
      const now = Date.now()
      if (now - checkedAt > RECEIVE_AWAY_AFTER_MS) {
        awake = false
        controller.abort()
        return false
      }
      checkedAt = now
      return true
    }
    const watch = setInterval(stillHere, RECEIVE_AWAKE_CHECK_MS)
    let received: OuterSocketChannelReceiveEnd
    try {
      received =
        receiver === null
          ? {
              outcome: "failed",
              received: 0,
              message: `This app does not receive on channel ${params.channelId} when asked.`,
            }
          : await receiver({
              ...params,
              signal: controller.signal,
              stillHere,
            }).catch(
              (error): OuterSocketChannelReceiveEnd => ({
                outcome: "failed",
                received: 0,
                message: error instanceof Error ? error.message : String(error),
              }),
            )
    } finally {
      clearInterval(watch)
    }
    const ended: OuterSocketChannelReceiveEnd = awake
      ? received
      : {
          outcome: "stopped",
          received: received.received,
          message:
            "This computer was asleep or paused while it received, so it stopped receiving until it knows whether another computer took this channel over.",
        }
    if (this.#receiveWindows.get(params.receiveId) === controller)
      this.#receiveWindows.delete(params.receiveId)
    if (this.#closed) return
    await this.#request(
      "channels.receive.ended",
      {
        receiveId: params.receiveId,
        outcome: ended.outcome,
        received: ended.received,
        ...(ended.message?.trim() ? { message: ended.message.trim() } : {}),
      },
      AppSocketChannelReceiveEndedResultSchema,
    )
  }

  async #handleToolCall(
    call: Extract<
      GatewaySocketNotification,
      { readonly method: "tool.call" }
    >["params"],
  ): Promise<void> {
    const handler = this.#toolHandlers.get(call.providerId)?.get(call.toolName)
    if (!handler) {
      this.#socket.send("tool.result", {
        callId: call.callId,
        ok: false,
        error: {
          code: "tool_not_found",
          message: `No handler registered for ${call.providerId}.${call.toolName}`,
        },
      })
      return
    }

    try {
      const result = await handler(call.arguments, {
        providerId: call.providerId,
        toolName: call.toolName,
        runId: call.runId,
        threadId: call.threadId,
        chatJid: call.chatJid,
        spaceSlug: call.spaceSlug,
      })
      this.#socket.send("tool.result", {
        callId: call.callId,
        ok: true,
        ...normalizeToolResult(result),
      })
    } catch (error) {
      this.#socket.send("tool.result", {
        callId: call.callId,
        ok: false,
        error: {
          code: "tool_failed",
          message: error instanceof Error ? error.message : String(error),
        },
      })
    }
  }

  async #request<S extends Schema.ConstraintDecoder<OuterBoundaryValue>>(
    type: string,
    payload: OuterBoundaryValue,
    result: S,
  ): Promise<S["Type"]> {
    return decodeGatewayResult(type, result, await this.#call(type, payload))
  }

  async #call(
    type: string,
    payload: OuterBoundaryValue,
  ): Promise<OuterBoundaryValue> {
    if (this.#closed) throw new Error("Outer app socket is closed")
    return await Effect.runPromise(
      Effect.tryPromise({
        try: (signal) => this.#socket.request(type, payload, signal),
        catch: (error) =>
          socketRefusal(
            error instanceof Error ? error : new Error(String(error)),
          ),
      }).pipe(
        Effect.timeoutOrElse({
          duration: APP_SOCKET_CALL_DEADLINE,
          orElse: () =>
            Effect.fail(
              new OuterAppSocketCallTimedOut({
                message: `The Gateway did not answer the app socket ${type} request before its deadline.`,
                type,
              }),
            ),
        }),
      ),
    )
  }
}
