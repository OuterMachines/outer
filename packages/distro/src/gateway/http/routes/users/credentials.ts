import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  AppConnectionService,
  type PasswordSetInput,
  PasswordSetInputSchema,
  TokenRefreshOutputSchema,
  UserAccessTokenCreateInputSchema,
  UsersAuthService,
} from "@outer/gate"
import { Effect, Schema } from "effect"
import { InvalidCurrentPasswordError } from "#outer/users/services/users-auth-service"
import { OuterUsersRepository } from "#outer/users/repository"
import {
  forbidden,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  isPersonPrincipal,
  requireActiveAdminOrSelf,
} from "#outer/gateway/http/routes/authorization"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"

function setPasswordResponse(
  context: GatewayRouteContext,
  userId: string,
  body: PasswordSetInput,
) {
  const { options, request } = context
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const actor = context.auth
      ? yield* (yield* OuterUsersRepository).loginOfPerson(
          context.auth.personId,
        )
      : null
    const result = yield* auth.setPassword(userId, body, {
      actorUserId: actor?.id ?? null,
    })
    const target = yield* (yield* OuterUsersRepository).personOfLogin(userId)
    if (target !== null && actor !== null && target !== context.auth?.personId)
      yield* (yield* AppConnectionService).revokeConnectionsOfPerson(target)
    return ok(request, options, result)
  }).pipe(
    Effect.catch((error) =>
      error instanceof InvalidCurrentPasswordError
        ? Effect.succeed(unauthorized(request, options, error.message))
        : Effect.fail(error),
    ),
  )
}

function readOwnPassword(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    if (!isPersonPrincipal(input.auth)) {
      return forbidden(
        input.request,
        input.options,
        "Person token required for reading own password status",
      )
    }
    const auth = yield* UsersAuthService
    const userId = yield* auth.currentUserId()
    return ok(input.request, input.options, yield* auth.getPassword(userId))
  })
}

function setOwnPassword(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    if (!isPersonPrincipal(input.auth)) {
      return forbidden(
        input.request,
        input.options,
        "Person token required for changing own password",
      )
    }
    const auth = yield* UsersAuthService
    const userId = yield* auth.currentUserId()
    const body = yield* decodeRequest(PasswordSetInputSchema)(
      yield* readJsonBody(input.request),
    )
    return yield* setPasswordResponse(input, userId, body)
  })
}

function refreshAccessToken(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    if (
      input.auth?.authPrincipal !== "user_access_token" ||
      input.auth.tokenId === null ||
      !input.auth.localAuthUserId
    ) {
      return unauthorized(
        request,
        options,
        "User access token required for token refresh",
      )
    }
    const refreshed = yield* auth
      .refreshAccessToken({
        userId: input.auth.localAuthUserId,
        tokenId: input.auth.tokenId,
      })
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(TokenRefreshOutputSchema)),
      )
    return ok(request, options, refreshed)
  })
}

function readUserPassword(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const userId = routeParameter(input, "userId")
    const denied = yield* requireActiveAdminOrSelf(
      input,
      userId,
      "userCredentials.password",
    )
    if (denied) return denied
    return ok(input.request, input.options, yield* auth.getPassword(userId))
  })
}

function setUserPassword(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const userId = routeParameter(input, "userId")
    const denied = yield* requireActiveAdminOrSelf(
      input,
      userId,
      "userCredentials.password",
    )
    if (denied) return denied
    const body = yield* decodeRequest(PasswordSetInputSchema)(
      yield* readJsonBody(input.request),
    )
    return yield* setPasswordResponse(input, userId, body)
  })
}

function listUserTokens(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const userId = routeParameter(input, "userId")
    const denied = yield* requireActiveAdminOrSelf(
      input,
      userId,
      "userCredentials.tokens",
    )
    if (denied) return denied
    const listed = yield* auth.listAccessTokens(userId)
    const currentTokenId = input.auth?.tokenId ?? null
    return ok(request, options, {
      ...listed,
      currentTokenId: listed.tokens.some((token) => token.id === currentTokenId)
        ? currentTokenId
        : null,
    })
  })
}

function createUserToken(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const userId = routeParameter(input, "userId")
    const denied = yield* requireActiveAdminOrSelf(
      input,
      userId,
      "userCredentials.tokens",
    )
    if (denied) return denied
    const body = yield* decodeRequest(UserAccessTokenCreateInputSchema)(
      yield* readJsonBody(request),
    )
    return ok(
      request,
      options,
      yield* auth.createAccessToken(userId, body),
      201,
    )
  })
}

function revokeUserToken(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const tokenId = routeParameter(input, "tokenId")
    const userId = routeParameter(input, "userId")
    const denied = yield* requireActiveAdminOrSelf(
      input,
      userId,
      "userCredentials.tokens.revoke",
    )
    if (denied) return denied
    return ok(
      input.request,
      input.options,
      yield* auth.revokeAccessToken(userId, tokenId),
    )
  })
}

export const userCredentialOperations = {
  "users.me.auth.password.get": readOwnPassword,
  "users.me.auth.password.set": setOwnPassword,
  "users.auth.tokens.refresh": refreshAccessToken,
  "users.auth.password.get": readUserPassword,
  "users.auth.password.set": setUserPassword,
  "users.auth.tokens.list": listUserTokens,
  "users.auth.tokens.create": createUserToken,
  "users.auth.tokens.revoke": revokeUserToken,
} satisfies GatewayOperationHandlers
