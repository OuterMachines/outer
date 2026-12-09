import { SpacePlaceRunningSchema } from "@outer/gate/contracts/computer-setup"
import { spacePlaceRunning } from "#outer/execution-host/place-running"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { SpaceExecutionSetupResponseSchema } from "@outer/gate/contracts/space-messages"
import { spaceExecutionModelScope } from "#outer/gateway/http/routes/space-execution-model-scope"
import { VmSetupStatusSchema } from "@outer/gate/contracts/vm-setup"
import { Effect, Option, Schema } from "effect"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { vmSetupStatusElsewhere } from "#outer/vm-setup/attached-places"
import { projectVmSetupStatus, VmSetupService } from "#outer/vm-setup/service"
import {
  executeSpaceExecutionSettings,
  readSpaceExecutionSettings,
  SpaceMessageActionError,
  submitSpacePlaceAdministratorPassword,
} from "#outer/spaces/message-actions"
import {
  arrivedEncryptedOrOnMain,
  requestUrl,
} from "#outer/gateway/http/fields"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"
import {
  badRequest,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"

function vmSetupStatus(context: GatewayRouteInput) {
  return Effect.gen(function* () {
    const actor = yield* authenticatedSpaceOperationContext(context)
    if (!actor)
      return unauthorized(
        context.request,
        context.options,
        "Authentication is required.",
      )
    const spaceSlug = routeParameter(context, "spaceSlug")
    const spaces = yield* OuterSpacesRepository
    const space = yield* spaces.getUserSpace(actor.actingPrincipal, spaceSlug)
    if (!space)
      return notFound(
        context.request,
        context.options,
        "This Space is no longer available.",
      )
    const placeId = requestUrl(context.request).searchParams.get("placeId")
    if (placeId === null || placeId === "")
      return badRequest(
        context.request,
        context.options,
        "Name the VM place whose setup status to read.",
      )
    const key = { spaceId: space.id, placeId }
    const elsewhere = yield* vmSetupStatusElsewhere({
      ...key,
      computer:
        requestUrl(context.request).searchParams.get("computer") ?? undefined,
    })
    if (Option.isSome(elsewhere))
      return ok(context.request, context.options, elsewhere.value)
    const service = yield* Effect.serviceOption(VmSetupService)
    if (Option.isNone(service))
      return ok(
        context.request,
        context.options,
        projectVmSetupStatus({ key, record: null }),
      )
    return yield* service.value.status(key).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(VmSetupStatusSchema)),
      Effect.map((status) => ok(context.request, context.options, status)),
      Effect.catchTag("VmSetupUnavailableError", (error) =>
        Effect.succeed(
          badRequest(context.request, context.options, error.message),
        ),
      ),
    )
  })
}

function placeRunning(context: GatewayRouteInput) {
  return Effect.gen(function* () {
    const actor = yield* authenticatedSpaceOperationContext(context)
    if (!actor)
      return unauthorized(
        context.request,
        context.options,
        "Authentication is required.",
      )
    const spaces = yield* OuterSpacesRepository
    const space = yield* spaces.getUserSpace(
      actor.actingPrincipal,
      routeParameter(context, "spaceSlug"),
    )
    if (!space)
      return notFound(
        context.request,
        context.options,
        "This Space is no longer available.",
      )
    const search = requestUrl(context.request).searchParams
    const placeId = search.get("placeId")
    if (placeId === null || placeId === "")
      return badRequest(
        context.request,
        context.options,
        "Name the place whose running instances to read.",
      )
    const attachments = yield* SpacePlaceAttachments
    const computers = yield* attachments.computers
    const here = yield* attachments.localComputerId
    const computerId = search.get("computer") ?? here
    const computer = computers.find(
      (candidate) => candidate.computerId === computerId,
    )
    if (computer === undefined)
      return badRequest(
        context.request,
        context.options,
        "That computer is not one of yours.",
      )
    return ok(
      context.request,
      context.options,
      yield* Schema.encodeEffect(SpacePlaceRunningSchema)(
        yield* spacePlaceRunning({
          personId: actor.actingPrincipal.contextIdentityId,
          spaceId: space.id,
          placeId,
          computer: { computerId: computer.computerId, name: computer.name },
        }),
      ),
    )
  })
}

function placeAdministrator(context: GatewayRouteInput) {
  return Effect.gen(function* () {
    const actor = yield* authenticatedSpaceOperationContext(context)
    if (!actor)
      return unauthorized(
        context.request,
        context.options,
        "Authentication is required.",
      )
    if (!arrivedEncryptedOrOnMain(context.request))
      return badRequest(
        context.request,
        context.options,
        "An administrator password is only accepted over an encrypted connection or on this computer.",
      )
    const scope = spaceExecutionModelScope(context.request)
    if (scope === undefined)
      return badRequest(
        context.request,
        context.options,
        "models takes only all.",
      )
    return yield* submitSpacePlaceAdministratorPassword(
      actor,
      routeParameter(context, "spaceSlug"),
      yield* readJsonBody(context.request),
      scope,
    ).pipe(
      Effect.flatMap(Schema.encodeEffect(SpaceExecutionSetupResponseSchema)),
      Effect.map((result) => ok(context.request, context.options, result)),
      Effect.catch((error) =>
        error instanceof SpaceMessageActionError
          ? Effect.succeed(
              badRequest(context.request, context.options, error.message),
            )
          : Effect.fail(error),
      ),
    )
  })
}

function executionSettings(method: "GET" | "POST") {
  return (context: GatewayRouteInput) =>
    Effect.gen(function* () {
      const actor = yield* authenticatedSpaceOperationContext(context)
      if (!actor)
        return unauthorized(
          context.request,
          context.options,
          "Authentication is required.",
        )
      const spaceSlug = routeParameter(context, "spaceSlug")
      const scope = spaceExecutionModelScope(context.request)
      if (scope === undefined)
        return badRequest(
          context.request,
          context.options,
          "models takes only all.",
        )
      const settings =
        method === "GET"
          ? readSpaceExecutionSettings(actor, spaceSlug, scope)
          : executeSpaceExecutionSettings(
              actor,
              spaceSlug,
              yield* readJsonBody(context.request),
              {
                underAttemptGrant: context.auth?.apiGrant !== undefined,
                scope,
              },
            )
      return yield* settings.pipe(
        Effect.flatMap(Schema.encodeEffect(SpaceExecutionSetupResponseSchema)),
        Effect.map((result) => ok(context.request, context.options, result)),
        Effect.catch((error) =>
          error instanceof SpaceMessageActionError
            ? Effect.succeed(
                badRequest(context.request, context.options, error.message),
              )
            : Effect.fail(error),
        ),
      )
    })
}

export const spaceMessageOperations = {
  "users.me.spaces.vmSetup.status": standingSpaceNamed(vmSetupStatus),
  "users.me.spaces.placeRunning": standingSpaceNamed(placeRunning),
  "users.me.spaces.executionSettings.administrator":
    standingSpaceNamed(placeAdministrator),
  "users.me.spaces.executionSettings.get": standingSpaceNamed(
    executionSettings("GET"),
  ),
  "users.me.spaces.executionSettings.configure": standingSpaceNamed(
    executionSettings("POST"),
  ),
} satisfies GatewayOperationHandlers
