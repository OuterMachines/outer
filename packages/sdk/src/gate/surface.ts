import { ownerVolumes } from "#gate/volume-management"
import { resourceBuilder } from "#gate/resource-builder"
import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import { validatePromptSelection } from "#prompt-selection.js"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import {
  type CommandExecuteInput,
  CommandExecuteInputSchema,
  SpaceCapabilitiesResultSchema,
  type SpaceCreateInputSchema,
  type AuthoredSubmission,
} from "@outer/gate/contracts"
import { TargetShareSpaceRefSchema } from "@outer/gate/contracts/target-share"
import type { TaskTranscript } from "@outer/gate/contracts/task-transcript"
import {
  Effect,
  Context as EffectContext,
  Layer,
  ManagedRuntime,
  Option,
  Predicate,
  Schema,
} from "effect"
import type {
  SdkBoundaryRecord,
  SdkBoundaryValue,
  SdkMutableBoundaryRecord,
  SdkMutableStringRecord,
} from "#gate/boundary-values"
import {
  OuterAssistantClient,
  createIdempotencyKey,
} from "#gate/assistant-client"
import {
  type OuterGatewayTransportClient,
  type CreateOuterGatewayClientConfig,
  createOuterGatewayClient,
  createOuterGatewayFetch,
} from "#gate/gateway-client"
import {
  type OuterRuntimeSocketClient,
  type CreateOuterRuntimeSocketClientConfig,
  createOuterRuntimeSocketClient,
  type RuntimeTurnAccepted,
} from "#gate/runtime-client"
import type { GatewayRuntimeEvent } from "#gate/runtime-socket"
import type {
  OuterPromptContextServiceApi,
  OuterSpacePromptServiceApi,
  OuterSpaceServiceApi,
  OuterSurfaceServiceApi,
  EffectRunner,
  GatewayEventStreamRequester,
} from "#gate/surface-service-types"

const DEFAULT_BASE_URL = "http://127.0.0.1:4040"
const PROMPT_CONTEXT_REFRESH_EVENT_TYPES = new Set<string>([
  "runtime.configuration.updated",
  "runtime.mcp_status.upserted",
  "runtime.status.updated",
  "runtime.user_runtime.ready",
  "runtime.user_runtime.refreshed",
])
const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const OuterAuthTokenResolverSchema = Schema.declare<OuterAuthTokenResolver>(
  (input): input is OuterAuthTokenResolver => typeof input === "function",
  {
    title: "OuterAuthTokenResolver",
  },
)

export const OuterSurfacePrincipalSchema = Schema.Struct({
  kind: Schema.optional(Schema.Literals(["user", "app"])),
  baseUrl: Schema.optional(NonEmptyTrimmedString),
  resolveAuthToken: OuterAuthTokenResolverSchema,
  runtimeLeasePath: NonEmptyTrimmedString,
  clientKind: Schema.optional(NonEmptyTrimmedString),
  origin: Schema.optional(NonEmptyTrimmedString),
})

export type OuterSurfacePrincipal = Schema.Schema.Type<
  typeof OuterSurfacePrincipalSchema
>

export const OuterPromptContextSnapshotSchema = Schema.Struct({
  spaceSlug: NonEmptyTrimmedString,
  sessionId: Schema.optional(Schema.Never),
  space: Schema.NullOr(Schema.Unknown),
  modelCatalog: Schema.NullOr(Schema.Unknown),
  capabilities: Schema.NullOr(SpaceCapabilitiesResultSchema),
  commands: Schema.Array(Schema.Unknown),
  runtimeReady: Schema.NullOr(Schema.Unknown),
  refreshedAt: NonEmptyTrimmedString,
  errors: Schema.Record(Schema.String, Schema.String),
})

export type OuterPromptContextSnapshot = Schema.Schema.Type<
  typeof OuterPromptContextSnapshotSchema
>

const TaskPromptPartInputSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.optional(Schema.String),
    kind: Schema.optional(Schema.String),
    text: Schema.optional(Schema.String),
  }),
  [UnknownRecord],
)

export type TaskPromptPartInput = Schema.Schema.Type<
  typeof TaskPromptPartInputSchema
>

const TaskPromptInputSchema = Schema.StructWithRest(
  Schema.Struct({
    parts: Schema.Array(TaskPromptPartInputSchema),
    itemID: Schema.optional(Schema.String),
    idempotencyKey: Schema.optional(Schema.String),
    executionSelection: Schema.optional(ExecutionSelectionTupleSchema),
    transcriptParts: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
  [UnknownRecord],
)

export type TaskPromptInput = Schema.Schema.Type<typeof TaskPromptInputSchema>

export const OuterSpacePromptSubmitInputSchema = Schema.Struct({
  spaceRef: TargetShareSpaceRefSchema,
  sessionId: Schema.optional(Schema.Never),
  text: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  parts: Schema.optional(Schema.Array(TaskPromptPartInputSchema)),
  input: Schema.optional(TaskPromptInputSchema),
  itemID: Schema.optional(NonEmptyTrimmedString),
  idempotencyKey: Schema.optional(NonEmptyTrimmedString),
  executionSelection: Schema.optional(ExecutionSelectionTupleSchema),
  agentId: Schema.optional(Schema.Never),
  agentLabel: Schema.optional(Schema.Never),
  metadata: Schema.optional(UnknownRecord),
})

export type OuterSpacePromptSubmitInput = Schema.Schema.Type<
  typeof OuterSpacePromptSubmitInputSchema
>

export const OuterSpaceCommandSubmitInputSchema = Schema.Struct({
  spaceRef: TargetShareSpaceRefSchema,
  sessionId: Schema.optional(Schema.Never),
  command: NonEmptyTrimmedString,
  arguments: Schema.optional(Schema.String),
  parts: CommandExecuteInputSchema.fields.parts,
  input: Schema.optional(CommandExecuteInputSchema),
  itemID: Schema.optional(NonEmptyTrimmedString),
  idempotencyKey: Schema.optional(NonEmptyTrimmedString),
  executionSelection: Schema.optional(ExecutionSelectionTupleSchema),
  agentId: Schema.optional(Schema.Never),
  agentLabel: Schema.optional(Schema.Never),
})

export type OuterSpaceCommandSubmitInput = Schema.Schema.Type<
  typeof OuterSpaceCommandSubmitInputSchema
>

export type OuterTaskTranscript = TaskTranscript

export type OuterAuthTokenResolver = () =>
  | string
  | undefined
  | Promise<string | undefined>

export type OuterSurfaceMakeConfig = Omit<
  CreateOuterGatewayClientConfig,
  "authToken" | "baseUrl" | "fetch" | "resolveAuthToken"
> &
  Omit<
    CreateOuterRuntimeSocketClientConfig,
    | "authToken"
    | "baseUrl"
    | "clientKind"
    | "fetch"
    | "origin"
    | "resolveAuthToken"
    | "runtimeLeasePath"
  > & {
    readonly baseUrl?: string
    readonly fetch?: typeof fetch
    readonly principal: OuterSurfacePrincipal
  }

type OuterSurfaceConfig = OuterSurfaceMakeConfig

export type OuterAcceptedTask = {
  readonly accepted: RuntimeTurnAccepted
  readonly taskId: string
}

export const OuterPromptContextInputSchema = Schema.Struct({
  sessionId: Schema.optional(Schema.Never),
})

export type OuterPromptContextInput = Schema.Schema.Type<
  typeof OuterPromptContextInputSchema
>

export type OuterPromptContextRefreshOptions = {
  readonly signal?: AbortSignal
}

export type OuterPromptContextResource = {
  getSnapshot(): OuterPromptContextSnapshot | null
  subscribe(
    listener: (snapshot: OuterPromptContextSnapshot) => void,
  ): VoidFunction
  refresh(
    options?: OuterPromptContextRefreshOptions,
  ): Promise<OuterPromptContextSnapshot>
  dispose(): void
}

export type OuterSpacePromptResource = {
  submit(
    input: OuterSpacePromptSubmitInput,
    options?: { signal?: AbortSignal; waitFor?: "accepted" | "terminal" },
  ): Promise<OuterAcceptedTask>
  command(
    input: OuterSpaceCommandSubmitInput,
    options?: { signal?: AbortSignal; waitFor?: "accepted" | "terminal" },
  ): Promise<OuterAcceptedTask>
}

export type OuterSpaceResource = ReturnType<typeof resourceBuilder> & {
  readonly slug: string
  promptContext(input?: OuterPromptContextInput): OuterPromptContextResource
  readonly prompt: OuterSpacePromptResource
}

export type OuterSpacesSurface = {
  list(input?: { chatJid?: string | null }): Promise<SdkBoundaryValue[]>
  create(
    input: Schema.Codec.Encoded<typeof SpaceCreateInputSchema>,
  ): Promise<SdkBoundaryValue>
}

export type OuterWorkspaceSurface = OuterRuntimeSocketClient["workspace"]

export type OuterSurface = {
  readonly volumes: ReturnType<typeof ownerVolumes>
  readonly gateway: OuterGatewayTransportClient
  readonly runtime: OuterRuntimeSocketClient
  readonly assistant: OuterAssistantClient
  readonly spaces: OuterSpacesSurface
  readonly workspace: OuterWorkspaceSurface
  space(spaceSlug: string): OuterSpaceResource
  subscribe(listener: (event: GatewayRuntimeEvent) => void): VoidFunction
  dispose(): Promise<void>
}

class OuterSurfaceService extends EffectContext.Service<
  OuterSurfaceService,
  OuterSurfaceServiceApi
>()("@outer/sdk/OuterSurfaceService") {}

function createOuterSurfaceLayer(
  config: OuterSurfaceConfig,
): Layer.Layer<OuterSurfaceService> {
  return Layer.effect(
    OuterSurfaceService,
    Effect.acquireRelease(
      Effect.sync(() => {
        const clientConfig = resolveSurfaceClientConfig(config)
        const runtime = createOuterRuntimeSocketClient(clientConfig)
        return createOuterSurfaceServiceApi({
          gateway: createOuterGatewayClient(clientConfig),
          requestEventStream: createGatewayEventStreamRequester(clientConfig),
          runtime,
          assistant: new OuterAssistantClient({
            runtime,
          }),
        })
      }),
      (surface) =>
        Effect.gen(function* () {
          yield* surface.dispose()
          yield* Effect.promise(() => surface.runtime.dispose()).pipe(
            Effect.ignore,
          )
        }),
    ).pipe(Effect.map((surface) => OuterSurfaceService.of(surface))),
  )
}

function createOuterSurface(config: OuterSurfaceConfig): OuterSurface {
  const runtime = ManagedRuntime.make(createOuterSurfaceLayer(config))
  const service = runtime.runSync(
    Effect.gen(function* () {
      return yield* OuterSurfaceService
    }),
  )
  return createOuterSurfaceFacade({
    runtime,
    service,
  })
}

export const OuterSurface = {
  make: createOuterSurface,
} as const

function resolveSurfaceClientConfig(
  config: OuterSurfaceConfig,
): CreateOuterGatewayClientConfig & CreateOuterRuntimeSocketClientConfig {
  const { principal: principalInput, ...rest } = config
  const principal = Schema.decodeUnknownSync(OuterSurfacePrincipalSchema)(
    principalInput,
  )
  const baseUrl = principal.baseUrl ?? rest.baseUrl

  return {
    ...rest,
    ...(baseUrl ? { baseUrl } : undefined),
    clientKind: principal.clientKind,
    origin: principal.origin,
    resolveAuthToken: principal.resolveAuthToken,
    runtimeLeasePath: principal.runtimeLeasePath,
  }
}

function sseJsonPayloads(input: string): readonly SdkBoundaryValue[] {
  return input.split(/\r?\n\r?\n/).flatMap((frame) => {
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trimStart())
      .join("\n")
    // SAFETY: The parsed value is consumed by the declared SDK boundary contract in the surrounding statement.
    return data ? [JSON.parse(data) as SdkBoundaryValue] : []
  })
}

const MAX_GATEWAY_SSE_BUFFER_CHARS = 4 * 1024 * 1024

async function* decodeGatewayEventStream<T>(input: {
  readonly body: ReadableStream<Uint8Array>
  readonly decodeEvent: (value: SdkBoundaryValue) => T
}): AsyncGenerator<T> {
  const reader = input.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let finished = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        finished = true
        break
      }
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop() ?? ""
      if (buffer.length > MAX_GATEWAY_SSE_BUFFER_CHARS) {
        throw new Error(
          "Gateway event stream frame exceeded maximum buffer size.",
        )
      }
      for (const event of sseJsonPayloads(`${frames.join("\n\n")}\n\n`)) {
        yield input.decodeEvent(event)
      }
    }
    buffer += decoder.decode()
    for (const event of sseJsonPayloads(buffer)) {
      yield input.decodeEvent(event)
    }
  } finally {
    if (!finished) {
      await reader.cancel().catch(() => undefined)
    }
    reader.releaseLock()
  }
}

function createGatewayEventStreamRequester(
  config: CreateOuterGatewayClientConfig & CreateOuterRuntimeSocketClientConfig,
): GatewayEventStreamRequester {
  const fetchImpl = createOuterGatewayFetch({
    fetch: config.fetch,
    authToken: config.authToken,
    resolveAuthToken: config.resolveAuthToken,
  })
  const baseUrl = normalizeBaseUrl(config.baseUrl)

  return <T>(input: {
    readonly body?: SdkBoundaryValue
    readonly decodeEvent: (value: SdkBoundaryValue) => T
    readonly method?: "GET" | "POST"
    readonly path: string
    readonly search?: Readonly<Record<string, string | undefined>>
    readonly signal?: AbortSignal
  }): Effect.Effect<AsyncIterable<T>, SdkBoundaryValue> =>
    Effect.sync(() =>
      (async function* () {
        const url = new URL(input.path, baseUrl)
        for (const [key, value] of Object.entries(input.search ?? {})) {
          if (value !== undefined) {
            url.searchParams.set(key, value)
          }
        }

        const headers = new Headers()
        headers.set("accept", "text/event-stream")
        if (input.body !== undefined) {
          headers.set("content-type", "application/json")
        }

        const response = await fetchImpl(url, {
          method: input.method ?? "GET",
          headers,
          ...(input.body === undefined
            ? {}
            : { body: JSON.stringify(input.body) }),
          signal: input.signal,
        })
        if (!response.ok) {
          throw new Error(`Gateway event stream failed with ${response.status}`)
        }
        if (!response.body) {
          throw new Error(
            "Gateway event stream response did not include a body",
          )
        }

        yield* decodeGatewayEventStream({
          body: response.body,
          decodeEvent: input.decodeEvent,
        })
      })(),
    )
}

function normalizeBaseUrl(baseUrl: string | undefined): string {
  const normalized = baseUrl?.trim()
  return normalized || DEFAULT_BASE_URL
}

function requestGeneratedGateway<A>(send: () => Promise<A>) {
  return Effect.tryPromise({ try: send, catch: (cause) => cause })
}

function createOuterSurfaceServiceApi(input: {
  gateway: OuterGatewayTransportClient
  requestEventStream: GatewayEventStreamRequester
  runtime: OuterRuntimeSocketClient
  assistant: OuterAssistantClient
}): OuterSurfaceServiceApi {
  const { gateway, runtime, assistant } = input
  const spaceServicesBySlug = new Map<string, OuterSpaceServiceApi>()

  return {
    gateway,
    runtime,
    assistant,
    spaces: {
      list: (listInput) =>
        Effect.tryPromise({
          try: async () => {
            const result = await gateway.transport.get({
              url: "/gateway/v1/internal/spaces",
              query:
                listInput && "chatJid" in listInput
                  ? { chatJid: listInput.chatJid }
                  : undefined,
              throwOnError: true,
            })
            const data = unwrapGatewayData(result)
            const spaces = Predicate.isObject(data) ? data.spaces : undefined
            return Array.isArray(spaces) ? spaces : []
          },
          catch: (cause) => cause,
        }),
      create: (createInput) =>
        Effect.tryPromise({
          try: async () => {
            const result = await gateway.transport.post({
              url: "/gateway/v1/internal/users/me/spaces",
              body: createInput,
              throwOnError: true,
              headers: { "Content-Type": "application/json" },
            })
            const data = unwrapGatewayData(result)
            return (Predicate.isObject(data) ? data.space : undefined) ?? data
          },
          catch: (cause) => cause,
        }),
    },
    workspace: runtime.workspace,
    space: (spaceSlug) => {
      const existing = spaceServicesBySlug.get(spaceSlug)
      if (existing) return existing

      const created = createOuterSpaceServiceApi({
        surface: input,
        spaceSlug,
      })
      spaceServicesBySlug.set(spaceSlug, created)
      return created
    },
    subscribe: (listener) => runtime.subscribe(listener),
    dispose: () =>
      Effect.all(
        Array.from(spaceServicesBySlug.values()).map((space) =>
          space.dispose(),
        ),
        { concurrency: "unbounded", discard: true },
      ),
  }
}

function createOuterSurfaceFacade(input: {
  runtime: EffectRunner
  service: OuterSurfaceServiceApi
}): OuterSurface {
  const { runtime, service } = input

  return {
    gateway: service.gateway,
    runtime: service.runtime,
    assistant: service.assistant,
    volumes: ownerVolumes(service.gateway),
    spaces: {
      list: async (listInput) =>
        await runtime.runPromise(service.spaces.list(listInput)),
      create: async (createInput) =>
        await runtime.runPromise(service.spaces.create(createInput)),
    },
    workspace: service.workspace,
    space: (spaceSlug) =>
      createOuterSpaceFacade({
        runtime,
        gateway: service.gateway,
        service: service.space(spaceSlug),
      }),
    subscribe: (listener) => service.subscribe(listener),
    dispose: async () => {
      await runtime.dispose()
    },
  }
}

function createOuterSpaceServiceApi(input: {
  surface: {
    gateway: OuterGatewayTransportClient
    requestEventStream: GatewayEventStreamRequester
    runtime: OuterRuntimeSocketClient
  }
  spaceSlug: string
}): OuterSpaceServiceApi {
  const { surface, spaceSlug } = input
  const promptContextsByKey = new Map<string, OuterPromptContextServiceApi>()

  return {
    slug: spaceSlug,
    promptContext: (contextInput) => {
      Schema.decodeUnknownSync(OuterPromptContextInputSchema)(
        contextInput ?? {},
      )
      const key = "__space__"
      const existing = promptContextsByKey.get(key)
      if (existing) return existing
      const created = createOuterPromptContextServiceApi({
        surface,
        spaceSlug,
      })
      promptContextsByKey.set(key, created)
      return created
    },
    prompt: createOuterSpacePromptServiceApi({
      runtime: surface.runtime,
    }),
    dispose: () =>
      Effect.all(
        Array.from(promptContextsByKey.values(), (context) =>
          context.dispose(),
        ),
        { concurrency: "unbounded", discard: true },
      ),
  }
}

function createOuterSpaceFacade(input: {
  gateway: OuterGatewayTransportClient
  runtime: EffectRunner
  service: OuterSpaceServiceApi
}): OuterSpaceResource {
  const { runtime, service } = input
  return {
    ...resourceBuilder(input.gateway, service.slug),
    slug: service.slug,
    promptContext: (contextInput) =>
      createOuterPromptContextFacade({
        runtime,
        service: service.promptContext(contextInput),
      }),
    prompt: createOuterSpacePromptFacade({
      runtime,
      service: service.prompt,
    }),
  }
}

function createOuterPromptContextServiceApi(input: {
  surface: {
    gateway: OuterGatewayTransportClient
    runtime: OuterRuntimeSocketClient
  }
  spaceSlug: string
}): OuterPromptContextServiceApi {
  const listeners = new Set<(snapshot: OuterPromptContextSnapshot) => void>()
  let disposed = false
  let inFlightRefresh: {
    readonly promise: Promise<OuterPromptContextSnapshot>
    readonly signal?: AbortSignal
  } | null = null
  let snapshot: OuterPromptContextSnapshot | null = null
  let unsubscribeRuntime: VoidFunction | null = null

  const shouldRefreshFromRuntimeEvent = (event: GatewayRuntimeEvent): boolean =>
    PROMPT_CONTEXT_REFRESH_EVENT_TYPES.has(event.type)

  const publish = (nextSnapshot: OuterPromptContextSnapshot): void => {
    for (const listener of listeners) {
      listener(nextSnapshot)
    }
  }

  const ensureRuntimeSubscription = (): void => {
    if (unsubscribeRuntime || disposed) return
    unsubscribeRuntime = input.surface.runtime.subscribeSpace(
      input.spaceSlug,
      (event) => {
        if (!shouldRefreshFromRuntimeEvent(event)) return
        void Effect.runPromise(refreshEffect()).catch(() => undefined)
      },
    )
  }

  const fetchPromptContextEffect = (
    options?: OuterPromptContextRefreshOptions,
  ): Effect.Effect<OuterPromptContextSnapshot, SdkBoundaryValue> =>
    Effect.gen(function* () {
      const response = yield* requestGeneratedGateway(() =>
        input.surface.gateway.transport.get({
          url: "/gateway/v1/internal/users/me/spaces/{spaceSlug}/prompt-context",
          path: { spaceSlug: input.spaceSlug },
          throwOnError: true,
          signal: options?.signal,
        }),
      ).pipe(Effect.map((result) => plainRecord(result.data).data))
      const responseRecord = plainRecord(response)
      const nextSnapshot = yield* Schema.decodeUnknownEffect(
        OuterPromptContextSnapshotSchema,
      )({
        ...responseRecord,
        errors: plainStringRecord(responseRecord.errors),
      })

      snapshot = nextSnapshot
      publish(nextSnapshot)
      return nextSnapshot
    })

  const refreshEffect = (
    options?: OuterPromptContextRefreshOptions,
  ): Effect.Effect<OuterPromptContextSnapshot, SdkBoundaryValue> =>
    Effect.tryPromise({
      try: () => {
        if (inFlightRefresh && inFlightRefresh.signal === options?.signal) {
          return inFlightRefresh.promise
        }

        let nextInFlight: {
          readonly promise: Promise<OuterPromptContextSnapshot>
          readonly signal?: AbortSignal
        } | null = null
        const refresh = Effect.runPromise(
          fetchPromptContextEffect(options),
        ).finally(() => {
          if (inFlightRefresh === nextInFlight) {
            inFlightRefresh = null
          }
        })
        nextInFlight = {
          promise: refresh,
          signal: options?.signal,
        }
        inFlightRefresh = nextInFlight
        return refresh
      },
      catch: (cause) => cause,
    })

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      ensureRuntimeSubscription()
      if (snapshot) {
        listener(snapshot)
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          unsubscribeRuntime?.()
          unsubscribeRuntime = null
        }
      }
    },
    refresh: refreshEffect,
    dispose: () =>
      Effect.sync(() => {
        disposed = true
        listeners.clear()
        unsubscribeRuntime?.()
        unsubscribeRuntime = null
      }),
  }
}

function createOuterPromptContextFacade(input: {
  runtime: EffectRunner
  service: OuterPromptContextServiceApi
}): OuterPromptContextResource {
  const { runtime, service } = input
  return {
    getSnapshot: () => service.getSnapshot(),
    subscribe: (listener) => service.subscribe(listener),
    refresh: async (options) =>
      await runtime.runPromise(service.refresh(options)),
    dispose: () => {
      runtime.runSync(service.dispose())
    },
  }
}

function createOuterSpacePromptServiceApi(input: {
  runtime: OuterRuntimeSocketClient
}): OuterSpacePromptServiceApi {
  return {
    submit: (submitInput, options) =>
      Effect.gen(function* () {
        const parsed = yield* Schema.decodeUnknownEffect(
          OuterSpacePromptSubmitInputSchema,
        )(validatePromptSelection(submitInput), { onExcessProperty: "error" })
        const normalized = normalizePromptSubmitInput(parsed)
        const accepted = yield* gatewayEffect(() =>
          input.runtime.request({
            action: "turns.submit",
            payload: createAuthoredSubmissionSubmitRequestPayload(
              parsed.spaceRef,
              normalized,
            ),
            signal: options?.signal,
          }),
        )
        return {
          accepted,
          taskId: accepted.outcome.taskId,
        }
      }),
    command: (commandInput, options) =>
      Effect.gen(function* () {
        const parsed = yield* Schema.decodeUnknownEffect(
          OuterSpaceCommandSubmitInputSchema,
        )(validatePromptSelection(commandInput), { onExcessProperty: "error" })
        const normalized = normalizeCommandSubmitInput(parsed)
        const accepted = yield* gatewayEffect(() =>
          input.runtime.request({
            action: "turns.submit",
            payload: createCommandAuthoredSubmissionSubmitRequestPayload(
              parsed.spaceRef,
              normalized,
            ),
            signal: options?.signal,
          }),
        )
        return {
          accepted,
          taskId: accepted.outcome.taskId,
        }
      }),
  }
}

function createOuterSpacePromptFacade(input: {
  runtime: EffectRunner
  service: OuterSpacePromptServiceApi
}): OuterSpacePromptResource {
  const { runtime, service } = input
  return {
    submit: async (submitInput, options) =>
      await runtime.runPromise(service.submit(submitInput, options)),
    command: async (commandInput, options) =>
      await runtime.runPromise(service.command(commandInput, options)),
  }
}

function gatewayEffect<T>(
  taskTree: () => Promise<T>,
): Effect.Effect<T, SdkBoundaryValue> {
  return Effect.tryPromise({
    try: taskTree,
    catch: (cause) => cause,
  })
}

function unwrapGatewayData(response: SdkBoundaryValue): SdkBoundaryValue {
  const data = Predicate.isObject(response) ? response.data : undefined
  if (Predicate.isObject(data) && "data" in data) return data.data
  if (data !== undefined) return data
  return response
}

function plainRecord(input: SdkBoundaryValue): SdkBoundaryRecord {
  return Option.getOrElse(
    Schema.decodeUnknownOption(UnknownRecord)(input),
    () => ({}),
  )
}

function plainStringRecord(input: SdkBoundaryValue): SdkMutableStringRecord {
  const record = plainRecord(input)
  const output: SdkMutableStringRecord = {}
  for (const [key, value] of Object.entries(record)) {
    output[key] = typeof value === "string" ? value : String(value)
  }
  return output
}

function createTextPromptInput(input: {
  readonly prompt: string
}): Pick<TaskPromptInput, "parts"> {
  return {
    parts: [
      {
        type: "text",
        text: input.prompt,
      },
    ],
  }
}

interface NormalizedPromptSubmitInput {
  readonly taskPromptInput: TaskPromptInput
  readonly metadata?: SdkBoundaryRecord
}

function normalizePromptSubmitInput(
  input: OuterSpacePromptSubmitInput,
): NormalizedPromptSubmitInput {
  const promptInput = input.input ?? createStructuredPromptInput(input)

  validatePromptSelection(promptInput)
  return {
    taskPromptInput: {
      ...promptInput,
      executionSelection:
        input.executionSelection ?? promptInput.executionSelection,
    },
    ...(input.metadata ? { metadata: input.metadata } : undefined),
  }
}

interface NormalizedCommandSubmitInput {
  readonly commandInput: CommandExecuteInput
}

function normalizeCommandSubmitInput(
  input: OuterSpaceCommandSubmitInput,
): NormalizedCommandSubmitInput {
  const commandInput = input.input ?? createStructuredCommandInput(input)

  validatePromptSelection(commandInput)
  const normalized: NormalizedCommandSubmitInput = {
    commandInput: {
      ...commandInput,
      executionSelection:
        input.executionSelection ?? commandInput.executionSelection,
    },
  }
  return normalized
}

function createStructuredPromptInput(
  input: OuterSpacePromptSubmitInput,
): TaskPromptInput {
  const text = input.prompt ?? input.text
  if (!input.parts && text === undefined) {
    throw new Error("Prompt submit requires input, parts, or prompt.")
  }

  const promptInput: TaskPromptInput = {
    parts:
      input.parts ??
      createTextPromptInput({
        prompt: text ?? "",
      }).parts,
  }
  assignSharedPromptFields(promptInput, input)
  return promptInput
}

function createStructuredCommandInput(
  input: OuterSpaceCommandSubmitInput,
): CommandExecuteInput {
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  const commandInput = {
    command: input.command,
    arguments: input.arguments ?? "",
  } as CommandExecuteInput & { parts?: CommandExecuteInput["parts"] }
  assignSharedPromptFields(commandInput, input)
  if (input.parts?.length) {
    commandInput.parts = input.parts
  }
  return commandInput
}

function assignSharedPromptFields(
  output: TaskPromptInput | CommandExecuteInput,
  input: {
    readonly itemID?: string
    readonly idempotencyKey?: string
    readonly executionSelection?: ExecutionSelectionTuple
  },
): void {
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  const target = output as {
    itemID?: string
    idempotencyKey?: string
    executionSelection?: ExecutionSelectionTuple
  }
  if (input.itemID) target.itemID = input.itemID
  if (input.idempotencyKey) target.idempotencyKey = input.idempotencyKey
  if (input.executionSelection)
    target.executionSelection = input.executionSelection
}

function promptPartText(part: SdkBoundaryValue): string | undefined {
  if (!Predicate.isObject(part)) return undefined
  return Predicate.isString(part.text) && part.text.trim()
    ? part.text
    : undefined
}

function promptPartKind(part: SdkBoundaryValue): string {
  if (!Predicate.isObject(part)) return "part"
  const kind = part.kind ?? part.type
  return Predicate.isString(kind) && kind.trim() ? kind : "part"
}

function optionalMetadataValue(record: SdkBoundaryRecord, field: string) {
  return Object.hasOwn(record, field) ? record[field] : undefined
}

function promptPartDescriptor(part: SdkBoundaryValue) {
  const record = plainRecord(part)
  const text = promptPartText(part)
  return {
    kind: promptPartKind(part),
    ...(text ? { textLength: text.length } : undefined),
    ...(typeof record.mediaType === "string"
      ? { mediaType: record.mediaType }
      : undefined),
    ...(typeof record.name === "string" ? { name: record.name } : undefined),
  }
}

function promptControlsMetadata(input: SdkBoundaryRecord): SdkBoundaryRecord {
  const metadata: SdkMutableBoundaryRecord = {}
  for (const field of [
    "externalEventId",
    "idempotencyKey",
    "itemID",
    "noReply",
    "tools",
    "format",
    "system",
    "crawl",
  ]) {
    const value = optionalMetadataValue(input, field)
    if (value !== undefined) metadata[field] = value
  }
  return metadata
}

function promptInputTaskMetadata(input: TaskPromptInput) {
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  const record = input as SdkBoundaryRecord
  const transcriptParts = record.transcriptParts
  return {
    partCount: input.parts?.length ?? 0,
    transcriptPartCount: Array.isArray(transcriptParts)
      ? transcriptParts.length
      : 0,
    // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
    ...promptControlsMetadata(input as SdkBoundaryRecord),
  }
}

function commandInputTaskMetadata(input: CommandExecuteInput) {
  return {
    command: input.command,
    hasArguments: Boolean(input.arguments?.trim()),
    argumentLength: input.arguments?.length ?? 0,
    partCount: input.parts?.length ?? 0,
    // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
    ...promptControlsMetadata(input as SdkBoundaryRecord),
    ...(input.metadata ? { metadata: input.metadata } : undefined),
  }
}

function authoredSubmissionFromPrompt(input: {
  readonly taskPromptInput: TaskPromptInput
  readonly metadata?: SdkBoundaryRecord
}): AuthoredSubmission {
  const promptParts = [...(input.taskPromptInput.parts ?? [])]
  const parts = promptParts.map((part, index) => {
    const text = promptPartText(part)
    return {
      kind: promptPartKind(part),
      ...(text ? { text } : undefined),
      metadata: {
        index,
        source: "sdk.space.prompt",
        inputPart: promptPartDescriptor(part),
      },
    }
  })
  const summary =
    promptParts.map(promptPartText).find((text) => text?.trim()) ??
    "Prompt submitted from space surface."
  return {
    kind: "prompt",
    summary,
    parts:
      parts.length > 0
        ? parts
        : [
            {
              kind: "text",
              text: summary,
            },
          ],
    metadata: {
      ...input.metadata,
      prompt: promptInputTaskMetadata(input.taskPromptInput),
      source: "sdk.space.prompt",
    },
  }
}

function taskIntentFromCommand(input: {
  readonly commandInput: CommandExecuteInput
}): AuthoredSubmission {
  const commandParts = [...(input.commandInput.parts ?? [])]
  const parts = commandParts.map((part, index) => {
    const text = promptPartText(part)
    return {
      kind: promptPartKind(part),
      ...(text ? { text } : undefined),
      metadata: {
        command: input.commandInput.command,
        index,
        inputPart: promptPartDescriptor(part),
        source: "sdk.space.prompt.command",
      },
    }
  })
  const summary = input.commandInput.arguments?.trim()
    ? `${input.commandInput.command} ${input.commandInput.arguments.trim()}`
    : input.commandInput.command
  return {
    kind: "command",
    summary,
    parts:
      parts.length > 0
        ? parts
        : [
            {
              kind: "command",
              text: summary,
              metadata: {
                command: input.commandInput.command,
                source: "sdk.space.prompt.command",
              },
            },
          ],
    metadata: {
      command: commandInputTaskMetadata(input.commandInput),
      source: "sdk.space.prompt.command",
    },
  }
}

function createAuthoredSubmissionSubmitRequestPayload(
  spaceRef: { readonly kind: "space"; readonly spaceId: string },
  input: {
    readonly taskPromptInput: TaskPromptInput
    readonly metadata?: SdkBoundaryRecord
  },
) {
  return {
    idempotencyKey:
      input.taskPromptInput.idempotencyKey ?? createIdempotencyKey("prompt"),
    to: { kind: "space" as const, spaceId: spaceRef.spaceId },
    submission: authoredSubmissionFromPrompt(input),
    requestedAt: new Date().toISOString(),
    ...(input.taskPromptInput.executionSelection === undefined
      ? {}
      : { executionSelection: input.taskPromptInput.executionSelection }),
  }
}

function createCommandAuthoredSubmissionSubmitRequestPayload(
  spaceRef: { readonly kind: "space"; readonly spaceId: string },
  input: {
    readonly commandInput: CommandExecuteInput
  },
) {
  return {
    idempotencyKey:
      input.commandInput.idempotencyKey ?? createIdempotencyKey("command"),
    to: { kind: "space" as const, spaceId: spaceRef.spaceId },
    submission: taskIntentFromCommand(input),
    requestedAt: new Date().toISOString(),
    ...(input.commandInput.executionSelection === undefined
      ? {}
      : { executionSelection: input.commandInput.executionSelection }),
  }
}
