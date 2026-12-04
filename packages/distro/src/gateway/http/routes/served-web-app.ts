import { Effect, Option, Schema } from "effect"
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type { GatewayNonApiHandlers } from "#outer/gateway/http/routes/context"
import { localTokenAuthError } from "#outer/gateway/http/routes/core"
import {
  managedWebAppRefusalMessage,
  ServedWebApp,
} from "#outer/gateway/served-web-app"

const ServedWebAppChangeSchema = Schema.Struct({ serving: Schema.Boolean })

const decodeServedWebAppChange = Schema.decodeUnknownOption(
  ServedWebAppChangeSchema,
  { onExcessProperty: "error" },
)

export const servedWebAppNonApiRoutes = {
  "desktop.servedWebApp": (input) =>
    Effect.gen(function* () {
      if (localTokenAuthError({ ...input, auth: null }) !== null)
        return unauthorized(
          input.request,
          input.options,
          "Only the desktop app on this computer turns its web app on or off.",
        )
      const change = decodeServedWebAppChange(
        yield* readJsonBody(input.request),
      )
      if (Option.isNone(change))
        return badRequest(
          input.request,
          input.options,
          'Send {"serving": true} or {"serving": false}.',
        )
      const servedWebApp = yield* Effect.serviceOption(ServedWebApp)
      if (Option.isNone(servedWebApp))
        return notFound(
          input.request,
          input.options,
          "This Gateway has no web app to serve.",
        )
      const denied = yield* managedWebAppRefusalMessage
      if (change.value.serving && denied !== undefined)
        return forbidden(input.request, input.options, denied)
      yield* servedWebApp.value.setServing(change.value.serving)
      return ok(input.request, input.options, {
        serving: yield* servedWebApp.value.serving,
      })
    }),
} satisfies GatewayNonApiHandlers
