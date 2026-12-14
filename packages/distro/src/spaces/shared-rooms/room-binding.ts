import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import { Context, Effect } from "effect"
import { hiddenResource } from "#outer/spaces/resource-failure"
import { isCurrentRoomSession } from "#outer/spaces/shared-rooms/room-sessions"
import { getSharedSpaceRoomMember } from "#outer/spaces/shared-rooms/room-stream"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"

export const RoomFolderReader = Context.Reference<GatewayAuthContext | null>(
  "@outer/distro/RoomFolderReader",
  { defaultValue: () => null },
)
export function activeRoomReader(
  actor: ContextIdentityRef,
  spaceId: string,
  owner: string,
) {
  return Effect.gen(function* () {
    const identity = actor.contextIdentityId
    const member = yield* getSharedSpaceRoomMember(
      yield* SqliteGatewayDatabase,
      { spaceId, personId: identity },
    ).pipe(Effect.mapError(hiddenResource))
    const reader = yield* RoomFolderReader
    if (member === undefined && reader === null) return null
    if (
      !member ||
      member.status !== "active" ||
      !reader?.roomSession ||
      !reader.tokenId ||
      reader.authPrincipal !== "room_token" ||
      reader.personId !== identity ||
      reader.roomSession.spaceId !== spaceId ||
      reader.roomSession.ownerPersonId !== owner ||
      member.roomPublicKey !== reader.roomSession.roomPublicKey
    )
      return yield* Effect.fail(hiddenResource())
    const fresh = yield* isCurrentRoomSession(reader).pipe(
      Effect.mapError(hiddenResource),
    )
    if (!fresh) return yield* Effect.fail(hiddenResource())
    return {
      role: reader.roomSession.role,
      key: reader.roomSession.roomPublicKey,
    }
  })
}
