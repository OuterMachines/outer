import {
  LeadFeedEntrySchema,
  leadOwnerId,
  type LeadFeedEntry,
} from "@outer/gate/contracts/lead"
import {
  LeadHistoryRequestSchema,
  type LeadHistoryFrame,
  type LeadHistoryRefusal,
} from "@outer/gate/contracts/lead-history-channel"
import {
  LEAD_MAX_WATCH_ENTRIES,
  LEAD_MAX_WATCH_FRAME_BYTES,
} from "@outer/gate/contracts/lead-verbs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, count, eq, gt, lte, max } from "drizzle-orm"
import { Cause, Duration, Effect, Option, Schema, type Scope } from "effect"
import { serveBackfillQuery } from "#outer/lead/lead-backfill-serve"
import {
  LeadChannelEndpoint,
  type LeadChannel,
} from "#outer/lead/lead-channel-end"
import { LeadContent } from "#outer/lead/lead-content"
import { legacyTaskHistoryMissing } from "#outer/lead/lead-task-head"
import { outerLeadBackfill, outerLeadFeed } from "#outer/lead/lead-schema"

const REQUEST_WITHIN = Duration.seconds(15)

const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadHistoryRequestSchema),
)

const decodeEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadFeedEntrySchema),
)

const encodeFrame = (frame: LeadHistoryFrame) =>
  new TextEncoder().encode(JSON.stringify(frame))

const serveChannel = (channel: LeadChannel) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const db = database.db
    const owner = leadOwnerId(channel.owner)
    const send = (frame: LeadHistoryFrame) =>
      Effect.gen(function* () {
        if (!(yield* channel.stillMember)) return yield* channel.end
        return yield* channel.send(encodeFrame(frame))
      })
    const refuse = (reason: LeadHistoryRefusal, message: string) =>
      send({ kind: "refused", reason, message }).pipe(
        Effect.andThen(channel.end),
      )
    const first = yield* channel.receive.pipe(
      Effect.timeoutOption(REQUEST_WITHIN),
    )
    if (Option.isNone(first) || first.value === null) return
    const asked = decodeRequest(new TextDecoder().decode(first.value))
    if (Option.isNone(asked)) {
      yield* refuse("invalid", "The history request did not decode.")
      return
    }
    if ("kind" in asked.value) {
      const content = yield* LeadContent
      const backfillState = yield* db
        .select({ state: outerLeadBackfill.state })
        .from(outerLeadBackfill)
        .where(eq(outerLeadBackfill.owner, owner))
        .get()
      if (
        backfillState?.state === "running" ||
        (backfillState !== undefined &&
          (yield* legacyTaskHistoryMissing({ db }, owner)))
      ) {
        yield* refuse(
          "unavailable",
          "This computer is still backfilling its own history for this owner.",
        )
        return
      }
      const headRow = yield* db
        .select({ top: max(outerLeadFeed.revision) })
        .from(outerLeadFeed)
        .where(eq(outerLeadFeed.owner, owner))
        .get()
      const top = headRow?.top ?? 0
      if (top < asked.value.request.cut) {
        yield* refuse(
          "behind",
          `This computer does not hold the feed up to revision ${asked.value.request.cut}.`,
        )
        return
      }
      const answer = yield* serveBackfillQuery({
        db,
        content,
        ownerId: owner,
        request: asked.value.request,
      })
      yield* send({ kind: "backfill_batch", answer })
      yield* channel.end
      return
    }
    const { after, until } = asked.value
    if (until.revision <= 0 || until.chain === null || until.term === null) {
      yield* refuse(
        "invalid",
        "A history request must name a non-zero cursor with its term and chain digest.",
      )
      return
    }
    if (after.revision > until.revision) {
      yield* refuse(
        "invalid",
        "The requested starting revision is ahead of the target revision.",
      )
      return
    }
    const rowAt = (revision: number) =>
      db
        .select({ entryJson: outerLeadFeed.entryJson })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, owner),
            eq(outerLeadFeed.revision, revision),
          ),
        )
        .get()
        .pipe(
          Effect.flatMap((row) =>
            row === undefined
              ? Effect.succeed(Option.none<LeadFeedEntry>())
              : decodeEntry(row.entryJson).pipe(Effect.map(Option.some)),
          ),
        )
    const targetEntry = yield* rowAt(until.revision)
    if (Option.isNone(targetEntry)) {
      yield* refuse(
        "behind",
        `This computer does not hold the feed up to revision ${until.revision}.`,
      )
      return
    }
    if (
      targetEntry.value.chain !== until.chain ||
      targetEntry.value.term.term !== until.term.term ||
      targetEntry.value.term.lead !== until.term.lead
    ) {
      yield* refuse(
        "diverged",
        `This computer holds a different chain at revision ${until.revision}.`,
      )
      return
    }
    if (after.revision === until.revision) {
      if (after.chain !== until.chain) {
        yield* refuse(
          "diverged",
          `The requested starting cursor diverges at revision ${after.revision}.`,
        )
        return
      }
      yield* send({ kind: "done", cursor: until })
      yield* channel.end
      return
    }
    if (after.revision !== 0) {
      const startEntry = yield* rowAt(after.revision)
      if (Option.isNone(startEntry) || startEntry.value.chain !== after.chain) {
        yield* refuse(
          "diverged",
          "This computer does not hold the requested starting cursor.",
        )
        return
      }
    }
    const span = yield* db
      .select({ count: count() })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, owner),
          gt(outerLeadFeed.revision, after.revision),
          lte(outerLeadFeed.revision, until.revision),
        ),
      )
      .get()
    if (span?.count !== until.revision - after.revision) {
      yield* refuse(
        "unavailable",
        "This computer does not hold every revision in the requested history.",
      )
      return
    }
    const entriesDelta = (fromRevision: number, cut: number) =>
      Effect.gen(function* () {
        const sizes = yield* db
          .select({
            revision: outerLeadFeed.revision,
            bytes: outerLeadFeed.bytes,
          })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, owner),
              gt(outerLeadFeed.revision, fromRevision),
              lte(outerLeadFeed.revision, cut),
            ),
          )
          .orderBy(asc(outerLeadFeed.revision))
          .limit(LEAD_MAX_WATCH_ENTRIES)
          .all()
        let last = fromRevision
        let total = 0
        for (const row of sizes) {
          if (
            last > fromRevision &&
            total + row.bytes > LEAD_MAX_WATCH_FRAME_BYTES
          )
            break
          total += row.bytes
          last = row.revision
        }
        if (last === fromRevision) return []
        const rows = yield* db
          .select({ entryJson: outerLeadFeed.entryJson })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, owner),
              gt(outerLeadFeed.revision, fromRevision),
              lte(outerLeadFeed.revision, last),
            ),
          )
          .orderBy(asc(outerLeadFeed.revision))
          .all()
        return yield* Effect.forEach(rows, (row) => decodeEntry(row.entryJson))
      })
    let sentThrough = after.revision
    while (sentThrough < until.revision) {
      if (!(yield* channel.stillMember)) {
        yield* channel.end
        return
      }
      const batch = yield* entriesDelta(sentThrough, until.revision)
      const last = batch.at(-1)
      if (last === undefined || last.revision !== sentThrough + batch.length) {
        yield* refuse(
          "unavailable",
          "The requested history changed during transfer.",
        )
        return
      }
      yield* send({ kind: "entries", entries: batch })
      sentThrough = last.revision
    }
    yield* send({ kind: "done", cursor: until })
    yield* channel.end
  })

export const serveLeadHistory = Effect.gen(function* () {
  const endpoint = yield* LeadChannelEndpoint
  const context =
    yield* Effect.context<
      Exclude<Effect.Services<ReturnType<typeof serveChannel>>, Scope.Scope>
    >()
  yield* endpoint.serve("history", (channel) =>
    serveChannel(channel).pipe(
      Effect.provide(context),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logInfo("A history channel this computer served ended.", {
              from: channel.peer,
              cause: Cause.pretty(cause),
            }),
      ),
    ),
  )
})
