import { sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

export const outerUsers = sqliteTable("outer_users", {
  id: text("id").primaryKey(),
  role: text("role").notNull(),
  status: text("status").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
})

export const outerUserPasswords = sqliteTable("outer_user_passwords", {
  userId: text("user_id").primaryKey(),
  password: text("password").notNull(),
  updatedAt: text("updated_at").notNull(),
})

export const outerAuthSessions = sqliteTable("outer_auth_sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  tokenId: text("token_id"),
  createdAt: text("created_at"),
  updatedAt: text("updated_at").notNull(),
})

export const outerUserAccessTokens = sqliteTable(
  "outer_user_access_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    runtimeInstanceId: text("runtime_instance_id"),
    status: text("status").notNull(),
    expiresAt: text("expires_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    lastUsedAt: text("last_used_at"),
    revokedAt: text("revoked_at"),
  },
  (table) => [uniqueIndex("idx_outer_uat_hash").on(table.tokenHash)],
)
