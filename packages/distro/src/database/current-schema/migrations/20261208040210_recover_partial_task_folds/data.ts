import type { CurrentSchemaDataStep } from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

const receipt = sqliteTable("outer_records", {
  id: text("record_id").primaryKey(),
  owner: text("owner").notNull(),
  revision: integer("revision"),
  task: text("record_ref").notNull(),
  space: text("scope_identity_id").notNull(),
  stream: text("stream"),
  family: text("record_family").notNull(),
  kind: text("record_schema_version").notNull(),
  state: text("state").notNull(),
  reason: text("set_aside_reason"),
  json: text("record_json").notNull(),
  valueRef: text("value_ref"),
})
const feed = sqliteTable("outer_lead_feed", {
  owner: text("owner").notNull(),
  revision: integer("revision").notNull(),
  kind: text("kind").notNull(),
  item: text("item_id"),
})
const content = sqliteTable("outer_journal_content", {
  digest: text("digest").primaryKey(),
  json: text("value_json").notNull(),
})
const holds = sqliteTable("outer_journal_holds", {
  id: text("held_record_id").primaryKey(),
})
const task = sqliteTable("outer_tasks", {
  id: text("task_id").primaryKey(),
  space: text("space_id").notNull(),
  settlement: text("settlement_json"),
  revision: text("revision_json"),
})
const attempt = sqliteTable("outer_execution_attempts", {
  id: text("attempt_id").primaryKey(),
  task: text("task_id").notNull(),
  view: text("view_json"),
})

// A tip could confirm a normal Attempt as withheld or take a settlement
// without its metadata. Only release derived receipts when the identical
// signed, accepted entry is still present on that owner's feed.
export const recoverPartialTaskFolds: CurrentSchemaDataStep = (tx) =>
  tx
    .run(sql`
    WITH candidates AS MATERIALIZED (
      SELECT ${receipt.id} AS id, ${receipt.task} AS task, ${receipt.owner} AS owner,
             ${receipt.revision} AS revision, ${receipt.kind} AS kind, ${receipt.state} AS state,
             ${receipt.reason} AS reason, ${task.settlement} IS NULL AS unsettled,
             json_extract(${task.revision}, '$.settlement.sequence') AS currentSequence,
             json_extract(${receipt.json}, '$.body.value.content') AS contents,
             coalesce(json_extract(${receipt.json}, '$.body.value.value.attemptId'),
                      json_extract(${content.json}, '$.attemptId')) AS attempt,
             coalesce(json_extract(${receipt.json}, '$.body.value.value.ended'),
                      json_extract(${content.json}, '$.ended')) AS ending
        FROM ${receipt}
        JOIN ${feed} ON ${feed.owner} = ${receipt.owner} AND ${feed.revision} = ${receipt.revision}
                     AND ${feed.item} = ${receipt.id} AND ${feed.kind} = 'record'
        JOIN ${task} ON ${task.id} = ${receipt.task} AND ${task.space} = ${receipt.space}
        LEFT JOIN ${content} ON ${content.digest} = ${receipt.valueRef}
       WHERE ${receipt.stream} = 'task' AND ${receipt.family} = 'conversation'
         AND ${receipt.kind} IN (
           'task.admitted.v1', 'task.goal.revised.v1', 'task.requested.v1',
           'task.attempted.v1', 'task.revised.v1', 'task.settled.v1')
         AND json_extract(${receipt.json}, '$.body.value.disclosure') = 'private'
         AND NOT EXISTS (SELECT 1 FROM ${holds} WHERE ${holds.id} = ${receipt.id})
    ), partial AS MATERIALIZED (
      SELECT c.id FROM candidates c WHERE c.state = 'confirmed' AND (
         EXISTS (
           SELECT 1 FROM json_each(c.contents) ref
            WHERE (c.kind NOT IN ('task.attempted.v1', 'task.revised.v1') OR ref.key = 0)
              AND NOT EXISTS (SELECT 1 FROM ${content} WHERE ${content.digest} = ref.value))
         OR (c.kind = 'task.attempted.v1' AND EXISTS (
           SELECT 1 FROM ${attempt}
            WHERE ${attempt.task} = c.task AND ${attempt.id} = c.attempt AND ${attempt.view} IS NULL))
         OR (c.kind = 'task.settled.v1' AND c.unsettled))
    )
    DELETE FROM ${receipt}
     WHERE ${receipt.id} IN (
       SELECT id FROM partial
       UNION ALL
       SELECT r.id FROM candidates r
        WHERE r.state = 'set_aside' AND r.reason IN ('domain_refused', 'refused_by_its_stream')
          AND r.kind = 'task.revised.v1'
          AND NOT EXISTS (
            SELECT 1 FROM candidates settled WHERE settled.task = r.task AND settled.owner = r.owner
              AND settled.kind = 'task.settled.v1' AND settled.state = 'confirmed' AND settled.revision < r.revision)
          AND EXISTS (
            SELECT 1 FROM candidates ended
             WHERE ended.owner = r.owner AND ended.task = r.task AND ended.attempt = r.attempt
               AND ended.kind = 'task.attempted.v1' AND ended.state = 'confirmed'
               AND ended.revision < r.revision AND ended.ending IN ('succeeded', 'failed', 'waiting')
               AND (EXISTS (SELECT 1 FROM partial p WHERE p.id = ended.id)
                    OR EXISTS (SELECT 1 FROM ${content}
                       WHERE ${content.digest} = json_extract(r.contents, '$[0]')
                         AND json_extract(${content.json}, '$.revision.attemptId') = r.attempt
                         AND json_extract(${content.json}, '$.revision.goalRef.taskId') = r.task
                         AND json_extract(${content.json}, '$.revision.settlement.sequence') > coalesce(r.currentSequence, 0)))))
  `)
    .pipe(Effect.asVoid)
