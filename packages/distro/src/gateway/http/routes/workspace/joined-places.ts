import {
  JoinedPlaceReleaseInputSchema,
  JoinTokenCreateInputSchema,
  type JoinedPlaceView,
  type JoinTokenView,
} from "@outer/gate/contracts/joined-place"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Effect, Option, Schema } from "effect"
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJsonBody,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { appRouteReachesSpace } from "#outer/apps/app-space-reach"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import {
  joinAddressChoices,
  joinTokenInstallCommand,
  type JoinedPlace,
  JoinedPlaceRefused,
  listJoinedPlaces,
  listJoinTokens,
  makeJoinToken,
  releaseJoinedPlace,
  revokeJoinTokenOfSpace,
  type JoinTokenView as ServiceTokenView,
} from "#outer/joined-places/service"
import { OuterSpacesRepository } from "#outer/spaces/repository"

const iso = (millis: number) => new Date(millis).toISOString()

const tokenView = (token: ServiceTokenView): JoinTokenView => ({
  tokenId: token.tokenId,
  spaceId: token.spaceId,
  address: token.address,
  usesAllowed: token.usesAllowed,
  usesSpent: token.usesSpent,
  madeAt: iso(token.madeAtMillis),
  expiresAt: iso(token.expiresAtMillis),
  revokedAt: token.revokedAtMillis === null ? null : iso(token.revokedAtMillis),
  state: token.state,
  placesJoined: token.placesJoined,
  placesRunning: token.placesRunning,
})

const placeView = (place: JoinedPlace): JoinedPlaceView => ({
  placeId: place.placeId,
  name: place.name,
  tokenId: place.tokenId,
  labels: place.labels,
  platform: place.platform,
  architecture: place.architecture,
  ephemeral: place.ephemeral,
  state: place.state,
  joinedAt: iso(place.joinedAtMillis),
  seenAt: iso(place.seenAtMillis),
  goneAt: place.goneAtMillis === null ? null : iso(place.goneAtMillis),
  goneReason: place.goneReason,
})

const ownedSpace = (context: GatewayRouteInput, slug: string) =>
  Effect.gen(function* () {
    const auth = context.auth
    if (!auth?.personId)
      return {
        refused: unauthorized(
          context.request,
          context.options,
          "Authentication is required.",
        ),
      } as const
    if (
      auth.apiGrant !== undefined ||
      (auth.authPrincipal !== "user_access_token" &&
        auth.authPrincipal !== "admin_env" &&
        auth.authPrincipal !== "app_token")
    )
      return {
        refused: forbidden(
          context.request,
          context.options,
          "Only the Space's owner, signed in on this computer or on their paired phone, makes and reads the Space's join tokens and joined places; a Task or another computer cannot.",
        ),
      } as const
    const spaceSlug = routeParameter(context, slug)
    if (
      auth.authPrincipal === "app_token" &&
      !(yield* appRouteReachesSpace({ auth, spaceSlug, making: false }))
    )
      return {
        refused: notFound(
          context.request,
          context.options,
          "This app was not approved for that Space.",
        ),
      } as const
    const actor = spaceOperationContextForPerson(auth.personId)
    const spaces = yield* OuterSpacesRepository
    const space = yield* spaces.getUserSpace(actor.actingPrincipal, spaceSlug)
    if (!space)
      return {
        refused: notFound(
          context.request,
          context.options,
          "This Space is no longer available.",
        ),
      } as const
    if (!ownerPrincipalRefsEqual(space.ownerPrincipal, actor.actingPrincipal))
      return {
        refused: forbidden(
          context.request,
          context.options,
          "Only the Space's owner makes and reads its join tokens and joined places; a member cannot.",
        ),
      } as const
    return { space, personId: auth.personId } as const
  })

const refusedAnswer =
  (context: GatewayRouteInput) => (error: JoinedPlaceRefused) =>
    Effect.succeed(
      refusal(context.request, context.options, {
        status:
          error.code === "not_found"
            ? 404
            : error.code === "unavailable"
              ? 503
              : 400,
        code: error.code,
        message: error.message,
      }),
    )

function createToken(context: GatewayRouteInput, slug: string) {
  return Effect.gen(function* () {
    const owned = yield* ownedSpace(context, slug)
    if ("refused" in owned) return owned.refused
    const body = yield* Schema.decodeUnknownEffect(JoinTokenCreateInputSchema)(
      (yield* readJsonBody(context.request)) ?? {},
      { onExcessProperty: "error" },
    ).pipe(Effect.option)
    if (Option.isNone(body))
      return badRequest(
        context.request,
        context.options,
        "A token takes expiresInDays (more than 0, at most 90), uses (a whole number of at least 1), address and port (1 to 65535), each optional.",
      )
    const made = yield* makeJoinToken({
      spaceId: owned.space.id,
      personId: owned.personId,
      expiresInDays: body.value.expiresInDays,
      uses: body.value.uses,
      address: body.value.address,
      port: body.value.port,
    })
    return ok(context.request, context.options, {
      token: tokenView(made.token),
      secret: made.secret,
      installCommand: made.installCommand,
      joinCommand: made.joinCommand,
    })
  }).pipe(Effect.catchTag("JoinedPlaceRefused", refusedAnswer(context)))
}

function listTokens(context: GatewayRouteInput, slug: string) {
  return Effect.gen(function* () {
    const owned = yield* ownedSpace(context, slug)
    if ("refused" in owned) return owned.refused
    const listed = yield* listJoinTokens(owned.space.id)
    return ok(context.request, context.options, {
      tokens: listed.tokens.map(tokenView),
      addresses: yield* joinAddressChoices,
      listeners: listed.listeners,
      installCommand: yield* joinTokenInstallCommand,
    })
  }).pipe(Effect.catchTag("JoinedPlaceRefused", refusedAnswer(context)))
}

function revokeToken(context: GatewayRouteInput, slug: string) {
  return Effect.gen(function* () {
    const owned = yield* ownedSpace(context, slug)
    if ("refused" in owned) return owned.refused
    const revoked = yield* revokeJoinTokenOfSpace({
      spaceId: owned.space.id,
      tokenId: routeParameter(context, "tokenId"),
    })
    return ok(context.request, context.options, tokenView(revoked))
  }).pipe(Effect.catchTag("JoinedPlaceRefused", refusedAnswer(context)))
}

function listPlaces(context: GatewayRouteInput, slug: string) {
  return Effect.gen(function* () {
    const owned = yield* ownedSpace(context, slug)
    if ("refused" in owned) return owned.refused
    const places = yield* listJoinedPlaces(owned.space.id)
    return ok(context.request, context.options, {
      places: places.map(placeView),
    })
  }).pipe(Effect.catchTag("JoinedPlaceRefused", refusedAnswer(context)))
}

function releasePlace(context: GatewayRouteInput, slug: string) {
  return Effect.gen(function* () {
    const owned = yield* ownedSpace(context, slug)
    if ("refused" in owned) return owned.refused
    const body = yield* Schema.decodeUnknownEffect(
      JoinedPlaceReleaseInputSchema,
    )((yield* readJsonBody(context.request)) ?? {}, {
      onExcessProperty: "error",
    }).pipe(Effect.option)
    if (Option.isNone(body))
      return badRequest(
        context.request,
        context.options,
        "A release takes an optional reason.",
      )
    const released = yield* releaseJoinedPlace({
      spaceId: owned.space.id,
      placeId: routeParameter(context, "placeId"),
      reason: body.value.reason ?? "the Space's owner released it",
    })
    return ok(context.request, context.options, placeView(released))
  }).pipe(Effect.catchTag("JoinedPlaceRefused", refusedAnswer(context)))
}

export const joinedPlaceOperations = {
  "users.me.spaces.placeTokens.create": (input) =>
    createToken(input, "spaceSlug"),
  "users.me.spaces.placeTokens.list": (input) => listTokens(input, "spaceSlug"),
  "users.me.spaces.placeTokens.revoke": (input) =>
    revokeToken(input, "spaceSlug"),
  "users.me.spaces.joinedPlaces.list": (input) =>
    listPlaces(input, "spaceSlug"),
  "users.me.spaces.joinedPlaces.release": (input) =>
    releasePlace(input, "spaceSlug"),
  "apps.spaces.placeTokens.create": (input) => createToken(input, "slug"),
  "apps.spaces.placeTokens.list": (input) => listTokens(input, "slug"),
  "apps.spaces.placeTokens.revoke": (input) => revokeToken(input, "slug"),
  "apps.spaces.joinedPlaces.list": (input) => listPlaces(input, "slug"),
  "apps.spaces.joinedPlaces.release": (input) => releasePlace(input, "slug"),
} satisfies GatewayOperationHandlers
