import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { ResourceMeterDebit } from "@outer/services/resource-accounting"
import { Effect } from "effect"
import { costResourceMeterDebits } from "#outer/runtime/services/resource-costing"
import { UserBudgetLedgerService } from "#outer/task/resources/user-budget-ledger"
import { USER_DAILY_USD_MICROS_METER } from "#outer/task/resources/user-budget-policy"
import { UserBudgetPolicyService } from "#outer/task/resources/user-budget-policy-service"

export type ModelSpendingSubject = {
  readonly personId: string
  readonly actingPersonId: string
  readonly taskId: string
  readonly attemptId?: string
}

export type ModelSpendingBudget = {
  readonly usedUp: (personId: string) => Effect.Effect<number | null, Error>
  readonly spend: (input: {
    readonly subject: ModelSpendingSubject
    readonly debit: ResourceMeterDebit
  }) => Effect.Effect<void, Error>
}

export function spendingBudgetUsedUp(limit: number) {
  return `Today's spending budget (${limit} micro-dollars) is used up, so this model call was refused. Raise "billing.usd_micros" in settings.json or continue tomorrow.`
}

export const modelSpendingBudget = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const ledger = yield* UserBudgetLedgerService
  const policies = yield* UserBudgetPolicyService
  const limits = new Map<string, number | null>()
  const limitOf = (personId: string) =>
    policies
      .resolveLimit({
        personId,
        meter: USER_DAILY_USD_MICROS_METER,
      })
      .pipe(
        Effect.tap((limit) => Effect.sync(() => limits.set(personId, limit))),
      )
  const budget: ModelSpendingBudget = {
    usedUp: (personId) =>
      Effect.gen(function* () {
        const known = limits.get(personId)
        const limit = known === undefined ? yield* limitOf(personId) : known
        if (limit === null) return null
        const used = yield* ledger.used({
          personId,
          meter: USER_DAILY_USD_MICROS_METER,
        })
        if (used < limit) return null
        const current = known === undefined ? limit : yield* limitOf(personId)
        return current !== null && used >= current ? current : null
      }),
    spend: (input) =>
      Effect.gen(function* () {
        const cost = yield* costResourceMeterDebits({
          db: database.db,
          debits: [input.debit],
        })
        if (cost.apiUsdMicros === 0) return
        yield* ledger.spend({
          subject: { ...input.subject, source: "model_usd_spend" as const },
          meter: USER_DAILY_USD_MICROS_METER,
          limit: yield* limitOf(input.subject.personId),
          at: new Date(input.debit.occurredAt),
          amount: cost.apiUsdMicros,
        })
      }),
  }
  return budget
})
