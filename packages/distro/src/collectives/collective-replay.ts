import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { webCryptoFleetEd25519Verifier } from "@outer/gate/gateway-registry-crypto"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, gt, inArray } from "drizzle-orm"
import { Effect, Schema } from "effect"
import {
  outerCollectiveContexts,
  outerCollectiveGateways,
  outerCollectiveInvites,
  outerCollectiveMemberships,
  outerCollectivePolicies,
} from "#outer/database/collective-context-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { resolveJournalEntry } from "#outer/journal/content"
import {
  journalPersistence,
  journalRefusal,
  type JournalEntry,
} from "#outer/journal/entry"
import { recordsRewrittenTold } from "#outer/journal/record-rows"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import type { JournalKind, JournalKinds } from "#outer/journal/registry"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import {
  outerJournalHolds,
  outerRecords,
  RECORD_PENDING_POSITION,
  REFUSED_BY_ITS_KIND,
  REFUSED_BY_ITS_STREAM,
  SET_ASIDE_HELD_NO_REVISION,
} from "#outer/lead/records-schema"
import { outerLeadFeed } from "#outer/lead/lead-schema"
import { bumpManagedPolicyRevision } from "#outer/managed-policy/policy-revision"

type RecordRow = typeof outerRecords.$inferSelect

const scopeOf = (scopeId: string) =>
  and(
    eq(outerRecords.scopeKind, "collective"),
    eq(outerRecords.scopeIdentityId, scopeId),
    eq(outerRecords.recordRef, "collective"),
    eq(outerRecords.recordFamily, "configuration"),
  )

const clearProjection = (database: SqliteGatewayDatabaseService, id: string) =>
  Effect.gen(function* () {
    for (const table of [
      outerCollectiveInvites,
      outerCollectiveGateways,
      outerCollectivePolicies,
      outerCollectiveMemberships,
      outerCollectiveContexts,
    ] as const)
      yield* database.db
        .delete(table)
        .where(eq(table.collectiveContextId, id))
        .run()
    yield* bumpManagedPolicyRevision(database)
    yield* publishRecordsChanges(database, [{ scope: "computers" }])
  }).pipe(
    Effect.mapError(
      journalPersistence("The collective's projection could not be reset."),
    ),
  )

// The feed owns confirmed history. Its receipt can be removed once the exact
// feed entry is known to be available for normal intake to retry.
function returnToIntake(
  database: SqliteGatewayDatabaseService,
  row: RecordRow,
) {
  return Effect.gen(function* () {
    const item = yield* database.db
      .select({ id: outerLeadFeed.itemId })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, row.owner),
          eq(outerLeadFeed.itemId, row.recordId),
          eq(outerLeadFeed.revision, row.position),
        ),
      )
      .get()
    if (item === undefined) return false
    yield* database.db
      .delete(outerJournalHolds)
      .where(eq(outerJournalHolds.heldRecordId, row.recordId))
      .run()
    yield* database.db
      .delete(outerRecords)
      .where(eq(outerRecords.recordId, row.recordId))
      .run()
    yield* recordsRewrittenTold(database, row)
    return true
  }).pipe(
    Effect.mapError(
      journalPersistence(
        "The collective record could not be queued for intake.",
      ),
    ),
  )
}

const recordOutcome = (
  database: SqliteGatewayDatabaseService,
  row: RecordRow,
  accepted: boolean,
) =>
  Effect.gen(function* () {
    if (accepted === (row.state !== "set_aside")) return
    const pending = row.position >= RECORD_PENDING_POSITION
    yield* database.db
      .update(outerRecords)
      .set({
        state: accepted ? (pending ? "pending" : "confirmed") : "set_aside",
        revision: pending
          ? accepted
            ? null
            : SET_ASIDE_HELD_NO_REVISION
          : row.position,
        setAsideReason: accepted ? null : REFUSED_BY_ITS_STREAM,
      })
      .where(eq(outerRecords.recordId, row.recordId))
      .run()
    yield* recordsRewrittenTold(database, row)
  }).pipe(
    Effect.mapError(
      journalPersistence(
        "The collective record's outcome could not be written.",
      ),
    ),
  )

// The seven kinds share one projection. An earlier invite can undo a later
// acceptance, and with it the authority to change the roster, a Gateway or policy.
export function collectiveRecordOrder() {
  const versions = new Map<string, JournalKind>()
  const replay = (
    database: SqliteGatewayDatabaseService,
    id: string,
    incoming?: JournalEntry,
  ) =>
    Effect.gen(function* () {
      const rows = yield* database.db
        .select({ record: outerRecords, hold: outerJournalHolds.heldRecordId })
        .from(outerRecords)
        .leftJoin(
          outerJournalHolds,
          eq(outerRecords.recordId, outerJournalHolds.heldRecordId),
        )
        .where(
          and(
            scopeOf(id),
            inArray(outerRecords.recordSchemaVersion, [...versions.keys()]),
          ),
        )
        .orderBy(asc(outerRecords.position), asc(outerRecords.recordId))
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "The collective's ordered records could not be read.",
            ),
          ),
        )
      yield* clearProjection(database, id)
      // A losing cause has been seen but cannot authorize an answer.
      const entries = new Map<string, JournalEntry>()
      const seen = new Set<string>()
      let founded = false
      for (const { record: row, hold } of rows) {
        const kind = versions.get(row.recordSchemaVersion)
        if (kind === undefined || (hold !== null && hold !== incoming?.entryId))
          continue
        if (
          row.state === "set_aside" &&
          row.setAsideReason !== REFUSED_BY_ITS_STREAM
        ) {
          seen.add(row.recordId)
          continue
        }
        const entry =
          incoming?.entryId === row.recordId
            ? incoming
            : yield* resolveJournalEntry(
                {
                  record: yield* decodeStoredRecord(row.recordJson).pipe(
                    Effect.mapError(
                      journalPersistence(
                        "The collective record could not be read.",
                      ),
                    ),
                  ),
                  revision:
                    row.position >= RECORD_PENDING_POSITION
                      ? null
                      : row.position,
                },
                database,
              )
        const causes = entry.causes.flatMap((cause) => {
          const found = entries.get(cause.factId)
          return found === undefined ? [] : [found]
        })
        const accepted = yield* Effect.gen(function* () {
          if (!founded && !kind.opensScope)
            return yield* journalRefusal(
              "awaits_record",
              "The collective's founding record has not arrived.",
            )
          yield* kind.fold({
            entry,
            causes,
            stream: [],
            database,
            localComputerId: null,
          })
          return true
        }).pipe(
          Effect.catchTag("JournalRefusal", (failure) => {
            if (
              failure.code === "domain_refused" &&
              failure.cause === undefined
            )
              return entry.entryId === incoming?.entryId
                ? Effect.fail(failure)
                : Effect.succeed(false)
            if (failure.code === "awaits_record") {
              const rejectedCause =
                founded &&
                entry.causes.length > 0 &&
                entry.causes.every((cause) => seen.has(cause.factId))
              if (entry.entryId === incoming?.entryId)
                return Effect.fail(
                  rejectedCause
                    ? journalRefusal(
                        "domain_refused",
                        "This invite answer cites an invite that was set aside.",
                      )
                    : failure,
                )
              if (!rejectedCause) return Effect.succeed(null)
              return Effect.succeed(false)
            }
            return Effect.fail(failure)
          }),
        )
        if (accepted === null && (yield* returnToIntake(database, row)))
          continue
        seen.add(row.recordId)
        if (accepted) {
          entries.set(entry.entryId, entry)
          if (kind.opensScope) founded = true
        }
        yield* recordOutcome(database, row, accepted === true)
      }
    })
  return <Kind extends JournalKind>(kind: Kind): Kind => {
    for (const version of kind.recordSchemaVersions) versions.set(version, kind)
    return {
      ...kind,
      orderChanged: (
        database: SqliteGatewayDatabaseService,
        place: { readonly scopeIdentityId: string },
      ) =>
        replay(database, place.scopeIdentityId).pipe(
          Effect.mapError(
            journalPersistence(
              "The collective's changed record order could not be folded.",
            ),
          ),
        ),
      fold: (input) =>
        Effect.gen(function* () {
          const { entry, database } = input
          // Locally authored records are checked before insertion against the current
          // projection, including this computer's pending choices.
          if (entry.revision === null || entry.scope.kind !== "collective")
            return yield* kind.fold(input)
          const id = entry.scope.collective.collectiveContextId
          const later = yield* database.db
            .select({ id: outerRecords.recordId })
            .from(outerRecords)
            .where(and(scopeOf(id), gt(outerRecords.position, entry.revision)))
            .limit(1)
            .get()
            .pipe(
              Effect.mapError(
                journalPersistence(
                  "The collective record's place could not be read.",
                ),
              ),
            )
          if (later !== undefined) return yield* replay(database, id, entry)
          return yield* kind.fold(input).pipe(
            Effect.catchTag("JournalRefusal", (failure) =>
              // A settled losing cause is deliberately absent from the ordinary
              // effective-entry lookup. Replay distinguishes it from an unseen invite.
              failure.code === "awaits_record" && entry.causes.length > 0
                ? replay(database, id, entry)
                : Effect.fail(failure),
            ),
          )
        }),
    }
  }
}

// Protocol 4 used one reason for both an invalid signed record and a valid
// record that lost to the local projection. Revalidate before reconsidering
// any such record. The normalized reasons consume this repair queue.
export function repairLegacyCollectiveOrder(
  database: SqliteGatewayDatabaseService,
  registry: JournalKinds["Service"],
) {
  const legacy = and(
    eq(outerRecords.scopeKind, "collective"),
    eq(outerRecords.recordRef, "collective"),
    eq(outerRecords.recordFamily, "configuration"),
    eq(outerRecords.state, "set_aside"),
    inArray(outerRecords.setAsideReason, ["domain_refused", "invalid_entry"]),
  )
  return Effect.gen(function* () {
    const scopes = yield* database.db
      .selectDistinct({ id: outerRecords.scopeIdentityId })
      .from(outerRecords)
      .where(legacy)
      .all()
    for (const { id } of scopes)
      yield* withSqliteTransaction(
        Effect.gen(function* () {
          const rows = yield* database.db
            .select()
            .from(outerRecords)
            .where(and(legacy, eq(outerRecords.scopeIdentityId, id)))
            .all()
          let repair: JournalKind["orderChanged"]
          let place: RecordRow | undefined
          for (const row of rows) {
            const kind = registry.find(
              row.recordFamily,
              row.recordSchemaVersion,
            )
            if (kind?.orderChanged === undefined) continue
            const record = yield* decodeStoredRecord(row.recordJson)
            const valid = yield* resolveJournalEntry(
              { record, revision: row.revision },
              database,
            ).pipe(
              Effect.flatMap((entry) => registry.validateResolved(kind, entry)),
              Effect.as(true),
              Effect.catchTag("JournalRefusal", (failure) => {
                if (failure.code === "content_missing")
                  return Effect.succeed(null)
                return (failure.code === "invalid_entry" ||
                  failure.code === "domain_refused") &&
                  (failure.cause === undefined ||
                    Schema.isSchemaError(failure.cause))
                  ? Effect.succeed(false)
                  : Effect.fail(failure)
              }),
            )
            if (valid === null) {
              // Keep the signed feed record. Clearing its stale receipt makes
              // ordinary intake fetch the missing value before trying it again.
              yield* returnToIntake(database, row)
              continue
            }
            yield* database.db
              .update(outerRecords)
              .set({
                setAsideReason: valid
                  ? REFUSED_BY_ITS_STREAM
                  : REFUSED_BY_ITS_KIND,
              })
              .where(eq(outerRecords.recordId, row.recordId))
              .run()
            if (valid) {
              repair = kind.orderChanged
              place = row
            }
          }
          if (repair !== undefined && place !== undefined)
            yield* repair(database, place)
        }),
        database,
      )
  }).pipe(
    Effect.provideService(FleetEd25519Verifier, webCryptoFleetEd25519Verifier),
    Effect.mapError(
      journalPersistence(
        "Previously conflicting collective records could not be reconciled.",
      ),
    ),
  )
}
