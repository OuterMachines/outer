import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, isNotNull, isNull, max } from "drizzle-orm"
import { Effect } from "effect"
import { storeFailure } from "#outer/execution-core/rows"
import { folderUses } from "#outer/folders/copy-on-edit/schema"
import {
  type BranchVersionKind,
  taskBranchVersions,
} from "#outer/folders/task-version-schema"

export type BranchVersion = typeof taskBranchVersions.$inferSelect

export type BranchVersionMade = {
  readonly folderId: string
  readonly versionId: string
  readonly baseVersionId: string
}

const VERSION_NAME = /^v([1-9][0-9]{0,8})$/

export function branchVersionName(number: number) {
  return `v${number}`
}

export function branchVersionNumber(name: string) {
  const found = VERSION_NAME.exec(name.trim())
  return found === null ? null : Number(found[1])
}

function versionsStillStartPoints(versionIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (versionIds.length === 0) return new Set<string>()
    const { db } = yield* SqliteGatewayDatabase
    const uses = yield* db
      .select({
        baseJson: folderUses.baseJson,
        startedFrom: folderUses.startedFrom,
      })
      .from(folderUses)
      .where(isNull(folderUses.retiredAt))
      .all()
    return new Set(
      versionIds.filter((versionId) => {
        const named = `"versionId":${JSON.stringify(versionId)}`
        return uses.some(
          (use) =>
            use.baseJson.includes(named) ||
            (use.startedFrom?.includes(named) ?? false),
        )
      }),
    )
  })
}

export function branchVersionsOf(input: {
  readonly taskId: string
  readonly folderIds?: ReadonlyArray<string> | undefined
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select()
      .from(taskBranchVersions)
      .where(
        and(
          eq(taskBranchVersions.taskId, input.taskId),
          isNull(taskBranchVersions.releasedAt),
          input.folderIds === undefined
            ? undefined
            : inArray(taskBranchVersions.folderId, [...input.folderIds]),
        ),
      )
      .orderBy(desc(taskBranchVersions.number))
      .all()
  }).pipe(
    Effect.mapError(storeFailure("The Task's versions could not be read.")),
  )
}

export function branchVersionNamed(input: {
  readonly taskId: string
  readonly folderId: string
  readonly number: number
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const [row] = yield* db
      .select()
      .from(taskBranchVersions)
      .where(
        and(
          eq(taskBranchVersions.taskId, input.taskId),
          eq(taskBranchVersions.folderId, input.folderId),
          eq(taskBranchVersions.number, input.number),
          isNull(taskBranchVersions.releasedAt),
        ),
      )
      .all()
    return row ?? null
  }).pipe(
    Effect.mapError(storeFailure("The Task's version could not be read.")),
  )
}

export function lastBranchVersion(input: {
  readonly taskId: string
  readonly folderId: string
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const [row] = yield* db
      .select()
      .from(taskBranchVersions)
      .where(
        and(
          eq(taskBranchVersions.taskId, input.taskId),
          eq(taskBranchVersions.folderId, input.folderId),
          isNull(taskBranchVersions.releasedAt),
        ),
      )
      .orderBy(desc(taskBranchVersions.number))
      .limit(1)
      .all()
    return row ?? null
  }).pipe(
    Effect.mapError(storeFailure("The Task's last version could not be read.")),
  )
}

export function latestSavedBranchVersionsOf(taskId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const [latest] = yield* db
      .select({ number: taskBranchVersions.number })
      .from(taskBranchVersions)
      .where(
        and(
          eq(taskBranchVersions.taskId, taskId),
          eq(taskBranchVersions.kind, "saved"),
          isNull(taskBranchVersions.releasedAt),
        ),
      )
      .orderBy(desc(taskBranchVersions.number))
      .limit(1)
      .all()
    if (latest === undefined) return []
    return yield* db
      .select()
      .from(taskBranchVersions)
      .where(
        and(
          eq(taskBranchVersions.taskId, taskId),
          eq(taskBranchVersions.kind, "saved"),
          eq(taskBranchVersions.number, latest.number),
          isNull(taskBranchVersions.releasedAt),
        ),
      )
      .all()
  }).pipe(
    Effect.mapError(
      storeFailure("The Task's latest saved version could not be read."),
    ),
  )
}

export function keepBranchVersions(input: {
  readonly taskId: string
  readonly kind: BranchVersionKind
  readonly note: string | null
  readonly turn: number | null
  readonly at: string
  readonly made: ReadonlyArray<BranchVersionMade>
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const [last] = yield* db
      .select({ number: max(taskBranchVersions.number) })
      .from(taskBranchVersions)
      .where(eq(taskBranchVersions.taskId, input.taskId))
      .all()
    const number = (last?.number ?? 0) + 1
    if (input.made.length > 0)
      yield* db
        .insert(taskBranchVersions)
        .values(
          input.made.map((made) => ({
            taskId: input.taskId,
            number,
            folderId: made.folderId,
            versionId: made.versionId,
            baseVersionId: made.baseVersionId,
            kind: input.kind,
            note: input.note,
            turn: input.turn,
            madeAt: input.at,
          })),
        )
        .run()
    return number
  }).pipe(
    Effect.mapError(storeFailure("The Task's version could not be kept.")),
  )
}

export function releaseBranchVersions(input: {
  readonly taskId: string
  readonly folderIds?: ReadonlyArray<string> | undefined
  readonly at: string
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const released = yield* db
      .update(taskBranchVersions)
      .set({ releasedAt: input.at })
      .where(
        and(
          eq(taskBranchVersions.taskId, input.taskId),
          isNull(taskBranchVersions.releasedAt),
          input.folderIds === undefined
            ? undefined
            : inArray(taskBranchVersions.folderId, [...input.folderIds]),
        ),
      )
      .returning({
        number: taskBranchVersions.number,
        folderId: taskBranchVersions.folderId,
      })
      .all()
    yield* letGoOfBranchVersions(input.taskId)
    return released
  }).pipe(
    Effect.mapError(
      storeFailure("The Task's versions could not be let go of."),
    ),
  )
}

function letGoOfBranchVersions(taskId?: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const released = yield* db
      .select({
        taskId: taskBranchVersions.taskId,
        number: taskBranchVersions.number,
        folderId: taskBranchVersions.folderId,
        versionId: taskBranchVersions.versionId,
      })
      .from(taskBranchVersions)
      .where(
        and(
          isNotNull(taskBranchVersions.releasedAt),
          taskId === undefined
            ? undefined
            : eq(taskBranchVersions.taskId, taskId),
        ),
      )
      .all()
    const held = yield* versionsStillStartPoints(
      released.map((row) => row.versionId),
    )
    for (const row of released)
      if (!held.has(row.versionId))
        yield* db
          .delete(taskBranchVersions)
          .where(
            and(
              eq(taskBranchVersions.taskId, row.taskId),
              eq(taskBranchVersions.number, row.number),
              eq(taskBranchVersions.folderId, row.folderId),
            ),
          )
          .run()
  }).pipe(
    Effect.mapError(
      storeFailure("The versions nothing holds could not be removed."),
    ),
  )
}
