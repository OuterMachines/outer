import { Predicate, type Schema, type Types } from "effect"
import type {
  RuntimeRpcClientResult,
  RuntimeRpcInteractionsReplyParamsSchema,
  RuntimeRpcSpaceFollowParams,
  SpaceViewChange,
  SpaceViewHeld,
} from "@outer/gate/contracts/runtime-rpc"
import {
  spaceViewAlignedDigests,
  spaceViewHeldDigests,
} from "@outer/gate/contracts/runtime-rpc"
import { validatePromptSelection } from "#prompt-selection.js"
import { OuterContractUpdateRequired } from "#gate/contract-revision"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import type {
  CommandExecuteInput,
  CommandListInput,
  Turn,
  RuntimeRpcChannelsInboundSubmitParams,
  RuntimeRpcChannelsRegisterParams,
  RuntimeRpcChannelsUnregisterParams,
  RuntimeRpcClientMethod,
  WorkspaceAccessMode,
  WorkspaceGrantScope,
  WorkspaceGrantSourceKind,
  WorkspaceRootRole,
} from "@outer/gate/contracts"
import type { SdkBoundaryRecord, SdkBoundaryValue } from "./boundary-values.js"
import type {
  GatewayRuntimeEvent,
  GatewaySocketPosition,
} from "#gate/runtime-socket"
import {
  type ConnectGatewayRuntimeSocketOptions,
  connectRuntimeCommandSocket,
  fetchRuntimeCommandLease,
  type RuntimeCommandLease,
  type RuntimeCommandSocket,
  type RuntimeSocketLike,
} from "./runtime-socket.js"

const DEFAULT_BASE_URL = "http://127.0.0.1:4040"
const RECONNECT_DELAY_MS = 1_000
const PREPARED_LEASE_MARGIN_MS = 5_000

const runtimeNotReady = (error: SdkBoundaryValue) =>
  Predicate.isObject(error) &&
  Predicate.hasProperty(error, "code") &&
  error.code === "runtime_not_ready"

export type RuntimePromptInput = SdkBoundaryRecord & {
  readonly parts: ReadonlyArray<SdkBoundaryRecord>
  readonly itemID?: string
  readonly executionSelection?: ExecutionSelectionTuple
  readonly noReply?: boolean
  readonly tools?: Record<string, boolean>
  readonly format?: { readonly type: "text" }
  readonly system?: string
  readonly crawl?: boolean
  readonly transcriptParts?: ReadonlyArray<SdkBoundaryRecord>
  readonly externalEventId?: string
  readonly idempotencyKey?: string
}

export type OuterRuntimeSocketClientSnapshot = {
  connected: boolean
  lastEventAt: number | null
  runtimeInstanceId: string | null
}

export type CreateOuterRuntimeSocketClientConfig = Pick<
  ConnectGatewayRuntimeSocketOptions,
  | "authToken"
  | "clientKind"
  | "fetch"
  | "origin"
  | "profileKind"
  | "runtimeLeasePath"
  | "shellMode"
  | "spaceSlug"
  | "webSocketFactory"
> & {
  baseUrl?: string
  connectRuntimeCommandSocket?: RuntimeCommandSocketConnector
  onContractRefusal?: (refusal: OuterContractUpdateRequired) => void
  resolveAuthToken?: () => string | undefined | Promise<string | undefined>
}

export type RuntimeCommandSocketConnector = typeof connectRuntimeCommandSocket

type RequestOptions = {
  signal?: AbortSignal
}

type RuntimeEventListener = {
  readonly listener: (event: GatewayRuntimeEvent) => void
}

type SpaceViewListener = (change: SpaceViewChange) => void

export type OuterSpaceViewFollow = Omit<
  RuntimeRpcSpaceFollowParams,
  "spaceSlug" | "reset"
>

export interface OuterSpaceViewFollowHandle {
  readonly set: (follow: OuterSpaceViewFollow, reset: boolean) => void
  readonly release: () => void
}

const followKey = (follow: OuterSpaceViewFollow) =>
  JSON.stringify([
    follow.spaces,
    follow.scope ?? null,
    follow.threads.map((thread) => thread.taskId),
    follow.tasks,
    follow.contents,
  ])

const sortedUnique = <A extends string>(values: ReadonlyArray<A>) =>
  [...new Set(values)].sort()

const mergedHeld = (
  follows: ReadonlyArray<OuterSpaceViewFollow>,
  scoped: OuterSpaceViewFollow | undefined,
  merged: Pick<OuterSpaceViewFollow, "tasks" | "contents">,
): SpaceViewHeld | undefined => {
  const helds = follows.flatMap((follow) =>
    follow.held === undefined ? [] : [{ follow, held: follow.held }],
  )
  if (helds.length === 0) return undefined
  const records = new Map(
    helds.flatMap(({ follow, held }) => [
      ...spaceViewHeldDigests(follow.tasks, held.tasks),
    ]),
  )
  const contents = new Map(
    helds.flatMap(({ follow, held }) => [
      ...spaceViewHeldDigests(follow.contents, held.contents),
    ]),
  )
  const held: Types.Mutable<SpaceViewHeld> = {
    tasks: spaceViewAlignedDigests(merged.tasks, records),
    contents: spaceViewAlignedDigests(merged.contents, contents),
  }
  if (scoped?.held?.rows !== undefined) held.rows = scoped.held.rows
  if (scoped?.held?.group !== undefined) held.group = scoped.held.group
  if (scoped?.held?.started !== undefined) held.started = scoped.held.started
  if (scoped?.held?.index !== undefined) held.index = scoped.held.index
  if (scoped?.held?.window !== undefined) held.window = scoped.held.window
  const catalog = helds.find(({ held: entry }) => entry.catalog !== undefined)
    ?.held.catalog
  if (catalog !== undefined) held.catalog = catalog
  return held
}

const mergedFollow = (
  follows: Iterable<OuterSpaceViewFollow>,
): OuterSpaceViewFollow | undefined => {
  const all = [...follows]
  if (all.length === 0) return undefined
  const threads = new Map(
    all.flatMap((follow) =>
      follow.threads.map((thread) => [thread.taskId, thread] as const),
    ),
  )
  const scoped = all.find((follow) => follow.scope !== undefined)
  const merged: Types.Mutable<OuterSpaceViewFollow> = {
    spaces: sortedUnique(all.flatMap((follow) => follow.spaces)),
    threads: [...threads.keys()].sort().flatMap((taskId) => {
      const thread = threads.get(taskId)
      return thread === undefined ? [] : [thread]
    }),
    tasks: sortedUnique(all.flatMap((follow) => follow.tasks)),
    contents: sortedUnique(all.flatMap((follow) => follow.contents)),
  }
  if (scoped?.scope !== undefined) merged.scope = scoped.scope
  if (scoped?.window !== undefined) merged.window = scoped.window
  const held = mergedHeld(all, scoped, merged)
  if (held !== undefined) merged.held = held
  return merged
}

export type RuntimeWorkspaceContextInput = {
  spaceSlug?: string | null
  threadId?: string | null
  runId?: string | null
}

export type RuntimeWorkspaceGrantCreateInput = RuntimeWorkspaceContextInput & {
  scope?: WorkspaceGrantScope
  rootRole?: WorkspaceRootRole
  sourceKind?: WorkspaceGrantSourceKind
  sourceId?: string | null
  hostPath: string
  targetPath?: string | null
  accessMode?: WorkspaceAccessMode
  permissionPattern?: string | null
  restartRequired?: boolean
  metadata?: SdkBoundaryRecord | null
}

export type RuntimeWorkspaceDescribeResult =
  RuntimeRpcClientResult<"workspace.describe">

export type RuntimeWorkspaceGrantCreateResult =
  RuntimeRpcClientResult<"workspace.grants.create">

export type RuntimeWorkspaceGrantRevokeResult =
  RuntimeRpcClientResult<"workspace.grants.revoke">

export type RuntimeInteractionsListResult =
  RuntimeRpcClientResult<"interactions.list">

export type RuntimeInteractionReplyInput = Schema.Schema.Type<
  typeof RuntimeRpcInteractionsReplyParamsSchema
>

export type RuntimeInteractionReplyResult =
  RuntimeRpcClientResult<"interactions.reply">

export type RuntimeTurnAccepted = RuntimeRpcClientResult<"turns.submit">

export type RuntimeTurnSubmitInput = Turn

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function resolveOrigin(origin: string | undefined): string | undefined {
  const trimmed = origin?.trim()
  if (trimmed) {
    return trimmed
  }

  const globalLocation = globalThis.location
  if (globalLocation && typeof globalLocation.origin === "string") {
    return globalLocation.origin
  }

  return undefined
}

function getErrorCode(error: SdkBoundaryValue): string | undefined {
  if (!(error instanceof Error)) {
    return undefined
  }

  const code =
    "code" in error && typeof error.code === "string" ? error.code : undefined
  if (code) {
    return code
  }

  const normalized = error.message.toLowerCase()
  if (normalized.includes("instance_fenced")) {
    return "instance_fenced"
  }
  if (normalized.includes("runtime command socket instance mismatch")) {
    return "runtime_instance_mismatch"
  }
  if (normalized.includes("runtime socket closed before it connected")) {
    return "socket_closed_before_connect"
  }
  if (
    normalized.includes("runtime socket closed") ||
    normalized.includes("runtime socket is closed")
  ) {
    return "socket_closed"
  }
  if (normalized.includes("runtime socket failed to connect")) {
    return "socket_connect_failed"
  }
  if (normalized.includes("invalid_token")) {
    return "lease_expired"
  }
  return undefined
}

function shouldRetryRuntimeRequest(error: SdkBoundaryValue): boolean {
  const code = getErrorCode(error)
  return (
    code === "instance_fenced" ||
    code === "lease_expired" ||
    code === "runtime_instance_mismatch" ||
    code === "socket_closed" ||
    code === "socket_closed_before_connect" ||
    code === "socket_connect_failed"
  )
}

function getErrorStatus(error: SdkBoundaryValue): number | undefined {
  if (!(error instanceof Error)) {
    return undefined
  }

  return "status" in error && typeof error.status === "number"
    ? error.status
    : undefined
}

function isUnauthorizedRuntimeConnectionError(
  error: SdkBoundaryValue,
): boolean {
  const status = getErrorStatus(error)
  if (status === 401 || status === 403) {
    return true
  }

  const message =
    error instanceof Error
      ? error.message.toLowerCase()
      : String(error).toLowerCase()

  return (
    message.includes("invalid bearer token") ||
    message.includes("missing bearer token") ||
    message.includes("unauthorized")
  )
}

function shouldScheduleRuntimeReconnect(error: SdkBoundaryValue): boolean {
  if (error instanceof OuterContractUpdateRequired) {
    return false
  }
  return !isUnauthorizedRuntimeConnectionError(error)
}

function runtimeInstanceIdFromEvent(event: GatewayRuntimeEvent): string | null {
  if (event.type !== "server.connected") return null

  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  const topLevel = event as GatewayRuntimeEvent & {
    runtimeInstanceId?: SdkBoundaryValue
  }
  if (typeof topLevel.runtimeInstanceId === "string") {
    const normalized = topLevel.runtimeInstanceId.trim()
    if (normalized) return normalized
  }

  const properties = event.properties
  if (
    properties &&
    !Array.isArray(properties) &&
    typeof properties.runtimeInstanceId === "string"
  ) {
    const normalized = properties.runtimeInstanceId.trim()
    if (normalized) return normalized
  }

  return null
}

function eventStringValue(
  event: GatewayRuntimeEvent,
  property: string,
): string | null {
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  const topLevel = event as GatewayRuntimeEvent & SdkBoundaryRecord
  const topLevelValue = topLevel[property]
  if (typeof topLevelValue === "string" && topLevelValue.trim()) {
    return topLevelValue.trim()
  }

  const properties = event.properties
  if (
    !properties ||
    Array.isArray(properties) ||
    typeof properties !== "object"
  ) {
    return null
  }

  const propertyValue = properties[property]
  return typeof propertyValue === "string" && propertyValue.trim()
    ? propertyValue.trim()
    : null
}

function eventMatchesSpace(
  event: GatewayRuntimeEvent,
  spaceSlug: string,
): boolean {
  if (
    event.type === "runtime.configuration.updated" &&
    eventStringValue(event, "scope") === "user"
  ) {
    return true
  }

  return eventStringValue(event, "spaceSlug") === spaceSlug
}

export class OuterRuntimeSocketClient {
  readonly #authToken?: string
  readonly #baseUrl: string
  readonly #clientKind?: string
  readonly #connectRuntimeCommandSocket: RuntimeCommandSocketConnector
  readonly #fetch?: typeof fetch
  readonly #onContractRefusal?: CreateOuterRuntimeSocketClientConfig["onContractRefusal"]
  readonly #origin?: string
  readonly #profileKind?: "local" | "remote"
  readonly #resolveAuthToken?: CreateOuterRuntimeSocketClientConfig["resolveAuthToken"]
  readonly #runtimeLeasePath: string
  readonly #shellMode?: "desktop" | "web-attached" | "web-detached"
  readonly #spaceSlug?: string | null
  readonly #webSocketFactory?: (url: string) => RuntimeSocketLike
  readonly #listeners = new Set<RuntimeEventListener>()
  readonly #spaceViewListeners = new Set<SpaceViewListener>()
  readonly #spaceFollows = new Map<string, Map<symbol, OuterSpaceViewFollow>>()
  readonly #sentFollows = new Map<string, string>()
  readonly #spaceViewSeqs = new Map<string, number>()
  #spaceViews = false
  readonly #snapshotListeners = new Set<VoidFunction>()
  readonly #watchedSpaceRefCounts = new Map<string, number>()

  #connectPromise: Promise<RuntimeCommandSocket> | null = null
  #preparedLease: RuntimeCommandLease | null = null
  #disposed = false
  #reconnectPromise: Promise<void> | null = null
  #socket: RuntimeCommandSocket | null = null
  #position: GatewaySocketPosition | null = null
  #attempt: object | null = null
  #snapshot: OuterRuntimeSocketClientSnapshot = {
    connected: false,
    lastEventAt: null,
    runtimeInstanceId: null,
  }

  readonly workspace = {
    describe: async (
      input: RuntimeWorkspaceContextInput,
      options?: RequestOptions,
    ): Promise<RuntimeWorkspaceDescribeResult> =>
      await this.request({
        action: "workspace.describe",
        payload: input,
        signal: options?.signal,
      }),
    createGrant: async (
      input: RuntimeWorkspaceGrantCreateInput,
      options?: RequestOptions,
    ): Promise<RuntimeWorkspaceGrantCreateResult> =>
      await this.request({
        action: "workspace.grants.create",
        payload: input,
        signal: options?.signal,
      }),
    revokeGrant: async (
      input: RuntimeWorkspaceContextInput & { grantId: string },
      options?: RequestOptions,
    ): Promise<RuntimeWorkspaceGrantRevokeResult> =>
      await this.request({
        action: "workspace.grants.revoke",
        payload: input,
        signal: options?.signal,
      }),
  }

  readonly turns = {
    submit: async (
      input: RuntimeTurnSubmitInput,
      options?: RequestOptions,
    ): Promise<RuntimeTurnAccepted> =>
      await this.request({
        action: "turns.submit",
        payload: validatePromptSelection(input),
        signal: options?.signal,
      }),
  }

  readonly commands = {
    list: async (
      input: CommandListInput,
      options?: RequestOptions,
    ): Promise<RuntimeRpcClientResult<"commands.list">> =>
      await this.request({
        action: "commands.list",
        payload: input,
        signal: options?.signal,
      }),
    execute: async (
      input: CommandExecuteInput,
      options?: RequestOptions,
    ): Promise<RuntimeRpcClientResult<"commands.execute">> =>
      await this.request({
        action: "commands.execute",
        payload: validatePromptSelection(input),
        signal: options?.signal,
      }),
  }

  readonly channels = {
    register: async (
      input: RuntimeRpcChannelsRegisterParams,
      options?: RequestOptions,
    ): Promise<RuntimeRpcClientResult<"channels.register">> =>
      await this.request({
        action: "channels.register",
        payload: input,
        signal: options?.signal,
      }),
    unregister: async (
      input: RuntimeRpcChannelsUnregisterParams,
      options?: RequestOptions,
    ): Promise<RuntimeRpcClientResult<"channels.unregister">> =>
      await this.request({
        action: "channels.unregister",
        payload: input,
        signal: options?.signal,
      }),
    submitInbound: async (
      input: RuntimeRpcChannelsInboundSubmitParams,
      options?: RequestOptions,
    ): Promise<RuntimeRpcClientResult<"channels.inbound.submit">> =>
      await this.request({
        action: "channels.inbound.submit",
        payload: input,
        signal: options?.signal,
      }),
  }

  readonly interactions = {
    list: async (
      options?: RequestOptions,
    ): Promise<RuntimeInteractionsListResult> =>
      await this.request({
        action: "interactions.list",
        payload: {},
        signal: options?.signal,
      }),
    reply: async (
      input: RuntimeInteractionReplyInput,
      options?: RequestOptions,
    ): Promise<RuntimeInteractionReplyResult> =>
      await this.request({
        action: "interactions.reply",
        payload: input,
        signal: options?.signal,
      }),
  }

  readonly connection = {
    getSnapshot: () => this.getSnapshot(),
    isConnected: () => this.isConnected(),
    lastEventAt: () => this.lastEventAt(),
    position: () => this.#position,
    runtimeInstanceId: () => this.runtimeInstanceId(),
    subscribeState: (listener: VoidFunction) => this.subscribeState(listener),
  }

  constructor(config: CreateOuterRuntimeSocketClientConfig) {
    this.#baseUrl = config.baseUrl ?? DEFAULT_BASE_URL
    this.#authToken = config.authToken?.trim() || undefined
    this.#clientKind = config.clientKind?.trim() || undefined
    this.#connectRuntimeCommandSocket =
      config.connectRuntimeCommandSocket ?? connectRuntimeCommandSocket
    this.#fetch = config.fetch
    this.#onContractRefusal = config.onContractRefusal
    this.#origin = resolveOrigin(config.origin)
    this.#profileKind = config.profileKind
    this.#resolveAuthToken = config.resolveAuthToken
    this.#runtimeLeasePath = config.runtimeLeasePath
    this.#shellMode = config.shellMode
    this.#spaceSlug = config.spaceSlug
    this.#webSocketFactory = config.webSocketFactory
  }

  getSnapshot(): OuterRuntimeSocketClientSnapshot {
    return this.#snapshot
  }

  subscribeState(listener: VoidFunction): VoidFunction {
    this.#snapshotListeners.add(listener)
    return () => {
      this.#snapshotListeners.delete(listener)
    }
  }

  isConnected(): boolean {
    return this.#snapshot.connected
  }

  lastEventAt(): number | null {
    return this.#snapshot.lastEventAt
  }

  runtimeInstanceId(): string | null {
    return this.#snapshot.runtimeInstanceId
  }

  subscribe(listener: (event: GatewayRuntimeEvent) => void): VoidFunction {
    const entry: RuntimeEventListener = {
      listener,
    }
    this.#listeners.add(entry)
    void this.#ensureStarted()
    return () => {
      this.#listeners.delete(entry)
    }
  }

  watchSpace(spaceSlug: string): VoidFunction {
    const normalizedSpaceSlug = spaceSlug.trim()
    if (!normalizedSpaceSlug) {
      return () => undefined
    }

    const currentCount =
      this.#watchedSpaceRefCounts.get(normalizedSpaceSlug) ?? 0
    this.#watchedSpaceRefCounts.set(normalizedSpaceSlug, currentCount + 1)
    void this.#ensureStarted()
    if (currentCount === 0) {
      this.#socket?.subscribeSpace(normalizedSpaceSlug)
    }

    return () => {
      const nextCount =
        this.#watchedSpaceRefCounts.get(normalizedSpaceSlug) ?? 0
      if (nextCount <= 1) {
        this.#watchedSpaceRefCounts.delete(normalizedSpaceSlug)
        this.#socket?.unsubscribeSpace(normalizedSpaceSlug)
        return
      }

      this.#watchedSpaceRefCounts.set(normalizedSpaceSlug, nextCount - 1)
    }
  }

  subscribeSpace(
    spaceSlug: string,
    listener: (event: GatewayRuntimeEvent) => void,
  ): VoidFunction {
    const normalizedSpaceSlug = spaceSlug.trim()
    const releaseWatch = this.watchSpace(normalizedSpaceSlug)
    const unsubscribe = this.subscribe((event) => {
      if (!eventMatchesSpace(event, normalizedSpaceSlug)) return
      listener(event)
    })

    return () => {
      unsubscribe()
      releaseWatch()
    }
  }

  supportsSpaceViews(): boolean {
    return this.#spaceViews
  }

  openedThread(taskId: string): void {
    const normalizedTaskId = taskId.trim()
    if (normalizedTaskId) this.#socket?.openedThread(normalizedTaskId)
  }

  subscribeSpaceView(listener: SpaceViewListener): VoidFunction {
    this.#spaceViewListeners.add(listener)
    void this.#ensureStarted()
    return () => {
      this.#spaceViewListeners.delete(listener)
    }
  }

  followSpace(spaceSlug: string): OuterSpaceViewFollowHandle {
    const owner = Symbol(spaceSlug)
    return {
      set: (follow, reset) => {
        const owners = this.#spaceFollows.get(spaceSlug) ?? new Map()
        owners.set(owner, follow)
        this.#spaceFollows.set(spaceSlug, owners)
        this.#sendFollow(spaceSlug, reset)
      },
      release: () => {
        const owners = this.#spaceFollows.get(spaceSlug)
        if (owners === undefined || !owners.delete(owner)) return
        if (owners.size > 0) {
          this.#sendFollow(spaceSlug, false)
          return
        }
        this.#spaceFollows.delete(spaceSlug)
        this.#sentFollows.delete(spaceSlug)
        this.#socket?.unfollowSpace(spaceSlug)
      },
    }
  }

  #sendFollow(spaceSlug: string, reset: boolean): void {
    const socket = this.#socket
    const follow = mergedFollow(
      this.#spaceFollows.get(spaceSlug)?.values() ?? [],
    )
    if (socket === null || !socket.spaceViews || follow === undefined) return
    const key = followKey(follow)
    if (!reset && this.#sentFollows.get(spaceSlug) === key) return
    this.#sentFollows.set(spaceSlug, key)
    socket.followSpace({ spaceSlug, ...follow, reset }).catch(() => {
      if (this.#socket !== socket) return
      this.#sentFollows.delete(spaceSlug)
      this.#spaceViews = false
    })
  }

  #emitSpaceView(change: SpaceViewChange): void {
    const expected = (this.#spaceViewSeqs.get(change.spaceSlug) ?? 0) + 1
    this.#spaceViewSeqs.set(change.spaceSlug, change.seq)
    for (const listener of this.#spaceViewListeners) {
      try {
        listener(change)
      } catch {
        continue
      }
    }
    if (change.resync || change.seq !== expected)
      this.#sendFollow(change.spaceSlug, true)
  }

  async prepare(signal?: AbortSignal): Promise<"ready" | "not_ready"> {
    const authToken = await this.#currentAuthToken()
    if (!authToken) throw new Error("Runtime client is not authenticated.")
    try {
      this.#preparedLease = await fetchRuntimeCommandLease({
        authToken,
        baseUrl: this.#baseUrl,
        clientKind: this.#clientKind,
        fetch: this.#fetch,
        origin: this.#origin,
        profileKind: this.#profileKind,
        runtimeLeasePath: this.#runtimeLeasePath,
        shellMode: this.#shellMode,
        spaceSlug: this.#spaceSlug,
        signal,
      })
      return "ready"
    } catch (error) {
      if (runtimeNotReady(error)) return "not_ready"
      if (error instanceof OuterContractUpdateRequired)
        this.#onContractRefusal?.(error)
      throw error
    }
  }

  #takePreparedLease(): RuntimeCommandLease | undefined {
    const lease = this.#preparedLease
    this.#preparedLease = null
    if (lease === null) return undefined
    return Date.parse(lease.expiresAt) - Date.now() > PREPARED_LEASE_MARGIN_MS
      ? lease
      : undefined
  }

  async request<Method extends RuntimeRpcClientMethod>(input: {
    action: Method
    payload: SdkBoundaryValue
    signal?: AbortSignal
  }): Promise<RuntimeRpcClientResult<Method>> {
    return await this.#withRetry((socket) =>
      socket.request({
        action: input.action,
        payload: input.payload,
        signal: input.signal,
      }),
    )
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    this.#connectPromise = null
    this.#reconnectPromise = null
    const socket = this.#socket
    this.#socket = null
    const wasConnected = this.#snapshot.connected
    this.#setSnapshot({
      connected: false,
      lastEventAt: this.#snapshot.lastEventAt,
      runtimeInstanceId: null,
    })
    if (!wasConnected) this.#publishSnapshot()
    if (socket) {
      try {
        socket.close()
      } catch {
        // noop
      }
    }
  }

  #emit(event: GatewayRuntimeEvent): void {
    const eventRuntimeInstanceId = runtimeInstanceIdFromEvent(event)
    this.#setSnapshot({
      connected: true,
      lastEventAt: Date.now(),
      runtimeInstanceId:
        eventRuntimeInstanceId ?? this.#snapshot.runtimeInstanceId,
    })

    for (const entry of this.#listeners) {
      try {
        entry.listener(event)
      } catch {
        // ignore listener failures so one listener cannot break the stream
      }
    }
  }

  #publishSnapshot(): void {
    for (const listener of this.#snapshotListeners) {
      try {
        listener()
      } catch {
        // ignore listener failures so one subscriber cannot break updates
      }
    }
  }

  #setSnapshot(next: OuterRuntimeSocketClientSnapshot): void {
    if (
      this.#snapshot.connected === next.connected &&
      this.#snapshot.lastEventAt === next.lastEventAt &&
      this.#snapshot.runtimeInstanceId === next.runtimeInstanceId
    ) {
      return
    }

    this.#snapshot = next
    this.#publishSnapshot()
  }

  async #ensureStarted(): Promise<void> {
    if (this.#disposed || !this.#hasAuthTokenSource()) {
      return
    }

    try {
      await this.#ensureConnected()
    } catch (error) {
      if (shouldScheduleRuntimeReconnect(error)) {
        this.#scheduleReconnect()
      }
    }
  }

  async #ensureConnected(
    forceReconnect = false,
  ): Promise<RuntimeCommandSocket> {
    const authToken = await this.#currentAuthToken()
    if (!authToken) {
      throw new Error("Runtime client is not authenticated.")
    }

    if (this.#disposed) {
      throw new Error("Runtime client has been disposed.")
    }

    if (forceReconnect && this.#socket) {
      try {
        this.#socket.close(1012, "reconnect")
      } catch {
        // noop
      }
      this.#socket = null
      this.#setSnapshot({
        connected: false,
        lastEventAt: this.#snapshot.lastEventAt,
        runtimeInstanceId: null,
      })
    }

    if (this.#socket) {
      return this.#socket
    }

    if (this.#connectPromise) {
      return await this.#connectPromise
    }

    let connectedSocket: RuntimeCommandSocket | null = null
    const attempt = {}
    this.#attempt = attempt
    const current = () =>
      this.#socket === null
        ? this.#attempt === attempt
        : this.#socket === connectedSocket
    this.#connectPromise = this.#connectRuntimeCommandSocket({
      authToken,
      baseUrl: this.#baseUrl,
      clientKind: this.#clientKind,
      fetch: this.#fetch,
      lease: this.#takePreparedLease(),
      onClose: () => {
        if (current()) this.#position = null
        if (this.#socket === connectedSocket) {
          this.#socket = null
          this.#setSnapshot({
            connected: false,
            lastEventAt: this.#snapshot.lastEventAt,
            runtimeInstanceId: null,
          })
        }
        this.#scheduleReconnect()
      },
      onError: () => {
        if (this.#socket === connectedSocket) {
          this.#setSnapshot({
            connected: false,
            lastEventAt: this.#snapshot.lastEventAt,
            runtimeInstanceId: null,
          })
        }
      },
      onEvent: (event, position) => {
        if (current()) this.#position = position
        this.#emit(event)
      },
      onSpaceView: (change, position) => {
        if (current()) this.#position = position
        if (this.#socket === connectedSocket) this.#emitSpaceView(change)
      },
      origin: this.#origin,
      profileKind: this.#profileKind,
      runtimeLeasePath: this.#runtimeLeasePath,
      shellMode: this.#shellMode,
      spaceSlug: this.#spaceSlug,
      webSocketFactory: this.#webSocketFactory,
    })
      .then((socket) => {
        if (this.#disposed || this.#attempt !== attempt) {
          try {
            socket.close(1000, "disposed")
          } catch {
            // noop
          }
          throw new Error("Runtime client has been disposed.")
        }
        connectedSocket = socket
        this.#socket = socket
        this.#setSnapshot({
          connected: true,
          lastEventAt: this.#snapshot.lastEventAt,
          runtimeInstanceId: socket.runtimeInstanceId,
        })

        for (const watchedSpaceSlug of this.#watchedSpaceRefCounts.keys()) {
          socket.subscribeSpace(watchedSpaceSlug)
        }
        this.#spaceViews = socket.spaceViews
        this.#sentFollows.clear()
        this.#spaceViewSeqs.clear()
        for (const spaceSlug of this.#spaceFollows.keys())
          this.#sendFollow(spaceSlug, true)

        return socket
      })
      .catch((cause: SdkBoundaryValue) => {
        if (cause instanceof OuterContractUpdateRequired)
          this.#onContractRefusal?.(cause)
        throw cause
      })
      .finally(() => {
        if (this.#attempt === attempt) {
          this.#connectPromise = null
        }
      })

    return await this.#connectPromise
  }

  #scheduleReconnect(): void {
    if (this.#disposed || !this.#hasAuthTokenSource()) {
      return
    }
    if (this.#reconnectPromise) {
      return
    }
    if (
      this.#listeners.size === 0 &&
      this.#watchedSpaceRefCounts.size === 0 &&
      this.#spaceViewListeners.size === 0
    ) {
      return
    }

    this.#reconnectPromise = (async () => {
      await delay(RECONNECT_DELAY_MS)
      if (this.#disposed) {
        return
      }

      let shouldReschedule = true
      try {
        await this.#ensureConnected()
      } catch (error) {
        shouldReschedule = shouldScheduleRuntimeReconnect(error)
      } finally {
        this.#reconnectPromise = null
        if (
          shouldReschedule &&
          !this.#disposed &&
          !this.#socket &&
          (this.#listeners.size > 0 ||
            this.#watchedSpaceRefCounts.size > 0 ||
            this.#spaceViewListeners.size > 0)
        ) {
          this.#scheduleReconnect()
        }
      }
    })()
  }

  async #withRetry<T>(
    operation: (socket: RuntimeCommandSocket) => Promise<T>,
  ): Promise<T> {
    try {
      const socket = await this.#ensureConnected()
      return await operation(socket)
    } catch (error) {
      if (!shouldRetryRuntimeRequest(error)) {
        throw error
      }

      const retriedSocket = await this.#ensureConnected(true)
      return await operation(retriedSocket)
    }
  }

  #hasAuthTokenSource(): boolean {
    return Boolean(this.#authToken || this.#resolveAuthToken)
  }

  async #currentAuthToken(): Promise<string | undefined> {
    const resolved = (await this.#resolveAuthToken?.())?.trim()
    return resolved || this.#authToken
  }
}

export function createOuterRuntimeSocketClient(
  config: CreateOuterRuntimeSocketClientConfig,
) {
  return new OuterRuntimeSocketClient(config)
}
