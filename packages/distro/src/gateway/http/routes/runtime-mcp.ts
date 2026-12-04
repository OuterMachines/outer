import { McpCapabilitiesInputSchema, McpService } from "@outer/gate"
import { Effect } from "effect"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { ok, readJsonBody } from "#outer/gateway/http/responses"
import type { GatewayOperationHandlers } from "#outer/gateway/http/routes/context"

const decodeMcpCapabilitiesInput = decodeRequest(McpCapabilitiesInputSchema)

export const runtimeMcpOperations = {
  "gateway.internal.mcp.capabilities": (input) =>
    Effect.gen(function* () {
      const mcp = yield* McpService
      return ok(
        input.request,
        input.options,
        yield* mcp.capabilities(
          yield* decodeMcpCapabilitiesInput(yield* readJsonBody(input.request)),
        ),
      )
    }),
} satisfies GatewayOperationHandlers
