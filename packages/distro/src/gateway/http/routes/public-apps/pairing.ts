import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  AppConnectionService,
  AppPublicPairingCreateInputSchema,
} from "@outer/gate"
import { Effect } from "effect"
import { ok, readJsonBody } from "#outer/gateway/http/responses"
import type { GatewayOperationHandlers } from "#outer/gateway/http/routes/context"

export const publicAppPairingOperations = {
  "apps.pair.create": ({ request, options }) =>
    Effect.gen(function* () {
      const apps = yield* AppConnectionService
      const result = yield* apps.createPairing(
        yield* decodeRequest(AppPublicPairingCreateInputSchema, {
          onExcessProperty: "error",
        })((yield* readJsonBody(request)) ?? {}),
      )
      return ok(request, options, result, 201)
    }),
} satisfies GatewayOperationHandlers
