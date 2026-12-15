import { recoverTaskCoverage } from "#outer/database/current-schema/migrations/20261208031338_task_convergence/data"
import { recoverPartialTaskFolds } from "#outer/database/current-schema/migrations/20261208040210_recover_partial_task_folds/data"
import { removeOutwardEffectsAndReach } from "#outer/database/current-schema/migrations/20261209211628_remove_outward_effects_and_reach/data"
import { backfillTaskTreeBudgets } from "#outer/database/current-schema/migrations/20261215163011_task_tree_budgets/data"
import type { CurrentSchemaDataStep } from "@outer/effect-drizzle-sqlite/current-schema"

type ProductStoreDataStep = {
  readonly rewrites: ReadonlyArray<string>
  readonly run: CurrentSchemaDataStep
}

export const productStoreDataSteps: ReadonlyMap<string, ProductStoreDataStep> =
  new Map([
    [
      "20261208031338_task_convergence",
      { rewrites: [], run: recoverTaskCoverage },
    ],
    [
      "20261208040210_recover_partial_task_folds",
      { rewrites: [], run: recoverPartialTaskFolds },
    ],
    [
      "20261209211628_remove_outward_effects_and_reach",
      {
        rewrites: ["outer_tasks.definition_json"],
        run: removeOutwardEffectsAndReach,
      },
    ],
    [
      "20261215163011_task_tree_budgets",
      { rewrites: [], run: backfillTaskTreeBudgets },
    ],
  ])
