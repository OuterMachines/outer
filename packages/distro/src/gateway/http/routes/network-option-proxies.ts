import { Effect } from "effect"
import { HttpServerResponse } from "effect/http"
import { PeerDial } from "#outer/fleet/peer-dial"
import { unauthorizedWithoutCors } from "#outer/gateway/http/responses"
import type { GatewayNonApiHandlers } from "#outer/gateway/http/routes/context"
import { localTokenAuthError } from "#outer/gateway/http/routes/core"

export const networkOptionProxiesNonApiRoutes = {
  "desktop.networkOptionProxies": (input) =>
    Effect.gen(function* () {
      if (localTokenAuthError({ ...input, auth: null }) !== null)
        return unauthorizedWithoutCors(
          "Only the desktop app on this computer reads how its network options connect out.",
        )
      const dials = yield* (yield* PeerDial).optionDials
      const proxies = [...dials].flatMap(([optionId, dial]) =>
        dial.kind === "http-proxy"
          ? [{ optionId, url: dial.url, authorization: dial.authorization }]
          : [],
      )
      return HttpServerResponse.jsonUnsafe(
        { ok: true, data: { proxies } },
        { status: 200, headers: { "cache-control": "no-store" } },
      )
    }),
} satisfies GatewayNonApiHandlers
