import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { FolderProviderOpaqueValueSchema } from "@outer/gate/contracts/folder-kind-provider"
import {
  type SpaceFolderVersionRef,
  SpaceFolderVersionRefSchema,
} from "@outer/gate/contracts/space-folders"
import { FolderCheckoutLeftOutSchema } from "@outer/services/folder-kind"
import { and, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { ExecutionCoreStoreError } from "#outer/execution-core/ports"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { releaseBranchVersions } from "#outer/folders/branch-versions"
import {
  type EditCopyScope,
  folderUses,
  taskHeldPaths,
  taskPathReads,
} from "#outer/folders/copy-on-edit/schema"
import {
  type BranchStart,
  decodeBranchStart,
  encodeBranchStart,
} from "#outer/folders/branches/start"

const keptLiveCopies =
  tableReadFamily<ReadonlyArray<typeof folderUses.$inferSelect>>(512)

function storeFailure(message: string) {
  return (cause: unknown) => new ExecutionCoreStoreError({ message, cause })
}

const EditCopyBaseSchema = Schema.Struct({
  version: SpaceFolderVersionRefSchema,
  provider: FolderProviderOpaqueValueSchema,
  leftOut: Schema.optional(FolderCheckoutLeftOutSchema),
  fetched: Schema.optional(SpaceFolderVersionRefSchema),
})
export type EditCopyBase = typeof EditCopyBaseSchema.Type

const EditCopyBaseJson = Schema.fromJsonString(EditCopyBaseSchema)
const PartialEditCopyBaseJson = Schema.fromJsonString(
  Schema.Struct({ partial: EditCopyBaseSchema }),
)
export const encodeEditCopyBase = (
  base: EditCopyBase,
): Effect.Effect<string, Schema.SchemaError> =>
  (base.leftOut ?? []).length === 0
    ? Schema.encodeEffect(EditCopyBaseJson)(base)
    : Schema.encodeEffect(PartialEditCopyBaseJson)({ partial: base })
export const decodeEditCopyBase = (
  text: string,
): Effect.Effect<EditCopyBase, Schema.SchemaError> =>
  Schema.decodeUnknownEffect(PartialEditCopyBaseJson)(text).pipe(
    Effect.map((held) => held.partial),
    Effect.catch(() => Schema.decodeUnknownEffect(EditCopyBaseJson)(text)),
  )

export type EditCopy = {
  readonly copyId: string
  readonly taskId: string
  readonly folderId: string
  readonly scope: EditCopyScope
  readonly attemptId: string | null
  readonly computerId: string
  readonly path: string
  readonly base: EditCopyBase
  readonly sealedVersionId: string | null
  readonly sealedAt: string | null
  readonly retiredAt: string | null
  readonly createdAt: string
  readonly startedFrom: BranchStart | null
}

function editCopyOf(row: typeof folderUses.$inferSelect) {
  return Effect.all([
    decodeEditCopyBase(row.baseJson),
    decodeBranchStart(row.startedFrom),
  ]).pipe(
    Effect.mapError(
      storeFailure(
        `Edit copy ${row.copyId} holds no readable base version or start.`,
      ),
    ),
    Effect.map(
      ([base, startedFrom]): EditCopy => ({
        copyId: row.copyId,
        taskId: row.taskId,
        folderId: row.folderId,
        scope: row.scope,
        attemptId: row.attemptId,
        computerId: row.computerId,
        path: row.path,
        base,
        sealedVersionId: row.sealedVersionId,
        sealedAt: row.sealedAt,
        retiredAt: row.retiredAt,
        createdAt: row.createdAt,
        startedFrom,
      }),
    ),
  )
}

function rowsOf<E>(
  read: Effect.Effect<
    ReadonlyArray<typeof folderUses.$inferSelect>,
    E,
    SqliteGatewayDatabase
  >,
  message: string,
) {
  return read.pipe(
    Effect.mapError(storeFailure(message)),
    Effect.flatMap((rows) =>
      Effect.forEach(rows, (row) =>
        editCopyOf(row).pipe(
          Effect.map(Option.some),
          Effect.catch((cause) =>
            Effect.logWarning(
              "A Task's copy is recorded in a shape this build cannot read, so it is left alone.",
              { copyId: row.copyId, taskId: row.taskId, cause },
            ).pipe(Effect.as(Option.none<EditCopy>())),
          ),
        ),
      ),
    ),
    Effect.map((copies) => copies.flatMap(Option.toArray)),
  )
}

export function liveCopy(input: {
  readonly taskId: string
  readonly folderId: string
  readonly attemptId: string | null
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const [copy] = yield* rowsOf(
      database.db
        .select()
        .from(folderUses)
        .where(
          and(
            eq(folderUses.taskId, input.taskId),
            eq(folderUses.folderId, input.folderId),
            input.attemptId === null
              ? eq(folderUses.scope, "task")
              : eq(folderUses.attemptId, input.attemptId),
            isNull(folderUses.retiredAt),
          ),
        )
        .limit(1),
      "The Task's edit copy could not be read.",
    )
    return copy ?? null
  })
}

export function liveUsesOf(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* rowsOf(
      keptLiveCopies(database).read(
        taskId,
        "",
        database.db
          .select()
          .from(folderUses)
          .where(
            and(eq(folderUses.taskId, taskId), isNull(folderUses.retiredAt)),
          ),
      ),
      "The Task's edit copies could not be read.",
    )
  })
}

export function liveCopiesOf(taskId: string) {
  return liveUsesOf(taskId).pipe(
    Effect.map((uses) => uses.filter((use) => use.scope !== "held")),
  )
}

export function heldBranchesOf(taskId: string) {
  return liveUsesOf(taskId).pipe(
    Effect.map((uses) => uses.filter((use) => use.scope === "held")),
  )
}

export function copiesStartedElsewhere(taskId: string) {
  return liveCopiesOf(taskId).pipe(
    Effect.map(
      (copies) =>
        new Set(
          copies.flatMap((copy) =>
            copy.startedFrom === null ? [] : [copy.copyId],
          ),
        ),
    ),
  )
}

export function sealedCopiesOf(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* rowsOf(
      database.db
        .select()
        .from(folderUses)
        .where(
          and(
            eq(folderUses.taskId, taskId),
            inArray(folderUses.scope, ["task", "held"]),
            isNotNull(folderUses.sealedVersionId),
            isNull(folderUses.retiredAt),
          ),
        ),
      "The Task's sealed edit copies could not be read.",
    )
  })
}

export function copiesNamed(copyIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (copyIds.length === 0) return []
    const database = yield* SqliteGatewayDatabase
    return yield* rowsOf(
      database.db
        .select()
        .from(folderUses)
        .where(inArray(folderUses.copyId, [...copyIds])),
      "The named edit copies could not be read.",
    )
  })
}

export function recordCopyFetched(input: {
  readonly copy: EditCopy
  readonly fetched: SpaceFolderVersionRef
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const baseJson = yield* encodeEditCopyBase({
      ...input.copy.base,
      fetched: input.fetched,
    }).pipe(
      Effect.mapError(
        storeFailure("The commit fetched into the copy could not be encoded."),
      ),
    )
    yield* database.db
      .update(folderUses)
      .set({ baseJson })
      .where(
        and(
          eq(folderUses.copyId, input.copy.copyId),
          isNull(folderUses.retiredAt),
        ),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure(
            `What was fetched into edit copy ${input.copy.copyId} could not be recorded.`,
          ),
        ),
      )
  })
}

export function recordCopyLeftOut(input: {
  readonly copyId: string
  readonly base: EditCopyBase
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const baseJson = yield* encodeEditCopyBase(input.base).pipe(
      Effect.mapError(
        storeFailure("The edit copy's left-out folders could not be encoded."),
      ),
    )
    yield* database.db
      .update(folderUses)
      .set({ baseJson })
      .where(eq(folderUses.copyId, input.copyId))
      .run()
      .pipe(
        Effect.mapError(
          storeFailure(
            `The left-out folders of edit copy ${input.copyId} could not be recorded.`,
          ),
        ),
      )
  })
}

export function insertCopy(input: {
  readonly copyId: string
  readonly taskId: string
  readonly folderId: string
  readonly attemptId: string | null
  readonly held?: true
  readonly computerId: string
  readonly path: string
  readonly base: EditCopyBase
  readonly startedFrom?: BranchStart | null | undefined
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const baseJson = yield* encodeEditCopyBase(input.base).pipe(
      Effect.mapError(
        storeFailure("The edit copy's base could not be encoded."),
      ),
    )
    const startedFrom = yield* encodedStart(input.startedFrom ?? null)
    yield* database.db
      .insert(folderUses)
      .values({
        copyId: input.copyId,
        taskId: input.taskId,
        folderId: input.folderId,
        scope:
          input.held === true
            ? "held"
            : input.attemptId === null
              ? "task"
              : "attempt",
        attemptId: input.attemptId,
        computerId: input.computerId,
        path: input.path,
        baseJson,
        startedFrom,
        createdAt: input.at,
      })
      .run()
      .pipe(
        Effect.mapError(storeFailure("The edit copy could not be recorded.")),
      )
  })
}

function encodedStart(start: BranchStart | null) {
  return start === null
    ? Effect.succeed(null)
    : encodeBranchStart(start).pipe(
        Effect.mapError(
          storeFailure("Where the edit copy started could not be encoded."),
        ),
      )
}

export function recordStartedFrom(input: {
  readonly copyId: string
  readonly startedFrom: BranchStart | null
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(folderUses)
      .set({ startedFrom: yield* encodedStart(input.startedFrom) })
      .where(eq(folderUses.copyId, input.copyId))
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("Where the edit copy started could not be recorded."),
        ),
      )
  })
}

export function recordSealed(input: {
  readonly copyId: string
  readonly sealedVersionId: string | null
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(folderUses)
      .set({ sealedVersionId: input.sealedVersionId, sealedAt: input.at })
      .where(
        and(eq(folderUses.copyId, input.copyId), isNull(folderUses.retiredAt)),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The edit copy's sealed version could not be recorded."),
        ),
      )
  })
}

export function recordPulled(input: {
  readonly copyId: string
  readonly base: EditCopyBase | null
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const baseJson =
      input.base === null
        ? undefined
        : yield* encodeEditCopyBase(input.base).pipe(
            Effect.mapError(
              storeFailure("The edit copy's new base could not be encoded."),
            ),
          )
    yield* database.db
      .update(folderUses)
      .set({
        ...(baseJson === undefined ? {} : { baseJson }),
        sealedVersionId: null,
        sealedAt: null,
      })
      .where(
        and(eq(folderUses.copyId, input.copyId), isNull(folderUses.retiredAt)),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure(
            "What the pull changed in the edit copy could not be recorded.",
          ),
        ),
      )
  })
}

export function markCopiesMerged(input: {
  readonly copyIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    if (input.copyIds.length === 0) return []
    return yield* database.db
      .update(folderUses)
      .set({ sealedVersionId: null, sealedAt: null })
      .where(
        and(
          isNull(folderUses.retiredAt),
          inArray(folderUses.copyId, [...input.copyIds]),
        ),
      )
      .returning({ copyId: folderUses.copyId })
      .all()
      .pipe(
        Effect.map((rows) => rows.map((row) => row.copyId)),
        Effect.mapError(
          storeFailure("That the edit copies merged could not be recorded."),
        ),
      )
  })
}

export function retireCopies(input: {
  readonly where:
    | { readonly kind: "copies"; readonly copyIds: ReadonlyArray<string> }
    | { readonly kind: "task"; readonly taskId: string }
    | { readonly kind: "attempt"; readonly attemptId: string }
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const where = input.where
    if (where.kind === "copies" && where.copyIds.length === 0) return []
    return yield* database.db
      .update(folderUses)
      .set({ retiredAt: input.at })
      .where(
        and(
          isNull(folderUses.retiredAt),
          where.kind === "copies"
            ? inArray(folderUses.copyId, [...where.copyIds])
            : where.kind === "task"
              ? eq(folderUses.taskId, where.taskId)
              : eq(folderUses.attemptId, where.attemptId),
        ),
      )
      .returning({
        copyId: folderUses.copyId,
        taskId: folderUses.taskId,
        folderId: folderUses.folderId,
        scope: folderUses.scope,
      })
      .all()
      .pipe(
        Effect.tap((rows) =>
          Effect.forEach(
            rows.filter((row) => row.scope === "held"),
            (row) =>
              database.db
                .delete(taskHeldPaths)
                .where(
                  and(
                    eq(taskHeldPaths.taskId, row.taskId),
                    eq(taskHeldPaths.folderId, row.folderId),
                  ),
                )
                .run(),
            { discard: true },
          ),
        ),
        Effect.tap(() =>
          where.kind === "task"
            ? database.db
                .delete(taskPathReads)
                .where(eq(taskPathReads.taskId, where.taskId))
                .run()
            : Effect.void,
        ),
        Effect.tap(() =>
          where.kind === "task"
            ? releaseBranchVersions({ taskId: where.taskId, at: input.at })
            : Effect.void,
        ),
        Effect.map((rows) => rows.map((row) => row.copyId)),
        Effect.mapError(storeFailure("The edit copies could not be retired.")),
      )
  })
}

export function copyRetiredSince(input: {
  readonly taskId: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ copyId: folderUses.copyId })
      .from(folderUses)
      .where(
        and(
          eq(folderUses.taskId, input.taskId),
          gte(folderUses.retiredAt, input.at),
        ),
      )
      .limit(1)
      .get()
      .pipe(
        Effect.mapError(
          storeFailure("The Task's retired edit copies could not be read."),
        ),
      )
    return row !== undefined
  })
}

export function retiredCopiesOn(computerId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* rowsOf(
      database.db
        .select()
        .from(folderUses)
        .where(
          and(
            eq(folderUses.computerId, computerId),
            isNotNull(folderUses.retiredAt),
          ),
        ),
      "The retired edit copies could not be read.",
    )
  })
}

export function liveCopyAt(path: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const [copy] = yield* rowsOf(
      database.db
        .select()
        .from(folderUses)
        .where(and(eq(folderUses.path, path), isNull(folderUses.retiredAt)))
        .limit(1),
      "The live edit copy at a path could not be read.",
    )
    return copy ?? null
  })
}

export function dropCopy(copyId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(folderUses)
      .where(
        and(eq(folderUses.copyId, copyId), isNotNull(folderUses.retiredAt)),
      )
      .run()
      .pipe(
        Effect.mapError(
          storeFailure("The swept edit copy's row could not be removed."),
        ),
      )
  })
}
