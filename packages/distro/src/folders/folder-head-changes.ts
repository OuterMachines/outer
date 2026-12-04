import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Context, Deferred, Effect, Option, PubSub } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"

export type FolderHeadChange = {
  readonly folderId: string
  readonly spaceId: string
  readonly versionId: string
  readonly parentVersionId: string | null
  readonly admittedByComputerId: string
}

const folderHeadHubs = new WeakMap<object, PubSub.PubSub<FolderHeadChange>>()

export function openFolderHeadHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = folderHeadHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<FolderHeadChange>()
    const raced = folderHeadHubs.get(database.db)
    if (raced !== undefined) return raced
    folderHeadHubs.set(database.db, hub)
    return hub
  })
}

const HEAD_FINALIZE_WAIT = "30 seconds"

const publishedByMerge = new WeakMap<
  object,
  Map<string, Deferred.Deferred<boolean>>
>()

function heldPublishes(database: SqliteGatewayDatabaseService) {
  const existing = publishedByMerge.get(database.db)
  if (existing !== undefined) return existing
  const created = new Map<string, Deferred.Deferred<boolean>>()
  publishedByMerge.set(database.db, created)
  return created
}

export function holdHeadPublish(
  database: SqliteGatewayDatabaseService,
  versionIds: ReadonlyArray<string>,
) {
  return Deferred.make<boolean>().pipe(
    Effect.tap((published) =>
      Effect.sync(() => {
        const held = heldPublishes(database)
        for (const versionId of versionIds) held.set(versionId, published)
      }),
    ),
  )
}

export function dropHeadPublish(
  database: SqliteGatewayDatabaseService,
  versionIds: ReadonlyArray<string>,
) {
  return Effect.sync(() => {
    const held = heldPublishes(database)
    for (const versionId of versionIds) held.delete(versionId)
  })
}

export function takeHeadPublish(
  database: SqliteGatewayDatabaseService,
  versionId: string,
) {
  return Effect.sync(() => {
    const held = heldPublishes(database)
    const published = held.get(versionId)
    held.delete(versionId)
    return published
  })
}

const finalizingByMerge = new WeakMap<
  object,
  Map<string, Deferred.Deferred<void>>
>()

const FinalizingHere = Context.Reference<ReadonlySet<string>>(
  "@outer/distro/HeadsFinalizingHere",
  { defaultValue: () => new Set<string>() },
)

function heldFinalizes(database: SqliteGatewayDatabaseService) {
  const existing = finalizingByMerge.get(database.db)
  if (existing !== undefined) return existing
  const created = new Map<string, Deferred.Deferred<void>>()
  finalizingByMerge.set(database.db, created)
  return created
}

export function whileHeadsFinalize<A, E, R>(
  database: SqliteGatewayDatabaseService,
  versionIds: ReadonlyArray<string>,
  effect: Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Deferred.make<void>().pipe(
      Effect.tap((finalized) =>
        Effect.sync(() => {
          const held = heldFinalizes(database)
          for (const versionId of versionIds) held.set(versionId, finalized)
        }),
      ),
    ),
    () =>
      Effect.flatMap(FinalizingHere, (here) =>
        effect.pipe(
          Effect.provideService(
            FinalizingHere,
            new Set([...here, ...versionIds]),
          ),
        ),
      ),
    (finalized) =>
      Effect.sync(() => {
        const held = heldFinalizes(database)
        for (const versionId of versionIds)
          if (held.get(versionId) === finalized) held.delete(versionId)
      }).pipe(Effect.andThen(Deferred.succeed(finalized, undefined))),
  )
}

export function apartFromFinalizing<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(Effect.provideService(FinalizingHere, new Set<string>()))
}

export function untilHeadFinalized(
  database: SqliteGatewayDatabaseService,
  versionId: string,
) {
  return Effect.flatMap(FinalizingHere, (here) => {
    const finalizing = heldFinalizes(database).get(versionId)
    return finalizing === undefined || here.has(versionId)
      ? Effect.succeed(false)
      : Deferred.await(finalizing).pipe(
          Effect.timeoutOption(HEAD_FINALIZE_WAIT),
          Effect.map(Option.isSome),
        )
  })
}

export function announceFolderHead(
  database: SqliteGatewayDatabaseService,
  change: FolderHeadChange,
) {
  const hub = folderHeadHubs.get(database.db)
  if (hub === undefined) return Effect.void
  return afterSqliteTransactionCommit(
    PubSub.publish(hub, change).pipe(Effect.asVoid),
    database,
    `folder-head:${change.folderId}:${change.versionId}`,
  )
}
