import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  RetentionDeleteSpaceInputSchema,
  RetentionDeletionPreviewInputSchema,
  type SpaceOperationContext,
  SpaceRetentionService,
  type SpaceRetentionServiceApi,
} from "@outer/gate"
import { Effect } from "effect"
import { ok, readJsonBody, unauthorized } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

function retentionRoute(
  respond: (
    input: GatewayRouteInput,
    operationContext: SpaceOperationContext,
    spaceSlug: string,
    retention: SpaceRetentionServiceApi,
  ) => GatewayRouteResult,
) {
  return (input: GatewayRouteInput) =>
    Effect.gen(function* () {
      const operationContext = yield* authenticatedSpaceOperationContext(input)
      if (!operationContext) {
        return unauthorized(
          input.request,
          input.options,
          "A stable authenticated Space principal is required.",
        )
      }
      const spaceSlug = routeParameter(input, "spaceSlug")
      const retention = yield* SpaceRetentionService
      return yield* respond(input, operationContext, spaceSlug, retention)
    })
}

const readRetention = retentionRoute(
  (input, operationContext, spaceSlug, retention) =>
    Effect.gen(function* () {
      return ok(
        input.request,
        input.options,
        yield* retention.status(operationContext, spaceSlug),
      )
    }),
)

const previewSpaceDeletion = retentionRoute(
  (input, operationContext, spaceSlug, retention) =>
    Effect.gen(function* () {
      const preview = yield* decodeRequest(
        RetentionDeletionPreviewInputSchema,
        { onExcessProperty: "error" },
      )((yield* readJsonBody(input.request)) ?? {})
      return ok(
        input.request,
        input.options,
        yield* retention.previewDeletion(operationContext, spaceSlug, preview),
      )
    }),
)

const deleteSpace = retentionRoute(
  (input, operationContext, spaceSlug, retention) =>
    Effect.gen(function* () {
      const deletion = yield* decodeRequest(RetentionDeleteSpaceInputSchema, {
        onExcessProperty: "error",
      })((yield* readJsonBody(input.request)) ?? {})
      return ok(
        input.request,
        input.options,
        yield* retention.deleteSpace(operationContext, spaceSlug, deletion),
      )
    }),
)

export const spaceRetentionOperations = {
  "spaces.retention.status": standingSpaceNamed(readRetention),
  "spaces.retention.deletionPreview": standingSpaceNamed(previewSpaceDeletion),
  "spaces.retention.deleteSpace": standingSpaceNamed(deleteSpace),
} satisfies GatewayOperationHandlers
