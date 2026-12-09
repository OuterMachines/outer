import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

export const CONTENT_MENTION_SOURCES = [
  "task",
  "attempt",
  "journal_content",
  "command",
] as const
export type ContentMentionSource = (typeof CONTENT_MENTION_SOURCES)[number]

const sourceCheck = (column: AnySQLiteColumn) =>
  sql`${column} IN (${sql.raw(CONTENT_MENTION_SOURCES.map((source) => `'${source}'`).join(", "))})`

export const outerContentMentions = sqliteTable(
  "outer_content_mentions",
  {
    address: text("address").notNull(),
    source: text("source", { enum: CONTENT_MENTION_SOURCES }).notNull(),
    holder: text("holder").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.address, table.source, table.holder] }),
    index("outer_content_mentions_holder_idx").on(table.source, table.holder),
    check("outer_content_mentions_source_check", sourceCheck(table.source)),
  ],
)

export const outerContentMentionChanges = sqliteTable(
  "outer_content_mention_changes",
  {
    sequence: integer("sequence").primaryKey(),
    source: text("source", { enum: CONTENT_MENTION_SOURCES }).notNull(),
    holder: text("holder").notNull(),
  },
  (table) => [
    uniqueIndex("outer_content_mention_changes_holder_uidx").on(
      table.source,
      table.holder,
    ),
    check(
      "outer_content_mention_changes_source_check",
      sourceCheck(table.source),
    ),
  ],
)

export const outerContentCollections = sqliteTable(
  "outer_content_collections",
  {
    address: text("address").notNull().primaryKey(),
    stagedAt: text("staged_at").notNull(),
  },
)

const MODULE_ID = "product.content-mentions"

export const contentMentionHolders: ReadonlyArray<{
  readonly source: ContentMentionSource
  readonly tableName: string
  readonly key: string
  readonly columns: ReadonlyArray<string>
  readonly namesContentOnlyWithItsPrefix?: true
}> = [
  {
    source: "task",
    tableName: "outer_tasks",
    key: "task_id",
    columns: [
      "definition_json",
      "settlement_json",
      "revision_json",
      "initiating_refs_json",
      "fork_turns_json",
      "resources_json",
      "folder_bindings_json",
    ],
  },
  {
    source: "attempt",
    tableName: "outer_execution_attempts",
    key: "attempt_id",
    columns: ["view_json"],
  },
  {
    source: "journal_content",
    tableName: "outer_journal_content",
    key: "digest",
    columns: ["value_json"],
    namesContentOnlyWithItsPrefix: true,
  },
  {
    source: "command",
    tableName: "outer_command_outbox",
    key: "command_id",
    columns: ["payload_json"],
  },
]

function mentionTrigger(input: {
  readonly name: string
  readonly tableName: string
  readonly event: string
  readonly when?: string
  readonly body: string
}): CurrentSchemaModule["statements"][number] {
  return {
    id: `${MODULE_ID}.trigger.${input.name}`,
    object: { type: "trigger", name: input.name, tableName: input.tableName },
    statement: sql.raw(
      `CREATE TRIGGER ${input.name} ${input.event} ON ${input.tableName}${input.when === undefined ? "" : ` WHEN ${input.when}`} BEGIN ${input.body} END`,
    ),
  }
}

const markChanged = (source: ContentMentionSource, key: string) =>
  `INSERT INTO outer_content_mention_changes (source, holder) SELECT '${source}', NEW.${key} WHERE NOT EXISTS (SELECT 1 FROM outer_content_mention_changes WHERE source = '${source}' AND holder = NEW.${key});`

const mayName = (
  holder: (typeof contentMentionHolders)[number],
  row: "NEW" | "OLD",
) =>
  holder.columns
    .map((column) => `${row}.${column} LIKE '%sha256:%'`)
    .join(" OR ")

const contentMentionTriggers = contentMentionHolders.flatMap((holder) => [
  mentionTrigger({
    name: `outer_content_mentions_${holder.source}_written`,
    tableName: holder.tableName,
    event: "AFTER INSERT",
    ...(holder.namesContentOnlyWithItsPrefix === true
      ? { when: mayName(holder, "NEW") }
      : {}),
    body: markChanged(holder.source, holder.key),
  }),
  mentionTrigger({
    name: `outer_content_mentions_${holder.source}_changed`,
    tableName: holder.tableName,
    event: `AFTER UPDATE OF ${holder.columns.join(", ")}`,
    ...(holder.namesContentOnlyWithItsPrefix === true
      ? { when: `${mayName(holder, "NEW")} OR ${mayName(holder, "OLD")}` }
      : {}),
    body: markChanged(holder.source, holder.key),
  }),
  mentionTrigger({
    name: `outer_content_mentions_${holder.source}_removed`,
    tableName: holder.tableName,
    event: "AFTER DELETE",
    body: `DELETE FROM outer_content_mentions WHERE source = '${holder.source}' AND holder = OLD.${holder.key}; DELETE FROM outer_content_mention_changes WHERE source = '${holder.source}' AND holder = OLD.${holder.key};`,
  }),
])

const contentMentionDrizzleModule = currentSchemaModuleFromDrizzleTables({
  id: MODULE_ID,
  owner: "@outer/distro/product",
  tables: [
    outerContentMentions,
    outerContentMentionChanges,
    outerContentCollections,
  ],
})

export const contentMentionCurrentSchemaModule: CurrentSchemaModule = {
  ...contentMentionDrizzleModule,
  statements: [
    ...contentMentionDrizzleModule.statements,
    ...contentMentionTriggers,
  ],
}
