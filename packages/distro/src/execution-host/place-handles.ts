import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerPlaceHandles,
  outerPlaceServerHolders,
} from "#outer/database/place-handle-schema"

export type PlaceHandleRow = typeof outerPlaceHandles.$inferSelect

export function placeHandlesOfTask(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select()
    .from(outerPlaceHandles)
    .where(eq(outerPlaceHandles.taskId, taskId))
    .all()
}

export function recordPlaceHandle(
  database: SqliteGatewayDatabaseService,
  row: Omit<PlaceHandleRow, "endedReason" | "endedListed" | "stopOwedWhy">,
) {
  return database.db
    .insert(outerPlaceHandles)
    .values({
      ...row,
      endedReason: null,
      endedListed: false,
      stopOwedWhy: null,
    })
    .onConflictDoUpdate({
      target: [
        outerPlaceHandles.taskId,
        outerPlaceHandles.serverId,
        outerPlaceHandles.handleId,
      ],
      set: {
        spaceId: row.spaceId,
        argument: row.argument,
        listTool: row.listTool,
        wakeTool: row.wakeTool,
        placeKey: row.placeKey,
        vm: row.vm,
        mode: row.mode,
        recordedAtMillis: row.recordedAtMillis,
        endedReason: null,
        endedListed: false,
        stopOwedWhy: null,
      },
    })
    .run()
    .pipe(Effect.asVoid)
}

export function forgetPlaceHandlesIn(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly taskId: string
    readonly serverId: string
    readonly placeKey: string
  },
) {
  return database.db
    .delete(outerPlaceHandles)
    .where(
      and(
        eq(outerPlaceHandles.taskId, input.taskId),
        eq(outerPlaceHandles.serverId, input.serverId),
        eq(outerPlaceHandles.placeKey, input.placeKey),
      ),
    )
    .run()
    .pipe(Effect.asVoid)
}

export function endPlaceHandlesOfServer(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly placeKey: string
    readonly spaceId: string
    readonly taskId: string | undefined
    readonly reason: string
  },
) {
  return database.db
    .update(outerPlaceHandles)
    .set({ endedReason: input.reason, endedListed: false })
    .where(
      and(
        eq(outerPlaceHandles.serverId, input.serverId),
        eq(outerPlaceHandles.placeKey, input.placeKey),
        eq(outerPlaceHandles.spaceId, input.spaceId),
        isNull(outerPlaceHandles.endedReason),
        ...(input.taskId === undefined
          ? []
          : [eq(outerPlaceHandles.taskId, input.taskId)]),
      ),
    )
    .returning({
      taskId: outerPlaceHandles.taskId,
      handleId: outerPlaceHandles.handleId,
    })
    .all()
}

export function owePlaceHandleStops(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly taskId: string
    readonly why: string
    readonly reason: string
  },
) {
  return database.db
    .update(outerPlaceHandles)
    .set({
      endedReason: input.reason,
      endedListed: false,
      stopOwedWhy: input.why,
    })
    .where(
      and(
        eq(outerPlaceHandles.taskId, input.taskId),
        isNull(outerPlaceHandles.endedReason),
      ),
    )
    .run()
    .pipe(Effect.asVoid)
}

export function placeHandleStopsDelivered(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly taskId: string
    readonly serverId: string
    readonly handleIds: ReadonlyArray<string>
  },
) {
  return database.db
    .update(outerPlaceHandles)
    .set({ stopOwedWhy: null })
    .where(
      and(
        eq(outerPlaceHandles.taskId, input.taskId),
        eq(outerPlaceHandles.serverId, input.serverId),
        inArray(outerPlaceHandles.handleId, [...input.handleIds]),
      ),
    )
    .run()
    .pipe(Effect.asVoid)
}

export function owedPlaceHandleStops(database: SqliteGatewayDatabaseService) {
  return database.db
    .selectDistinct({
      taskId: outerPlaceHandles.taskId,
      why: outerPlaceHandles.stopOwedWhy,
    })
    .from(outerPlaceHandles)
    .where(isNotNull(outerPlaceHandles.stopOwedWhy))
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap((row) =>
          row.why === null ? [] : [{ taskId: row.taskId, why: row.why }],
        ),
      ),
    )
}

export function livePlaceHandleHolders(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly placeKey: string
    readonly spaceId: string
  },
) {
  return database.db
    .selectDistinct({ taskId: outerPlaceHandles.taskId })
    .from(outerPlaceHandles)
    .where(
      and(
        eq(outerPlaceHandles.serverId, input.serverId),
        eq(outerPlaceHandles.placeKey, input.placeKey),
        eq(outerPlaceHandles.spaceId, input.spaceId),
        isNull(outerPlaceHandles.endedReason),
      ),
    )
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.taskId)))
}

export function markEndedPlaceHandlesListed(
  database: SqliteGatewayDatabaseService,
  input: { readonly taskId: string; readonly serverId: string },
) {
  return database.db
    .update(outerPlaceHandles)
    .set({ endedListed: true })
    .where(
      and(
        eq(outerPlaceHandles.taskId, input.taskId),
        eq(outerPlaceHandles.serverId, input.serverId),
        isNotNull(outerPlaceHandles.endedReason),
      ),
    )
    .run()
    .pipe(Effect.asVoid)
}

export function taskIdsWithPlaceHandles(
  database: SqliteGatewayDatabaseService,
) {
  return database.db
    .selectDistinct({ taskId: outerPlaceHandles.taskId })
    .from(outerPlaceHandles)
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.taskId)))
}

export function wakeablePlaceHandles(database: SqliteGatewayDatabaseService) {
  return database.db
    .selectDistinct({
      taskId: outerPlaceHandles.taskId,
      serverId: outerPlaceHandles.serverId,
      placeKey: outerPlaceHandles.placeKey,
      wakeTool: outerPlaceHandles.wakeTool,
    })
    .from(outerPlaceHandles)
    .where(
      and(
        isNull(outerPlaceHandles.endedReason),
        isNull(outerPlaceHandles.vm),
        isNotNull(outerPlaceHandles.wakeTool),
      ),
    )
    .all()
}

export type PlaceServerHolderRow = typeof outerPlaceServerHolders.$inferSelect

export type PlaceServerHolderKey = Pick<
  PlaceServerHolderRow,
  "ownerKind" | "ownerId" | "placeId" | "serverKey"
>

const holderIs = (key: PlaceServerHolderKey) =>
  and(
    eq(outerPlaceServerHolders.ownerKind, key.ownerKind),
    eq(outerPlaceServerHolders.ownerId, key.ownerId),
    eq(outerPlaceServerHolders.placeId, key.placeId),
    eq(outerPlaceServerHolders.serverKey, key.serverKey),
  )

export function placeServerHolderOf(
  database: SqliteGatewayDatabaseService,
  key: PlaceServerHolderKey,
) {
  return database.db
    .select()
    .from(outerPlaceServerHolders)
    .where(holderIs(key))
    .all()
    .pipe(Effect.map((rows) => rows[0]))
}

export function recordPlaceServerHolder(
  database: SqliteGatewayDatabaseService,
  row: PlaceServerHolderRow,
) {
  return database.db
    .insert(outerPlaceServerHolders)
    .values(row)
    .onConflictDoUpdate({
      target: [
        outerPlaceServerHolders.ownerKind,
        outerPlaceServerHolders.ownerId,
        outerPlaceServerHolders.placeId,
        outerPlaceServerHolders.serverKey,
      ],
      set: {
        spaceId: row.spaceId,
        processId: row.processId,
        birthIdentity: row.birthIdentity,
        executable: row.executable,
        words: row.words,
        recordedAtMillis: row.recordedAtMillis,
      },
    })
    .run()
    .pipe(Effect.asVoid)
}

export function forgetPlaceServerHolder(
  database: SqliteGatewayDatabaseService,
  key: PlaceServerHolderKey,
) {
  return database.db
    .delete(outerPlaceServerHolders)
    .where(holderIs(key))
    .run()
    .pipe(Effect.asVoid)
}

export function forgetTaskPlaceServerHolders(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .delete(outerPlaceServerHolders)
    .where(
      and(
        eq(outerPlaceServerHolders.ownerKind, "task"),
        eq(outerPlaceServerHolders.ownerId, taskId),
      ),
    )
    .run()
    .pipe(Effect.asVoid)
}

export function liveHandlesNamed(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly handleIds: ReadonlyArray<string>
    readonly spaceIds: ReadonlyArray<string>
  },
) {
  return database.db
    .select()
    .from(outerPlaceHandles)
    .where(
      and(
        eq(outerPlaceHandles.serverId, input.serverId),
        inArray(outerPlaceHandles.handleId, [...input.handleIds]),
        inArray(outerPlaceHandles.spaceId, [...input.spaceIds]),
        isNull(outerPlaceHandles.endedReason),
      ),
    )
    .all()
}

export function liveHandlesOfServerInSpace(
  database: SqliteGatewayDatabaseService,
  input: { readonly spaceId: string; readonly serverId: string },
) {
  return database.db
    .select()
    .from(outerPlaceHandles)
    .where(
      and(
        eq(outerPlaceHandles.spaceId, input.spaceId),
        eq(outerPlaceHandles.serverId, input.serverId),
        isNull(outerPlaceHandles.endedReason),
      ),
    )
    .all()
}

export function placeServerHoldersOfTaskPlace(
  database: SqliteGatewayDatabaseService,
  input: { readonly taskId: string; readonly placeId: string },
) {
  return database.db
    .select({
      serverKey: outerPlaceServerHolders.serverKey,
      processId: outerPlaceServerHolders.processId,
      birthIdentity: outerPlaceServerHolders.birthIdentity,
    })
    .from(outerPlaceServerHolders)
    .where(
      and(
        eq(outerPlaceServerHolders.ownerKind, "task"),
        eq(outerPlaceServerHolders.ownerId, input.taskId),
        eq(outerPlaceServerHolders.placeId, input.placeId),
      ),
    )
    .all()
}

export function placeServerHolders(database: SqliteGatewayDatabaseService) {
  return database.db.select().from(outerPlaceServerHolders).all()
}

export function placeServerHolderProcesses(
  database: SqliteGatewayDatabaseService,
) {
  return database.db
    .select({
      processId: outerPlaceServerHolders.processId,
      birthIdentity: outerPlaceServerHolders.birthIdentity,
    })
    .from(outerPlaceServerHolders)
    .all()
}

export function placeServerHolderExecutables(
  database: SqliteGatewayDatabaseService,
) {
  return database.db
    .selectDistinct({ executable: outerPlaceServerHolders.executable })
    .from(outerPlaceServerHolders)
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.executable)))
}
