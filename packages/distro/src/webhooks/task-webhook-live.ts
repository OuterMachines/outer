import type { ComputerTaskWebhookStatus } from "@outer/gate/contracts/computer-setup"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { outerTaskWebhookSubscriptions } from "#outer/database/webhook-schema"
import { askComputerStatus } from "#outer/fleet/computer-status"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { taskWebhookStatusOf } from "#outer/webhooks/task-status"

const receiversOf = (task: TaskView) => [
  ...new Set(
    (task.triggers ?? []).flatMap((trigger) =>
      trigger.source.kind === "source" && trigger.source.webhook !== undefined
        ? [trigger.source.webhook.computer]
        : [],
    ),
  ),
]

const statusesHere = (database: SqliteGatewayDatabaseService, taskId: string) =>
  Effect.gen(function* () {
    const rows = yield* database.db
      .select()
      .from(outerTaskWebhookSubscriptions)
      .where(eq(outerTaskWebhookSubscriptions.taskId, taskId))
      .all()
    return rows.map(
      (row): ComputerTaskWebhookStatus => ({
        taskId: row.taskId,
        trigger: row.triggerKey,
        sourceJson: row.sourceJson,
        status: taskWebhookStatusOf(row),
      }),
    )
  })

const statusesOn = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly computerId: string
  readonly reachable: boolean
}) =>
  Effect.gen(function* () {
    if (!input.reachable) return []
    const database = input.database
    const owner = yield* database.db
      .select({ personId: outerServerSettings.hostOwnerPersonId })
      .from(outerServerSettings)
      .get()
    const personId = owner?.personId ?? null
    if (personId === null) return []
    const read = yield* askComputerStatus({
      personId,
      computerId: input.computerId,
      name: input.computerId,
      ask: { webhooks: [input.taskId] },
    })
    return read.kind === "status" ? read.status.webhooks : []
  })

export const withLiveWebhookStatus = (
  task: TaskView,
  reachable: ReadonlySet<string>,
) =>
  Effect.gen(function* () {
    const receivers = receiversOf(task)
    if (receivers.length === 0) return task
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database)) return task
    const local = yield* Effect.serviceOption(LocalComputerIdentity)
    const here = Option.isNone(local)
      ? null
      : (yield* local.value.current()).computerId
    const statuses = (yield* Effect.forEach(
      receivers,
      (computerId) =>
        computerId === here
          ? statusesHere(database.value, task.taskId)
          : statusesOn({
              database: database.value,
              taskId: task.taskId,
              computerId,
              reachable: reachable.has(computerId),
            }),
      { concurrency: "unbounded" },
    )).flat()
    return {
      ...task,
      triggers: task.triggers?.map((trigger) => {
        const { webhookStatus: _recorded, ...current } = trigger
        if (
          trigger.source.kind !== "source" ||
          trigger.source.webhook === undefined
        )
          return trigger
        const sourceJson = canonicalJson(trigger.source)
        const live = statuses.find(
          (status) =>
            status.trigger === trigger.key && status.sourceJson === sourceJson,
        )
        return live === undefined
          ? current
          : { ...current, webhookStatus: live.status }
      }),
    }
  })
