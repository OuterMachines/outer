import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, sql } from "drizzle-orm"
import { Effect } from "effect"
import { ExecutionCoreStoreError } from "#outer/execution-core/ports"
import {
  type HELD_PATH_KINDS,
  taskHeldPaths,
  taskPathReads,
} from "#outer/folders/copy-on-edit/schema"

const ROWS_AT_ONCE = 100

export type HeldPath = {
  readonly path: string
  readonly kind: (typeof HELD_PATH_KINDS)[number]
  readonly mode: number
  readonly baseVersionId: string
  readonly updatedAt: string
  readonly combined: boolean
}

type HeldFolder = {
  readonly taskId: string
  readonly folderId: string
}

type PathRead = {
  readonly versionId: string
  readonly contentDigest: string | null
}

function storeFailure(message: string) {
  return (cause: unknown) => new ExecutionCoreStoreError({ message, cause })
}

function chunks<Row>(rows: ReadonlyArray<Row>) {
  return Array.from(
    { length: Math.ceil(rows.length / ROWS_AT_ONCE) },
    (_, at) => rows.slice(at * ROWS_AT_ONCE, (at + 1) * ROWS_AT_ONCE),
  )
}

export function heldPathsOf(held: HeldFolder) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(taskHeldPaths)
      .where(
        and(
          eq(taskHeldPaths.taskId, held.taskId),
          eq(taskHeldPaths.folderId, held.folderId),
        ),
      )
      .all()
    return rows
      .map(
        (row): HeldPath => ({
          path: row.path,
          kind: row.kind,
          mode: row.mode,
          baseVersionId: row.baseVersionId,
          updatedAt: row.updatedAt,
          combined: row.combined,
        }),
      )
      .toSorted((left, right) => (left.path < right.path ? -1 : 1))
  }).pipe(
    Effect.mapError(
      storeFailure("The Task's changes without a checkout could not be read."),
    ),
  )
}

export function putHeldPaths(
  held: HeldFolder & { readonly paths: ReadonlyArray<HeldPath> },
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* Effect.forEach(
      chunks(held.paths),
      (paths) =>
        database.db
          .insert(taskHeldPaths)
          .values(
            paths.map((path) => ({
              taskId: held.taskId,
              folderId: held.folderId,
              ...path,
            })),
          )
          .onConflictDoUpdate({
            target: [
              taskHeldPaths.taskId,
              taskHeldPaths.folderId,
              taskHeldPaths.path,
            ],
            set: {
              kind: sql`excluded.kind`,
              mode: sql`excluded.mode`,
              baseVersionId: sql`excluded.base_version_id`,
              updatedAt: sql`excluded.updated_at`,
              combined: sql`excluded.combined`,
            },
          })
          .run(),
      { discard: true },
    )
  }).pipe(
    Effect.mapError(
      storeFailure("The Task's change without a checkout could not be kept."),
    ),
  )
}

export function dropHeldPaths(
  held: HeldFolder & { readonly paths: ReadonlyArray<string> },
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* Effect.forEach(
      chunks(held.paths),
      (paths) =>
        database.db
          .delete(taskHeldPaths)
          .where(
            and(
              eq(taskHeldPaths.taskId, held.taskId),
              eq(taskHeldPaths.folderId, held.folderId),
              inArray(taskHeldPaths.path, [...paths]),
            ),
          )
          .run(),
      { discard: true },
    )
  }).pipe(
    Effect.mapError(
      storeFailure("The Task's change without a checkout could not be let go."),
    ),
  )
}

export function pathRead(read: HeldFolder & { readonly path: string }) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(taskPathReads)
      .where(
        and(
          eq(taskPathReads.taskId, read.taskId),
          eq(taskPathReads.folderId, read.folderId),
          eq(taskPathReads.path, read.path),
        ),
      )
      .limit(1)
      .get()
    const found: PathRead | null =
      row === undefined
        ? null
        : { versionId: row.versionId, contentDigest: row.contentDigest }
    return found
  }).pipe(
    Effect.mapError(
      storeFailure("The version a Task last read a file at is unreadable."),
    ),
  )
}

export function recordPathReads(
  read: HeldFolder & {
    readonly reads: ReadonlyArray<PathRead & { readonly path: string }>
    readonly at: string
  },
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* Effect.forEach(
      chunks(read.reads),
      (reads) =>
        database.db
          .insert(taskPathReads)
          .values(
            reads.map((path) => ({
              taskId: read.taskId,
              folderId: read.folderId,
              readAt: read.at,
              ...path,
            })),
          )
          .onConflictDoUpdate({
            target: [
              taskPathReads.taskId,
              taskPathReads.folderId,
              taskPathReads.path,
            ],
            set: {
              versionId: sql`excluded.version_id`,
              contentDigest: sql`excluded.content_digest`,
              readAt: sql`excluded.read_at`,
            },
          })
          .run(),
      { discard: true },
    )
  }).pipe(
    Effect.mapError(
      storeFailure("The version a Task read a file at could not be kept."),
    ),
  )
}
