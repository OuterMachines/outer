import { sql } from "drizzle-orm"
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const HISTORY_SCHEMA_VERSION = "2"

export const historyMeta = sqliteTable("history_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
})

export const historyTasks = sqliteTable(
  "history_tasks",
  {
    id: integer("id").primaryKey(),
    taskId: text("task_id").notNull(),
    spaceId: text("space_id").notNull(),
    parentId: text("parent_id"),
    rootId: text("root_id").notNull(),
    shortId: text("short_id").notNull(),
    title: text("title"),
    status: text("status").notNull(),
    startedBy: text("started_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    outcomeKind: text("outcome_kind"),
    outcomeSummary: text("outcome_summary"),
    audience: text("audience", { enum: ["space", "person"] }).notNull(),
  },
  (table) => [
    uniqueIndex("history_tasks_task_idx").on(table.taskId),
    index("history_tasks_space_idx").on(table.spaceId, table.updatedAt),
  ],
)

export const historyEntries = sqliteTable(
  "history_entries",
  {
    id: integer("id").primaryKey(),
    taskId: text("task_id").notNull(),
    spaceId: text("space_id").notNull(),
    entryId: text("entry_id").notNull(),
    position: integer("position").notNull(),
    length: integer("length").notNull(),
    at: text("at").notNull(),
    kind: text("kind", {
      enum: ["turn", "message", "reply", "tool"],
    }).notNull(),
    author: text("author").notNull(),
    tool: text("tool"),
    heldOn: text("held_on"),
    audience: text("audience", { enum: ["space", "person"] }).notNull(),
    digest: text("digest").notNull(),
    text: text("text").notNull(),
  },
  (table) => [
    uniqueIndex("history_entries_position_idx").on(
      table.taskId,
      table.position,
    ),
    index("history_entries_space_idx").on(table.spaceId, table.at),
    index("history_entries_entry_idx").on(table.entryId),
  ],
)

export const historyArtifacts = sqliteTable(
  "history_artifacts",
  {
    id: integer("id").primaryKey(),
    taskId: text("task_id").notNull(),
    spaceId: text("space_id").notNull(),
    contentAddress: text("content_address").notNull(),
    at: text("at").notNull(),
    fileName: text("file_name"),
    mediaType: text("media_type").notNull(),
    summary: text("summary").notNull(),
    text: text("text").notNull(),
    audience: text("audience", { enum: ["space", "person"] }).notNull(),
  },
  (table) => [
    uniqueIndex("history_artifacts_address_idx").on(
      table.taskId,
      table.contentAddress,
    ),
    index("history_artifacts_space_idx").on(table.spaceId, table.at),
  ],
)

export const historyFileStatements = [
  sql`CREATE TABLE history_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)`,
  sql`CREATE TABLE history_tasks (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, space_id TEXT NOT NULL, parent_id TEXT, root_id TEXT NOT NULL, short_id TEXT NOT NULL, title TEXT, status TEXT NOT NULL, started_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, outcome_kind TEXT, outcome_summary TEXT, audience TEXT NOT NULL CHECK (audience IN ('space', 'person')))`,
  sql`CREATE UNIQUE INDEX history_tasks_task_idx ON history_tasks (task_id)`,
  sql`CREATE INDEX history_tasks_space_idx ON history_tasks (space_id, updated_at)`,
  sql`CREATE TABLE history_entries (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, space_id TEXT NOT NULL, entry_id TEXT NOT NULL, position INTEGER NOT NULL, length INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('turn', 'message', 'reply', 'tool')), author TEXT NOT NULL, tool TEXT, held_on TEXT, audience TEXT NOT NULL CHECK (audience IN ('space', 'person')), digest TEXT NOT NULL, text TEXT NOT NULL)`,
  sql`CREATE UNIQUE INDEX history_entries_position_idx ON history_entries (task_id, position)`,
  sql`CREATE INDEX history_entries_space_idx ON history_entries (space_id, at)`,
  sql`CREATE INDEX history_entries_entry_idx ON history_entries (entry_id)`,
  sql`CREATE VIRTUAL TABLE history_entries_text USING fts5(text, content='history_entries', content_rowid='id', tokenize='unicode61 remove_diacritics 2')`,
  sql`CREATE TRIGGER history_entries_text_insert AFTER INSERT ON history_entries BEGIN INSERT INTO history_entries_text (rowid, text) VALUES (new.id, new.text); END`,
  sql`CREATE TRIGGER history_entries_text_delete AFTER DELETE ON history_entries BEGIN INSERT INTO history_entries_text (history_entries_text, rowid, text) VALUES ('delete', old.id, old.text); END`,
  sql`CREATE TRIGGER history_entries_text_update AFTER UPDATE OF text ON history_entries BEGIN INSERT INTO history_entries_text (history_entries_text, rowid, text) VALUES ('delete', old.id, old.text); INSERT INTO history_entries_text (rowid, text) VALUES (new.id, new.text); END`,
  sql`CREATE VIRTUAL TABLE history_tasks_text USING fts5(title, outcome_summary, content='history_tasks', content_rowid='id', tokenize='unicode61 remove_diacritics 2')`,
  sql`CREATE TRIGGER history_tasks_text_insert AFTER INSERT ON history_tasks BEGIN INSERT INTO history_tasks_text (rowid, title, outcome_summary) VALUES (new.id, new.title, new.outcome_summary); END`,
  sql`CREATE TRIGGER history_tasks_text_delete AFTER DELETE ON history_tasks BEGIN INSERT INTO history_tasks_text (history_tasks_text, rowid, title, outcome_summary) VALUES ('delete', old.id, old.title, old.outcome_summary); END`,
  sql`CREATE TRIGGER history_tasks_text_update AFTER UPDATE OF title, outcome_summary ON history_tasks BEGIN INSERT INTO history_tasks_text (history_tasks_text, rowid, title, outcome_summary) VALUES ('delete', old.id, old.title, old.outcome_summary); INSERT INTO history_tasks_text (rowid, title, outcome_summary) VALUES (new.id, new.title, new.outcome_summary); END`,
  sql`CREATE TABLE history_artifacts (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, space_id TEXT NOT NULL, content_address TEXT NOT NULL, at TEXT NOT NULL, file_name TEXT, media_type TEXT NOT NULL, summary TEXT NOT NULL, text TEXT NOT NULL, audience TEXT NOT NULL CHECK (audience IN ('space', 'person')))`,
  sql`CREATE UNIQUE INDEX history_artifacts_address_idx ON history_artifacts (task_id, content_address)`,
  sql`CREATE INDEX history_artifacts_space_idx ON history_artifacts (space_id, at)`,
  sql`CREATE VIRTUAL TABLE history_artifacts_text USING fts5(summary, text, content='history_artifacts', content_rowid='id', tokenize='unicode61 remove_diacritics 2')`,
  sql`CREATE TRIGGER history_artifacts_text_insert AFTER INSERT ON history_artifacts BEGIN INSERT INTO history_artifacts_text (rowid, summary, text) VALUES (new.id, new.summary, new.text); END`,
  sql`CREATE TRIGGER history_artifacts_text_delete AFTER DELETE ON history_artifacts BEGIN INSERT INTO history_artifacts_text (history_artifacts_text, rowid, summary, text) VALUES ('delete', old.id, old.summary, old.text); END`,
] as const
