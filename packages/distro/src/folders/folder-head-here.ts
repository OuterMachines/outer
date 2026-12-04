import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { SpaceFolder } from "@outer/gate/contracts/space-folders"
import { Effect } from "effect"
import { SeatHandoff } from "#outer/fleet/seat-handoff"
import type { SeatedObjectAuthorityError } from "#outer/fleet/seated-object-authority"
import {
  admittedInSpace,
  retryOnAdmission,
} from "#outer/journal/records-admitted"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { FolderHeadSeat } from "#outer/folders/folder-head-seat"

export function takeFolderHeadHere(folderId: SpaceFolder["folderId"]) {
  return Effect.gen(function* () {
    const seat = yield* (yield* SpaceFolderRepository).folderHeadSeat(folderId)
    const take = (yield* FolderHeadSeat).take(seat)
    const handoff = yield* SeatHandoff
    const database = yield* SqliteGatewayDatabase
    const heldElsewhere = (cause: SeatedObjectAuthorityError) =>
      cause.code === "seat_unavailable" || cause.code === "recovery_not_safe"
    yield* take.pipe(
      Effect.catchIf(heldElsewhere, () =>
        handoff
          .request({
            family: "folder",
            objectId: seat.folderId,
            spaceId: seat.spaceId,
            ownerPrincipal: seat.ownerPrincipal,
          })
          .pipe(
            Effect.andThen(
              retryOnAdmission({
                database,
                attempt: take,
                while: heldElsewhere,
                wakes: admittedInSpace(seat.spaceId),
                within: "30 seconds",
              }),
            ),
          ),
      ),
    )
  })
}
