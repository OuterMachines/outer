import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const outerPlaceJoinTokens = sqliteTable(
  "outer_place_join_tokens",
  {
    tokenId: text("token_id").primaryKey(),
    spaceId: text("space_id").notNull(),
    personId: text("person_id").notNull(),
    secretHash: text("secret_hash").notNull(),
    address: text("address").notNull(),
    usesAllowed: integer("uses_allowed"),
    usesSpent: integer("uses_spent").notNull(),
    madeAtMillis: integer("made_at_millis").notNull(),
    expiresAtMillis: integer("expires_at_millis").notNull(),
    revokedAtMillis: integer("revoked_at_millis"),
  },
  (table) => [
    uniqueIndex("outer_place_join_tokens_secret_idx").on(table.secretHash),
    index("outer_place_join_tokens_space_idx").on(table.spaceId),
    check(
      "outer_place_join_tokens_uses_check",
      sql`${table.usesAllowed} IS NULL OR ${table.usesAllowed} >= 1`,
    ),
  ],
)

export const outerJoinedPlaces = sqliteTable(
  "outer_joined_places",
  {
    instanceId: text("instance_id").primaryKey(),
    tokenId: text("token_id").notNull(),
    spaceId: text("space_id").notNull(),
    placeId: text("place_id").notNull(),
    name: text("name").notNull(),
    labelsJson: text("labels_json").notNull(),
    platform: text("platform", { enum: ["linux", "macos"] }).notNull(),
    architecture: text("architecture", { enum: ["arm64", "x64"] }).notNull(),
    asRoot: integer("as_root", { mode: "boolean" }).notNull(),
    workspaceRoot: text("workspace_root").notNull(),
    ephemeral: integer("ephemeral", { mode: "boolean" }).notNull(),
    credentialHash: text("credential_hash").notNull(),
    fenceJson: text("fence_json").notNull(),
    state: text("state", { enum: ["running", "away", "gone"] }).notNull(),
    joinedAtMillis: integer("joined_at_millis").notNull(),
    seenAtMillis: integer("seen_at_millis").notNull(),
    goneAtMillis: integer("gone_at_millis"),
    goneReason: text("gone_reason"),
  },
  (table) => [
    uniqueIndex("outer_joined_places_place_idx").on(table.placeId),
    uniqueIndex("outer_joined_places_credential_idx").on(table.credentialHash),
    index("outer_joined_places_token_idx").on(table.tokenId),
    index("outer_joined_places_space_idx").on(table.spaceId),
    check(
      "outer_joined_places_state_check",
      sql`${table.state} IN ('running', 'away', 'gone')`,
    ),
    check(
      "outer_joined_places_platform_check",
      sql`${table.platform} IN ('linux', 'macos')`,
    ),
    check(
      "outer_joined_places_architecture_check",
      sql`${table.architecture} IN ('arm64', 'x64')`,
    ),
  ],
)

export const outerPlaceJoinListeners = sqliteTable(
  "outer_place_join_listeners",
  {
    host: text("host").primaryKey(),
    port: integer("port").notNull(),
    defaultPort: integer("default_port", { mode: "boolean" }).notNull(),
    chosenAtMillis: integer("chosen_at_millis").notNull(),
  },
  (table) => [
    check(
      "outer_place_join_listeners_port_check",
      sql`${table.port} >= 1 AND ${table.port} <= 65535`,
    ),
  ],
)

export const outerPlaceSessionEpochs = sqliteTable(
  "outer_place_session_epochs",
  {
    scope: text("scope").primaryKey(),
    epoch: integer("epoch").notNull(),
  },
  (table) => [
    check("outer_place_session_epochs_epoch_check", sql`${table.epoch} >= 1`),
  ],
)

export const outerJoinedPlaceSessions = sqliteTable(
  "outer_joined_place_sessions",
  {
    processId: text("process_id").primaryKey(),
    instanceId: text("instance_id").notNull(),
    taskId: text("task_id").notNull(),
    targetsJson: text("targets_json").notNull(),
    openedAtMillis: integer("opened_at_millis").notNull(),
  },
  (table) => [
    index("outer_joined_place_sessions_instance_idx").on(table.instanceId),
  ],
)

export const outerPlaceInstances = sqliteTable(
  "outer_place_instances",
  {
    instanceId: text("instance_id").primaryKey(),
    credentialHash: text("credential_hash").notNull(),
    fenceJson: text("fence_json").notNull(),
    folder: text("folder").notNull(),
    executablePath: text("executable_path").notNull(),
    instanceKey: text("instance_key"),
    processId: integer("process_id"),
    birthIdentity: text("birth_identity"),
    state: text("state", {
      enum: ["starting", "running", "away", "gone"],
    }).notNull(),
    madeAtMillis: integer("made_at_millis").notNull(),
    seenAtMillis: integer("seen_at_millis").notNull(),
    goneAtMillis: integer("gone_at_millis"),
    goneReason: text("gone_reason"),
  },
  (table) => [
    uniqueIndex("outer_place_instances_credential_idx").on(
      table.credentialHash,
    ),
    index("outer_place_instances_state_idx").on(table.state),
    check(
      "outer_place_instances_state_check",
      sql`${table.state} IN ('starting', 'running', 'away', 'gone')`,
    ),
  ],
)

export const outerPlaceProcesses = sqliteTable(
  "outer_place_processes",
  {
    instanceId: text("instance_id").notNull(),
    processRef: text("process_ref").notNull(),
    role: text("role", {
      enum: [
        "runner",
        "command-host",
        "command",
        "tool-server",
        "bridge",
        "other",
      ],
    }).notNull(),
    withinRef: text("within_ref"),
    taskId: text("task_id"),
    attemptId: text("attempt_id"),
    toolCallId: text("tool_call_id"),
    placeId: text("place_id"),
    command: text("command"),
    serverKey: text("server_key"),
    startedAtMillis: integer("started_at_millis").notNull(),
    state: text("state", {
      enum: ["running", "jobs", "exited", "ended"],
    }).notNull(),
    exitJson: text("exit_json"),
    endedReason: text("ended_reason"),
    delivery: text("delivery", { enum: ["note", "promised", "message"] }),
  },
  (table) => [
    primaryKey({ columns: [table.instanceId, table.processRef] }),
    index("outer_place_processes_task_idx").on(table.taskId, table.toolCallId),
    check(
      "outer_place_processes_role_check",
      sql`${table.role} IN ('runner', 'command-host', 'command', 'tool-server', 'bridge', 'other')`,
    ),
    check(
      "outer_place_processes_state_check",
      sql`${table.state} IN ('running', 'jobs', 'exited', 'ended')`,
    ),
    check(
      "outer_place_processes_delivery_check",
      sql`${table.delivery} IS NULL OR ${table.delivery} IN ('note', 'promised', 'message')`,
    ),
  ],
)

export const outerPlaceRelays = sqliteTable(
  "outer_place_relays",
  {
    relayId: text("relay_id").primaryKey(),
    instanceId: text("instance_id").notNull(),
    port: integer("port").notNull(),
    socketPath: text("socket_path"),
    madeAtMillis: integer("made_at_millis").notNull(),
  },
  (table) => [index("outer_place_relays_instance_idx").on(table.instanceId)],
)

export const outerPlaceRelayLaunches = sqliteTable(
  "outer_place_relay_launches",
  {
    launchId: text("launch_id").primaryKey(),
    relayId: text("relay_id").notNull(),
    taskId: text("task_id").notNull(),
    sealed: text("sealed").notNull(),
    restoreJson: text("restore_json").notNull(),
    madeAtMillis: integer("made_at_millis").notNull(),
  },
  (table) => [index("outer_place_relay_launches_relay_idx").on(table.relayId)],
)

export const outerPlaceExecLaunches = sqliteTable(
  "outer_place_exec_launches",
  {
    launchId: text("launch_id").primaryKey(),
    instanceId: text("instance_id").notNull(),
    taskId: text("task_id").notNull(),
    launchKey: text("launch_key").notNull(),
    sealed: text("sealed").notNull(),
    restoreJson: text("restore_json").notNull(),
    madeAtMillis: integer("made_at_millis").notNull(),
  },
  (table) => [
    index("outer_place_exec_launches_instance_idx").on(
      table.instanceId,
      table.taskId,
      table.launchKey,
    ),
  ],
)

export const outerDeclaredJobs = sqliteTable(
  "outer_declared_jobs",
  {
    side: text("side", { enum: ["holder", "worker"] }).notNull(),
    id: text("id").notNull(),
    principalId: text("person_id").notNull(),
    principalKind: text("principal_kind", {
      enum: ["context_identity", "collective"],
    })
      .notNull()
      .default("context_identity"),
    spaceId: text("space_id").notNull(),
    taskId: text("task_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    operationId: text("operation_id").notNull(),
    origin: text("origin").notNull(),
    executor: text("executor").notNull(),
    placeId: text("place_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    requestJson: text("request_json").notNull(),
    accessJson: text("access_json").notNull(),
    startEntry: text("start_entry"),
    startedAt: integer("started_at"),
    actorId: text("actor_id"),
    state: text("state"),
    revision: integer("revision").notNull(),
    receiptJson: text("receipt_json"),
    commandResultJson: text("command_result_json"),
    physicalJson: text("physical_json"),
    canceledAt: integer("canceled_at"),
    updatedAt: integer("updated_at").notNull(),
  },
  (row) => [
    primaryKey({ columns: [row.side, row.id] }),
    index("outer_declared_jobs_owner_idx").on(row.side, row.taskId, row.state),
    index("outer_declared_jobs_state_idx").on(row.side, row.state),
    uniqueIndex("outer_declared_jobs_operation_idx").on(
      row.side,
      row.principalKind,
      row.principalId,
      row.spaceId,
      row.taskId,
      row.attemptId,
      row.operationId,
    ),
    index("outer_declared_jobs_task_idx").on(
      row.principalKind,
      row.principalId,
      row.taskId,
    ),
  ],
)

export const outerHostedPlaceReceipts = sqliteTable(
  "outer_hosted_place_receipts",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull(),
    origin: text("origin").notNull(),
    taskId: text("task_id").notNull(),
    placeId: text("place_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    requestDigest: text("request_digest").notNull(),
    admittedAt: integer("admitted_at").notNull(),
    completedAt: integer("completed_at"),
    resultJson: text("result_json"),
  },
  (row) => [
    index("outer_hosted_place_receipts_task_idx").on(
      row.personId,
      row.taskId,
      row.placeId,
    ),
  ],
)

export const outerTaskContinuity = sqliteTable(
  "outer_task_continuity",
  {
    ownerId: text("owner_id").notNull(),
    spaceId: text("space_id").notNull(),
    taskId: text("task_id").notNull(),
    localBirth: text("local_birth"),
    selectedPlace: text("selected_place"),
    selectedComputer: text("selected_computer"),
    reason: text("reason"),
    needsReview: integer("needs_review", { mode: "boolean" }).notNull(),
    cancellationPending: integer("cancellation_pending", {
      mode: "boolean",
    }).notNull(),
  },
  (row) => [primaryKey({ columns: [row.ownerId, row.taskId] })],
)

export const outerPendingPlaceClosures = sqliteTable(
  "outer_pending_place_closures",
  {
    ownerId: text("owner_id").notNull(),
    taskId: text("task_id").notNull(),
    computerId: text("computer_id").notNull(),
    placeId: text("place_id").notNull(),
  },
  (row) => [
    primaryKey({
      columns: [row.ownerId, row.taskId, row.computerId, row.placeId],
    }),
  ],
)

export const joinedPlaceTables = {
  outerPendingPlaceClosures,
  outerHostedPlaceReceipts,
  outerDeclaredJobs,
  outerTaskContinuity,
  outerPlaceJoinTokens,
  outerJoinedPlaces,
  outerPlaceJoinListeners,
  outerPlaceSessionEpochs,
  outerJoinedPlaceSessions,
  outerPlaceInstances,
  outerPlaceProcesses,
  outerPlaceRelays,
  outerPlaceRelayLaunches,
  outerPlaceExecLaunches,
} as const
