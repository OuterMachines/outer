import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, isNull } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerHandleAttachments,
  outerHandles,
} from "#outer/database/handle-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"

export type HandleRow = typeof outerHandles.$inferSelect
export type HandleAttachmentRow = typeof outerHandleAttachments.$inferSelect

export type AttachedHandleRow = {
  readonly handle: HandleRow
  readonly attachment: HandleAttachmentRow
}

export function getHandle(
  database: SqliteGatewayDatabaseService,
  input: { readonly serverId: string; readonly handleId: string },
) {
  return database.db
    .select()
    .from(outerHandles)
    .where(
      and(
        eq(outerHandles.serverId, input.serverId),
        eq(outerHandles.handleId, input.handleId),
      ),
    )
    .all()
    .pipe(Effect.map((rows) => rows[0]))
}

export function findHandlesByIdInSpace(
  database: SqliteGatewayDatabaseService,
  input: { readonly spaceId: string; readonly handleId: string },
) {
  return database.db
    .select()
    .from(outerHandles)
    .where(
      and(
        eq(outerHandles.spaceId, input.spaceId),
        eq(outerHandles.handleId, input.handleId),
      ),
    )
    .all()
}

export function liveHandlesOfTask(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ handle: outerHandles, attachment: outerHandleAttachments })
    .from(outerHandleAttachments)
    .innerJoin(
      outerHandles,
      and(
        eq(outerHandles.serverId, outerHandleAttachments.serverId),
        eq(outerHandles.handleId, outerHandleAttachments.handleId),
      ),
    )
    .where(
      and(
        eq(outerHandleAttachments.taskId, taskId),
        isNull(outerHandleAttachments.detachedReason),
        isNull(outerHandles.goneAtMillis),
        isNull(outerHandles.endedReason),
      ),
    )
    .orderBy(desc(outerHandleAttachments.usedAtMillis))
    .all()
}

export function liveGatewayHandlesOfTask(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ handle: outerHandles, attachment: outerHandleAttachments })
    .from(outerHandleAttachments)
    .innerJoin(
      outerHandles,
      and(
        eq(outerHandles.serverId, outerHandleAttachments.serverId),
        eq(outerHandles.handleId, outerHandleAttachments.handleId),
      ),
    )
    .where(
      and(
        eq(outerHandleAttachments.taskId, taskId),
        eq(outerHandles.locationKind, "gateway"),
        isNull(outerHandleAttachments.detachedReason),
        isNull(outerHandles.goneAtMillis),
        isNull(outerHandles.endedReason),
      ),
    )
    .orderBy(desc(outerHandleAttachments.usedAtMillis))
    .all()
}

export function inheritableHandlesOfTask(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ handle: outerHandles, attachment: outerHandleAttachments })
    .from(outerHandleAttachments)
    .innerJoin(
      outerHandles,
      and(
        eq(outerHandles.serverId, outerHandleAttachments.serverId),
        eq(outerHandles.handleId, outerHandleAttachments.handleId),
      ),
    )
    .where(
      and(
        eq(outerHandleAttachments.taskId, taskId),
        eq(outerHandleAttachments.inherit, "children"),
        isNull(outerHandleAttachments.detachedReason),
        isNull(outerHandles.goneAtMillis),
        isNull(outerHandles.endedReason),
      ),
    )
    .all()
}

export function blockingHandlesOfTask(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ handle: outerHandles, attachment: outerHandleAttachments })
    .from(outerHandleAttachments)
    .innerJoin(
      outerHandles,
      and(
        eq(outerHandles.serverId, outerHandleAttachments.serverId),
        eq(outerHandles.handleId, outerHandleAttachments.handleId),
      ),
    )
    .where(
      and(
        eq(outerHandleAttachments.taskId, taskId),
        eq(outerHandles.blocksSettle, true),
        isNull(outerHandleAttachments.detachedReason),
        isNull(outerHandles.goneAtMillis),
        isNull(outerHandles.endedReason),
      ),
    )
    .all()
}

export function liveAttachmentsOfHandle(
  database: SqliteGatewayDatabaseService,
  input: { readonly serverId: string; readonly handleId: string },
) {
  return database.db
    .select()
    .from(outerHandleAttachments)
    .where(
      and(
        eq(outerHandleAttachments.serverId, input.serverId),
        eq(outerHandleAttachments.handleId, input.handleId),
        isNull(outerHandleAttachments.detachedReason),
      ),
    )
    .orderBy(outerHandleAttachments.attachedAtMillis)
    .all()
}

export function attachmentOfTask(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly handleId: string
    readonly taskId: string
  },
) {
  return database.db
    .select()
    .from(outerHandleAttachments)
    .where(
      and(
        eq(outerHandleAttachments.serverId, input.serverId),
        eq(outerHandleAttachments.handleId, input.handleId),
        eq(outerHandleAttachments.taskId, input.taskId),
      ),
    )
    .all()
    .pipe(Effect.map((rows) => rows[0]))
}

export function upsertHandle(
  database: SqliteGatewayDatabaseService,
  row: Omit<HandleRow, "endedReason" | "goneAtMillis">,
) {
  return database.db
    .insert(outerHandles)
    .values({ ...row, endedReason: null, goneAtMillis: null })
    .onConflictDoUpdate({
      target: [outerHandles.serverId, outerHandles.handleId],
      set: {
        pluginId: row.pluginId,
        kind: row.kind,
        spaceId: row.spaceId,
        personId: row.personId,
        locationKind: row.locationKind,
        placeKey: row.placeKey,
        vm: row.vm,
        label: row.label,
        mode: row.mode,
        argument: row.argument,
        listTool: row.listTool,
        wakeTool: row.wakeTool,
        sharing: row.sharing,
        destroyWhen: row.destroyWhen,
        blocksSettle: row.blocksSettle,
        metadataJson: row.metadataJson,
        endedReason: null,
        goneAtMillis: null,
      },
    })
    .run()
    .pipe(Effect.asVoid)
}

export function upsertHandleAttachment(
  database: SqliteGatewayDatabaseService,
  row: Omit<
    HandleAttachmentRow,
    "detachedReason" | "stopOwedWhy" | "endedListed"
  >,
) {
  return database.db
    .insert(outerHandleAttachments)
    .values({
      ...row,
      detachedReason: null,
      stopOwedWhy: null,
      endedListed: false,
    })
    .onConflictDoUpdate({
      target: [
        outerHandleAttachments.serverId,
        outerHandleAttachments.handleId,
        outerHandleAttachments.taskId,
      ],
      set: {
        role: row.role,
        inherit: row.inherit,
        releaseOn: row.releaseOn,
        usedAtMillis: row.usedAtMillis,
        detachedReason: null,
        stopOwedWhy: null,
        endedListed: false,
      },
    })
    .run()
    .pipe(Effect.asVoid)
}

export type ClosedHandleOutcome = {
  readonly closed: boolean
  readonly detachedTaskIds: ReadonlyArray<string>
}

export type ClosedPluginHandle = {
  readonly serverId: string
  readonly handleId: string
  readonly detachedTaskIds: ReadonlyArray<string>
}

export function detachHandleAttachment(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly handleId: string
    readonly taskId: string
    readonly reason: string
  },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const existing = yield* database.db
        .select({ detachedReason: outerHandleAttachments.detachedReason })
        .from(outerHandleAttachments)
        .where(
          and(
            eq(outerHandleAttachments.serverId, input.serverId),
            eq(outerHandleAttachments.handleId, input.handleId),
            eq(outerHandleAttachments.taskId, input.taskId),
            isNull(outerHandleAttachments.detachedReason),
          ),
        )
        .all()
      if (existing.length === 0) return false
      yield* database.db
        .update(outerHandleAttachments)
        .set({
          detachedReason: input.reason,
          stopOwedWhy: null,
          endedListed: false,
        })
        .where(
          and(
            eq(outerHandleAttachments.serverId, input.serverId),
            eq(outerHandleAttachments.handleId, input.handleId),
            eq(outerHandleAttachments.taskId, input.taskId),
            isNull(outerHandleAttachments.detachedReason),
          ),
        )
        .run()
      return true
    }),
    database,
  )
}

export function closeHandleRecord(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly handleId: string
    readonly reason: string
    readonly atMillis: number
  },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const open = yield* database.db
        .select({ handleId: outerHandles.handleId })
        .from(outerHandles)
        .where(
          and(
            eq(outerHandles.serverId, input.serverId),
            eq(outerHandles.handleId, input.handleId),
            isNull(outerHandles.goneAtMillis),
            isNull(outerHandles.endedReason),
          ),
        )
        .all()
      if (open.length === 0)
        return {
          closed: false,
          detachedTaskIds: [],
        } satisfies ClosedHandleOutcome
      const attached = yield* database.db
        .select({ taskId: outerHandleAttachments.taskId })
        .from(outerHandleAttachments)
        .where(
          and(
            eq(outerHandleAttachments.serverId, input.serverId),
            eq(outerHandleAttachments.handleId, input.handleId),
            isNull(outerHandleAttachments.detachedReason),
          ),
        )
        .all()
      yield* database.db
        .update(outerHandles)
        .set({ endedReason: input.reason, goneAtMillis: input.atMillis })
        .where(
          and(
            eq(outerHandles.serverId, input.serverId),
            eq(outerHandles.handleId, input.handleId),
            isNull(outerHandles.goneAtMillis),
          ),
        )
        .run()
      yield* database.db
        .update(outerHandleAttachments)
        .set({ detachedReason: input.reason, endedListed: false })
        .where(
          and(
            eq(outerHandleAttachments.serverId, input.serverId),
            eq(outerHandleAttachments.handleId, input.handleId),
            isNull(outerHandleAttachments.detachedReason),
          ),
        )
        .run()
      return {
        closed: true,
        detachedTaskIds: attached.map((row) => row.taskId),
      }
    }),
    database,
  )
}

export function closeHandleIfNoHolders(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly handleId: string
    readonly reason: string
    readonly atMillis: number
  },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const open = yield* database.db
        .select({ handleId: outerHandles.handleId })
        .from(outerHandles)
        .where(
          and(
            eq(outerHandles.serverId, input.serverId),
            eq(outerHandles.handleId, input.handleId),
            isNull(outerHandles.goneAtMillis),
            isNull(outerHandles.endedReason),
          ),
        )
        .all()
      if (open.length === 0)
        return {
          closed: false,
          detachedTaskIds: [],
        } satisfies ClosedHandleOutcome
      const remaining = yield* database.db
        .select({ taskId: outerHandleAttachments.taskId })
        .from(outerHandleAttachments)
        .where(
          and(
            eq(outerHandleAttachments.serverId, input.serverId),
            eq(outerHandleAttachments.handleId, input.handleId),
            isNull(outerHandleAttachments.detachedReason),
          ),
        )
        .all()
      if (remaining.length > 0)
        return {
          closed: false,
          detachedTaskIds: [],
        } satisfies ClosedHandleOutcome
      yield* database.db
        .update(outerHandles)
        .set({ endedReason: input.reason, goneAtMillis: input.atMillis })
        .where(
          and(
            eq(outerHandles.serverId, input.serverId),
            eq(outerHandles.handleId, input.handleId),
            isNull(outerHandles.goneAtMillis),
          ),
        )
        .run()
      return { closed: true, detachedTaskIds: [] } satisfies ClosedHandleOutcome
    }),
    database,
  )
}

export function touchHandleAttachment(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly handleId: string
    readonly taskId: string
    readonly atMillis: number
  },
) {
  return database.db
    .update(outerHandleAttachments)
    .set({ usedAtMillis: input.atMillis })
    .where(
      and(
        eq(outerHandleAttachments.serverId, input.serverId),
        eq(outerHandleAttachments.handleId, input.handleId),
        eq(outerHandleAttachments.taskId, input.taskId),
      ),
    )
    .run()
    .pipe(Effect.asVoid)
}

export function liveHandlesOfServer(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly spaceIds?: ReadonlyArray<string>
  },
) {
  return database.db
    .select()
    .from(outerHandles)
    .where(
      and(
        eq(outerHandles.serverId, input.serverId),
        isNull(outerHandles.goneAtMillis),
        isNull(outerHandles.endedReason),
        ...(input.spaceIds === undefined
          ? []
          : [inArray(outerHandles.spaceId, [...input.spaceIds])]),
      ),
    )
    .all()
}

export function closeHandlesOfServerInSpace(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly spaceId: string
    readonly reason: string
    readonly atMillis: number
  },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const live = yield* database.db
        .select({ handleId: outerHandles.handleId })
        .from(outerHandles)
        .where(
          and(
            eq(outerHandles.serverId, input.serverId),
            eq(outerHandles.spaceId, input.spaceId),
            isNull(outerHandles.goneAtMillis),
          ),
        )
        .all()
      if (live.length === 0) return []
      const ids = live.map((row) => row.handleId)
      yield* database.db
        .update(outerHandles)
        .set({ endedReason: input.reason, goneAtMillis: input.atMillis })
        .where(
          and(
            eq(outerHandles.serverId, input.serverId),
            inArray(outerHandles.handleId, ids),
          ),
        )
        .run()
      yield* database.db
        .update(outerHandleAttachments)
        .set({ detachedReason: input.reason, endedListed: false })
        .where(
          and(
            eq(outerHandleAttachments.serverId, input.serverId),
            inArray(outerHandleAttachments.handleId, ids),
            isNull(outerHandleAttachments.detachedReason),
          ),
        )
        .run()
      return ids
    }),
    database,
  )
}

export function closeHandlesOfPluginInSpace(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly pluginId: string
    readonly spaceId: string
    readonly reason: string
    readonly atMillis: number
  },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const live = yield* database.db
        .select({
          serverId: outerHandles.serverId,
          handleId: outerHandles.handleId,
        })
        .from(outerHandles)
        .where(
          and(
            eq(outerHandles.pluginId, input.pluginId),
            eq(outerHandles.spaceId, input.spaceId),
            isNull(outerHandles.goneAtMillis),
          ),
        )
        .all()
      const closed: Array<ClosedPluginHandle> = []
      if (live.length === 0) return closed
      for (const row of live) {
        const attached = yield* database.db
          .select({ taskId: outerHandleAttachments.taskId })
          .from(outerHandleAttachments)
          .where(
            and(
              eq(outerHandleAttachments.serverId, row.serverId),
              eq(outerHandleAttachments.handleId, row.handleId),
              isNull(outerHandleAttachments.detachedReason),
            ),
          )
          .all()
        yield* database.db
          .update(outerHandles)
          .set({ endedReason: input.reason, goneAtMillis: input.atMillis })
          .where(
            and(
              eq(outerHandles.serverId, row.serverId),
              eq(outerHandles.handleId, row.handleId),
              isNull(outerHandles.goneAtMillis),
            ),
          )
          .run()
        yield* database.db
          .update(outerHandleAttachments)
          .set({ detachedReason: input.reason, endedListed: false })
          .where(
            and(
              eq(outerHandleAttachments.serverId, row.serverId),
              eq(outerHandleAttachments.handleId, row.handleId),
              isNull(outerHandleAttachments.detachedReason),
            ),
          )
          .run()
        closed.push({
          serverId: row.serverId,
          handleId: row.handleId,
          detachedTaskIds: attached.map((entry) => entry.taskId),
        })
      }
      return closed
    }),
    database,
  )
}
