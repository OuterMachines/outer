import { GATEWAY_SOCKET_MAX_MESSAGE_BYTES } from "@outer/gate/http"

export const RUNTIME_SOCKET_PATH = "/gateway/v1/internal/runtime/command"
export const MAX_FRAME_BYTES = GATEWAY_SOCKET_MAX_MESSAGE_BYTES
export const RUNTIME_LEASE_TTL_MS = 60 * 60 * 1000
