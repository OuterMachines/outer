import { Effect, Schema } from "effect"
import { outerUserBudgetLedger } from "#outer/database/user-budget-ledger-schema"
import { journalPersistence, journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"
import {
  readUserBudgetUsed,
  userBudgetDay,
  userBudgetLedgerRowHeld,
} from "#outer/task/resources/user-budget-day"

export const USAGE_BUDGET_SPENT = "usage.budget-spent"
const USAGE_BUDGET_SPENT_VERSION = 1

const BudgetSpentText = Schema.NonEmptyString

const BudgetSpentAmount = Schema.Int.check(Schema.isGreaterThan(0))

const BudgetSpentTime = Schema.NonEmptyString.check(
  Schema.makeFilter((value) =>
    Number.isFinite(Date.parse(value))
      ? undefined
      : "A budget spend's times are ISO 8601 instants.",
  ),
)

export const UsageBudgetSpentSchema = Schema.Struct({
  entryId: BudgetSpentText,
  personId: BudgetSpentText,
  actingPersonId: Schema.NullOr(BudgetSpentText),
  taskId: BudgetSpentText,
  attemptId: Schema.NullOr(BudgetSpentText),
  meter: BudgetSpentText,
  amount: BudgetSpentAmount,
  limit: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  source: Schema.NullOr(BudgetSpentText),
  occurredAt: BudgetSpentTime,
  recordedAt: BudgetSpentTime,
})
export type UsageBudgetSpent = Schema.Schema.Type<typeof UsageBudgetSpentSchema>

type BudgetSpentSubject = {
  readonly personId: string
  readonly taskId: string
  readonly actingPersonId?: string
  readonly attemptId?: string
  readonly source?: string
}

export const usageBudgetSpentKind = defineJournalKind({
  kind: USAGE_BUDGET_SPENT,
  version: USAGE_BUDGET_SPENT_VERSION,
  group: "usage",
  scope: "context",
  disclosure: "private",
  consumer:
    "The person's daily budgets, enforced the same on each of their computers: every amount one computer spent against a daily meter (an API-cost model call's price, a VM's seconds and their price) is one entry on the paying person's own stream, and each computer adds it once to that day's total, which egress and VM metering check before spending more.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers adds what another one spent to that day's total, and stops spending past the budget, while that computer is asleep.",
  },
  schema: UsageBudgetSpentSchema,
  subject: (value) => Effect.succeed(value.entryId),
  validate: ({ entry, value }) =>
    entry.scope.kind === "context" &&
    entry.scope.context.contextIdentityId === value.personId &&
    entry.author.kind === "runtime" &&
    entry.subject === value.entryId &&
    entry.content.length === 0 &&
    entry.changes.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A budget spend is recorded by the paying person's runtime on that person's own stream, under its own ledger entry id, and carries nothing else.",
          ),
        ),
  summary: ({ value }) =>
    `Spent ${value.amount} of the daily ${value.meter} budget.`,
  fold: ({ value, database }) =>
    Effect.gen(function* () {
      if (yield* userBudgetLedgerRowHeld(database.db, value.entryId)) return
      const recordedAt = new Date(value.recordedAt).toISOString()
      const day = userBudgetDay({
        personId: value.personId,
        meter: value.meter,
        at: new Date(recordedAt),
        timezone: "UTC",
      })
      const usedBefore = yield* readUserBudgetUsed(database.db, day)
      const subject: BudgetSpentSubject = {
        personId: value.personId,
        taskId: value.taskId,
      }
      if (value.actingPersonId !== null)
        Object.assign(subject, { actingPersonId: value.actingPersonId })
      if (value.attemptId !== null)
        Object.assign(subject, { attemptId: value.attemptId })
      if (value.source !== null)
        Object.assign(subject, { source: value.source })
      yield* database.db
        .insert(outerUserBudgetLedger)
        .values({
          entryId: value.entryId,
          personId: value.personId,
          taskId: value.taskId,
          attemptId: value.attemptId,
          meter: value.meter,
          operation: "spend",
          amount: value.amount,
          attemptedAmount: value.amount,
          limit: value.limit ?? 0,
          subjectJson: JSON.stringify(subject),
          recordJson: JSON.stringify({
            ...subject,
            entryId: value.entryId,
            localDay: day.localDay,
            timezone: day.timezone,
            meter: value.meter,
            operation: "spend",
            budgetPolicy: value.limit === null ? "uncapped" : "capped",
            amount: value.amount,
            attemptedAmount: value.amount,
            limit: value.limit,
            usedAfter: Math.max(0, usedBefore + value.amount),
            occurredAt: value.occurredAt,
            createdAt: recordedAt,
          }),
          source: value.source,
          createdAt: recordedAt,
        })
        .onConflictDoNothing({ target: outerUserBudgetLedger.entryId })
    }).pipe(
      Effect.mapError(
        journalPersistence(
          "A budget spend from another computer could not be kept.",
        ),
      ),
    ),
  resetFold: () => Effect.void,
})
