import { leadOwnerId } from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import {
  headObjectHere,
  readFolderHead,
} from "#outer/folders/folder-head-objects"
import { LeadConnections } from "#outer/lead/lead-connections"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { readSpaceIdentity } from "#outer/spaces/space-identity"

export const spaceStillArriving = (spaceId: string) =>
  Effect.gen(function* () {
    const connections = yield* Effect.serviceOption(LeadConnections)
    if (Option.isNone(connections)) return false
    const database = yield* SqliteGatewayDatabase
    const space = yield* readSpaceIdentity(database, spaceId)
    if (space === undefined) return false
    const owner = spaceOwnerPrincipalOf(space)
    const view = yield* connections.value.view(owner)
    if (view.state === "leading") return false
    if (view.state !== "following" || !view.caughtUp) return true
    const folder = yield* database.db
      .select({ folderId: outerSpaceFolders.folderId })
      .from(outerSpaceFolders)
      .where(
        and(
          eq(outerSpaceFolders.spaceId, spaceId),
          eq(outerSpaceFolders.role, "space_folder"),
        ),
      )
      .get()
    if (folder === undefined) return false
    const object = yield* headObjectHere(database, {
      owner: leadOwnerId(owner),
      folderId: folder.folderId,
    })
    if (Option.isNone(object) || object.value.queuedHere) return false
    if (object.value.state.kind === "entry_missing") return true
    if (object.value.state.kind !== "version") return false
    return (
      object.value.state.versionId !==
      (yield* readFolderHead(database, folder.folderId))
    )
  }).pipe(Effect.orElseSucceed(() => false))
