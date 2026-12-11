import type { GatewayAuthContext } from "@outer/gate"
import { Effect } from "effect"
import {
  OuterUsersRepository,
  normalizeOuterUserId,
  personIsActiveAdmin,
} from "#outer/users/repository"
import { forbidden, unauthorized } from "#outer/gateway/http/responses"
import type { GatewayRouteContext } from "#outer/gateway/http/routes/context"

export function isPersonPrincipal(
  auth: GatewayAuthContext | null | undefined,
): auth is GatewayAuthContext {
  return (
    auth != null &&
    (auth.authPrincipal === "user_access_token" ||
      auth.authPrincipal === "admin_env") &&
    auth.apiGrant === undefined
  )
}

export function requireActiveAdmin(
  context: GatewayRouteContext,
  action: string,
) {
  return Effect.gen(function* () {
    if (!context.auth) {
      return unauthorized(
        context.request,
        context.options,
        "Missing bearer token",
      )
    }
    if (!isPersonPrincipal(context.auth)) {
      return forbidden(
        context.request,
        context.options,
        `Person admin token required for ${action}`,
      )
    }
    if (!(yield* personIsActiveAdmin(context.auth.personId))) {
      return forbidden(
        context.request,
        context.options,
        `Admin token required for ${action}`,
      )
    }
    return null
  })
}

export function requireActiveAdminOrSelf(
  context: GatewayRouteContext,
  targetUserId: string,
  action: string,
) {
  return Effect.gen(function* () {
    if (!context.auth) {
      return unauthorized(
        context.request,
        context.options,
        "Missing bearer token",
      )
    }
    if (!isPersonPrincipal(context.auth)) {
      return forbidden(
        context.request,
        context.options,
        `Person token required for ${action}`,
      )
    }
    const own = yield* (yield* OuterUsersRepository).loginOfPerson(
      context.auth.personId,
    )
    if (
      own !== null &&
      normalizeOuterUserId(own.id) === normalizeOuterUserId(targetUserId)
    ) {
      return null
    }
    return yield* requireActiveAdmin(context, action)
  })
}
