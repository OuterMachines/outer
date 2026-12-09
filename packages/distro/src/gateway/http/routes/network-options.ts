import {
  NetworkOptionChangeSchema,
  type NetworkOptionsView,
  NetworkOptionsViewSchema,
} from "@outer/gate/contracts/network-option"
import { Effect, Option, Schema } from "effect"
import {
  changeNetworkOptionOfComputer,
  networkOptionsOfComputer,
} from "#outer/network-options/peer"
import type { NetworkOptionsRefused } from "#outer/network-options/service"
import {
  badRequest,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"

const decodeChange = Schema.decodeUnknownEffect(NetworkOptionChangeSchema, {
  onExcessProperty: "error",
})

const SIGN_IN = "Sign in to see your computers."

type Answer =
  | { readonly kind: "answered"; readonly value: NetworkOptionsView }
  | { readonly kind: "refused"; readonly message: string }

const answer = <E, R>(view: Effect.Effect<NetworkOptionsView, E, R>) =>
  view.pipe(Effect.map((value): Answer => ({ kind: "answered", value })))

const refused = (cause: NetworkOptionsRefused) =>
  Effect.succeed<Answer>({ kind: "refused", message: cause.message })

function respond(input: GatewayRouteInput, result: Answer) {
  return Effect.gen(function* () {
    if (result.kind === "refused")
      return badRequest(input.request, input.options, result.message)
    return ok(
      input.request,
      input.options,
      yield* Schema.encodeEffect(NetworkOptionsViewSchema)(result.value),
    )
  })
}

function readNetworkOptions(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    if (personId === undefined)
      return unauthorized(input.request, input.options, SIGN_IN)
    const result = yield* answer(
      networkOptionsOfComputer({
        personId,
        computerId: routeParameter(input, "computerId"),
      }),
    ).pipe(Effect.catchTag("NetworkOptionsRefused", refused))
    return yield* respond(input, result)
  })
}

function changeNetworkOptions(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    if (personId === undefined)
      return unauthorized(input.request, input.options, SIGN_IN)
    const body = yield* readJsonBody(input.request).pipe(
      Effect.flatMap(decodeChange),
      Effect.option,
    )
    if (Option.isNone(body))
      return badRequest(
        input.request,
        input.options,
        "Say what to change: on, settings or an action.",
      )
    const result = yield* answer(
      changeNetworkOptionOfComputer({
        personId,
        computerId: routeParameter(input, "computerId"),
        optionId: routeParameter(input, "optionId"),
        change: body.value,
      }),
    ).pipe(Effect.catchTag("NetworkOptionsRefused", refused))
    return yield* respond(input, result)
  })
}

export const networkOptionsOperations = {
  "users.me.networkOptions.get": readNetworkOptions,
  "users.me.networkOptions.change": changeNetworkOptions,
} satisfies GatewayOperationHandlers
