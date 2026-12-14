import {
  personRef,
  type ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import {
  RoomFolderContentSchema,
  boundFolderBytes,
  RoomResourcesSchema,
  type BoundFolderReadSchema,
  type SpaceResourceView,
} from "@outer/gate/contracts/space-resources"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { resourceView } from "#outer/spaces/resource-authority"
import { hiddenResource, resourceFailure } from "#outer/spaces/resource-failure"
import { readBoundFile } from "#outer/spaces/resource-read"
import { resourceRevision } from "#outer/spaces/resource-seat"
import {
  callRemoteRoom,
  findJoinedRemoteSpaceRow,
  unwrapDataEnvelope,
} from "#outer/spaces/shared-rooms/guest-room-proxy"
import { RoomFolderReader } from "#outer/spaces/shared-rooms/room-binding"

type Joined = NonNullable<
  Effect.Success<ReturnType<typeof findJoinedRemoteSpaceRow>>
>
type Read = typeof BoundFolderReadSchema.Type
const exact = { onExcessProperty: "error" } as const
const unavailable = () =>
  resourceFailure(
    "unavailable",
    "The owner’s computer cannot confirm these Folder permissions.",
  )
const memberOnly = (
  view: SpaceResourceView,
  scope: { readonly spaceId: string; readonly ownerPersonId: string },
) =>
  view.spaceId === scope.spaceId &&
  view.mayManage === false &&
  view.bindings.every(
    ({ actions, ceiling, descriptor, mode, shareWithMembers, stamp }) => {
      const ref = stamp.resource
      return (
        stamp.spaceId === scope.spaceId &&
        ref.kind === "folder" &&
        ref.owner.kind === "context_identity" &&
        ref.owner.contextIdentityId === scope.ownerPersonId &&
        shareWithMembers === true &&
        mode === "versioned" &&
        ceiling === "read_only" &&
        descriptor.locations.length === 0 &&
        canonicalJson(descriptor.ref) === canonicalJson(ref) &&
        actions.includes("read") &&
        actions.every((a) => a === "list" || a === "read") &&
        canonicalJson(descriptor.permittedActions) === canonicalJson(actions) &&
        canonicalJson(descriptor.capabilities) === canonicalJson(actions)
      )
    },
  )

export function roomResources(auth: GatewayAuthContext) {
  return Effect.gen(function* () {
    const room = auth.roomSession
    if (!room || auth.personId === room.ownerPersonId)
      return yield* Effect.fail(hiddenResource())
    const view = yield* resourceView(
      personRef(auth.personId),
      room.spaceId,
    ).pipe(Effect.provideService(RoomFolderReader, auth))
    if (!memberOnly(view, room)) return yield* Effect.fail(hiddenResource())
    return { protocol: 1, view } satisfies typeof RoomResourcesSchema.Type
  })
}

export function roomFolderContent(auth: GatewayAuthContext, request: Read) {
  return Effect.gen(function* () {
    const room = auth.roomSession
    if (
      !room ||
      auth.personId === room.ownerPersonId ||
      room.spaceId !== request.binding.spaceId
    )
      return yield* Effect.fail(hiddenResource())
    const content = yield* readBoundFile(
      personRef(auth.personId),
      request,
    ).pipe(Effect.provideService(RoomFolderReader, auth))
    if (content.file.revision.mode !== "versioned")
      return yield* Effect.fail(hiddenResource())
    return {
      protocol: 1,
      content,
      digest: resourceRevision({ request, content }),
    } satisfies typeof RoomFolderContentSchema.Type
  })
}

const findRoom = (actor: ContextIdentityRef, id: string) =>
  findJoinedRemoteSpaceRow(actor.contextIdentityId, id).pipe(
    Effect.mapError(unavailable),
  )

function fetchRoom(row: Joined, request?: Read) {
  return Effect.gen(function* () {
    if (row.status === "revoked") return yield* Effect.fail(hiddenResource())
    const reply = yield* callRemoteRoom({
      personId: row.personId,
      spaceRef: row.spaceId,
      ...(request
        ? {
            method: "POST",
            path: "/resources/read",
            body: { protocol: 1, request },
          }
        : { method: "GET", path: "/resources" }),
      maxResponseBytes: request ? 6 * 1024 * 1024 : 2 * 1024 * 1024,
    }).pipe(
      Effect.mapError((cause) =>
        cause._tag === "GuestRoomProxyError" && cause.status < 500
          ? hiddenResource()
          : unavailable(),
      ),
    )
    if (reply.status !== 200)
      return yield* Effect.fail(
        reply.status >= 500 ? unavailable() : hiddenResource(),
      )
    const current = yield* findJoinedRemoteSpaceRow(
      row.personId,
      row.spaceId,
    ).pipe(Effect.mapError(unavailable))
    if (
      !current ||
      current.status === "revoked" ||
      current.ownerPersonId !== row.ownerPersonId ||
      current.roomPublicKey !== row.roomPublicKey ||
      current.joinedAt !== row.joinedAt ||
      current.spaceId !== row.spaceId ||
      reply.row.spaceId !== row.spaceId
    )
      return yield* Effect.fail(hiddenResource())
    return unwrapDataEnvelope(reply.body)
  })
}

function guestView(row: Joined) {
  return Effect.gen(function* () {
    const { view } = yield* Schema.decodeUnknownEffect(
      RoomResourcesSchema,
      exact,
    )(yield* fetchRoom(row)).pipe(Effect.mapError(unavailable))
    if (!memberOnly(view, row)) return yield* Effect.fail(hiddenResource())
    return view
  })
}

export function personalResources(actor: ContextIdentityRef, id: string) {
  return Effect.gen(function* () {
    const row = yield* findRoom(actor, id)
    if (!row) return yield* resourceView(actor, id)
    if (id !== row.spaceId && id !== row.localSlug)
      return yield* Effect.fail(hiddenResource())
    return yield* guestView(row)
  })
}

export function personalFolderContent(
  actor: ContextIdentityRef,
  request: Read,
) {
  return Effect.gen(function* () {
    const row = yield* findRoom(actor, request.binding.spaceId)
    if (!row) return yield* readBoundFile(actor, request)
    if (row.spaceId !== request.binding.spaceId)
      return yield* Effect.fail(hiddenResource())
    const { content, digest } = yield* Schema.decodeUnknownEffect(
      RoomFolderContentSchema,
      exact,
    )(yield* fetchRoom(row, request)).pipe(Effect.mapError(unavailable))
    if (
      content.file.revision.mode !== "versioned" ||
      !boundFolderBytes(request, content) ||
      digest !== resourceRevision({ request, content })
    )
      return yield* Effect.fail(unavailable())
    const view = yield* guestView(row)
    if (
      !view.bindings.some(
        (b) =>
          b.alias === request.alias &&
          canonicalJson(b.stamp) === canonicalJson(request.binding),
      )
    )
      return yield* Effect.fail(hiddenResource())
    return content
  })
}
