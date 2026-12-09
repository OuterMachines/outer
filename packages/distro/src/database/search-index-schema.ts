import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const outerSearchDocuments = sqliteTable(
  "outer_search_documents",
  {
    documentKey: integer("document_key").primaryKey(),
    documentId: text("document_id").notNull(),
    source: text("source", { enum: ["journal", "evidence", "task"] }).notNull(),
    kind: text("kind").notNull(),
    taskId: text("task_id").notNull(),
    entryId: text("entry_id"),
    scopeKind: text("scope_kind"),
    scopeIdentityId: text("scope_identity_id"),
    subject: text("subject"),
    contentDigest: text("content_digest"),
    evidenceId: text("evidence_id"),
    at: text("at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_search_documents_id_idx").on(table.documentId),
    index("outer_search_documents_task_idx").on(table.taskId, table.at),
    index("outer_search_documents_subject_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.subject,
    ),
    index("outer_search_documents_content_idx").on(table.contentDigest),
    index("outer_search_documents_evidence_idx").on(table.evidenceId),
    check(
      "outer_search_documents_source_check",
      sql`(${table.source} = 'journal' AND ${table.entryId} IS NOT NULL AND ${table.scopeKind} IS NOT NULL AND ${table.scopeIdentityId} IS NOT NULL AND ${table.subject} IS NOT NULL AND ${table.contentDigest} IS NOT NULL AND ${table.evidenceId} IS NULL) OR (${table.source} = 'evidence' AND ${table.evidenceId} IS NOT NULL AND ${table.entryId} IS NULL AND ${table.scopeKind} IS NULL AND ${table.scopeIdentityId} IS NULL AND ${table.subject} IS NULL AND ${table.contentDigest} IS NULL) OR (${table.source} = 'task' AND ${table.entryId} IS NULL AND ${table.evidenceId} IS NULL AND ${table.scopeKind} IS NULL AND ${table.scopeIdentityId} IS NULL AND ${table.subject} IS NULL AND ${table.contentDigest} IS NULL)`,
    ),
  ],
)

export const outerSearchPostings = sqliteTable(
  "outer_search_postings",
  {
    term: text("term").notNull(),
    documentKey: integer("document_key").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.term, table.documentKey] }),
    foreignKey({
      name: "outer_search_postings_document_fk",
      columns: [table.documentKey],
      foreignColumns: [outerSearchDocuments.documentKey],
    }).onDelete("cascade"),
    index("outer_search_postings_document_idx").on(table.documentKey),
  ],
)
