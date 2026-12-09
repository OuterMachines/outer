import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Option, Ref } from "effect"
import {
  outerSpaceFolderHeads,
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { NO_DUE_TIME, watchTableWrites } from "#outer/database/table-writes"

export const EVERY_SPACE = "every"

export type SpaceRulesChanged = ReadonlyArray<string> | typeof EVERY_SPACE

const SPACE_FOLDER_HEAD_TABLES = ["outer_space_folder_heads"]

const rulesDigests = (database: SqliteGatewayDatabaseService) =>
  database.db
    .select({
      spaceId: outerSpaceFolders.spaceId,
      rulesDigest: outerSpaceFolderVersions.rulesDigest,
    })
    .from(outerSpaceFolders)
    .innerJoin(
      outerSpaceFolderHeads,
      eq(outerSpaceFolderHeads.folderId, outerSpaceFolders.folderId),
    )
    .innerJoin(
      outerSpaceFolderVersions,
      eq(outerSpaceFolderVersions.versionId, outerSpaceFolderHeads.versionId),
    )
    .where(
      and(
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolders.status, "active"),
      ),
    )
    .all()
    .pipe(
      Effect.map(
        (rows): ReadonlyMap<string, string | null> =>
          new Map(rows.map((row) => [row.spaceId, row.rulesDigest ?? null])),
      ),
      Effect.option,
    )

const changedSpaces = (
  before: Option.Option<ReadonlyMap<string, string | null>>,
  now: Option.Option<ReadonlyMap<string, string | null>>,
): SpaceRulesChanged => {
  if (Option.isNone(before) || Option.isNone(now)) return EVERY_SPACE
  return [...new Set([...before.value.keys(), ...now.value.keys()])].filter(
    (spaceId) => before.value.get(spaceId) !== now.value.get(spaceId),
  )
}

export function spaceRulesChanges(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const heads = yield* watchTableWrites(database, SPACE_FOLDER_HEAD_TABLES)
    const seen = yield* Ref.make(yield* rulesDigests(database))
    const changed = Effect.gen(function* () {
      yield* heads.wait(NO_DUE_TIME)
      const now = yield* rulesDigests(database)
      return changedSpaces(yield* Ref.getAndSet(seen, now), now)
    })
    return {
      next: changed.pipe(
        Effect.repeat({
          until: (spaces) => spaces === EVERY_SPACE || spaces.length > 0,
        }),
      ),
    }
  })
}
