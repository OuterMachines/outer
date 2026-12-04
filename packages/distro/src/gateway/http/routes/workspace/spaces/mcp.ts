import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  SpaceMcpTaskServerInputSchema,
  SpaceProjectionService,
} from "@outer/gate"
import { SpaceCommandService } from "@outer/gate/contracts/spaces"
import { Effect } from "effect"
import { prepareSpaceMcpServersTurnedOn } from "#outer/apps/services/mcp-runtime-preparation"
import { ok, readJsonBody, unauthorized } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"

function mcpPrincipalRefusal(input: GatewayRouteInput) {
  return unauthorized(
    input.request,
    input.options,
    "A stable authenticated Space principal is required.",
  )
}

function listSpaceMcpServers(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const spaces = yield* SpaceProjectionService
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return mcpPrincipalRefusal(input)
    return ok(
      input.request,
      input.options,
      yield* spaces.listMcpTaskServers(
        operationContext,
        routeParameter(input, "spaceSlug"),
      ),
    )
  })
}

function updateSpaceMcpServer(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const spacesCommands = yield* SpaceCommandService
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return mcpPrincipalRefusal(input)
    const updated = yield* spacesCommands.updateMcpTaskServer(
      operationContext,
      routeParameter(input, "spaceSlug"),
      routeParameter(input, "serverId"),
      yield* decodeRequest(SpaceMcpTaskServerInputSchema)(
        (yield* readJsonBody(input.request)) ?? {},
      ),
    )
    if (updated.mcpServer.enabled)
      yield* prepareSpaceMcpServersTurnedOn(updated.mcpServer.spaceSlug)
    return ok(input.request, input.options, updated)
  })
}

function listSpaceMcpCapabilities(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const spaces = yield* SpaceProjectionService
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return mcpPrincipalRefusal(input)
    return ok(
      input.request,
      input.options,
      yield* spaces.listMcpTaskCapabilities(
        operationContext,
        routeParameter(input, "spaceSlug"),
      ),
    )
  })
}

export const spaceMcpOperations = {
  "users.me.spaces.mcpServers.list": standingSpaceNamed(listSpaceMcpServers),
  "users.me.spaces.mcpServers.update": standingSpaceNamed(updateSpaceMcpServer),
  "users.me.spaces.mcpServers.capabilities": standingSpaceNamed(
    listSpaceMcpCapabilities,
  ),
} satisfies GatewayOperationHandlers
