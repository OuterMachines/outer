import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  OUTER_JOB_HANDLE_SERVER_ID,
  OUTER_PORT_HANDLE_SERVER_ID,
  OUTER_VM_HANDLE_SERVER_ID,
} from "@outer/gate/contracts/handles"
import { and, eq, inArray, isNotNull, isNull, notInArray } from "drizzle-orm"
import { Clock, Effect } from "effect"
import {
  outerHandleAttachments,
  outerHandles,
  outerPlaceServerHolders,
} from "#outer/database/handle-schema"

const BUILTIN_PLACE_SERVERS: ReadonlyArray<string> = [
  OUTER_VM_HANDLE_SERVER_ID,
  OUTER_PORT_HANDLE_SERVER_ID,
  OUTER_JOB_HANDLE_SERVER_ID,
]

export type PlaceHandleRow = {
  readonly taskId: string
  readonly spaceId: string
  readonly serverId: string
  readonly handleId: string
  readonly argument: string
  readonly listTool: string | null
  readonly wakeTool: string | null
  readonly placeKey: string
  readonly vm: string | null
  readonly mode: string | null
  readonly recordedAtMillis: number
  readonly releaseOn: "attempt_stop" | "task_end"
  readonly endedReason: string | null
  readonly endedListed: boolean
  readonly stopOwedWhy: string | null
}

function toPlaceHandleRow(row: {
  readonly handle: typeof outerHandles.$inferSelect
  readonly attachment: typeof outerHandleAttachments.$inferSelect
}): PlaceHandleRow | null {
  if (
    row.handle.locationKind !== "place" ||
    row.handle.placeKey === null ||
    row.handle.argument === null
  )
    return null
  return {
    taskId: row.attachment.taskId,
    spaceId: row.handle.spaceId,
    serverId: row.handle.serverId,
    handleId: row.handle.handleId,
    argument: row.handle.argument,
    listTool: row.handle.listTool,
    wakeTool: row.handle.wakeTool,
    placeKey: row.handle.placeKey,
    vm: row.handle.vm,
    mode: row.handle.mode,
    recordedAtMillis: row.attachment.attachedAtMillis,
    releaseOn: row.attachment.releaseOn,
    endedReason: row.attachment.detachedReason ?? row.handle.endedReason,
    endedListed: row.attachment.endedListed,
    stopOwedWhy: row.attachment.stopOwedWhy,
  }
}

export function placeHandlesOfTask(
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
        eq(outerHandles.locationKind, "place"),
        notInArray(outerHandles.serverId, [...BUILTIN_PLACE_SERVERS]),
      ),
    )
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap((row) => {
          const projected = toPlaceHandleRow(row)
          return projected === null ? [] : [projected]
        }),
      ),
    )
}

export function recordPlaceHandle(
  database: SqliteGatewayDatabaseService,
  row: Omit<PlaceHandleRow, "endedReason" | "endedListed" | "stopOwedWhy"> & {
    readonly personId?: string
    readonly pluginId?: string | null
    readonly kind?: string
    readonly label?: string | null
    readonly sharing?: "exclusive" | "subtree" | "space_person" | "space"
    readonly inherit?: "none" | "children"
    readonly destroyWhen?: "owner_ended" | "no_holders" | "explicit"
    readonly blocksSettle?: boolean
    readonly restricted?: boolean
  },
) {
  return Effect.gen(function* () {
    yield* database.db
      .insert(outerHandles)
      .values({
        serverId: row.serverId,
        handleId: row.handleId,
        pluginId: row.pluginId ?? null,
        kind: row.kind ?? row.argument,
        spaceId: row.spaceId,
        personId: row.personId ?? "",
        madeByTaskId: row.taskId,
        restricted: row.restricted ?? false,
        locationKind: "place",
        placeKey: row.placeKey,
        vm: row.vm,
        label: row.label ?? null,
        mode: row.mode,
        argument: row.argument,
        listTool: row.listTool,
        wakeTool: row.wakeTool,
        sharing: row.sharing ?? "exclusive",
        destroyWhen: row.destroyWhen ?? "owner_ended",
        blocksSettle: row.blocksSettle ?? false,
        metadataJson: null,
        createdAtMillis: row.recordedAtMillis,
        endedReason: null,
        goneAtMillis: null,
      })
      .onConflictDoNothing()
      .run()
    const bound = yield* database.db
      .select()
      .from(outerHandles)
      .where(
        and(
          eq(outerHandles.serverId, row.serverId),
          eq(outerHandles.handleId, row.handleId),
        ),
      )
      .get()
    if (
      !bound ||
      bound.locationKind !== "place" ||
      bound.spaceId !== row.spaceId ||
      bound.personId !== (row.personId ?? "") ||
      bound.madeByTaskId !== row.taskId ||
      bound.placeKey !== row.placeKey ||
      bound.vm !== row.vm ||
      bound.argument !== row.argument ||
      bound.endedReason !== null ||
      bound.goneAtMillis !== null
    )
      return false
    yield* database.db
      .insert(outerHandleAttachments)
      .values({
        serverId: row.serverId,
        handleId: row.handleId,
        taskId: row.taskId,
        role: "owner",
        inherit: row.inherit ?? "none",
        releaseOn: row.releaseOn,
        attachedAtMillis: row.recordedAtMillis,
        usedAtMillis: row.recordedAtMillis,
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
        set: { usedAtMillis: row.recordedAtMillis },
      })
      .run()
    const attachment = yield* database.db
      .select({ detached: outerHandleAttachments.detachedReason })
      .from(outerHandleAttachments)
      .where(
        and(
          eq(outerHandleAttachments.serverId, row.serverId),
          eq(outerHandleAttachments.handleId, row.handleId),
          eq(outerHandleAttachments.taskId, row.taskId),
        ),
      )
      .get()
    return attachment?.detached === null
  })
}

export function forgetPlaceHandlesIn(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly taskId: string
    readonly serverId: string
    readonly placeKey: string
  },
) {
  return Effect.gen(function* () {
    const matched = yield* database.db
      .select({ handleId: outerHandles.handleId })
      .from(outerHandles)
      .where(
        and(
          eq(outerHandles.serverId, input.serverId),
          eq(outerHandles.placeKey, input.placeKey),
          eq(outerHandles.locationKind, "place"),
        ),
      )
      .all()
    if (matched.length === 0) return
    const handleIds = matched.map((row) => row.handleId)
    yield* database.db
      .delete(outerHandleAttachments)
      .where(
        and(
          eq(outerHandleAttachments.taskId, input.taskId),
          eq(outerHandleAttachments.serverId, input.serverId),
          inArray(outerHandleAttachments.handleId, handleIds),
        ),
      )
      .run()
    for (const handleId of handleIds) {
      const remaining = yield* database.db
        .select({ taskId: outerHandleAttachments.taskId })
        .from(outerHandleAttachments)
        .where(
          and(
            eq(outerHandleAttachments.serverId, input.serverId),
            eq(outerHandleAttachments.handleId, handleId),
          ),
        )
        .all()
      if (remaining.length === 0)
        yield* database.db
          .delete(outerHandles)
          .where(
            and(
              eq(outerHandles.serverId, input.serverId),
              eq(outerHandles.handleId, handleId),
            ),
          )
          .run()
    }
  })
}

export function endPlaceHandlesOfServer(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly serverId: string
    readonly placeKey: string
    readonly spaceId: string
    readonly taskId: string | undefined
    readonly handleId?: string
    readonly reason: string
  },
) {
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const matched = yield* database.db
      .select({
        taskId: outerHandleAttachments.taskId,
        handleId: outerHandleAttachments.handleId,
        blocksSettle: outerHandles.blocksSettle,
      })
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
          eq(outerHandles.serverId, input.serverId),
          eq(outerHandles.placeKey, input.placeKey),
          eq(outerHandles.spaceId, input.spaceId),
          eq(outerHandles.locationKind, "place"),
          isNull(outerHandleAttachments.detachedReason),
          ...(input.handleId === undefined
            ? []
            : [eq(outerHandles.handleId, input.handleId)]),
          ...(input.taskId === undefined
            ? []
            : [eq(outerHandleAttachments.taskId, input.taskId)]),
        ),
      )
      .all()
    if (matched.length === 0) return []
    const handleIds = [...new Set(matched.map((row) => row.handleId))]
    yield* database.db
      .update(outerHandleAttachments)
      .set({ detachedReason: input.reason, endedListed: false })
      .where(
        and(
          eq(outerHandleAttachments.serverId, input.serverId),
          inArray(outerHandleAttachments.handleId, handleIds),
          isNull(outerHandleAttachments.detachedReason),
          ...(input.taskId === undefined
            ? []
            : [eq(outerHandleAttachments.taskId, input.taskId)]),
        ),
      )
      .run()
    if (input.taskId === undefined)
      yield* database.db
        .update(outerHandles)
        .set({ endedReason: input.reason, goneAtMillis: now })
        .where(
          and(
            eq(outerHandles.serverId, input.serverId),
            inArray(outerHandles.handleId, handleIds),
            isNull(outerHandles.endedReason),
          ),
        )
        .run()
    return matched
  })
}

export function owePlaceHandleStops(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly taskId: string
    readonly why: string
    readonly reason: string
  },
) {
  return Effect.gen(function* () {
    const matched = yield* database.db
      .select({
        serverId: outerHandleAttachments.serverId,
        handleId: outerHandleAttachments.handleId,
      })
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
          eq(outerHandleAttachments.taskId, input.taskId),
          eq(outerHandleAttachments.releaseOn, "attempt_stop"),
          eq(outerHandles.locationKind, "place"),
          notInArray(outerHandles.serverId, [...BUILTIN_PLACE_SERVERS]),
          isNull(outerHandleAttachments.detachedReason),
        ),
      )
      .all()
    for (const row of matched)
      yield* database.db
        .update(outerHandleAttachments)
        .set({
          detachedReason: input.reason,
          endedListed: false,
          stopOwedWhy: input.why,
        })
        .where(
          and(
            eq(outerHandleAttachments.taskId, input.taskId),
            eq(outerHandleAttachments.serverId, row.serverId),
            eq(outerHandleAttachments.handleId, row.handleId),
            isNull(outerHandleAttachments.detachedReason),
          ),
        )
        .run()
  })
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
    .update(outerHandleAttachments)
    .set({ stopOwedWhy: null })
    .where(
      and(
        eq(outerHandleAttachments.taskId, input.taskId),
        eq(outerHandleAttachments.serverId, input.serverId),
        inArray(outerHandleAttachments.handleId, [...input.handleIds]),
      ),
    )
    .run()
    .pipe(Effect.asVoid)
}

export function owedPlaceHandleStops(database: SqliteGatewayDatabaseService) {
  return database.db
    .selectDistinct({
      taskId: outerHandleAttachments.taskId,
      why: outerHandleAttachments.stopOwedWhy,
    })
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
        isNotNull(outerHandleAttachments.stopOwedWhy),
        eq(outerHandles.locationKind, "place"),
        notInArray(outerHandles.serverId, [...BUILTIN_PLACE_SERVERS]),
      ),
    )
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
    .selectDistinct({ taskId: outerHandleAttachments.taskId })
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
        eq(outerHandles.serverId, input.serverId),
        eq(outerHandles.placeKey, input.placeKey),
        eq(outerHandles.spaceId, input.spaceId),
        eq(outerHandles.locationKind, "place"),
        isNull(outerHandleAttachments.detachedReason),
        isNull(outerHandles.endedReason),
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
    .update(outerHandleAttachments)
    .set({ endedListed: true })
    .where(
      and(
        eq(outerHandleAttachments.taskId, input.taskId),
        eq(outerHandleAttachments.serverId, input.serverId),
        isNotNull(outerHandleAttachments.detachedReason),
      ),
    )
    .run()
    .pipe(Effect.asVoid)
}

export function taskIdsWithPlaceHandles(
  database: SqliteGatewayDatabaseService,
) {
  return database.db
    .selectDistinct({ taskId: outerHandleAttachments.taskId })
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
        eq(outerHandles.locationKind, "place"),
        notInArray(outerHandles.serverId, [...BUILTIN_PLACE_SERVERS]),
      ),
    )
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.taskId)))
}

export function wakeablePlaceHandles(database: SqliteGatewayDatabaseService) {
  return database.db
    .selectDistinct({
      taskId: outerHandleAttachments.taskId,
      serverId: outerHandles.serverId,
      placeKey: outerHandles.placeKey,
      wakeTool: outerHandles.wakeTool,
    })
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
        eq(outerHandles.locationKind, "place"),
        isNull(outerHandleAttachments.detachedReason),
        isNull(outerHandles.endedReason),
        isNull(outerHandles.vm),
        isNotNull(outerHandles.wakeTool),
        isNotNull(outerHandles.placeKey),
      ),
    )
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap((row) =>
          row.placeKey === null
            ? []
            : [
                {
                  taskId: row.taskId,
                  serverId: row.serverId,
                  placeKey: row.placeKey,
                  wakeTool: row.wakeTool,
                },
              ],
        ),
      ),
    )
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
        eq(outerHandles.serverId, input.serverId),
        eq(outerHandles.locationKind, "place"),
        inArray(outerHandles.handleId, [...input.handleIds]),
        inArray(outerHandles.spaceId, [...input.spaceIds]),
        isNull(outerHandleAttachments.detachedReason),
        isNull(outerHandles.endedReason),
      ),
    )
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap((row) => {
          const projected = toPlaceHandleRow(row)
          return projected === null ? [] : [projected]
        }),
      ),
    )
}

export function liveHandlesOfServerInSpace(
  database: SqliteGatewayDatabaseService,
  input: { readonly spaceId: string; readonly serverId: string },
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
        eq(outerHandles.spaceId, input.spaceId),
        eq(outerHandles.serverId, input.serverId),
        eq(outerHandles.locationKind, "place"),
        isNull(outerHandleAttachments.detachedReason),
        isNull(outerHandles.endedReason),
      ),
    )
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap((row) => {
          const projected = toPlaceHandleRow(row)
          return projected === null ? [] : [projected]
        }),
      ),
    )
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
