import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { SpaceFolderVersionRef } from "@outer/gate/contracts/space-folders"
import { Effect, Option, PubSub, Schema } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"

export const SEALED_VERSION_PREFIX = "space_folder_version:sealed:"

export const isSealedVersion = (versionId: string) =>
  versionId.startsWith(SEALED_VERSION_PREFIX)

const HeldBasesSchema = Schema.Struct({
  heldBases: Schema.Array(
    Schema.Struct({ path: Schema.String, versionId: Schema.String }),
  ),
})
const decodeHeldBases = Schema.decodeUnknownOption(HeldBasesSchema)

export const heldBasesOf = (
  version: Pick<SpaceFolderVersionRef, "providerAttestation">,
) =>
  Option.match(decodeHeldBases(version.providerAttestation.details), {
    onNone: (): ReadonlyArray<{
      readonly path: string
      readonly versionId: string
    }> => [],
    onSome: (held) => held.heldBases,
  })

export type TaskVersionChange = {
  readonly taskId: string
  readonly folderId: string
  readonly versionId: string
  readonly createdAt: string
  readonly admittedByComputerId: string | null
}

const taskVersionHubs = new WeakMap<object, PubSub.PubSub<TaskVersionChange>>()

export function openTaskVersionHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = taskVersionHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.sliding<TaskVersionChange>(1024)
    const raced = taskVersionHubs.get(database.db)
    if (raced !== undefined) return raced
    taskVersionHubs.set(database.db, hub)
    return hub
  })
}

export function announceTaskVersion(
  database: SqliteGatewayDatabaseService,
  change: TaskVersionChange,
) {
  const hub = taskVersionHubs.get(database.db)
  if (hub === undefined || !isSealedVersion(change.versionId))
    return Effect.void
  return afterSqliteTransactionCommit(
    PubSub.publish(hub, change).pipe(Effect.asVoid),
    database,
    `task-version:${change.versionId}`,
  )
}
