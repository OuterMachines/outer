import {
  ComputerSetupChangeInputSchema,
  ComputerSetupOverviewSchema,
  ComputerSetupPasswordInputSchema,
  ComputerStorageReportSchema,
} from "@outer/gate/contracts/computer-setup"
import { recheckPluginSetup } from "#outer/fleet/plugin-setup-rechecks"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Redacted, Schema } from "effect"
import {
  changeComputerSetup,
  computerSetupOverview,
  enterComputerSetupPassword,
} from "#outer/fleet/computer-setup-overview"
import { computerStorage } from "#outer/fleet/computer-storage"
import { answerPeerProtocol } from "#outer/fleet/peer-protocol"
import {
  arrivedEncryptedOrOnMain,
  requestUrl,
} from "#outer/gateway/http/fields"
import {
  badRequest,
  jsonResponse,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

const decodeChange = Schema.decodeUnknownEffect(
  ComputerSetupChangeInputSchema,
  {
    onExcessProperty: "error",
  },
)
const decodePassword = Schema.decodeUnknownEffect(
  ComputerSetupPasswordInputSchema,
  { onExcessProperty: "error" },
)

function overviewResponse(context: GatewayRouteContext, personId: string) {
  return Effect.gen(function* () {
    return ok(
      context.request,
      context.options,
      yield* Schema.encodeEffect(ComputerSetupOverviewSchema)(
        yield* computerSetupOverview({ personId }),
      ),
    )
  })
}

function readComputerSetup(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const personId = context.auth?.personId
    if (personId === undefined)
      return unauthorized(
        context.request,
        context.options,
        "Sign in to see your computers.",
      )
    yield* recheckPluginSetup(null)
    return yield* overviewResponse(context, personId)
  })
}

function changeSetup(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    if (personId === undefined)
      return unauthorized(request, options, "Sign in to see your computers.")
    const body = yield* readJsonBody(request).pipe(
      Effect.flatMap(decodeChange),
      Effect.option,
    )
    if (Option.isNone(body))
      return badRequest(
        request,
        options,
        "Say what to change: install, remove or retry with a computer, or every_computer or only_chosen.",
      )
    const refused = yield* changeComputerSetup({
      personId,
      pluginId: routeParameter(input, "pluginId"),
      input: body.value,
    }).pipe(
      Effect.as(null),
      Effect.catch((cause) => Effect.succeed(cause.message)),
    )
    if (refused !== null) return badRequest(request, options, refused)
    return yield* overviewResponse(input, personId)
  })
}

function enterPassword(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    if (personId === undefined)
      return unauthorized(request, options, "Sign in to see your computers.")
    const body = yield* readJsonBody(request).pipe(
      Effect.flatMap(decodePassword),
      Effect.option,
    )
    if (Option.isNone(body))
      return badRequest(
        request,
        options,
        "Name the computer and give its administrator password.",
      )
    if (!arrivedEncryptedOrOnMain(request))
      return badRequest(
        request,
        options,
        "An administrator password is only accepted over an encrypted connection or on this computer.",
      )
    const refused = yield* enterComputerSetupPassword({
      personId,
      pluginId: routeParameter(input, "pluginId"),
      computerId: body.value.computerId,
      password: Redacted.make(body.value.password),
    }).pipe(
      Effect.as(null),
      Effect.catch((cause) => Effect.succeed(cause.message)),
    )
    if (refused !== null) return badRequest(request, options, refused)
    return yield* overviewResponse(input, personId)
  })
}

function readComputerStorage(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    if (personId === undefined)
      return unauthorized(request, options, "Sign in to see your computers.")
    const report = yield* computerStorage({
      personId,
      computerId: routeParameter(input, "computerId"),
      refresh: requestUrl(request).searchParams.get("refresh") === "true",
    }).pipe(
      Effect.map((value) => ({ kind: "measured", value }) as const),
      Effect.catchTag("ComputerStorageRefused", (cause) =>
        Effect.succeed({ kind: "refused", message: cause.message } as const),
      ),
    )
    if (report.kind === "refused")
      return badRequest(request, options, report.message)
    return ok(
      request,
      options,
      yield* Schema.encodeEffect(ComputerStorageReportSchema)(report.value),
    )
  })
}

export const computerSetupOperations = {
  "users.me.computerSetup.get": readComputerSetup,
  "users.me.computerSetup.change": changeSetup,
  "users.me.computerSetup.password": enterPassword,
  "users.me.computerStorage.get": readComputerStorage,
} satisfies GatewayOperationHandlers

export const peerAuthenticated = (context: GatewayRouteContext, what: string) =>
  Effect.gen(function* () {
    const { request, options } = context
    const auth = yield* Schema.decodeUnknownEffect(ComputerAuthContextSchema)(
      context.auth,
    ).pipe(Effect.option)
    if (Option.isNone(auth))
      return {
        refused: unauthorized(
          request,
          options,
          `${what} reaches this computer only from another computer of the person it belongs to.`,
        ),
      } as const
    const refusal = yield* answerPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      headers: request.headers,
      asking: auth.value.computerId,
      answering: (yield* LocalComputerIdentity)
        .current()
        .pipe(Effect.map((computer) => computer.computerId)),
    })
    if (refusal !== null)
      return { refused: jsonResponse(request, options, refusal, 426) } as const
    if (!arrivedEncryptedOrOnMain(request))
      return {
        refused: badRequest(
          request,
          options,
          `${what} is only accepted over an encrypted connection or on this computer.`,
        ),
      } as const
    return { auth: auth.value } as const
  })
