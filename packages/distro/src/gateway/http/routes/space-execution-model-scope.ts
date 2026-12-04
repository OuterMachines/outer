import type { SpaceExecutionModelScope } from "@outer/gate/contracts/space-messages"
import type { HttpServerRequest } from "effect/http"
import { requestUrl } from "#outer/gateway/http/fields"

export function spaceExecutionModelScope(
  request: HttpServerRequest.HttpServerRequest,
): SpaceExecutionModelScope | undefined {
  const models = requestUrl(request).searchParams.get("models")
  return models === null ? "connected" : models === "all" ? "all" : undefined
}
