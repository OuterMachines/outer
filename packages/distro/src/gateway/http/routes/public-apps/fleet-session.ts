import { decodeRequest } from "#outer/gateway/http/request-decode"
import { fleetAuthorityPayloadDigest } from "@outer/gate/contracts/fleet-authority"
import {
  FLEET_SESSION_EXCHANGE_OPERATION,
  FleetSessionExchangeRequestSchema,
  FleetSessionExchangeResponseSchema,
  fleetDeviceSessionExchangeBodyBytes,
  FLEET_SESSION_EXCHANGE_RESULT_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-session-exchange"
import { Clock, Effect, Schema } from "effect"
import { FleetSessionVerificationService } from "#outer/fleet/session-verification-service"
import { fleetSessionHttpRefusalResponse } from "#outer/gateway/http/fleet-session-auth"
import { ok, readJsonBody } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { gatewayStartedWithin } from "#outer/runtime/gateway-started"

function exchangeFleetSession(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const input = yield* decodeRequest(FleetSessionExchangeRequestSchema, {
      onExcessProperty: "error",
    })(yield* readJsonBody(context.request))
    yield* gatewayStartedWithin("5 seconds")
    const service = yield* FleetSessionVerificationService
    const now = new Date(yield* Clock.currentTimeMillis).toISOString()
    const result =
      input.principalKind === "fleet_device"
        ? yield* service.exchangeDevice({
            grant: input.grant,
            proof: input.proof,
            method: context.request.method,
            operation: FLEET_SESSION_EXCHANGE_OPERATION,
            path: context.pathname,
            bodyDigest: yield* fleetAuthorityPayloadDigest(
              fleetDeviceSessionExchangeBodyBytes(input),
            ),
            ingressId: null,
            idempotencyKey: null,
            requiredScope: input.requiredScope,
            targetSpace: input.targetSpace,
            transportClass: input.transportClass,
            now,
          })
        : yield* service.exchangeManagedWorkload({
            credential: input.credential,
            requiredScope: input.requiredScope,
            targetSpace: input.targetSpace,
            transportClass: input.transportClass,
            now,
          })
    if (result.kind === "refused")
      return fleetSessionHttpRefusalResponse(
        context.request,
        context.options,
        result,
      )
    const ticket =
      input.transportClass === "socket"
        ? yield* service.issueSocketTicket({
            sessionToken: result.token,
            requiredScope: input.requiredScope,
            targetSpace: input.targetSpace,
            now,
          })
        : null
    if (ticket?.kind === "refused")
      return fleetSessionHttpRefusalResponse(
        context.request,
        context.options,
        ticket,
      )
    const response = yield* Schema.decodeUnknownEffect(
      FleetSessionExchangeResponseSchema,
    )({
      schemaVersion: FLEET_SESSION_EXCHANGE_RESULT_SCHEMA_VERSION,
      token: result.token,
      signedSession: result.signedSession,
      socketTicket: ticket
        ? { ticket: ticket.ticket, expiresAt: ticket.expiresAt }
        : null,
    })
    return ok(context.request, context.options, response)
  })
}

export const publicAppFleetSessionOperations = {
  "apps.fleet-session.exchange": exchangeFleetSession,
} satisfies GatewayOperationHandlers
