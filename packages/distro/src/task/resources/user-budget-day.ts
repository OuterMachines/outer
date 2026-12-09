import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, gte, lt, sql } from "drizzle-orm"
import { DateTime, Effect, Option } from "effect"
import { outerUserBudgetLedger } from "#outer/database/user-budget-ledger-schema"
import { UserBudgetPolicyService } from "#outer/task/resources/user-budget-policy-service"

type BudgetDatabase = SqliteGatewayDatabaseService["db"]

const USER_BUDGET_DAY_TIME_ZONE_WITHOUT_SETTING = "UTC"

type UserBudgetDay = {
  readonly personId: string
  readonly meter: string
  readonly timezone: string
  readonly localDay: string
  readonly startsAt: string
  readonly endsAt: string
}

const zonedOrUtc = (at: Date, timezone: string) =>
  Option.match(DateTime.makeZoned(at, { timeZone: timezone }), {
    onSome: (zoned) => ({ zoned, timezone }),
    onNone: () => ({
      zoned: DateTime.makeZonedUnsafe(at, {
        timeZone: USER_BUDGET_DAY_TIME_ZONE_WITHOUT_SETTING,
      }),
      timezone: USER_BUDGET_DAY_TIME_ZONE_WITHOUT_SETTING,
    }),
  })

export function userBudgetDay(input: {
  readonly personId: string
  readonly meter: string
  readonly at: Date
  readonly timezone: string
}): UserBudgetDay {
  const { zoned, timezone } = zonedOrUtc(input.at, input.timezone)
  const starts = DateTime.startOf(zoned, "day")
  const ends = DateTime.startOf(DateTime.add(starts, { days: 1 }), "day")
  return {
    personId: input.personId,
    meter: input.meter,
    timezone,
    localDay: DateTime.formatIsoDate(zoned),
    startsAt: DateTime.toDateUtc(starts).toISOString(),
    endsAt: DateTime.toDateUtc(ends).toISOString(),
  }
}

export const userBudgetTimeZone = (personId: string) =>
  Effect.gen(function* () {
    const policies = yield* Effect.serviceOption(UserBudgetPolicyService)
    if (Option.isNone(policies))
      return USER_BUDGET_DAY_TIME_ZONE_WITHOUT_SETTING
    return yield* policies.value.resolveTimeZone({ personId }).pipe(
      Effect.map(
        (timeZone) => timeZone ?? USER_BUDGET_DAY_TIME_ZONE_WITHOUT_SETTING,
      ),
      Effect.catch(() =>
        Effect.succeed(USER_BUDGET_DAY_TIME_ZONE_WITHOUT_SETTING),
      ),
    )
  })

export function readUserBudgetUsed(db: BudgetDatabase, day: UserBudgetDay) {
  return db
    .select({
      used: sql<number>`COALESCE(SUM(${outerUserBudgetLedger.amount}), 0)`,
    })
    .from(outerUserBudgetLedger)
    .where(
      and(
        eq(outerUserBudgetLedger.personId, day.personId),
        eq(outerUserBudgetLedger.meter, day.meter),
        gte(outerUserBudgetLedger.createdAt, day.startsAt),
        lt(outerUserBudgetLedger.createdAt, day.endsAt),
      ),
    )
    .get()
    .pipe(Effect.map((row) => Math.max(0, row?.used ?? 0)))
}

export function userBudgetLedgerRowHeld(db: BudgetDatabase, entryId: string) {
  return db
    .select({ entryId: outerUserBudgetLedger.entryId })
    .from(outerUserBudgetLedger)
    .where(eq(outerUserBudgetLedger.entryId, entryId))
    .get()
    .pipe(Effect.map((row) => row !== undefined))
}
