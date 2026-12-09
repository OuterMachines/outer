import type { CurrentSchemaDataStep } from "@outer/effect-drizzle-sqlite/current-schema"
import {
  and,
  count,
  countDistinct,
  eq,
  inArray,
  lte,
  max,
  min,
  sql,
} from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Clock, Effect } from "effect"

const feed = sqliteTable("outer_lead_feed", {
  owner: text("owner").notNull(),
  revision: integer("revision").notNull(),
  kind: text("kind").notNull(),
  author: text("author"),
  sequence: integer("sequence"),
})
const backfill = sqliteTable("outer_lead_backfill", {
  owner: text("owner").primaryKey(),
  cut: integer("cut_revision").notNull(),
  before: integer("before_revision").notNull(),
  state: text("state").notNull(),
  updatedAt: text("updated_at").notNull(),
  hasTaskHeads: integer("has_task_heads", { mode: "boolean" }).notNull(),
})

// Protocol 4 committed the sparse feed and its backfill marker separately.
// A surviving marker identifies the installed cut, which includes every author's
// final record. Rolling back below it deleted the marker and could also remove
// that final record. Only a densely numbered prefix proves a markerless copy.
export const recoverTaskCoverage: CurrentSchemaDataStep = (tx) =>
  Effect.gen(function* () {
    const owners = yield* tx
      .select({ owner: feed.owner, top: max(feed.revision) })
      .from(feed)
      .groupBy(feed.owner)
      .all()
    const updatedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    for (const { owner, top } of owners) {
      if (top === null) continue
      const marker = yield* tx
        .select()
        .from(backfill)
        .where(eq(backfill.owner, owner))
        .get()
      const cut = marker?.cut ?? top
      const scope = and(eq(feed.owner, owner), lte(feed.revision, cut))
      const prefix = yield* tx
        .select({ entries: count(), last: max(feed.revision) })
        .from(feed)
        .where(scope)
        .get()
      let whole = prefix?.last === cut && prefix.entries === cut
      if (!whole && marker !== undefined && prefix?.last === cut) {
        const gap = yield* tx
          .select({ author: feed.author })
          .from(feed)
          .where(and(scope, inArray(feed.kind, ["record", "set_aside"])))
          .groupBy(feed.author)
          .having(
            sql`${feed.author} is null or ${min(feed.sequence)}<>1 or ${count(feed.sequence)}<>${count()} or ${countDistinct(feed.sequence)}<>${max(feed.sequence)}`,
          )
          .limit(1)
          .get()
        whole = gap === undefined
      }
      if (whole) {
        if (marker !== undefined)
          yield* tx
            .update(backfill)
            .set({
              state: "complete",
              before: 0,
              hasTaskHeads: true,
              updatedAt,
            })
            .where(eq(backfill.owner, owner))
            .run()
      } else {
        const recovery = {
          cut,
          before: cut + 1,
          state: "running",
          hasTaskHeads: false,
          updatedAt,
        }
        yield* tx
          .insert(backfill)
          .values({ ...recovery, owner })
          .onConflictDoUpdate({ target: backfill.owner, set: recovery })
          .run()
      }
    }
  })
