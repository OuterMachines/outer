import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, PubSub } from "effect"

type ClashedFolderChange = {
  readonly taskId: string
  readonly folderId: string
  readonly versionId: string
  readonly computer: string
  readonly paths: ReadonlyArray<string>
}

type RefusedFolderMerge = {
  readonly taskId: string
  readonly offerAgain?: "at_once"
}

const refusedMergeHubs = new WeakMap<
  object,
  PubSub.PubSub<RefusedFolderMerge>
>()

export function openRefusedFolderMergeHub(
  database: SqliteGatewayDatabaseService,
) {
  return Effect.gen(function* () {
    const existing = refusedMergeHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<RefusedFolderMerge>()
    const raced = refusedMergeHubs.get(database.db)
    if (raced !== undefined) return raced
    refusedMergeHubs.set(database.db, hub)
    return hub
  })
}

export function announceRefusedFolderMerge(
  database: SqliteGatewayDatabaseService,
  refused: RefusedFolderMerge,
) {
  const hub = refusedMergeHubs.get(database.db)
  return hub === undefined
    ? Effect.void
    : PubSub.publish(hub, refused).pipe(Effect.asVoid)
}

const clashedChangeHubs = new WeakMap<
  object,
  PubSub.PubSub<ClashedFolderChange>
>()

export function openClashedFolderChangeHub(
  database: SqliteGatewayDatabaseService,
) {
  return Effect.gen(function* () {
    const existing = clashedChangeHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<ClashedFolderChange>()
    const raced = clashedChangeHubs.get(database.db)
    if (raced !== undefined) return raced
    clashedChangeHubs.set(database.db, hub)
    return hub
  })
}

type DiscardedEdit = {
  readonly taskId: string
  readonly folderId: string
  readonly at: string
}

const discardedEditHubs = new WeakMap<object, PubSub.PubSub<DiscardedEdit>>()

export function openDiscardedEditHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = discardedEditHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<DiscardedEdit>()
    const raced = discardedEditHubs.get(database.db)
    if (raced !== undefined) return raced
    discardedEditHubs.set(database.db, hub)
    return hub
  })
}

export function announceDiscardedEdit(
  database: SqliteGatewayDatabaseService,
  discarded: DiscardedEdit,
) {
  return openDiscardedEditHub(database).pipe(
    Effect.flatMap((hub) => PubSub.publish(hub, discarded)),
    Effect.asVoid,
  )
}

export function announceClashedFolderChange(
  database: SqliteGatewayDatabaseService,
  clashed: ClashedFolderChange,
) {
  return openClashedFolderChangeHub(database).pipe(
    Effect.flatMap((hub) => PubSub.publish(hub, clashed)),
    Effect.asVoid,
  )
}
