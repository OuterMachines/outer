import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"
import {
  outerAuthSessions,
  outerUserAccessTokens,
  outerUserPasswords,
  outerUsers,
} from "#outer/database/sign-in-schema"

export const outerServerSettings = sqliteTable("outer_server_settings", {
  id: text("id").primaryKey(),
  name: text("name"),
  selfSignupEnabled: integer("self_signup_enabled").notNull().default(0),
  setupCompletedAt: text("setup_completed_at"),
  hostOwnerPersonId: text("host_owner_person_id"),
})

export const outerRuntimeAuthTokens = sqliteTable(
  "outer_runtime_auth_tokens",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    runtimeInstanceId: text("runtime_instance_id"),
    leasedByTokenId: text("leased_by_token_id"),
    status: text("status").notNull(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    lastUsedAt: text("last_used_at"),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    uniqueIndex("idx_outer_rt_hash").on(table.tokenHash),
    index("idx_outer_rt_leased_by").on(table.leasedByTokenId),
  ],
)

export const outerAppPairRequests = sqliteTable("outer_app_pair_requests", {
  id: text("id").primaryKey(),
  personId: text("person_id"),
  tenantId: text("tenant_id"),
  appId: text("app_id").notNull(),
  appName: text("app_name").notNull(),
  appVersion: text("app_version"),
  deviceName: text("device_name"),
  requestedScopesJson: text("requested_scopes_json").notNull(),
  requestedSpacesJson: text("requested_spaces_json").notNull(),
  approvedScopesJson: text("approved_scopes_json").notNull(),
  approvedSpaceIdsJson: text("approved_space_ids_json").notNull(),
  approvedSpacesToMakeJson: text("approved_spaces_to_make_json").notNull(),
  status: text("status").notNull(),
  connectionId: text("connection_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  resolvedAt: text("resolved_at"),
})

export const outerAppConnections = sqliteTable(
  "outer_app_connections",
  {
    id: text("id").primaryKey(),
    credentialAuthorityGeneration: integer("credential_authority_generation")
      .notNull()
      .default(1),
    personId: text("person_id").notNull(),
    tenantId: text("tenant_id"),
    appId: text("app_id").notNull(),
    name: text("name").notNull(),
    appVersion: text("app_version"),
    deviceName: text("device_name"),
    scopesJson: text("scopes_json").notNull(),
    spaceIdsJson: text("space_ids_json").notNull(),
    spacesToMakeJson: text("spaces_to_make_json").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    revokedAt: text("revoked_at"),
    lastUsedAt: text("last_used_at"),
    token: text("token").notNull(),
    pairedDevice: integer("paired_device", { mode: "boolean" })
      .notNull()
      .default(false),
  },
  (table) => [
    index("outer_app_connections_token_idx").on(table.token),
    index("outer_app_connections_person_idx").on(table.personId),
  ],
)

export const outerAppEventTypes = sqliteTable("outer_app_event_types", {
  id: text("id").primaryKey(),
  eventTypeJson: text("event_type_json").notNull(),
  createdAt: text("created_at").notNull(),
})

export const outerComputerPairRequests = sqliteTable(
  "outer_computer_pair_requests",
  {
    id: text("id").primaryKey(),
    requesterComputerId: text("requester_computer_id").notNull(),
    requesterComputerJson: text("requester_computer_json").notNull(),
    requesterKeyId: text("requester_key_id").notNull(),
    requesterPublicKey: text("requester_public_key").notNull(),
    requesterRecipientKey: text("requester_recipient_key").notNull(),
    requesterGatewayUrl: text("requester_gateway_url"),
    machineIdHash: text("machine_id_hash"),
    status: text("status").notNull(),
    approvedPairId: text("approved_pair_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    resolvedAt: text("resolved_at"),
  },
  (table) => [
    index("idx_outer_computer_pair_requests_requester").on(
      table.requesterComputerId,
    ),
  ],
)

export const outerDevicePairings = sqliteTable(
  "outer_device_pairings",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull(),
    kind: text("kind").notNull(),
    codeHash: text("code_hash").notNull(),
    status: text("status").notNull(),
    wrongGuesses: integer("wrong_guesses").notNull().default(0),
    addedKind: text("added_kind"),
    addedId: text("added_id"),
    addedName: text("added_name"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
  },
  (table) => [
    index("idx_outer_device_pairings_code").on(table.codeHash),
    index("idx_outer_device_pairings_person").on(
      table.personId,
      table.kind,
      table.status,
    ),
    check(
      "outer_device_pairings_kind_check",
      sql`${table.kind} IN ('client', 'computer')`,
    ),
    check(
      "outer_device_pairings_status_check",
      sql`${table.status} IN ('waiting', 'used', 'expired', 'replaced', 'spent')`,
    ),
    check(
      "outer_device_pairings_wrong_guesses_check",
      sql`${table.wrongGuesses} >= 0`,
    ),
    check(
      "outer_device_pairings_added_check",
      sql`(${table.status} = 'used') = (${table.addedId} IS NOT NULL AND ${table.addedKind} IS NOT NULL AND ${table.addedName} IS NOT NULL AND ${table.usedAt} IS NOT NULL)`,
    ),
  ],
)

export const outerPairedComputers = sqliteTable(
  "outer_paired_computers",
  {
    pairId: text("pair_id").primaryKey(),
    personId: text("person_id").notNull(),
    peerComputerId: text("peer_computer_id").notNull(),
    peerComputerJson: text("peer_computer_json").notNull(),
    peerKeyId: text("peer_key_id").notNull(),
    peerPublicKey: text("peer_public_key").notNull(),
    peerRecipientKey: text("peer_recipient_key").notNull(),
    peerGatewayUrl: text("peer_gateway_url"),
    peerPointerJson: text("peer_pointer_json"),
    peerAddressesJson: text("peer_addresses_json"),
    machineIdHash: text("machine_id_hash"),
    approval: text("approval").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    index("idx_outer_paired_computers_user_peer").on(
      table.personId,
      table.peerComputerId,
    ),
  ],
)

export const outerAccountInvites = sqliteTable(
  "outer_account_invites",
  {
    id: text("id").primaryKey(),
    invitedByPersonId: text("invited_by_person_id").notNull(),
    codeHash: text("code_hash").notNull(),
    status: text("status").notNull(),
    wrongGuesses: integer("wrong_guesses").notNull().default(0),
    joinedPersonId: text("joined_person_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
  },
  (table) => [
    index("idx_outer_account_invites_code").on(table.codeHash),
    index("idx_outer_account_invites_status").on(table.status, table.expiresAt),
    check(
      "outer_account_invites_status_check",
      sql`${table.status} IN ('waiting', 'used', 'spent')`,
    ),
    check(
      "outer_account_invites_wrong_guesses_check",
      sql`${table.wrongGuesses} >= 0`,
    ),
    check(
      "outer_account_invites_used_check",
      sql`(${table.status} = 'used') = (${table.usedAt} IS NOT NULL)`,
    ),
  ],
)

export const outerPluginAccounts = sqliteTable(
  "outer_plugin_accounts",
  {
    accountId: text("account_id").notNull().primaryKey(),
    personId: text("person_id").notNull(),
    pluginId: text("plugin_id").notNull(),
    identity: text("identity").notNull(),
    label: text("label").notNull(),
    kindId: text("method_id").notNull(),
    secretName: text("secret_name").notNull(),
    scopesJson: text("scopes_json").notNull(),
    isDefault: integer("is_default").notNull().default(0),
    egressOnly: integer("egress_only").notNull().default(0),
    problem: text("problem"),
    providerId: text("provider_id"),
    family: text("family").notNull(),
    credentialType: text("credential_type"),
    version: integer("version").notNull().default(1),
    custody: text("custody").notNull().default("vault"),
    lentBy: text("lent_by"),
    importSource: text("import_source"),
    receivedFrom: text("received_from"),
    carriedFrom: text("carried_from"),
    peerLoginId: text("peer_login_id"),
    commitName: text("commit_name"),
    commitEmail: text("commit_email"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_outer_plugin_accounts_person").on(
      table.personId,
      table.pluginId,
    ),
    index("idx_outer_plugin_accounts_family").on(table.personId, table.family),
    uniqueIndex("idx_outer_plugin_accounts_default")
      .on(table.personId, table.family)
      .where(sql`${table.isDefault} = 1`),
    check(
      "outer_plugin_accounts_default_check",
      sql`${table.isDefault} IN (0, 1)`,
    ),
    check(
      "outer_plugin_accounts_egress_only_check",
      sql`${table.egressOnly} IN (0, 1)`,
    ),
    check(
      "outer_plugin_accounts_custody_check",
      sql`${table.custody} IN ('vault', 'computer', 'lent')`,
    ),
    index("idx_outer_plugin_accounts_provider").on(
      table.personId,
      table.providerId,
    ),
  ],
)

export const outerPluginAccountRemovals = sqliteTable(
  "outer_plugin_account_removals",
  {
    accountId: text("account_id").primaryKey().notNull(),
    personId: text("person_id").notNull(),
    version: integer("version").notNull(),
    removedAt: text("removed_at").notNull(),
  },
  (table) => [
    index("idx_outer_plugin_account_removals_person").on(table.personId),
  ],
)

const userAuthTables = {
  outerUsers,
  outerUserPasswords,
  outerServerSettings,
  outerAuthSessions,
  outerUserAccessTokens,
  outerRuntimeAuthTokens,
  outerAccountInvites,
  outerPluginAccounts,
  outerPluginAccountRemovals,
} as const

const appAuthTables = {
  outerAppPairRequests,
  outerAppConnections,
  outerAppEventTypes,
} as const

const computerPairingTables = {
  outerComputerPairRequests,
  outerPairedComputers,
  outerDevicePairings,
} as const

const userAuthCurrentSchemaModule = currentSchemaModuleFromDrizzleTables({
  id: "identity.user-auth",
  owner: "@outer/distro/identity",
  tables: Object.values(userAuthTables),
})

const appAuthCurrentSchemaModule = currentSchemaModuleFromDrizzleTables({
  id: "identity.app-auth",
  owner: "@outer/distro/identity",
  tables: Object.values(appAuthTables),
})

const computerPairingCurrentSchemaModule = currentSchemaModuleFromDrizzleTables(
  {
    id: "identity.computer-pairing",
    owner: "@outer/distro/identity",
    tables: Object.values(computerPairingTables),
  },
)

export const identityAuthCurrentSchemaModules = [
  userAuthCurrentSchemaModule,
  appAuthCurrentSchemaModule,
  computerPairingCurrentSchemaModule,
] as const
