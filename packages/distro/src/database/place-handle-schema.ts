import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export const outerPlaceHandles = sqliteTable(
  "outer_place_handles",
  {
    taskId: text("task_id").notNull(),
    spaceId: text("space_id").notNull(),
    serverId: text("server_id").notNull(),
    handleId: text("handle_id").notNull(),
    argument: text("argument").notNull(),
    listTool: text("list_tool"),
    wakeTool: text("wake_tool"),
    placeKey: text("place_key").notNull(),
    vm: text("vm"),
    mode: text("mode"),
    recordedAtMillis: integer("recorded_at_millis").notNull(),
    endedReason: text("ended_reason"),
    endedListed: integer("ended_listed", { mode: "boolean" }).notNull(),
    stopOwedWhy: text("stop_owed_why"),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.serverId, table.handleId] }),
    index("outer_place_handles_server_idx").on(
      table.serverId,
      table.placeKey,
      table.spaceId,
    ),
  ],
)

export const outerPlaceServerHolders = sqliteTable(
  "outer_place_server_holders",
  {
    ownerKind: text("owner_kind").notNull(),
    ownerId: text("owner_id").notNull(),
    placeId: text("place_id").notNull(),
    serverKey: text("server_key").notNull(),
    spaceId: text("space_id").notNull(),
    processId: integer("process_id").notNull(),
    birthIdentity: text("birth_identity").notNull(),
    executable: text("executable").notNull(),
    words: text("words").notNull(),
    recordedAtMillis: integer("recorded_at_millis").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.ownerKind, table.ownerId, table.placeId, table.serverKey],
    }),
  ],
)

export const placeHandleTables = {
  outerPlaceHandles,
  outerPlaceServerHolders,
} as const
