import {
  SpaceCreateInputSchema,
  SpaceProjectionService,
  SpaceUpdateInputSchema,
} from "@outer/gate"
import { SpaceCommandService } from "@outer/gate/contracts/spaces"
import { Effect } from "effect"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  badRequest,
  notFound,
  ok,
  readJsonBody,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  PERSON_ONLY_SETTING,
  personOnlyChange,
  personOnlySettingMessage,
} from "#outer/spaces/person-only-settings"
import { ProductPluginLifecycleService } from "#outer/plugins/product-plugins"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

function lifecyclePrincipalRefusal(input: GatewayRouteInput) {
  return unauthorized(
    input.request,
    input.options,
    "A stable authenticated Space principal is required.",
  )
}

function createSpace(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const spaces = yield* SpaceProjectionService
    const spacesCommands = yield* SpaceCommandService
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return lifecyclePrincipalRefusal(input)
    const body = yield* decodeRequest(SpaceCreateInputSchema)(
      (yield* readJsonBody(request)) ?? {},
    )
    const notOffered = yield* Effect.flatMap(
      ProductPluginLifecycleService,
      (plugins) =>
        Effect.andThen(
          plugins.requireAgentPlugins(body.agentPlugins ?? []),
          plugins.requireSpacePlugins(body.spacePlugins ?? []),
        ),
    ).pipe(
      Effect.match({
        onFailure: (refusal) => refusal.message,
        onSuccess: () => null,
      }),
    )
    if (notOffered !== null) return badRequest(request, options, notOffered)
    const created = yield* spacesCommands.create(operationContext, body)
    if (created.space === null)
      return notFound(request, options, "The created Space is unavailable.")
    const current = yield* (yield* OuterSpacesRepository)
      .getUserSpaceById(operationContext.actingPrincipal, created.space.id)
      .pipe(Effect.orElseSucceed(() => null))
    return ok(
      request,
      options,
      yield* spaces.get(operationContext, current?.slug ?? created.space.slug),
      201,
    )
  })
}

function updateSpace(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const spacesCommands = yield* SpaceCommandService
    const spaceSlug = routeParameter(input, "spaceSlug")
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return lifecyclePrincipalRefusal(input)
    const body = yield* decodeRequest(SpaceUpdateInputSchema)(
      (yield* readJsonBody(request)) ?? {},
    )
    if (
      operationContext.actingAttemptId !== undefined &&
      Object.hasOwn(body, "workingDirectory")
    )
      return refusal(request, options, {
        status: 403,
        code: PERSON_ONLY_SETTING,
        message: personOnlySettingMessage(
          personOnlyChange("choose the folder this Space works in"),
        ),
      })
    const result = yield* spacesCommands.update(
      operationContext,
      spaceSlug,
      body,
    )
    if (!result.space) {
      return notFound(request, options, `Space "${spaceSlug}" was not found.`)
    }
    return ok(request, options, result)
  })
}

export const spaceLifecycleOperations = {
  "users.me.spaces.create": createSpace,
  "users.me.spaces.update": standingSpaceNamed(updateSpace),
} satisfies GatewayOperationHandlers
