import { AppConnectionService, UsersAuthService } from "@outer/gate"
import type { GatewayAuthContext } from "@outer/gate"
import { Effect, Option } from "effect"
import {
  DevicePairingCreateInputSchema,
  DevicePairingIdSchema,
} from "@outer/gate/contracts/device-pairing"
import { requestUrl } from "#outer/gateway/http/fields"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  forbidden,
  notFound,
  ok,
  readJsonBody,
  refusal,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { appOperationAllowed } from "#outer/gateway/http/routes/public-apps/access"
import { managedDevicePairingDenial } from "#outer/pairing/device-pairings"
import {
  makeDevicePairingForCard,
  readDevicePairing,
} from "#outer/pairing/device-pairings-on-holder"

function pairedDeviceRoute(
  context: GatewayRouteContext,
  answer: (auth: GatewayAuthContext) => GatewayRouteResult,
) {
  const { auth, request, options } = context
  if (!auth?.appPairedDevice || !auth.appEverySpace || auth.apiGrant)
    return Effect.succeed(
      forbidden(
        request,
        options,
        "Connecting another device requires a paired personal device approved for every Space.",
      ),
    )
  return answer(auth)
}

function revokeSignIn(input: GatewayRouteInput) {
  return pairedDeviceRoute(input, () =>
    Effect.gen(function* () {
      const usersAuth = yield* UsersAuthService
      return ok(
        input.request,
        input.options,
        yield* usersAuth.revokeAccessToken(
          yield* usersAuth.currentUserId(),
          routeParameter(input, "id"),
        ),
      )
    }),
  )
}

function revokeClient(input: GatewayRouteInput) {
  return pairedDeviceRoute(input, () =>
    Effect.gen(function* () {
      const result = yield* (yield* AppConnectionService).revokeConnection(
        routeParameter(input, "id"),
      )
      return result.connection
        ? ok(input.request, input.options, {
            revoked: true,
            app: result.connection,
          })
        : notFound(input.request, input.options)
    }),
  )
}

export const pairedDeviceOperations = {
  "apps.devices.list": (input) =>
    pairedDeviceRoute(input, (auth) =>
      Effect.gen(function* () {
        return ok(input.request, input.options, {
          personId: auth.personId,
          ...(yield* (yield* AppConnectionService).listConnections()),
        })
      }),
    ),
  "apps.devices.signIns": (input) =>
    pairedDeviceRoute(input, () =>
      Effect.gen(function* () {
        const usersAuth = yield* UsersAuthService
        return ok(
          input.request,
          input.options,
          yield* usersAuth.listAccessTokens(yield* usersAuth.currentUserId()),
        )
      }),
    ),
  "apps.devices.revokeSignIn": revokeSignIn,
  "apps.devices.revokeClient": revokeClient,
  "apps.devicePairings.create": (input) =>
    pairedDeviceRoute(input, (auth) =>
      Effect.gen(function* () {
        const pairing = yield* decodeRequest(DevicePairingCreateInputSchema, {
          onExcessProperty: "error",
        })(yield* readJsonBody(input.request))
        const denied = yield* managedDevicePairingDenial({
          personId: auth.personId,
          kind: pairing.kind,
        })
        if (denied !== undefined)
          return forbidden(input.request, input.options, denied)
        if (
          pairing.kind === "computer" &&
          !appOperationAllowed("apps.computers.change", auth.appScopes)
        )
          return forbidden(
            input.request,
            input.options,
            "Connecting a computer requires an app approved to manage computers (computers.manage).",
          )
        return ok(
          input.request,
          input.options,
          yield* makeDevicePairingForCard({
            personId: auth.personId,
            kind: pairing.kind,
            interactionRequestId: pairing.interactionRequestId,
          }),
        )
      }),
    ),
  "apps.devicePairings.get": (input) =>
    pairedDeviceRoute(input, (auth) =>
      Effect.gen(function* () {
        const pairingId = yield* decodeRequest(DevicePairingIdSchema)(
          routeParameter(input, "pairingId"),
        )
        const state = yield* readDevicePairing({
          personId: auth.personId,
          pairingId,
          computerId: requestUrl(input.request).searchParams.get("computer"),
        }).pipe(Effect.result)
        if (state._tag === "Failure")
          return refusal(input.request, input.options, {
            status: 503,
            code: "device_pairing_unread",
            message: state.failure.message,
          })
        return Option.isSome(state.success)
          ? ok(input.request, input.options, state.success.value)
          : notFound(input.request, input.options)
      }),
    ),
} satisfies GatewayOperationHandlers
