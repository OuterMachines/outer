import { SpaceInstructionsUpdateInputSchema } from "@outer/gate/contracts/space-rules"
import { Effect, Schema } from "effect"
import {
  jsonResponse,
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
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"
import {
  changeSpaceInstructions,
  readSpaceInstructions,
  SpaceInstructionsError,
} from "#outer/spaces/space-instructions"

function refused(context: GatewayRouteContext, error: SpaceInstructionsError) {
  if (error.code === "storage_failed")
    return jsonResponse(
      context.request,
      context.options,
      {
        _tag: "SpaceInstructionsError",
        name: "SpaceInstructionsError",
        data: { code: error.code, message: error.message },
      },
      500,
    )
  return refusal(context.request, context.options, {
    status:
      error.code === "space_missing"
        ? 404
        : error.code === "not_authorized"
          ? 403
          : error.code === "base_changed"
            ? 409
            : 400,
    code: error.code,
    message: error.message,
  })
}

function instructionsAnswer(input: GatewayRouteInput) {
  return <A, R>(effect: Effect.Effect<A, SpaceInstructionsError, R>) =>
    effect.pipe(
      Effect.map((instructions) =>
        ok(input.request, input.options, instructions),
      ),
      Effect.catchTag("SpaceInstructionsError", (error) =>
        Effect.succeed(refused(input, error)),
      ),
    )
}

function instructionsPrincipalRefusal(input: GatewayRouteInput) {
  return unauthorized(
    input.request,
    input.options,
    "A stable authenticated Space principal is required.",
  )
}

function readInstructions(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return instructionsPrincipalRefusal(input)
    return yield* instructionsAnswer(input)(
      readSpaceInstructions({
        context: operationContext,
        spaceSlug: routeParameter(input, "spaceSlug"),
      }),
    )
  })
}

function changeInstructions(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return instructionsPrincipalRefusal(input)
    const spaceSlug = routeParameter(input, "spaceSlug")
    return yield* instructionsAnswer(input)(
      Schema.decodeUnknownEffect(SpaceInstructionsUpdateInputSchema)(
        (yield* readJsonBody(input.request)) ?? {},
        { onExcessProperty: "error" },
      ).pipe(
        Effect.mapError(
          (cause) =>
            new SpaceInstructionsError({
              code: "rules_invalid",
              message: "The instructions change is not valid.",
              cause,
            }),
        ),
        Effect.flatMap((change) =>
          changeSpaceInstructions({
            context: operationContext,
            spaceSlug,
            change,
          }),
        ),
      ),
    )
  })
}

export const spaceInstructionsOperations = {
  "spaces.instructions.get": standingSpaceNamed(readInstructions),
  "spaces.instructions.update": standingSpaceNamed(changeInstructions),
} satisfies GatewayOperationHandlers
