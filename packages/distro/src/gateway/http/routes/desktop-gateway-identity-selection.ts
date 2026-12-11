import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Effect } from "effect"
import { HttpServerResponse } from "effect/http"
import {
  GatewayPhysicalSessionSelectionError,
  resolveGatewayPhysicalSessionSelection,
} from "#outer/gateway/http/gateway-physical-session-selection"
import type {
  GatewayNonApiHandlers,
  GatewayRouteHandler,
} from "#outer/gateway/http/routes/context"
import { localTokenAuthError } from "#outer/gateway/http/routes/core"

function privateJson(body: GatewayUnknownValue, status = 200) {
  return HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { "cache-control": "no-store" },
  })
}

function makeDesktopGatewayIdentitySelectionRoute(
  resolve: typeof resolveGatewayPhysicalSessionSelection,
): GatewayRouteHandler {
  return (input) => {
    const denied = localTokenAuthError({ ...input, auth: null })
    if (denied) return Effect.succeed(privateJson({ error: denied }, 401))
    return resolve.pipe(
      Effect.map((selected) => privateJson({ ok: true, data: selected })),
      Effect.catchIf(
        (error) => error instanceof GatewayPhysicalSessionSelectionError,
        () =>
          Effect.succeed(
            privateJson(
              {
                _tag: "GatewayPhysicalSessionSelectionError",
                data: {
                  message: "The exact selected Gateway is unavailable.",
                },
              },
              409,
            ),
          ),
      ),
    )
  }
}

export const desktopGatewayIdentitySelectionNonApiRoutes = {
  "desktop.selectedGateway": makeDesktopGatewayIdentitySelectionRoute(
    resolveGatewayPhysicalSessionSelection,
  ),
} satisfies GatewayNonApiHandlers
