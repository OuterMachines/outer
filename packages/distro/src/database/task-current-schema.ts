import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { sql } from "drizzle-orm"
import { authoringAdmissionCurrentSchemaModule } from "#outer/database/authoring-admission-schema"
import {
  outerRuntimeEventReceipts,
  outerRuntimeEvents,
} from "#outer/database/runtime-event-schema"
import { outerResourceDebits } from "#outer/database/resource-debit-schema"
import {
  outerResourcePriceTables,
  outerResourcePricingRates,
} from "#outer/database/resource-pricing-schema"
import {
  outerSearchDocuments,
  outerSearchPostings,
} from "#outer/database/search-index-schema"
import {
  outerAdmitSubmissionCommands,
  outerPluginVersionAnswers,
  outerRequestTaskProjection,
  outerTaskPrivateStateRetirements,
  outerTaskTriggerSources,
  outerTaskSourceEventRepairs,
} from "#outer/database/task-schema"
import { outerUserBudgetLedger } from "#outer/database/user-budget-ledger-schema"
import { outerTaskCancellationIntents } from "#outer/database/task-cancellation-schema"
import { outerScheduleRootLifts } from "#outer/database/schedule-root-lift-schema"
import { outerTaskRaises } from "#outer/database/task-raise-schema"
import {
  outerTaskResourceLedger,
  outerTaskResourceTotals,
} from "#outer/database/task-resource-meter-schema"

const taskCurrentSchemaTables = {
  outerTaskSourceEventRepairs,
  outerTaskTriggerSources,
  outerTaskPrivateStateRetirements,
  outerAdmitSubmissionCommands,
  outerTaskRaises,
} as const

const taskDrizzleCurrentSchemaModule = currentSchemaModuleFromDrizzleTables({
  id: "task.task-product",
  owner: "@outer/distro/task",
  tables: Object.values(taskCurrentSchemaTables),
})

const immutableTaskSpaceTrigger = {
  id: "task.task-product.trigger.outer_tasks_space_immutable",
  object: {
    type: "trigger" as const,
    name: "outer_tasks_space_immutable",
    tableName: "outer_tasks",
  },
  statement: sql.raw(
    "CREATE TRIGGER outer_tasks_space_immutable BEFORE UPDATE OF space_id ON outer_tasks WHEN NEW.space_id IS NOT OLD.space_id BEGIN SELECT RAISE(ABORT, 'a root Task belongs to one fixed Space'); END",
  ),
}

const replaceTaskTriggerSources =
  "DELETE FROM outer_task_trigger_sources WHERE task_id = NEW.task_id; INSERT INTO outer_task_trigger_sources (task_id, trigger_key, source_kind, source_ref, space_id) SELECT NEW.task_id, json_extract(owned.value, '$.key'), json_extract(owned.value, '$.source.kind'), CASE json_extract(owned.value, '$.source.kind') WHEN 'schedule' THEN 'schedule' WHEN 'task_settled' THEN coalesce(json_extract(owned.value, '$.source.taskId'), '*') WHEN 'folder_changed' THEN json_extract(owned.value, '$.source.folderId') WHEN 'host' THEN json_extract(owned.value, '$.source.computerId') || ':' || json_extract(owned.value, '$.source.placeId') ELSE json_extract(owned.value, '$.source.bundle') || ':' || json_extract(owned.value, '$.source.event') END, NEW.space_id FROM json_each(NEW.definition_json, '$.triggers') AS owned WHERE json_extract(NEW.settlement_json, '$.lifecycle') IS NOT 'terminal';"

const taskTriggerSourcesOnInsertTrigger = {
  id: "task.task-product.trigger.outer_task_trigger_sources_on_insert",
  object: {
    type: "trigger" as const,
    name: "outer_task_trigger_sources_on_insert",
    tableName: "outer_tasks",
  },
  statement: sql.raw(
    `CREATE TRIGGER outer_task_trigger_sources_on_insert AFTER INSERT ON outer_tasks WHEN json_extract(NEW.definition_json, '$.triggers') IS NOT NULL BEGIN ${replaceTaskTriggerSources} END`,
  ),
}

const taskTriggerSourcesOnUpdateTrigger = {
  id: "task.task-product.trigger.outer_task_trigger_sources_on_update",
  object: {
    type: "trigger" as const,
    name: "outer_task_trigger_sources_on_update",
    tableName: "outer_tasks",
  },
  statement: sql.raw(
    `CREATE TRIGGER outer_task_trigger_sources_on_update AFTER UPDATE OF definition_json, settlement_json ON outer_tasks WHEN (json_extract(NEW.definition_json, '$.triggers') IS NOT NULL OR json_extract(OLD.definition_json, '$.triggers') IS NOT NULL) AND (json_extract(OLD.settlement_json, '$.lifecycle') IS NOT json_extract(NEW.settlement_json, '$.lifecycle') OR json_extract(OLD.definition_json, '$.triggers') IS NOT json_extract(NEW.definition_json, '$.triggers')) BEGIN ${replaceTaskTriggerSources} END`,
  ),
}

const recordPrivateStateRetirement = (row: "NEW" | "OLD") =>
  `INSERT OR IGNORE INTO outer_task_private_state_retirements (task_id, recorded_at) VALUES (${row}.task_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`

const privateStateRetirementTrigger = (input: {
  readonly name: string
  readonly event: string
  readonly row: "NEW" | "OLD"
}) => ({
  id: `task.task-product.trigger.${input.name}`,
  object: {
    type: "trigger" as const,
    name: input.name,
    tableName: "outer_tasks",
  },
  statement: sql.raw(
    `CREATE TRIGGER ${input.name} ${input.event} BEGIN ${recordPrivateStateRetirement(input.row)} END`,
  ),
})

const privateStateRetirementTriggers = [
  privateStateRetirementTrigger({
    name: "outer_task_private_state_retirements_on_insert",
    event:
      "AFTER INSERT ON outer_tasks WHEN json_extract(NEW.settlement_json, '$.lifecycle') = 'terminal'",
    row: "NEW",
  }),
  privateStateRetirementTrigger({
    name: "outer_task_private_state_retirements_on_settle",
    event:
      "AFTER UPDATE OF settlement_json ON outer_tasks WHEN json_extract(NEW.settlement_json, '$.lifecycle') = 'terminal' AND json_extract(OLD.settlement_json, '$.lifecycle') IS NOT 'terminal'",
    row: "NEW",
  }),
  privateStateRetirementTrigger({
    name: "outer_task_private_state_retirements_on_delete",
    event: "AFTER DELETE ON outer_tasks",
    row: "OLD",
  }),
]

const taskCurrentSchemaModule: CurrentSchemaModule = {
  ...taskDrizzleCurrentSchemaModule,
  statements: [
    ...taskDrizzleCurrentSchemaModule.statements,
    immutableTaskSpaceTrigger,
    taskTriggerSourcesOnInsertTrigger,
    taskTriggerSourcesOnUpdateTrigger,
    ...privateStateRetirementTriggers,
  ],
}

const resourcePricingCurrentSchemaModule = currentSchemaModuleFromDrizzleTables(
  {
    id: "task.resource-pricing",
    owner: "@outer/distro/task",
    tables: [outerResourcePricingRates, outerResourcePriceTables],
  },
)

const runtimeEventsCurrentSchemaModule = currentSchemaModuleFromDrizzleTables({
  id: "task.runtime-events",
  owner: "@outer/distro/task",
  tables: [outerRuntimeEvents, outerRuntimeEventReceipts],
})

const requestTaskProjectionDrizzleCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "task.request-projection",
    owner: "@outer/distro/task",
    tables: [outerRequestTaskProjection, outerPluginVersionAnswers],
  })

const pluginVersionAnswered =
  "NEW.status = 'resolved' AND json_type(NEW.payload_json, '$.pluginVersion') = 'object'"

const recordPluginVersionAnswer =
  "INSERT OR IGNORE INTO outer_plugin_version_answers (request_task_id) VALUES (NEW.request_task_id);"

const pluginVersionAnswerTrigger = (input: {
  readonly name: string
  readonly event: string
}) => ({
  id: `task.request-projection.trigger.${input.name}`,
  object: {
    type: "trigger" as const,
    name: input.name,
    tableName: "outer_request_task_projection",
  },
  statement: sql.raw(
    `CREATE TRIGGER ${input.name} ${input.event} BEGIN ${recordPluginVersionAnswer} END`,
  ),
})

const requestTaskProjectionCurrentSchemaModule: CurrentSchemaModule = {
  ...requestTaskProjectionDrizzleCurrentSchemaModule,
  statements: [
    ...requestTaskProjectionDrizzleCurrentSchemaModule.statements,
    pluginVersionAnswerTrigger({
      name: "outer_plugin_version_answers_on_insert",
      event: `AFTER INSERT ON outer_request_task_projection WHEN ${pluginVersionAnswered}`,
    }),
    pluginVersionAnswerTrigger({
      name: "outer_plugin_version_answers_on_update",
      event: `AFTER UPDATE OF status, response_json ON outer_request_task_projection WHEN ${pluginVersionAnswered} AND (OLD.status IS NOT 'resolved' OR OLD.response_json IS NOT NEW.response_json)`,
    }),
  ],
}

const resourceMeterCurrentSchemaModule = currentSchemaModuleFromDrizzleTables({
  id: "task.resource-meter",
  owner: "@outer/distro/task",
  tables: [outerTaskResourceLedger, outerTaskResourceTotals],
})

const userBudgetLedgerCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "task.user-budget-ledger",
    owner: "@outer/distro/task",
    tables: [outerUserBudgetLedger],
  })

const resourceDebitCurrentSchemaModule = currentSchemaModuleFromDrizzleTables({
  id: "task.resource-debit",
  owner: "@outer/distro/task",
  tables: [outerResourceDebits],
})

const taskCancellationCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "task.cancellation",
    owner: "@outer/distro/task",
    tables: [outerTaskCancellationIntents],
  })

const scheduleRootLiftCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "task.schedule-root-lift",
    owner: "@outer/distro/task",
    tables: [outerScheduleRootLifts],
  })

const searchIndexCurrentSchemaModule = currentSchemaModuleFromDrizzleTables({
  id: "task.search-index",
  owner: "@outer/distro/task",
  tables: [outerSearchDocuments, outerSearchPostings],
})

export const taskCurrentSchemaModules = [
  resourcePricingCurrentSchemaModule,
  taskCurrentSchemaModule,
  authoringAdmissionCurrentSchemaModule,
  runtimeEventsCurrentSchemaModule,
  requestTaskProjectionCurrentSchemaModule,
  resourceMeterCurrentSchemaModule,
  userBudgetLedgerCurrentSchemaModule,
  resourceDebitCurrentSchemaModule,
  taskCancellationCurrentSchemaModule,
  scheduleRootLiftCurrentSchemaModule,
  searchIndexCurrentSchemaModule,
] as const
