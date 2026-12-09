import { decodeRequest } from "#outer/gateway/http/request-decode"
import { RuntimeCommandService, SpaceProjectionService } from "@outer/gate"
import { Effect, Schema } from "effect"
import { ok, unauthorized } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))

const PromptContextInputSchema = Schema.Struct({
  spaceSlug: NonEmptyTrimmedString,
  sessionId: Schema.optional(Schema.Never),
})

function readPromptContext(input: GatewayRouteInput) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    const query = yield* decodeRequest(PromptContextInputSchema)({
      spaceSlug: routeParameter(input, "spaceSlug"),
      ...(url.searchParams.has("sessionId")
        ? { sessionId: url.searchParams.get("sessionId") ?? undefined }
        : {}),
    })
    const [projection, runtimeReady] = yield* Effect.all(
      [
        Effect.flatMap(SpaceProjectionService, (spaces) =>
          spaces.promptContextProjection(operationContext, query.spaceSlug),
        ),
        Effect.flatMap(RuntimeCommandService, (runtime) => runtime.status()),
      ],
      { concurrency: "unbounded" },
    )
    const { space, modelCatalog, capabilities, executionSelectionPolicy } =
      projection
    return ok(request, options, {
      spaceSlug: query.spaceSlug,
      space,
      modelCatalog,
      executionSelectionPolicy,
      capabilities,
      commands: [],
      runtimeReady,
      refreshedAt: new Date().toISOString(),
      errors: {},
    })
  })
}

export const spacePromptContextOperations = {
  "gateway.internal.space.promptContext": standingSpaceNamed(readPromptContext),
} satisfies GatewayOperationHandlers
