import type { ComputerOfflineChoice } from "@outer/gate/contracts/computer-lead"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { runsAsItsOwner } from "@outer/gate/contracts/space-places"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNull } from "drizzle-orm"
import { Effect, Option } from "effect"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"

import { unrestrictedFolder } from "#outer/folders/offline-folder-access"

export const offlineChoices = (owner: ContextIdentityRef) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const spaces = yield* database.db
      .select({
        spaceId: outerUserSpaces.id,
        name: outerUserSpaces.displayName,
      })
      .from(outerUserSpaces)
      .where(
        and(
          eq(outerUserSpaces.ownerPrincipalId, owner.contextIdentityId),
          eq(outerUserSpaces.ownerPrincipalKind, owner.kind),
        ),
      )
      .all()
    const authority = yield* Effect.serviceOption(TaskPlaceAuthority)
    const host = Option.isSome(authority)
      ? yield* authority.value.localComputerId.pipe(
          Effect.orElseSucceed(() => undefined),
        )
      : undefined
    const offered = Option.isSome(authority)
      ? yield* authority.value.declarations.pipe(
          Effect.orElseSucceed(() => undefined),
        )
      : undefined
    const choices: ComputerOfflineChoice[] = []
    for (const space of spaces) {
      const folders = yield* database.db
        .select({
          id: outerSpaceFolders.folderId,
          name: outerSpaceFolders.displayName,
        })
        .from(outerSpaceFolders)
        .where(
          and(
            eq(outerSpaceFolders.spaceId, space.spaceId),
            eq(outerSpaceFolders.status, "active"),
            isNull(outerSpaceFolders.role),
            unrestrictedFolder(database),
          ),
        )
        .all()
      const places: { id: string; name: string }[] = []
      if (host && offered && Option.isSome(authority))
        for (const declaration of offered.values()) {
          if (
            declaration.host.computerId !== host ||
            !declaration.available ||
            declaration.joined ||
            runsAsItsOwner(declaration)
          )
            continue
          const check = yield* authority.value
            .check({
              spaceId: space.spaceId,
              author: owner,
              choice: {
                placeId: declaration.placeId,
                host: { computerId: host },
                source: "chosen",
              },
              isolatedOnly: true,
            })
            .pipe(Effect.orElseSucceed(() => null))
          if (check && check.refusal === null && check.attachment !== null)
            places.push({
              id: declaration.placeId,
              name: declaration.displayName,
            })
        }
      if (folders.length || places.length)
        choices.push({ ...space, folders, places })
    }
    return choices
  }).pipe(Effect.orElseSucceed((): ComputerOfflineChoice[] => []))
