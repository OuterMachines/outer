import { sourceDigest } from "#outer/fleet/computer-reports"
import type { ComputerTaskWebhookStatus } from "@outer/gate/contracts/computer-setup"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import { ComputerAway } from "#outer/lead/computer-away"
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
        sourceDigest: sourceDigest(row.sourceJson),
        status: taskWebhookStatusOf(row),
      }),
    )
  })

const statusesOn = (personId: string, taskId: string, computerId: string) =>
  askComputerStatus({
    personId,
    computerId,
    name: computerId,
    ask: { webhooks: [taskId] },
  }).pipe(
    Effect.map((read) => (read.kind === "status" ? read.status.webhooks : [])),
  )

export const withLiveWebhookStatus = (task: TaskView) =>
  Effect.gen(function* () {
    const receivers = receiversOf(task)
    if (receivers.length === 0) return task
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const local = yield* Effect.serviceOption(LocalComputerIdentity)
    const away = yield* Effect.serviceOption(ComputerAway)
    if (Option.isNone(database) || Option.isNone(local) || Option.isNone(away))
      return task
    const here = (yield* local.value.current()).computerId
    const person = task.identity.personId
    const reachable = new Set(
      yield* Effect.filter(receivers, (computer) =>
        computer === here
          ? Effect.succeed(true)
          : away.value
              .judged(computer, person)
              .pipe(Effect.map((seen) => seen.heard)),
      ),
    )
    const statuses = (yield* Effect.forEach(
      reachable,
      (computerId) =>
        computerId === here
          ? statusesHere(database.value, task.taskId)
          : statusesOn(person, task.taskId, computerId),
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
        const digest = sourceDigest(canonicalJson(trigger.source))
        const live = statuses.find(
          (status) =>
            status.trigger === trigger.key && status.sourceDigest === digest,
        )
        return {
          ...current,
          receiverReachable: reachable.has(trigger.source.webhook.computer),
          ...(live === undefined ? {} : { webhookStatus: live.status }),
        }
      }),
    }
  })
