import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, gt, gte, isNotNull, isNull } from "drizzle-orm"
import { Cause, Clock, Effect, Schema } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { outerUserBudgetLedger } from "#outer/database/user-budget-ledger-schema"
import {
  FLEET_ROUND_SPACING_MILLIS,
  type FleetRound,
  openFleetChanges,
  roundsOnChange,
} from "#outer/fleet/fleet-changes"
import { Journal } from "#outer/journal/journal-service"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  outerResourceDebits,
  resourceMeterDebitFromRow,
} from "#outer/task/resources/resource-debits"
import { commitUsageDebitEntry } from "#outer/task/resources/usage-debit-entry"
import { commitUsageBudgetSpentEntry } from "#outer/task/resources/usage-budget-spent-entry"
import {
  budgetSpentOf,
  UserBudgetLedgerEntrySchema,
} from "#outer/task/resources/user-budget-ledger"

const BUDGET_SPENDS_CAUGHT_UP_MILLIS = 48 * 60 * 60 * 1000

const decodeLedgerEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(UserBudgetLedgerEntrySchema),
)

function debitsNotYetEntries() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select({ debit: outerResourceDebits })
      .from(outerResourceDebits)
      .leftJoin(
        outerFleetFacts,
        and(
          eq(outerFleetFacts.scopeKind, "space"),
          eq(outerFleetFacts.scopeIdentityId, outerResourceDebits.spaceId),
          eq(outerFleetFacts.recordFamily, "usage"),
          eq(outerFleetFacts.recordRef, outerResourceDebits.debitId),
        ),
      )
      .where(
        and(
          isNotNull(outerResourceDebits.spaceId),
          isNull(outerFleetFacts.factId),
        ),
      )
      .all()
  })
}

function budgetSpendsNotYetEntries(since: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select({ recordJson: outerUserBudgetLedger.recordJson })
      .from(outerUserBudgetLedger)
      .leftJoin(
        outerFleetFacts,
        and(
          eq(outerFleetFacts.scopeKind, "context"),
          eq(outerFleetFacts.scopeIdentityId, outerUserBudgetLedger.personId),
          eq(outerFleetFacts.recordFamily, "usage"),
          eq(outerFleetFacts.recordRef, outerUserBudgetLedger.entryId),
        ),
      )
      .where(
        and(
          gte(outerUserBudgetLedger.createdAt, since),
          gt(outerUserBudgetLedger.amount, 0),
          isNull(outerFleetFacts.factId),
        ),
      )
      .all()
  })
}

export function startUsageCatchUp() {
  return Effect.gen(function* () {
    const hub = yield* openFleetChanges(yield* SqliteGatewayDatabase)
    const pairings = yield* OuterComputerPairingRepository
    const services = yield* Effect.context<
      SqliteGatewayDatabase | Journal | SpaceRepository
    >()
    const round = Effect.gen(function* () {
      if ((yield* pairings.listActivePairedComputers()).length === 0) return
      for (const { debit } of yield* debitsNotYetEntries()) {
        const spaceId = debit.spaceId
        if (spaceId === null) continue
        yield* resourceMeterDebitFromRow(debit).pipe(
          Effect.flatMap((read) => commitUsageDebitEntry(read, spaceId)),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A usage debit could not be recorded for the person's other computers.",
                  { debitId: debit.debitId, cause },
                ),
          ),
        )
      }
      const since = new Date(
        (yield* Clock.currentTimeMillis) - BUDGET_SPENDS_CAUGHT_UP_MILLIS,
      ).toISOString()
      for (const { recordJson } of yield* budgetSpendsNotYetEntries(since)) {
        yield* decodeLedgerEntry(recordJson).pipe(
          Effect.flatMap((entry) =>
            commitUsageBudgetSpentEntry(budgetSpentOf(entry)),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A budget spend could not be recorded for the person's other computers.",
                  { cause },
                ),
          ),
        )
      }
    })
    yield* roundsOnChange({
      hub,
      settleMillis: { paired: FLEET_ROUND_SPACING_MILLIS },
      atOnce: ["paired"],
      localWakes: Effect.succeed(false),
      name: "fleet.usage-catch-up",
      round: round.pipe(
        Effect.provide(services),
        Effect.as<FleetRound>({ unsettled: false, dueAt: null }),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not bring its earlier usage to the person's other computers yet.",
                Cause.squash(cause),
              ).pipe(Effect.as<FleetRound>({ unsettled: true, dueAt: null })),
        ),
      ),
    }).pipe(Effect.forkScoped)
  })
}
