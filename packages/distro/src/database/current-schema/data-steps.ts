import type { CurrentSchemaDataStep } from "@outer/effect-drizzle-sqlite/current-schema"
import { mergesAskedAtTurnEndsWait } from "#outer/database/current-schema/migrations/20261125192129_git_like_tasks/data"
import { eventTasksGone } from "#outer/database/current-schema/migrations/20261126040055_event_tasks_gone/data"

type ProductStoreDataStep = {
  readonly rewrites: ReadonlyArray<string>
  readonly run: CurrentSchemaDataStep
}

export const productStoreDataSteps: ReadonlyMap<string, ProductStoreDataStep> =
  new Map([
    [
      "20261125192129_git_like_tasks",
      { rewrites: [], run: mergesAskedAtTurnEndsWait },
    ],
    [
      "20261126040055_event_tasks_gone",
      {
        rewrites: [
          "outer_tasks.definition_json",
          "outer_tasks.settlement_json",
          "outer_tasks.revision_json",
        ],
        run: eventTasksGone,
      },
    ],
  ])
