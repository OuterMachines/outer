import { personRef } from "@outer/gate/contracts/context-identity"
import { SpaceMemberAddInputSchema } from "@outer/gate/contracts/space-permissions"
import { Effect, Option, Schema } from "effect"
import {
  badRequest,
  forbidden,
  jsonResponse,
  notFound,
  ok,
  readJsonBody,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { routeParameter } from "#outer/gateway/http/routes/context"
import { readSpacePermissions } from "#outer/spaces/permissions/space-permissions"
import { addSpaceMember } from "#outer/spaces/space-membership"

function addMember(context: GatewayRouteInput) {
  const { request, options } = context
  return Effect.gen(function* () {
    if (!context.auth)
      return unauthorized(request, options, "Authentication is required.")
    if (
      context.auth.authPrincipal === "computer_token" ||
      context.auth.authPrincipal === "app_token" ||
      context.auth.apiGrant !== undefined
    )
      return forbidden(
        request,
        options,
        "Only the Space's owner, with their own session, shares a Space.",
      )
    const spaceRef = routeParameter(context, "spaceSlug")
    const body = yield* Schema.decodeUnknownEffect(SpaceMemberAddInputSchema)(
      yield* readJsonBody(request),
      { onExcessProperty: "error" },
    ).pipe(Effect.option)
    if (Option.isNone(body))
      return badRequest(
        request,
        options,
        "Name the person to add as member: a context identity.",
      )
    return yield* addSpaceMember({
      owner: personRef(context.auth.personId),
      spaceRef,
      member: body.value.member,
    }).pipe(
      Effect.map((member) => ok(request, options, member)),
      Effect.catchTag("SpaceMemberAddError", (error) =>
        Effect.succeed(
          refusal(request, options, {
            status:
              error.code === "not_found"
                ? 404
                : error.code === "managed_policy"
                  ? 403
                  : 409,
            code: error.code,
            message: error.message,
          }),
        ),
      ),
    )
  })
}

function readPermissions(context: GatewayRouteInput) {
  const { request, options } = context
  return Effect.gen(function* () {
    if (!context.auth)
      return unauthorized(request, options, "Authentication is required.")
    if (context.auth.authPrincipal === "computer_token")
      return unauthorized(
        request,
        options,
        "A Space's permissions are read with a person's own authority.",
      )
    if (
      context.auth.authPrincipal === "app_token" &&
      context.auth.apiGrant === undefined
    )
      return forbidden(
        request,
        options,
        "A Space's permissions are read with a person's own session or a Task's Attempt API, never an app token.",
      )
    const viewer = personRef(context.auth.personId)
    return yield* readSpacePermissions({
      viewer,
      spaceRef: routeParameter(context, "spaceSlug"),
    }).pipe(
      Effect.map((permissions) => ok(request, options, permissions)),
      Effect.catchTag("SpacePermissionsReadError", (error) =>
        Effect.succeed(
          error.code === "not_found"
            ? notFound(request, options, error.message)
            : error.code === "ambiguous"
              ? refusal(request, options, {
                  status: 409,
                  code: error.code,
                  message: error.message,
                })
              : jsonResponse(
                  request,
                  options,
                  {
                    _tag: "SpacePermissionsReadError",
                    name: "SpacePermissionsReadError",
                    data: { code: error.code, message: error.message },
                  },
                  500,
                ),
        ),
      ),
    )
  })
}

export const spacePermissionsOperations = {
  "users.me.spaces.permissions.get": readPermissions,
  "users.me.spaces.members.add": addMember,
} satisfies GatewayOperationHandlers
