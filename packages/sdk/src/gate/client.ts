export type {
  CommandExecuteInput,
  CommandExecuteResult,
  CommandListInput,
  CommandListResult,
  GatewayCommandInfo,
} from "@outer/gate/contracts"
export {
  type OuterRuntimeTerminalEvent,
  type OuterRuntimeTerminalFailureReason,
  type OuterRuntimeTerminalInterruptedReason,
  type OuterRuntimeTerminalResult,
  classifyRuntimeTerminalEvent,
} from "../runtime-terminal.js"
export * from "./assistant-client.js"
export * from "./gateway-client.js"
export * from "./runtime-client.js"
export * from "./runtime-socket.js"
export { OuterGatewayResultMismatch } from "#gate/result-mismatch"
export {
  OUTER_UPLOAD_SENT_WHOLE_MAX_BYTES,
  type OuterChunkedUploadSource,
  type OuterChunkedUploadTransport,
  OuterUploadIncomplete,
  type OuterUploadWholeDigest,
  sendUploadInChunks,
} from "#gate/chunked-upload"
export { OuterContractUpdateRequired } from "#gate/contract-revision"
export {
  type OuterGatewayError,
  OuterGatewayInternalError,
  OuterGatewayRefused,
  OuterRequestUndecodable,
} from "#gate/gateway-errors"
export type {
  GatewayCommandList,
  GatewayInteractionRequest,
  GatewayMcpElicitationRequest,
  GatewayPermissionRequest,
} from "./runtime-types.js"
export type {
  OuterAuthTokenResolver,
  OuterPromptContextInput,
  OuterPromptContextResource,
  OuterPromptContextSnapshot,
  OuterSpaceCommandSubmitInput,
  OuterSpacePromptResource,
  OuterSpacePromptSubmitInput,
  OuterSpaceResource,
  OuterSpacesSurface,
  OuterTaskTranscript,
  TaskPromptInput,
  TaskPromptPartInput,
} from "./surface.js"
export {
  OuterPromptContextSnapshotSchema,
  OuterSpaceCommandSubmitInputSchema,
  OuterSpacePromptSubmitInputSchema,
} from "./surface.js"

import type {
  OuterGatewayClientConfig,
  CreateOuterGatewayClientConfig,
} from "./gateway-client.js"
import type { CreateOuterRuntimeSocketClientConfig } from "./runtime-client.js"
import type { RuntimeSocketLike } from "./runtime-socket.js"
import {
  type OuterAuthTokenResolver,
  type OuterSurface as OuterSurfaceApi,
  OuterSurface as OuterSurfaceFactory,
  type OuterSurfaceMakeConfig,
} from "./surface.js"

const USER_RUNTIME_LEASE_PATH = "/gateway/v1/internal/users/me/runtime/lease"

export type OuterClientConfig = Omit<
  CreateOuterGatewayClientConfig & CreateOuterRuntimeSocketClientConfig,
  "resolveAuthToken" | "runtimeLeasePath"
> & {
  readonly resolveAuthToken?: OuterAuthTokenResolver
}

export class OuterClient {
  readonly #surface: OuterSurfaceApi

  private constructor(config?: OuterClientConfig) {
    this.#surface = OuterSurfaceFactory.make(createClientSurfaceConfig(config))
  }

  static make(config?: OuterClientConfig): OuterClient {
    return new OuterClient(config)
  }

  get gateway(): OuterSurfaceApi["gateway"] {
    return this.#surface.gateway
  }

  get runtime(): OuterSurfaceApi["runtime"] {
    return this.#surface.runtime
  }

  get assistant(): OuterSurfaceApi["assistant"] {
    return this.#surface.assistant
  }

  get volumes(): OuterSurfaceApi["volumes"] {
    return this.#surface.volumes
  }

  get spaces(): OuterSurfaceApi["spaces"] {
    return this.#surface.spaces
  }

  space(spaceSlug: string): ReturnType<OuterSurfaceApi["space"]> {
    return this.#surface.space(spaceSlug)
  }

  subscribe(
    listener: Parameters<OuterSurfaceApi["subscribe"]>[0],
  ): ReturnType<OuterSurfaceApi["subscribe"]> {
    return this.#surface.subscribe(listener)
  }

  async dispose(): Promise<void> {
    await this.#surface.dispose()
  }
}

export type {
  OuterGatewayClientConfig,
  CreateOuterGatewayClientConfig,
  CreateOuterRuntimeSocketClientConfig,
  RuntimeSocketLike,
}

function createClientSurfaceConfig(
  config?: OuterClientConfig,
): OuterSurfaceMakeConfig {
  const { authToken, clientKind, origin, resolveAuthToken, ...rest } =
    config ?? {}
  return {
    ...rest,
    principal: {
      kind: "user",
      clientKind,
      origin,
      resolveAuthToken: resolveAuthToken ?? (() => authToken),
      runtimeLeasePath: USER_RUNTIME_LEASE_PATH,
    },
  }
}
