import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  AppConnectionService,
  UserCreateInputSchema,
  UsersAuthService,
} from "@outer/gate"
import { Effect } from "effect"
import { stopWorkOfPerson } from "#outer/task/commands/stop-person-work"
import { notFound, ok, readJsonBody } from "#outer/gateway/http/responses"
import {
  createUserAccount,
  deleteUserAccount,
  setUserAccountStatus,
} from "#outer/users/services/users-auth-service"
import { requireActiveAdmin } from "#outer/gateway/http/routes/authorization"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"

function listUsers(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const users = yield* UsersAuthService
    const denied = yield* requireActiveAdmin(input, "users.list")
    if (denied) return denied
    return ok(input.request, input.options, yield* users.listUsers())
  })
}

function createUser(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const denied = yield* requireActiveAdmin(input, "users.create")
    if (denied) return denied
    const body = yield* decodeRequest(UserCreateInputSchema)(
      yield* readJsonBody(input.request),
    )
    return ok(input.request, input.options, yield* createUserAccount(body), 201)
  })
}

function currentUser(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const users = yield* UsersAuthService
    return ok(input.request, input.options, yield* users.getCurrentUser())
  })
}

function setUserStatus(action: "pause" | "resume") {
  return (input: GatewayRouteInput) =>
    Effect.gen(function* () {
      const denied = yield* requireActiveAdmin(input, "users.status")
      if (denied) return denied
      const userId = routeParameter(input, "userId")
      const result = yield* setUserAccountStatus(
        userId,
        action === "pause" ? "paused" : "active",
      )
      if (result.user === null) return notFound(input.request, input.options)
      if (action === "pause") {
        const personId = result.user.contextIdentity.contextIdentityId
        yield* (yield* AppConnectionService).revokeConnectionsOfPerson(personId)
        yield* stopWorkOfPerson(personId)
      }
      return ok(input.request, input.options, result)
    })
}

function deleteUser(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const denied = yield* requireActiveAdmin(input, "users.delete")
    if (denied) return denied
    const userId = routeParameter(input, "userId")
    return ok(input.request, input.options, yield* deleteUserAccount(userId))
  })
}

export const userIdentityOperations = {
  "users.list": listUsers,
  "users.create": createUser,
  "users.me.get": currentUser,
  "users.pause": setUserStatus("pause"),
  "users.resume": setUserStatus("resume"),
  "users.delete": deleteUser,
} satisfies GatewayOperationHandlers
