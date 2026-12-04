import type { Effect } from "effect"
import type { SdkBoundaryValue } from "./boundary-values.js"
import type { OuterAssistantClient } from "./assistant-client.js"
import type { OuterGatewayTransportClient } from "./gateway-client.js"
import type { OuterRuntimeSocketClient } from "./runtime-client.js"
import type { GatewayRuntimeEvent } from "./runtime-socket.js"
import type {
  OuterAcceptedTask,
  OuterPromptContextInput,
  OuterPromptContextRefreshOptions,
  OuterPromptContextSnapshot,
  OuterSpaceCommandSubmitInput,
  OuterSpacePromptSubmitInput,
  OuterSpacesSurface,
  OuterWorkspaceSurface,
} from "./surface.js"

export type OuterSurfaceServiceApi = {
  readonly gateway: OuterGatewayTransportClient
  readonly runtime: OuterRuntimeSocketClient
  readonly assistant: OuterAssistantClient
  readonly spaces: {
    list(input?: {
      chatJid?: string | null
    }): Effect.Effect<SdkBoundaryValue[], SdkBoundaryValue>
    create(
      input: Parameters<OuterSpacesSurface["create"]>[0],
    ): Effect.Effect<SdkBoundaryValue, SdkBoundaryValue>
  }
  readonly workspace: OuterWorkspaceSurface
  space(spaceSlug: string): OuterSpaceServiceApi
  subscribe(listener: (event: GatewayRuntimeEvent) => void): VoidFunction
  dispose(): Effect.Effect<void>
}

export type OuterSpaceServiceApi = {
  readonly slug: string
  promptContext(input?: OuterPromptContextInput): OuterPromptContextServiceApi
  readonly prompt: OuterSpacePromptServiceApi
  dispose(): Effect.Effect<void>
}

export type OuterPromptContextServiceApi = {
  getSnapshot(): OuterPromptContextSnapshot | null
  subscribe(
    listener: (snapshot: OuterPromptContextSnapshot) => void,
  ): VoidFunction
  refresh(
    options?: OuterPromptContextRefreshOptions,
  ): Effect.Effect<OuterPromptContextSnapshot, SdkBoundaryValue>
  dispose(): Effect.Effect<void>
}

export type OuterSpacePromptServiceApi = {
  submit(
    input: OuterSpacePromptSubmitInput,
    options?: { signal?: AbortSignal; waitFor?: "accepted" | "terminal" },
  ): Effect.Effect<OuterAcceptedTask, SdkBoundaryValue>
  command(
    input: OuterSpaceCommandSubmitInput,
    options?: { signal?: AbortSignal; waitFor?: "accepted" | "terminal" },
  ): Effect.Effect<OuterAcceptedTask, SdkBoundaryValue>
}

export type EffectRunner = {
  dispose(): Promise<void>
  runPromise<A, E>(effect: Effect.Effect<A, E>): Promise<A>
  runSync<A, E>(effect: Effect.Effect<A, E>): A
}

export type GatewayEventStreamRequester = <T>(input: {
  readonly body?: SdkBoundaryValue
  readonly decodeEvent: (value: SdkBoundaryValue) => T
  readonly method?: "GET" | "POST"
  readonly path: string
  readonly search?: Readonly<Record<string, string | undefined>>
  readonly signal?: AbortSignal
}) => Effect.Effect<AsyncIterable<T>, SdkBoundaryValue>
