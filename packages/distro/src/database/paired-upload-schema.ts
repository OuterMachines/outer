import { sql } from "drizzle-orm"
import {
  check,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const pairedUploads = sqliteTable(
  "outer_paired_app_uploads",
  {
    uploadId: text("upload_id").primaryKey(),
    idempotencyKey: text("idempotency_key").notNull(),
    personId: text("person_id").notNull(),
    ownerPrincipalJson: text("owner_principal_json").notNull(),
    connectionId: text("connection_id").notNull(),
    spaceId: text("space_id").notNull(),
    fileName: text("file_name").notNull(),
    mediaType: text("media_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    expectedContentSha256: text("expected_content_sha256"),
    state: text("state").notNull(),
    receivedBytes: integer("received_bytes").notNull(),
    nextChunkIndex: integer("next_chunk_index").notNull(),
    contentSha256: text("content_sha256"),
    objectRefJson: text("object_ref_json"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    completedAt: text("completed_at"),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_paired_app_uploads_connection_idempotency_uidx").on(
      table.connectionId,
      table.idempotencyKey,
    ),
    check(
      "outer_paired_app_uploads_state_check",
      sql`${table.state} IN ('active', 'completed')`,
    ),
  ],
)

export const pairedUploadChunks = sqliteTable(
  "outer_paired_app_upload_chunks",
  {
    uploadId: text("upload_id").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    offset: integer("offset").notNull(),
    byteLength: integer("byte_length").notNull(),
    contentSha256: text("content_sha256").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.uploadId, table.chunkIndex] })],
)
