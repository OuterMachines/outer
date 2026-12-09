import { OuterNamesChangeSchema } from "@outer/gate/contracts/private-network"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  forbidden,
  jsonResponse,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { MacOuterNames } from "#outer/private-network/mac-outer-names"

function computerOwner(context: GatewayRouteContext) {
  const { request, options, auth } = context
  return Effect.gen(function* () {
    if (
      auth === null ||
      (auth.authPrincipal !== "user_access_token" &&
        auth.authPrincipal !== "admin_env")
    )
      return unauthorized(
        request,
        options,
        ".outer names on this computer need you signed in.",
      )
    const owner = yield* (yield* SqliteGatewayDatabase).db
      .select({ personId: outerServerSettings.hostOwnerPersonId })
      .from(outerServerSettings)
      .get()
    if (auth.authPrincipal !== "admin_env" && owner?.personId !== auth.personId)
      return forbidden(
        request,
        options,
        "Only this computer's owner changes how it looks up .outer names.",
      )
    return null
  })
}

function readOuterNames(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const refused = yield* computerOwner(context)
    if (refused !== null) return refused
    const names = yield* MacOuterNames
    return ok(context.request, context.options, yield* names.status)
  })
}

function changeOuterNames(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const refused = yield* computerOwner(context)
    if (refused !== null) return refused
    const names = yield* MacOuterNames
    const change = yield* readJsonBody(request).pipe(
      Effect.flatMap((value) =>
        decodeRequest(OuterNamesChangeSchema, { onExcessProperty: "error" })(
          value ?? {},
        ),
      ),
    )
    return yield* names.set(change).pipe(
      Effect.map((status) => ok(request, options, status)),
      Effect.catchTag("MacOuterNamesError", (error) =>
        Effect.succeed(
          jsonResponse(
            request,
            options,
            { code: "outer_names_unchanged", message: error.message },
            409,
          ),
        ),
      ),
    )
  })
}

export const outerNamesOperations = {
  "computer.outerNames.get": readOuterNames,
  "computer.outerNames.change": changeOuterNames,
} satisfies GatewayOperationHandlers
