import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, gt, gte, isNotNull, isNull } from "drizzle-orm"
import { Cause, Clock, Effect, Schema } from "effect"
import { outerUserBudgetLedger } from "#outer/database/user-budget-ledger-schema"
import { outerRecords } from "#outer/lead/records-schema"
import {
  outerResourceDebits,
  resourceMeterDebitFromRow,
} from "#outer/task/resources/resource-debits"
import { commitUsageBudgetSpentEntry } from "#outer/task/resources/usage-budget-spent-entry"
import { commitUsageDebitEntry } from "#outer/task/resources/usage-debit-entry"
import {
  budgetSpentOf,
  UserBudgetLedgerEntrySchema,
} from "#outer/task/resources/user-budget-ledger"

const BUDGET_SPENDS_CAUGHT_UP_MILLIS = 48 * 60 * 60 * 1000

const decodeLedgerEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(UserBudgetLedgerEntrySchema),
)

const debitsNotYetRecords = (personId: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select({ debit: outerResourceDebits })
      .from(outerResourceDebits)
      .leftJoin(
        outerRecords,
        and(
          eq(outerRecords.scopeKind, "space"),
          eq(outerRecords.scopeIdentityId, outerResourceDebits.spaceId),
          eq(outerRecords.recordFamily, "usage"),
          eq(outerRecords.recordRef, outerResourceDebits.debitId),
        ),
      )
      .where(
        and(
          eq(outerResourceDebits.personId, personId),
          isNotNull(outerResourceDebits.spaceId),
          isNull(outerRecords.recordId),
        ),
      )
      .all()
  })

const budgetSpendsNotYetRecords = (personId: string, since: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select({ recordJson: outerUserBudgetLedger.recordJson })
      .from(outerUserBudgetLedger)
      .leftJoin(
        outerRecords,
        and(
          eq(outerRecords.scopeKind, "context"),
          eq(outerRecords.scopeIdentityId, outerUserBudgetLedger.personId),
          eq(outerRecords.recordFamily, "usage"),
          eq(outerRecords.recordRef, outerUserBudgetLedger.entryId),
        ),
      )
      .where(
        and(
          eq(outerUserBudgetLedger.personId, personId),
          gte(outerUserBudgetLedger.createdAt, since),
          gt(outerUserBudgetLedger.amount, 0),
          isNull(outerRecords.recordId),
        ),
      )
      .all()
  })

const told = (what: string) => (cause: Cause.Cause<unknown>) =>
  Cause.hasInterruptsOnly(cause)
    ? Effect.interrupt
    : Effect.logWarning(
        `${what} could not be recorded for the person's other computers.`,
        { cause: Cause.pretty(cause) },
      )

export const catchUpUsage = (personId: string) =>
  Effect.gen(function* () {
    for (const { debit } of yield* debitsNotYetRecords(personId)) {
      const spaceId = debit.spaceId
      if (spaceId === null) continue
      yield* resourceMeterDebitFromRow(debit).pipe(
        Effect.flatMap((read) => commitUsageDebitEntry(read, spaceId)),
        Effect.catchCause(told("A usage debit")),
      )
    }
    const since = new Date(
      (yield* Clock.currentTimeMillis) - BUDGET_SPENDS_CAUGHT_UP_MILLIS,
    ).toISOString()
    for (const { recordJson } of yield* budgetSpendsNotYetRecords(
      personId,
      since,
    ))
      yield* decodeLedgerEntry(recordJson).pipe(
        Effect.flatMap((entry) =>
          commitUsageBudgetSpentEntry(budgetSpentOf(entry)),
        ),
        Effect.catchCause(told("A budget spend")),
      )
  })
