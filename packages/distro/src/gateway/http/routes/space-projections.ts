import type { SpaceSummary } from "@outer/gate/contracts/spaces"
import type { SpaceOperationContext } from "@outer/gate"
import {
  decodeSpaceMountRef,
  decodeSpaceRef,
} from "@outer/gate/contracts/space-refs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { outerSharedSpaceRoomMembers } from "#outer/database/shared-space-schema"
import { spaceSlugOrMain } from "#outer/spaces/designations"
import {
  findJoinedRemoteSpaceRow,
  joinedRemoteSpaceSummariesForPerson,
  listJoinedSharedSpaces,
} from "#outer/spaces/shared-rooms/guest-room-proxy"
import { ensureRemoteRoomConnection } from "#outer/spaces/shared-rooms/guest-room-socket"
import { ownerDisplayNameOf } from "#outer/spaces/shared-rooms/room-addresses"
import {
  pluginSpaceUsage,
  spaceHealth,
  spaceLastMessage,
} from "#outer/spaces/services/space-projection-lazy-operations"
import { projectAuthenticatedPersonalTree } from "#outer/spaces/services/space-projection-runtime"
import {
  SpaceModelCatalogInputSchema,
  SpaceProjectionService,
} from "@outer/gate"
import { Effect } from "effect"
import type { HttpServerResponse } from "effect/http"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { ok, unauthorized } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

export function spacesWithSharing(
  personId: string,
  spaces: ReadonlyArray<SpaceSummary>,
) {
  return Effect.gen(function* () {
    const remoteSummaries = yield* joinedRemoteSpaceSummariesForPerson(
      personId,
    ).pipe(Effect.orElseSucceed(() => []))
    for (const remote of remoteSummaries) {
      yield* ensureRemoteRoomConnection({
        personId,
        spaceId: remote.id,
      }).pipe(Effect.ignore)
    }
    const database = yield* SqliteGatewayDatabase
    const sharedOwnedSpaceIds = new Set(
      (yield* database.db
        .select({ spaceId: outerSharedSpaceRoomMembers.spaceId })
        .from(outerSharedSpaceRoomMembers)
        .where(eq(outerSharedSpaceRoomMembers.status, "active"))
        .all()
        .pipe(Effect.orElseSucceed(() => []))).map((row) => row.spaceId),
    )
    const ownerName =
      sharedOwnedSpaceIds.size > 0 ? yield* ownerDisplayNameOf(personId) : null
    const localSpaces = spaces.map((space) =>
      sharedOwnedSpaceIds.has(space.id) &&
      space.ownerPrincipal.kind === "context_identity" &&
      space.ownerPrincipal.contextIdentityId === personId
        ? {
            ...space,
            sharedRoom: {
              remote: false,
              ownerPersonId: personId,
              ownerName,
              role: "owner" as const,
              status: "connected" as const,
            },
          }
        : space,
    )
    const existingIds = new Set(localSpaces.map((space) => space.id))
    return [
      ...localSpaces,
      ...remoteSummaries.filter((remote) => !existingIds.has(remote.id)),
    ]
  })
}

function spaceProjection<E, R>(
  input: GatewayRouteInput,
  project: (
    operationContext: SpaceOperationContext,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return unauthorized(
        input.request,
        input.options,
        "A stable authenticated Space principal is required.",
      )
    }
    return yield* project(operationContext)
  })
}

export const spaceProjectionsOperations = {
  "spaces.personalTree.get": (input) =>
    spaceProjection(input, (operationContext) =>
      Effect.gen(function* () {
        const tree = yield* projectAuthenticatedPersonalTree(operationContext)
        const personId = operationContext.actingPrincipal.contextIdentityId
        const joined = yield* listJoinedSharedSpaces(personId).pipe(
          Effect.orElseSucceed(() => []),
        )
        if (joined.length === 0) return ok(input.request, input.options, tree)
        const existingSpaceIds = new Set<string>()
        const collect = (node: typeof tree.root) => {
          existingSpaceIds.add(node.spaceRef.spaceId)
          for (const child of node.children) collect(child)
        }
        collect(tree.root)
        const nextPositionStart =
          tree.root.children.reduce(
            (max, child) => Math.max(max, child.position),
            -1,
          ) + 1
        const remoteNodes = joined
          .filter((space) => !existingSpaceIds.has(space.spaceId))
          .map((space, index) => ({
            mountRef: decodeSpaceMountRef({
              kind: "space_mount",
              treeOwner: tree.rootRef.treeOwner,
              mountId: `remote-space:${space.spaceId}`,
              revision: 1,
            }),
            spaceRef: decodeSpaceRef({ spaceId: space.spaceId }),
            position: nextPositionStart + index,
            presentation: {
              label: space.name,
              icon: null,
              color: null,
              collapsed: false,
            },
            children: [],
          }))
        return ok(input.request, input.options, {
          ...tree,
          root: {
            ...tree.root,
            children: [...tree.root.children, ...remoteNodes],
          },
        })
      }),
    ),
  "spaces.list": (input) =>
    spaceProjection(input, (operationContext) =>
      Effect.gen(function* () {
        const spaces = yield* SpaceProjectionService
        const listed = yield* spaces.list(operationContext)
        const personId = operationContext.actingPrincipal.contextIdentityId
        const merged = yield* spacesWithSharing(personId, listed.spaces)
        return ok(input.request, input.options, {
          ...listed,
          spaces: merged,
        })
      }),
    ),
  "spaces.pluginUsage": (input) =>
    spaceProjection(input, (operationContext) =>
      pluginSpaceUsage(operationContext).pipe(
        Effect.map((usage) => ok(input.request, input.options, usage)),
      ),
    ),
  "spaces.lastMessage": (input) =>
    spaceProjection(input, (operationContext) =>
      Effect.gen(function* () {
        const requestedSlug =
          input.url.searchParams.get("spaceSlug") ?? undefined
        if (requestedSlug) {
          const remote = yield* findJoinedRemoteSpaceRow(
            operationContext.actingPrincipal.contextIdentityId,
            requestedSlug,
          ).pipe(Effect.orElseSucceed(() => null))
          if (remote !== null) {
            return ok(input.request, input.options, {
              spaces: [{ spaceSlug: remote.localSlug, lastMessageAt: null }],
            })
          }
        }
        return ok(
          input.request,
          input.options,
          yield* spaceLastMessage(operationContext, requestedSlug),
        )
      }),
    ),
  "spaces.health": (input) =>
    spaceProjection(input, (operationContext) =>
      spaceHealth(operationContext).pipe(
        Effect.map((health) => ok(input.request, input.options, health)),
      ),
    ),
  "spaces.model": (input) =>
    spaceProjection(input, (operationContext) =>
      Effect.gen(function* () {
        const spaces = yield* SpaceProjectionService
        return ok(
          input.request,
          input.options,
          yield* spaces.modelCatalog(
            operationContext,
            yield* decodeRequest(SpaceModelCatalogInputSchema)({
              spaceSlug: yield* spaceSlugOrMain(
                operationContext.actingPrincipal.contextIdentityId,
                input.url.searchParams.get("spaceSlug"),
              ),
            }),
          ),
        )
      }),
    ),
} satisfies GatewayOperationHandlers
