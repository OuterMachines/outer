import type { outerTaskWebhookSubscriptions } from "#outer/database/webhook-schema"
import { wakeComputerWorkReports } from "#outer/fleet/computer-reports"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, type Types } from "effect"
import type { TaskWebhookStatusSchema } from "@outer/gate/contracts/task-trigger"

export const taskWebhookStatusOf = (
  row: typeof outerTaskWebhookSubscriptions.$inferSelect,
) => {
  const status: Types.Mutable<typeof TaskWebhookStatusSchema.Type> = {
    status: row.status,
  }
  if (row.message !== null) status.message = row.message
  if (row.lastReceivedAt !== null) status.lastReceivedAt = row.lastReceivedAt
  return status
}

export const publishTaskWebhookStatus = (
  row: typeof outerTaskWebhookSubscriptions.$inferSelect,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* announceTaskCommit(database, row.taskId)
    yield* wakeComputerWorkReports(database)
  })
