import type { LeadOwner } from "@outer/gate/contracts/lead"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, desc, eq } from "drizzle-orm"
import { Clock, Effect, Semaphore } from "effect"
import {
  outerLeadFeed,
  outerOfflineClocks,
  outerOfflineWithdrawals,
} from "#outer/lead/lead-schema"

const CLOCK_MARGIN = 30_000
const CLOCK_RECORD_EVERY = 10_000
type Withdrawal = typeof outerOfflineWithdrawals.$inferSelect
const matches = (request: Withdrawal) =>
  and(
    eq(outerOfflineWithdrawals.owner, request.owner),
    eq(outerOfflineWithdrawals.host, request.host),
    eq(outerOfflineWithdrawals.peer, request.peer),
    eq(outerOfflineWithdrawals.spaceId, request.spaceId),
  )

export const offlineGuardState = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const db = database.db
    const serial = yield* Semaphore.make(1)
    const observed = new Map<string, number>()
    const observe = (owner: LeadOwner) =>
      serial.withPermits(1)(
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const row = yield* db
            .select()
            .from(outerOfflineClocks)
            .where(eq(outerOfflineClocks.owner, id))
            .get()
          const now = yield* Clock.currentTimeMillis
          const last = yield* db
            .select({ at: outerLeadFeed.at })
            .from(outerLeadFeed)
            .where(eq(outerLeadFeed.owner, id))
            .orderBy(desc(outerLeadFeed.revision))
            .get()
          if (!last) return undefined
          const feed = Date.parse(last.at)
          if (!Number.isFinite(feed)) return undefined
          const high = Math.max(
            now,
            observed.get(id) ?? 0,
            row?.observedAt ?? 0,
            feed,
          )
          observed.set(id, high)
          const uncertain = now + CLOCK_MARGIN < high
          const invalidBefore = uncertain ? high : (row?.invalidBefore ?? null)
          if (
            !row ||
            high - row.observedAt >= CLOCK_RECORD_EVERY ||
            row.invalidBefore !== invalidBefore
          ) {
            yield* db
              .insert(outerOfflineClocks)
              .values({ owner: id, observedAt: high, invalidBefore })
              .onConflictDoUpdate({
                target: outerOfflineClocks.owner,
                set: { observedAt: high, invalidBefore },
              })
          }
          if (uncertain) return undefined
          return { now, invalidBefore }
        }),
      )
    const revoke = (request: Withdrawal) =>
      db
        .insert(outerOfflineWithdrawals)
        .values(request)
        .onConflictDoNothing()
        .pipe(Effect.asVoid)
    const clear = (request: Withdrawal) =>
      db
        .delete(outerOfflineWithdrawals)
        .where(matches(request))
        .pipe(Effect.asVoid)
    const revoked = (request: Withdrawal) =>
      db
        .select()
        .from(outerOfflineWithdrawals)
        .where(matches(request))
        .get()
        .pipe(Effect.map((row) => row !== undefined))
    const pending = db.select().from(outerOfflineWithdrawals).all()
    return { observe, revoke, clear, revoked, pending }
  })
