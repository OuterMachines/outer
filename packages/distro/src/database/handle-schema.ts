import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export const outerHandles = sqliteTable(
  "outer_handles",
  {
    serverId: text("server_id").notNull(),
    handleId: text("handle_id").notNull(),
    pluginId: text("plugin_id"),
    kind: text("kind").notNull(),
    spaceId: text("space_id").notNull(),
    personId: text("person_id").notNull(),
    madeByTaskId: text("made_by_task_id").notNull(),
    restricted: integer("restricted", { mode: "boolean" }).notNull(),
    locationKind: text("location_kind", {
      enum: ["place", "gateway"],
    }).notNull(),
    placeKey: text("place_key"),
    vm: text("vm"),
    label: text("label"),
    mode: text("mode"),
    argument: text("argument"),
    listTool: text("list_tool"),
    wakeTool: text("wake_tool"),
    sharing: text("sharing", {
      enum: ["exclusive", "subtree", "space_person", "space"],
    }).notNull(),
    destroyWhen: text("destroy_when", {
      enum: ["owner_ended", "no_holders", "explicit"],
    }).notNull(),
    blocksSettle: integer("blocks_settle", { mode: "boolean" }).notNull(),
    metadataJson: text("metadata_json"),
    createdAtMillis: integer("created_at_millis").notNull(),
    endedReason: text("ended_reason"),
    goneAtMillis: integer("gone_at_millis"),
  },
  (table) => [
    primaryKey({ columns: [table.serverId, table.handleId] }),
    index("outer_handles_space_kind_idx").on(table.spaceId, table.kind),
    index("outer_handles_server_place_idx").on(
      table.serverId,
      table.placeKey,
      table.spaceId,
    ),
    index("outer_handles_handle_id_idx").on(table.handleId),
    check(
      "outer_handles_location_kind_check",
      sql`${table.locationKind} IN ('place', 'gateway')`,
    ),
    check(
      "outer_handles_sharing_check",
      sql`${table.sharing} IN ('exclusive', 'subtree', 'space_person', 'space')`,
    ),
    check(
      "outer_handles_destroy_when_check",
      sql`${table.destroyWhen} IN ('owner_ended', 'no_holders', 'explicit')`,
    ),
  ],
)

export const outerHandleAttachments = sqliteTable(
  "outer_handle_attachments",
  {
    serverId: text("server_id").notNull(),
    handleId: text("handle_id").notNull(),
    taskId: text("task_id").notNull(),
    role: text("role", {
      enum: ["owner", "member", "use", "claim"],
    }).notNull(),
    inherit: text("inherit", { enum: ["none", "children"] }).notNull(),
    releaseOn: text("release_on", {
      enum: ["attempt_stop", "task_end"],
    }).notNull(),
    attachedAtMillis: integer("attached_at_millis").notNull(),
    usedAtMillis: integer("used_at_millis").notNull(),
    detachedReason: text("detached_reason"),
    stopOwedWhy: text("stop_owed_why"),
    endedListed: integer("ended_listed", { mode: "boolean" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.serverId, table.handleId, table.taskId] }),
    index("outer_handle_attachments_task_idx").on(table.taskId),
    check(
      "outer_handle_attachments_role_check",
      sql`${table.role} IN ('owner', 'member', 'use', 'claim')`,
    ),
    check(
      "outer_handle_attachments_inherit_check",
      sql`${table.inherit} IN ('none', 'children')`,
    ),
    check(
      "outer_handle_attachments_release_on_check",
      sql`${table.releaseOn} IN ('attempt_stop', 'task_end')`,
    ),
  ],
)

export const outerHandleNotices = sqliteTable(
  "outer_handle_notices",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull(),
    serverId: text("server_id").notNull(),
    handleId: text("handle_id").notNull(),
    attachedAtMillis: integer("attached_at_millis").notNull(),
    noticeKey: text("notice_key").notNull(),
    text: text("text").notNull(),
    mode: text("mode", { enum: ["trailer", "steer", "followUp"] }).notNull(),
    fallback: text("fallback", { enum: ["drop", "followUp"] }).notNull(),
    createdAtMillis: integer("created_at_millis").notNull(),
    claimedBy: text("claimed_by"),
    grantRevision: text("grant_revision"),
  },
  (table) => [
    index("outer_handle_notices_task_idx").on(
      table.taskId,
      table.claimedBy,
      table.mode,
    ),
    index("outer_handle_notices_outbox_idx").on(
      table.claimedBy,
      table.mode,
      table.createdAtMillis,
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

export const handleTables = {
  outerHandles,
  outerHandleAttachments,
  outerHandleNotices,
  outerPlaceServerHolders,
} as const
