import { personRef } from "@outer/gate/contracts/context-identity"
import { readTaskPlace } from "#outer/roots/root-space"
import { TaskInterruptionQuerySchema } from "@outer/gate/contracts/task-interruptions"
import { Effect, Schema } from "effect"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  forbidden,
  ok,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import {
  namedTaskRefusalResponse,
  routeNamedTask,
  viewerReadsCandidate,
} from "#outer/gateway/http/routes/task-short-id"
import { requiredAppRouteAllowed } from "#outer/gateway/http/routes/public-apps/access"
import { readTaskInterruptions } from "#outer/roots/interruption-projection"

const decodeQuery = decodeRequest(
  Schema.Struct({
    limit: TaskInterruptionQuerySchema.fields.limit,
    cursor: Schema.NullOr(
      Schema.fromJsonString(TaskInterruptionQuerySchema.fields.cursor),
    ),
  }),
  { onExcessProperty: "error" },
)

function answerTaskInterruptions(context: GatewayRouteInput, paired: boolean) {
  const { request, options } = context
  return Effect.gen(function* () {
    const personId = context.auth?.personId
    if (!personId)
      return unauthorized(
        request,
        options,
        "root Task interruptions require authentication.",
      )
    if (
      paired &&
      (context.auth?.authPrincipal !== "app_token" ||
        !context.auth.appConnectionId ||
        !requiredAppRouteAllowed(context))
    )
      return forbidden(
        request,
        options,
        "The app cannot read root Task interruptions.",
      )
    const viewer = personRef(personId)
    const query = yield* decodeQuery({
      limit: Number(context.url.searchParams.get("limit") ?? 25),
      cursor: context.url.searchParams.get("cursor"),
    })
    const named = yield* routeNamedTask({
      named: "task",
      text: routeParameter(context, "taskId"),
      spaceIds: Effect.succeed([]),
      readable: (place) =>
        paired && !(context.auth?.appSpaceIds ?? []).includes(place.spaceId)
          ? Effect.succeed(false)
          : viewerReadsCandidate(viewer)(place),
    })
    if (named.kind !== "named")
      return namedTaskRefusalResponse(request, options, named)
    const taskId = named.id
    const rootId = (yield* readTaskPlace(taskId))?.rootId ?? taskId
    return ok(
      request,
      options,
      yield* readTaskInterruptions({
        rootId,
        taskId,
        personId,
        viewer,
        approvedSpaceIds: paired
          ? new Set(context.auth?.appSpaceIds ?? [])
          : null,
        canReadEvidence:
          !paired ||
          (context.auth?.appScopes?.includes("evidence.read") ?? false),
        query,
      }),
    )
  }).pipe(
    Effect.catchTag("TaskInterruptionProjectionError", (error) =>
      Effect.succeed(
        refusal(request, options, {
          status: error.code === "stale_cursor" ? 409 : 503,
          code: error.code,
          message: error.message,
        }),
      ),
    ),
  )
}

export const taskInterruptionOperations = {
  "task.interruptions": (input) => answerTaskInterruptions(input, false),
} satisfies GatewayOperationHandlers
