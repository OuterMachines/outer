import type { FleetFactScope } from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, between, eq, gt, inArray, lt, ne, sql } from "drizzle-orm"
import { Effect } from "effect"
import type { JournalKind } from "#outer/journal/registry"
import type { JournalPersistenceError } from "#outer/journal/entry"
import {
  journalKindChannel,
  journalScopeChanged,
  journalSubjectRewritten,
} from "#outer/journal/journal-read-cache"
import {
  outerRecords,
  outerJournalHolds,
  recordTakesEffect,
  SET_ASIDE_HELD_NO_REVISION,
  REFUSED_BY_ITS_KIND,
  REFUSED_BY_ITS_STREAM,
  TAKEN_AFTER_SET_ASIDE,
} from "#outer/lead/records-schema"

export type RecordPlace = {
  readonly scopeKind: string
  readonly scopeIdentityId: string
  readonly recordRef: string
  readonly recordFamily: string
  readonly recordSchemaVersion: string
}

export type RecordOrderFold = (
  database: SqliteGatewayDatabaseService,
  place: RecordPlace,
) => Effect.Effect<void, JournalPersistenceError>

type FindKind = (
  group: string,
  recordSchemaVersion: string,
) => JournalKind | undefined
const orderedKinds = new WeakMap<object, FindKind>()

export function registerRecordOrderFolds(
  database: SqliteGatewayDatabaseService,
  find: FindKind,
) {
  orderedKinds.set(database.db, find)
}

const orderFold = (
  database: SqliteGatewayDatabaseService,
  place: RecordPlace,
) =>
  orderedKinds.get(database.db)?.(place.recordFamily, place.recordSchemaVersion)
    ?.orderChanged

const recordsTold = (
  database: SqliteGatewayDatabaseService,
  place: RecordPlace,
) =>
  Effect.gen(function* () {
    yield* journalScopeChanged(
      database,
      place.scopeKind,
      place.scopeIdentityId,
      place.recordRef,
      place.recordFamily,
    )
    const channel = journalKindChannel(place.recordRef, [
      place.recordSchemaVersion,
    ])
    if (channel !== undefined)
      yield* journalScopeChanged(
        database,
        place.scopeKind,
        place.scopeIdentityId,
        channel,
        place.recordFamily,
      )
  })

export const recordsRewrittenTold = (
  database: SqliteGatewayDatabaseService,
  place: RecordPlace,
) =>
  Effect.gen(function* () {
    yield* journalSubjectRewritten(
      database,
      place.scopeKind,
      place.scopeIdentityId,
      place.recordRef,
      place.recordFamily,
    )
    const channel = journalKindChannel(place.recordRef, [
      place.recordSchemaVersion,
    ])
    if (channel !== undefined)
      yield* journalSubjectRewritten(
        database,
        place.scopeKind,
        place.scopeIdentityId,
        channel,
        place.recordFamily,
      )
  })

const rewrittenRecords = new WeakMap<object, Set<string>>()

export const recordsMovedInPlace = (
  database: SqliteGatewayDatabaseService,
  moved: ReadonlyArray<RecordPlace & { readonly recordId: string }>,
) =>
  Effect.gen(function* () {
    const held = rewrittenRecords.get(database.db) ?? new Set<string>()
    rewrittenRecords.set(database.db, held)
    const told = new Set<string>()
    for (const row of moved) {
      held.add(row.recordId)
      const key = `${row.scopeKind}\u0000${row.scopeIdentityId}\u0000${row.recordRef}\u0000${row.recordSchemaVersion}`
      if (told.has(key)) continue
      told.add(key)
      yield* recordsRewrittenTold(database, row)
      yield* orderFold(database, row)?.(database, row) ?? Effect.void
    }
  })

export const insertRecordRow = (
  database: SqliteGatewayDatabaseService,
  row: typeof outerRecords.$inferInsert,
) =>
  Effect.gen(function* () {
    yield* database.db.insert(outerRecords).values(row).run()
    if (rewrittenRecords.get(database.db)?.delete(row.recordId) === true)
      yield* recordsRewrittenTold(database, row)
    else yield* recordsTold(database, row)
  })

export const setAsideRefusedRows = (
  database: SqliteGatewayDatabaseService,
  recordIds: ReadonlyArray<string>,
  reason:
    | typeof REFUSED_BY_ITS_KIND
    | typeof REFUSED_BY_ITS_STREAM = REFUSED_BY_ITS_STREAM,
) =>
  Effect.gen(function* () {
    if (recordIds.length === 0) return
    const rows = yield* database.db
      .select({
        scopeKind: outerRecords.scopeKind,
        scopeIdentityId: outerRecords.scopeIdentityId,
        recordRef: outerRecords.recordRef,
        recordFamily: outerRecords.recordFamily,
        recordSchemaVersion: outerRecords.recordSchemaVersion,
      })
      .from(outerRecords)
      .where(inArray(outerRecords.recordId, [...recordIds]))
      .all()
    yield* database.db
      .update(outerRecords)
      .set({
        state: "set_aside",
        setAsideReason: reason,
        revision: sql`coalesce(${outerRecords.revision}, ${SET_ASIDE_HELD_NO_REVISION})`,
      })
      .where(inArray(outerRecords.recordId, [...recordIds]))
      .run()
    const told = new Set<string>()
    for (const row of rows) {
      const key = `${row.scopeKind}\u0000${row.scopeIdentityId}\u0000${row.recordRef}\u0000${row.recordSchemaVersion}`
      if (told.has(key)) continue
      told.add(key)
      yield* recordsRewrittenTold(database, row)
      yield* orderFold(database, row)?.(database, row) ?? Effect.void
    }
  })

export const taskRecordBetween = (
  database: SqliteGatewayDatabaseService,
  spaceId: string,
  taskId: string,
  after: number,
  before?: number,
) =>
  database.db
    .select({ id: outerRecords.recordId })
    .from(outerRecords)
    .where(
      and(
        eq(outerRecords.scopeKind, "space"),
        eq(outerRecords.scopeIdentityId, spaceId),
        eq(outerRecords.recordRef, taskId),
        eq(outerRecords.stream, "task"),
        recordTakesEffect,
        gt(outerRecords.position, after),
        before === undefined ? undefined : lt(outerRecords.position, before),
      ),
    )
    .limit(1)
    .get()
    .pipe(Effect.map((row) => row !== undefined))

// Protocol 4 persisted these refusal codes on rows finalized at a feed revision.
const refusedAtRevision = new Set<string | null>([
  REFUSED_BY_ITS_STREAM,
  "domain_refused",
  "invalid_entry",
])

export const settleRecordRow = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly recordId: string
    readonly revision: number
    readonly setAside: string | null
  },
) =>
  Effect.gen(function* () {
    const row = yield* database.db
      .select({
        state: outerRecords.state,
        stream: outerRecords.stream,
        position: outerRecords.position,
        revision: outerRecords.revision,
        scopeKind: outerRecords.scopeKind,
        scopeIdentityId: outerRecords.scopeIdentityId,
        recordRef: outerRecords.recordRef,
        recordFamily: outerRecords.recordFamily,
        recordSchemaVersion: outerRecords.recordSchemaVersion,
        setAsideReason: outerRecords.setAsideReason,
      })
      .from(outerRecords)
      .where(eq(outerRecords.recordId, input.recordId))
      .get()
    if (row === undefined) return null
    if (input.setAside !== null)
      yield* database.db
        .delete(outerJournalHolds)
        .where(eq(outerJournalHolds.heldRecordId, input.recordId))
        .run()
    const refusedHere =
      row.state === "set_aside" &&
      ((refusedAtRevision.has(row.setAsideReason) &&
        row.revision === input.revision) ||
        row.setAsideReason === REFUSED_BY_ITS_KIND) &&
      input.setAside === null
    const state =
      input.setAside === null && !refusedHere ? "confirmed" : "set_aside"
    const setAsideReason = refusedHere ? row.setAsideReason : input.setAside
    if (
      row.state === state &&
      row.revision === input.revision &&
      row.setAsideReason === setAsideReason
    )
      return null
    yield* database.db
      .update(outerRecords)
      .set({
        state,
        revision: input.revision,
        position: input.revision,
        setAsideReason,
      })
      .where(eq(outerRecords.recordId, input.recordId))
      .run()
    const rewritten = rewrittenRecords.get(database.db)
    if (
      rewritten?.delete(input.recordId) === true ||
      row.state === "set_aside" ||
      state === "set_aside" ||
      (row.revision !== null && row.revision !== input.revision)
    )
      yield* recordsRewrittenTold(database, row)
    else yield* recordsTold(database, row)
    const refold = orderFold(database, row)
    if (refold !== undefined) {
      // Confirming the latest provisional write usually leaves its relative
      // order unchanged. Pending positions can tie after a fork rolls back.
      const changed =
        row.state === "set_aside" ||
        state === "set_aside" ||
        (yield* database.db
          .select({ id: outerRecords.recordId })
          .from(outerRecords)
          .where(
            and(
              eq(outerRecords.scopeKind, row.scopeKind),
              eq(outerRecords.scopeIdentityId, row.scopeIdentityId),
              eq(outerRecords.recordRef, row.recordRef),
              eq(outerRecords.recordFamily, row.recordFamily),
              between(
                outerRecords.position,
                Math.min(row.position, input.revision),
                Math.max(row.position, input.revision),
              ),
              ne(outerRecords.recordId, input.recordId),
            ),
          )
          .limit(1)
          .get()) !== undefined
      if (changed) yield* refold(database, row)
    }
    if (row.state === "set_aside" && state === "confirmed")
      return {
        recordId: input.recordId,
        reason: TAKEN_AFTER_SET_ASIDE,
      }
    if (
      state === "set_aside" &&
      (row.state !== state || row.setAsideReason !== setAsideReason)
    )
      return { recordId: input.recordId, reason: setAsideReason ?? "" }
    if (
      state === "confirmed" &&
      row.stream === "task" &&
      row.scopeKind === "space" &&
      (yield* taskRecordBetween(
        database,
        row.scopeIdentityId,
        row.recordRef,
        Math.min(input.revision, row.position),
        Math.max(input.revision, row.position),
      ))
    )
      return {
        recordId: input.recordId,
        reason: "reordered in the lead's feed",
      }
    return null
  })

const streamHeadForgetters = new WeakMap<
  object,
  Array<(scope: FleetFactScope, subject: string) => void>
>()

export const forgetStreamHeadsWhenApplied = (
  database: SqliteGatewayDatabaseService,
  forget: (scope: FleetFactScope, subject: string) => void,
) =>
  Effect.sync(() => {
    const known = streamHeadForgetters.get(database.db)
    if (known === undefined) streamHeadForgetters.set(database.db, [forget])
    else known.push(forget)
  })

export const streamRecordApplied = (
  database: SqliteGatewayDatabaseService,
  scope: FleetFactScope,
  subject: string,
) =>
  Effect.sync(() => {
    for (const forget of streamHeadForgetters.get(database.db) ?? [])
      forget(scope, subject)
  })
