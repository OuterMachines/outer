import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { ResourceMeterDebit } from "@outer/services/resource-accounting"
import { Effect } from "effect"
import { costResourceMeterDebits } from "#outer/runtime/services/resource-costing"
import {
  spentTaskBudget,
  type TaskBudgetFigure,
} from "#outer/task/resources/task-budgets"
import { agentBudgetText } from "#outer/task/resources/task-budget-text"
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
  readonly treeUsedUp: (
    taskId: string,
  ) => Effect.Effect<TaskBudgetFigure | undefined, Error>
  readonly spend: (input: {
    readonly subject: ModelSpendingSubject
    readonly debit: ResourceMeterDebit
  }) => Effect.Effect<void, Error>
}

export function spendingBudgetUsedUp(limit: number) {
  return `Today's spending budget (${limit} micro-dollars) is used up, so this model call was refused. Raise "billing.usd_micros" in settings.json or continue tomorrow.`
}

export function treeBudgetUsedUp(figure: TaskBudgetFigure) {
  return `${agentBudgetText(figure)}, so this model call was refused. The work is paused until the person raises the budget${figure.period === "month" ? " or the next month begins" : ""}.`
}

export const modelSpendingBudget = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const ledger = yield* UserBudgetLedgerService
  const policies = yield* UserBudgetPolicyService
  const limitOf = (personId: string) =>
    policies.resolveLimit({
      personId,
      meter: USER_DAILY_USD_MICROS_METER,
    })
  const budget: ModelSpendingBudget = {
    treeUsedUp: (taskId) =>
      spentTaskBudget(taskId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(UserBudgetPolicyService, policies),
      ),
    usedUp: (personId) =>
      Effect.gen(function* () {
        const limit = yield* limitOf(personId)
        if (limit === null) return null
        const used = yield* ledger.used({
          personId,
          meter: USER_DAILY_USD_MICROS_METER,
        })
        return used >= limit ? limit : null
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
