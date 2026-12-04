import type { CurrentSchemaDataStep } from "@outer/effect-drizzle-sqlite/current-schema"
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

const turnEndRequests = sqliteTable("outer_execution_turn_end_requests", {
  attemptId: text("attempt_id").primaryKey(),
  taskId: text("task_id").notNull(),
  merge: integer("merge", { mode: "boolean" }).notNull(),
  mergeOptions: text("merge_options"),
  landedTurn: text("landed_turn"),
  requestedAt: text("requested_at").notNull(),
})

const folderUses = sqliteTable("outer_execution_folder_uses", {
  copyId: text("copy_id").primaryKey(),
  taskId: text("task_id").notNull(),
  folderId: text("folder_id").notNull(),
  scope: text("scope").notNull(),
  computerId: text("computer_id").notNull(),
  baseJson: text("base_json").notNull(),
  sealedVersionId: text("sealed_version_id"),
  retiredAt: text("retired_at"),
})

const waitingMerges = sqliteTable("outer_task_waiting_merges", {
  mergeId: text("merge_id").primaryKey(),
  taskId: text("task_id").notNull(),
  folderId: text("folder_id").notNull(),
  attemptId: text("attempt_id"),
  copy: text("copy_json", { mode: "json" }).notNull(),
  options: text("options_json"),
  approval: integer("approval", { mode: "boolean" }).notNull(),
  reason: text("reason").notNull(),
  requestedAt: text("requested_at").notNull(),
})

export const mergesAskedAtTurnEndsWait: CurrentSchemaDataStep = (tx) =>
  Effect.gen(function* () {
    const asked = yield* tx
      .select({
        attemptId: turnEndRequests.attemptId,
        taskId: turnEndRequests.taskId,
        options: turnEndRequests.mergeOptions,
        requestedAt: turnEndRequests.requestedAt,
        copyId: folderUses.copyId,
        folderId: folderUses.folderId,
        computerId: folderUses.computerId,
        baseVersionId: sql<string>`coalesce(json_extract(${folderUses.baseJson}, '$.version.versionId'), json_extract(${folderUses.baseJson}, '$.partial.version.versionId'))`,
        sealedVersionId: folderUses.sealedVersionId,
      })
      .from(turnEndRequests)
      .innerJoin(folderUses, eq(folderUses.taskId, turnEndRequests.taskId))
      .where(
        and(
          eq(turnEndRequests.merge, true),
          isNull(turnEndRequests.landedTurn),
          eq(folderUses.scope, "task"),
          isNull(folderUses.retiredAt),
          isNotNull(folderUses.sealedVersionId),
        ),
      )
      .orderBy(turnEndRequests.requestedAt)
      .all()
    for (const row of asked)
      yield* tx
        .insert(waitingMerges)
        .values({
          mergeId: `turn-end:${row.attemptId}:${row.copyId}`,
          taskId: row.taskId,
          folderId: row.folderId,
          attemptId: row.attemptId,
          copy: {
            copyId: row.copyId,
            folderId: row.folderId,
            computerId: row.computerId,
            baseVersionId: row.baseVersionId,
            sealedVersionId: row.sealedVersionId,
          },
          options: row.options,
          approval: false,
          reason: "it was asked for before Outer was updated.",
          requestedAt: row.requestedAt,
        })
        .onConflictDoNothing()
        .run()
  })
