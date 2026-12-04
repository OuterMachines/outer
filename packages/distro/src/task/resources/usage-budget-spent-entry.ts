import { personRef } from "@outer/gate/contracts/context-identity"
import { Effect } from "effect"
import { Journal } from "#outer/journal/journal-service"
import {
  USAGE_BUDGET_SPENT,
  type UsageBudgetSpent,
  usageBudgetSpentKind,
} from "#outer/task/resources/usage-budget-spent"

export function commitUsageBudgetSpentEntry(spent: UsageBudgetSpent) {
  return Effect.gen(function* () {
    const value = yield* usageBudgetSpentKind.encode(spent)
    yield* (yield* Journal).commit({
      owner: personRef(spent.personId),
      kind: USAGE_BUDGET_SPENT,
      subject: spent.entryId,
      idempotencyKey: `usage-budget-spent:${spent.entryId}`,
      input: value,
      author: { kind: "runtime", personId: spent.personId },
      decide: Effect.succeed([
        {
          kind: usageBudgetSpentKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}
