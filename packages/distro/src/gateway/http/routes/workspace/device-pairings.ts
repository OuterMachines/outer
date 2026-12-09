import {
  DevicePairingCreateInputSchema,
  DevicePairingIdSchema,
} from "@outer/gate/contracts/device-pairing"
import { Effect, Option } from "effect"
import { requestUrl } from "#outer/gateway/http/fields"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  forbidden,
  notFound,
  ok,
  readJsonBody,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { managedDevicePairingDenial } from "#outer/pairing/device-pairings"
import {
  makeDevicePairingForCard,
  readDevicePairing,
} from "#outer/pairing/device-pairings-on-holder"

function signedInPerson(context: GatewayRouteContext) {
  const auth = context.auth
  if (auth?.apiGrant !== undefined) return "task"
  return auth !== null &&
    auth !== undefined &&
    auth.personId !== undefined &&
    auth.personId !== null &&
    (auth.authPrincipal === "user_access_token" ||
      auth.authPrincipal === "admin_env")
    ? { personId: auth.personId }
    : null
}

function signedInPersonRefusal(
  input: GatewayRouteInput,
  person: "task" | null,
) {
  return person === "task"
    ? forbidden(
        input.request,
        input.options,
        "Only a person can make or read a pairing; a Task cannot.",
      )
    : unauthorized(
        input.request,
        input.options,
        "Connecting a device needs you signed in on this computer.",
      )
}

function createPairing(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const person = signedInPerson(input)
    if (person === "task" || person === null)
      return signedInPersonRefusal(input, person)
    const pairing = yield* decodeRequest(DevicePairingCreateInputSchema, {
      onExcessProperty: "error",
    })((yield* readJsonBody(request)) ?? {})
    const denied = yield* managedDevicePairingDenial({
      personId: person.personId,
      kind: pairing.kind,
    })
    if (denied !== undefined) return forbidden(request, options, denied)
    return ok(
      request,
      options,
      yield* makeDevicePairingForCard({
        personId: person.personId,
        kind: pairing.kind,
        interactionRequestId: pairing.interactionRequestId,
      }),
    )
  })
}

function readPairing(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const person = signedInPerson(input)
    if (person === "task" || person === null)
      return signedInPersonRefusal(input, person)
    const pairingId = yield* decodeRequest(DevicePairingIdSchema)(
      routeParameter(input, "pairingId"),
    )
    const state = yield* readDevicePairing({
      personId: person.personId,
      pairingId,
      computerId: requestUrl(request).searchParams.get("computer"),
    }).pipe(Effect.result)
    if (state._tag === "Failure")
      return refusal(request, options, {
        status: 503,
        code: "device_pairing_unread",
        message: state.failure.message,
      })
    return Option.isSome(state.success)
      ? ok(request, options, state.success.value)
      : notFound(request, options)
  })
}

export const devicePairingOperations = {
  "users.me.devicePairings.create": createPairing,
  "users.me.devicePairings.get": readPairing,
} satisfies GatewayOperationHandlers
