import { spaceSlugOrMain } from "#outer/spaces/designations"
import {
  SPACE_ACTIVITY_DEFAULT_PAGE_SIZE,
  SpaceActivityQuerySchema,
  SpaceActivityService,
} from "@outer/gate"
import { Effect, Schema } from "effect"
import { SpaceActivityError } from "#outer/spaces/services/space-activity-service"
import {
  badRequest,
  forbidden,
  ok,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

const decodeQuery = Schema.decodeUnknownEffect(SpaceActivityQuerySchema)

function groupsParameter(raw: string | null): ReadonlyArray<string> {
  if (!raw) return []
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

function limitParameter(raw: string | null): number {
  if (!raw) return SPACE_ACTIVITY_DEFAULT_PAGE_SIZE
  const trimmed = raw.trim()
  if (!/^[1-9]\d*$/.test(trimmed)) return Number.NaN
  return Number(trimmed)
}

function readSpaceActivity(context: GatewayRouteInput) {
  const { options, request, url } = context
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(context)
    if (!operationContext) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    const cursorAt = url.searchParams.get("cursorOccurredAt")?.trim()
    const cursorId = url.searchParams.get("cursorEvidenceId")?.trim()
    if ((cursorAt && !cursorId) || (cursorId && !cursorAt)) {
      return badRequest(
        request,
        options,
        "An activity cursor requires both cursorOccurredAt and cursorEvidenceId.",
      )
    }
    const decoded = yield* decodeQuery({
      spaceSlug: yield* spaceSlugOrMain(
        operationContext.actingPrincipal.contextIdentityId,
        url.searchParams.get("spaceSlug"),
      ),
      groups: groupsParameter(url.searchParams.get("groups")),
      window: {
        since: url.searchParams.get("since")?.trim() || null,
        until: url.searchParams.get("until")?.trim() || null,
      },
      limit: limitParameter(url.searchParams.get("limit")),
      cursor:
        cursorAt && cursorId
          ? { occurredAt: cursorAt, evidenceId: cursorId }
          : null,
    }).pipe(Effect.mapError(() => "invalid_activity_query" as const))
    const activity = yield* SpaceActivityService
    return ok(
      request,
      options,
      yield* activity.stream(operationContext, decoded),
    )
  }).pipe(
    Effect.catch((error) =>
      error === "invalid_activity_query"
        ? Effect.succeed(
            badRequest(
              request,
              options,
              "The activity query names an unknown kind group, an inverted window, or an out-of-range page size.",
            ),
          )
        : error instanceof SpaceActivityError
          ? Effect.succeed(forbidden(request, options, error.message))
          : Effect.fail(error),
    ),
  )
}

export const spaceActivityOperations = {
  "gateway.internal.space.activity": readSpaceActivity,
} satisfies GatewayOperationHandlers
