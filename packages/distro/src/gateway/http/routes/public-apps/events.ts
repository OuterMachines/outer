import { decodeRequest } from "#outer/gateway/http/request-decode"
import { AppConnectionService, AppIngestEventInputSchema } from "@outer/gate"
import { Effect } from "effect"
import {
  APP_INGRESS_RUNTIME_NOT_READY_MESSAGE,
  appIngressRuntimeReadiness,
} from "#outer/gateway/http/app-ingress-readiness"
import { gone, notReady, ok, readJsonBody } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

function removedRuntimeSocketEndpoint(
  context: GatewayRouteContext,
  removedEndpoint: string,
) {
  return gone(context.request, context.options, {
    message:
      "This endpoint was removed. Use /gateway/v1/apps/runtime/lease and connect to the returned runtime socket URL.",
    details: {
      removedEndpoint,
      replacement: "/gateway/v1/apps/runtime/lease",
      socketPath: "/runtime/v1/socket",
      transport: "websocket",
    },
  })
}

export const publicAppEventOperations = {
  "apps.events.stream.deprecated": (input) =>
    Effect.succeed(
      removedRuntimeSocketEndpoint(input, "/gateway/v1/apps/events"),
    ),
  "apps.events.create": ({ auth, request, options }) =>
    Effect.gen(function* () {
      const readiness = yield* appIngressRuntimeReadiness(auth?.personId)
      if (!readiness.ready) {
        return notReady(request, options, {
          message: APP_INGRESS_RUNTIME_NOT_READY_MESSAGE,
          details: {
            runtime: readiness.runtime,
          },
        })
      }
      const apps = yield* AppConnectionService
      return ok(
        request,
        options,
        yield* apps.ingestEvent(
          yield* decodeRequest(AppIngestEventInputSchema)(
            (yield* readJsonBody(request)) ?? {},
          ),
        ),
        201,
      )
    }),
} satisfies GatewayOperationHandlers
