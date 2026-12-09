import { SpaceEvidenceSearchStatusSchema } from "@outer/gate"
import { Effect, Schema } from "effect"
import {
  type SearchIndexStatus,
  TaskSearchService,
} from "#outer/search/task-search"
import { notFound, ok, unauthorized } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

const decodeStatus = Schema.decodeUnknownEffect(
  SpaceEvidenceSearchStatusSchema,
  { onExcessProperty: "error" },
)

function statusProjection(status: SearchIndexStatus, spaceSlug: string) {
  return decodeStatus({
    personId: status.personId,
    spaceSlug,
    providerId: status.providerId,
    readiness: status.readiness,
    documentCount: status.documentCount,
    failure:
      status.readiness === "unavailable" && status.reason
        ? {
            code: "evidence_search_unavailable",
            message: status.reason,
            retryable: true,
          }
        : null,
  })
}

function evidenceSearchSpace(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return {
        refused: unauthorized(
          request,
          options,
          "A stable authenticated Space principal is required.",
        ),
      } as const
    }
    const spaceSlug = routeParameter(input, "spaceSlug")
    const space = yield* (yield* OuterSpacesRepository).getUserSpace(
      operationContext.actingPrincipal,
      spaceSlug,
    )
    if (!space) {
      return {
        refused: notFound(
          request,
          options,
          "This Space is no longer available.",
        ),
      } as const
    }
    return {
      operationContext,
      spaceSlug,
      owner: {
        personId: operationContext.actingPrincipal.contextIdentityId,
        spaceId: space.id,
      },
    } as const
  })
}

function readEvidenceSearchStatus(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const resolved = yield* evidenceSearchSpace(input)
    if ("refused" in resolved) return resolved.refused
    const search = yield* TaskSearchService
    return ok(
      input.request,
      input.options,
      yield* statusProjection(
        yield* search.status(resolved.owner),
        resolved.spaceSlug,
      ),
    )
  })
}

export const spaceEvidenceSearchOperations = {
  "spaces.evidenceSearch.status": standingSpaceNamed(readEvidenceSearchStatus),
} satisfies GatewayOperationHandlers
