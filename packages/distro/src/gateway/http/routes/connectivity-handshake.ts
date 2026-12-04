import { GatewayConnectivityHandshakeChallengeSchema } from "@outer/gate/contracts/gateway-connectivity-handshake"
import { Effect } from "effect"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { makeGatewayConnectivityHandshakeAttestation } from "#outer/database/gateway-connectivity-http"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { ok, readJsonBody } from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

function connectivityHandshake(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const identities = yield* ContextIdentityPersistenceRepository
    const keys = yield* ComputerKeyService
    const challenge = yield* decodeRequest(
      GatewayConnectivityHandshakeChallengeSchema,
      { onExcessProperty: "error" },
    )((yield* readJsonBody(request)) ?? {})
    return ok(
      request,
      options,
      yield* makeGatewayConnectivityHandshakeAttestation({
        challenge,
        identities,
        keys,
        now: new Date().toISOString(),
      }),
    )
  })
}

export const connectivityHandshakeNonApiRoutes = {
  "connectivity.handshake": connectivityHandshake,
} satisfies GatewayNonApiHandlers
