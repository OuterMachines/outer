import {
  LeadFeedEntrySchema,
  leadTaskOfHolderKey,
  type LeadFeedEntry,
} from "@outer/gate/contracts/lead"
import {
  LEAD_MAX_WATCH_ENTRIES,
  LEAD_MAX_WATCH_FRAME_BYTES,
  LEAD_WATCH_INLINE_CONTENT_BYTES,
  LEAD_WATCH_INLINE_TOTAL_BYTES,
  type LeadBackfill,
  type LeadBackfillAnswer,
  type LeadInlineContent,
} from "@outer/gate/contracts/lead-verbs"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  max,
  ne,
  sql,
} from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import * as Base64 from "effect/encoding/Base64"
import type { LeadContent } from "#outer/lead/lead-content"
import {
  leadSettledRow,
  outerLeadFeed,
  outerLeadObjects,
  outerLeadTaskHeads,
} from "#outer/lead/lead-schema"

const IN_CHUNK = 400
const MAX_CITE_HOPS = 4
const MAX_BACKFILL_ENTRIES = LEAD_MAX_WATCH_ENTRIES * 4
const MAX_INLINE_ITEMS = LEAD_MAX_WATCH_ENTRIES * 4

const decodeFeedEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadFeedEntrySchema),
)

const chunked = <A>(items: ReadonlyArray<A>, size: number) => {
  const out: Array<ReadonlyArray<A>> = []
  for (let at = 0; at < items.length; at += size)
    out.push(items.slice(at, at + size))
  return out
}

export const inlineContentsForEntries = (input: {
  readonly content: LeadContent["Service"]
  readonly owner: string
  readonly entries: ReadonlyArray<LeadFeedEntry>
  readonly maxBlobBytes: number
  readonly maxTotalBytes?: number
}) =>
  Effect.gen(function* () {
    const cap = Math.min(input.maxBlobBytes, LEAD_WATCH_INLINE_CONTENT_BYTES)
    if (cap <= 0 || input.entries.length === 0) return undefined
    const totalCap = Math.min(
      input.maxTotalBytes ?? LEAD_WATCH_INLINE_TOTAL_BYTES,
      LEAD_WATCH_INLINE_TOTAL_BYTES,
    )
    if (totalCap <= 0) return undefined
    const addresses = new Set<string>()
    for (const entry of input.entries) {
      if (entry.item.kind !== "record") continue
      for (const address of entry.item.record.body.content)
        addresses.add(address)
    }
    if (addresses.size === 0) return undefined
    const contents: Array<LeadInlineContent> = []
    let used = 0
    for (const address of addresses) {
      if (contents.length >= MAX_INLINE_ITEMS || used >= totalCap) break
      const got = yield* input.content
        .get(input.owner, { address, offset: 0, length: cap + 1 })
        .pipe(Effect.option)
      if (Option.isNone(got) || got.value.outcome !== "content") continue
      if (got.value.size > cap || got.value.bytes.byteLength !== got.value.size)
        continue
      const encodedBytes = Math.ceil((got.value.size * 4) / 3) + 128
      if (contents.length > 0 && used + encodedBytes > totalCap) continue
      used += encodedBytes
      contents.push({
        address,
        bytes: Base64.encode(got.value.bytes),
      })
    }
    return contents.length > 0 ? contents : undefined
  })

const readEntriesByRevisions = (
  db: SqliteGatewayDatabaseService["db"],
  owner: string,
  revisions: ReadonlyArray<number>,
) =>
  Effect.gen(function* () {
    if (revisions.length === 0) return []
    const rows: Array<{
      readonly revision: number
      readonly bytes: number
      readonly previous: number | null
      readonly entryJson: string
    }> = []
    for (const part of chunked(revisions, IN_CHUNK)) {
      // Correlate with an explicit outer alias. The query builder removes
      // column qualifiers from computed fields of a single-table projection.
      const found = yield* db.all<(typeof rows)[number]>(sql`
        select f.revision,f.bytes,f.entry_json as entryJson,
          case when f.task is not null then coalesce(f.previous_task_revision,max(
            coalesce((select max(prior.revision) from ${outerLeadFeed} prior
              where prior.owner=f.owner and prior.task=f.task and prior.revision<f.revision),0),
            coalesce((select h.head from ${outerLeadTaskHeads} h
              where h.owner=f.owner and h.task=f.task and h.head<f.revision),0)
          )) end as previous
        from ${outerLeadFeed} f where f.owner=${owner} and f.revision in (${sql.join(
          part.map((revision) => sql`${revision}`),
          sql`,`,
        )})
        order by f.revision`)
      rows.push(...found)
    }
    rows.sort((left, right) => left.revision - right.revision)
    const entries: Array<{
      readonly entry: LeadFeedEntry
      readonly bytes: number
    }> = []
    for (const row of rows) {
      const entry = yield* decodeFeedEntry(row.entryJson)
      entries.push({
        entry:
          row.previous === null
            ? entry
            : { ...entry, previousTaskRevision: row.previous },
        bytes: row.bytes + (row.previous === null ? 0 : 45),
      })
    }
    return entries
  })

const taskRevisionsUpTo = (
  db: SqliteGatewayDatabaseService["db"],
  owner: string,
  cut: number,
  tasks: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const revisions: Array<number> = []
    for (const part of chunked(tasks, IN_CHUNK)) {
      const rows = yield* db
        .select({ revision: outerLeadFeed.revision })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, owner),
            lte(outerLeadFeed.revision, cut),
            inArray(outerLeadFeed.task, part),
          ),
        )
        .all()
      for (const row of rows) revisions.push(row.revision)
    }
    return revisions
  })

const expandCitesAndTasks = (
  db: SqliteGatewayDatabaseService["db"],
  owner: string,
  cut: number,
  selected: Set<number>,
  includedTasks: Set<string>,
  seedRevisions: ReadonlyArray<number>,
) =>
  Effect.gen(function* () {
    const inspected = new Set<number>()
    let frontier = [...seedRevisions]
    for (let hop = 0; hop < MAX_CITE_HOPS && frontier.length > 0; hop += 1) {
      const toInspect = frontier.filter((rev) => !inspected.has(rev))
      if (toInspect.length === 0) break
      for (const rev of toInspect) inspected.add(rev)
      const decoded = yield* readEntriesByRevisions(db, owner, toInspect)
      const cites = new Set<string>()
      for (const { entry } of decoded) {
        if (entry.item.kind !== "record" && entry.item.kind !== "set_aside")
          continue
        for (const cited of entry.item.record.body.cites) cites.add(cited)
      }
      if (cites.size === 0) break
      const nextFrontier: Array<number> = []
      const newTasks: Array<string> = []
      for (const part of chunked([...cites], IN_CHUNK)) {
        const rows = yield* db
          .select({
            revision: outerLeadFeed.revision,
            task: outerLeadFeed.task,
          })
          .from(outerLeadFeed)
          .where(
            and(
              eq(outerLeadFeed.owner, owner),
              lte(outerLeadFeed.revision, cut),
              inArray(outerLeadFeed.itemId, part),
            ),
          )
          .all()
        for (const row of rows) {
          if (!selected.has(row.revision)) {
            selected.add(row.revision)
            nextFrontier.push(row.revision)
          }
          if (row.task !== null && !includedTasks.has(row.task)) {
            includedTasks.add(row.task)
            newTasks.push(row.task)
          }
        }
      }
      if (newTasks.length > 0) {
        const taskRevs = yield* taskRevisionsUpTo(db, owner, cut, newTasks)
        for (const rev of taskRevs) {
          if (!selected.has(rev)) {
            selected.add(rev)
            nextFrontier.push(rev)
          }
        }
      }
      frontier = nextFrontier
    }
  })

const openTasksFromFeed = (
  db: SqliteGatewayDatabaseService["db"],
  owner: string,
  cut: number,
) =>
  Effect.gen(function* () {
    const heldRows = yield* db
      .select({ key: outerLeadObjects.key })
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, owner),
          lte(outerLeadObjects.revision, cut),
          like(outerLeadObjects.key, "task/%/holder"),
          ne(outerLeadObjects.valueJson, "null"),
        ),
      )
      .all()
    const open = new Set<string>()
    for (const row of heldRows) {
      const taskId = leadTaskOfHolderKey(row.key)
      if (taskId !== undefined) open.add(taskId)
    }
    const allTasks = yield* db
      .selectDistinct({ task: outerLeadFeed.task })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, owner),
          lte(outerLeadFeed.revision, cut),
          eq(outerLeadFeed.kind, "record"),
          isNotNull(outerLeadFeed.task),
        ),
      )
      .all()
    const settledRows = yield* db
      .selectDistinct({ task: outerLeadFeed.task })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, owner),
          lte(outerLeadFeed.revision, cut),
          leadSettledRow(outerLeadFeed),
          isNotNull(outerLeadFeed.task),
        ),
      )
      .all()
    const settled = new Set(
      settledRows.flatMap((row) => (row.task === null ? [] : [row.task])),
    )
    for (const row of allTasks)
      if (row.task !== null && !settled.has(row.task)) open.add(row.task)
    return [...open]
  })

export const selectTipRevisions = (input: {
  readonly db: SqliteGatewayDatabaseService["db"]
  readonly ownerId: string
  readonly cut: number
  readonly recentTasksPerSpace: number
  readonly openTasks: ReadonlyArray<string> | undefined
}) =>
  Effect.gen(function* () {
    const { db, ownerId, cut } = input
    const selected = new Set<number>([cut])

    const termRows = yield* db
      .select({ revision: outerLeadFeed.revision })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, ownerId),
          lte(outerLeadFeed.revision, cut),
          eq(outerLeadFeed.kind, "term"),
        ),
      )
      .all()
    for (const row of termRows) selected.add(row.revision)

    const writeRows = yield* db
      .select({ revision: max(outerLeadFeed.revision) })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, ownerId),
          lte(outerLeadFeed.revision, cut),
          eq(outerLeadFeed.kind, "write"),
          isNotNull(outerLeadFeed.objectKey),
        ),
      )
      .groupBy(outerLeadFeed.objectKey)
      .all()
    for (const row of writeRows)
      if (row.revision !== null) selected.add(row.revision)

    const controlRows = yield* db
      .select({ revision: outerLeadFeed.revision })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, ownerId),
          lte(outerLeadFeed.revision, cut),
          inArray(outerLeadFeed.kind, ["record", "set_aside"]),
          isNull(outerLeadFeed.task),
        ),
      )
      .all()
    for (const row of controlRows) selected.add(row.revision)

    const authorTipRows = yield* db
      .select({ revision: max(outerLeadFeed.revision) })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, ownerId),
          lte(outerLeadFeed.revision, cut),
          inArray(outerLeadFeed.kind, ["record", "set_aside"]),
          isNotNull(outerLeadFeed.author),
        ),
      )
      .groupBy(outerLeadFeed.author)
      .all()
    for (const row of authorTipRows)
      if (row.revision !== null) selected.add(row.revision)

    const openIds =
      input.openTasks ?? (yield* openTasksFromFeed(db, ownerId, cut))

    const tipTasks = new Set<string>(openIds)
    if (input.recentTasksPerSpace > 0) {
      const recentRows = yield* db
        .select({
          space: outerLeadFeed.space,
          task: outerLeadFeed.task,
          newest: max(outerLeadFeed.revision),
        })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, ownerId),
            lte(outerLeadFeed.revision, cut),
            inArray(outerLeadFeed.kind, ["record", "set_aside"]),
            isNotNull(outerLeadFeed.task),
          ),
        )
        .groupBy(outerLeadFeed.space, outerLeadFeed.task)
        .orderBy(desc(max(outerLeadFeed.revision)))
        .all()
      const perSpace = new Map<string, number>()
      for (const row of recentRows) {
        if (row.task === null) continue
        const bucket = row.space ?? ""
        const count = perSpace.get(bucket) ?? 0
        if (count >= input.recentTasksPerSpace) continue
        perSpace.set(bucket, count + 1)
        tipTasks.add(row.task)
      }
    }

    const seedTaskRevs = yield* taskRevisionsUpTo(db, ownerId, cut, [
      ...tipTasks,
    ])
    for (const rev of seedTaskRevs) selected.add(rev)

    yield* expandCitesAndTasks(
      db,
      ownerId,
      cut,
      selected,
      tipTasks,
      seedTaskRevs,
    )

    return [...selected].sort((left, right) => left - right)
  })

export const readTipBatch = (input: {
  readonly db: SqliteGatewayDatabaseService["db"]
  readonly content: LeadContent["Service"]
  readonly ownerId: string
  readonly revisions: ReadonlyArray<number>
  readonly offset: number
  readonly inlineContentBytes: number
}) =>
  Effect.gen(function* () {
    const slice = input.revisions.slice(
      input.offset,
      input.offset + LEAD_MAX_WATCH_ENTRIES,
    )
    if (slice.length === 0) return undefined
    const decoded = yield* readEntriesByRevisions(
      input.db,
      input.ownerId,
      slice,
    )
    const entries: Array<LeadFeedEntry> = []
    let total = 0
    for (const item of decoded) {
      if (entries.length > 0 && total + item.bytes > LEAD_MAX_WATCH_FRAME_BYTES)
        break
      total += item.bytes
      entries.push(item.entry)
    }
    if (entries.length === 0) return undefined
    const remainingBudget = Math.max(0, LEAD_MAX_WATCH_FRAME_BYTES - total)
    const contents = yield* inlineContentsForEntries({
      content: input.content,
      owner: input.ownerId,
      entries,
      maxBlobBytes: input.inlineContentBytes,
      maxTotalBytes: remainingBudget,
    })
    return {
      entries,
      ...(contents === undefined ? {} : { contents }),
      nextOffset: input.offset + entries.length,
    } as const
  })

const makeBatchAnswer = (input: {
  readonly entries: ReadonlyArray<LeadFeedEntry>
  readonly contents?: ReadonlyArray<LeadInlineContent> | undefined
  readonly nextBeforeRevision: number | null
  readonly nextAfterRevision?: number | undefined
  readonly done: boolean
}): LeadBackfillAnswer => {
  const base = {
    outcome: "batch" as const,
    entries: input.entries,
    nextBeforeRevision: input.nextBeforeRevision,
    done: input.done,
  }
  if (input.contents !== undefined && input.nextAfterRevision !== undefined)
    return {
      ...base,
      contents: input.contents,
      nextAfterRevision: input.nextAfterRevision,
    }
  if (input.contents !== undefined) return { ...base, contents: input.contents }
  if (input.nextAfterRevision !== undefined)
    return { ...base, nextAfterRevision: input.nextAfterRevision }
  return base
}

export const serveBackfillQuery = (input: {
  readonly db: SqliteGatewayDatabaseService["db"]
  readonly content: LeadContent["Service"]
  readonly ownerId: string
  readonly request: LeadBackfill
}) =>
  Effect.gen(function* () {
    const { db, ownerId, request } = input
    const inlineBytes = request.inlineContentBytes ?? 0

    if (request.kind === "records") {
      const rows = yield* db
        .select({ revision: outerLeadFeed.revision })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, ownerId),
            lte(outerLeadFeed.revision, request.cut),
            inArray(outerLeadFeed.itemId, request.recordIds),
          ),
        )
        .orderBy(asc(outerLeadFeed.revision))
        .all()
      const decoded = yield* readEntriesByRevisions(
        db,
        ownerId,
        rows.map((row) => row.revision),
      )
      const entries = decoded.map((one) => one.entry)
      const entryBytes = decoded.reduce((sum, one) => sum + one.bytes, 0)
      const contents = yield* inlineContentsForEntries({
        content: input.content,
        owner: ownerId,
        entries,
        maxBlobBytes: inlineBytes,
        maxTotalBytes: Math.max(0, LEAD_MAX_WATCH_FRAME_BYTES - entryBytes),
      })
      return makeBatchAnswer({
        entries,
        contents,
        nextBeforeRevision: null,
        done: true,
      })
    }

    if (request.kind === "task") {
      const selected = new Set<number>()
      const includedTasks = new Set<string>([request.taskId])
      const taskRevs = yield* taskRevisionsUpTo(db, ownerId, request.cut, [
        request.taskId,
      ])
      for (const rev of taskRevs) selected.add(rev)
      yield* expandCitesAndTasks(
        db,
        ownerId,
        request.cut,
        selected,
        includedTasks,
        taskRevs,
      )
      const after = request.afterRevision ?? 0
      const sorted = [...selected]
        .filter((rev) => rev > after)
        .sort((left, right) => left - right)
      const decoded = yield* readEntriesByRevisions(
        db,
        ownerId,
        sorted.slice(0, MAX_BACKFILL_ENTRIES),
      )
      const entries: Array<LeadFeedEntry> = []
      let totalBytes = 0
      for (const one of decoded) {
        if (
          entries.length > 0 &&
          totalBytes + one.bytes > LEAD_MAX_WATCH_FRAME_BYTES
        )
          break
        totalBytes += one.bytes
        entries.push(one.entry)
      }
      const more = entries.length < sorted.length
      const lastRev = entries.at(-1)?.revision
      const contents = yield* inlineContentsForEntries({
        content: input.content,
        owner: ownerId,
        entries,
        maxBlobBytes: inlineBytes,
        maxTotalBytes: Math.max(0, LEAD_MAX_WATCH_FRAME_BYTES - totalBytes),
      })
      return makeBatchAnswer({
        entries,
        contents,
        nextBeforeRevision: null,
        nextAfterRevision: more ? lastRev : undefined,
        done: !more,
      })
    }

    const newestExpr = max(outerLeadFeed.revision)
    const candidateRows = yield* db
      .select({
        task: outerLeadFeed.task,
        newest: newestExpr,
      })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, ownerId),
          lte(outerLeadFeed.revision, request.cut),
          inArray(outerLeadFeed.kind, ["record", "set_aside"]),
          isNotNull(outerLeadFeed.task),
        ),
      )
      .groupBy(outerLeadFeed.task)
      .having(lt(newestExpr, request.beforeRevision))
      .orderBy(desc(newestExpr))
      .limit(request.limitTasks + 1)
      .all()

    const candidates = candidateRows.flatMap((row) =>
      row.task === null || row.newest === null
        ? []
        : [{ task: row.task, newest: row.newest }],
    )
    if (candidates.length === 0)
      return {
        outcome: "batch",
        entries: [],
        nextBeforeRevision: null,
        done: true,
      } satisfies LeadBackfillAnswer

    const hasMoreBeyondQuery = candidates.length > request.limitTasks
    const pageCandidates = candidates.slice(0, request.limitTasks)
    const byteBudget = Math.min(request.limitBytes, LEAD_MAX_WATCH_FRAME_BYTES)

    const accumulated = new Map<
      number,
      { readonly entry: LeadFeedEntry; readonly bytes: number }
    >()
    let totalBytes = 0
    let takenTasks = 0
    let lastTaskNewest: number | null = null
    let partialAfter: number | undefined = undefined
    const continuingAfter = request.afterRevision ?? 0

    for (const candidate of pageCandidates) {
      const selected = new Set<number>()
      const includedTasks = new Set<string>([candidate.task])
      const taskRevs = yield* taskRevisionsUpTo(db, ownerId, request.cut, [
        candidate.task,
      ])
      for (const rev of taskRevs) selected.add(rev)
      yield* expandCitesAndTasks(
        db,
        ownerId,
        request.cut,
        selected,
        includedTasks,
        taskRevs,
      )
      const isContinuingFirst = takenTasks === 0 && continuingAfter > 0
      const sortedRevs = [...selected]
        .filter((rev) =>
          isContinuingFirst
            ? rev > continuingAfter && !accumulated.has(rev)
            : !accumulated.has(rev),
        )
        .sort((left, right) => left - right)
      const decoded = yield* readEntriesByRevisions(
        db,
        ownerId,
        sortedRevs.slice(0, MAX_BACKFILL_ENTRIES),
      )
      const taskBytes = decoded.reduce((sum, one) => sum + one.bytes, 0)
      if (
        takenTasks > 0 &&
        (totalBytes + taskBytes > byteBudget ||
          accumulated.size + decoded.length > MAX_BACKFILL_ENTRIES ||
          sortedRevs.length > MAX_BACKFILL_ENTRIES)
      )
        break

      if (
        takenTasks === 0 &&
        (taskBytes > byteBudget || sortedRevs.length > MAX_BACKFILL_ENTRIES)
      ) {
        let added = 0
        for (const one of decoded) {
          if (
            added > 0 &&
            (totalBytes + one.bytes > byteBudget ||
              accumulated.size >= MAX_BACKFILL_ENTRIES)
          )
            break
          accumulated.set(one.entry.revision, one)
          totalBytes += one.bytes
          added += 1
        }
        const highestAdded = [...accumulated.keys()]
          .sort((a, b) => a - b)
          .at(-1)
        if (added < sortedRevs.length && highestAdded !== undefined) {
          partialAfter = highestAdded
          lastTaskNewest = candidate.newest + 1
          takenTasks = 1
          break
        }
      } else {
        for (const one of decoded) {
          accumulated.set(one.entry.revision, one)
          totalBytes += one.bytes
        }
      }
      takenTasks += 1
      lastTaskNewest = candidate.newest
    }

    const entries = [...accumulated.values()]
      .sort((left, right) => left.entry.revision - right.entry.revision)
      .map((one) => one.entry)

    const remainingBudget = Math.max(0, byteBudget - totalBytes)
    const contents = yield* inlineContentsForEntries({
      content: input.content,
      owner: ownerId,
      entries,
      maxBlobBytes: inlineBytes,
      maxTotalBytes: remainingBudget,
    })

    const done =
      partialAfter === undefined &&
      !hasMoreBeyondQuery &&
      takenTasks === pageCandidates.length

    return makeBatchAnswer({
      entries,
      contents,
      nextBeforeRevision: done ? null : lastTaskNewest,
      nextAfterRevision: partialAfter,
      done,
    })
  })
